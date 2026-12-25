import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { intersectBotGrants, type BotGrantDenial } from "../../src/bot-grants.ts";
import { BOT_QUICK_FIELDS, type BotDiffPreview, type BotFieldDiff, type BotOrchestrationStepInput,
  type BotQuickModule } from "../../src/bot-types.ts";
import type { VelaCoreMutationScope } from "../../src/bot-tools.ts";
import { orderCompanyId } from "../../src/companies.ts";
import { migrateLegacyCrm } from "../../src/crm-migration.ts";
import { ApiError } from "../api-error.ts";
import { direct } from "../chat/takeover.ts";
import { readEntities } from "../crm/sidecar.ts";
import { executeCrmActionsTx } from "../crm/store.ts";
import { editRecordTx } from "../kb/store.ts";
import { hash, store, workspaceId } from "../store.ts";
import { chatWriteTx } from "./chat-tools.ts";
import { accountScope, companyScope } from "./core.ts";
import { customerIdsTx } from "./crm-tools.ts";
import { readToolReceiptTx, saveToolReceiptTx } from "./receipts.ts";
import { owned, ownerKey, policy } from "./scheduler.ts";
import { bad, conflict, fields, uuid, type Actor } from "./validation.ts";
import { ownedBot } from "./workspace-bots.ts";
import { workspaceWriteTx } from "./workspace-tools.ts";

const quickTool = "bot_quick_apply";

export function deny(code: BotGrantDenial): never {
  throw Object.assign(new ApiError(403, code === "BUDGET_EXCEEDED" ? "已超出计划预算" :
    code === "DEPTH_EXCEEDED" ? "只允许总管直接分派一次" : "当前权限或资料范围不允许这项操作"), { code });
}

export function moduleKey(key: unknown): BotQuickModule {
  if (key === "chat" || key === "crm" || key === "orders" || key === "kb") return key;
  bad();
}

export function cleanText(value: unknown, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || value.length > max) bad();
  return value.trim();
}

export function parseStep(raw: unknown): BotOrchestrationStepInput {
  fields(raw, ["actionKind","targetModule","objectId","companyId","specialistBotId","changes"]);
  const targetModule = moduleKey(raw.targetModule);
  const {actionKind} = raw;
  if (actionKind !== "inspect" && actionKind !== "preview") bad();
  const step: BotOrchestrationStepInput = { actionKind, targetModule, specialistBotId: uuid(raw.specialistBotId),
    objectId: targetModule === "chat" || targetModule === "kb" ? uuid(raw.objectId) : cleanText(raw.objectId) };
  if (targetModule === "kb") step.companyId = cleanText(raw.companyId);
  else if (raw.companyId !== undefined) bad();
  if (actionKind === "preview") {
    fields(raw.changes, [...BOT_QUICK_FIELDS[targetModule]]);
    if (!Object.keys(raw.changes).length) bad();
    step.changes = Object.fromEntries(Object.entries(raw.changes).map(([key, value]) =>
      [key, cleanText(value, key === "terms" ? 2000 : 200)]));
  } else if (raw.changes !== undefined) bad();
  return step;
}

async function botScope(c: PoolClient, a: Actor, botId: string) {
  const bot = await ownedBot(c,a,botId);
  const g = bot.coreGrants;
  if (bot.paused || bot.legacyGrants || !g?.enabled || !bot.scopeVersion) return;
  return { ...g, writeMode: bot.permissionMode === "plan" ? "propose" as const : g.writeMode,
    scopeVersion: bot.scopeVersion, allowAllCompanies: false, allowAllAccounts: false,
    companyIds: await companyScope(c,g), accountIds: await accountScope(c,a,g,true) };
}

