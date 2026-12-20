import type { PoolClient } from "pg";
import type { BotSilentFollowupsResponse } from "../../src/bot-types.ts";
import { computeDueFollowup, computeSilentDays } from "../../src/crm-domain.ts";
import { dayKey, ownerKey, policy, scheduleTimeZone } from "./scheduler.ts";
import type { Actor } from "./validation.ts";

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
