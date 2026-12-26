import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  BOT_MAX_CONTEXT_ENVELOPE_UTF8_BYTES, BOT_MAX_MODEL_INPUT_UTF8_BYTES, BOT_ORDER_PREFILL_MAX_BYTES,
  BOT_ORDER_PREFILL_MAX_ITEMS, BOT_ORDER_PREFILL_SCHEMA_VERSION, BOT_ORDER_PREFILL_TTL_HOURS,
  type BotChatEvidence, type BotOrderPrefillCatalogProduct, type BotOrderPrefillCommitResponse,
  type BotOrderPrefillContextResponse, type BotOrderPrefillItem, type BotOrderPrefillPayload, type BotOrderPrefillProposal,
} from "../../src/bot-types.ts";
import { decimal, validDecimal, type Quote } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import { buildOrderFromPrefill, isSupportedPrefillCurrency, updateOrderFromPrefill } from "../../src/bots/order-prefill-builder.ts";
import { validateQuoteData } from "../validation.ts";
import { hash, store, workspaceId } from "../store.ts";
import { localSnapshot, type LocalSnapshot } from "../crm/extraction/store.ts";
import { parseLocalDocuments, parserVersion } from "../crm/extraction/documents.ts";
import { modelInput } from "../crm/extraction/extractor.ts";
import { expirePrefills, leased, owned, ownerKey, policy, prove, transaction } from "./scheduler.ts";
import { prefillCurrency, preparation, submissions } from "./store.ts";
import { conflict, expired, guard, invalidPrefill, matches, missing, prefillFields, type Actor } from "./validation.ts";

type Payload = BotOrderPrefillContextResponse["payload"];
type Manifest = {
  operationId: string; generation: number; sourceRev: number; accountId: string; bindingEpoch: number;
  aclEpoch: number; cached: number[]; notes: string[];
};
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const scope = `${owned} AND id=$3 AND kind='order_prefill'`;
const activeLease = `${scope} AND state='leased' AND lease_generation=$4 AND lease_hash=$5
  AND lease_until>clock_timestamp() AND session_binding=$6`;

async function locate(c: PoolClient, a: Actor, id: string) {
  const row = (await c.query<{
    target_thread_id: string;
    prefill_company_id: string;
    prefill_customer_id: string;
    last_step_receipt: {
      operationId: string; contextDigest: string; resultHash: string; generation: number; device: string;
      proof: string; response: BotOrderPrefillCommitResponse;
    } | null;
  }>(`SELECT target_thread_id,prefill_company_id,prefill_customer_id,last_step_receipt
    FROM bot_runs WHERE ${scope}`, [...ownerKey(a), id])).rows[0];
  if (!row) missing();
  return row;
}

async function lockedSource(c: PoolClient, a: Actor, id: string, snapshot?: LocalSnapshot,
  location?: Awaited<ReturnType<typeof locate>>) {
  const locator = location ?? await locate(c, a, id);
  const s = snapshot ?? await localSnapshot(c, a.owner, locator.target_thread_id);
  if (s.customerId !== locator.prefill_customer_id) conflict();
  const companyId = locator.prefill_company_id;
  const companyCurrency = await prefillCurrency(c, companyId, s.customerId);
  const { run, p } = await leased(c, a, id);
  if (run.kind !== "order_prefill") conflict();
  return { s, run, p, companyId, companyCurrency };
}

type Source = Awaited<ReturnType<typeof lockedSource>>;

function draftFor(q: Quote, companyId: string, customerId: string) {
  return q.docType === "order" && !q.demo && q.companyId === companyId && q.doc?.seller === companyId &&
    q.doc.customerPick?.customerId === customerId && (!q.doc.stage || q.doc.stage === "quote");
}

