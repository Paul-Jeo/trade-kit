import type { PoolClient } from "pg";
import type { ChatActivity, ChatReminder } from "../../src/chat-types.ts";
import { store, workspaceId } from "../store.ts";

const customerJoin = `LEFT JOIN crm_profiles p ON p.workspace_id=t.workspace_id AND p.customer_id=t.customer_id
  LEFT JOIN workspace_state ws ON ws.workspace_id=t.workspace_id`;
const inactive = `p.archived_at IS NOT NULL OR (t.customer_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM jsonb_array_elements(ws.data->'customers') v WHERE v->>'id'=t.customer_id AND v->>'disabled'='true'))`;
const contactable = `p.do_not_contact IS NOT TRUE AND NOT (${inactive})`;

const active = "status IN ('pending','due','draft_ready')";
export const valid = `m.deleted_at IS NULL AND m.msg_type NOT IN ('automated_greeting_message','revoked','broadcast')
  AND m.raw_meta->>'broadcast' IS DISTINCT FROM 'true' AND (m.direction='in' OR m.ack IS NULL OR m.ack>=0)`;
const latest = `SELECT m.id,m.sent_at,m.direction,m.ack FROM chat_messages m
  WHERE m.workspace_id=t.workspace_id AND m.wa_account_id=t.wa_account_id AND m.thread_id=t.id AND ${valid}
  AND m.sent_at<=now()+interval '5 minutes'
  ORDER BY m.sent_at DESC,m.created_at DESC,m.id DESC LIMIT 1`;

export async function cancelAccount(c: PoolClient, account: string, reason: "policy_disabled" | "account_revoked") {
  await c.query(`UPDATE wa_accounts SET takeover_mode='off',takeover_bot_id=NULL,takeover_policy='{}',
    takeover_version=takeover_version+1 WHERE workspace_id=$1 AND id=$2 AND takeover_mode<>'off'`, [workspaceId, account]);
  await c.query(`UPDATE bot_silent_outbox SET status='cancelled',version=version+1,updated_at=now()
    WHERE workspace_id=$1 AND account_id=$2 AND status='draft_ready'`, [workspaceId, account]);
  await c.query(`UPDATE chat_reply_reminders SET status='cancelled',cancel_reason=$3,updated_at=now()
    WHERE workspace_id=$1 AND wa_account_id=$2 AND ${active}`, [workspaceId, account, reason]);
}

export async function recordActivity(c: PoolClient, thread: string, kind: ChatActivity, actor: string) {
  const { rows } = await c.query<{ activityEpoch: number }>(`UPDATE chat_threads SET activity_epoch=activity_epoch+1
    WHERE workspace_id=$1 AND id=$2 RETURNING activity_epoch::float8 AS "activityEpoch"`, [workspaceId, thread]);
  await c.query(`UPDATE chat_reply_reminders SET status='cancelled',cancel_reason=$3,updated_at=now(),
    audit_meta=jsonb_build_object('actor',$4::text,'epoch',$5::bigint)
    WHERE workspace_id=$1 AND thread_id=$2 AND ${active}`, [workspaceId, thread, "human_" + kind, actor, rows[0].activityEpoch]);
  return rows[0];
}

