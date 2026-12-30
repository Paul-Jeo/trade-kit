import type { PoolClient } from "pg";
import type { BotInboxItem, BotInboxResponse } from "../../src/bot-types.ts";
import { direct, platformSql } from "../chat/takeover.ts";
import { refreshReminders } from "../chat/reminders.ts";
import { visibleDecision } from "./decisions.ts";
import { reviewQuery } from "./store.ts";
import { ownerKey } from "./scheduler.ts";
import { bad, conflict, fields, number, uuid, type Actor } from "./validation.ts";

export const pendingSilentDrafts = `
    FROM bot_silent_outbox o JOIN wa_accounts a ON a.workspace_id=o.workspace_id AND a.id=o.account_id
    JOIN chat_threads t ON t.workspace_id=o.workspace_id AND t.id=o.thread_id AND t.wa_account_id=a.id
    WHERE o.workspace_id=$1 AND o.owner_member_id=$2 AND a.member_id=$2 AND a.status='active' AND ${direct}
      AND o.status IN ('draft_ready','needs_review') AND o.customer_id=t.customer_id
      AND (o.audit_meta->>'manualDraft'='true' OR o.activity_epoch=t.activity_epoch)
      AND o.audit_meta->>'bindingEpoch'=t.binding_epoch::text
      AND o.audit_meta->>'aclEpoch'=a.acl_epoch::text
      AND (o.audit_meta->>'manualDraft' IS DISTINCT FROM 'true' OR (
        o.audit_meta->>'sourceRev'=t.source_rev::text AND NOT t.needs_reply AND t.last_message_at<=o.created_at
        AND EXISTS (SELECT 1 FROM workspace_state ws WHERE ws.workspace_id=o.workspace_id
          AND ws.data->'customers' @> jsonb_build_array(jsonb_build_object('id',t.customer_id,'disabled',false)))
        AND NOT EXISTS (SELECT 1 FROM crm_profiles p WHERE p.workspace_id=o.workspace_id AND p.customer_id=o.customer_id
          AND (p.do_not_contact OR p.archived_at IS NOT NULL))))`;

