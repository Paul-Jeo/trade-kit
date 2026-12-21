import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { isVelaCoreToolName, VELA_CORE_TOOL_BY_NAME, VELA_CORE_TOOL_DEFINITIONS, VELA_CORE_MAX_ARGS_BYTES,
  VELA_CORE_MAX_PROPOSE_BYTES, VELA_CORE_MAX_RESULT_BYTES, VELA_CORE_MAX_TURN_BYTES, VELA_CORE_MAX_TURN_CALLS,
  wrapUntrustedToolResult, type VelaCoreToolName } from "../../src/bot-tools.ts";
import type { BotCoreGrants, BotProfile } from "../../src/bot-types.ts";
import type { CrmActionCommand, CrmEvidenceRef } from "../../src/crm-domain.ts";
import { documentView, orderDocumentTypes } from "../../src/documents.ts";
import { totals, type Quote } from "../../src/domain.ts";
import { DEFAULT_KB_PRICING_CONFIG, type KbQuoteRow } from "../../src/kb-types.ts";
import { matchQuoteRows } from "../kb/matcher.ts";
import { direct, draftContext, platformSql, writeDraft } from "../chat/takeover.ts";
import { valid } from "../chat/reminders.ts";
import { readEntities } from "../crm/sidecar.ts";
import { validateRequest } from "../crm/validation.ts";
import { ApiError } from "../api-error.ts";
import { ConcurrencyGate } from "../http/budget.ts";
import { hash, workspaceId } from "../store.ts";
import { lockSources, propose, type Source } from "./decisions.ts";
import { owned, ownerKey, policy, prove, transaction } from "./scheduler.ts";
import { ownedBot } from "./workspace-bots.ts";
import { bad, conflict, fields, forbidden, number, uuid, type Actor } from "./validation.ts";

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

