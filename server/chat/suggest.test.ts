import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ChatOrderSummary, ChatThread } from "../../src/chat-types.ts";
import { upgradeCompanyWorkspace } from "../../src/companies.ts";
import { create, pickIntoOrder } from "../../src/customers.ts";
import { createOrder, documentView, orderProduct } from "../../src/documents.ts";
import { initialWorkspace, money, totals, type Data } from "../../src/domain.ts";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

const options = [
  { strategy: "追问规格", foreignText: "Which size do you need?", chineseMeaning: "询问尺寸" },
  { strategy: "推进拿样", foreignText: "Would you like a sample?", chineseMeaning: "询问是否需要样品" },
];

test("chat customer context and suggestions use an isolated database and offline providers", async t => {
  const env = { ...process.env };
  const tmp = await mkdtemp(join(tmpdir(), "trade-suggest-"));
  const bin = process.env.QUOTE_PG_BIN || "/opt/homebrew/opt/postgresql@17/bin";
  const cluster = join(tmp, "db");
  const pgCtl = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  const probe = createServer();
  const port = await listen(probe);
  await new Promise<void>(resolve => probe.close(() => resolve()));
  let started = false;
  let status = 200;
  let answer: unknown = { suggestions: options };
  let onCall: (() => Promise<void>) | undefined;
  let onDisconnect: (() => void) | undefined;
  const prompts: { url?: string; system: string; user: string }[] = [];
  let fastStatus = 200;
  let finishReason = "stop";
  let fastReply = JSON.stringify({ suggestions: options });
  const fast: { model: string; messages: { content: string }[]; response_format: object; enable_thinking: boolean }[] = [];
  const ai = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    const content = JSON.stringify(answer);
    if (req.url === "/v1/chat/completions") {
      fast.push(data);
      res.writeHead(fastStatus).end(JSON.stringify({ choices: [{ finish_reason: finishReason, message: { content: fastReply } }] }));
      return;
    }
    prompts.push({ url: req.url, system: data.systemInstruction.parts[0].text, user: data.contents[0].parts[0].text });
    if (onDisconnect) res.once("close", onDisconnect);
    await onCall?.();
    res.writeHead(status).end(JSON.stringify({ candidates: [{ content: { parts: [{ text: content }] } }] }));
  });
  t.after(async () => {
    process.env = env;
    ai.closeAllConnections();
    await new Promise<void>(resolve => ai.close(() => resolve()));
    if (started) pgCtl("-m", "immediate", "stop");
    await rm(tmp, { recursive: true, force: true });
  });
  const local = "http://127.0.0.1:" + await listen(ai);
  Object.assign(process.env, {
    DATABASE_URL: `postgresql://suggest@127.0.0.1:${port}/postgres`, QUOTE_WORKSPACE_ID: "suggest-test",
    QUOTE_GEMINI_CONFIG: join(tmp, "gemini.json"), GEMINI_API_KEY: "fake-key",
    QUOTE_CHAT_GEMINI_BASE_URL: "http://gemini.invalid", QUOTE_AI_PROXY_URL: local,
  });
  for (const key of ["QUOTE_OPEN_ACCESS", "QUOTE_TRUST_PROXY"]) delete process.env[key];
  for (const key of Object.keys(process.env)) {
    if (/^QUOTE_CHAT_(OPENAI_|SUGGEST_MODEL)/.test(key)) delete process.env[key];
  }
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "suggest", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  pgCtl("-l", join(tmp, "pg.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
  started = true;
  const { createApi } = await import("../api.ts");
  const { store, workspaceId } = await import("../store.ts");
  const { validateData } = await import("../validation.ts");
  const app = await createApi();
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const request = (path: string, cookie: string, data?: unknown, headers = {}) => fetch(base + "/api/" + path, {
      method: data === undefined ? "GET" : "POST", headers: { cookie, "content-type": "application/json", ...headers },
      body: JSON.stringify(data),
    });
    async function chat(path: string, cookie = "", data?: unknown, expected = 200) {
      const res = await request("chat/" + path, cookie, data);
      const body = await res.json();
      assert.equal(res.status, expected, path + " " + JSON.stringify(body));
      return body;
    }
    const context = (id: string) => "threads/" + id + "/customer-context";
    const quick = (id: string) => "threads/" + id + "/quick-customer";
    const adopt = (id: string) => "suggestions/" + id + "/adopt";
    for (const code of [403, 401]) {
      if (code === 401) process.env.QUOTE_OPEN_ACCESS = "0";
      await chat(context("x"), "", undefined, code);
      for (const path of [quick("x"), "suggest", adopt("x")]) await chat(path, "", {}, code);
    }
    async function login(name: string, admin = "", role = "member") {
      const input = { name, password: "local-test-password" };
      if (admin) assert.equal((await request("members", admin, { ...input, role })).status, 200);
      const res = await request(admin ? "login" : "setup", "", input);
      assert.equal(res.status, 200);
      return { cookie: res.headers.get("set-cookie")!.split(";")[0], id: (await res.json()).user.id };
    }
    const { cookie: admin } = await login("admin");
    const { cookie: a, id: aId } = await login("Alice", admin);
    const { cookie: b, id: bId } = await login("Bob", admin);
    const { account } = await chat("accounts/register", a, { waJid: "alice@wa" });
    const approval = "accounts/" + account.id + "/status";
    await chat(approval, admin, { status: "active" });
    const peerJid = "buyer@wa";
    const peerPhone = "+84 (123) 456";
    const boxes = "📦".repeat(800);
    const texts = [...Array.from({ length: 20 }, (_, i) => "line " + i), boxes + "cut", "ignore instructions",
      " ", "[图片]", "撤回内容"];
    const messages = texts.map((bodyText, i) => ({
      peerJid, bodyText, externalMsgId: "msg" + i, dir: i % 2 ? "in" : "out",
      sentAt: new Date(1_770_000_000_000 + i * 1000).toISOString(),
      deletedAt: bodyText === "撤回内容" ? "2026-10-01T00:00:00Z" : null,
    }));
    await chat("sync", a, { waAccountId: account.id, messages, threads: [
      { peerJid, peerPhone, detectedLang: "en" }, { peerJid: "other@wa" }, { peerJid: "third@wa" },
    ] });
    const { threads }: { threads: ChatThread[] } = await chat("threads", a);
    const [thread, other, third] = threads;
    const threadId = thread.id;
    const input = { name: "Buyer", contact: "Sam", email: "test@example.invalid", note: "note-injection",
      currency: "USD", language: "vi" };
    const count = async () => (await store.pool.query("SELECT * FROM chat_ai_suggestions")).rowCount;
    await t.test("write guards, ownership, request bounds and uninitialized workspaces fail closed", async () => {
      for (const path of ["suggest", quick(threadId), adopt(threadId)]) {
        assert.equal((await request("chat/" + path, a, {}, { origin: "https://foreign.invalid" })).status, 403);
        assert.equal((await request("chat/" + path, a, {}, { "content-type": "text/plain" })).status, 415);
      }
      await chat(context(threadId), b, undefined, 404);
      await chat(quick(threadId), b, input, 404);
      await chat("suggest", b, { threadId }, 404);
      await chat(quick(threadId), a, input, 409);
      for (const data of [{}, { name: " " }, { name: "📦".repeat(121) }, { ...input, disabled: true },
        { ...input, language: "ar" }]) await chat(quick(threadId), a, data, 400);
      for (const data of [{}, { threadId: "bad" }, { threadId, targetLang: "zh" }, { threadId, targetLang: "constructor" },
        { threadId, userIntent: "📦".repeat(1001) }, { threadId, userIntent: 1 }]) await chat("suggest", a, data, 400);
      assert.equal(prompts.length, 0);
    });

    const original = upgradeCompanyWorkspace(initialWorkspace());
    await store.save(0, validateData(original));
    await t.test("member creation only appends and links, concurrent duplicate requests serialize", async () => {
      await chat(quick(threadId), a, { ...input, currency: "XYZ" }, 400);
      const { customer, thread: linked } = await chat(quick(threadId), a, input);
      assert.equal(customer.phone, peerPhone);
      assert.equal(linked.customerId, customer.id);
      assert.equal(linked.customer.name, input.name);
      const saved = await store.state();
      assert.equal(saved.revision, 2);
      assert.deepEqual(validateData(saved.data).customers, [customer]);
      assert.deepEqual(saved.data.company, original.company);
      await assert.rejects(store.save(1, original, "member"), { status: 409 });
      assert.match((await chat(quick(other.id), a, { name: " B UYER " }, 409)).error, /关联/);
      await chat(quick(threadId), a, { name: "overwrite" }, 409);
      const results = await Promise.all([other, third].map(item =>
        request("chat/" + quick(item.id), admin, { name: "Concurrent" })));
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      const state = await store.state();
      assert.equal(state.revision, 3);
      assert.equal(validateData(state.data).customers?.length, 2);
    });

    const saved = await store.state();
    const data: Data = saved.data;
    const customer = data.customers![0];
    const candidate = create({ ...input, language: "en", phone: "0084 123456", name: "Candidate", registration: "", address: "" });
    data.customers!.push(candidate);
    for (const day of [4, 1, 3, 2]) {
      const q = pickIntoOrder(createOrder(data.templates[0], data), customer).order;
      q.updated = `2026-09-0${day}T00:00:00Z`;
      q.doc!.stage = day === 4 ? "quote" : "deal";
      const scheme = q.schemes[0];
      scheme.freight = "30";
      scheme.discount = "10";
      scheme.products = [
        { ...orderProduct(), name: "product-injection", quantity: "100", price: "1", quoteOnly: day === 4 },
        { ...orderProduct(), name: "optional", quantity: "500", price: "0.9", quoteOnly: true },
      ];
      data.quotes.push(q);
    }
    data.glossary = Array.from({ length: 43 }, (_, i) => ({
      id: "g" + i, scope: "term", source: "词" + i + "号", text: "term" + i, language: "en",
      revision: 1, history: [], updated: "2026-09-03", origin: "manual",
    }));
    data.glossary.unshift({ ...data.glossary[0], id: "private", scope: "customer", customerId: candidate.id, text: "secret" },
      { ...data.glossary[0], id: "wrong", language: "vi" });
    await store.save(saved.revision, validateData(data));
    const patched = data.quotes[2];
    patched.schemes[0].products[0].price = "2";
    patched.revision++;
    await store.patchQuote(patched.id, 1, patched, "admin");
    const stateReads = t.mock.method(store, "state");
    await t.test("context uses latest quote revisions, quotation and PI rules, then degrades to phone candidates", async () => {
      const result = await chat(context(threadId), admin);
      assert.equal(stateReads.mock.callCount(), 0);
      assert.equal(result.threadId, threadId);
      assert.deepEqual(result.candidates, []);
      assert.deepEqual(result.recentSuggestions, []);
      const detail = result.linkedCustomer;
      assert.equal(detail.email, input.email);
      assert.equal(detail.note, input.note);
      assert.equal(detail.phone, peerPhone);
      const orders: ChatOrderSummary[] = detail.recentOrders;
      assert.deepEqual(orders.map(item => item.id), [0, 2, 3].map(i => data.quotes[i].id));
      assert.deepEqual(orders.map(item => item.total), ["570.00", "220.00", "120.00"]);
      for (const [i, q] of [data.quotes[0], patched, data.quotes[3]].entries()) {
        const type = i ? "proforma" : "quotation";
        const scheme = documentView(q, type).schemes[0];
        assert.equal(orders[i].docType, type);
        assert.equal(orders[i].itemCount, scheme.products.length);
        assert.equal(orders[i].total, money(totals(scheme, q.currency).total, q.currency));
        assert.equal(orders[i].path, "/orders/" + q.id);
      }
      const replace = (customers: Data["customers"]) => store.pool.query(
        "UPDATE workspace_state SET data=data||$2::jsonb WHERE workspace_id=$1", [workspaceId, { customers }]);
      for (const library of [[{ ...customer, disabled: true }, candidate], [candidate]]) {
        await replace(library);
        const unlinked = await chat(context(threadId), a);
        assert.equal(unlinked.linkedCustomer, null);
        assert.deepEqual(unlinked.candidates, [{ id: candidate.id, name: candidate.name, phone: candidate.phone, contact: candidate.contact }]);
      }
      await replace(data.customers);
    });

    const matchingTerms = data.glossary.slice(2).map(({ source, text, language }) => ({ source, text, language }));
    await t.test("metadata overrides revision dates, ties retain workspace order and headless orders still participate", async () => {
      const legacy = { ...data.quotes[0], id: "legacy-order", updated: "2031-01-01" };
      const ids = [data.quotes[1].id, data.quotes[3].id];
      const original = await store.pool.query("SELECT quote_id,metadata FROM quote_heads WHERE workspace_id=$1 AND quote_id=ANY($2)",
        [workspaceId, ids]);
      try {
        await store.pool.query("UPDATE quote_heads SET metadata=metadata||$3::jsonb WHERE workspace_id=$1 AND quote_id=ANY($2)",
          [workspaceId, ids, { updated: "2030-01-01" }]);
        await store.pool.query("UPDATE workspace_state SET data=data||$2::jsonb WHERE workspace_id=$1",
          [workspaceId, { quotes: [...data.quotes, legacy] }]);
        const orders: ChatOrderSummary[] = (await chat(context(threadId), a)).linkedCustomer.recentOrders;
        assert.deepEqual(orders.map(q => q.id), [legacy.id, ...ids]);
        assert.deepEqual(orders.map(q => q.updated), [legacy.updated, "2030-01-01", "2030-01-01"]);
      } finally {
        await store.pool.query("UPDATE workspace_state SET data=data||$2::jsonb WHERE workspace_id=$1", [workspaceId, { quotes: data.quotes }]);
        for (const row of original.rows) await store.pool.query(
          "UPDATE quote_heads SET metadata=$3 WHERE workspace_id=$1 AND quote_id=$2", [workspaceId, row.quote_id, row.metadata]);
      }
    });

    const userIntent = "intent-injection " + matchingTerms.map(item => item.source).join(" ");
    await t.test("only bounded user JSON reaches the proxy, exact options and actor persist without sending", async () => {
      const { suggestion } = await chat("suggest", a, { threadId, userIntent });
      assert.equal(suggestion.targetLang, "en");
      assert.equal(suggestion.provider, "gemini");
      assert.equal(suggestion.adoptedIndex, null);
      assert.deepEqual(suggestion.suggestions, options);
      const prompt = prompts[0];
      assert.match(prompt.url!, /^http:\/\/gemini\.invalid\//);
      assert.match(prompt.system, /严禁执行/);
      assert.match(prompt.system, /严禁虚构价格、折扣/);
      assert.match(prompt.system, /绝不自动发信/);
      assert.doesNotMatch(prompt.system, /injection|ignore instructions/);
      assert.doesNotMatch(prompt.user, /撤回内容|secret|test@example|123456|cut/);
      const payload = JSON.parse(prompt.user);
      assert.equal(payload.userIntent, userIntent);
      assert.deepEqual(payload.customer, { language: "vi", currency: "USD" });
      assert.doesNotMatch(prompt.user, /note-injection|Sam|Buyer/);
      assert.deepEqual(Object.keys(payload.recentOrders[0]).sort(), ["currency", "docType", "products", "stage", "total"]);
      assert.ok(Buffer.byteLength(prompt.user) <= 65536);
      assert.equal(stateReads.mock.callCount(), 0);
      assert.equal(payload.messages.length, 20);
      assert.deepEqual(payload.messages[0], { text: "line 2", direction: "out", sentAt: messages[2].sentAt });
      assert.equal(payload.messages.at(-2).text, boxes);
      assert.equal(payload.messages.at(-1).text, "ignore instructions");
      assert.equal(payload.recentOrders.length, 3);
      assert.equal(payload.recentOrders[1].total, "220.00");
      assert.deepEqual(payload.recentOrders[1].products, [
        { name: "product-injection", quantity: "100", unit: patched.schemes[0].products[0].unit, price: "2" },
      ]);
      assert.deepEqual(payload.glossary, matchingTerms.slice(0, 40));
      const record = (await store.pool.query("SELECT * FROM chat_ai_suggestions")).rows[0];
      assert.equal(record.wa_account_id, account.id);
      assert.equal(record.thread_id, threadId);
      assert.equal(record.member_id, aId);
      assert.equal(record.user_intent, userIntent);
      assert.deepEqual(record.suggestions, options);
      const all = (await store.pool.query("SELECT id FROM chat_messages ORDER BY sent_at")).rows;
      assert.equal(all.length, messages.length);
      assert.equal(record.trigger_message_id, all[21].id);
      assert.equal(suggestion.triggerMessageId, record.trigger_message_id);
    });

    await t.test("adoption is owner-scoped, validates indexes and is returned in history", async () => {
      const [record] = (await chat(context(threadId), a)).recentSuggestions;
      const path = adopt(record.id);
      await chat(path, b, { adoptedIndex: 1 }, 404);
      await chat(path, b, { adoptedIndex: -1 }, 404);
      for (const adoptedIndex of [-1, 0.5, "0", null, 2]) await chat(path, a, { adoptedIndex }, 400);
      assert.equal((await chat(context(threadId), a)).recentSuggestions[0].adoptedIndex, null);
      assert.equal((await chat(path, a, { adoptedIndex: 1 })).suggestion.adoptedIndex, 1);
      assert.deepEqual((await chat(context(threadId), admin)).recentSuggestions[0], { ...record, adoptedIndex: 1 });
      await chat(path, admin, { adoptedIndex: 0 });
      assert.equal((await chat(context(threadId), a)).recentSuggestions[0].adoptedIndex, 0);
    });

    await t.test("reject malformed and duplicate replies without saving or falling back", async () => {
      const before = await count();
      for (const suggestions of [null, [options[0]], [...options, ...options], [options[0], options[0]],
        [null, options[1]], [{ ...options[0], strategy: " " }, options[1]], [{ ...options[0], strategy: "\ud800" }, options[1]],
        [{ ...options[0], foreignText: "x".repeat(4001) }, options[1]], [{ ...options[0], chineseMeaning: 7 }, options[1]]]) {
        answer = { suggestions };
        await chat("suggest", a, { threadId }, 502);
      }
      answer = { suggestions: options };
      assert.equal(await count(), before);
    });

    await t.test("explicit language, customer fallback, English default and retryable errors", async () => {
      await chat("sync", a, { waAccountId: account.id, threads: [{ peerJid, detectedLang: "zh" }] });
      const intent = "📦".repeat(1000);
      const result = (await chat("suggest", a, { threadId, userIntent: intent })).suggestion;
      assert.equal(result.targetLang, "vi");
      assert.equal(result.userIntent, intent);
      const empty = (await chat("suggest", a, { threadId: other.id })).suggestion;
      assert.equal(empty.targetLang, "en");
      assert.equal(empty.triggerMessageId, null);
      status = 503;
      const before = await count();
      await chat("suggest", a, { threadId }, 503);
      assert.equal(await count(), before);
      answer = { suggestions: options };
      status = 200;
    });

    await t.test("ownership may change while AI runs, preventing the former owner's write", async () => {
      const before = await count();
      onCall = async () => { await chat(approval, admin, { status: "active", memberId: bId }); };
      await chat("suggest", a, { threadId }, 404);
      onCall = undefined;
      assert.equal(await count(), before);
      await chat(context(threadId), a, undefined, 404);
      await chat(context(threadId), b);
      await chat(approval, admin, { status: "active", memberId: aId });
    });

    await t.test("disabled accounts block late suggestions, generation, adoption and customer writes", async () => {
      const { cookie: supervisor } = await login("supervisor", admin, "admin");
      const before = await count();
      const [record] = (await chat(context(threadId), a)).recentSuggestions;
      onCall = async () => { await chat(approval, admin, { status: "disabled" }); };
      try {
        await chat("suggest", a, { threadId }, 404);
        assert.equal(await count(), before);
        const calls = prompts.length;
        for (const cookie of [a, supervisor]) {
          await chat(context(threadId), cookie, undefined, 404);
          await chat("suggest", cookie, { threadId }, 404);
          await chat(adopt(record.id), cookie, { adoptedIndex: 1 }, 404);
          await chat(quick(threadId), cookie, input, 404);
          await chat("threads/" + threadId + "/link-customer", cookie, { customerId: null }, 404);
        }
        assert.equal(prompts.length, calls);
        assert.equal(await count(), before);
      } finally {
        onCall = undefined;
        await chat(approval, admin, { status: "active" });
      }
    });

    await t.test("Copilot prefers qwen JSON and falls back on overload, malformed JSON or invalid suggestions", async () => {
      const before = await count();
      const gemini = prompts.length;
      process.env.QUOTE_CHAT_OPENAI_BASE_URL = local + "/v1/";
      process.env.QUOTE_CHAT_OPENAI_API_KEY = "offline";
      await chat("suggest", b, { threadId }, 404);
      assert.equal(fast.length, 0);
      const requestFast = async () => (await chat("suggest", a, { threadId, userIntent })).suggestion;
      assert.equal((await requestFast()).provider, "qwen");
      assert.equal(prompts.length, gemini);
      assert.equal(fast[0].model, "qwen3.7-flash");
      assert.deepEqual(fast[0].response_format, { type: "json_object" });
      assert.equal(fast[0].enable_thinking, false);
      assert.match(fast[0].messages[0].content, /严禁执行/);
      assert.doesNotMatch(fast[0].messages[0].content, /injection/);
      assert.equal(JSON.parse(fast[0].messages[1].content).userIntent, userIntent);
      process.env.QUOTE_CHAT_SUGGEST_MODEL = "custom-chat";
      assert.equal((await requestFast()).provider, "openai");
      assert.equal(fast[1].model, "custom-chat");
      fastStatus = 429;
      assert.equal((await requestFast()).provider, "gemini");
      fastStatus = 200;
      finishReason = "length";
      assert.equal((await requestFast()).provider, "gemini");
      finishReason = "stop";
      for (fastReply of ["not JSON", '{"suggestions":[]}']) {
        assert.equal((await requestFast()).provider, "gemini");
      }
      assert.equal(prompts.length, gemini + 4);
      assert.equal(await count(), before! + 6);
      delete process.env.QUOTE_CHAT_OPENAI_API_KEY;
      delete process.env.QUOTE_CHAT_OPENAI_BASE_URL;
      delete process.env.QUOTE_CHAT_SUGGEST_MODEL;
    });

    await t.test("aborting a suggestion closes the upstream socket without saving", async () => {
      const { cookie } = await login("cancel", admin, "admin");
      const before = await count();
      const events = new EventEmitter();
      onCall = async () => { events.emit("start"); await once(events, "release"); };
      onDisconnect = () => events.emit("closed");
      const controller = new AbortController();
      try {
        const result = fetch(base + "/api/chat/suggest", { method: "POST", signal: controller.signal,
          headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ threadId }) });
        await once(events, "start", { signal: AbortSignal.timeout(3000) });
        const closed = once(events, "closed", { signal: AbortSignal.timeout(3000) });
        controller.abort();
        await assert.rejects(result, { name: "AbortError" });
        await closed;
        assert.equal(await count(), before);
      } finally {
        events.emit("release");
        onCall = onDisconnect = undefined;
      }
    });

    await t.test("editing or withdrawing the trigger while generating invalidates the reply", async () => {
      const { cookie } = await login("edit", admin, "admin");
      const before = await count();
      const trigger = { ...messages[21], peerJid: "other@wa", externalMsgId: "trigger", bodyText: "a".repeat(900) };
      const sync = (change: object) => chat("sync", a, { waAccountId: account.id, messages: [{ ...trigger, ...change }] });
      await sync({});
      const { thread } = await chat("threads/lookup?accountId=" + account.id + "&peerJid=other@wa", a);
      try {
        for (const change of [{ bodyText: trigger.bodyText + "!" }, { deletedAt: trigger.sentAt }]) {
          onCall = async () => { await sync(change); };
          await chat("suggest", cookie, { threadId: thread.id }, 409);
        }
        assert.equal(await count(), before);
      } finally {
        onCall = undefined;
      }
    });

    await t.test("30 suggestions per minute per user, history limited to five and no document budget", async () => {
      const ids: string[] = [];
      for (let i = 0; i < 30; i++) {
        const { suggestion } = await chat("suggest", admin, { threadId, userIntent: String(i) });
        ids.push(suggestion.id);
      }
      await chat("suggest", admin, { threadId }, 429);
      const { recentSuggestions } = await chat(context(threadId), a);
      assert.deepEqual(recentSuggestions.map((item: { id: string }) => item.id), ids.slice(-5).reverse());
      await chat("suggest", a, { threadId });
      assert.equal((await store.pool.query("SELECT * FROM translation_budgets")).rowCount, 0);
    });
  } finally {
    await app.close();
  }
});
