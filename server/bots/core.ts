import { activeCompanies } from "../../src/companies.ts";
import { VELA_CORE_MAX_WRITE_ARGS_BYTES, type VelaCoreMutationScope, type VelaCoreToolReceipt } from "../../src/bot-tools.ts";
import { readToolReceiptTx, saveToolReceiptTx } from "./receipts.ts";
import { crmWriteTx, customerIdsTx } from "./crm-tools.ts";
import { workspaceWriteTx, workspaceReadTx } from "./workspace-tools.ts";
import { chatWriteTx } from "./chat-tools.ts";
import { kbReadTx, kbWriteTx } from "./kb-tools.ts";
import { overviewTx } from "./overview-tools.ts";
import { prospectSummary, prospectWriteTx } from "./prospecting-tools.ts";
import { settingsTx, updateTranslationTx } from "./settings-tools.ts";
import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { isVelaCoreToolName, VELA_CORE_TOOL_BY_NAME, VELA_CORE_TOOL_DEFINITIONS, VELA_CORE_MAX_ARGS_BYTES,
  VELA_CORE_MAX_PROPOSE_BYTES, VELA_CORE_MAX_RESULT_BYTES, VELA_CORE_MAX_TURN_BYTES, VELA_CORE_MAX_TURN_CALLS,
  wrapUntrustedToolResult, type VelaCoreToolName } from "../../src/bot-tools.ts";
import { BOT_CHAT_TURN_TIMEOUT_MS, type BotCoreGrants, type BotProfile } from "../../src/bot-types.ts";
import type { CrmActionCommand, CrmEvidenceRef } from "../../src/crm-domain.ts";
import { documentView, orderDocumentTypes } from "../../src/documents.ts";
import { initialWorkspace, totals, type Quote } from "../../src/domain.ts";
import { DEFAULT_KB_PRICING_CONFIG, type KbQuoteRow } from "../../src/kb-types.ts";
import { matchQuoteRows } from "../kb/matcher.ts";
import { direct, draftContext, platformSql, writeDraft } from "../chat/takeover.ts";
import { valid } from "../chat/reminders.ts";
import { readEntities } from "../crm/sidecar.ts";
import { validateRequest } from "../crm/validation.ts";
import { ApiError } from "../api-error.ts";
import { ConcurrencyGate } from "../http/budget.ts";
import { hash, lockWorkspaceTx, store, workspaceId } from "../store.ts";
import { lockSources, propose, type Source } from "./decisions.ts";
import { owned, ownerKey, policy, prove, transaction } from "./scheduler.ts";
import { proposeFollowupTx } from "./silent.ts";
import { ownedBot, patchDocument } from "./workspace-bots.ts";
import { bad, conflict, fields, forbidden, operation, uuid, validate, object, type Actor } from "./validation.ts";

type Evidence = Source & { customerId: string | null; ref: Extract<CrmEvidenceRef, { kind: "message" }> };
type Grant = { owner: string; session: string; device: string; botId: string; scopeVersion: number; policyVersion: number;
  profileVersion: number; purpose: string; runId?: string; expires: number; calls: number; bytes: number;
  evidence: Map<string, Evidence>; cursors: Map<string, { offset: number; digest: string }>; reminders: Map<string, string> };
const grants = new Map<string, Grant>();
const gate = new ConcurrencyGate(1, 2, 2000);
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const token = () => randomBytes(32).toString("base64url");
function limitExceeded(): never { throw new ApiError(429, "本轮工具调用已达到上限"); }
type Args = Record<string, unknown>;

export async function accountScope(c: PoolClient, a: Actor, g: BotCoreGrants, lock = false) {
  if (!g.enabled || !g.allowAllAccounts && !g.accountIds.length) return [];
  const { rows } = await c.query<{ id: string }>(`SELECT a.id FROM wa_accounts a
    WHERE a.workspace_id=$1 AND a.member_id=$2 AND a.status='active' AND ($4 OR a.id=ANY($3))
    ORDER BY a.id ${lock ? "FOR SHARE OF a" : ""}`, [...ownerKey(a), g.accountIds, !!g.allowAllAccounts]);
  return rows.map(x => x.id);
}

export async function companyScope(c: PoolClient, g: BotCoreGrants) {
  if (!g.allowAllCompanies) return g.companyIds;
  const row = (await c.query("SELECT data->'companies' AS companies FROM workspace_state WHERE workspace_id=$1", [workspaceId])).rows[0];
  return activeCompanies(row?.companies ? { ...initialWorkspace(), companies: row.companies } :
    (await store.stateTx(c)).data ?? initialWorkspace()).map(company => company.id);
}

function allowed(a: Actor, g: BotCoreGrants, purpose: string) {
  const interactive = purpose === "chat" || purpose === "manual_automation";
  return VELA_CORE_TOOL_DEFINITIONS.filter(def =>
    (def.module === "decisions" || g.modules[def.module]) &&
    (!def.requiresAdmin || a.user.role === "admin") &&
    (def.access === "read" || interactive && (def.access === "propose" ? g.allowProposals : g.writeMode === "direct")) &&
    (def.name !== "vela_share_create" || g.modules.orders) &&
    (def.name !== "vela_orders_prefill_request" || g.modules.chat)).map(def => def.name);
}

