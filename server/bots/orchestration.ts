import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { BOT_PLAN_MAX_BUDGET, BOT_PLAN_MAX_DEPTH } from "../../src/bot-grants.ts";
import { normalizeBotContextScopeKey, type BotDecisionRecord, type BotOrchestrationPlan,
  type BotOrchestrationStep } from "../../src/bot-types.ts";
import { ApiError } from "../api-error.ts";
import { hash } from "../store.ts";
import { columns, propose, resolveDecision, visibleDecision } from "./decisions.ts";
import { applyQuickAction, cleanText, deny, moduleKey, parseStep, previewQuickAction, savePreview, snapshot } from "./quick-actions.ts";
import { owned, ownerKey, policy, transaction } from "./scheduler.ts";
import { bad, conflict, fields, number, operationUuid, uuid, type Actor } from "./validation.ts";
import { ownedBot } from "./workspace-bots.ts";

const mine = "workspace_id=$1 AND member_id=$2";
const planFields = `id,chat_id AS "chatId",context_scope_key AS "contextScopeKey",manager_bot_id AS "managerBotId",
  goal,status,budget_limit AS "budgetLimit",max_depth AS "maxDepth",decision_id AS "decisionId",approved_by AS "approvedBy",
  approved_at AS "approvedAt",created_at AS "createdAt",updated_at AS "updatedAt"`;

async function loadPlan(c: PoolClient, a: Actor, id: string, lock = false): Promise<BotOrchestrationPlan> {
  const plan = (await c.query<Omit<BotOrchestrationPlan,"steps">>(`SELECT ${planFields} FROM bot_orchestration_plans
    WHERE ${mine} AND id=$3 ${lock ? "FOR UPDATE" : ""}`, [...ownerKey(a),id])).rows[0];
  if (!plan) deny("OBJECT_DENIED");
  const steps = (await c.query<BotOrchestrationStep>(`SELECT step_index AS "stepIndex",input_json AS input,
    CASE WHEN EXISTS(SELECT 1 FROM bot_profiles m JOIN bot_profiles b USING(workspace_id,owner_member_id)
      JOIN bot_policies p USING(workspace_id,owner_member_id)
      WHERE m.workspace_id=$2 AND m.owner_member_id=$3 AND m.id=$4 AND b.id=s.specialist_bot_id
        AND NOT m.paused AND NOT b.paused AND p.kind='crm_daily'
        AND m.scope_version::text=s.effective_grants_json#>>'{versions,manager}'
        AND b.scope_version::text=s.effective_grants_json#>>'{versions,specialist}'
        AND p.version::text=s.effective_grants_json#>>'{versions,policy}')
      THEN output_json END AS output,status,error_message AS "errorMessage",attempt_count AS "attemptCount",
    started_at AS "startedAt",finished_at AS "finishedAt" FROM bot_orchestration_steps s WHERE plan_id=$1 ORDER BY step_index`,
    [id,...ownerKey(a),plan.managerBotId])).rows;
  const remaining = plan.budgetLimit - attempts(steps);
  for (const step of steps) step.retryable = step.status === "failed" && remaining > 0;
  return {...plan,steps};
}

function attempts(steps: BotOrchestrationStep[]) {
  return steps.reduce((sum,step) => sum + step.attemptCount,0);
}

async function checkChat(c: PoolClient, a: Actor, chatId: string, managerId: string, scope: string | null) {
  const chat = await c.query(`SELECT 1 FROM bot_chats WHERE ${owned} AND id=$3 AND bot_id=$4
    AND context_scope_key IS NOT DISTINCT FROM $5 FOR SHARE`,[...ownerKey(a),chatId,managerId,scope]);
  if (!chat.rowCount) deny("OBJECT_DENIED");
}