const projection = `${reviewQuery}, sources AS (
  SELECT CASE WHEN i.kind='tag_suggestion' THEN 'crm_suggestion' ELSE 'crm_job_item' END AS source,
    i.id,i.kind,i.evidence_version AS version,NULL::uuid AS bot,40 AS priority,e.customer AS title,e.peer AS summary,
    i.created_at AS occurred,NULL::timestamptz AS expires,jsonb_build_object('threadId',e.tid,'customerId',e.cid,
    'accountId',e.aid,'platform',e.platform,'jobId',i.job_id) AS meta FROM items i JOIN eligible e ON e.tid=i.tid
  UNION ALL
  SELECT 'order_prefill',r.id::text,'order_prefill',r.prefill_source_digest,NULL,30,e.customer,'请核对报价预填内容',
    r.updated_at,r.prefill_expires_at,jsonb_build_object('runId',r.id,'threadId',e.tid,'customerId',e.cid,'companyId',r.prefill_company_id)
    FROM bot_runs r JOIN eligible e ON e.tid=r.target_thread_id AND e.cid=r.prefill_customer_id
    WHERE r.workspace_id=$1 AND r.owner_member_id=$2 AND r.kind='order_prefill' AND r.state='completed'
      AND r.prefill_applied_quote_id IS NULL AND r.prefill_expires_at>now()
      AND r.prefill_manifest->>'accountId'=e.aid::text AND r.prefill_manifest->>'bindingEpoch'=e.binding_epoch::text
      AND r.prefill_manifest->>'aclEpoch'=e.acl_epoch::text
  UNION ALL
  SELECT 'reply_reminder',r.id::text,r.status,r.draft_version::text,a.takeover_bot_id,10,left(t.peer_name,120),
    left(r.draft_text,160),r.due_at,NULL,jsonb_build_object('threadId',t.id,'accountId',a.id,'peerName',left(t.peer_name,120),
      'platform',${platformSql},'draftText',left(r.draft_text,800),'language',r.draft_lang,'draftMeta',r.draft_meta,
      'waJid',a.wa_jid,'peerJid',t.peer_jid,'activityEpoch',t.activity_epoch,'dueAt',r.due_at,
      'takeoverMode',a.takeover_mode,'deliveryChannel',a.takeover_policy->>'deliveryChannel',
      'autoSendEligible',coalesce(r.draft_meta->>'autoSendEligible'='true' AND r.draft_meta->>'policyVersion'=a.takeover_version::text
        AND r.audit_meta->>'handoverVersion' IS DISTINCT FROM r.draft_version::text,false),
      'autoSendStatus',r.draft_meta->>'autoSendStatus',
      'autoSendReason',r.draft_meta->>'autoSendReason','scheduledSendAt',r.due_at,
      'zhReference',r.draft_meta->>'zhReference','riskFlags',r.draft_meta->'riskFlags',
      'overdueMinutes',floor(extract(epoch FROM now()-r.due_at)/60))
    FROM chat_reply_reminders r JOIN wa_accounts a ON a.workspace_id=r.workspace_id AND a.id=r.wa_account_id
    JOIN chat_threads t ON t.workspace_id=r.workspace_id AND t.id=r.thread_id AND t.wa_account_id=a.id
    WHERE r.workspace_id=$1 AND a.member_id=$2 AND a.status='active' AND a.reminder_enabled_at IS NOT NULL AND ${direct}
      AND r.activity_epoch=t.activity_epoch AND r.status IN ('due','draft_ready')
  UNION ALL
  SELECT 'silent_outbox',o.id::text,o.status,o.version::text,o.bot_id,12,left(o.peer_name,120),
    left(o.draft_text,160),o.scheduled_send_at,NULL,jsonb_build_object('threadId',t.id,'accountId',a.id,
      'peerName',o.peer_name,'customerId',o.customer_id,'platform',o.platform,'draftText',o.draft_text,
      'language',o.language,'zhReference',o.zh_reference,'riskFlags',o.risk_flags,'proactive',o.audit_meta->'proactive',
      'draftMeta',jsonb_build_object('zhReference',o.zh_reference,'riskFlags',o.risk_flags,'confidence',o.audit_meta->>'confidence',
        'evidenceRefs',coalesce(o.audit_meta->'evidenceRefs','[]')),
      'waJid',a.wa_jid,'peerJid',o.peer_jid,'activityEpoch',o.activity_epoch,'dueAt',o.scheduled_send_at,
      'takeoverMode',a.takeover_mode,'deliveryChannel',a.takeover_policy->>'deliveryChannel',
      'autoSendEligible',coalesce(o.audit_meta->>'autoSendEligible'='true' AND o.audit_meta->>'policyVersion'=a.takeover_version::text,false),
      'autoSendStatus',o.audit_meta->>'autoSendStatus',
      'autoSendReason',o.audit_meta->>'autoSendReason','scheduledSendAt',o.scheduled_send_at,
      'overdueMinutes',floor(extract(epoch FROM now()-o.scheduled_send_at)/60))
    ${pendingSilentDrafts}
  UNION ALL
  SELECT 'decision',d.id::text,d.kind,d.version::text,d.bot_id,20,coalesce(left(d.payload->>'topic',100),left(d.reason,100)),
    left(d.reason,400),d.created_at,d.expires_at,jsonb_build_object('severity',d.payload->>'severity','version',d.version)
    FROM bot_decisions d WHERE d.workspace_id=$1 AND d.owner_member_id=$2 AND state='pending'
      AND d.expires_at>now() AND ${visibleDecision}
), pending AS (
  SELECT s.*,m.read_at,m.notified_at FROM sources s LEFT JOIN bot_item_marks m ON m.workspace_id=$1 AND m.owner_member_id=$2
    AND m.source_kind=s.source AND m.source_key=s.id AND m.source_version=s.version WHERE m.resolution IS NULL
)`;