// Recheck the archive and CRM under the same visibility rules for polling, sync and draft creation.
export async function refreshReminders(c: PoolClient, owner: string | null, threads: string[] | null, reset: string[] = []) {
  await c.query(`UPDATE bot_silent_outbox o SET status='cancelled',version=o.version+1,updated_at=now()
    FROM chat_threads t JOIN wa_accounts a ON a.id=t.wa_account_id AND a.workspace_id=t.workspace_id
    ${customerJoin}
    WHERE o.workspace_id=$1 AND o.status='draft_ready' AND t.workspace_id=$1 AND t.id=o.thread_id
      AND ($2::uuid IS NULL OR o.owner_member_id=$2) AND ($3::uuid[] IS NULL OR t.id=ANY($3))
      AND (o.activity_epoch<>t.activity_epoch OR o.customer_id IS DISTINCT FROM t.customer_id OR t.peer_jid<>o.peer_jid
        OR t.last_message_at>o.created_at OR t.needs_reply OR NOT (${contactable})
        OR a.status<>'active' OR a.member_id<>o.owner_member_id OR a.takeover_bot_id IS DISTINCT FROM o.bot_id
        OR a.takeover_policy#>>'{silentActivation,enabled}' IS DISTINCT FROM 'true'
        OR o.audit_meta->>'sourceRev'<>t.source_rev::text)`, [workspaceId, owner, threads]);
  return c.query<{ thread_id: string; first_inbound_at: string | null }>(`WITH checked AS (
    SELECT r.id, CASE
      WHEN p.do_not_contact THEN 'do_not_contact'
      WHEN ${inactive} THEN 'customer_inactive'
      WHEN t.id=ANY($4::uuid[]) AND (r.due_at<=now() OR r.observed_at<now()-interval '15 minutes') THEN 'reconcile_reset'
      WHEN a.reminder_enabled_at IS NULL THEN 'policy_disabled'
      WHEN t.is_group OR t.peer_jid LIKE '%@broadcast' THEN 'ineligible'
      WHEN m.deleted_at IS NOT NULL THEN 'trigger_retracted'
      WHEN m.edited_at IS NOT NULL THEN 'trigger_edited'
      WHEN crm.resolved_inbound_message_id=r.trigger_message_id THEN 'crm_resolved'
      WHEN last.direction='out' AND last.ack=0 THEN 'outbound_pending'
      WHEN last.direction='out' OR t.activity_epoch<>r.activity_epoch THEN 'replied'
      WHEN last.id IS DISTINCT FROM m.id THEN 'superseded'
      ELSE '' END AS reason
    FROM chat_reply_reminders r
    JOIN wa_accounts a ON a.id=r.wa_account_id AND a.workspace_id=r.workspace_id
    JOIN chat_threads t ON t.id=r.thread_id AND t.wa_account_id=a.id AND t.workspace_id=a.workspace_id
    ${customerJoin}
    JOIN chat_messages m ON m.id=r.trigger_message_id AND m.thread_id=t.id AND m.wa_account_id=a.id
    LEFT JOIN crm_reply_resolutions crm ON crm.workspace_id=t.workspace_id AND crm.thread_id=t.id AND crm.wa_account_id=a.id
    LEFT JOIN LATERAL (${latest}) last ON true
    WHERE r.workspace_id=$1 AND r.${active} AND a.status='active' AND ($2::uuid IS NULL OR a.member_id=$2)
      AND ($3::uuid[] IS NULL OR t.id=ANY($3))
  ) UPDATE chat_reply_reminders r SET cancel_reason=checked.reason,updated_at=now(),
      status=CASE WHEN reason='reconcile_reset' THEN 'expired' WHEN reason<>'' THEN 'cancelled' ELSE 'due' END
    FROM checked WHERE r.id=checked.id AND r.${active} AND (reason<>'' OR (r.status='pending' AND r.due_at<=now()))
    RETURNING r.thread_id,CASE WHEN reason='superseded' THEN r.first_inbound_at::text END AS first_inbound_at`,
    [workspaceId, owner, threads, reset]);
}

export async function syncReminders(c: PoolClient, account: string, threads: string[], realtime: string[], reset: Set<string>) {
  const { rows } = await refreshReminders(c, null, threads, [...reset]);
  if (!realtime.length) return;
  // Only IDs inserted in this transaction can start a timer. Replays cannot restart a dismissed timer.
  await c.query(`WITH incoming AS (
    SELECT m.id,m.thread_id,t.activity_epoch,t.peer_jid,a.reminder_delay_seconds,last.id AS latest_id,
      min(m.sent_at) OVER (PARTITION BY t.id) AS first_at,prev.first_at AS previous
    FROM chat_messages m
    JOIN wa_accounts a ON a.id=m.wa_account_id AND a.workspace_id=m.workspace_id
    JOIN chat_threads t ON t.id=m.thread_id AND t.wa_account_id=a.id AND t.workspace_id=a.workspace_id
    ${customerJoin}
    JOIN LATERAL (${latest}) last ON last.direction='in' AND last.id=ANY($3::uuid[])
    LEFT JOIN unnest($4::uuid[],$5::timestamptz[]) prev(thread,first_at) ON prev.thread=t.id
    WHERE ${contactable} AND m.workspace_id=$1 AND a.id=$2 AND m.id=ANY($3) AND m.direction='in' AND ${valid}
      AND m.edited_at IS NULL AND NOT t.is_group AND t.peer_jid NOT LIKE '%@broadcast' AND t.peer_jid NOT LIKE '%@g.us'
      AND m.sent_at>=a.reminder_enabled_at AND m.sent_at BETWEEN now()-interval '15 minutes' AND now()+interval '5 minutes'
  ) INSERT INTO chat_reply_reminders(id,workspace_id,wa_account_id,thread_id,trigger_message_id,meta_page_id,
      first_inbound_at,due_at,activity_epoch,status,cancel_reason)
    SELECT gen_random_uuid(),$1,$2,thread_id,id,COALESCE(substring(peer_jid from '^meta:([A-Za-z0-9-]+)_'),''),
      COALESCE(previous,first_at),now()+reminder_delay_seconds*interval '1 second',activity_epoch,
      CASE WHEN id=latest_id THEN 'pending' ELSE 'cancelled' END,CASE WHEN id=latest_id THEN '' ELSE 'superseded' END
    FROM incoming WHERE NOT (thread_id=ANY($6::uuid[])) ON CONFLICT(workspace_id,wa_account_id,thread_id,trigger_message_id) DO NOTHING`,
    [workspaceId, account, realtime, rows.map(r => r.thread_id), rows.map(r => r.first_inbound_at), [...reset]]);
}

