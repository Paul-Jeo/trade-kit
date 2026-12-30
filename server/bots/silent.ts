import type { PoolClient } from "pg";
import type { BotCoreGrants, BotSilentFollowupsResponse } from "../../src/bot-types.ts";
import { computeDueFollowup, computeSilentDays, type CrmEvidenceRef } from "../../src/crm-domain.ts";
import { deliveryMeta, direct, platformSql, validateDraft } from "../chat/takeover.ts";
import type { WriteResult } from "./core.ts";
import type { Source } from "./decisions.ts";
import { pendingSilentDrafts } from "./inbox.ts";
import { dayKey, ownerKey, policy, scheduleTimeZone } from "./scheduler.ts";
import { bad, conflict, forbidden, type Actor } from "./validation.ts";

export async function proposeFollowupTx(c: PoolClient, a: Actor, botId: string, g: BotCoreGrants,
  accounts: string[], args: Record<string,unknown>, refs: (Source & {ref: CrmEvidenceRef})[]): Promise<WriteResult> {
  const {threadId,customerId,accountId} = args;
  const {text,language,zhReference,riskFlags,confidence} = validateDraft({
    text:args.text,language:args.language,zhReference:args.zhReference });
  if ((!threadId && !customerId) || !zhReference.trim()) bad();
  const companyId = args.companyId ?? (!g.allowAllCompanies && g.companyIds.length === 1 ? g.companyIds[0] : null);
  if (!g.allowAllCompanies && !companyId) forbidden();
  const {rows} = await c.query(`SELECT t.id,t.customer_id,t.wa_account_id,t.peer_jid,t.peer_name,t.activity_epoch,
      t.source_rev,t.binding_epoch,a.acl_epoch,a.takeover_policy,${platformSql} AS platform
    FROM chat_threads t JOIN wa_accounts a ON a.workspace_id=t.workspace_id AND a.id=t.wa_account_id
    JOIN workspace_state ws ON ws.workspace_id=t.workspace_id
    WHERE t.workspace_id=$1 AND a.member_id=$2 AND a.id=ANY($3::uuid[]) AND a.status='active' AND ${direct}
      AND ($4::uuid IS NULL OR t.id=$4) AND ($5::text IS NULL OR t.customer_id=$5) AND t.customer_id IS NOT NULL
      AND NOT t.needs_reply AND t.last_message_at<=now()
      AND ws.data->'customers' @> jsonb_build_array(jsonb_build_object('id',t.customer_id,'disabled',false))
      AND ($6::text IS NULL OR EXISTS (SELECT FROM jsonb_array_elements(ws.data->'companies') v
        WHERE v->>'id'=$6 AND v->>'disabled' IS DISTINCT FROM 'true'))
      AND NOT EXISTS (SELECT FROM crm_profiles p WHERE p.workspace_id=t.workspace_id AND p.customer_id=t.customer_id
        AND (p.archived_at IS NOT NULL OR p.do_not_contact))
      AND NOT EXISTS (SELECT FROM chat_reply_reminders r WHERE r.workspace_id=t.workspace_id AND r.thread_id=t.id
        AND r.status IN ('pending','due','draft_ready'))
    ORDER BY t.id LIMIT 2 FOR UPDATE OF t FOR SHARE OF ws`,
    [...ownerKey(a),accountId ? [accountId] : accounts,threadId,customerId,companyId]);
  const ctx = rows[0];
  if (!ctx || refs.some(r => r.accountId !== ctx.wa_account_id || r.threadId !== ctx.id ||
    r.aclEpoch !== ctx.acl_epoch || r.bindingEpoch !== ctx.binding_epoch || r.sourceRev !== ctx.source_rev)) forbidden();
  if (rows.length > 1) conflict();
  // Customers are workspace-wide. Where orders identify sellers, require a matching seller.
  if (companyId && (await c.query(`SELECT 1 FROM quote_heads h JOIN quote_revisions r USING(workspace_id,quote_id,revision)
    WHERE h.workspace_id=$1 AND r.data#>>'{doc,customerPick,customerId}'=$2
    HAVING count(*)>0 AND count(*) FILTER (WHERE r.data->>'companyId'=$3)=0`,
    [ownerKey(a)[0],ctx.customer_id,companyId])).rowCount) forbidden();

  // Serialize different threads for one owner with the same policy lock used by silent activation.
  await policy(c,a);
  if ((await c.query(`SELECT 1 ${pendingSilentDrafts} AND o.customer_id=$3 LIMIT 1`,
    [...ownerKey(a),ctx.customer_id])).rowCount) conflict();
  const meta = deliveryMeta("off",ctx.takeover_policy,ctx.platform,text,riskFlags);
  const draft = (await c.query(`INSERT INTO bot_silent_outbox(workspace_id,owner_member_id,bot_id,account_id,thread_id,
    customer_id,peer_jid,peer_name,platform,draft_text,zh_reference,language,risk_flags,activity_epoch,audit_meta,
    scheduled_send_at,id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),gen_random_uuid(),'needs_review')
    RETURNING id AS "draftId",version::float8 AS "draftVersion",thread_id AS "threadId",customer_id AS "customerId",status`,
    [...ownerKey(a),botId,ctx.wa_account_id,ctx.id,ctx.customer_id,ctx.peer_jid,ctx.peer_name,ctx.platform,text,zhReference,
      language,JSON.stringify(meta.riskFlags),ctx.activity_epoch,{...meta,manualDraft:true,proactive:true,confidence,companyId,
        sourceRev:ctx.source_rev,aclEpoch:ctx.acl_epoch,bindingEpoch:ctx.binding_epoch,evidenceRefs:refs.map(r=>r.ref)}])).rows[0];
  return {data:draft,status:"proposed",ids:[draft.draftId],mutatedScopes:["bots","chat"]};
}