async function createPlan(c: PoolClient, a: Actor, raw: unknown) {
  fields(raw,["opId","managerBotId","chatId","contextScopeKey","goal","budgetLimit","maxDepth","steps"]);
  const opId = operationUuid(raw.opId);
  const managerId = uuid(raw.managerBotId);
  const chatId = uuid(raw.chatId);
  const scope = raw.contextScopeKey == null ? null : normalizeBotContextScopeKey(raw.contextScopeKey) ?? bad();
  const goal = cleanText(raw.goal,500);
  if (!Array.isArray(raw.steps) || !raw.steps.length) bad();
  const budgetLimit = number(raw.budgetLimit,0);
  if (budgetLimit > BOT_PLAN_MAX_BUDGET || raw.steps.length > budgetLimit) deny("BUDGET_EXCEEDED");
  if (raw.maxDepth !== BOT_PLAN_MAX_DEPTH) deny("DEPTH_EXCEEDED");
  const steps = raw.steps.map(parseStep);
  await checkChat(c,a,chatId,managerId,scope);
  const p = await policy(c,a);
  const bot = await ownedBot(c,a,managerId);
  if (!bot.scopeVersion || !bot.coreGrants?.allowProposals) deny("MANAGER_DENIED");
  const prior = (await c.query(`SELECT payload FROM bot_decisions WHERE ${owned} AND op_id=$3`,
    [...ownerKey(a),opId])).rows[0];
  const digest = hash(raw);
  if (prior) {
    if (prior.payload.planDigest !== digest) conflict();
    return loadPlan(c,a,prior.payload.planId);
  }
  const id = randomUUID();
  const {decisionId} = await propose(c,a,managerId,{opId,runRef:id,kind:"decision_propose",reason:goal,
    payload:{planId:id,planDigest:digest,topic:goal,stepCount:steps.length,budgetLimit},
    versions:{policyVersion:p.version,scopeVersion:bot.scopeVersion,deviceId:""}});
  await c.query(`INSERT INTO bot_orchestration_plans(workspace_id,member_id,id,manager_bot_id,chat_id,context_scope_key,
    goal,budget_limit,max_depth,decision_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'awaiting_approval')`,
    [...ownerKey(a),id,managerId,chatId,scope,goal,budgetLimit,raw.maxDepth,decisionId]);
  for (const [index,step] of steps.entries()) {
    const snap = await snapshot(c,a,managerId,step);
    await c.query(`INSERT INTO bot_orchestration_steps(plan_id,step_index,specialist_bot_id,target_module,action_kind,
      input_json,effective_grants_json) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [id,index,step.specialistBotId,step.targetModule,step.actionKind,step,{versions:snap.versions}]);
  }
  return loadPlan(c,a,id);
}

async function decidePlan(c: PoolClient, a: Actor, id: string, input: unknown) {
  const plan = await loadPlan(c,a,id,true);
  const {decision,deduplicated} = await resolveDecision(c,a,plan.decisionId,input,id);
  if (deduplicated) return plan;
  const approve = decision.state === "applied";
  if (approve) {
    await checkChat(c,a,plan.chatId,plan.managerBotId,plan.contextScopeKey ?? null);
    for (const {input,stepIndex} of plan.steps) {
      const {versions} = await snapshot(c,a,plan.managerBotId,input);
      const valid = await c.query(`SELECT 1 FROM bot_orchestration_steps WHERE plan_id=$1 AND step_index=$2
        AND effective_grants_json->'versions'=$3::jsonb`,[id,stepIndex,versions]);
      if (!valid.rowCount) deny("SOURCE_DENIED");
    }
  }
  const result = await c.query(`UPDATE bot_orchestration_plans SET status=$4,approved_by=$5,
    approved_at=CASE WHEN $5::uuid IS NULL THEN NULL ELSE now() END,updated_at=now()
    WHERE ${mine} AND id=$3 AND status='awaiting_approval'`,[...ownerKey(a),id,approve ? "approved" : "rejected",approve ? a.owner : null]);
  if (!result.rowCount) conflict();
  if (!approve) await c.query("UPDATE bot_orchestration_steps SET status='skipped' WHERE plan_id=$1",[id]);
  return loadPlan(c,a,id);
}

async function audit(c: PoolClient, a: Actor, operation: string, error: ApiError, id?: string, index?: number) {
  await c.query(`INSERT INTO bot_permission_audit(workspace_id,member_id,operation,reason,plan_id,step_index)
    VALUES($1,$2,$3,$4,$5,$6)`,[...ownerKey(a),operation,"code" in error ? error.code : "FORBIDDEN",id,index]);
}

// Commit each artifact before taking the next lock. A disconnected caller can resume a running plan.
async function advance(c: PoolClient, a: Actor, id: string, retry?: number) {
  const plan = await loadPlan(c,a,id,true);
  if (!plan.approvedAt || plan.approvedBy !== a.owner) deny("MEMBER_DENIED");
  const step = plan.steps.find(s => s.status !== "succeeded");
  if (!step || (retry === undefined ? !["approved","running"].includes(plan.status) || step.status !== "pending" :
    plan.status !== "partial_failed" || step.status !== "failed" || step.stepIndex !== retry)) conflict();
  const key = [id,step.stepIndex];
  await c.query("SAVEPOINT dispatch");
  try {
    const used = attempts(plan.steps);
    await checkChat(c,a,plan.chatId,plan.managerBotId,plan.contextScopeKey ?? null);
    const snap = await snapshot(c,a,plan.managerBotId,step.input,
      {attempts:used,budgetLimit:plan.budgetLimit,maxDepth:plan.maxDepth});
    const claimed = await c.query(`UPDATE bot_orchestration_steps SET status='running',started_at=clock_timestamp(),
      attempt_count=attempt_count+1,error_message=NULL,effective_grants_json=$3
      WHERE plan_id=$1 AND step_index=$2 AND effective_grants_json->'versions'=$4::jsonb`,
      [...key,{versions:snap.versions,grants:snap.grants},snap.versions]);
    if (!claimed.rowCount) deny("SOURCE_DENIED");
    const output = step.input.actionKind === "inspect" ? {missingFields:snap.missingFields} :
      await savePreview(c,a,plan.managerBotId,step.input,snap);
    await c.query(`UPDATE bot_orchestration_steps SET status='succeeded',output_json=$3,finished_at=clock_timestamp()
      WHERE plan_id=$1 AND step_index=$2`,[...key,output]);
    const done = step.stepIndex + 1 === plan.steps.length;
    await c.query("UPDATE bot_orchestration_plans SET status=$2,updated_at=now() WHERE id=$1",[id,done ? "completed" : "running"]);
    return done ? loadPlan(c,a,id) : null;
  } catch (error) {
    await c.query("ROLLBACK TO SAVEPOINT dispatch");
    const failure = error instanceof ApiError ? error : new ApiError(503,"这一步暂时无法完成，请重试");
    await c.query(`UPDATE bot_orchestration_steps SET status='failed',started_at=now(),finished_at=clock_timestamp(),
      error_message=$3,attempt_count=attempt_count+$4 WHERE plan_id=$1 AND step_index=$2`,
      [...key,failure.message,attempts(plan.steps) < plan.budgetLimit ? 1 : 0]);
    await c.query("UPDATE bot_orchestration_plans SET status='partial_failed',updated_at=now() WHERE id=$1",[id]);
    return failure.status === 403 ? Object.assign(failure,{stepIndex:step.stepIndex}) : loadPlan(c,a,id);
  }
}

async function pending(c: PoolClient, a: Actor, params: URLSearchParams) {
  const module = moduleKey(params.get("module"));
  const objectId = params.has("objectId") ? cleanText(params.get("objectId")) : null;
  const result = await c.query<BotDecisionRecord & {count:number}>(`SELECT ${columns},count(*) OVER()::int AS count
    FROM bot_decisions d WHERE ${owned} AND state='pending' AND expires_at>now() AND ${visibleDecision} AND (
      EXISTS(SELECT 1 FROM bot_orchestration_plans p JOIN bot_orchestration_steps s ON s.plan_id=p.id
        WHERE p.workspace_id=$1 AND p.member_id=$2 AND p.decision_id=d.id AND p.status='awaiting_approval'
          AND s.target_module=$3 AND ($4::text IS NULL OR s.input_json->>'objectId'=$4))
      OR ($3='crm' AND kind='crm_propose' AND ($4 IS NULL OR payload->'request'->'expectedVersions'->'profiles' ? $4))
      OR ($3='orders' AND kind='orders_prefill_request' AND $4 IS NULL)
      OR ($3='chat' AND EXISTS(SELECT 1 FROM jsonb_array_elements(source_versions->'threads') t
        WHERE $4 IS NULL OR t->>'threadId'=$4)))
    ORDER BY created_at DESC,id LIMIT 50`,[...ownerKey(a),module,objectId]);
  return {count:result.rows[0]?.count ?? 0,decisions:result.rows.map(({count:_,...decision}) => decision)};
}

export async function orchestration(a: Actor, method: string, path: string, params: URLSearchParams, body?: unknown) {
  const route = /^\/plans\/([^/]+)(?:\/(resolve|execute|steps\/(\d+)\/retry))?$/.exec(path);
  const id = route && uuid(route[1]);
  const action = route?.[2];
  try {
    if (method === "GET") {
      if (path === "/decisions/pending") return await transaction(a,c => pending(c,a,params));
      if (id && !action) return await transaction(a,c => loadPlan(c,a,id));
      if (path === "/plans") return await transaction(a,async c => {
        const {rows} = await c.query(`SELECT id FROM bot_orchestration_plans WHERE ${mine} AND chat_id=$3
          ORDER BY created_at DESC LIMIT 20`,[...ownerKey(a),uuid(params.get("chatId"))]);
        const plans = [];
        for (const row of rows) plans.push(await loadPlan(c,a,row.id));
        return {plans};
      });
    }
    if (method !== "POST") bad();
    if (path === "/plans") return await transaction(a,c => createPlan(c,a,body));
    if (path === "/quick-actions/preview") return await transaction(a,c => previewQuickAction(c,a,body));
    if (path === "/quick-actions/apply") return await transaction(a,c => applyQuickAction(c,a,body));
    if (!id || !action) bad();
    if (action === "resolve") return await transaction(a,c => decidePlan(c,a,id,body));
    fields(body,[]);
    let retry = route?.[3] === undefined ? undefined : number(Number(route[3]),0);
    for (;;) {
      const result = await transaction(a,c => advance(c,a,id,retry));
      if (result instanceof ApiError) throw result;
      if (result) return result;
      retry = undefined;
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      const index = "stepIndex" in error && typeof error.stepIndex === "number" ? error.stepIndex : undefined;
      await transaction(a,c => audit(c,a,action ?? path,error,id ?? undefined,index));
    }
    throw error;
  }
}