async function orderContext(c: PoolClient, companyId: string, customerId: string) {
  const { data } = await store.stateTx(c);
  const customer = data?.customers?.find(v => v.id === customerId && !v.disabled);
  if (!data || !customer) conflict();
  const short = (value: string, limit: number) => Array.from(value).slice(0, limit).join("");
  const existingOrders = data.quotes.filter(q => draftFor(q, companyId, customerId))
    .sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 5)
    .map(({ id, number, customer, updated, currency, schemes }) => ({
      id, number, customer: short(customer, 80), updated, currency,
      itemSummary: short(schemes[0].products.slice(0, 5).map(p =>
        [p.name, p.model, p.spec, p.quantity, p.unit].filter(Boolean).join(" ")).join("；"), 240),
    }));
  return { existingOrders, customer: { name: short(customer.name, 120), address: short(customer.address, 240),
    contact: short(customer.contact, 100) } };
}

async function build(c: PoolClient, state: Source, manifest: Manifest,
  context: Pick<Payload, "customer" | "existingOrders">) {
  const { s, run, companyCurrency, companyId, p } = state;
  const excerpts: string[] = [];
  for (const i of manifest.cached) {
    if (!s.media[i]) conflict();
    const cache = await c.query(`SELECT excerpt FROM crm_document_parse_cache WHERE workspace_id=$1
      AND account_id=$2 AND sha256=$3 AND parser_version=$4 AND status<>'failed' FOR SHARE`,
      [workspaceId, s.accountId, s.media[i].sha256, parserVersion]);
    if (!cache.rowCount) conflict();
    excerpts[i] = cache.rows[0].excerpt;
  }
  s.uncoveredScope.push(...manifest.notes);
  const { untrusted } = modelInput(s, excerpts, []);
  const matches = await c.query<BotOrderPrefillCatalogProduct>(`SELECT v->>'id' AS id,v->>'model' AS "skuOrModel",
    v->>'name' AS name,v->>'unit' AS unit,v->>'price' AS "referencePrice",coalesce(nullif(v->>'currency',''),$3) AS currency
    FROM workspace_state w,jsonb_array_elements(w.data->'productLibrary') WITH ORDINALITY products(v,n)
    WHERE w.workspace_id=$1 AND v->>'disabled' IS DISTINCT FROM 'true' AND
      (strpos(lower($2),lower(nullif(trim(v->>'model'),'')))>0 OR strpos(lower($2),lower(nullif(trim(v->>'name'),'')))>0)
    ORDER BY n LIMIT 20`, [workspaceId, untrusted.map(v => v.text).join("\n"), companyCurrency]);
  const payload: Payload = { companyCurrency, untrusted, products: [], ...context };
  for (const product of matches.rows) {
    if (bytes([...payload.products, product]) > 6000) {
      s.uncoveredScope.push("产品资料较长，仅匹配部分产品");
      break;
    }
    payload.products.push(product);
  }
  while (bytes(payload) > BOT_MAX_MODEL_INPUT_UTF8_BYTES && untrusted.length) {
    if (!s.uncoveredScope.includes("部分聊天或附件未纳入预填")) s.uncoveredScope.push("部分聊天或附件未纳入预填");
    untrusted.pop();
  }
  if (bytes(payload) > BOT_MAX_MODEL_INPUT_UTF8_BYTES) throw new ApiError(413, "预填上下文过长");
  const schemaVersion = BOT_ORDER_PREFILL_SCHEMA_VERSION;
  const contextDigest = hash({ schemaVersion, id: run.id, manifest, companyId, payload, source: s.contentDigest,
    policyVersion: p.version, uncoveredScope: s.uncoveredScope });
  return { payload, contextDigest };
}

async function restore(c: PoolClient, state: Source, op: string): Promise<BotOrderPrefillContextResponse> {
  const { s, run } = state;
  const manifest: Manifest = run.prefill_manifest;
  if (!manifest || manifest.operationId !== op || manifest.generation !== run.lease_generation ||
      manifest.accountId !== s.accountId || manifest.aclEpoch !== s.aclEpoch || manifest.bindingEpoch !== s.bindingEpoch ||
      manifest.sourceRev !== s.sourceRev || run.prefill_source_digest !== s.contentDigest) conflict();
  const { payload, contextDigest } = await build(c, state, manifest, run.prefill_payload);
  if (contextDigest !== run.prefill_context_digest) conflict();
  return contextResponse(state, payload, contextDigest, run.prefill_expires_at);
}