export async function silentFollowups(c: PoolClient, a: Actor, now = new Date()): Promise<BotSilentFollowupsResponse> {
  const zone = scheduleTimeZone((await policy(c, a)).timeZone);
  const today = dayKey(now, zone);
  const { rows } = await c.query(`WITH threads AS (
    SELECT DISTINCT ON (t.customer_id) t.customer_id,t.id,t.wa_account_id,i.sent_at,
      CASE WHEN w.wa_jid LIKE 'zalo:%' THEN 'zalo' WHEN w.wa_jid LIKE 'meta:%' THEN 'meta' ELSE 'whatsapp' END AS platform
    FROM wa_accounts w JOIN chat_threads t ON t.workspace_id=w.workspace_id AND t.wa_account_id=w.id
    LEFT JOIN LATERAL (SELECT m.sent_at FROM chat_messages m WHERE m.workspace_id=t.workspace_id
      AND m.wa_account_id=w.id AND m.thread_id=t.id AND m.direction='in' AND m.deleted_at IS NULL
      AND m.msg_type NOT IN ('automated_greeting_message','broadcast','revoked')
      AND m.raw_meta->>'broadcast' IS DISTINCT FROM 'true' ORDER BY m.sent_at DESC LIMIT 1) i ON true
    WHERE w.workspace_id=$1 AND w.member_id=$2 AND w.status='active' AND NOT t.is_group
      AND t.peer_jid NOT LIKE '%@broadcast' AND t.customer_id IS NOT NULL
    ORDER BY t.customer_id,i.sent_at DESC NULLS LAST,t.id
  ), followups AS (
    SELECT e.customer_id,max(e.occurred_at) AS last FROM crm_events e
    WHERE e.workspace_id=$1 AND e.kind='followup' AND (e.visibility='workspace_shared' OR EXISTS (
      SELECT 1 FROM wa_accounts w WHERE w.workspace_id=$1 AND w.id=e.account_id AND w.member_id=$2 AND w.status='active'))
    GROUP BY e.customer_id
  )
  SELECT cust->>'id' AS customer_id,cust->>'name' AS name,p.tier,p.legacy_silent_activate,
    coalesce(nullif(p.next_followup,''),o.next_followup) AS next_followup,coalesce(nullif(p.next_action,''),o.next_action) AS next_action,
    o.status,o.paused_resume_date,t.id AS thread_id,t.wa_account_id,t.platform,t.sent_at,f.last
  FROM workspace_state ws CROSS JOIN LATERAL jsonb_array_elements(ws.data->'customers') cust
  LEFT JOIN crm_profiles p ON p.workspace_id=$1 AND p.customer_id=cust->>'id'
  LEFT JOIN crm_opportunities o ON o.workspace_id=$1 AND o.customer_id=p.customer_id AND o.is_primary
  LEFT JOIN threads t ON t.customer_id=cust->>'id'
  LEFT JOIN followups f ON f.customer_id=cust->>'id'
  WHERE ws.workspace_id=$1 AND cust->>'disabled' IS DISTINCT FROM 'true'
    AND p.do_not_contact IS NOT TRUE AND p.archived_at IS NULL
    AND (o.status IS NULL OR o.status='open' OR (o.status='paused' AND o.paused_resume_date<=$3))
    AND (t.id IS NOT NULL OR p.owner IN ($2::uuid::text,$4))
  ORDER BY next_followup NULLS LAST,customer_id`, [...ownerKey(a), today, a.user.name]);
  const hints: BotSilentFollowupsResponse["hints"] = [];
  for (const row of rows) {
    const silentDays = computeSilentDays(row.sent_at?.toISOString(), now.toISOString(), zone);
    const dueFollowup = computeDueFollowup({ today, lastFollowupDate: row.last && dayKey(row.last, zone),
      nextFollowup: row.next_followup, tier: row.tier, status: row.status, pausedResumeDate: row.paused_resume_date });
    if (!dueFollowup && !row.legacy_silent_activate && (silentDays === null || silentDays < 7)) continue;
    hints.push({ id: `silent:${row.customer_id}:${today}`, dayKey: today, customerId: row.customer_id, customerName: row.name,
      tier: row.tier, silentDays, dueFollowup, nextFollowup: row.next_followup, nextAction: row.next_action,
      reason: dueFollowup ? "已到跟进日" : "客户沉默待跟进",
      threadId: row.thread_id, accountId: row.wa_account_id, platform: row.platform });
  }
  return { dayKey: today, hints };
}