export async function listReminders(owner: string | null, includePending: boolean) {
  return store.transaction(async c => {
    await refreshReminders(c, owner, null);
    const { rows } = await c.query<ChatReminder & { draftMeta: { zhReference?: string } }>(`SELECT r.id,r.wa_account_id AS "waAccountId",r.thread_id AS "threadId",
      CASE WHEN a.wa_jid LIKE 'meta:%' THEN 'meta' WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo' ELSE 'whatsapp' END AS platform,
      t.peer_jid AS "peerJid",t.peer_name AS "peerName",r.trigger_message_id AS "triggerMessageId",r.status,
      r.first_inbound_at AS "firstInboundAt",r.observed_at AS "observedAt",r.due_at AS "dueAt",
      r.activity_epoch::float8 AS "activityEpoch",r.draft_text AS "draftText",r.draft_lang AS "draftLang",r.draft_source AS "draftSource",
      r.draft_version::float8 AS "draftVersion",r.draft_meta AS "draftMeta"
      FROM chat_reply_reminders r JOIN wa_accounts a ON a.id=r.wa_account_id AND a.workspace_id=r.workspace_id
      JOIN chat_threads t ON t.id=r.thread_id AND t.wa_account_id=a.id AND t.workspace_id=a.workspace_id
      ${customerJoin}
      WHERE ${contactable} AND r.workspace_id=$1 AND a.status='active' AND a.reminder_enabled_at IS NOT NULL AND r.${active}
        AND ($2::uuid IS NULL OR a.member_id=$2) AND ($3 OR r.status<>'pending') AND r.activity_epoch=t.activity_epoch
      ORDER BY r.due_at,r.id`, [workspaceId, owner, includePending]);
    const link = /(?:[a-z]+:\/\/|www\.|mailto:|data:|wa\.me\/|t\.me\/)/i;
    return rows.filter(r => !link.test(r.peerJid)).map(r => ({
      ...r, ...reference(r), ...(r.draftSource === "bot" ? { draftZhReference: r.draftMeta.zhReference ?? "" } : {}), peerName: link.test(r.peerName) ? "" : r.peerName,
    }));
  });
}

const templates: Record<string, string> = {
  en: "Thank you for your message. Could you share the specifications and quantity you need?",
  vi: "Cảm ơn bạn đã nhắn tin. Bạn có thể cho biết quy cách và số lượng cần mua không?",
  es: "Gracias por su mensaje. ¿Podría indicarnos las especificaciones y la cantidad que necesita?",
  fr: "Merci pour votre message. Pourriez-vous préciser les caractéristiques et la quantité souhaitées ?",
  de: "Vielen Dank für Ihre Nachricht. Welche Spezifikationen und welche Menge benötigen Sie?",
  pt: "Agradecemos a sua mensagem. Poderia informar as especificações e a quantidade desejadas?",
  ru: "Спасибо за сообщение. Уточните, пожалуйста, необходимые характеристики и количество.",
  ar: "شكرًا لرسالتكم. هل يمكنكم تحديد المواصفات والكمية المطلوبة؟",
  ja: "お問い合わせありがとうございます。ご希望の仕様と数量をお知らせいただけますか。",
  ko: "문의 감사합니다. 원하시는 사양과 수량을 알려 주시겠어요?",
  th: "ขอบคุณสำหรับข้อความ กรุณาแจ้งรายละเอียดและจำนวนที่ต้องการได้ไหมคะ",
  id: "Terima kasih atas pesan Anda. Bolehkah kami mengetahui spesifikasi dan jumlah yang Anda butuhkan?",
  zh: "您好，已收到您的消息。请问您需要什么规格、多少数量？",
};