async function checkTask(c: PoolClient, a: Actor, grant: Grant) {
  if (!grant.runId) return;
  const result = await c.query(`SELECT 1 FROM bot_task_runs WHERE ${owned} AND id=$3 AND bot_id=$4 AND (kind=$5 OR
      ($5='manual_automation' AND trigger='manual' AND kind='custom_prompt'))
    AND device_id=$6 AND session_binding=$7 AND generation=$8 AND lease_hash=$9 AND state='leased'
    AND lease_until>clock_timestamp() AND scope_version=$10 AND policy_version=$11`,
    [...ownerKey(a), grant.runId, grant.botId, grant.purpose, a.device, a.session, a.generation, a.lease,
      grant.scopeVersion, grant.policyVersion]);
  if (!result.rowCount) forbidden();
}

async function open(c: PoolClient, a: Actor, input: unknown) {
  fields(input, ["botId","purpose","chatId","runId","expectedScopeVersion","expectedProfileVersion"]);
  const { purpose = "chat" } = input;
  if (purpose !== "chat" && purpose !== "look_around" && purpose !== "custom_prompt" && purpose !== "manual_automation") forbidden();
  const p = await policy(c, a);
  prove(p, a);
  const bot = await ownedBot(c, a, uuid(input.botId));
  if (bot.paused) forbidden("该 Bot 已暂停，请先恢复运行");
  if (!bot.coreGrants?.enabled) forbidden("该 Bot 的中台授权已关闭");
  if (input.expectedScopeVersion !== undefined && input.expectedScopeVersion !== bot.scopeVersion ||
    input.expectedProfileVersion !== undefined && input.expectedProfileVersion !== bot.profileVersion) conflict();
  if (input.chatId && !(await c.query(`SELECT 1 FROM bot_chats WHERE ${owned} AND id=$3 AND bot_id=$4`,
    [...ownerKey(a), uuid(input.chatId), bot.id])).rowCount) forbidden();
  const grant: Grant = { owner: a.owner, session: a.session, device: a.device, botId: bot.id, scopeVersion: bot.scopeVersion!,
    policyVersion: p.version, profileVersion: bot.profileVersion!, purpose, runId: purpose === "chat" || purpose === "manual_automation" && !input.runId ? undefined : uuid(input.runId),
    expires: Date.now() + BOT_CHAT_TURN_TIMEOUT_MS, calls: 0, bytes: 0, evidence: new Map(), cursors: new Map(), reminders: new Map() };
  await checkTask(c, a, grant);
  for (const [k,v] of grants) if (v.expires <= Date.now()) grants.delete(k);
  if (grants.size >= 256 || [...grants.values()].filter(v => v.owner === a.owner).length >= 8) limitExceeded();
  const grantToken = token();
  const g = bot.coreGrants;
  const effectiveScopeSummary = { modules: g.modules, allowAllAccounts: g.allowAllAccounts, allowAllCompanies: g.allowAllCompanies,
    allowAllCustomers: g.allowAllCustomers, allowProposals: g.allowProposals,
    accountIds: await accountScope(c,a,g), companyIds: await companyScope(c,g) };
  grants.set(hash(grantToken), grant);
  return { grantToken, expiresAt: new Date(grant.expires).toISOString(), tools: allowed(a,g,purpose),
    capabilitiesVersion: 2, writeMode: g.writeMode, effectiveScopeSummary };
}

