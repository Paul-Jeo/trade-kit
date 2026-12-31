import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { isAutomatedGreetingMergeable, isMetaKey, normalizePhone, sanitizeDownloadFilename } from "../../src/chat-types.ts";
import type {
  ChatAccountPatchRequest, ChatActivity, ChatCustomer, ChatMediaCheckResult, ChatMediaItem, ChatMessage, ChatPlatform,
  ChatSyncMessage, ChatSyncPayload, ChatSyncResult, ChatSyncThread, ChatThread, WaAccount,
} from "../../src/chat-types.ts";
import type { User } from "../auth.ts";
import { ApiError } from "../api-error.ts";
import { ConcurrencyGate } from "../http/budget.ts";
import { store, workspaceId } from "../store.ts";
import { cancelAccount, decideReminder, handoverBotDraft, recordActivity, syncReminders } from "./reminders.ts";
import { maxMediaBytes, openMedia } from "./media-store.ts";

const denied = () => new ApiError(403, "请使用自己的已启用账号");
const shortTransaction = { lockMs: 2500, statementMs: 8000 };
const accountsInUse = new Map<string, { gate: ConcurrencyGate; users: number }>();

export async function accountTransaction<T>(account: string, work: (c: PoolClient) => Promise<T>, signal?: AbortSignal) {
  const queue = accountsInUse.get(account) ?? { gate: new ConcurrencyGate(1, 12, 3000), users: 0 };
  accountsInUse.set(account, queue);
  queue.users++;
  try {
    return await queue.gate.run(() => store.transaction(work, shortTransaction), signal);
  } finally {
    if (!--queue.users) accountsInUse.delete(account);
  }
}

// Only the queue key is read without a lock. Each transaction still authorizes under the account lock.
export async function threadTransaction<T>(id: string, work: (c: PoolClient) => Promise<T>) {
  const { rows } = await store.pool.query<{ wa_account_id: string }>(
    "SELECT wa_account_id FROM chat_threads WHERE workspace_id=$1 AND id=$2", [workspaceId, id]);
  if (!rows.length) throw new ApiError(404, "找不到会话");
  return accountTransaction(rows[0].wa_account_id, work);
}

const jidLookups = new Map<string, Promise<string | undefined>>();

function accountByJid(waJid: string) {
  const pending = jidLookups.get(waJid);
  if (pending) return pending;
  const lookup = store.pool.query<{ id: string }>(
    "SELECT id FROM wa_accounts WHERE workspace_id=$1 AND wa_jid=$2", [workspaceId, waJid])
    .then(({ rows }) => rows[0]?.id).finally(() => jidLookups.delete(waJid));
  jidLookups.set(waJid, lookup);
  return lookup;
}

export const accountOwner = (user: User) => user.role === "admin" ? null : user.id;
const accountSelect = `SELECT a.id,a.company_id AS "companyId",
  (a.takeover_mode<>'off') AS "draftAssistEnabled",
  a.member_id AS "memberId",m.name AS "memberName",a.wa_jid AS "waJid",
  a.display_phone AS "displayPhone",a.label,a.status,a.last_cursor::float8 AS "lastCursor",
  a.reminder_enabled_at AS "reminderEnabledAt",a.reminder_delay_seconds AS "reminderDelaySeconds",
  a.last_seen_at AS "lastSeenAt",a.created_at AS "createdAt",a.updated_at AS "updatedAt"
  FROM wa_accounts a JOIN members m ON m.id=a.member_id AND m.workspace_id=a.workspace_id
  WHERE a.workspace_id=$1`;

function platformClause(platform?: ChatPlatform) {
  if (platform === "zalo") return " AND a.wa_jid LIKE 'zalo:%'";
  if (platform === "meta") return " AND a.wa_jid LIKE 'meta:%'";
  if (platform === "whatsapp") return " AND a.wa_jid NOT LIKE 'zalo:%' AND a.wa_jid NOT LIKE 'meta:%'";
  return "";
}

export async function accounts(user: User, platform?: ChatPlatform) {
  const { rows } = await store.pool.query<WaAccount>(accountSelect + platformClause(platform) + `
    AND ($2::uuid IS NULL OR (a.member_id=$2 AND a.status<>'disabled'))
    ORDER BY a.created_at,a.id`, [workspaceId, accountOwner(user)]);
  return rows;
}

export async function registerAccount(
  user: User,
  waJid: string,
  phone: string,
  label: string,
  companyId: string | null = null,
) {
  const meta = isMetaKey(waJid);
  if (meta) label = label.trim();
  const cleanCompanyId = companyId ? companyId.trim() || null : null;
  return accountTransaction(await accountByJid(waJid) ?? "register:" + waJid, async c => {
    await c.query(`INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,display_phone,label,status,company_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(workspace_id,wa_jid) DO UPDATE SET
        label=CASE WHEN wa_accounts.wa_jid NOT LIKE 'meta:%' AND wa_accounts.label='' AND btrim(excluded.label)<>'' THEN excluded.label ELSE wa_accounts.label END,
        company_id=COALESCE(wa_accounts.company_id, excluded.company_id),
        updated_at=now()
      WHERE wa_accounts.member_id=excluded.member_id AND wa_accounts.status<>'disabled'
        AND ((wa_accounts.wa_jid NOT LIKE 'meta:%' AND wa_accounts.label='' AND btrim(excluded.label)<>'')
          OR (wa_accounts.company_id IS NULL AND excluded.company_id IS NOT NULL))`,
      [randomUUID(), workspaceId, user.id, waJid, meta ? "" : phone, label, user.role === "admin" ? "active" : "pending", cleanCompanyId]);
    const { rows } = await c.query<WaAccount>(accountSelect + " AND a.wa_jid=$2" + (meta ? " FOR UPDATE OF a" : ""), [workspaceId, waJid]);
    if (rows[0].memberId !== user.id) throw new ApiError(409, "该账号已被占用，请联系管理员");
    if (meta && rows[0].status !== "disabled" && label && label !== rows[0].label) {
      const updated = await c.query<Pick<WaAccount, "updatedAt">>(
        'UPDATE wa_accounts SET label=$2,updated_at=now() WHERE id=$1 RETURNING updated_at AS "updatedAt"', [rows[0].id, label]);
      return { ...rows[0], label, updatedAt: updated.rows[0].updatedAt };
    }
    return rows[0];
  });
}