function reference(r: Pick<ChatReminder, "draftSource" | "draftLang">): Pick<ChatReminder, "draftZhReference" | "draftZhSource"> {
  return r.draftSource === "template" && r.draftLang && r.draftLang !== "zh"
    ? { draftZhReference: templates.zh, draftZhSource: "template_reference" }
    : { draftZhReference: "", draftZhSource: "" };
}

export async function decideReminder(c: PoolClient, id: string, thread: string, lang: string, actor: string, draft: boolean,
  expectedEpoch: string, expectedDraftVersion?: number) {
  await refreshReminders(c, null, [thread]);
  const code = lang.toLowerCase().split(/[-_]/)[0];
  const language = Object.hasOwn(templates, code) ? code : "en";
  const { rows } = await c.query<Pick<ChatReminder, "id" | "draftText" | "draftLang" | "draftSource" | "activityEpoch"> &
    { status: "draft_ready" | "dismissed" }>(`UPDATE chat_reply_reminders r SET
      status=CASE WHEN $4 THEN 'draft_ready' ELSE 'dismissed' END,
      draft_text=CASE WHEN $4 THEN $5 ELSE '' END,draft_lang=CASE WHEN $4 THEN $6 ELSE '' END,
      draft_source=CASE WHEN $4 THEN 'template' ELSE '' END,updated_at=now(),draft_version=draft_version+1,draft_meta='{}',
      audit_meta=jsonb_build_object('actor',$7::text,'epoch',r.activity_epoch)
    FROM chat_threads t ${customerJoin} WHERE ${contactable} AND r.id=$1 AND r.workspace_id=$2 AND r.thread_id=$3 AND r.${active}
      AND t.id=r.thread_id AND t.wa_account_id=r.wa_account_id AND r.activity_epoch=t.activity_epoch AND r.activity_epoch=$8
      AND ($9::bigint IS NULL OR r.draft_version=$9) AND (NOT $4 OR r.draft_source<>'bot')
    RETURNING r.id,r.status,r.draft_text AS "draftText",r.draft_lang AS "draftLang",r.draft_source AS "draftSource",
      r.activity_epoch::float8 AS "activityEpoch",r.draft_version::float8 AS "draftVersion"`,
    [id, workspaceId, thread, draft, templates[language], language, actor, expectedEpoch, expectedDraftVersion]);
  return rows[0] && { ...rows[0], ...reference(rows[0]) };
}

export async function handoverBotDraft(c: PoolClient, id: string, thread: string, actor: string,
  expectedEpoch: string, expectedDraftVersion: number) {
  await refreshReminders(c, null, [thread]);
  const { rows } = await c.query<Pick<ChatReminder, "id" | "threadId" | "draftText" | "draftLang" | "draftSource" | "activityEpoch" | "draftVersion"> &
    { draftMeta: { zhReference?: string } }>(`UPDATE chat_reply_reminders r SET
      audit_meta=COALESCE(r.audit_meta,'{}'::jsonb) || jsonb_build_object('handoverActor',$4::text,'handoverEpoch',r.activity_epoch,'handoverVersion',r.draft_version,'handoverAt',now()),
      updated_at=now()
    FROM chat_threads t ${customerJoin} WHERE ${contactable} AND r.id=$1 AND r.workspace_id=$2 AND r.thread_id=$3
      AND r.status='draft_ready' AND r.draft_source='bot' AND t.id=r.thread_id AND t.wa_account_id=r.wa_account_id
      AND r.activity_epoch=t.activity_epoch AND r.activity_epoch=$5 AND r.draft_version=$6
    RETURNING r.id,r.thread_id AS "threadId",r.draft_text AS "draftText",r.draft_lang AS "draftLang",
      r.draft_source AS "draftSource",r.activity_epoch::float8 AS "activityEpoch",
      r.draft_version::float8 AS "draftVersion",r.draft_meta AS "draftMeta"`,
    [id, workspaceId, thread, actor, expectedEpoch, expectedDraftVersion]);
  const row = rows[0];
  if (!row) return undefined;
  const { draftMeta, ...rest } = row;
  return { ...rest, draftZhReference: draftMeta?.zhReference ?? "" };
}