function contextResponse(state: Source, payload: Payload, contextDigest: string, expiry: Date) {
  const { s, run, companyId } = state;
  const response: BotOrderPrefillContextResponse = { status: "ready", runId: run.id, companyId, customerId: s.customerId,
    threadId: s.threadId, accountId: s.accountId, expiresAt: expiry.toISOString(), contextDigest,
    schemaVersion: BOT_ORDER_PREFILL_SCHEMA_VERSION, payload, uncoveredScope: s.uncoveredScope };
  if (bytes(response) > BOT_MAX_CONTEXT_ENVELOPE_UTF8_BYTES) throw new ApiError(413, "预填上下文过长");
  return response;
}

export function prefillContext(a: Actor, id: string, operationId: string) {
  return preparation.run(async () => {
    const first = await transaction(a, async c => {
      const state = await lockedSource(c, a, id);
      if (state.run.prefill_manifest?.generation === a.generation) {
        if (!state.run.prefill_valid) expired();
        return { response: await restore(c, state, operationId) };
      }
      return { s: state.s };
    });
    if (first.response) return first.response;
    const { s } = first;
    const { cached, notes } = await parseLocalDocuments(a.user, s.customerId, s.media);
    return transaction(a, async c => {
      const state = await lockedSource(c, a, id);
      if (state.run.prefill_manifest?.generation === a.generation) {
        if (!state.run.prefill_valid) expired();
        return restore(c, state, operationId);
      }
      if (state.s.sourceRev !== s.sourceRev || state.s.contentDigest !== s.contentDigest) conflict();
      const manifest: Manifest = { operationId, generation: a.generation, sourceRev: s.sourceRev, accountId: s.accountId,
        bindingEpoch: s.bindingEpoch, aclEpoch: s.aclEpoch, cached, notes };
      // Freeze the candidate list for replay. Recheck ownership against live orders under the write lock.
      const context = await orderContext(c, state.companyId, s.customerId);
      const { contextDigest, payload } = await build(c, state, manifest, context);
      guard();
      const saved = await c.query(`UPDATE bot_runs SET prefill_manifest=$7,prefill_source_digest=$8,prefill_context_digest=$9,prefill_payload=$10,
        prefill_expires_at=clock_timestamp()+interval '5 minutes',updated_at=now() WHERE ${activeLease}
        RETURNING prefill_expires_at`, [...ownerKey(a), id, a.generation, a.lease, a.session, manifest, s.contentDigest, contextDigest, context]);
      if (!saved.rowCount) conflict();
      return contextResponse(state, payload, contextDigest, saved.rows[0].prefill_expires_at);
    });
  });
}

function text(value: unknown, required = false): string {
  if (value == null && !required) return "";
  if (typeof value !== "string" || value.includes("\0") || /[\uD800-\uDFFF]/u.test(value) || (required && !value.trim())) invalidPrefill();
  return value;
}
function amount(value: unknown) {
  const v = text(value);
  if (v && !validDecimal(v)) invalidPrefill();
  return v;
}