export async function inbox(c: PoolClient, a: Actor, params: URLSearchParams): Promise<BotInboxResponse> {
  const limit = number(Number(params.get("limit") ?? 30),1,100);
  const cursor = params.get("cursor");
  if (cursor && !/^\d{1,8}$/.test(cursor)) bad();
  const thread = params.get("silentThreadId");
  const rawBotId = params.get("botId");
  const botFilter = rawBotId ? uuid(rawBotId) : null;
  if (!thread) await refreshReminders(c,a.owner,null);
  const offset = Number(cursor ?? 0);
  const { rows } = await c.query<BotInboxItem & { total: number; crm: number; prefill: number; reply: number; decision: number }>(
    projection + ` SELECT source||':'||id AS key,source AS "sourceKind",id AS "sourceId",kind AS "subKind",version AS "sourceVersion",
      bot AS "botId",coalesce(meta->>'severity',CASE WHEN priority=10 THEN 'warn' ELSE 'info' END) AS severity,
      priority,title,summary,occurred AS "occurredAt",expires AS "expiresAt",read_at AS "readAt",
      coalesce(meta#>'{draftMeta,evidenceRefs}','[]') AS "evidenceRefs",meta || jsonb_build_object('notifiedAt',notified_at) AS meta,
      (count(*) OVER())::int AS total,(count(*) FILTER(WHERE priority=40) OVER())::int AS crm,
      (count(*) FILTER(WHERE priority=30) OVER())::int AS prefill,(count(*) FILTER(WHERE priority IN (10,12)) OVER())::int AS reply,
      (count(*) FILTER(WHERE priority=20) OVER())::int AS decision
      FROM pending WHERE ($5::uuid IS NULL OR bot IS NULL OR bot=$5)
        AND ($6::text IS NULL OR (source='silent_outbox' AND meta->>'threadId'=$6
          AND meta->>'autoSendStatus' IS NULL AND meta->>'autoSendEligible'='false'))
      ORDER BY priority,occurred DESC,source,id LIMIT $3 OFFSET $4`, [...ownerKey(a),limit,offset,botFilter,thread]);
  const { total=0, crm=0, prefill=0, reply=0, decision=0 } = rows[0] ?? {};
  return { items: rows.map(({ total:_t, crm:_c, prefill:_p, reply:_r, decision:_d, ...item }) => item),
    totalPending:total, counts:{ crm,prefill,reply,decision }, nextCursor: offset+limit<total ? String(offset+limit) : null };
}

export async function markInbox(c: PoolClient, a: Actor, input: unknown) {
  fields(input, ["sourceKind","sourceKey","sourceVersion","read","notified","resolution"]);
  const { sourceKind, sourceKey, sourceVersion, read, notified, resolution } = input;
  if (typeof sourceKind !== "string" || typeof sourceKey !== "string" || typeof sourceVersion !== "string" ||
    (read !== undefined && typeof read !== "boolean") || (notified !== undefined && notified !== true) ||
    (resolution !== undefined && resolution !== "rejected")) bad();
  const id = sourceKey.startsWith(sourceKind+":") ? sourceKey.slice(sourceKind.length+1) : sourceKey;
  const key = [...ownerKey(a),sourceKind,id,sourceVersion];
  const item = (await c.query(projection + " SELECT meta FROM pending WHERE source=$3 AND id=$4 AND version=$5",key)).rows[0];
  if (!item) conflict();
  if (resolution && sourceKind === "silent_outbox") {
    const result = await c.query(`UPDATE bot_silent_outbox SET status='cancelled',version=version+1,updated_at=now()
      WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 AND version=$4 AND status IN ('draft_ready','needs_review')`,
      [...ownerKey(a),id,sourceVersion]);
    if (!result.rowCount) conflict();
    return {ok:true};
  }
  if (resolution && sourceKind === "reply_reminder") {
    const result = await c.query(`UPDATE chat_reply_reminders r SET status='dismissed',draft_version=draft_version+1,updated_at=now(),
      draft_text='',draft_meta='{}',draft_lang='',draft_source='' FROM wa_accounts a WHERE r.workspace_id=$1 AND a.member_id=$2
      AND a.workspace_id=r.workspace_id AND a.id=r.wa_account_id AND a.status='active' AND r.id=$3 AND r.draft_version=$4
      AND r.status IN ('due','draft_ready')`, [...ownerKey(a),id,sourceVersion]);
    if (!result.rowCount) conflict();
    return { ok:true };
  }
  if (resolution && sourceKind !== "crm_job_item") bad();
  const marked = await c.query(`INSERT INTO bot_item_marks(workspace_id,owner_member_id,source_kind,source_key,source_version,
    read_at,notified_at,resolution) VALUES($1,$2,$3,$4,$5,CASE WHEN $6 THEN now() END,CASE WHEN $7 THEN now() END,$8)
    ON CONFLICT(workspace_id,owner_member_id,source_kind,source_key,source_version) DO UPDATE SET
    read_at=CASE WHEN $6 IS NULL THEN bot_item_marks.read_at ELSE excluded.read_at END,
    notified_at=coalesce(bot_item_marks.notified_at,excluded.notified_at),updated_at=now(),
    resolution=coalesce(bot_item_marks.resolution,excluded.resolution)
    WHERE $7 IS NOT TRUE OR bot_item_marks.notified_at IS NULL`,[...key,read,notified,resolution]);
  return { ok: !!marked.rowCount };
}