export function core(a: Actor, action: string, input: unknown) {
  return gate.run(() => transaction(a, async c => {
    await c.query("SET LOCAL work_mem='2MB'; SET LOCAL statement_timeout='8000ms'; SET LOCAL lock_timeout='1500ms'");
    if (action === "open") return open(c, a, input);
    fields(input, action === "close" ? ["grantToken"] : ["grantToken","tool","args","opId"]);
    if (typeof input.grantToken !== "string") forbidden();
    const key = hash(input.grantToken);
    const grant = grants.get(key);
    if (!grant || grant.expires <= Date.now() || grant.owner !== a.owner || grant.session !== a.session || grant.device !== a.device) forbidden();
    prove(await policy(c, a, false), a);
    if (action === "close") return { ok: grants.delete(key) };
    if (action !== "call") bad();
    if (++grant.calls > VELA_CORE_MAX_TURN_CALLS) limitExceeded();
    const { tool, args } = input;
    if (!isVelaCoreToolName(tool) || !object(args)) bad();
    const def = VELA_CORE_TOOL_BY_NAME[tool];
    const max = def.access === "write" ? VELA_CORE_MAX_WRITE_ARGS_BYTES :
      def.access === "read" ? VELA_CORE_MAX_ARGS_BYTES : VELA_CORE_MAX_PROPOSE_BYTES;
    if (bytes(args) > max) throw new ApiError(413, "工具参数过大");
    validate(def.inputSchema, args);
    if (tool === "vela_reply_propose" && args.reminderId && (args.threadId || args.customerId || args.accountId || args.companyId)) bad();
    const bot = await ownedBot(c, a, grant.botId, false);
    const raw = bot.coreGrants;
    if (!raw?.enabled || bot.paused || !allowed(a, raw, grant.purpose).includes(tool) ||
      bot.profileVersion !== grant.profileVersion || grant.scopeVersion !== bot.scopeVersion) forbidden();
    const accounts = await accountScope(c, a, raw, true);
    if (args.accountId && !accounts.includes(uuid(args.accountId))) forbidden("该聊天账号不在当前 Bot 的授权范围内");
    if (tool === "vela_share_create" && args.confirmed !== true) forbidden();
    await checkTask(c, a, grant);
    let scopedCustomers: Set<string> | undefined;
    // Proactive drafts use proposal permissions and budgets, but need a durable write receipt.
    const dispatch = tool === "vela_reply_propose" && args.reminderId === undefined ? "write" : def.access;
    if (dispatch === "write") {
      const opId = operation(input.opId);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [JSON.stringify([...ownerKey(a),tool,opId])]);
      if (def.module === "orders" || def.module === "glossary" || tool === "vela_share_create")
        scopedCustomers = await customerIdsTx(c,raw,accounts,true);
      if (def.module !== "chat" && def.module !== "crm" && def.module !== "prospecting" && !tool.startsWith("vela_bot_")) await lockWorkspaceTx(c);
    }
    const g = { ...raw, companyIds: await companyScope(c, raw) };
    if (typeof args.companyId === "string" && !g.companyIds.includes(args.companyId) &&
      !(tool === "vela_company_disable" && g.allowAllCompanies)) forbidden();
    let response: { result: unknown; receipt?: VelaCoreToolReceipt; mutatedScopes?: VelaCoreMutationScope[];
      workspaceRevision?: number; versions?: Record<string, number>; deduplicated?: boolean };
    let advanced = false;
    switch (dispatch) {
      case "read":
        response = { result: await read(c, a, grant, g, accounts, tool, args) };
        break;
      case "propose":
        response = { result: wrapUntrustedToolResult(await proposal(c, a, grant, bot, accounts, tool, args, uuid(input.opId), key)) };
        break;
      case "write": {
        const opId = operation(input.opId);
        const digest = hash({ botId: bot.id, scopeVersion: bot.scopeVersion, args });
        const old = await readToolReceiptTx(c, a, tool, opId, digest);
        if (old) {
          response = { ...old, versions: old.receipt.versions, workspaceRevision: old.receipt.workspaceRevision };
          break;
        }
        const out = await writeTx(c, a, grant, bot, g, accounts, tool, args, opId, scopedCustomers);
        const { data, mutatedScopes, ...meta } = out;
        const result = wrapUntrustedToolResult(data);
        const receipt: VelaCoreToolReceipt = { opId, tool, status: "committed", mutatedScopes, ...meta };
        if (bytes(result) > VELA_CORE_MAX_RESULT_BYTES) throw new ApiError(413, "工具结果过大");
        await saveToolReceiptTx(c, a, tool, opId, digest, result, receipt, mutatedScopes);
        response = { result, receipt, mutatedScopes, workspaceRevision: meta.workspaceRevision, versions: meta.versions };
        advanced = (tool === "vela_bot_update_memory" || tool === "vela_bot_update_soul") &&
          meta.versions?.profileVersion === grant.profileVersion + 1;
        break;
      }
      default: bad();
    }
    const p = await policy(c, a);
    prove(p, a);
    const current = await ownedBot(c, a, grant.botId);
    const expected = grant.profileVersion + Number(advanced);
    if (grant.expires <= Date.now() || grant.policyVersion !== p.version || current.profileVersion !== expected ||
      current.paused || grant.scopeVersion !== current.scopeVersion) forbidden();
    await checkTask(c, a, grant);
    const size = bytes(response.result);
    if (size > VELA_CORE_MAX_RESULT_BYTES) throw new ApiError(413, "工具结果过大，请缩小查询范围");
    if ((grant.bytes += size + bytes(args)) > VELA_CORE_MAX_TURN_BYTES) limitExceeded();
    return { response, advance: advanced ? () => { grant.profileVersion = expected; } : undefined };
  }).then(value => {
    if ("response" in value) {
      value.advance?.();
      return value.response;
    }
    return value;
  }));
}

export type WriteResult = Omit<VelaCoreToolReceipt, "opId" | "tool" | "mutatedScopes" | "status"> & {
  data: unknown; mutatedScopes: VelaCoreMutationScope[]; status?: VelaCoreToolReceipt["status"];
};

