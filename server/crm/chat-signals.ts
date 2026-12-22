import type { PoolClient } from "pg";
import type { CrmAttachmentRef, CrmChatEvidence } from "../../src/shared/crm-client.ts";
import {
  aggregateThreadSignals, computeSilentDays, type CrmActionCommand, type CrmAiSuggestion,
  type CrmThreadSignal,
} from "../../src/crm-domain.ts";
import { openAccess, type User } from "../auth.ts";
import { ApiError } from "../api-error.ts";
import { workspaceId } from "../store.ts";
import { verifyLocalJob } from "./extraction/store.ts";
import { denied, invalid } from "./validation.ts";

const platform = `CASE WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo'
  WHEN a.wa_jid LIKE 'meta:%' THEN 'meta' ELSE 'whatsapp' END`;
const eligible = `m.deleted_at IS NULL AND m.msg_type<>'automated_greeting_message'
  AND COALESCE(m.raw_meta->>'broadcast','false')<>'true' AND t.peer_jid NOT LIKE '%@broadcast'`;
const latestInbound = `SELECT m.id,m.sent_at FROM chat_messages m
  WHERE m.workspace_id=t.workspace_id AND m.wa_account_id=t.wa_account_id AND m.thread_id=t.id
    AND m.direction='in' AND ${eligible} ORDER BY m.sent_at DESC,m.created_at DESC,m.id DESC LIMIT 1`;

type Inbound = Pick<CrmThreadSignal, "platform" | "accountId" | "threadId"> & {
  customerId: string; inboundId: string; inboundAt: Date; outboundAt: Date | null; resolvedId: string | null;
};

export async function chatSignals(c: PoolClient, user: User, now: string, accounts?: string[]) {
  const grouped = new Map<string, CrmThreadSignal[]>();
  if (!openAccess()) {
    const { rows } = await c.query<Inbound>(`SELECT t.customer_id AS "customerId", t.id AS "threadId",
      a.id AS "accountId", ${platform} AS platform, i.id AS "inboundId", i.sent_at AS "inboundAt",
      r.resolved_inbound_message_id AS "resolvedId", (
        SELECT m.sent_at FROM chat_messages m WHERE m.workspace_id=t.workspace_id AND m.thread_id=t.id
          AND m.wa_account_id=a.id AND m.direction='out' AND (m.ack IS NULL OR m.ack>0) AND ${eligible}
          AND m.sent_at>i.sent_at ORDER BY m.sent_at DESC LIMIT 1
      ) AS "outboundAt"
      FROM wa_accounts a JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id
      JOIN LATERAL (${latestInbound}) i ON true
      LEFT JOIN crm_reply_resolutions r ON r.workspace_id=t.workspace_id AND r.thread_id=t.id AND r.wa_account_id=a.id
      WHERE a.workspace_id=$1 AND a.status='active' AND ($2::uuid IS NULL OR a.member_id=$2)
        AND ($3::uuid[] IS NULL OR a.id=ANY($3)) AND NOT t.is_group AND t.customer_id IS NOT NULL`,
      [workspaceId, user.role === "admin" ? null : user.id, accounts]);
    for (const row of rows) {
      const threads = grouped.get(row.customerId) ?? [];
      const messages: CrmThreadSignal["messages"][number][] = [
        { id: row.inboundId, sentAt: row.inboundAt.toISOString(), direction: "in", valid: true },
      ];
      if (row.outboundAt) messages.push({ id: "out", sentAt: row.outboundAt.toISOString(), direction: "out", status: "sent" });
      threads.push({ platform: row.platform, threadId: row.threadId, accountId: row.accountId, isGroup: false,
        accountStatus: "active", resolvedInboundMessageId: row.resolvedId ?? undefined, messages });
      grouped.set(row.customerId, threads);
    }
  }
  return (customerId: string) => {
    const threads = grouped.get(customerId) ?? [];
    const signals = aggregateThreadSignals(threads);
    const pendingThreads = threads.filter(t => aggregateThreadSignals([t]).mustReply)
      .map(({ platform, threadId, accountId, messages }) => ({ platform, threadId, accountId, inboundMessageId: messages[0].id }));
    return { ...signals, pendingThreads, silentDays: computeSilentDays(signals.lastInboundAt, now, "Asia/Shanghai") };
  };
}

type Suggestion = Pick<CrmAiSuggestion, "id" | "entityId" | "entityType" | "tagId"> & {
  sourceJobId: string | null; accountId: string | null; evidenceRefs: (CrmAiSuggestion["evidenceRefs"][number] | CrmAttachmentRef)[];
};
type Thread = { id: string; accountId: string; customerId: string; inboundId: string | null };
type ChatRef = Pick<CrmThreadSignal, "accountId" | "threadId" | "platform"> & {
  messageId?: string; mediaId?: string; customerId?: string;
};

function chatRefs(refs: Suggestion["evidenceRefs"]) {
  return refs.filter((r): r is CrmChatEvidence => r.kind === "message" || r.kind === "attachment");
}

