import { randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { BotAutomation, BotProfile, BotTaskKind } from "../../src/bot-types.ts";
import { direct, draftContext, writeDraft } from "../chat/takeover.ts";
import { hash } from "../store.ts";
import { companyScope, accountScope, customerScope, kbSearch } from "./core.ts";
import { applyMemoryTidyTx, propose } from "./decisions.ts";
import { inWindow, owned, ownerKey, policy, prove, schedule } from "./scheduler.ts";
import { bad, conflict, diagnostic, fields, forbidden, matches, operation, operationUuid, uuid, type Actor } from "./validation.ts";
import { ownedBot } from "./workspace-bots.ts";

type Candidate = { kind: string; id: string; version: string; detail: Record<string, unknown> };
type Plan = { bot_id: string; kind: BotTaskKind; source_id: string; config_version: string };
type Automation = Pick<BotAutomation,"scheduleKind"|"intervalMinutes"|"localTime"|"prompt"|"name"|"runIfChanged">;
const taskKey = (a: Actor, row: Plan) => [...ownerKey(a), row.bot_id, row.kind, row.source_id];
const stateKey = owned + " AND bot_id=$3 AND kind=$4 AND source_id=$5";

async function automation(c: PoolClient, a: Actor, plan: Plan) {
  if (plan.kind !== "custom_prompt") return;
  return (await c.query<Automation>(`SELECT name,prompt,run_if_changed AS "runIfChanged",schedule_kind AS "scheduleKind",
    interval_minutes AS "intervalMinutes",local_time AS "localTime" FROM bot_automations WHERE ${owned} AND bot_id=$3
    AND id=$4 AND kind='custom_prompt' AND config_version=$5`,
    [...ownerKey(a), plan.bot_id, plan.source_id, plan.config_version])).rows[0];
}

async function queue(c: PoolClient, a: Actor, bot: BotProfile, plan: Plan, slot: string, pVersion: number,
  trigger: "manual" | "event" | "scheduled") {
  const key = [...taskKey(a, plan), slot];
  const result = await c.query(`INSERT INTO bot_task_runs(workspace_id,owner_member_id,bot_id,kind,source_id,slot_key,
    id,config_version,policy_version,scope_version,doc_revision,trigger,scheduled_at,state)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,clock_timestamp(),'waiting_device')
    ON CONFLICT DO NOTHING RETURNING id,kind,state`,
    [...key, randomUUID(), plan.config_version, pVersion, bot.scopeVersion, bot.docRevision, trigger]);
  if (result.rowCount) return { run: result.rows[0] };
  return { run: (await c.query(`SELECT id,kind,state FROM bot_task_runs WHERE ${stateKey} AND slot_key=$6`, key)).rows[0],
    deduplicated: true };
}

export async function triggerTask(c: PoolClient, a: Actor, input: unknown) {
  fields(input, ["operationId","botId","kind","sourceId","force"]);
  const { kind, force } = input;
  if (force !== undefined && typeof force !== "boolean") bad();
  if (kind !== "look_around" && kind !== "tidy_up" && kind !== "custom_prompt") bad();
  const p = await policy(c, a);
  if (a.device) prove(p, a);
  const bot = await ownedBot(c, a, uuid(input.botId));
  if (bot.paused || kind === "look_around" && !bot.coreGrants?.enabled) forbidden();
  const id = uuid(input.sourceId ?? bot.id);
  if (kind !== "custom_prompt" && id !== bot.id) bad();
  const key = [...ownerKey(a), bot.id, kind, id];
  let configVersion = bot.profileVersion;
  if (kind === "custom_prompt") {
    const custom = (await c.query(`SELECT config_version FROM bot_automations WHERE ${owned}
      AND bot_id=$3 AND id=$4 AND kind='custom_prompt' FOR UPDATE`,[...ownerKey(a), bot.id, id])).rows[0];
    if (!custom) forbidden();
    configVersion = Number(custom.config_version);
  }
  await c.query(`INSERT INTO bot_task_state(workspace_id,owner_member_id,bot_id,kind,source_id,config_version)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [...key, configVersion]);
  const plan = (await c.query<Plan>(`SELECT * FROM bot_task_state WHERE ${stateKey} FOR UPDATE`, key)).rows[0];
  if (!plan || kind === "custom_prompt" && !await automation(c, a, plan)) bad();
  return queue(c, a, bot, plan, "manual/" + operation(input.operationId), p.version, "manual");
}

async function due(c: PoolClient, a: Actor, version: number, now: Date) {
  const accounts = (await c.query(`SELECT r.id,r.trigger_message_id,r.draft_version,a.takeover_bot_id,a.takeover_version,
    a.takeover_policy FROM wa_accounts a JOIN chat_reply_reminders r ON r.workspace_id=a.workspace_id AND r.wa_account_id=a.id
    JOIN bot_profiles b ON b.workspace_id=a.workspace_id AND b.owner_member_id=a.member_id AND b.id=a.takeover_bot_id
    JOIN bot_policies p ON p.workspace_id=a.workspace_id AND p.owner_member_id=a.member_id AND p.kind='crm_daily'
    JOIN chat_threads t ON t.id=r.thread_id AND t.workspace_id=r.workspace_id AND t.wa_account_id=a.id
    WHERE a.workspace_id=$1 AND a.member_id=$2 AND a.status='active' AND a.takeover_mode<>'off' AND NOT b.paused
      AND ${direct} AND r.activity_epoch=t.activity_epoch AND a.reminder_enabled_at IS NOT NULL
      AND (b.core_grants @> '{"schemaVersion":2,"allowAllAccounts":true}' OR
        (b.core_grants->'accountIds' ? a.id::text AND
          p.approved_accounts @> jsonb_build_array(jsonb_build_object('accountId',a.id,'aclEpoch',a.acl_epoch))))
      AND b.core_grants @> '{"enabled":true,"modules":{"chat":true}}'
      AND r.status IN ('pending','due') AND r.due_at<=now() AND NOT EXISTS(SELECT 1 FROM bot_task_runs x
        WHERE x.workspace_id=$1 AND x.owner_member_id=$2 AND x.bot_id=b.id AND x.kind='reply_draft' AND x.source_id=r.id
        AND x.slot_key=concat(r.trigger_message_id,'/',r.draft_version,'/',a.takeover_version))
    ORDER BY r.due_at,r.id LIMIT 20`, ownerKey(a))).rows;
  for (const r of accounts) {
    if (!inWindow(now, r.takeover_policy)) continue;
    const bot = await ownedBot(c, a, r.takeover_bot_id);
    await queue(c, a, bot, { bot_id: bot.id, kind: "reply_draft", source_id: r.id, config_version: r.takeover_version },
      [r.trigger_message_id, r.draft_version, r.takeover_version].join("/"), version, "event");
    break;
  }
  const ready = await c.query<Plan>(`SELECT s.* FROM bot_task_state s JOIN bot_profiles b ON b.workspace_id=s.workspace_id
    AND b.owner_member_id=s.owner_member_id AND b.id=s.bot_id WHERE s.workspace_id=$1 AND s.owner_member_id=$2
    AND NOT b.paused AND s.next_due_at<=clock_timestamp() AND s.armed_version=s.config_version
    ORDER BY s.next_due_at,s.bot_id,s.source_id LIMIT 4`, ownerKey(a));
  for (const row of ready.rows) {
    if (row.kind === "reply_draft") continue;
    const bot = await ownedBot(c, a, row.bot_id);
    const auto = await automation(c, a, row);
    const { slot, due, inside } = schedule(now, bot, row.kind, auto);
    await c.query(`UPDATE bot_task_state SET next_due_at=$6,last_checked_at=now(),last_slot=$7,updated_at=now()
      WHERE ${stateKey}`, [...taskKey(a,row), due, slot]);
    if (inside && (auto || row.kind !== "custom_prompt")) await queue(c,a,bot,row,slot,version,"scheduled");
  }
}

async function changes(c: PoolClient, a: Actor, bot: BotProfile, row: Plan, cutoff: Date) {
  const key = [...taskKey(a, row), cutoff];
  const seen = `SELECT x.* FROM candidates x LEFT JOIN bot_task_seen s ON s.workspace_id=$1 AND s.owner_member_id=$2
    AND s.bot_id=$3 AND s.kind=$4 AND s.source_id=$5 AND s.entity_kind=x.kind AND s.entity_id=x.id
    WHERE x.version IS DISTINCT FROM s.seen_version`;
  if (row.kind === "tidy_up") {
    return (await c.query<Candidate>(`WITH candidates AS (SELECT 'message' AS kind,id::text,md5(content) AS version,
      jsonb_build_object('role',role,'text',left(content,500)) AS detail,created_at FROM bot_chat_messages
      WHERE ${owned} AND bot_id=$3 AND created_at<=$6 AND status='done' AND role IN ('user','assistant'))
      ${seen} ORDER BY x.created_at,x.id LIMIT 21`, key)).rows;
  }
  const g = bot.coreGrants!;
  if (!g.enabled) return [];
  const accounts = await accountScope(c, a, g);
  const customer = customerScope("p.customer_id", "$7", "$8");
  const rows = await c.query<Candidate>(`WITH candidates AS (
    SELECT 'thread' AS kind,t.id::text,concat_ws('/',a.acl_epoch,t.binding_epoch,t.source_rev,
      t.last_message_at <= $6::timestamptz-interval '7 days') AS version,
      jsonb_build_object('accountId',a.id,'needsReply',t.needs_reply) AS detail
    FROM chat_threads t JOIN wa_accounts a ON a.workspace_id=t.workspace_id AND a.id=t.wa_account_id
    WHERE t.workspace_id=$1 AND a.id=ANY($7) AND ${direct} AND t.updated_at<=$6 AND $9
    UNION ALL SELECT 'reminder',r.id::text,concat_ws('/',r.status,r.draft_version,r.activity_epoch),jsonb_build_object('threadId',t.id)
    FROM chat_reply_reminders r JOIN chat_threads t ON t.id=r.thread_id AND t.wa_account_id=r.wa_account_id
    WHERE r.workspace_id=$1 AND t.wa_account_id=ANY($7) AND ${direct} AND r.due_at<=$6 AND $9
      AND r.status IN ('pending','due','draft_ready') AND t.activity_epoch=r.activity_epoch
    UNION ALL SELECT 'customer',p.customer_id,concat_ws('/',p.version,p.next_followup<=($6::timestamptz)::date::text),
      jsonb_build_object('tier',p.tier,'nextFollowup',p.next_followup) FROM crm_profiles p
    WHERE p.workspace_id=$1 AND p.archived_at IS NULL AND p.updated_at<=$6 AND $10 AND ${customer}
    UNION ALL SELECT 'opportunity',p.id,concat_ws('/',p.version,p.next_followup<=($6::timestamptz)::date::text),
      jsonb_build_object('customerId',p.customer_id,'stage',p.stage)
      FROM crm_opportunities p WHERE p.workspace_id=$1 AND $10 AND ${customer}
    UNION ALL SELECT 'order',h.quote_id,h.revision::text,jsonb_build_object('companyId',r.data->>'companyId')
      FROM quote_heads h JOIN quote_revisions r USING(workspace_id,quote_id,revision)
      WHERE h.workspace_id=$1 AND $11 AND r.data->>'companyId'=ANY($12) AND r.created_at<=$6
      AND ${customerScope("r.data#>>'{doc,customerPick,customerId}'", "$7", "$8")}
    UNION ALL SELECT 'kb',company_id,revision::text,'{}'::jsonb FROM kb_companies
      WHERE workspace_id=$1 AND $13 AND company_id=ANY($12) AND updated_at<=$6)
    ${seen} ORDER BY x.kind,x.id LIMIT 21`,
    [...key, accounts, g.allowAllCustomers, g.modules.chat, g.modules.crm, g.modules.orders, await companyScope(c, g), g.modules.kb]);
  return rows.rows;
}

async function prepare(c: PoolClient, a: Actor, bot: BotProfile, row: Plan, cutoff: Date, lock = false) {
  const g = bot.coreGrants!;
  if (row.kind === "reply_draft") {
    const ctx = await draftContext(c,a,row.source_id,lock);
    if (!ctx || ctx.botId !== bot.id || ctx.mode === "off" || ctx.policyVersion !== row.config_version ||
      !g.modules.chat || !(await accountScope(c,a,g)).includes(ctx.accountId) || !inWindow(new Date(),ctx.policy)) return;
    const companies = await companyScope(c, g);
    const knowledge = g.modules.kb && companies.length === 1 && ctx.text.trim()
      ? await kbSearch(c, companies[0], "fact", ctx.text.trim().split(/\s+/)[0].slice(0,100), 3) : [];
    return { candidates: [], ctx, input: { reminder: ctx, knowledge } };
  }
  const auto = await automation(c,a,row);
  const state = (await c.query(`SELECT 1 FROM bot_task_state WHERE ${stateKey} AND config_version=$6`,
    [...taskKey(a,row), row.config_version])).rowCount;
  if (!state || row.kind === "custom_prompt" && !auto || row.kind === "look_around" && !g.enabled) return;
  const changed = await changes(c,a,bot,row,cutoff);
  const candidates = changed.slice(0,20);
  while (candidates.length && Buffer.byteLength(JSON.stringify(candidates)) > 18000) candidates.pop();
  if (!candidates.length && changed.length) conflict();
  const input = row.kind === "tidy_up" ? { messages: candidates, baseRevision: bot.docRevision } :
    { changes: candidates, hasMore: changed.length > candidates.length, focus: bot.lookAround?.focus, prompt: auto?.prompt };
  return { candidates, auto, input };
}

export async function claimTask(c: PoolClient, a: Actor) {
  const p = await policy(c, a);
  prove(p, a);
  if ((await c.query(`SELECT 1 FROM bot_runs WHERE ${owned} AND state='leased'
    UNION ALL SELECT 1 FROM bot_task_runs WHERE ${owned} AND state='leased'`, ownerKey(a))).rowCount) return;
  const now: Date = (await c.query("SELECT clock_timestamp() AS t")).rows[0].t;
  await c.query("SET LOCAL work_mem='2MB'; SET LOCAL statement_timeout='2s'");
  await due(c, a, p.version, now);
  const queue = await c.query(`SELECT * FROM bot_task_runs WHERE ${owned} AND state IN ('waiting_device','retry_wait')
    AND (next_attempt_at IS NULL OR next_attempt_at<=clock_timestamp())
    ORDER BY (trigger='event') DESC, scheduled_at,id LIMIT 5`, ownerKey(a));
  for (const row of queue.rows) {
    const bot = await ownedBot(c,a,row.bot_id);
    const key = [...ownerKey(a), row.id];
    if (row.trigger === "scheduled") {
      const auto = await automation(c,a,row);
      const current = schedule(now,bot,row.kind,auto);
      if (current.slot !== row.slot_key || !current.inside) {
        await c.query(`UPDATE bot_task_runs SET state='expired',finished_at=now() WHERE ${owned} AND id=$3`,key);
        continue;
      }
    }
    if (!(await c.query(`SELECT 1 FROM bot_task_runs WHERE ${owned} AND id=$3
      AND state IN ('waiting_device','retry_wait') FOR UPDATE SKIP LOCKED`,key)).rowCount) continue;
    const prepared = !bot.paused && row.policy_version === p.version && Number(row.scope_version) === bot.scopeVersion &&
      Number(row.doc_revision) === bot.docRevision ? await prepare(c,a,bot,row,now) : undefined;
    const skip = prepared && row.kind !== "reply_draft" && !prepared.candidates.length &&
      !(row.kind === "custom_prompt" && (row.trigger === "manual" || !prepared.auto?.runIfChanged));
    if (!prepared || skip) {
      await c.query(`UPDATE bot_task_runs SET state=$4,finished_at=now() WHERE ${owned} AND id=$3`,
        [...key, skip ? "skipped_no_change" : "cancelled"]);
      continue;
    }
    const leaseToken = randomBytes(32).toString("hex");
    const lease = await c.query(`UPDATE bot_task_runs SET state='leased',device_id=$4,lease_hash=$5,session_binding=$6,
      cutoff_at=$7,input_digest=$8,generation=generation+1,attempts=attempts+1,started_at=clock_timestamp(),
      lease_until=clock_timestamp()+interval '90 seconds',next_attempt_at=NULL WHERE ${owned} AND id=$3
      RETURNING id AS "runId",bot_id AS "botId",kind,source_id AS "sourceId",slot_key AS "slotKey",trigger,
      generation::float8,lease_until AS "leaseUntil",config_version::float8 AS "configVersion",policy_version AS "policyVersion",
      scope_version::float8 AS "scopeVersion",doc_revision::float8 AS "docRevision",clock_timestamp() AS "serverNow"`,
      [...key, a.device, hash(leaseToken), a.session, now, hash(prepared.input)]);
    return { ...lease.rows[0], leaseToken, payload: { bot, ...prepared.input } };
  }
}

function text(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || value.length > max) bad();
  return value;
}

async function taskCard(c: PoolClient, a: Actor, bot: BotProfile, run: Plan & { id: string; trigger: string },
  name: string, result: string, failed = false) {
  const key = [...ownerKey(a), bot.id];
  const meta = { automationResult: { automationId: run.source_id, automationName: name, botName: bot.name, runId: run.id,
    trigger: run.trigger === "scheduled" ? "schedule" : run.trigger, outcome: failed ? "failed" : "finished",
    result, at: new Date().toISOString() } };
  if (run.kind === "custom_prompt") await c.query(`UPDATE bot_automations SET last_run_at=now(),last_status=$5
    WHERE ${owned} AND bot_id=$3 AND id=$4`, [...key, run.source_id, failed ? "未能完成" : "已完成"]);
  const home = await c.query(`UPDATE bot_chats SET last_message_preview=left($4,120),last_message_at=now(),updated_at=now()
    WHERE ${owned} AND bot_id=$3 AND is_home RETURNING id`, [...key, result]);
  if (!home.rowCount) conflict();
  await c.query(`INSERT INTO bot_chat_messages(workspace_id,owner_member_id,bot_id,id,chat_id,role,status,content,meta_json)
    VALUES($1,$2,$3,$4,$5,'automation_result',$6,$7,$8)`, [...key, run.id, home.rows[0].id, failed ? "error" : "done", result, meta]);
}

export async function taskAction(c: PoolClient, a: Actor, id: string, action: string, body: unknown) {
  fields(body, action === "commit" ? ["operationId","result"] : action === "renew" ? ["stage"] : ["reason","errorDetail"]);
  const key = [...ownerKey(a), uuid(id)];
  const snapshot = (await c.query(`SELECT * FROM bot_task_runs WHERE ${owned} AND id=$3`, key)).rows[0];
  if (!snapshot) forbidden();
  const receiptHash = hash(body);
  const before = await ownedBot(c,a,snapshot.bot_id,false);
  if (snapshot.device_id !== a.device || snapshot.session_binding !== a.session ||
    Number(snapshot.generation) !== a.generation || !matches(snapshot.lease_hash, a.lease)) conflict();
  const prepared = action === "commit" && snapshot.state === "leased" ?
    await prepare(c,a,before,snapshot,snapshot.cutoff_at,true) : undefined;
  const p = await policy(c,a);
  prove(p,a);
  const bot = await ownedBot(c,a,snapshot.bot_id);
  if (snapshot.kind === "custom_prompt" && !(await c.query(`SELECT 1 FROM bot_automations
    WHERE ${owned} AND id=$3 AND bot_id=$4 AND config_version=$5 FOR UPDATE`,
    [...ownerKey(a),snapshot.source_id,bot.id,snapshot.config_version])).rowCount) conflict();
  const row = (await c.query(`SELECT *,lease_until>clock_timestamp() AS valid FROM bot_task_runs WHERE ${owned} AND id=$3 FOR UPDATE`,
    key)).rows[0];
  if (!row || row.device_id !== a.device || row.session_binding !== a.session || Number(row.generation) !== a.generation ||
    !matches(row.lease_hash, a.lease) || row.policy_version !== p.version || Number(row.scope_version) !== bot.scopeVersion) conflict();
  if (action === "commit" && row.receipt?.digest === receiptHash) return { ...row.receipt.result, deduplicated: true };
  if (row.state !== "leased" || !row.valid || bot.paused || Number(row.doc_revision) !== bot.docRevision) conflict();
  if (action === "renew") {
    const lease = await c.query(`UPDATE bot_task_runs SET lease_until=least(clock_timestamp()+interval '90 seconds',
      started_at+interval '180 seconds') WHERE ${owned} AND id=$3 AND lease_until>clock_timestamp()
      RETURNING id AS "runId",lease_until AS "leaseUntil",generation::float8,clock_timestamp() AS "serverNow"`, key);
    if (!lease.rowCount) conflict();
    return lease.rows[0];
  }
  if (action === "release") {
    const { reason } = body;
    if (typeof reason !== "string" || !["device_busy","paused","sleeping","cancelled","retry_later","completed","failed"].includes(reason)) bad();
    const detail = diagnostic(body.errorDetail);
    const retry = ["device_busy","sleeping","retry_later"].includes(reason) && row.attempts < 4;
    const state = retry ? "retry_wait" : reason === "cancelled" || reason === "paused" ? "cancelled" : "failed";
    const result = await c.query(`UPDATE bot_task_runs SET state=$4,lease_until=NULL,lease_hash=NULL,session_binding=NULL,
      finished_at=CASE WHEN $4<>'retry_wait' THEN now() END,receipt=$5,
      next_attempt_at=CASE WHEN $4='retry_wait' THEN clock_timestamp()+make_interval(secs=>$6) END
      WHERE ${owned} AND id=$3 AND lease_until>clock_timestamp() RETURNING id AS "runId",state`,
      [...key, state, { reason, detail }, [30,120,600][row.attempts - 1] ?? 600]);
    if (!result.rowCount) conflict();
    if (state === "failed" && row.kind === "custom_prompt") await taskCard(c,a,bot,row,"自定义任务",detail || "任务未能完成",true);
    return result.rows[0];
  }
  const opId = operationUuid(body.operationId);
  if (!prepared || hash(prepared.input) !== row.input_digest || before.profileVersion !== bot.profileVersion) conflict();
  const result = body.result;
  let state = "completed";
  const versions = { scopeVersion: bot.scopeVersion!, policyVersion: p.version, deviceId: a.device };
  if (row.kind === "reply_draft") {
    if (!prepared.ctx) conflict();
    await writeDraft(c,a,bot,prepared.ctx,result);
  } else {
    fields(result, row.kind === "tidy_up" ? ["summary","memory","baseRevision"] :
      row.kind === "look_around" ? ["summary","proposals"] : ["summary"]);
    const summary = text(result.summary,4000);
    let name = prepared.auto?.name ?? "巡视";
    if (row.kind === "tidy_up") {
      name = "整理记忆";
      const memory = text(result.memory,12000);
      if (result.baseRevision !== undefined && result.baseRevision !== bot.docRevision) conflict();
      if (memory === bot.memory) state = "skipped_no_change";
      else {
        const addition = memory.slice(bot.memory.length).trim();
        const lowRisk = bot.tidyUp?.autoApplyLowRisk && memory.startsWith(bot.memory) && addition.length <= 160 &&
          /^(?:偏好|用户偏好|回复偏好)[：:]\s*(?:简洁|详细|中文|英文|中英双语|使用表格)[。.]?$/.test(addition) &&
          prepared.candidates.some(v => v.detail.role === "user" && String(v.detail.text).trim() === addition);
        if (/(?:sk-[a-z0-9_-]{12,}|password\s*[:=]|密码[：:]|私钥|BEGIN PRIVATE KEY)/i.test(memory)) bad();
        const payload = { memory, baseRevision: bot.docRevision, summary };
        if (lowRisk) await applyMemoryTidyTx(c,a,bot,opId,payload);
        else {
          await propose(c,a,bot.id,{ opId, runRef: id, kind: "memory_tidy", reason: summary.slice(0,400), payload, versions });
          state = "needs_review";
        }
      }
    } else if (row.kind === "look_around" && result.proposals !== undefined) {
      if (!Array.isArray(result.proposals) || result.proposals.length>10) bad();
      for (const [i,item] of result.proposals.entries()) {
        fields(item, ["topic","summary","severity"]);
        const topic = text(item.topic,100);
        const detail = text(item.summary,600);
        if (item.severity !== undefined && item.severity !== "info" && item.severity !== "warn" && item.severity !== "high") bad();
        await propose(c,a,bot.id,{ opId: operationUuid(opId+"-"+i), runRef:id, kind:"decision_propose", reason:topic,
          payload:{ topic, summary:detail, severity:item.severity }, versions });
        state = "needs_review";
      }
    }
    for (const v of prepared.candidates) await c.query(`INSERT INTO bot_task_seen(workspace_id,owner_member_id,bot_id,
      kind,source_id,entity_kind,entity_id,seen_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(workspace_id,owner_member_id,bot_id,kind,source_id,entity_kind,entity_id)
      DO UPDATE SET seen_version=excluded.seen_version,touched_at=now()`, [...taskKey(a,row), v.kind, v.id, v.version]);
    if (state !== "skipped_no_change") await taskCard(c,a,bot,row,name,summary);
  }
  const receipt = { runId: id, state };
  const saved = await c.query(`UPDATE bot_task_runs SET state=$4,receipt=$5,finished_at=clock_timestamp(),lease_until=NULL
    WHERE ${owned} AND id=$3 AND state='leased' AND lease_until>clock_timestamp()`,
    [...key, state, { digest:receiptHash, result:receipt }]);
  if (!saved.rowCount) conflict();
  return receipt;
}