type Limits = { attempts: number; budgetLimit: number; maxDepth: number };
export async function snapshot(c: PoolClient, a: Actor, managerId: string, step: BotOrchestrationStepInput,
  limits: Limits = { attempts: 0, budgetLimit: 1, maxDepth: 1 }) {
  const { targetModule: module, objectId: id, changes, actionKind } = step;
  if (managerId === step.specialistBotId) deny("DEPTH_EXCEEDED");
  const p = await policy(c,a);
  await c.query("SELECT revision FROM workspace_state WHERE workspace_id=$1 FOR UPDATE", [workspaceId]);
  const manager = await botScope(c,a,managerId);
  const specialist = await botScope(c,a,step.specialistBotId);
  const write = actionKind === "preview";
  const {data,revision} = await store.stateTx(c);
  if (!data) deny("OBJECT_DENIED");
  const order = module === "orders" && data.quotes.find(q => q.id === id && q.docType === "order");
  const thread = module === "chat" && (await c.query(`SELECT t.customer_id,t.wa_account_id,t.binding_epoch,
    t.source_rev,t.activity_epoch,w.acl_epoch,w.status FROM chat_threads t JOIN wa_accounts w
    ON w.workspace_id=t.workspace_id AND w.id=t.wa_account_id
    WHERE t.workspace_id=$1 AND w.member_id=$2 AND t.id=$3 AND ${direct} FOR UPDATE OF t`,[...ownerKey(a),id])).rows[0];
  const entry = module === "kb" && (await c.query(`SELECT k.revision,e.data FROM kb_companies k JOIN kb_entries e USING(workspace_id,company_id)
    WHERE workspace_id=$1 AND company_id=$2 AND e.id=$3 FOR UPDATE OF k,e`, [workspaceId,step.companyId,id])).rows[0];
  const visible = module === "orders" ? !!order && !!order.doc : module === "chat" ? !!thread :
    module === "kb" ? !!entry : !!data.customers?.some(v => v.id === id && !v.disabled);
  const permission = intersectBotGrants({ module, access: write ? "write" : "read", manager, specialist,
    memberAllowed: a.user.role === "admin" || a.user.role === "member" && !(write && module === "kb"),
    objectVisible: visible,
    sourceAllowed: module === "kb" ? entry?.data.status === "active" : module !== "chat" ||
      thread?.status === "active" && (!write || !!(manager?.modules.crm && specialist?.modules.crm)),
    ...limits, depth: 1 });
  if (!permission.allowed) deny(permission.reason);
  const grants = permission.grants;
  const versions = { manager: manager?.scopeVersion, specialist: specialist?.scopeVersion, policy: p.version };
  const accounts = grants.accountIds;
  const allowed = module === "kb" ? undefined : await customerIdsTx(c,grants,accounts,true);
  const customer = (key: string) => {
    const item = data.customers?.find(v => v.id === key && !v.disabled);
    if (!item || allowed && !allowed.has(key)) deny("OBJECT_DENIED");
    return item;
  };
  let values: Record<string,string | undefined>;
  let version: unknown;
  let commit: (opId: string) => Promise<VelaCoreMutationScope[]>;
  switch (module) {
    case "crm": {
      const item = customer(id);
      const current = (await readEntities(c,new Set([id]))).profiles[0];
      const profile = current ?? migrateLegacyCrm(data).profiles.find(v => v.customerId === id);
      if (!profile || profile.archivedAt) deny("SOURCE_DENIED");
      version = [item.version,profile.version,!!current];
      const {needs, cityPort, cycle, nextAction} = profile;
      values = {needs,cityPort,cycle,nextAction};
      commit = async opId => {
        await executeCrmActionsTx(c,a.user,{opId,commands:[{kind:"update_profile",customerId:id,patch:changes}],
          expectedVersions:{profiles:{[id]:profile.version}}},{data,customerIds:[id],route:id});
        return ["crm"];
      };
      break;
    }
    case "orders": {
      if (!order || !order.doc || !grants.companyIds.includes(orderCompanyId(order)) ||
          allowed && !allowed.has(order.doc.customerPick?.customerId ?? "")) deny("OBJECT_DENIED");
      const {condition,terms} = order.schemes[0];
      values = {condition,terms};
      version = [revision,order.revision];
      commit = async () => (await workspaceWriteTx(c,a,grants,allowed,"vela_order_update",
        {orderId:id,expectedRevision:order.revision,...changes})).mutatedScopes;
      break;
    }
    case "chat": {
      if (!accounts.includes(thread.wa_account_id)) deny("OBJECT_DENIED");
      if (thread.customer_id) customer(thread.customer_id);
      values = {customerId:thread.customer_id};
      version = [thread,changes && customer(changes.customerId).version];
      commit = async () => (await chatWriteTx(c,a,grants,accounts,"vela_chat_bind_customer",
        {accountId:thread.wa_account_id,threadId:id,expectedBindingEpoch:Number(thread.binding_epoch),...changes})).mutatedScopes;
      break;
    }
    case "kb": {
      const company = step.companyId;
      if (!company || !grants.companyIds.includes(company)) deny("OBJECT_DENIED");
      version = [entry.revision,entry.data];
      values = {topic:entry.data.topic,searchAliases:entry.data.searchAliases};
      commit = async () => {
        await editRecordTx(c,company,"entries",id,() => ({...changes}));
        return ["kb"];
      };
    }
  }
  // Only this owner's receipt for this exact object revision can prove a non-empty field is Bot-authored.
  const targetVersion = hash({module,id,company:step.companyId,version,values});
  const written = changes && module !== "chat" ? (await c.query<{fields:string[]}>(`
    SELECT result_json->'fields' AS fields FROM bot_tool_receipts
    WHERE ${owned} AND tool=$3 AND result_json->>'targetVersion'=$4 LIMIT 1`,
    [...ownerKey(a),quickTool,targetVersion])).rows[0]?.fields : undefined;
  const diff: BotFieldDiff[] = [];
  const missingFields = [];
  for (const field of BOT_QUICK_FIELDS[module]) {
    const before = values[field] ?? null;
    if (!before) missingFields.push(field);
    const after = changes?.[field];
    if (!after || before === after) continue;
    const protectedByManual = !!before && !written?.includes(field);
    diff.push({field,before,after,protectedByManual,
      action:protectedByManual ? "conflict" : before ? "update" : before === null ? "add" : "fill_empty"});
  }
  return { versions, grants, diff, missingFields, commit, targetVersion, digest:hash({versions,targetVersion,diff,step,managerId}) };
}