export async function authorize(c: PoolClient, user: User, commands: CrmActionCommand[], route: string | undefined, lock: boolean) {
  const refs: ChatRef[] = [];
  const suggestionIds = new Set<string>();
  for (const cmd of commands) {
    if (cmd.kind === "decide_suggestion") suggestionIds.add(cmd.id);
    if (cmd.kind === "resolve_reply") refs.push(cmd);
    if (cmd.kind === "record_event") {
      for (const ref of chatRefs(cmd.event.evidenceRefs)) refs.push({ ...ref, customerId: cmd.event.customerId });
    }
  }
  const suggestions = new Map<string, Suggestion>();
  if (suggestionIds.size) {
    const { rows } = await c.query<Suggestion>(`SELECT id,account_id AS "accountId",entity_id AS "entityId",
      entity_type AS "entityType",tag_id AS "tagId",source_job_id AS "sourceJobId",evidence_refs AS "evidenceRefs"
      FROM crm_ai_suggestions WHERE workspace_id=$1 AND id=ANY($2)`, [workspaceId, [...suggestionIds]]);
    if (rows.length !== suggestionIds.size) denied();
    for (const s of rows) {
      suggestions.set(s.id, s);
      for (const ref of chatRefs(s.evidenceRefs)) {
        if (s.accountId !== ref.accountId) denied();
        refs.push({ ...ref, customerId: s.entityType === "customer" ? s.entityId : undefined });
      }
    }
  }
  const accountIds = new Set(refs.map(ref => ref.accountId));
  for (const s of suggestions.values()) if (s.accountId) accountIds.add(s.accountId);
  const threads = new Map<string, Thread>();
  if (accountIds.size) {
    if (openAccess()) denied();
    const accounts = await c.query(`SELECT a.id,${platform} AS platform FROM wa_accounts a
      WHERE a.workspace_id=$1 AND a.id=ANY($2) AND a.status='active' AND ($3::uuid IS NULL OR a.member_id=$3)
      ORDER BY a.id ${lock ? "FOR SHARE" : ""}`, [workspaceId, [...accountIds], user.role === "admin" ? null : user.id]);
    if (accounts.rows.length !== accountIds.size) denied();
    const result = await c.query<Thread>(`SELECT t.id,t.wa_account_id AS "accountId",t.customer_id AS "customerId",
      i.id AS "inboundId" FROM chat_threads t LEFT JOIN LATERAL (${latestInbound}) i ON true
      WHERE t.workspace_id=$1 AND t.id=ANY($2) AND t.wa_account_id=ANY($3) AND NOT t.is_group
      ORDER BY t.id ${lock ? "FOR UPDATE OF t" : ""}`, [workspaceId, refs.map(r => r.threadId), [...accountIds]]);
    for (const t of result.rows) threads.set(t.id, t);
    for (const ref of refs) {
      const t = threads.get(ref.threadId);
      if (!t?.customerId || t.accountId !== ref.accountId || route && route !== t.customerId ||
        ref.customerId && ref.customerId !== t.customerId ||
        !accounts.rows.some(a => a.id === ref.accountId && a.platform === ref.platform)) denied();
    }
    for (const s of suggestions.values()) {
      if (s.sourceJobId) await verifyLocalJob(c, user, s.sourceJobId, lock);
    }
    const evidence = refs.filter(ref => ref.messageId && !ref.mediaId);
    if (evidence.length) {
      const verified = await c.query(`SELECT 1 FROM jsonb_to_recordset($2)
        AS x("accountId" uuid,"threadId" uuid,"messageId" uuid)
        JOIN chat_messages m ON m.workspace_id=$1 AND m.wa_account_id=x."accountId"
          AND m.thread_id=x."threadId" AND m.id=x."messageId" AND m.deleted_at IS NULL
          ${lock ? "FOR SHARE OF m" : ""}`,
        [workspaceId, JSON.stringify(evidence)]);
      if (verified.rowCount !== evidence.length) invalid("聊天证据无效");
    }
    const attachments = refs.filter(ref => ref.mediaId);
    if (attachments.length) {
      const verified = await c.query<{ media: string; parent: string }>(`SELECT d.id AS media,m.id AS parent
        FROM jsonb_to_recordset($2) AS x("accountId" uuid,"threadId" uuid,"messageId" uuid,"mediaId" uuid)
        JOIN chat_media d ON d.workspace_id=$1 AND d.wa_account_id=x."accountId" AND d.id=x."mediaId" AND d.status='uploaded'
        JOIN chat_messages m ON m.workspace_id=d.workspace_id AND m.wa_account_id=d.wa_account_id
          AND m.id=d.message_id AND m.thread_id=x."threadId" AND m.deleted_at IS NULL
          AND (x."messageId" IS NULL OR x."messageId"=m.id) ${lock ? "FOR SHARE OF d,m" : ""}`,
        [workspaceId, JSON.stringify(attachments)]);
      if (verified.rowCount !== attachments.length) invalid("附件证据无效");
      // The event store derives account visibility from the parent message.
      if (lock) for (const cmd of commands) {
        if (cmd.kind !== "record_event" || cmd.event.evidenceRefs.some(ref => ref.kind === "message")) continue;
        const ref = chatRefs(cmd.event.evidenceRefs).find(r => r.kind === "attachment");
        if (!ref) continue;
        const { platform, accountId, threadId } = ref;
        const messageId = verified.rows.find(row => row.media === ref.mediaId)!.parent;
        cmd.event.evidenceRefs.push({ kind: "message", platform, accountId, threadId, messageId });
      }
    }
  }
  return { suggestions, threads };
}

export async function resolve(c: PoolClient, user: User, thread: Thread, inboundId: string) {
  if (thread.inboundId !== inboundId) throw new ApiError(409, "来信已变化，请刷新后重试");
  await c.query(`INSERT INTO crm_reply_resolutions(workspace_id,thread_id,wa_account_id,resolved_inbound_message_id,resolved_by)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,thread_id) DO UPDATE SET
    resolved_inbound_message_id=excluded.resolved_inbound_message_id,resolved_by=excluded.resolved_by,resolved_at=now()`,
    [workspaceId, thread.id, thread.accountId, inboundId, user.id]);
}