function normalize(s: LocalSnapshot, payload: Payload, raw: unknown) {
  prefillFields(raw, ["action","targetOrderId","updateSummary","buyerName","buyerAddress","buyerContact",
    "currency","incoterm","payment","leadTime","items","missingInfo","notes"]);
  if (!Array.isArray(raw.items) || raw.items.length > BOT_ORDER_PREFILL_MAX_ITEMS ||
      !Array.isArray(raw.missingInfo)) invalidPrefill();
  const missingInfo = new Set<string>(raw.missingInfo.map((v: unknown) => text(v, true)));
  if (raw.action !== undefined && raw.action !== "create" && raw.action !== "update") invalidPrefill();
  const target = text(raw.targetOrderId).trim();
  const targetOrderId = raw.action === "update" && payload.existingOrders?.some(q => q.id === target) ? target : null;
  const buyerName = text(raw.buyerName).trim(), buyerAddress = text(raw.buyerAddress).trim();
  const buyerContact = text(raw.buyerContact).trim(), updateSummary = text(raw.updateSummary).trim();
  if (!buyerName) missingInfo.add("请确认买方名称");
  if (!buyerAddress) missingInfo.add("请确认买方地址");
  if (!buyerContact) missingInfo.add("请确认联系人");
  const payment = text(raw.payment).trim(), leadTime = text(raw.leadTime).trim();
  if (!payment) missingInfo.add("请确认付款方式");
  if (!leadTime) missingInfo.add("请确认交期");
  if (!raw.items.length) missingInfo.add("请补充商品明细");
  const currency = text(raw.currency).trim().toUpperCase();
  if (currency && !isSupportedPrefillCurrency(currency)) invalidPrefill();
  const incoterm = text(raw.incoterm).trim();
  if (!incoterm) missingInfo.add("请确认贸易术语");
  if (!currency) missingInfo.add("请确认币种");
  missingInfo.add("请确认运费");
  missingInfo.add("请确认折扣");
  const items = raw.items.map((v: unknown, i): BotOrderPrefillItem => {
    prefillFields(v, ["productRef","skuOrModel","name","spec","quantity","unit","unitPrice","quote","messageId","mediaId"]);
    const quote = text(v.quote, true);
    if ((v.messageId == null) === (v.mediaId == null)) invalidPrefill();
    const sources = payload.untrusted.filter(src => "messageId" in src ? src.messageId === v.messageId : src.mediaId === v.mediaId);
    if (sources.length !== 1 || !sources[0].text.includes(quote)) invalidPrefill();
    const source = sources[0];
    const { platform, accountId, threadId } = s;
    const ref: BotChatEvidence = "messageId" in source
      ? { kind: "message", platform, accountId, threadId, messageId: source.messageId }
      : { kind: "attachment", platform, accountId, threadId, mediaId: source.mediaId,
        messageId: s.media.find(m => m.mediaId === source.mediaId)?.messageId };
    const productRef = v.productRef == null ? null : text(v.productRef, true);
    const product = payload.products.find(p => p.id === productRef);
    if (productRef && !product) invalidPrefill();
    const price = amount(v.unitPrice), quantity = amount(v.quantity), unit = text(v.unit).trim();
    const amounts = source.text.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/\d+(?:\.\d+)?/g);
    const unitPrice = price && amounts?.some(n => decimal(n)?.eq(price)) ? price : "";
    const reference = product && decimal(product.referencePrice);
    const priceConflict = reference && unitPrice && !reference.eq(unitPrice) ? "产品库参考价 " + product.referencePrice + " " + product.currency : null;
    if (!unit) missingInfo.add(`第 ${i + 1} 行请确认单位`);
    if (!quantity) missingInfo.add(`第 ${i + 1} 行请确认数量`);
    if (!unitPrice) missingInfo.add(`第 ${i + 1} 行请确认单价`);
    return { id: randomUUID(), name: text(v.name, true), productRef, skuOrModel: text(v.skuOrModel), spec: text(v.spec),
      quantity, unit, unitPrice, priceConflict, quoteOnly: false, quote, evidenceRefs: [ref] };
  });
  const currencyConflict = currency && currency !== payload.companyCurrency ? "公司默认币种为 " + payload.companyCurrency : null;
  const result: BotOrderPrefillPayload = { action: targetOrderId ? "update" : "create", targetOrderId,
    updateSummary: targetOrderId ? updateSummary || null : null, buyerName, buyerAddress, buyerContact,
    currency, currencyConflict, incoterm, payment, leadTime, freight: "", discount: "", items, missingInfo: [...missingInfo],
    notes: text(raw.notes), uncoveredScope: s.uncoveredScope };
  return result;
}