export async function savePreview(c: PoolClient, a: Actor, managerBotId: string, step: BotOrchestrationStepInput,
  snap: Awaited<ReturnType<typeof snapshot>>): Promise<BotDiffPreview> {
  const { targetModule,objectId,companyId } = step;
  await c.query(`DELETE FROM bot_quick_previews WHERE ${owned} AND expires_at<=now()`,ownerKey(a));
  const previewId = randomUUID();
  const result = await c.query(`INSERT INTO bot_quick_previews(workspace_id,owner_member_id,id,request_json,snapshot_hash)
    VALUES($1,$2,$3,$4,$5) RETURNING expires_at`,[...ownerKey(a),previewId,{managerBotId,step},snap.digest]);
  return {targetModule,objectId,companyId,previewId,expiresAt:result.rows[0].expires_at,diff:snap.diff};
}

export async function previewQuickAction(c: PoolClient, a: Actor, body: unknown) {
  fields(body,["managerBotId","specialistBotId","targetModule","objectId","companyId","changes"]);
  const {managerBotId,...input} = body;
  const step = parseStep({...input,actionKind:"preview"});
  const manager = uuid(managerBotId);
  return savePreview(c,a,manager,step,await snapshot(c,a,manager,step));
}

export async function applyQuickAction(c: PoolClient, a: Actor, body: unknown) {
  fields(body,["previewId","confirmed"]);
  if (body.confirmed !== true) bad();
  const id = uuid(body.previewId);
  const row = (await c.query(`SELECT request_json,snapshot_hash,expires_at<=clock_timestamp() AS expired
    FROM bot_quick_previews WHERE ${owned} AND id=$3 FOR UPDATE`,[...ownerKey(a),id])).rows[0];
  if (!row) deny("OBJECT_DENIED");
  if (row.expired) conflict();
  const {managerBotId,step} = row.request_json;
  const snap = await snapshot(c,a,managerBotId,step);
  const prior = await readToolReceiptTx(c,a,quickTool,id,row.snapshot_hash);
  if (prior) return prior.receipt;
  if (snap.digest !== row.snapshot_hash || !snap.diff.length || snap.diff.some(d => d.protectedByManual)) conflict();
  const mutatedScopes = await snap.commit(id);
  const receipt = {opId:id,tool:quickTool,status:"committed" as const,ids:[step.objectId],mutatedScopes};
  const {targetVersion} = await snapshot(c,a,managerBotId,step);
  await saveToolReceiptTx(c,a,quickTool,id,row.snapshot_hash,
    {targetVersion,fields:snap.diff.map(d => d.field)},receipt,mutatedScopes);
  return receipt;
}