async function writeTx(c: PoolClient, a: Actor, grant: Grant, bot: BotProfile, g: BotCoreGrants, accounts: string[],
  tool: VelaCoreToolName, args: Args, opId: string, scopedCustomers?: Set<string>): Promise<WriteResult> {
  switch (tool) {
    case "vela_prospect_save_research":
    case "vela_prospect_ingest_candidates":
    case "vela_prospect_add_evidence":
    case "vela_prospect_save_draft":
      return prospectWriteTx(c,a.owner,g,tool,args);
    case "vela_reply_propose":
      return proposeFollowupTx(c,a,bot.id,g,accounts,args,evidence(grant,args.evidence));
    case "vela_bot_update_memory":
    case "vela_bot_update_soul": {
      prove(await policy(c,a),a);
      if ((await ownedBot(c,a,bot.id)).profileVersion !== grant.profileVersion) conflict();
      const kind = tool === "vela_bot_update_memory" ? "memory" : "soul";
      const saved = await patchDocument(c,a,bot.id,{ ...args, opId, kind });
      const versions = { profileVersion: saved.bot.profileVersion!, docRevision: saved.docRevision };
      return { data: versions, versions, mutatedScopes: ["bots"] };
    }
    case "vela_crm_upsert_customers":
    case "vela_crm_update_customer":
    case "vela_crm_manage_opportunity":
    case "vela_crm_record_event":
    case "vela_crm_manage_tags": {
      const refs = evidence(grant, args.evidence);
      if (refs.some(r => !g.modules.chat || !accounts.includes(r.accountId) || r.customerId !== args.customerId)) forbidden();
      await lockSources(c,a,refs);
      return crmWriteTx(c,a,g,accounts,tool,args,opId,refs.map(r => r.ref));
    }
    case "vela_kb_entry_upsert":
    case "vela_kb_entry_delete":
    case "vela_kb_quote_rows_upsert":
    case "vela_kb_quote_row_delete":
    case "vela_kb_company_config_update":
    case "vela_kb_assets_upsert":
    case "vela_kb_import_preview":
    case "vela_kb_import_apply":
      return kbWriteTx(c,a,tool,args);
    case "vela_chat_bind_customer":
    case "vela_chat_mark_handled":
      return chatWriteTx(c,a,g,accounts,tool,args);
    case "vela_settings_update_translation":
      return updateTranslationTx(c,args);
    case "vela_order_create":
    case "vela_order_update":
    case "vela_order_delete":
    case "vela_order_export_pdf":
    case "vela_share_create":
    case "vela_products_upsert":
    case "vela_products_delete":
    case "vela_glossary_upsert":
    case "vela_glossary_delete":
    case "vela_company_upsert":
    case "vela_company_disable":
    case "vela_template_create":
    case "vela_template_update":
    case "vela_template_publish":
    case "vela_template_disable":
      return workspaceWriteTx(c,a,g,scopedCustomers,tool,args);
    default: bad();
  }
}

export const customerScope = (customer: string, accounts: string, all: string) => `(${all}::boolean OR EXISTS(
  SELECT 1 FROM chat_threads t WHERE t.workspace_id=$1 AND t.wa_account_id=ANY(${accounts}::uuid[])
    AND t.customer_id=${customer} AND ${direct}))`;