function resultHash(raw: unknown): string {
  function check(value: unknown, level: number) {
    if (!value || typeof value !== "object") return;
    if (level > 6) invalidPrefill();
    for (const child of Object.values(value)) check(child, level + 1);
  }
  check(raw, 1);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalidPrefill();
  return hash(raw);
}

export function prefillCommit(a: Actor, id: string, op: string, digest: string, raw: unknown) {
  return submissions.run(() => transaction(a, async c => {
    const row = await locate(c, a, id);
    const snapshot = row.last_step_receipt ? undefined : await localSnapshot(c, a.owner, row.target_thread_id);
    // A concurrent commit may have finished while we waited for the thread lock.
    const previous = row.last_step_receipt ?? (await locate(c, a, id)).last_step_receipt;
    if (previous) {
      prove(await policy(c, a), a);
      if (previous.operationId !== op || previous.contextDigest !== digest || previous.resultHash !== resultHash(raw) ||
          previous.generation !== a.generation || previous.device !== a.device || !matches(previous.proof, hash([a.session,a.lease]))) conflict();
      return previous.response;
    }
    await c.query("SELECT revision FROM workspace_state WHERE workspace_id=$1 FOR UPDATE", [workspaceId]);
    const state = await lockedSource(c, a, id, snapshot, row);
    const { run, s } = state;
    if (run.prefill_context_digest !== digest) conflict();
    if (!run.prefill_valid) expired();
    const { payload } = await restore(c, state, op);
    const proposal = normalize(s, payload, raw);
    const { data, revision } = await store.stateTx(c);
    const customer = data?.customers?.find(v => v.id === s.customerId && !v.disabled);
    if (!data || !customer) conflict();
    const existing = data.quotes.find(q => q.id === proposal.targetOrderId && draftFor(q, state.companyId, s.customerId));
    let order: Quote;
    if (existing) {
      order = updateOrderFromPrefill(existing, proposal);
      data.quotes[data.quotes.indexOf(existing)] = order;
    } else {
      proposal.action = "create";
      proposal.targetOrderId = null;
      const built = buildOrderFromPrefill({ workspaceData: data, role: a.user.role, proposal: {
        companyId: state.companyId, customerId: s.customerId, customerName: customer.name, state: "completed",
        expired: false, terminalReason: "", reservedQuoteId: run.prefill_reserved_quote_id, appliedQuoteId: null,
        payload: { ...proposal, currencyConflict: null, currency: proposal.currency || customer.currency || state.companyCurrency },
      } });
      if (!built.order) throw new ApiError(422, built.blockedReason);
      order = built.order;
      data.quotes.unshift(order);
    }
    proposal.appliedAction = existing ? "updated" : "created";
    proposal.appliedOrderNumber = order.number;
    proposal.updateSummary = existing ? proposal.updateSummary || [
      proposal.buyerName && "买方名称", proposal.buyerAddress && "买方地址", proposal.buyerContact && "联系人",
      proposal.currency && "币种", proposal.incoterm && "贸易术语", proposal.payment && "付款方式",
      proposal.leadTime && "交期", proposal.notes && "内部备注", proposal.items.length && `${proposal.items.length} 项商品`,
    ].filter(Boolean).join("、") || "已核对订单信息" : null;
    if (bytes(proposal) > BOT_ORDER_PREFILL_MAX_BYTES) throw new ApiError(413, "预填内容超过 16 KiB");
    validateQuoteData(order);
    const workspace = await store.saveTx(c, revision, data, a.user.role);
    const saved = await c.query(`WITH stamp AS (SELECT clock_timestamp() AS t) UPDATE bot_runs SET prefill_payload=$7,
      prefill_expires_at=stamp.t+interval '${BOT_ORDER_PREFILL_TTL_HOURS} hours',
      prefill_applied_quote_id=$9,prefill_applied_at=stamp.t,state='completed',completed_count=1,completed_at=stamp.t,updated_at=now(),
      lease_hash=NULL,lease_until=NULL,session_binding=NULL,holder_device=NULL FROM stamp
      WHERE ${activeLease} AND prefill_context_digest=$8 AND prefill_expires_at>clock_timestamp()
      RETURNING completed_at,prefill_expires_at`, [...ownerKey(a), id, a.generation, a.lease, a.session, proposal, digest, order.id]);
    if (!saved.rowCount) conflict();
    const response: BotOrderPrefillCommitResponse = { runId: id, reservedQuoteId: run.prefill_reserved_quote_id,
      appliedQuoteId: order.id, appliedAction: proposal.appliedAction, appliedOrderNumber: order.number,
      updateSummary: proposal.updateSummary, workspaceRevision: workspace.revision,
      itemCount: proposal.items.length, expiresAt: saved.rows[0].prefill_expires_at.toISOString(),
      committedAt: saved.rows[0].completed_at.toISOString() };
    await c.query(`UPDATE bot_runs SET last_step_receipt=$4 WHERE ${scope}`, [...ownerKey(a), id, {
      operationId: op, contextDigest: digest, resultHash: resultHash(raw), generation: a.generation,
      device: a.device, proof: hash([a.session,a.lease]), response,
    }]);
    guard();
    return response;
  }));
}

