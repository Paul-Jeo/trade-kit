import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BotChatTurnEvent, BotChatTurnResult } from "../../src/bot-desktop-bridge.ts";
import {
  createBotDesktopClient,
  resolveBotSurfaceMode,
} from "../../src/shared/bot-desktop-client.ts";
import { createLocalCliApiMiddleware } from "./local-cli-api.ts";
import { LocalCliBridge, type CliBinaryInfo } from "./local-cli-bridge.ts";

function makeTempEnv(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "vela-local-cli-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storeFile = join(dir, "private", "local-cli-providers.json");
  const homeDir = join(dir, "home");
  mkdirSync(join(homeDir, ".codex"), { recursive: true });
  mkdirSync(join(homeDir, ".claude"), { recursive: true });
  mkdirSync(join(homeDir, ".gemini", "antigravity-cli"), { recursive: true });
  return { dir, storeFile, homeDir };
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

async function startMiddlewareServer(
  t: { after: (fn: () => void | Promise<void>) => void },
  handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void,
) {
  const server = createServer((req, res) => {
    handler(req, res, () => {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Not found" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return `http://127.0.0.1:${addr.port}`;
}

async function invokeMiddleware(
  handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void,
  opts: {
    method?: string;
    url: string;
    remoteAddress?: string;
    headers?: Record<string, string>;
    body?: unknown;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const chunks: Buffer[] = [];
  const payload = opts.body !== undefined ? Buffer.from(JSON.stringify(opts.body), "utf8") : null;
  const req = {
    method: opts.method ?? "GET",
    url: opts.url,
    headers: {
      host: "127.0.0.1:5173",
      ...(payload ? { "content-type": "application/json", "content-length": String(payload.length) } : {}),
      ...(opts.headers ?? {}),
    },
    socket: { remoteAddress: opts.remoteAddress ?? "127.0.0.1" },
    once() {
      return this;
    },
    iterator() {
      return (async function* () {
        if (payload) yield payload;
      })();
    },
  } as unknown as IncomingMessage;

  let status = 200;
  let ended = false;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const res = {
    get statusCode() {
      return status;
    },
    set statusCode(code: number) {
      status = code;
    },
    get writableEnded() {
      return ended;
    },
    headersSent: false,
    setHeader() {},
    write(chunk: string | Buffer) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      ended = true;
      resolveDone();
    },
  } as unknown as ServerResponse;

  handler(req, res, () => {
    status = 404;
    chunks.push(Buffer.from(JSON.stringify({ error: "Not found" })));
    ended = true;
    resolveDone();
  });

  await done;
  return { status, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> };
}

test("local CLI bridge rejects non-loopback, proxy-forwarded, disabled, and unauthenticated requests", async (t) => {
  const { storeFile, homeDir } = makeTempEnv(t);
  const bridge = new LocalCliBridge({
    storeFile,
    homeDir,
    resolveCli: () => null,
  });

  const authedMiddleware = createLocalCliApiMiddleware({
    bridge,
    getUser: () => ({ id: "11111111-1111-4111-8111-111111111111", name: "Admin", role: "admin" }),
    env: {},
  });

  const remote = await invokeMiddleware(authedMiddleware, {
    url: "/api/local-bot-bridge/status",
    remoteAddress: "192.168.1.42",
  });
  assert.equal(remote.status, 403);

  const proxied = await invokeMiddleware(authedMiddleware, {
    url: "/api/local-bot-bridge/status",
    remoteAddress: "127.0.0.1",
    headers: { "x-forwarded-for": "203.0.113.10" },
  });
  assert.equal(proxied.status, 403);

  const badHost = await invokeMiddleware(authedMiddleware, {
    url: "/api/local-bot-bridge/status",
    remoteAddress: "127.0.0.1",
    headers: { host: "evil.example.com" },
  });
  assert.equal(badHost.status, 403);

  const disabledMiddleware = createLocalCliApiMiddleware({
    bridge,
    getUser: () => ({ id: "11111111-1111-4111-8111-111111111111", name: "Admin", role: "admin" }),
    env: { VELA_LOCAL_CLI_BRIDGE: "0" },
  });
  const disabled = await invokeMiddleware(disabledMiddleware, {
    url: "/api/local-bot-bridge/status",
    remoteAddress: "127.0.0.1",
  });
  assert.equal(disabled.status, 403);

  const unauthedMiddleware = createLocalCliApiMiddleware({
    bridge,
    getUser: () => undefined,
    env: {},
  });
  const unauthed = await invokeMiddleware(unauthedMiddleware, {
    url: "/api/local-bot-bridge/status",
    remoteAddress: "127.0.0.1",
  });
  assert.equal(unauthed.status, 401);

  const ok = await invokeMiddleware(authedMiddleware, {
    url: "/api/local-bot-bridge/status",
    remoteAddress: "127.0.0.1",
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.available, true);
  assert.equal(ok.body.bridgeVersion, 1);
});

test("CLI detection, agy effort-family collapsing, codex/claude metadata, and masked API key store", async (t) => {
  const { storeFile, homeDir } = makeTempEnv(t);

  writeFileSync(
    join(homeDir, ".codex", "auth.json"),
    JSON.stringify({
      tokens: {
        id_token: makeFakeJwt({
          email: "ops@vela.test",
          "https://api.openai.com/auth": { chatgpt_plan_type: "pro" },
        }),
      },
    }),
  );
  writeFileSync(
    join(homeDir, ".codex", "models_cache.json"),
    JSON.stringify({
      models: [
        {
          slug: "gpt-5.4",
          display_name: "GPT-5.4",
          supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
          default_reasoning_level: "medium",
          context_window: 272000,
        },
      ],
    }),
  );

  const fakeClis: Partial<Record<string, CliBinaryInfo>> = {
    antigravity: { file: "/usr/local/bin/agy", args: [], version: "1.6.4" },
    codex: { file: "/usr/local/bin/codex", args: [], version: "0.180.0" },
    claude: { file: "/usr/local/bin/claude", args: [], version: "2.1.358" },
  };

  const bridge = new LocalCliBridge({
    storeFile,
    homeDir,
    env: {},
    resolveCli: (provider) => fakeClis[provider] ?? null,
    probeCli: async (cli, args) => {
      if (cli.file.endsWith("agy") && args[0] === "models") {
        return [
          "Fetching available models...",
          "gemini-4-neon-low\tGemini Neon (Low)",
          "gemini-4-neon-medium\tGemini Neon (Medium)",
          "gemini-4-neon-high\tGemini Neon (High)",
          "gemini-4-neon-xhigh\tGemini Neon (XHigh)",
          "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
          "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
        ].join("\n");
      }
      if (cli.file.endsWith("agy") && args[0] === "usage") {
        return "Quota:\nGemini Models Weekly Limit Remaining 87%\n";
      }
      if (cli.file.endsWith("claude") && args[0] === "auth") {
        return JSON.stringify({ loggedIn: true, email: "claude@vela.test", subscriptionType: "max" });
      }
      return "";
    },
  });

  const baseUrl = await startMiddlewareServer(
    t,
    createLocalCliApiMiddleware({
      bridge,
      getUser: () => ({ id: "11111111-1111-4111-8111-111111111111", name: "Member", role: "member" }),
      env: {},
    }),
  );

  const refreshRes = await fetch(`${baseUrl}/api/local-bot-bridge/providers/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(refreshRes.status, 200);
  const state = (await refreshRes.json()) as {
    available: boolean;
    providers: Array<{
      id: string;
      cliInstalled: boolean;
      cliVersion: string | null;
      accounts: Array<{ id: string; loggedIn: boolean; email?: string | null; maskedKey?: string | null; usage?: { remainingPercent?: number } | null }>;
      models: Array<{ id: string; efforts: Array<{ value: string }> }>;
    }>;
  };
  assert.equal(state.available, true);

  const agy = state.providers.find((p) => p.id === "antigravity")!;
  assert.equal(agy.cliInstalled, true);
  assert.equal(agy.cliVersion, "1.6.4");
  const neon = agy.models.find((m) => m.id === "gemini-4-neon");
  assert.ok(neon, "expected Orca effort-family collapsing for gemini-4-neon");
  assert.deepEqual(
    neon.efforts.map((e) => e.value),
    ["low", "medium", "high", "xhigh"],
  );
  assert.equal(agy.accounts[0]?.usage?.remainingPercent, 87);

  const codex = state.providers.find((p) => p.id === "codex")!;
  assert.equal(codex.cliInstalled, true);
  assert.equal(codex.accounts[0]?.email, "ops@vela.test");
  assert.equal(codex.accounts[0]?.loggedIn, true);

  const claude = state.providers.find((p) => p.id === "claude")!;
  assert.equal(claude.cliInstalled, true);
  assert.equal(claude.accounts[0]?.email, "claude@vela.test");
  assert.equal(claude.accounts[0]?.loggedIn, true);

  // Add DeepSeek API account and confirm masked secret + 0o600 permissions + delete
  const secret = "sk-deepseek-super-secret-9876";
  const addRes = await fetch(`${baseUrl}/api/local-bot-bridge/providers/account`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "deepseek", label: "DeepSeek 主账号", apiKey: secret }),
  });
  assert.equal(addRes.status, 200);
  const afterAddText = await addRes.text();
  assert.equal(afterAddText.includes(secret), false, "raw API key must never be echoed in HTTP responses");
  const afterAdd = JSON.parse(afterAddText) as typeof state;
  const dsAcc = afterAdd.providers.find((p) => p.id === "deepseek")!.accounts[0];
  assert.equal(dsAcc.maskedKey, "••••9876");
  assert.equal(dsAcc.loggedIn, true);

  if (process.platform !== "win32") {
    assert.equal(statSync(storeFile).mode & 0o777, 0o600);
  }

  const delRes = await fetch(`${baseUrl}/api/local-bot-bridge/providers/account/${dsAcc.id}?provider=deepseek`, {
    method: "DELETE",
  });
  assert.equal(delRes.status, 200);
  const afterDel = (await delRes.json()) as typeof state;
  assert.equal(afterDel.providers.find((p) => p.id === "deepseek")!.accounts.length, 0);
});

test("mocked CLI execution persists reply, streams SSE, supports cancel and handles timeout/errors", async (t) => {
  const { storeFile, homeDir } = makeTempEnv(t);
  const persisted: Array<{ chatId: string; text: string; ok: boolean }> = [];
  let mode: "ok" | "slow" | "auth_error" = "ok";
  let seenPromptInput = "";

  const bridge = new LocalCliBridge({
    storeFile,
    homeDir,
    timeoutMs: 120,
    resolveCli: (provider) =>
      provider === "antigravity" ? { file: "/usr/local/bin/agy", args: [], version: "1.6.4" } : null,
    executeCli: async ({ input, signal, onStdout, onStderr }) => {
      seenPromptInput = input;
      if (mode === "auth_error") {
        onStderr(Buffer.from("Error: 401 unauthorized, please sign in"));
        return 1;
      }
      if (mode === "slow") {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")), {
            once: true,
          });
        });
        return 0;
      }
      onStdout(Buffer.from(JSON.stringify({ event: "init", conversation_id: "conv-1" }) + "\n"));
      onStdout(
        Buffer.from(
          JSON.stringify({
            event: "step_update",
            step_update: { step_type: "agent_response", text_delta: "已根据公司产品库整理回复：" },
          }) + "\n",
        ),
      );
      onStdout(
        Buffer.from(
          JSON.stringify({
            event: "result",
            result: {
              status: "OK",
              response: "已根据公司产品库整理回复：报价单草稿已准备就绪。",
              usage: { input_tokens: 120, output_tokens: 45 },
            },
          }) + "\n",
        ),
      );
      return 0;
    },
  });

  const baseUrl = await startMiddlewareServer(
    t,
    createLocalCliApiMiddleware({
      bridge,
      getUser: () => ({ id: "11111111-1111-4111-8111-111111111111", name: "Admin", role: "admin" }),
      env: {},
      loadWorkspaceContext: async () => "当前主体公司：星海贸易\n产品库（共 2 项）：不锈钢杯 / CUP-01",
      persistRunReply: async ({ chatId, result }) => {
        persisted.push({ chatId, text: result.text, ok: result.ok });
      },
    }),
  );

  // 1. JSON run persists assistant reply and includes workspace context
  const chatUuid = "22222222-2222-4222-8222-222222222222";
  const runRes = await fetch(`${baseUrl}/api/local-bot-bridge/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chatId: chatUuid,
      botName: "外贸助手",
      provider: "antigravity",
      model: "gemini-4-neon",
      effort: "high",
      prompt: "帮我整理客户报价",
    }),
  });
  assert.equal(runRes.status, 200);
  const runJson = (await runRes.json()) as BotChatTurnResult;
  assert.equal(runJson.ok, true);
  assert.match(runJson.text, /报价单草稿已准备就绪/);
  assert.equal(runJson.usage?.inputTokens, 120);
  assert.match(seenPromptInput, /星海贸易/);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].chatId, chatUuid);
  assert.equal(persisted[0].ok, true);

  // 2. SSE streaming returns turn events + final result without persisting when persistReply: false
  const sseRes = await fetch(`${baseUrl}/api/local-bot-bridge/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({
      chatId: chatUuid,
      botName: "外贸助手",
      provider: "antigravity",
      prompt: "流式测试",
      stream: true,
      persistReply: false,
    }),
  });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
  const sseBody = await sseRes.text();
  assert.match(sseBody, /event: turn/);
  assert.match(sseBody, /event: result/);
  assert.equal(persisted.length, 1, "persistReply: false must not duplicate persisted message");

  // 3. Auth error handling
  mode = "auth_error";
  const authErrRes = await fetch(`${baseUrl}/api/local-bot-bridge/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chatId: "ephemeral-chat",
      botName: "外贸助手",
      provider: "antigravity",
      prompt: "测试鉴权失败",
    }),
  });
  const authErrJson = (await authErrRes.json()) as BotChatTurnResult;
  assert.equal(authErrJson.ok, false);
  assert.equal(authErrJson.code, "auth");

  // 4. Timeout handling
  mode = "slow";
  const timeoutRes = await fetch(`${baseUrl}/api/local-bot-bridge/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chatId: "ephemeral-timeout",
      botName: "外贸助手",
      provider: "antigravity",
      prompt: "测试超时",
    }),
  });
  const timeoutJson = (await timeoutRes.json()) as BotChatTurnResult;
  assert.equal(timeoutJson.ok, false);
  assert.match(timeoutJson.error, /超时/);

  // 5. Explicit cancel via /cancel
  const longBridge = new LocalCliBridge({
    storeFile,
    homeDir,
    timeoutMs: 10_000,
    resolveCli: (provider) =>
      provider === "antigravity" ? { file: "/usr/local/bin/agy", args: [], version: "1.6.4" } : null,
    executeCli: async ({ signal }) => {
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      });
      return 0;
    },
  });
  const cancelRunId = "run-cancel-test-1";
  const runPromise = longBridge.runTurn(
    {
      runId: cancelRunId,
      chatId: "chat-cancel",
      botName: "外贸助手",
      provider: "antigravity",
      prompt: "慢任务",
    },
    { userId: "u1" },
  );
  await new Promise((r) => setTimeout(r, 15));
  const cancelRes = longBridge.cancelRun(cancelRunId, "u1");
  assert.equal(cancelRes.cancelled, true);
  const cancelledResult = await runPromise;
  assert.equal(cancelledResult.ok, false);
  assert.equal(cancelledResult.code, "cancelled");
});

test("botDesktopClient stays in web_degraded on 404 or non-loopback host, and activates on 200 local bridge", async (t) => {
  // 1. Non-loopback host (like Playwright workbench.mjs https://trade-kit.test / https://vela.test): ZERO probe requests!
  let remoteFetchCount = 0;
  const remoteClient = createBotDesktopClient({
    getWindow: () => ({ location: { hostname: "trade-kit.test" } }),
    fetcher: (async () => {
      remoteFetchCount += 1;
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(remoteFetchCount, 0, "non-loopback hosts must never probe /api/local-bot-bridge/status");
  assert.equal(remoteClient.getSnapshot().bridgePresent, false);
  assert.equal(resolveBotSurfaceMode(remoteClient.getSnapshot()), "web_degraded");
  remoteClient.dispose();

  // 2. Loopback host where /api/local-bot-bridge/status returns 404 -> strictly stays web_degraded
  let probe404Count = 0;
  const client404 = createBotDesktopClient({
    getWindow: () => ({ location: { hostname: "127.0.0.1" } }),
    fetcher: (async () => {
      probe404Count += 1;
      return new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(probe404Count, 1);
  assert.equal(client404.getSnapshot().bridgePresent, false);
  assert.equal(resolveBotSurfaceMode(client404.getSnapshot()), "web_degraded");
  client404.dispose();

  // 3. Loopback host backed by real LocalCliApiMiddleware -> activates bridge, lists providers, streams chat turn!
  const { storeFile, homeDir } = makeTempEnv(t);
  const bridge = new LocalCliBridge({
    storeFile,
    homeDir,
    resolveCli: (provider) =>
      provider === "antigravity" ? { file: "/usr/local/bin/agy", args: [], version: "1.6.4" } : null,
    executeCli: async ({ onStdout }) => {
      onStdout(
        Buffer.from(
          JSON.stringify({
            event: "step_update",
            step_update: { step_type: "agent_response", text_delta: "本地桥接已打通" },
          }) + "\n",
        ),
      );
      onStdout(
        Buffer.from(
          JSON.stringify({
            event: "result",
            result: { status: "OK", response: "本地桥接已打通！" },
          }) + "\n",
        ),
      );
      return 0;
    },
  });
  const baseUrl = await startMiddlewareServer(
    t,
    createLocalCliApiMiddleware({
      bridge,
      getUser: () => ({ id: "11111111-1111-4111-8111-111111111111", name: "Admin", role: "admin" }),
      env: {},
      loadWorkspaceContext: async () => "",
    }),
  );

  const liveClient = createBotDesktopClient({
    getWindow: () => ({ location: { hostname: "127.0.0.1" } }),
    fetcher: ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" && input.startsWith("/") ? `${baseUrl}${input}` : input;
      return fetch(url, init);
    }) as typeof fetch,
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for local bridge activation")), 2000);
    const unsub = liveClient.subscribe(() => {
      const snap = liveClient.getSnapshot();
      if (snap.bridgePresent && snap.providerAccounts.available) {
        clearTimeout(timer);
        unsub();
        resolve();
      }
    });
  });

  const snap = liveClient.getSnapshot();
  assert.equal(snap.bridgePresent, true);
  assert.equal(snap.botChatSupported, true);
  assert.equal(snap.providerAccountsSupported, true);
  assert.equal(snap.schedulerSupported, false);
  assert.equal(liveClient.hasChatSuggestSupport(), true);
  assert.equal(resolveBotSurfaceMode(snap), "desktop_ready");

  const events: BotChatTurnEvent[] = [];
  const unsubEvents = liveClient.subscribeBotChatEvents((ev) => events.push(ev));
  const turn = await liveClient.startBotChatTurn({
    chatId: "web-local-chat-1",
    botName: "测试助手",
    provider: "antigravity",
    prompt: "你好",
  });
  unsubEvents();
  assert.equal(turn.ok, true);
  assert.equal(turn.text, "本地桥接已打通！");
  assert.ok(events.some((e) => e.kind === "started"));
  assert.ok(events.some((e) => e.kind === "completed"));
  liveClient.dispose();
});