async function read(c: PoolClient, a: Actor, grant: Grant, g: BotCoreGrants, accounts: string[], tool: VelaCoreToolName, args: Args) {
  const { cursor, ...filter } = args;
  const digest = hash({ tool, filter, accounts, companies:g.companyIds });
  const page = typeof cursor === "string" ? grant.cursors.get(cursor) : undefined;
  if (cursor && page?.digest !== digest) bad();
  const offset = page?.offset ?? 0;
  const limit = Number(args.limit ?? (tool === "vela_kb_search" ? 5 : tool === "vela_chat_list_accounts" ? 16 : 10));
  const window = [limit + 1, offset];
  const accountIds = args.accountId ? [args.accountId] : accounts;
  const from = args.from ?? null, to = args.to ?? null;
  const start = from ? Date.parse(String(from)) : null, end = to ? Date.parse(String(to)) : null;
  if (start !== null && !Number.isFinite(start) || end !== null && !Number.isFinite(end) ||
    start !== null && end !== null && (start >= end || end-start > 31*86400000)) bad();
  const customer = customerScope("p.customer_id", "$2", "$3");
  const scope = [workspaceId, accounts, g.allowAllCustomers];
  let rows: Args[];
  switch (tool) {
    case "vela_prospect_summary":
      return wrapUntrustedToolResult(await prospectSummary(c,a.owner,g,args,limit));
    case "vela_overview_get":
      return wrapUntrustedToolResult(await overviewTx(c,a,g,accounts,args));
    case "vela_bot_get_self": {
      const { id, name, description, memory, soul, docRevision, profileVersion, scopeVersion } = await ownedBot(c,a,grant.botId,false);
      return wrapUntrustedToolResult({ id, name, description, memory, soul, docRevision, profileVersion, scopeVersion, coreGrants:g });
    }
    case "vela_settings_get":
      return wrapUntrustedToolResult(await settingsTx(c));
    case "vela_products_list":
    case "vela_product_get":
    case "vela_glossary_search":
    case "vela_glossary_list":
    case "vela_companies_list":
    case "vela_company_get":
    case "vela_templates_list":
    case "vela_template_get":
    case "vela_crm_list_tags": {
      const list = await workspaceReadTx(c,g,accounts,tool,args);
      if (!Array.isArray(list)) return wrapUntrustedToolResult(list);
      rows = list.slice(offset,offset+limit+1);
      break;
    }
    case "vela_chat_list_accounts":
      rows = (await c.query(`SELECT a.id AS "accountId",left(label,120) AS label,${platformSql} AS platform,last_seen_at AS "lastSeenAt"
        FROM wa_accounts a WHERE workspace_id=$1 AND member_id=$2 AND status='active' AND id=ANY($3) ORDER BY id LIMIT $4 OFFSET $5`,
        [...ownerKey(a), accounts, ...window])).rows;
      break;
    case "vela_chat_list_threads":
      rows = (await c.query(`SELECT t.id AS "threadId",t.customer_id AS "customerId",left(t.peer_name,160) AS name,
        t.binding_epoch::float8 AS "bindingEpoch",t.activity_epoch::float8 AS "activityEpoch",
        needs_reply AS "needsReply",last_message_at AS "lastMessageAt",source_rev AS "sourceRev" FROM chat_threads t
        WHERE workspace_id=$1 AND wa_account_id=ANY($2) AND ${direct} AND ($3::boolean IS NULL OR needs_reply=$3)
        AND ($4::text IS NULL OR customer_id=$4) AND ($5::text IS NULL OR strpos(lower(peer_name),lower($5))>0)
        AND ($6::timestamptz IS NULL OR last_message_at>=$6) AND ($7::timestamptz IS NULL OR last_message_at<$7)
        ORDER BY last_message_at DESC NULLS LAST,id LIMIT $8 OFFSET $9`,
        [workspaceId, accountIds, args.needsReply, args.customerId, args.q, from, to, ...window])).rows;
      break;
    case "vela_chat_get_messages": {
      const source = (await c.query(`SELECT t.wa_account_id AS "accountId",t.id AS "threadId",a.acl_epoch AS "aclEpoch",
        t.binding_epoch AS "bindingEpoch",t.source_rev AS "sourceRev",t.customer_id AS "customerId",${platformSql} AS platform
        FROM chat_threads t JOIN wa_accounts a ON t.wa_account_id=a.id AND t.workspace_id=a.workspace_id
        WHERE a.workspace_id=$1 AND a.member_id=$2 AND a.status='active' AND a.id=$3 AND t.id=$4 AND ${direct}`,
        [...ownerKey(a), args.accountId, args.threadId])).rows[0];
      if (!source) forbidden();
      const messages = (await c.query(`SELECT m.id,m.direction,m.sent_at AS "sentAt",left(m.body_text,1024) AS text,
        octet_length(m.body_text) AS bytes FROM chat_messages m WHERE m.workspace_id=$1 AND m.wa_account_id=$2
        AND m.thread_id=$3 AND ${valid} ORDER BY m.sent_at DESC,m.created_at DESC,m.id DESC LIMIT $4 OFFSET $5`,
        [workspaceId, args.accountId, args.threadId, ...window])).rows;
      rows = messages.map(m => {
        const ref = "ev_" + (grant.evidence.size + 1);
        grant.evidence.set(ref, { ...source, ref: { kind: "message", messageId: m.id, accountId: source.accountId,
          threadId: source.threadId, platform: source.platform } });
        return { ref, sourceRev: source.sourceRev, direction: m.direction, sentAt: m.sentAt, text: m.text,
          bytes: m.bytes, truncated: Buffer.byteLength(m.text) < m.bytes };
      });
      break;
    }
    case "vela_chat_list_due_reminders":
      rows = (await c.query(`SELECT r.id AS "reminderId",r.thread_id AS "threadId",r.wa_account_id AS "accountId",
        r.draft_version AS "draftVersion",r.due_at AS "dueAt",r.status FROM chat_reply_reminders r
        JOIN chat_threads t ON t.workspace_id=r.workspace_id AND t.id=r.thread_id AND t.wa_account_id=r.wa_account_id
        WHERE r.workspace_id=$1 AND r.wa_account_id=ANY($2) AND ${direct} AND r.activity_epoch=t.activity_epoch
        AND r.status IN ('pending','due','draft_ready') AND ($3 OR r.due_at<=now()) ORDER BY r.due_at,r.id LIMIT $4 OFFSET $5`,
        [workspaceId, accountIds, args.includePending === true, ...window])).rows;
      for (const row of rows) grant.reminders.set(String(row.reminderId), String(row.draftVersion));
      break;
    case "vela_crm_list_customers":
    case "vela_crm_get_customer": {
      const detail = tool === "vela_crm_get_customer";
      rows = (await c.query(`SELECT p.customer_id AS "customerId",left(cust->>'name',160) AS name,p.version,p.archived_at AS "archivedAt",
        cust->'version' AS "customerVersion",cust->>'contact' AS contact,cust->>'phone' AS phone,cust->>'email' AS email,
        cust->>'address' AS address,cust->>'note' AS note,p.owner,p.latest_summary AS "latestSummary",p.do_not_contact AS "doNotContact",
        coalesce(p.tier,'unassigned') AS tier,left(p.next_action,400) AS "nextAction",p.next_followup AS "nextFollowup",
        left(p.needs,400) AS needs,left(p.city_port,200) AS "cityPort",left(p.cycle,200) AS cycle,
        ARRAY(SELECT json_build_object('id',o.id,'stage',o.stage,'status',o.status,'title',left(o.title,120),'version',o.version)
          FROM crm_opportunities o WHERE o.workspace_id=$1 AND o.customer_id=p.customer_id ORDER BY is_primary DESC,id LIMIT 10) AS opportunities,
        ARRAY(SELECT tag_id FROM crm_tag_links WHERE workspace_id=$1 AND entity_type='customer'
          AND entity_id=p.customer_id AND acceptance='confirmed' ORDER BY tag_id LIMIT 30) AS tags,
        ARRAY(SELECT t.id FROM chat_threads t WHERE t.workspace_id=$1 AND t.customer_id=p.customer_id
          AND t.wa_account_id=ANY($2) AND ${direct} LIMIT 10) AS "threadIds"
        FROM crm_profiles p JOIN workspace_state w ON w.workspace_id=p.workspace_id
        JOIN LATERAL jsonb_array_elements(w.data->'customers') cust ON cust->>'id'=p.customer_id
        WHERE p.workspace_id=$1 AND ${customer} AND ($12 OR p.archived_at IS NULL) AND cust->>'disabled' IS DISTINCT FROM 'true'
        AND ($4::text IS NULL OR p.customer_id=$4) AND ($5::text IS NULL OR coalesce(p.tier,'unassigned')=$5)
        AND ($6::text IS NULL OR EXISTS(SELECT 1 FROM crm_opportunities o WHERE o.workspace_id=$1 AND o.customer_id=p.customer_id AND o.stage=$6))
        AND ($7::text IS NULL OR EXISTS(SELECT 1 FROM crm_tag_links WHERE workspace_id=$1 AND entity_id=p.customer_id
          AND tag_id=$7 AND entity_type='customer' AND acceptance='confirmed'))
        AND ($8::boolean IS NULL OR coalesce(p.next_followup<=current_date::text,false)=$8)
        AND ($9::text IS NULL OR strpos(lower(cust->>'name'),lower($9))>0)
        ORDER BY p.updated_at DESC,p.customer_id LIMIT $10 OFFSET $11`,
        [...scope, args.customerId, args.tier, args.stage, args.tagId, args.due, args.q, ...window, args.includeArchived === true])).rows;
      if (detail) return wrapUntrustedToolResult(rows[0] ?? forbidden());
      break;
    }
    case "vela_crm_timeline":
      rows = (await c.query(`SELECT e.id,e.kind,left(e.summary,400) AS summary,left(e.detail,600) AS detail,
        e.occurred_at AS "occurredAt" FROM crm_events e WHERE e.workspace_id=$1 AND e.customer_id=$4
        AND ${customerScope("e.customer_id", "$2", "$3")} AND (visibility='workspace_shared' OR account_id=ANY($2))
        ORDER BY occurred_at DESC NULLS LAST,id LIMIT $5 OFFSET $6`, [...scope, args.customerId, ...window])).rows;
      break;
    case "vela_crm_analytics": {
      const stage = args.groupBy === "stage";
      rows = (await c.query(`SELECT ${stage ? "o.stage" : "coalesce(p.tier,'unassigned')"} AS bucket,
        count(*)::int AS count,count(*) FILTER(WHERE p.next_followup<=current_date::text)::int AS due,
        count(*) FILTER(WHERE p.legacy_silent_activate)::int AS silent
        FROM crm_profiles p ${stage ? "JOIN crm_opportunities o ON o.workspace_id=p.workspace_id AND o.customer_id=p.customer_id" : ""}
        WHERE p.workspace_id=$1 AND p.archived_at IS NULL AND ${customer} AND ($4::timestamptz IS NULL OR p.updated_at>=$4)
        AND ($5::timestamptz IS NULL OR p.updated_at<$5) GROUP BY 1 ORDER BY 1`, [...scope, from, to])).rows;
      return wrapUntrustedToolResult({ groupBy: args.groupBy, denominator: stage ? "opportunities" : "customers", groups: rows });
    }
    case "vela_orders_list":
    case "vela_order_get":
    case "vela_order_document": {
      const detail = tool !== "vela_orders_list";
      const orders = (await c.query<{ orderId: string; revision: string; quote?: Quote }>(`SELECT h.quote_id AS "orderId",
        h.revision,r.data->>'number' AS number,r.data->>'date' AS date,r.data->>'currency' AS currency,
        r.data->>'companyId' AS "companyId",r.data#>>'{doc,customerPick,customerId}' AS "customerId",
        left(r.data->>'customer',160) AS customer,CASE WHEN $5::text IS NOT NULL AND octet_length(r.data::text)<=262144
          THEN (r.data-'updated'-'previewRevision')||h.metadata END AS quote
        FROM quote_heads h JOIN quote_revisions r USING(workspace_id,quote_id,revision)
        WHERE h.workspace_id=$1 AND r.data->>'companyId'=ANY($4) AND ${customerScope("r.data#>>'{doc,customerPick,customerId}'", "$2", "$3")}
        AND ($5::text IS NULL OR h.quote_id=$5) AND ($6::text IS NULL OR r.data#>>'{doc,customerPick,customerId}'=$6)
        AND ($7::timestamptz IS NULL OR r.created_at>=$7) AND ($8::timestamptz IS NULL OR r.created_at<$8)
        ORDER BY r.created_at DESC,h.quote_id LIMIT $9 OFFSET $10`, [...scope, args.companyId ? [args.companyId] : g.companyIds,
        args.orderId, args.customerId, from, to, ...window])).rows;
      if (!detail) { rows = orders; break; }
      if (!orders[0]) forbidden();
      const { quote, ...meta } = orders[0];
      if (!quote || quote.docType !== "order" || !quote.doc?.docs) return wrapUntrustedToolResult({ ...meta, note: "请在订单页核对" });
      if (tool === "vela_order_get") return wrapUntrustedToolResult({ ...meta, quote });
      const type = orderDocumentTypes(quote).find(v => v === args.docType);
      if (!type) bad();
      const v = documentView(quote, type), s = v.schemes[0];
      const amounts = totals(s, v.currency);
      const showPrice = type !== "contract" && type !== "packing";
      return wrapUntrustedToolResult({ ...meta, type, number: v.number, date: v.date, seller: v.doc?.seller,
        incoterm: v.doc?.incoterm, leadTime: v.doc?.leadTime, total: showPrice && !amounts.invalid ? amounts.total.toFixed() : null,
        items: s.products.slice(0,20).map(({ name, model, quantity, price, unit }) =>
          ({ name: name.slice(0,100), model: model.slice(0,100), quantity, unit, ...(showPrice ? { price } : {}) })) },
        { truncated: s.products.length>20, omitted: Math.max(0, s.products.length-20) });
    }
    case "vela_products_search":
      rows = (await c.query(`SELECT v->>'id' AS id,left(v->>'name',160) AS name,left(v->>'model',160) AS model,
        left(v->>'unit',32) AS unit,left(v->>'price',50) AS price,left((v->'params')::text,500) AS spec
        FROM workspace_state w CROSS JOIN LATERAL jsonb_array_elements(w.data->'productLibrary') WITH ORDINALITY AS product(v,i)
        WHERE w.workspace_id=$1 AND v->>'disabled' IS DISTINCT FROM 'true'
        AND strpos(lower(concat_ws(' ',v->>'name',v->>'model')),lower($2))>0 ORDER BY i LIMIT $3 OFFSET $4`,
        [workspaceId,args.q,...window])).rows;
      break;
    case "vela_kb_search":
    case "vela_kb_workspace":
    case "vela_kb_export":
      return wrapUntrustedToolResult(await kbReadTx(c,tool,args));
    default: bad();
  }
  const count = rows.length;
  rows = rows.slice(0, limit);
  while (rows.length && bytes(rows) > VELA_CORE_MAX_RESULT_BYTES - 400) rows.pop();
  if (count && !rows.length) throw new ApiError(413,"单条结果过大");
  const nextCursor = count > rows.length ? token() : null;
  if (nextCursor) grant.cursors.set(nextCursor, { offset: offset + rows.length, digest });
  return wrapUntrustedToolResult(rows, { nextCursor, truncated: !!nextCursor || rows.some(r => r.truncated === true) });
}