export async function proposals(c: PoolClient, a: Actor, id?: string) {
  await expirePrefills(c, a);
  const { rows } = await c.query<BotOrderPrefillProposal>(`SELECT r.id AS "runId",r.state,
    r.prefill_company_id AS "companyId",r.prefill_customer_id AS "customerId",cust->>'name' AS "customerName",
    t.wa_account_id AS "accountId",t.id AS "threadId",t.peer_name AS "peerName",
    CASE WHEN w.wa_jid LIKE 'zalo:%' THEN 'zalo' WHEN w.wa_jid LIKE 'meta:%' THEN 'meta' ELSE 'whatsapp' END AS platform,
    r.prefill_reserved_quote_id AS "reservedQuoteId",r.prefill_applied_quote_id AS "appliedQuoteId",
    r.prefill_applied_at AS "appliedAt",r.prefill_expires_at AS "expiresAt",
    r.state='expired' OR (r.state='completed' AND r.prefill_applied_quote_id IS NULL AND r.prefill_expires_at<=clock_timestamp()) AS expired,
    coalesce(r.prefill_source_digest,'') AS "sourceDigest",CASE WHEN r.state='completed'
      AND r.prefill_expires_at>clock_timestamp() THEN '已完成' ELSE '' END AS "sourceLabel",
    CASE WHEN $3::uuid IS NOT NULL AND r.state='completed'
      AND (r.prefill_applied_quote_id IS NOT NULL OR r.prefill_expires_at>clock_timestamp())
      THEN r.prefill_payload END AS payload,r.terminal_reason AS "terminalReason",r.created_at AS "createdAt",r.updated_at AS "updatedAt"
    FROM bot_runs r JOIN chat_threads t ON t.workspace_id=r.workspace_id AND t.id=r.target_thread_id AND t.customer_id=r.prefill_customer_id
    JOIN wa_accounts w ON w.workspace_id=t.workspace_id AND w.id=t.wa_account_id AND w.member_id=r.owner_member_id AND w.status='active'
    JOIN workspace_state ws ON ws.workspace_id=r.workspace_id
    JOIN LATERAL jsonb_array_elements(ws.data->'customers') cust ON cust->>'id'=r.prefill_customer_id
    WHERE r.workspace_id=$1 AND r.owner_member_id=$2 AND r.kind='order_prefill' AND ($3 IS NULL OR r.id=$3)
      AND NOT t.is_group AND t.peer_jid NOT LIKE '%@broadcast'
      AND (r.prefill_manifest IS NULL OR (r.prefill_manifest->>'accountId'=w.id::text
        AND r.prefill_manifest->>'bindingEpoch'=t.binding_epoch::text AND r.prefill_manifest->>'aclEpoch'=w.acl_epoch::text))
    ORDER BY r.created_at DESC,r.id LIMIT 20`, [...ownerKey(a), id]);
  if (id && !rows.length) missing();
  return rows;
}