export async function patchAccount(user: User, id: string, patch: ChatAccountPatchRequest): Promise<WaAccount> {
  return accountTransaction(id, async c => {
    const cur = await c.query<{
      member_id: string;
      status: string;
      takeover_mode: string;
      takeover_bot_id: string | null;
    }>(
      "SELECT member_id,status,takeover_mode,takeover_bot_id FROM wa_accounts WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [workspaceId, id],
    );
    if (!cur.rowCount) throw new ApiError(404, "找不到账号");
    const row = cur.rows[0];
    if (user.role !== "admin" && (row.member_id !== user.id || row.status === "disabled")) {
      throw denied();
    }
    const sets: string[] = [];
    const params: unknown[] = [workspaceId, id];
    if (patch.label !== undefined) {
      params.push(patch.label);
      sets.push(`label=$${params.length}`);
    }
    if (patch.companyId !== undefined) {
      params.push(patch.companyId);
      sets.push(`company_id=$${params.length}`);
    }
    if (patch.draftAssistEnabled === true) {
      const nextMode = row.takeover_mode === "auto_guarded" ? "auto_guarded" : "draft_only";
      let botId = row.takeover_bot_id;
      if (!botId) {
        const defaultBot = await c.query<{ id: string }>(
          `SELECT id FROM bot_profiles
           WHERE workspace_id=$1 AND owner_member_id=$2 AND NOT paused
             AND (core_grants @> '{"enabled":true,"modules":{"chat":true}}' OR core_grants='{}'::jsonb)
           ORDER BY (preset_kind='crm') DESC, created_at ASC, id ASC
           LIMIT 1`,
          [workspaceId, row.member_id],
        );
        botId = defaultBot.rows[0]?.id ?? null;
      }
      params.push(nextMode);
      sets.push(`takeover_mode=$${params.length}`);
      params.push(botId);
      sets.push(`takeover_bot_id=COALESCE(takeover_bot_id,$${params.length}::uuid)`);
      sets.push("reminder_enabled_at=COALESCE(reminder_enabled_at,now())");
      sets.push("takeover_version=takeover_version+1");
      sets.push("takeover_policy=COALESCE(takeover_policy,'{}'::jsonb)-'draftAssistEnabled'");
    } else if (patch.draftAssistEnabled === false) {
      sets.push("takeover_mode='off'");
      sets.push("takeover_bot_id=NULL");
      sets.push("takeover_version=takeover_version+1");
      sets.push("takeover_policy=COALESCE(takeover_policy,'{}'::jsonb)-'draftAssistEnabled'");
    }
    if (sets.length > 0) {
      sets.push("updated_at=now()");
      await c.query(`UPDATE wa_accounts SET ${sets.join(",")} WHERE workspace_id=$1 AND id=$2`, params);
    }
    if (patch.draftAssistEnabled === false) {
      await c.query(
        `UPDATE bot_task_runs SET state='cancelled',lease_hash=NULL,lease_until=NULL,finished_at=now()
         WHERE workspace_id=$1 AND owner_member_id=$2 AND kind='reply_draft'
           AND state IN ('leased','waiting_device','retry_wait')
           AND source_id IN (SELECT id FROM chat_reply_reminders WHERE workspace_id=$1 AND wa_account_id=$3)`,
        [workspaceId, row.member_id, id],
      );
    }
    return (await c.query<WaAccount>(accountSelect + " AND a.id=$2", [workspaceId, id])).rows[0];
  });
}