export async function kbSearch(c: PoolClient, company: string, kind: string, q: string, limit: number) {
  const key = [workspaceId, company, q, limit];
  if (kind === "price") {
    const hits = await c.query<{ item: KbQuoteRow; config: typeof DEFAULT_KB_PRICING_CONFIG }>(`SELECT
      r.data || jsonb_build_object('id',r.id) AS item,b.pricing_config AS config FROM kb_quote_rows r
      JOIN kb_companies b USING(workspace_id,company_id) WHERE r.workspace_id=$1 AND r.company_id=$2
      AND octet_length(r.data::text)<16384 AND strpos(lower(concat_ws(' ',r.data->>'brand',r.data->>'model',r.data->>'spec')),lower($3))>0
      ORDER BY r.updated_at DESC,r.id LIMIT 30`, key.slice(0,3));
    return matchQuoteRows(hits.rows.map(r => r.item), q, { ...DEFAULT_KB_PRICING_CONFIG, ...hits.rows[0]?.config }, limit)
      .map(({ rowId, brand, model, unit, computedUsd, stockStatus }) => ({ rowId, brand, model, unit, computedUsd, stockStatus }));
  }
  const asset = kind === "asset";
  const table = asset ? "kb_assets" : "kb_entries";
  const body = asset ? "data->>'useCase'" : "data->>'content'";
  const condition = asset ? "data->>'sendPolicy'='allow'" :
    "data->>'status'='active' AND data->>'kind'=$5 AND data->>'sendPolicy' IS DISTINCT FROM 'forbidden'";
  const result = await c.query(`SELECT id,left(data->>'title',128) AS title,left(${body},900) AS content FROM ${table}
    WHERE workspace_id=$1 AND company_id=$2 AND ${condition}
    AND strpos(lower(concat_ws(' ',data->>'title',data->>'topic',data->>'filename',${body})),lower($3))>0
    AND concat_ws(' ',data->>'title',data->>'topic',${body}) !~* '收款|账户|银行|汇款|底价|成本|公式|加价率|bank|beneficiary|swift|iban|routing|payment account|markup|cost price|https?://|[0-9]{10,}'
    ORDER BY updated_at DESC,id LIMIT $4`, asset ? key : [...key, kind]);
  return result.rows;
}