function object(value: unknown): value is Args {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// The tool catalog is shared with both hosts. Keep the wire validator strict and free of coercions.
function validate(schema: unknown, value: unknown) {
  if (!object(schema)) bad();
  if (schema.type === "object") {
    const props = schema.properties;
    if (!object(props)) bad();
    fields(value, Object.keys(props));
    if (Array.isArray(schema.required) && schema.required.some(key => !Object.hasOwn(value, key))) bad();
    for (const [k,v] of Object.entries(value)) validate(props[k], v);
  } else if (schema.type === "array") {
    if (!Array.isArray(value) || value.length < Number(schema.minItems) || value.length > Number(schema.maxItems)) bad();
    for (const v of value) validate(schema.items, v);
  } else if (schema.type === "integer") number(value, Number(schema.minimum), Number(schema.maximum));
  else if (schema.type === "boolean") { if (typeof value !== "boolean") bad(); }
  else if (schema.type !== "string" || typeof value !== "string" || /[\u0000\uD800-\uDFFF]/u.test(value) ||
    value.length < Number(schema.minLength ?? 0) || value.length > Number(schema.maxLength ?? 4096) ||
    (Array.isArray(schema.enum) && !schema.enum.includes(value)) ||
    (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) ||
    (schema.maxLength === 36 && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) ||
    (schema.maxLength === 128 && (!value.trim() || /[\x00-\x1f]/.test(value) || ["__proto__","constructor","prototype"].includes(value)))) bad();
}

export async function accountScope(c: PoolClient, a: Actor, g: BotCoreGrants, lock = false) {
  if (!g.enabled || !g.accountIds.length) return [];
  const { rows } = await c.query<{ id: string }>(`SELECT a.id FROM wa_accounts a JOIN bot_policies p
    ON p.workspace_id=a.workspace_id AND p.owner_member_id=a.member_id AND p.kind='crm_daily'
    WHERE a.workspace_id=$1 AND a.member_id=$2 AND a.status='active' AND a.id=ANY($3)
    AND p.approved_accounts @> jsonb_build_array(jsonb_build_object('accountId',a.id,'aclEpoch',a.acl_epoch))
    ORDER BY a.id ${lock ? "FOR SHARE OF a" : ""}`, [...ownerKey(a), g.accountIds]);
  return rows.map(x => x.id);
}

function allowed(g: BotCoreGrants, purpose: string) {
  return VELA_CORE_TOOL_DEFINITIONS.filter(def =>
    (def.module === "decisions" || g.modules[def.module]) &&
    (def.access === "read" || purpose === "chat" && g.allowProposals) &&
    (def.name !== "vela_orders_prefill_request" || g.modules.chat)).map(def => def.name);
}

async function checkTask(c: PoolClient, a: Actor, grant: Grant) {
  if (grant.purpose === "chat") return;
  const result = await c.query(`SELECT 1 FROM bot_task_runs WHERE ${owned} AND id=$3 AND bot_id=$4 AND kind=$5
    AND device_id=$6 AND session_binding=$7 AND generation=$8 AND lease_hash=$9 AND state='leased'
    AND lease_until>clock_timestamp() AND scope_version=$10 AND policy_version=$11`,
    [...ownerKey(a), grant.runId, grant.botId, grant.purpose, a.device, a.session, a.generation, a.lease,
      grant.scopeVersion, grant.policyVersion]);
  if (!result.rowCount) forbidden();
}

async function open(c: PoolClient, a: Actor, input: unknown) {
  fields(input, ["botId","purpose","chatId","runId","expectedScopeVersion","expectedProfileVersion"]);
  const { purpose = "chat" } = input;
  if (purpose !== "chat" && purpose !== "look_around" && purpose !== "custom_prompt") forbidden();
  const p = await policy(c, a);
  prove(p, a);
  const bot = await ownedBot(c, a, uuid(input.botId));
  if (bot.paused || !bot.coreGrants?.enabled) forbidden();
  if (input.expectedScopeVersion !== undefined && input.expectedScopeVersion !== bot.scopeVersion ||
    input.expectedProfileVersion !== undefined && input.expectedProfileVersion !== bot.profileVersion) conflict();
  if (input.chatId && !(await c.query(`SELECT 1 FROM bot_chats WHERE ${owned} AND id=$3 AND bot_id=$4`,
    [...ownerKey(a), uuid(input.chatId), bot.id])).rowCount) forbidden();
  const grant: Grant = { owner: a.owner, session: a.session, device: a.device, botId: bot.id, scopeVersion: bot.scopeVersion!,
    policyVersion: p.version, profileVersion: bot.profileVersion!, purpose, runId: purpose === "chat" ? undefined : uuid(input.runId),
    expires: Date.now() + 180000, calls: 0, bytes: 0, evidence: new Map(), cursors: new Map(), reminders: new Map() };
  await checkTask(c, a, grant);
  for (const [k,v] of grants) if (v.expires <= Date.now()) grants.delete(k);
  if (grants.size >= 256 || [...grants.values()].filter(v => v.owner === a.owner).length >= 8) limitExceeded();
  const grantToken = token();
  grants.set(hash(grantToken), grant);
  return { grantToken, expiresAt: new Date(grant.expires).toISOString(), tools: allowed(bot.coreGrants, purpose) };
}

export function core(a: Actor, action: string, input: unknown) {
  return gate.run(() => transaction(a, async c => {
    await c.query("SET LOCAL work_mem='2MB'; SET LOCAL statement_timeout='2s'; SET LOCAL lock_timeout='300ms'");
    if (action === "open") return open(c, a, input);
    fields(input, action === "close" ? ["grantToken"] : ["grantToken","tool","args","opId"]);
    if (typeof input.grantToken !== "string") forbidden();
    const key = hash(input.grantToken);
    const grant = grants.get(key);
    if (!grant || grant.expires <= Date.now() || grant.owner !== a.owner || grant.session !== a.session || grant.device !== a.device) forbidden();
    prove(await policy(c, a, false), a);
    if (action === "close") return { ok: grants.delete(key) };
    if (++grant.calls > VELA_CORE_MAX_TURN_CALLS) limitExceeded();
    const { tool, args } = input;
    if (!isVelaCoreToolName(tool) || !object(args)) bad();
    const def = VELA_CORE_TOOL_BY_NAME[tool];
    if (bytes(args) > (def.access === "read" ? VELA_CORE_MAX_ARGS_BYTES : VELA_CORE_MAX_PROPOSE_BYTES)) bad();
    validate(def.inputSchema, args);
    const bot = await ownedBot(c, a, grant.botId, false);
    const g = bot.coreGrants;
    if (!g?.enabled || bot.paused || !allowed(g, grant.purpose).includes(tool) || bot.profileVersion !== grant.profileVersion) forbidden();
    const accounts = await accountScope(c, a, g, true);
    if (args.accountId && !accounts.includes(uuid(args.accountId))) forbidden();
    if (typeof args.companyId === "string" && !g.companyIds.includes(args.companyId)) forbidden();
    await checkTask(c, a, grant);
    const result = def.access === "read" ? await read(c, a, grant, g, accounts, tool, args) :
      wrapUntrustedToolResult(await proposal(c, a, grant, bot, accounts, tool, args, uuid(input.opId), key));
    const p = await policy(c, a);
    prove(p, a);
    const current = await ownedBot(c, a, grant.botId);
    if (grant.expires <= Date.now() || grant.policyVersion !== p.version || current.profileVersion !== grant.profileVersion ||
      grant.scopeVersion !== current.scopeVersion) forbidden();
    await checkTask(c, a, grant);
    const size = bytes(result);
    if (size > VELA_CORE_MAX_RESULT_BYTES || (grant.bytes += size) > VELA_CORE_MAX_TURN_BYTES) limitExceeded();
    return { result };
  }));
}

export const customerScope = (customer: string, accounts: string, all: string) => `(${all}::boolean OR EXISTS(
  SELECT 1 FROM chat_threads t WHERE t.workspace_id=$1 AND t.wa_account_id=ANY(${accounts}::uuid[])
    AND t.customer_id=${customer} AND ${direct}))`;

async function read(c: PoolClient, a: Actor, grant: Grant, g: BotCoreGrants, accounts: string[], tool: VelaCoreToolName, args: Args) {
  const { cursor, ...filter } = args;
  const digest = hash({ tool, filter, accounts });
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
    case "vela_chat_list_accounts":
      rows = (await c.query(`SELECT a.id AS "accountId",left(label,120) AS label,${platformSql} AS platform,last_seen_at AS "lastSeenAt"
        FROM wa_accounts a WHERE workspace_id=$1 AND member_id=$2 AND status='active' AND id=ANY($3) ORDER BY id`,
        [...ownerKey(a), accounts])).rows;
      break;
    case "vela_chat_list_threads":
      rows = (await c.query(`SELECT t.id AS "threadId",t.customer_id AS "customerId",left(t.peer_name,160) AS name,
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
      rows = (await c.query(`SELECT p.customer_id AS "customerId",left(cust->>'name',160) AS name,p.version,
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
        WHERE p.workspace_id=$1 AND ${customer} AND p.archived_at IS NULL AND cust->>'disabled' IS DISTINCT FROM 'true'
        AND ($4::text IS NULL OR p.customer_id=$4) AND ($5::text IS NULL OR coalesce(p.tier,'unassigned')=$5)
        AND ($6::text IS NULL OR EXISTS(SELECT 1 FROM crm_opportunities o WHERE o.workspace_id=$1 AND o.customer_id=p.customer_id AND o.stage=$6))
        AND ($7::text IS NULL OR EXISTS(SELECT 1 FROM crm_tag_links WHERE workspace_id=$1 AND entity_id=p.customer_id
          AND tag_id=$7 AND entity_type='customer' AND acceptance='confirmed'))
        AND ($8::boolean IS NULL OR coalesce(p.next_followup<=current_date::text,false)=$8)
        AND ($9::text IS NULL OR strpos(lower(cust->>'name'),lower($9))>0)
        ORDER BY p.updated_at DESC,p.customer_id LIMIT $10 OFFSET $11`,
        [...scope, args.customerId, args.tier, args.stage, args.tagId, args.due, args.q, ...window])).rows;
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
    case "vela_order_document": {
      const detail = tool === "vela_order_document";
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
    case "vela_glossary_search": {
      const products = tool === "vela_products_search";
      const projection = products ? `left(v->>'name',160) AS name,left(v->>'model',160) AS model,
        left(v->>'unit',32) AS unit,left(v->>'price',50) AS price,left((v->'params')::text,500) AS spec` :
        `left(v->>'source',250) AS source,v->>'language' AS language,left(v->>'text',500) AS text`;
      const match = products ? "concat_ws(' ',v->>'name',v->>'model')" : "concat_ws(' ',v->>'source',v->>'text')";
      rows = (await c.query(`WITH subset AS MATERIALIZED (SELECT data->$2::text AS items FROM workspace_state WHERE workspace_id=$1)
        SELECT v->>'id' AS id,${projection} FROM subset CROSS JOIN LATERAL generate_series(0,jsonb_array_length(items)-1) i
        CROSS JOIN LATERAL (SELECT items->i AS v) row WHERE v->>'disabled' IS DISTINCT FROM 'true'
        AND v->>'scope' IS DISTINCT FROM 'customer' AND strpos(lower(${match}),lower($3))>0 ORDER BY i LIMIT $4 OFFSET $5`,
        [workspaceId, products ? "productLibrary" : "glossary", args.q, ...window])).rows;
      break;
    }
    case "vela_kb_search":
      rows = await kbSearch(c, String(args.companyId), String(args.kind), String(args.q), limit);
      break;
    default: bad();
  }
  const count = rows.length;
  rows = rows.slice(0, limit);
  while (rows.length && bytes(rows) > VELA_CORE_MAX_RESULT_BYTES - 400) rows.pop();
  if (count && !rows.length) limitExceeded();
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
  } else kind = "decision_propose";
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
