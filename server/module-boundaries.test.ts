import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import { apiModules } from "./api-registry.ts";
import { jsonReply, readJson } from "./api-plugin.ts";
import { authApi, checkOrigin, checkWrite } from "./auth.ts";
import { ApiError } from "./api-error.ts";
import { validateData } from "./validation.ts";
import { pullViaOpenApi, updateViaOpenApi } from "./feishu/open-api.ts";
import { updateFields, logFields, FEISHU_TIERS } from "./feishu/records.ts";
import { prepareWorkspaceSave } from "./storage/workspace.ts";
import { hash, quoteHash } from "./storage/quote-content.ts";
import { CRM_STAGES, initialWorkspace, seed, totals, type Data, type DocType } from "../src/domain.ts";
import { create } from "../src/customers.ts";
import { upgradeCompanyWorkspace } from "../src/companies.ts";
import { createOrder, documentView, orderProduct } from "../src/documents.ts";

test("all 11 APIs register once per server in the expected order", () => {
  assert.equal(apiModules[0], authApi);
  const names: string[] = [];
  for (const api of apiModules) {
    const plugin = api();
    names.push(plugin.name);
    const instances: unknown[] = [api.middleware()];
    for (const hook of [plugin.configureServer, plugin.configurePreviewServer]) {
      const registered: unknown[] = [];
      const server = { middlewares: { use: (fn: unknown) => registered.push(fn) } };
      assert.ok(typeof hook === "function", plugin.name);
      Reflect.apply(hook, undefined, [server]);
      assert.equal(registered.length, 1, plugin.name);
      instances.push(registered[0]);
    }
    assert.ok(instances.every(fn => typeof fn === "function"), plugin.name);
    assert.equal(new Set(instances).size, 3, plugin.name);
  }
  assert.equal(names.length, 11);
  assert.deepEqual(names, [
    "auth-api", "assets-api", "localization-api", "template-labels-api", "template-preview-api",
    "template-import-api", "jobs-api", "state-api", "share-api", "crm-sync-api", "pdf-api",
  ]);
});

test("both Feishu adapters preserve cleared text and encode choices in the required format", () => {
  const change = { recordId: "rec1", tier: "A" as const, stage: CRM_STAGES[1], nextAction: "", cityPort: "London" };
  const text = { 建议下一步: "", "城市/港口": "London" };
  assert.deepEqual(updateFields(change, "openapi"), { ...text, 客户档位: FEISHU_TIERS.A, 销售阶段: CRM_STAGES[1] });
  assert.deepEqual(updateFields(change, "lark-cli"), {
    ...text,
    客户档位: [FEISHU_TIERS.A],
    销售阶段: [CRM_STAGES[1]],
  });
  assert.deepEqual(updateFields({ recordId: "rec1" }, "openapi"), {});
});

test("omitted libraries survive old saves, deliberate clears stay empty, and members cannot edit settings", () => {
  const old = initialWorkspace();
  const customer = create({ name: "Buyer", address: "", phone: "", email: "", contact: "", registration: "", note: "" });
  const current = { ...old, customers: [customer], glossaryRevision: 3 };
  const prepared = prepareWorkspaceSave(old, current, "member");
  assert.deepEqual(prepared.customers, [customer]);
  assert.equal(prepared.glossaryRevision, 3);
  assert.equal(old.customers, undefined);
  assert.deepEqual(prepareWorkspaceSave({ ...old, customers: [] }, current, "admin").customers, []);
  assert.throws(
    () => prepareWorkspaceSave({ ...old, templates: [] }, current, "member"),
    (e: unknown) => e instanceof ApiError && e.status === 403,
  );
  assert.equal(prepareWorkspaceSave(old, null, "admin"), old);
});

test("stored orders pass the same checks in a workspace and on their own, except for owner existence", () => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  const order = createOrder(data.templates[0], data, data.companies![0].id);
  data.quotes = [order];
  assert.equal(validateData(data), data);
  const detached: Data = { version: 1, company: data.company, templates: [], quotes: [order] };
  assert.equal(validateData(detached, false), detached);
  const cases: [string, (d: Data) => void][] = [
    ["unknown key", (d) => Object.assign(d.quotes[0].doc!, { unknown: 1 })],
    ["unsupported currency", d => { d.quotes[0].currency = "constructor"; }],
    ["non-boolean", (d) => Object.assign(d.quotes[0].schemes[0].products[0], { quoteOnly: "yes" })],
    ["negative freight", d => { d.quotes[0].schemes[0].freight = "-2"; }],
    ["repeated id", d => d.quotes.push(d.quotes[0])],
  ];
  for (const [source, checkOwner] of [[data, true], [detached, false]] as const) {
    for (const [name, corrupt] of cases) {
      const copy = structuredClone(source);
      corrupt(copy);
      assert.throws(() => validateData(copy, checkOwner), e => e instanceof ApiError && e.status === 400, name);
    }
  }
});

