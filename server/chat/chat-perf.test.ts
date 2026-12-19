import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

async function offline(t: TestContext, handler: RequestListener) {
  const env = { ...process.env };
  const tmp = await mkdtemp(join(tmpdir(), "chat-perf-"));
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    process.env = env;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(tmp, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  Object.assign(process.env, {
    DATABASE_URL: "postgresql://127.0.0.1:1/unused", QUOTE_CHAT_OPENAI_BASE_URL: url,
    QUOTE_CHAT_OPENAI_CONFIG: join(tmp, "openai.json"), QUOTE_GEMINI_CONFIG: join(tmp, "gemini.json"),
    QUOTE_CHAT_OPENAI_API_KEY: "offline", QUOTE_CHAT_GEMINI_BASE_URL: url, GEMINI_API_KEY: "",
    QUOTE_CHAT_OPENAI_MODEL: "local", QUOTE_CHAT_SUGGEST_MODEL: "local",
  });
}

test("translation LRU charges actual entries, evicts by bytes, expires and rejects oversized fields", async t => {
  const large = "📦".repeat(16000);
  let translatedText = large;
  let backTranslation = large;
  await offline(t, (req, res) => {
    req.resume();
    const content = JSON.stringify({ translatedText, backTranslation, sourceLang: "zh" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  const { store } = await import("../store.ts");
  t.mock.method(store.pool, "query", async () => ({ rows: [] }));
  const { translateDraft, chatTranslationCacheStatsForTest: stats, clearChatTranslationCacheForTest: clear } =
    await import("./translate.ts");
  t.after(clear);
  const user = { id: "test", name: "local", role: "member" } as const;
  const run = (i: number) => translateDraft(user, { mode: "draft", text: "报价" + i, targetLang: "en" });
  const charges: number[] = [];
  for (let i = 0; i < 105; i++) {
    const reply = await run(i);
    assert.equal(reply.cached, false);
    charges.push(256 + 2 * (64 + JSON.stringify(reply).length));
    assert.ok(stats().bytes <= 12 * 1024 * 1024);
  }
  const { entries, bytes } = stats();
  assert.ok(entries > 0 && entries < charges.length);
  assert.equal(bytes, charges.slice(-entries).reduce((sum, n) => sum + n));
  assert.equal((await run(104)).cached, true);
  assert.deepEqual(stats(), { entries, bytes });
  translatedText = "ok";
  backTranslation = "好";
  assert.equal((await run(0)).cached, false);
  clear();
  await run(1);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 86_400_001);
  translatedText = large + "!";
  await assert.rejects(run(1), { status: 502 });
  assert.deepEqual(stats(), { entries: 0, bytes: 0 });
  translatedText = "ok";
  backTranslation = large + "!";
  await assert.rejects(run(1), { status: 502 });
  assert.deepEqual(stats(), { entries: 0, bytes: 0 });
});

test("AI requests share global and user slots and cancellation removes queued work", async t => {
  let calls = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await offline(t, async (req, res) => {
    req.resume();
    calls++;
    await held;
    res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
  });
  const { callChatAiJson } = await import("./ai-http.ts");
  const run = (userId: string, signal?: AbortSignal) => callChatAiJson({ userId, systemPrompt: "", userPayload: {}, signal });
  const waitFor = async (expected: number) => {
    const start = performance.now();
    while (calls < expected && performance.now() - start < 1000) await delay(5);
    assert.equal(calls, expected);
  };
  const pending = [run("one"), run("one"), run("one")];
  try {
    await waitFor(3);
    const abort = new AbortController();
    const queued = run("one", abort.signal);
    await delay(50);
    assert.equal(calls, 3);
    abort.abort();
    await assert.rejects(queued, { status: 409 });
    for (let i = 0; i < 6; i++) pending.push(run("other" + i));
    await waitFor(8);
    await delay(50);
    assert.equal(calls, 8);
  } finally {
    release();
    await Promise.all(pending);
  }
  assert.equal(calls, 9);
});

test("provider attempts include connection retries and stop at four", async t => {
  let calls = 0;
  await offline(t, (req, res) => {
    req.resume();
    if (++calls % 2) return req.socket.destroy();
    if (calls === 2) res.writeHead(400).end("enable_thinking");
    else res.writeHead(503).end();
  });
  process.env.GEMINI_API_KEY = "offline";
  const { callChatAiJson } = await import("./ai-http.ts");
  await assert.rejects(callChatAiJson({ userId: "test", systemPrompt: "test", userPayload: {} }), { status: 503 });
  assert.equal(calls, 4);
});

test("a full account queue rejects immediately and leaves unrelated accounts runnable", async t => {
  const { accountTransaction } = await import("./store.ts");
  const { store } = await import("../store.ts");
  const transactions = t.mock.method(store, "transaction", async (work: () => Promise<void>) => work());
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const pending = Array.from({ length: 13 }, () => accountTransaction("held", () => held));
  try {
    await assert.rejects(accountTransaction("held", async () => {}), { status: 503 });
    await accountTransaction("other", async () => {});
    assert.equal(transactions.mock.callCount(), 2);
  } finally {
    release();
    await Promise.all(pending);
  }
  assert.equal(transactions.mock.callCount(), 14);
});

test("invalid pool overrides retain five slots and failed rollback evicts the client without masking the error", async t => {
  const { Store } = await import("../store.ts");
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  for (const [value, expected] of [["0", 5], ["-1", 5], ["1.2", 5], ["999", 5], ["7", 7]] as const) {
    process.env.QUOTE_PG_POOL_MAX = value;
    const store = new Store("postgresql://127.0.0.1:1/unused");
    assert.equal(store.pool.options.max, expected);
    await store.close();
  }
  const store = new Store("postgresql://127.0.0.1:1/unused");
  const release = t.mock.fn();
  t.mock.method(store.pool, "connect", async () => ({
    query: async (sql: string) => { if (sql === "ROLLBACK") throw new Error("disconnected"); }, release,
  }));
  const original = new Error("business error");
  await assert.rejects(store.transaction(async () => { throw original; }), error => error === original);
  assert.equal(release.mock.callCount(), 1);
  assert.deepEqual(release.mock.calls[0].arguments, [true]);
  await store.close();
});