function evidence(grant: Grant, refs: unknown) {
  if (refs === undefined) return [];
  if (!Array.isArray(refs)) bad();
  return refs.map(ref => grant.evidence.get(ref) ?? bad());
}

async function proposal(c: PoolClient, a: Actor, grant: Grant, bot: BotProfile, accounts: string[],
  tool: VelaCoreToolName, args: Args, opId: string, runRef: string) {
  const threads = new Map<string, Source>();
  function capture(s: Source) {
    if (!accounts.includes(s.accountId)) forbidden();
    const { accountId, aclEpoch, threadId, bindingEpoch, sourceRev } = s;
    threads.set(threadId, { accountId, aclEpoch, threadId, bindingEpoch, sourceRev });
  }
  const refs = evidence(grant, args.evidence);
  for (const ref of refs) capture(ref);
  if (tool === "vela_reply_propose") {
    const id = uuid(args.reminderId);
    const ctx = await draftContext(c, a, id, true);
    if (!ctx || ctx.draftVersion !== grant.reminders.get(id)) conflict();
    if (!accounts.includes(ctx.accountId) || refs.some(ref => ref.threadId !== ctx.threadId || ref.sourceRev !== ctx.sourceRev)) forbidden();
    return writeDraft(c, a, bot, ctx, args);
  }
  const payload: Args = { ...args, evidenceRefs: refs.map(v => v.ref) };
  let kind: "crm_propose" | "orders_prefill_request" | "decision_propose";
  if (tool === "vela_orders_prefill_request") {
    kind = "orders_prefill_request";
    const source = await sourceFor(c, accounts, null, uuid(args.threadId));
    if (!source || refs.some(ref => ref.threadId !== source.threadId)) forbidden();
    capture(source);
  } else if (tool === "vela_crm_propose") {
    kind = "crm_propose";
    if (!Array.isArray(args.changes)) bad();
    const all = bot.coreGrants!.allowAllCustomers;
    const customers = new Set<string>();
    for (const change of args.changes) {
      const id = change.customerId;
      customers.add(id);
      if (!all) capture(await sourceFor(c, accounts, id, null) ?? forbidden());
      for (const ref of evidence(grant, change.evidence)) {
        if (ref.customerId !== id) forbidden();
        capture(ref);
      }
    }
    await lockSources(c, a, [...threads.values()]);
    const { profiles, opportunities } = await readEntities(c, customers);
    if (profiles.length !== customers.size || profiles.some(p => p.archivedAt)) conflict();
    const commands: CrmActionCommand[] = [];
    const versions: Record<string,number> = {};
    for (const item of args.changes) {
      const { kind: change, customerId, evidence: handles, ...data } = item;
      const linked = evidence(grant, handles);
      if (change === "profile") {
        fields(data, ["needs","cityPort","cycle","nextAction","nextFollowup"]);
        commands.push({ kind: "update_profile", customerId, patch: data });
      } else if (change === "followup") {
        fields(data, ["summary","detail"]);
        if (!linked.length || typeof data.summary !== "string" || data.detail !== undefined && typeof data.detail !== "string") bad();
        commands.push({ kind: "record_event", event: { id: opId + "-" + commands.length, kind: "followup",
          customerId, occurredAt: new Date().toISOString(), summary: data.summary, detail: data.detail,
          visibility: "account_scoped", evidenceRefs: linked.map(ref => ref.ref) } });
      } else if (change === "tag") {
        fields(data, ["tagId"]);
        if (typeof data.tagId !== "string" || !(await c.query("SELECT 1 FROM crm_tag_catalog WHERE workspace_id=$1 AND id=$2 AND NOT disabled",
          [workspaceId, data.tagId])).rowCount) bad();
        commands.push({ kind: "link_tag", link: { entityType: "customer", entityId: customerId, tagId: data.tagId,
          source: "ai", acceptance: "confirmed", evidenceVersion: opId } });
      } else {
        fields(data, ["opportunityId","stage"]);
        const o = opportunities.find(v => v.id === data.opportunityId && v.customerId === customerId && v.status === "open");
        if (!o || !item.stage) bad();
        versions[o.id] = o.version;
        commands.push({ kind: "save_opportunity", opportunity: { ...o, stage: item.stage } });
      }
    }
    const request = { opId, commands, expectedVersions: { profiles: Object.fromEntries(profiles.map(p => [p.customerId,p.version])),
      opportunities: versions } };
    validateRequest(a.user, request);
    payload.request = request;
  } else if (tool === "vela_decision_propose") kind = "decision_propose";
  else bad();
  if (kind !== "crm_propose") await lockSources(c, a, [...threads.values()]);
  prove(await policy(c,a),a);
  if ((await ownedBot(c,a,bot.id)).profileVersion !== grant.profileVersion) conflict();
  return propose(c, a, bot.id, { kind, reason: String(args.reason ?? args.topic), payload, opId, runRef, semantic: args,
    versions: { policyVersion: grant.policyVersion, scopeVersion: grant.scopeVersion, deviceId: a.device, threads: [...threads.values()] } });
}

async function sourceFor(c: PoolClient, accounts: string[], customerId: string | null, threadId: string | null) {
  return (await c.query<Source>(`SELECT t.id AS "threadId",a.id AS "accountId",a.acl_epoch AS "aclEpoch",
    t.binding_epoch AS "bindingEpoch",t.source_rev AS "sourceRev" FROM chat_threads t
    JOIN wa_accounts a ON a.workspace_id=t.workspace_id AND t.wa_account_id=a.id
    WHERE t.workspace_id=$1 AND a.id=ANY($2) AND t.customer_id IS NOT NULL AND ${direct}
    AND ($3::text IS NULL OR t.customer_id=$3) AND ($4::uuid IS NULL OR t.id=$4) ORDER BY t.id LIMIT 1`,
    [workspaceId, accounts, customerId, threadId])).rows[0];
}