test("stable content hashes ignore metadata and property order but include business changes", () => {
  assert.equal(hash({ z: 1, a: { x: "abc", y: 2 } }), hash({ a: { y: 2, x: "abc" }, z: 1 }));
  const quote = seed().quotes[0];
  assert.equal(quoteHash({ ...quote, updated: "later", previewRevision: 3 }), quoteHash(quote));
  assert.notEqual(quoteHash({ ...quote, customer: "Other" }), quoteHash(quote));
});

test("JSON limits count bytes, body defaults are explicit and response headers prevent caching", async () => {
  const stream = () => Readable.from(['"', "瓶", '"']);
  assert.equal(await readJson(stream(), 5, "too large"), "瓶");
  await assert.rejects(readJson(stream(), 4, "too large"), {status: 413, message: "too large"});
  await assert.rejects(readJson(Readable.from([]), 5, ""), {status: 400});
  assert.deepEqual(await readJson(Readable.from([]), 5, "", {empty: true}), {});
  await assert.rejects(readJson(Readable.from(["{"]), 5, "", {invalid: "bad"}), {status: 400, message: "bad"});
  const headers: Record<string, string> = {};
  const res = {statusCode: 0, setHeader: (k: string, v: string) => { headers[k] = v; }, end: (body: string) => {
    assert.deepEqual(JSON.parse(body), {error: "bad"});
  }};
  jsonReply(res as never)(400, {error: "bad"});
  assert.equal(res.statusCode, 400);
  assert.equal(headers["Cache-Control"], "no-store");
  assert.equal(headers["Content-Type"], "application/json; charset=utf-8");
  const req = {headers: {host: "local", origin: "https://other"}};
  assert.throws(() => checkOrigin(req as never, "mismatch"), {status: 403, message: "mismatch"});
  req.headers.origin = "https://local";
  assert.throws(() => checkWrite(req as never), {status: 415});
});

test("Feishu reads paged customers, keeps partial linked logs and splits writes into batches of 100", async t => {
  // The adapter caches a tenant token by app id across calls in this process.
  const cfg = {appId: randomUUID(), appSecret: "mock", mode: "openapi" as const, baseToken: "base",
    tableId: "customers", logTableId: "logs", cachePath: "", larkProfile: "", larkBin: "", liveDisabled: false};
  const requests: string[] = [];
  const batches: number[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (url.includes("tenant_access_token")) return Response.json({code: 0, tenant_access_token: "mock"});
    if (url.endsWith("/batch_update")) {
      const {records} = JSON.parse(String(options.body));
      batches.push(records.length);
      return Response.json({code: 0, data: {records}});
    }
    const {search} = new URL(url);
    requests.push(search);
    const logs = url.includes("/logs/");
    const second = search.includes("page_token=next");
    if (logs && second) return Response.json({code: 1}, {status: 502});
    const item = logs ? {record_id: "log1", fields: {关联客户: ["rec2"], 跟进摘要: "Quote"}}
      : {record_id: second ? "rec2" : "rec1", fields: {客户名: second ? "Buyer" : "Shop"}};
    return Response.json({code: 0, data: {items: [item], has_more: logs || !second, page_token: "next"}});
  });
  const result = await pullViaOpenApi(cfg);
  assert.deepEqual(requests, ["?page_size=500", "?page_size=500&page_token=next", "?page_size=200", "?page_size=200&page_token=next"]);
  assert.equal(result.logsIncomplete, true);
  assert.equal(result.logs[0].customer, "Buyer");
  const updates = Array.from({length: 101}, (_, i) => ({recordId: "rec" + i, nextAction: ""}));
  assert.deepEqual(await updateViaOpenApi(cfg, updates), updates.map(u => u.recordId));
  assert.deepEqual(batches, [100, 1]);
  const log = {summary: "Quote", customerRecordId: "rec2", customerName: "Buyer", owner: "A",
    detail: "100", channel: "Email", actionType: "Reply"};
  const api = logFields(log, "openapi"), cli = logFields(log, "lark-cli");
  assert.deepEqual(api.关联客户, ["rec2"]);
  assert.deepEqual(cli.关联客户, [{id: "rec2"}]);
  assert.deepEqual(cli.沟通渠道, [api.沟通渠道]);
  assert.equal(api.详细记录与报价, "跟进人：A\n100");
});

test("document totals apply freight and discount once and each view owns its snapshot", () => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  const order = createOrder(data.templates[0], data);
  const scheme = order.schemes[0];
  scheme.freight = "30";
  scheme.discount = "10";
  scheme.products = [
    {...orderProduct(), name: "Bottle", quantity: "100", price: "1"},
    {...orderProduct(), name: "Bottle", quantity: "500", price: "0.9", quoteOnly: true},
  ];
  const total = (type: DocType) => totals(documentView(order, type).schemes[0], order.currency).total.toNumber();
  assert.deepEqual([total("quotation"), total("proforma")], [570, 120]);
  delete scheme.products[1].quoteOnly;
  assert.deepEqual([total("quotation"), total("proforma")], [570, 570]);
  const original = structuredClone(order);
  const view = documentView(order, "proforma");
  view.sharedTerms!.push({id: "test", text: "view only"});
  view.template.layoutOptions!.margin = "wide";
  view.doc!.bank!.account = "view only";
  assert.deepEqual(order, original);
});