export async function changeStatus(user: User, id: string, status: "active" | "disabled", memberId?: string) {
  if (user.role !== "admin") throw new ApiError(403, "只有管理员可以审批账号");
  return accountTransaction(id, async c => {
    const previous = await c.query<{ member_id: string }>(
      "SELECT member_id FROM wa_accounts WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [workspaceId, id]);
    const updated = await c.query(`UPDATE wa_accounts a SET status=$3,member_id=COALESCE($4,member_id),updated_at=now(),
      acl_epoch=acl_epoch+CASE WHEN status<>$3 OR member_id<>COALESCE($4,member_id) THEN 1 ELSE 0 END
      WHERE workspace_id=$1 AND id=$2 AND ($4::uuid IS NULL OR EXISTS(
        SELECT 1 FROM members WHERE workspace_id=$1 AND id=$4))`, [workspaceId, id, status, memberId]);
    if (!updated.rowCount) throw new ApiError(404, "找不到账号或成员");
    if (status === "disabled" || memberId && previous.rows[0].member_id !== memberId) {
      await cancelAccount(c, id, "account_revoked");
    }
    return (await c.query<WaAccount>(accountSelect + " AND a.id=$2", [workspaceId, id])).rows[0];
  });
}

export function reminderPolicy(user: User, id: string, enabled: boolean, delay: number) {
  return accountTransaction(id, async c => {
    const updated = await c.query(`UPDATE wa_accounts SET reminder_enabled_at=CASE WHEN $4 THEN COALESCE(reminder_enabled_at,now()) END,
      reminder_delay_seconds=$5,updated_at=now()
      WHERE workspace_id=$1 AND id=$2 AND ($3::uuid IS NULL OR (member_id=$3 AND status='active'))`,
      [workspaceId, id, accountOwner(user), enabled, delay]);
    if (!updated.rowCount) throw denied();
    if (!enabled) await cancelAccount(c, id, "policy_disabled");
    return (await c.query<WaAccount>(accountSelect + " AND a.id=$2", [workspaceId, id])).rows[0];
  });
}

export function humanActivity(user: User, id: string, kind: ChatActivity) {
  return threadTransaction(id, async c => {
    await lockedThread(c, user, id, "update");
    return recordActivity(c, id, kind, user.id);
  });
}

export async function reminderAction(user: User, id: string, draft: boolean, expectedVersion?: number) {
  const { rows } = await store.pool.query<{ thread_id: string; activity_epoch: string }>(
    "SELECT thread_id,activity_epoch FROM chat_reply_reminders WHERE workspace_id=$1 AND id=$2", [workspaceId, id]);
  if (!rows.length) throw new ApiError(404, "找不到提醒");
  const result = await threadTransaction(rows[0].thread_id, async c => {
    const thread = await lockedThread(c, user, rows[0].thread_id, "update");
    return decideReminder(c, id, thread.id, thread.detectedLang, user.id, draft, rows[0].activity_epoch, expectedVersion);
  });
  // Commit any cancellation detected during validation before returning a conflict.
  if (!result) throw new ApiError(409, "会话已变化，请重新查看");
  return result;
}

export async function handoverReminderDraft(user: User, id: string, expectedDraftVersion: number, expectedActivityEpoch?: number) {
  const { rows } = await store.pool.query<{ thread_id: string; activity_epoch: string }>(
    "SELECT thread_id,activity_epoch FROM chat_reply_reminders WHERE workspace_id=$1 AND id=$2", [workspaceId, id]);
  if (!rows.length) throw new ApiError(404, "找不到提醒");
  if (expectedActivityEpoch !== undefined && Number(rows[0].activity_epoch) !== expectedActivityEpoch) {
    throw new ApiError(409, "会话已变化，请重新核对草稿");
  }
  const result = await threadTransaction(rows[0].thread_id, async c => {
    const thread = await lockedThread(c, user, rows[0].thread_id, "update");
    return handoverBotDraft(c, id, thread.id, user.id, rows[0].activity_epoch, expectedDraftVersion);
  });
  if (!result) throw new ApiError(409, "草稿或会话已变化，请重新核对");
  return result;
}

async function upsertThreads(c: PoolClient, account: string, threads: ChatSyncThread[]) {
  const ids = new Map<string, string>();
  if (!threads.length) return ids;
  const peers = threads.map(t => t.peerJid);
  // The account lock serializes changes to the fields inherited from the previous row.
  const { rows } = await c.query<{ peer_jid: string; id: string }>(`INSERT INTO chat_threads AS t
    (id,workspace_id,wa_account_id,peer_jid,peer_phone,peer_name,is_group,detected_lang)
    SELECT gen_random_uuid(),$1,$2,k.peer,COALESCE(k.phone,old.peer_phone,''),
      COALESCE(k.name,old.peer_name,''),COALESCE(k.is_group,old.is_group,false),COALESCE(k.lang,old.detected_lang,'')
    FROM unnest($3::text[],$4::text[],$5::text[],$6::boolean[],$7::text[]) k(peer,phone,name,is_group,lang)
    LEFT JOIN chat_threads old ON old.workspace_id=$1 AND old.wa_account_id=$2 AND old.peer_jid=k.peer
    ON CONFLICT(workspace_id,wa_account_id,peer_jid) DO UPDATE SET
      peer_phone=excluded.peer_phone,peer_name=excluded.peer_name,is_group=excluded.is_group,
      detected_lang=excluded.detected_lang,updated_at=now()
    WHERE (t.peer_phone,t.peer_name,t.is_group,t.detected_lang)
      IS DISTINCT FROM (excluded.peer_phone,excluded.peer_name,excluded.is_group,excluded.detected_lang)
    RETURNING peer_jid,id`, [workspaceId, account, peers, threads.map(t => isMetaKey(t.peerJid) ? "" : t.peerPhone),
    threads.map(t => t.peerName), threads.map(t => t.isGroup), threads.map(t => t.detectedLang)]);
  for (const row of rows) ids.set(row.peer_jid, row.id);
  if (ids.size < peers.length) {
    const unchanged = await c.query<{ peer_jid: string; id: string }>(`SELECT peer_jid,id FROM chat_threads
      WHERE workspace_id=$1 AND wa_account_id=$2 AND peer_jid=ANY($3::text[])`,
      [workspaceId, account, peers.filter(peer => !ids.has(peer))]);
    for (const row of unchanged.rows) ids.set(row.peer_jid, row.id);
  }
  return ids;
}

type StoredMessage = {
  id: string; external_msg_id: string | null; body_text: string; msg_type: string;
  sent_at: Date; deleted_at: Date | null; edited_at: Date | null; ack: number | null;
};
const messageSelect = `SELECT id,external_msg_id,body_text,msg_type,sent_at,deleted_at,edited_at,ack
  FROM chat_messages WHERE wa_account_id=$1 AND thread_id=$2 AND direction=$3`;

async function matchMessage(c: PoolClient, account: string, thread: string, msg: ChatSyncMessage) {
  const scope = [account, thread, msg.dir];
  const key = msg.externalMsgId ? "external_msg_id=$4" : "external_msg_id IS NULL AND canonical_key=$4";
  const direct = await c.query<StoredMessage>(messageSelect + " AND " + key, [...scope, msg.externalMsgId ?? msg.canonicalKey]);
  if (direct.rowCount || !msg.externalMsgId || msg.dir !== "out") return { message: direct.rows[0], merged: false };

  const alias = await c.query<StoredMessage>(messageSelect + ` AND id=(
    SELECT message_id FROM chat_message_aliases WHERE wa_account_id=$1 AND thread_id=$2 AND external_msg_id=$4)`,
    [...scope, msg.externalMsgId]);
  if (alias.rowCount || !isAutomatedGreetingMergeable(msg)) return { message: alias.rows[0], merged: false };

  const greeting = await c.query<StoredMessage>(messageSelect + ` AND msg_type='automated_greeting_message'
    AND sent_at>=date_trunc('second',$4::timestamptz) AND sent_at<date_trunc('second',$4::timestamptz)+interval '1 second'
    AND body_text=$5 LIMIT 2`, [...scope, msg.sentAt, msg.bodyText]);
  if (greeting.rowCount !== 1) return { message: undefined, merged: false };
  const message = greeting.rows[0];
  await c.query(`INSERT INTO chat_message_aliases(wa_account_id,thread_id,external_msg_id,message_id)
    VALUES($1,$2,$3,$4)`, [account, thread, msg.externalMsgId, message.id]);
  return { message, merged: true };
}

async function updateMessage(c: PoolClient, old: StoredMessage, msg: ChatSyncMessage, history: boolean) {
  const calibrate = history && msg.dir === "out" && old.msg_type === "chat" && (msg.msgType ?? "chat") === "chat"
    && !!msg.externalMsgId && old.external_msg_id === msg.externalMsgId && !!msg.bodyText?.trim()
    && old.body_text === msg.bodyText && (msg.ack ?? 0) > 0 && old.sent_at.getTime() !== Date.parse(msg.sentAt);
  let edit = !old.deleted_at && !msg.deletedAt && msg.bodyText !== undefined && msg.bodyText !== old.body_text;
  if (edit && old.edited_at && msg.editedAt) edit = Date.parse(msg.editedAt) > old.edited_at.getTime();
  if (edit && old.edited_at && history && !msg.editedAt) {
    const previous = await c.query("SELECT 1 FROM chat_message_revisions WHERE message_id=$1 AND prev_body_text=$2 LIMIT 1",
      [old.id, msg.bodyText]);
    edit = !previous.rowCount;
  }
  const ackChanged = msg.ack != null && (old.ack === null || msg.ack > old.ack);
  if (!edit && !calibrate && !ackChanged && !(msg.deletedAt && !old.deleted_at)) return false;
  if (edit) {
    await c.query(`INSERT INTO chat_message_revisions(id,message_id,prev_body_text,new_body_text,edited_at)
      VALUES($1,$2,$3,$4,COALESCE($5,now()))`, [randomUUID(), old.id, old.body_text, msg.bodyText, msg.editedAt]);
  }
  await c.query(`UPDATE chat_messages SET ack=GREATEST(ack,$2),
    first_sent_at=CASE WHEN $3 THEN COALESCE(first_sent_at,sent_at) ELSE first_sent_at END,
    sent_at=CASE WHEN $3 THEN $4 ELSE sent_at END,
    body_text=CASE WHEN $5 THEN $6 ELSE body_text END,
    edited_at=CASE WHEN $5 THEN COALESCE($7,now()) ELSE edited_at END,
    translated_text=CASE WHEN $5 THEN '' ELSE translated_text END,
    translated_lang=CASE WHEN $5 THEN '' ELSE translated_lang END,
    deleted_at=COALESCE(deleted_at,$8) WHERE id=$1`,
    [old.id, msg.ack, calibrate, msg.sentAt, edit, msg.bodyText, msg.editedAt, msg.deletedAt]);
  return true;
}

type SyncItem = {
  msg: ChatSyncMessage;
  thread: string;
  index: number;
  serial: boolean;
  existing?: StoredMessage;
};

async function matchBatch(c: PoolClient, account: string, items: SyncItem[], external: boolean) {
  if (!items.length) return;
  const key = external ? "m.external_msg_id=k.key"
    : "m.external_msg_id IS NULL AND m.canonical_key=k.key";
  const { rows } = await c.query<StoredMessage & { ordinal: number; alias: boolean }>(`
    SELECT k.ordinal::int,m.id,m.external_msg_id,m.body_text,m.msg_type,m.sent_at,m.deleted_at,m.edited_at,m.ack,
      a.message_id IS NOT NULL AS alias
    FROM unnest($2::uuid[],$3::text[],$4::text[]) WITH ORDINALITY k(thread,dir,key,ordinal)
    LEFT JOIN chat_messages m ON m.wa_account_id=$1 AND m.thread_id=k.thread AND m.direction=k.dir AND ${key}
    LEFT JOIN chat_message_aliases a ON $5 AND k.dir='out' AND a.wa_account_id=$1
      AND a.thread_id=k.thread AND a.external_msg_id=k.key
    WHERE m.id IS NOT NULL OR a.message_id IS NOT NULL`, [account, items.map(i => i.thread),
    items.map(i => i.msg.dir), items.map(i => i.msg.externalMsgId ?? i.msg.canonicalKey), external]);
  for (const row of rows) {
    const item = items[row.ordinal - 1];
    // A greeting may also be edited through another device's key earlier in this batch.
    if (row.alias || row.msg_type === "automated_greeting_message") item.serial = true;
    else item.existing = row;
  }
}

async function prepareMessages(c: PoolClient, account: string, threads: Map<string, string>, messages: ChatSyncMessage[]) {
  const seen = new Map<string, SyncItem>();
  const items = messages.map<SyncItem>((msg, index) => {
    const thread = threads.get(msg.peerJid)!;
    const key = JSON.stringify([thread, msg.dir, msg.externalMsgId, msg.canonicalKey]);
    const previous = seen.get(key);
    const item = { msg, thread, index, serial: !!previous || msg.msgType === "automated_greeting_message" };
    if (previous) previous.serial = true;
    seen.set(key, item);
    return item;
  });
  await matchBatch(c, account, items.filter(i => !i.serial && i.msg.externalMsgId != null), true);
  await matchBatch(c, account, items.filter(i => !i.serial && i.msg.externalMsgId == null), false);
  return items;
}

type NewMessage = Pick<SyncItem, "msg" | "thread" | "index"> & { id: string };

async function insertMessages(c: PoolClient, account: string, started: string, batch: NewMessage[]) {
  if (!batch.length) return;
  // Both insert paths use the original packet index, even when serial writes run first.
  const inserted = await c.query(`INSERT INTO chat_messages
    (id,workspace_id,wa_account_id,thread_id,external_msg_id,canonical_key,direction,msg_type,body_text,ack,
     sent_at,edited_at,deleted_at,raw_meta,created_at)
    SELECT id,$1,$2,thread,external,canonical,dir,kind,body,ack,sent,edited,deleted,meta,
      $3::timestamptz + ($4::int[])[ordinal] * interval '1 microsecond'
    FROM unnest($5::uuid[],$6::uuid[],$7::text[],$8::text[],$9::text[],$10::text[],$11::text[],$12::integer[],
      $13::timestamptz[],$14::timestamptz[],$15::timestamptz[],$16::jsonb[]) WITH ORDINALITY
      k(id,thread,external,canonical,dir,kind,body,ack,sent,edited,deleted,meta,ordinal)
    ON CONFLICT DO NOTHING`, [workspaceId, account, started, batch.map(i => i.index),
    batch.map(i => i.id), batch.map(i => i.thread), batch.map(i => i.msg.externalMsgId), batch.map(i => i.msg.canonicalKey),
    batch.map(i => i.msg.dir), batch.map(i => i.msg.msgType ?? "chat"), batch.map(i => i.msg.bodyText ?? ""),
    batch.map(i => i.msg.ack), batch.map(i => i.msg.sentAt), batch.map(i => i.msg.editedAt), batch.map(i => i.msg.deletedAt),
    batch.map(i => JSON.stringify(i.msg.rawMeta ?? {}))]);
  if (inserted.rowCount !== batch.length) throw new ApiError(409, "消息已变化，请重新同步");
}

async function insertMedia(c: PoolClient, account: string, messages: { id: string; msg: ChatSyncMessage }[]) {
  const files = messages.flatMap(({ id, msg }) => (msg.media ?? []).map((item, position) => {
    const mediaId = createHash("sha256").update(id + ":" + position).digest("hex")
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");
    const status = (item.sizeBytes ?? 0) > maxMediaBytes ? "too_large" : item.status ?? "pending";
    return { id, mediaId, position, item, status };
  }));
  const ids = files.map(f => f.mediaId);
  if (files.length) {
    await c.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,position,filename,client_mime,size_bytes,status)
      SELECT id,$1,$2,message,position,filename,mime,bytes,status
      FROM unnest($3::uuid[],$4::uuid[],$5::int[],$6::text[],$7::text[],$8::bigint[],$9::text[]) WITH ORDINALITY
        f(id,message,position,filename,mime,bytes,status,ordinal)
      ORDER BY ordinal ON CONFLICT(id) DO NOTHING`, [workspaceId, account, ids, files.map(f => f.id), files.map(f => f.position),
      files.map(f => sanitizeDownloadFilename(f.item.filename ?? "")), files.map(f => f.item.clientMime ?? ""),
      files.map(f => f.item.sizeBytes ?? 0), files.map(f => f.status)]);
  }
  return ids;
}

async function refreshThreads(c: PoolClient, changed: Map<string, number>, outgoing: Map<string, number>) {
  if (!changed.size) return;
  await c.query(`UPDATE chat_threads t SET message_count=t.message_count+k.inserted,updated_at=now(),
    activity_epoch=t.activity_epoch+k.sent,source_rev=t.source_rev+1,
    dirty_since=CASE WHEN NOT t.is_group AND t.customer_id IS NOT NULL THEN COALESCE(t.dirty_since,now()) END,retry_at=NULL,
    last_message_at=latest.sent_at,last_direction=latest.direction,
    last_preview=CASE WHEN latest.deleted_at IS NULL THEN left(latest.body_text,200) ELSE '[已撤回]' END,
    needs_reply=COALESCE((SELECT direction='in' FROM chat_messages
      WHERE thread_id=k.thread AND msg_type<>'automated_greeting_message' AND deleted_at IS NULL
      ORDER BY sent_at DESC,created_at DESC,id DESC LIMIT 1),false)
    FROM unnest($1::uuid[],$2::int[],$3::int[]) k(thread,inserted,sent)
    CROSS JOIN LATERAL (SELECT sent_at,direction,body_text,deleted_at FROM chat_messages WHERE thread_id=k.thread
      ORDER BY sent_at DESC,created_at DESC,id DESC LIMIT 1) latest WHERE t.id=k.thread`,
    [[...changed.keys()], [...changed.values()], [...changed.keys()].map(id => outgoing.get(id) ?? 0)]);
}

export async function sync(user: User, payload: ChatSyncPayload): Promise<ChatSyncResult> {
  const account = payload.waAccountId ?? await accountByJid(payload.waJid);
  if (!account) throw denied();
  return accountTransaction(account, async c => {
    // Serialize all imports for this account, including alias lookups, against ownership changes.
    const { rows } = await c.query<{ started: string; reminders: boolean }>(`UPDATE wa_accounts SET last_seen_at=now(),updated_at=now(),
      last_cursor=GREATEST(last_cursor,$4) WHERE workspace_id=$1 AND member_id=$2 AND status='active'
      AND id=$3 RETURNING clock_timestamp()::text AS started,reminder_enabled_at IS NOT NULL AS reminders`, [workspaceId, user.id, account, payload.cursor ?? 0]);
    if (!rows.length) throw denied();
    const messages = payload.messages ?? [];
    const threads = new Map((payload.threads ?? []).map(t => [t.peerJid, t]));
    for (const msg of messages) {
      if (!threads.has(msg.peerJid)) threads.set(msg.peerJid, { peerJid: msg.peerJid });
    }
    const ids = await upsertThreads(c, account, [...threads.values()]);
    const items = await prepareMessages(c, account, ids, messages);
    const result: ChatSyncResult = { syncedThreads: threads.size, insertedMessages: 0, mergedGreetings: 0, updatedMessages: 0, mediaIds: [] };
    const changed = new Map<string, number>();
    const batch: NewMessage[] = [];
    const outgoing = new Map<string, number>();
    const realtime: string[] = [];
    const reset = new Set(payload.syncSource === "reconcile" ? ids.values() : []);
    const attachments: { id: string; msg: ChatSyncMessage }[] = [];
    for (const { msg, thread, index, serial, existing } of items) {
      const { message, merged } = serial ? await matchMessage(c, account, thread, msg) : { message: existing, merged: false };
      const id = message?.id ?? randomUUID();
      if (msg.syncSource === "reconcile") reset.add(thread);
      if (message) {
        if (merged) result.mergedGreetings++;
        if (await updateMessage(c, message, msg, msg.fromHistory ?? payload.fromHistory ?? false)) {
          result.updatedMessages++;
          if (!changed.has(thread)) changed.set(thread, 0);
        }
      } else {
        const item = { msg, thread, index, id };
        if (serial) await insertMessages(c, account, rows[0].started, [item]);
        else batch.push(item);
        if (msg.dir === "out" && !msg.deletedAt && (msg.ack ?? 0) >= 0 &&
          !["automated_greeting_message", "revoked", "broadcast"].includes(msg.msgType ?? "") &&
          msg.rawMeta?.broadcast !== true && msg.rawMeta?.broadcast !== "true" && !msg.peerJid.endsWith("@broadcast")) {
          outgoing.set(thread, (outgoing.get(thread) ?? 0) + 1);
        }
        if (rows[0].reminders && msg.dir === "in" && !payload.fromHistory && !msg.fromHistory &&
          (!payload.syncSource || payload.syncSource === "realtime") && (msg.syncSource ?? payload.syncSource) === "realtime") {
          realtime.push(id);
        }
        result.insertedMessages++;
        changed.set(thread, (changed.get(thread) ?? 0) + 1);
      }
      if (msg.media?.length) attachments.push({ id, msg });
    }
    await insertMessages(c, account, rows[0].started, batch);
    result.mediaIds = await insertMedia(c, account, attachments);
    await refreshThreads(c, changed, outgoing);
    if (rows[0].reminders && ids.size) {
      await syncReminders(c, account, [...ids.values()], realtime, reset);
    }
    return result;
  });
}

type Page = { limit: number; offset: number };
type ThreadFilter = Page & { platform?: ChatPlatform; memberId?: string; accountId?: string; q: string; needsReply: boolean };
type ThreadRow = Omit<ChatThread, "customer" | "customerCandidates">;

async function customers(tx?: PoolClient) {
  const { rows } = await (tx ?? store.pool).query<ChatCustomer>(`SELECT item->>'id' AS id,item->>'name' AS name,
    item->>'phone' AS phone,item->>'contact' AS contact
    FROM (SELECT data FROM workspace_state WHERE workspace_id=$1 ${tx ? "FOR SHARE" : ""}) w
    CROSS JOIN LATERAL jsonb_array_elements(w.data->'customers') item
    WHERE item->>'disabled' IS DISTINCT FROM 'true'`, [workspaceId]);
  const byId = new Map<string, ChatCustomer>();
  const byPhone = new Map<string, ChatCustomer[]>();
  for (const customer of rows) {
    byId.set(customer.id, customer);
    const phone = normalizePhone(customer.phone);
    if (!phone) continue;
    const group = byPhone.get(phone) ?? [];
    group.push(customer);
    byPhone.set(phone, group);
  }
  return { byId, byPhone };
}

function resolveCustomer(t: ThreadRow, library: Awaited<ReturnType<typeof customers>>): ChatThread {
  const customer = t.customerId ? library.byId.get(t.customerId) ?? null : null;
  const customerCandidates = customer ? [] : library.byPhone.get(normalizePhone(t.peerPhone)) ?? [];
  return { ...t, customerId: customer?.id ?? null, customer, customerCandidates };
}

const threadSelect = `SELECT t.id,t.wa_account_id AS "waAccountId",a.member_id AS "memberId",m.name AS "memberName",
  t.peer_jid AS "peerJid",t.peer_name AS "peerName",t.peer_phone AS "peerPhone",t.is_group AS "isGroup",
  t.detected_lang AS "detectedLang",t.customer_id AS "customerId",t.last_message_at AS "lastMessageAt",
  t.last_direction AS "lastDirection",t.last_preview AS "lastPreview",t.needs_reply AS "needsReply",t.message_count AS "messageCount"
  FROM chat_threads t JOIN wa_accounts a ON a.id=t.wa_account_id AND a.workspace_id=t.workspace_id
  JOIN members m ON m.id=a.member_id AND m.workspace_id=a.workspace_id
  WHERE t.workspace_id=$1 AND ($2::uuid IS NULL OR a.member_id=$2)`;

export async function lookupThread(user: User, account: string, peer: string) {
  const { rows } = await store.pool.query<{ id: string | null; detectedLang: string }>(`SELECT t.id,t.detected_lang AS "detectedLang"
    FROM wa_accounts a LEFT JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id AND t.peer_jid=$3
    WHERE a.workspace_id=$1 AND a.id=$2 AND ($4::uuid IS NULL OR (a.member_id=$4 AND a.status='active'))`,
    [workspaceId, account, peer, accountOwner(user)]);
  if (!rows.length && user.role !== "admin") throw denied();
  return { thread: rows[0]?.id ? rows[0] : null };
}

export async function listThreads(user: User, filter: ThreadFilter) {
  const { memberId, accountId, q, needsReply, limit, offset } = filter;
  if (user.role !== "admin") {
    if (memberId && memberId !== user.id) throw denied();
    if (accountId && !(await store.pool.query(
      "SELECT 1 FROM wa_accounts WHERE workspace_id=$1 AND member_id=$2 AND id=$3 AND status='active'",
      [workspaceId, user.id, accountId])).rowCount) throw denied();
  }
  const library = q ? await customers() : undefined;
  const needle = q.toLowerCase();
  const matches = library ? [...library.byId.values()].filter(c => [c.name, c.phone].some(s => s.toLowerCase().includes(needle))) : [];
  const { rows } = await store.pool.query<ThreadRow>(threadSelect + platformClause(filter.platform) + ` AND ($3::uuid IS NULL OR a.id=$3)
    AND ($9 OR a.status='active') AND (NOT $4 OR t.needs_reply) AND ($5='' OR t.customer_id=ANY($6::text[])
      OR strpos(lower(t.peer_phone),lower($5))>0 OR strpos(lower(t.peer_name),lower($5))>0
      OR strpos(lower(t.last_preview),lower($5))>0)
    ORDER BY t.last_message_at DESC NULLS LAST,t.id LIMIT $7 OFFSET $8`,
    [workspaceId, accountOwner(user) ?? memberId, accountId, needsReply, q, matches.map(c => c.id), limit + 1, offset, user.role === "admin"]);
  if (!rows.length) return { threads: [], hasMore: false };
  const index = library ?? await customers();
  return { threads: rows.slice(0, limit).map(t => resolveCustomer(t, index)), hasMore: rows.length > limit };
}

export async function lockedThread(c: PoolClient, user: User, id: string, mode: "history" | "active" | "update" = "active") {
  // Lock the account before the thread, as sync does. Only historical reads permit inactive accounts.
  const account = await c.query<{ id: string }>(`SELECT a.id FROM wa_accounts a
    WHERE a.workspace_id=$1 AND ($2::uuid IS NULL OR a.member_id=$2) AND ($4 OR a.status='active')
    AND a.id=(SELECT wa_account_id FROM chat_threads WHERE workspace_id=$1 AND id=$3) FOR SHARE`,
    [workspaceId, accountOwner(user), id, mode === "history" && user.role === "admin"]);
  if (!account.rowCount) throw new ApiError(404, "找不到会话");
  const { rows } = await c.query<ThreadRow>(threadSelect + " AND t.id=$3 AND a.id=$4 " +
    (mode === "update" ? "FOR UPDATE OF t" : "FOR SHARE OF t"), [workspaceId, accountOwner(user), id, account.rows[0].id]);
  if (!rows.length) throw new ApiError(404, "找不到会话");
  return rows[0];
}

export async function linkCustomer(user: User, id: string, customerId: string | null) {
  return threadTransaction(id, c => linkCustomerTx(c,user,id,customerId));
}

export async function linkCustomerTx(c: PoolClient, user: User, id: string, customerId: string | null) {
    const t = await lockedThread(c, user, id, "update");
    const library = await customers(c);
    if (customerId !== null && !library.byId.has(customerId)) throw new ApiError(400, "该客户不存在或已停用");
    await c.query(`UPDATE chat_threads SET customer_id=$2,updated_at=now(),binding_epoch=binding_epoch+1,
      source_rev=source_rev+1,dirty_since=CASE WHEN $2::text IS NOT NULL AND NOT is_group THEN COALESCE(dirty_since,now()) END,
      retry_at=NULL WHERE id=$1 AND customer_id IS DISTINCT FROM $2`, [id, customerId]);
    return resolveCustomer({ ...t, customerId }, library);
}

const mediaColumns = `f.id,f.message_id AS "messageId",f.sha256,f.detected_mime AS "detectedMime",
  f.client_mime AS "clientMime",f.filename,f.size_bytes::float8 AS "sizeBytes",f.status`;

const pageBytes = 4 * 1024 * 1024;

export async function listMessages(user: User, id: string, { limit, offset }: Page, mode: "history" | "active" = "history") {
  const library = await customers();
  return store.transaction(async c => {
    const thread = resolveCustomer(await lockedThread(c, user, id, mode), library);
    // Bound hydration using a lower bound, then charge actual escaped JSON and envelope bytes.
    const { rows: sizes } = await c.query<{ id: string; bytes: number }>(`SELECT m.id,
      octet_length(m.body_text)+octet_length(m.translated_text)+COALESCE((
        SELECT sum(128+octet_length(f.filename)+octet_length(f.client_mime))::int
        FROM chat_media f WHERE f.message_id=m.id),0) AS bytes
      FROM chat_messages m WHERE m.workspace_id=$1 AND m.thread_id=$2 AND m.wa_account_id=$3
      ORDER BY m.sent_at DESC,m.created_at DESC,m.id DESC LIMIT $4 OFFSET $5`,
      [workspaceId, id, thread.waAccountId, limit + 1, offset]);
    const ids: string[] = [];
    let remaining = pageBytes - Buffer.byteLength(JSON.stringify({ thread, messages: [], hasMore: false }));
    let estimate = 0;
    for (const item of sizes) {
      estimate += item.bytes;
      if (ids.length === limit || (ids.length && estimate > remaining)) break;
      ids.push(item.id);
    }
    if (!ids.length) return { thread, messages: [], hasMore: false };
    const { rows } = await c.query<ChatMessage>(`SELECT m.id,m.wa_account_id AS "waAccountId",m.thread_id AS "threadId",
      m.external_msg_id AS "externalMsgId",m.canonical_key AS "canonicalKey",m.direction,m.msg_type AS "msgType",
      m.body_text AS "bodyText",m.translated_text AS "translatedText",m.translated_lang AS "translatedLang",m.ack,
      m.sent_at AS "sentAt",m.first_sent_at AS "firstSentAt",m.edited_at AS "editedAt",m.deleted_at AS "deletedAt",
      (SELECT count(*)::int FROM chat_message_revisions WHERE message_id=m.id) AS "revisionsCount",
      ARRAY(SELECT row_to_json(attachment) FROM (SELECT ${mediaColumns} FROM chat_media f
        WHERE f.message_id=m.id AND f.workspace_id=m.workspace_id AND f.wa_account_id=m.wa_account_id
        ORDER BY f.position,f.id) attachment) AS media
      FROM chat_messages m WHERE m.workspace_id=$1 AND m.thread_id=$2 AND m.wa_account_id=$3
      AND m.id=ANY($4::uuid[]) ORDER BY m.sent_at DESC,m.created_at DESC,m.id DESC`,
      [workspaceId, id, thread.waAccountId, ids]);
    const messages: ChatMessage[] = [];
    for (const row of rows) {
      remaining -= Buffer.byteLength(JSON.stringify(row)) + (messages.length ? 1 : 0);
      if (messages.length && remaining < 0) break;
      messages.push(row);
    }
    return { thread, messages: messages.reverse(), hasMore: sizes.length > messages.length };
  }, shortTransaction);
}

export async function checkMedia(user: User, account: string, hash: string): Promise<ChatMediaCheckResult> {
  const { rows } = await store.pool.query<ChatMediaCheckResult>(`SELECT EXISTS(SELECT 1 FROM chat_media f
    WHERE f.workspace_id=a.workspace_id AND f.wa_account_id=a.id AND f.status='uploaded' AND f.sha256=$4)
    FROM wa_accounts a WHERE a.workspace_id=$1 AND a.member_id=$2 AND a.id=$3 AND a.status='active'`,
    [workspaceId, user.id, account, hash]);
  if (!rows.length) throw denied();
  return rows[0];
}

export async function findMedia(user: User, id: string, write: boolean, tx?: PoolClient) {
  const db = tx ?? store.pool;
  const { rows } = await db.query<ChatMediaItem & { waAccountId: string; threadId: string }>(`SELECT ${mediaColumns},a.id AS "waAccountId",t.id AS "threadId"
    FROM chat_media f JOIN chat_messages m ON m.id=f.message_id AND m.wa_account_id=f.wa_account_id AND m.workspace_id=f.workspace_id
    JOIN chat_threads t ON t.id=m.thread_id AND t.wa_account_id=m.wa_account_id AND t.workspace_id=m.workspace_id
    JOIN wa_accounts a ON a.id=t.wa_account_id AND a.workspace_id=t.workspace_id
    WHERE f.workspace_id=$1 AND f.id=$2 AND ($3::uuid IS NULL OR (a.member_id=$3 AND a.status='active'))
    ${tx ? "FOR UPDATE OF f" : ""}`,
    [workspaceId, id, write ? user.id : accountOwner(user)]);
  const media = rows[0];
  if (!media) throw new ApiError(404, "找不到附件");
  if (write && media.status === "too_large") throw new ApiError(413, "文件超过 50MB 限制");
  return media;
}

export async function uploadTarget(user: User, id: string, hash: string, tx?: PoolClient) {
  const current = await findMedia(user, id, true, tx);
  if (current.status === "uploaded" && current.sha256 !== hash) throw new ApiError(409, "已保存的附件不能被替换");
  return current;
}

export async function saveMedia(user: User, id: string, hash: string, upload?: { mime: string; sizeBytes: number }) {
  const target = await uploadTarget(user, id, hash);
  return accountTransaction(target.waAccountId, async c => {
    // Uploads stream outside the transaction. Recheck ownership under lock before attaching the file.
    await lockedThread(c, { ...user, role: "member" }, target.threadId, "update");
    const current = await uploadTarget(user, id, hash, c);
    if (current.threadId !== target.threadId || current.waAccountId !== target.waAccountId) throw denied();
    if (!upload) {
      const source = await c.query(`SELECT 1 FROM chat_media WHERE workspace_id=$1 AND wa_account_id=$2
        AND status='uploaded' AND sha256=$3 LIMIT 1`, [workspaceId, current.waAccountId, hash]);
      if (!source.rowCount) throw new ApiError(404, "找不到可复用的附件");
      const { file, mime, sizeBytes } = await openMedia(hash);
      await file.close();
      upload = { mime, sizeBytes };
    }
    const { rows } = await c.query<ChatMediaItem>(`UPDATE chat_media f SET sha256=$2,detected_mime=$3,
      size_bytes=$4,status='uploaded' WHERE id=$1 RETURNING ${mediaColumns}`, [id, hash, upload.mime, upload.sizeBytes]);
    if (current.status !== "uploaded") await c.query(`UPDATE chat_threads SET source_rev=source_rev+1,retry_at=NULL,
      dirty_since=CASE WHEN NOT is_group AND customer_id IS NOT NULL THEN COALESCE(dirty_since,now()) END
      WHERE workspace_id=$1 AND wa_account_id=$2 AND id=$3`, [workspaceId, current.waAccountId, current.threadId]);
    return rows[0];
  });
}
