import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash, createHmac, randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import {mkdtemp, rm} from "node:fs/promises";
import {createServer as createHttpServer, type IncomingMessage} from "node:http";
import {createServer as createNetServer, type Socket} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {
  CARD_APPROVAL_NOT_CONNECTED_NOTICE,
  INTERNAL_IM_SECRET_MASK,
  OPENWS_MISSING_CHATID_NOTICE,
  UNBOUND_USER_NOTICE,
  buildRedactedDigestSummary,
  type InternalImMemberBinding,
} from "../../src/internal-im-domain.ts";
import {IdempotencyGuard} from "./idempotency.ts";
import {
  WeComSlidingRateLimiter,
  buildDingTalkSignedUrl,
  buildDingTalkWebhookPayload,
  buildFeishuWebhookPayload,
  buildWeComWebhookPayload,
  computeDingTalkSignature,
  computeFeishuSignature,
  sendInternalImWebhook,
} from "./webhooks.ts";
import {WeComOpenWsClient} from "./wecom-openws.ts";

async function unusedPort(): Promise<number> {
  const socket = createNetServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const addr = socket.address();
  assert.ok(addr && typeof addr !== "string");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return addr.port;
}

// Minimal RFC 6455 text-frame server (zero external dependencies) for local OpenWS integration tests.
function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x81, len]), payload]);
  }
  if (len < 65536) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([header, payload]);
}

function decodeWsFrames(buffer: Buffer): {frames: Array<{opcode: number; payload: Buffer}>; rest: Buffer} {
  const frames: Array<{opcode: number; payload: Buffer}> = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let cursor = offset + 2;
    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const maskBytes = masked ? 4 : 0;
    if (cursor + maskBytes + payloadLen > buffer.length) break;
    const mask = masked ? buffer.subarray(cursor, cursor + 4) : null;
    cursor += maskBytes;
    const raw = Buffer.from(buffer.subarray(cursor, cursor + payloadLen));
    if (mask) {
      for (let i = 0; i < raw.length; i++) raw[i] ^= mask[i % 4];
    }
    frames.push({opcode, payload: raw});
    offset = cursor + payloadLen;
  }
  return {frames, rest: buffer.subarray(offset)};
}

async function startMockWsServer(options?: {
  subscribeErrcode?: number;
  subscribeErrmsg?: string;
  sendAckErrcode?: number;
  sendAckErrmsg?: string;
}) {
  const received: Array<Record<string, unknown>> = [];
  const sockets = new Set<Socket>();
  const waiters: Array<() => void> = [];
  let connectionCount = 0;
  const notify = () => {
    while (waiters.length) waiters.shift()?.();
  };

  const server = createHttpServer();
  server.on("upgrade", (req: IncomingMessage, socket: Socket) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n"),
    );
    connectionCount++;
    sockets.add(socket);
    let buf: Buffer = Buffer.alloc(0);
    socket.on("data", chunk => {
      const part = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      buf = Buffer.concat([buf, part]);
      const decoded = decodeWsFrames(buf);
      buf = decoded.rest;
      for (const frame of decoded.frames) {
        if (frame.opcode === 0x8) {
          socket.end();
          continue;
        }
        if (frame.opcode === 0x1) {
          try {
            const parsed = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
            received.push(parsed);
            const reqId = (parsed.headers as {req_id?: string} | undefined)?.req_id ?? "";
            if (parsed.cmd === "aibot_subscribe") {
              socket.write(encodeWsTextFrame(JSON.stringify({
                cmd: "aibot_subscribe_ack",
                headers: {req_id: reqId},
                errcode: options?.subscribeErrcode ?? 0,
                errmsg: options?.subscribeErrmsg ?? "ok",
              })));
            } else if (parsed.cmd === "ping") {
              socket.write(encodeWsTextFrame(JSON.stringify({
                cmd: "pong",
                headers: {req_id: reqId},
              })));
            } else if (parsed.cmd === "aibot_send_msg") {
              socket.write(encodeWsTextFrame(JSON.stringify({
                cmd: "aibot_send_msg_ack",
                headers: {req_id: reqId},
                errcode: options?.sendAckErrcode ?? 0,
                errmsg: options?.sendAckErrmsg ?? "ok",
              })));
            }
            notify();
          } catch {
            /* ignore malformed */
          }
        }
      }
    });
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  return {
    url: `ws://127.0.0.1:${addr.port}`,
    received,
    getConnectionCount: () => connectionCount,
    pushFrame(frame: Record<string, unknown>) {
      const encoded = encodeWsTextFrame(JSON.stringify(frame));
      for (const s of sockets) s.write(encoded);
    },
    async waitFor(predicate: (items: Array<Record<string, unknown>>) => boolean, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(received)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for WS frame. Received: ${JSON.stringify(received)}`);
        }
        await new Promise<void>(resolve => {
          const t = setTimeout(resolve, Math.min(remaining, 50));
          waiters.push(() => {
            clearTimeout(t);
            resolve();
          });
        });
      }
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test("Feishu & DingTalk signatures, deduplicated headings, redirect blocking, and WeCom 20/min coalescer", async t => {
  // Feishu exact spec: HMAC-SHA256(key = `${ts}\n${secret}`, msg = '') base64
  const tsSec = 1735603200;
  const feishuSecret = "fs-signing-key-99";
  const expectedFeishu = createHmac("sha256", `${tsSec}\n${feishuSecret}`).update("").digest("base64");
  assert.equal(computeFeishuSignature(tsSec, feishuSecret), expectedFeishu);

  const digest = buildRedactedDigestSummary(
    {pendingReplyCount: 2, overdueFollowupCount: 1, upcomingItineraryCount: 3, pendingApprovalCount: 0},
    {companyName: "Vela", generatedAt: "2026-12-31T08:00:00Z"},
  );
  const wecomPayload = buildWeComWebhookPayload({title: digest.title, body: digest.markdown}) as {
    markdown: {content: string};
  };
  assert.equal((wecomPayload.markdown.content.match(/### Vela 协同晨报/g) ?? []).length, 1);

  const dingPayload = buildDingTalkWebhookPayload({title: digest.title, body: digest.markdown}) as {
    markdown: {text: string};
  };
  assert.equal((dingPayload.markdown.text.match(/### Vela 协同晨报/g) ?? []).length, 1);

  const feishuPayload = buildFeishuWebhookPayload(
    {title: digest.title, body: `${digest.markdown}\n成本价 19.50`},
    feishuSecret,
    tsSec,
  );
  assert.equal(feishuPayload.timestamp, String(tsSec));
  assert.equal(feishuPayload.sign, expectedFeishu);
  assert.equal(feishuPayload.msg_type, "interactive");
  assert.doesNotMatch(JSON.stringify(feishuPayload), /19\.50/);
  assert.doesNotMatch(
    ((feishuPayload.card as {elements: Array<{content: string}>}).elements[0].content),
    /^### Vela 协同晨报/,
  );

  // DingTalk exact spec: HMAC-SHA256(key = secret, msg = `${tsMs}\n${secret}`) base64 + encodeURIComponent
  const tsMs = 1735603200123;
  const dingSecret = "SEC_dingtalk_key_88";
  const expectedDing = encodeURIComponent(
    createHmac("sha256", dingSecret).update(`${tsMs}\n${dingSecret}`).digest("base64"),
  );
  assert.equal(computeDingTalkSignature(tsMs, dingSecret), expectedDing);
  const signedUrl = buildDingTalkSignedUrl(
    "https://oapi.dingtalk.com/robot/send?access_token=abc",
    dingSecret,
    tsMs,
  );
  assert.equal(
    signedUrl,
    `https://oapi.dingtalk.com/robot/send?access_token=abc&timestamp=${tsMs}&sign=${expectedDing}`,
  );

  // HTTP 302 redirect must be rejected via redirect: 'error'
  const redirectServer = createHttpServer((_req, res) => {
    res.writeHead(302, {Location: "http://169.254.169.254/latest/meta-data/"});
    res.end();
  });
  await new Promise<void>(resolve => redirectServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => redirectServer.close(() => resolve())));
  const rAddr = redirectServer.address();
  assert.ok(rAddr && typeof rAddr !== "string");
  const redirectRes = await sendInternalImWebhook(
    {id: "redir-1", provider: "feishu", webhookUrl: `http://127.0.0.1:${rAddr.port}/hook`},
    {title: "Test", body: "Body"},
    {allowLocalTest: true},
  );
  assert.equal(redirectRes.ok, false);
  assert.equal(redirectRes.status, 0);

  // WeCom 20 messages / 60s sliding-window rate limiter & batch coalescing
  const limiter = new WeComSlidingRateLimiter({maxPerWindow: 20, windowMs: 60_000});
  const key = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k1";
  const t0 = 1_000_000;
  for (let i = 0; i < 20; i++) {
    const res = limiter.tryAcquireOrQueue(key, {title: `M${i}`, body: `B${i}`}, t0 + i * 100);
    assert.equal(res.allowed, true);
  }
  const q1 = limiter.tryAcquireOrQueue(key, {title: "突发提醒1", body: "催厂出货"}, t0 + 3000);
  const q2 = limiter.tryAcquireOrQueue(key, {title: "突发提醒2", body: "客户急回"}, t0 + 3500);
  assert.equal(q1.allowed, false);
  assert.equal(q2.allowed, false);
  if (!q2.allowed) assert.equal(q2.queuedCount, 2);
  assert.equal(limiter.drainCoalesced(key, t0 + 4000), null);
  const coalesced = limiter.drainCoalesced(key, t0 + 60_001);
  assert.ok(coalesced);
  assert.match(coalesced.title, /合并提醒（2 条）/);
  assert.match(coalesced.body, /催厂出货/);
  assert.match(coalesced.body, /客户急回/);
  limiter.clear();
});

test("IdempotencyGuard deduplicates within TTL and bounds memory with LRU eviction", () => {
  const guard = new IdempotencyGuard({maxEntries: 16, ttlMs: 5000});
  const now = 100_000;
  assert.equal(guard.tryAcquire("evt-1", now), true);
  assert.equal(guard.tryAcquire("evt-1", now + 1000), false);
  assert.equal(guard.tryAcquire("evt-1", now + 6000), true);
  for (let i = 0; i < 30; i++) {
    assert.equal(guard.tryAcquire(`k-${i}`, now + 7000 + i), true);
  }
  assert.equal(guard.size, 16);
});

test("WeComOpenWsClient rejects errcode!==0 subscribe_ack without marking connected or looping", async t => {
  const mockWs = await startMockWsServer({subscribeErrcode: 40001, subscribeErrmsg: "invalid secret"});
  t.after(() => mockWs.close());

  const statuses: string[] = [];
  const client = new WeComOpenWsClient({
    id: "openws-bad-auth",
    botId: "bad-bot",
    secret: "wrong-secret",
    endpointUrl: mockWs.url,
    baseReconnectMs: 50,
    onStatusChange: s => statuses.push(s),
  });
  t.after(() => client.stop());

  client.start();
  await mockWs.waitFor(items => items.some(f => f.cmd === "aibot_subscribe"));
  await new Promise(resolve => setTimeout(resolve, 180));

  assert.equal(client.getStatus(), "disconnected");
  assert.equal(statuses.includes("connected"), false, "must never report connected on errcode !== 0");
  assert.match(client.getLastError(), /40001/);
  assert.equal(mockWs.getConnectionCount(), 1, "must stop invalid-credential reconnect loops");
});

test("WeComOpenWsClient handshake, targetChatId + req_id ACK, honest unwired card callback, bind code, and redaction", async t => {
  const mockWs = await startMockWsServer();
  t.after(() => mockWs.close());

  const bindings = new Map<string, InternalImMemberBinding>();
  const activeCodes = new Map<string, {userId: string; displayName: string; role: "admin" | "member"}>([
    ["654321", {userId: "u-sales-1", displayName: "林晓", role: "member"}],
  ]);
  let queryCalls = 0;

  const client = new WeComOpenWsClient({
    id: "openws-1",
    botId: "aib-bot-01",
    secret: "aib-sec-01",
    endpointUrl: mockWs.url,
    pingIntervalMs: 80,
    baseReconnectMs: 50,
    forbiddenRefsProvider: async () => ["工厂底价表_秘密.xlsx"],
    onVerifyBindCode: async (code, externalUserId) => {
      const matched = activeCodes.get(code);
      if (!matched) return {ok: false, message: "绑定码无效"};
      activeCodes.delete(code);
      bindings.set(externalUserId, {
        externalUserId,
        provider: "wecom",
        userId: matched.userId,
        displayName: matched.displayName,
        role: matched.role,
        boundAt: new Date().toISOString(),
      });
      return {ok: true, message: `身份绑定成功，已关联 Vela 成员「${matched.displayName}」。`};
    },
    onLookupBinding: async externalUserId => bindings.get(externalUserId) ?? null,
    onGroupQuery: async ({binding, text}) => {
      queryCalls++;
      return `收到 ${binding.displayName} 询问「${text}」：报价参考 USD 18.5，costPrice: 12.10，formulaText: cost * 1.35，毛利率 28%，附件 工厂底价表_秘密.xlsx`;
    },
  });
  t.after(() => client.stop());

  client.start();
  await mockWs.waitFor(items => items.some(f => f.cmd === "aibot_subscribe") && items.some(f => f.cmd === "ping"));
  assert.equal(client.getStatus(), "connected");

  // 1. Active send WITHOUT targetChatId fails cleanly without sending a targetless frame
  const missingChatRes = await client.send({title: "日报", body: "内容"});
  assert.equal(missingChatRes.ok, false);
  assert.equal(missingChatRes.detail, OPENWS_MISSING_CHATID_NOTICE);
  assert.equal(mockWs.received.some(f => f.cmd === "aibot_send_msg"), false);

  // 2. Active send WITH chatId includes chatid, deduplicates heading, and awaits req_id ACK
  const digest = buildRedactedDigestSummary(
    {pendingReplyCount: 1, overdueFollowupCount: 0, upcomingItineraryCount: 2, pendingApprovalCount: 0},
    {companyName: "Vela", generatedAt: "2026-12-31T08:00:00Z"},
  );
  const sendOk = await client.send({title: digest.title, body: digest.markdown}, {chatId: "wr_team_001"});
  assert.equal(sendOk.ok, true);
  const sentFrame = mockWs.received.find(f => f.cmd === "aibot_send_msg") as {
    body: {chatid: string; markdown: {content: string}};
  };
  assert.equal(sentFrame.body.chatid, "wr_team_001");
  assert.equal((sentFrame.body.markdown.content.match(/### Vela 协同晨报/g) ?? []).length, 1);

  // 3. Unbound user query must fail closed
  mockWs.pushFrame({
    cmd: "aibot_msg_callback",
    headers: {req_id: "req-unbound-1"},
    body: {event_id: "evt-unbound-1", chattype: "group", from: {userid: "wx_stranger"}, text: {content: "@Vela 查订单"}},
  });
  await mockWs.waitFor(items =>
    items.some(f => f.cmd === "aibot_respond_msg" && (f.headers as {req_id?: string})?.req_id === "req-unbound-1"),
  );
  const unboundResp = mockWs.received.find(
    f => f.cmd === "aibot_respond_msg" && (f.headers as {req_id?: string})?.req_id === "req-unbound-1",
  ) as {body: {stream: {content: string; finish: boolean}}};
  assert.equal(unboundResp.body.stream.content, UNBOUND_USER_NOTICE);
  assert.equal(queryCalls, 0);

  // 4. Bind wx_linxiao via 6-digit code
  mockWs.pushFrame({
    cmd: "aibot_msg_callback",
    headers: {req_id: "req-bind-1"},
    body: {event_id: "evt-bind-1", chattype: "single", from: {userid: "wx_linxiao"}, text: {content: "绑定 654321"}},
  });
  await mockWs.waitFor(items =>
    items.some(f => f.cmd === "aibot_respond_msg" && (f.headers as {req_id?: string})?.req_id === "req-bind-1"),
  );
  assert.equal(bindings.get("wx_linxiao")?.userId, "u-sales-1");

  // 5. Group @ message: fast ACK + idempotency dedupe + strict redaction
  const groupFrame = {
    cmd: "aibot_msg_callback",
    headers: {req_id: "req-grp-1"},
    body: {event_id: "evt-grp-1", chattype: "group", chatid: "grp-9", from: {userid: "wx_linxiao"}, text: {content: "@Vela 今日报价进度"}},
  };
  mockWs.pushFrame(groupFrame);
  mockWs.pushFrame(groupFrame);
  await mockWs.waitFor(items =>
    items.some(f => f.cmd === "aibot_respond_msg" && (f.headers as {req_id?: string})?.req_id === "req-grp-1"),
  );
  const ackIdx = mockWs.received.findIndex(
    f => f.cmd === "aibot_ack" && (f.headers as {req_id?: string})?.req_id === "req-grp-1",
  );
  const replyIdx = mockWs.received.findIndex(
    f => f.cmd === "aibot_respond_msg" && (f.headers as {req_id?: string})?.req_id === "req-grp-1",
  );
  assert.ok(ackIdx >= 0 && replyIdx > ackIdx, "fast ACK must precede async stream reply");
  assert.equal(queryCalls, 1, "duplicate event_id must not double-execute");
  const grpReply = mockWs.received[replyIdx] as {body: {stream: {content: string; finish: boolean}}};
  assert.doesNotMatch(grpReply.body.stream.content, /12\.10|cost \* 1\.35|28%|工厂底价表_秘密\.xlsx/);

  // 6. Unwired card callback MUST return honest not-connected notice (no fake success!)
  mockWs.pushFrame({
    cmd: "aibot_event_callback",
    headers: {req_id: "req-card-honest"},
    body: {event_id: "evt-card-honest", from: {userid: "wx_linxiao"}, event: {event_key: "approval_1", selected_key: "approve"}},
  });
  await mockWs.waitFor(items =>
    items.some(f => f.cmd === "aibot_respond_update_msg" && (f.headers as {req_id?: string})?.req_id === "req-card-honest"),
  );
  const honestCard = mockWs.received.find(
    f => f.cmd === "aibot_respond_update_msg" && (f.headers as {req_id?: string})?.req_id === "req-card-honest",
  ) as {body: {template_card: {sub_title_text: string}}};
  assert.equal(honestCard.body.template_card.sub_title_text, CARD_APPROVAL_NOT_CONNECTED_NOTICE);
});

test("PG17 /api/settings/internal-channels* hardening: member masking, live members check, bind rate-limit, digest RBAC/scoping, provider unbind, and startup boot", async t => {
  const envBackup = {...process.env};
  const root = await mkdtemp(join(tmpdir(), "trade-kit-internal-im-"));
  const bin = process.env.QUOTE_PG_BIN || [
    "/opt/homebrew/opt/postgresql@17/bin",
    "/usr/local/opt/postgresql@17/bin",
    "/usr/lib/postgresql/17/bin",
    "/Applications/Vela.app/Contents/Resources/runtime/postgres/bin",
    "C:/Program Files/PostgreSQL/17/bin",
  ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
  assert.ok(bin, "PostgreSQL 17 bin directory must exist");

  const cluster = join(root, "cluster");
  const pgPort = await unusedPort();
  const control = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], {stdio: "ignore"});
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "im_test", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  control("-l", join(root, "pg.log"), "-o", `-h 127.0.0.1 -p ${pgPort}`, "-w", "start");

  const receivedHooks: Array<{path: string; query: URLSearchParams; body: Record<string, unknown>}> = [];
  const hookServer = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      const fullUrl = new URL(req.url || "/", "http://127.0.0.1");
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : {};
      receivedHooks.push({path: fullUrl.pathname, query: fullUrl.searchParams, body});
      res.writeHead(200, {"Content-Type": "application/json"});
      res.end(JSON.stringify({errcode: 0, errmsg: "ok", code: 0, msg: "success"}));
    });
  });
  await new Promise<void>(resolve => hookServer.listen(0, "127.0.0.1", resolve));
  const hookAddr = hookServer.address();
  assert.ok(hookAddr && typeof hookAddr !== "string");
  const hookBase = `http://127.0.0.1:${hookAddr.port}`;

  const bootWs = await startMockWsServer();

  const wsId = `im-ws-${randomUUID().slice(0, 8)}`;
  process.env.DATABASE_URL = `postgresql://im_test@127.0.0.1:${pgPort}/postgres`;
  process.env.QUOTE_WORKSPACE_ID = wsId;
  process.env.QUOTE_OPEN_ACCESS = "0";
  process.env.VELA_INTERNAL_IM_ALLOW_LOCAL_TEST = "1";
  process.env.VELA_INTERNAL_IM_DISABLE_LIVE_WS = "1";

  t.after(async () => {
    await bootWs.close();
    await new Promise<void>(resolve => hookServer.close(() => resolve()));
    try { control("-m", "fast", "-w", "stop"); } catch {}
    for (const key of [
      "DATABASE_URL",
      "QUOTE_WORKSPACE_ID",
      "QUOTE_OPEN_ACCESS",
      "VELA_INTERNAL_IM_ALLOW_LOCAL_TEST",
      "VELA_INTERNAL_IM_DISABLE_LIVE_WS",
      "VELA_WECOM_OPENWS_URL",
    ]) {
      if (envBackup[key] === undefined) delete process.env[key];
      else process.env[key] = envBackup[key];
    }
    await rm(root, {recursive: true, force: true});
  });

  const {createApi} = await import("../api.ts");
  const {store} = await import("../store.ts");
  const {findMemberBinding, redeemMemberBindCode, resetBindCodeRateLimiters} = await import("./store.ts");
  const {resetDigestRateLimiter} = await import("./api.ts");
  const {bootInternalImGateways, stopAllInternalImGateways} = await import("./gateway-manager.ts");
  resetBindCodeRateLimiters();
  resetDigestRateLimiter();

  const app = await createApi();
  const base = await app.listen({host: "127.0.0.1", port: 0});
  t.after(async () => {
    stopAllInternalImGateways();
    await app.close();
  });

  const reqApi = (
    path: string,
    cookie = "",
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(cookie ? {Cookie: cookie} : {}),
        ...(body !== undefined ? {"Content-Type": "application/json"} : {}),
      },
      ...(body !== undefined ? {body: JSON.stringify(body)} : {}),
    });

  // 1. Setup admin and member accounts
  const setupRes = await reqApi("/api/setup", "", {name: "admin-im", password: "strong-password-123"}, "POST");
  assert.equal(setupRes.status, 200);
  const adminCookie = setupRes.headers.get("set-cookie")!.split(";")[0];
  const adminUser = (await setupRes.json()).user as {id: string; name: string};

  const createMemberRes = await reqApi(
    "/api/members",
    adminCookie,
    {name: "sales-im", password: "strong-password-123", role: "member"},
    "POST",
  );
  assert.equal(createMemberRes.status, 200);
  const memberUser = (await createMemberRes.json()).user as {id: string; name: string};

  const loginMemberRes = await reqApi(
    "/api/login",
    "",
    {name: "sales-im", password: "strong-password-123"},
    "POST",
  );
  assert.equal(loginMemberRes.status, 200);
  const memberCookie = loginMemberRes.headers.get("set-cookie")!.split(";")[0];

  // 2. openAccess === true must fail closed (403)
  process.env.QUOTE_OPEN_ACCESS = "1";
  assert.equal((await reqApi("/api/settings/internal-channels")).status, 403);
  assert.equal((await reqApi("/api/settings/internal-channels/digest", "", {}, "POST")).status, 403);
  process.env.QUOTE_OPEN_ACCESS = "0";

  // 3. Admin saves Feishu + WeCom OpenWS channels
  const feishuSecret = "feishu-real-secret-xyz";
  const saveRes = await reqApi(
    "/api/settings/internal-channels",
    adminCookie,
    {
      companyId: "comp-a",
      channels: [
        {
          id: "ch-feishu",
          name: "外贸飞书群",
          provider: "feishu",
          mode: "webhook",
          enabled: true,
          triggers: ["morning_digest", "urgent_reply"],
          webhookUrl: `${hookBase}/feishu?token=secret-url-token`,
          signingSecret: feishuSecret,
        },
        {
          id: "ch-openws",
          name: "企微智能机器人",
          provider: "wecom",
          mode: "wecom_openws",
          enabled: true,
          triggers: ["morning_digest"],
          botId: "aib-secret-bot-id",
          targetChatId: "wr_comp_a_group",
          signingSecret: "openws-real-secret",
        },
      ],
    },
    "PUT",
  );
  assert.equal(saveRes.status, 200);
  const adminSaved = await saveRes.json();
  assert.equal(adminSaved.channels[0].webhookUrl, `${hookBase}/feishu?token=secret-url-token`);
  assert.equal(adminSaved.channels[0].signingSecret, INTERNAL_IM_SECRET_MASK);
  assert.equal(adminSaved.channels[1].botId, "aib-secret-bot-id");
  assert.equal(adminSaved.channels[1].targetChatId, "wr_comp_a_group");

  // 4. Non-admin member GET MUST redact webhookUrl, botId, targetChatId, signingSecret
  const memberGet = await (await reqApi("/api/settings/internal-channels?companyId=comp-a", memberCookie)).json();
  assert.equal(memberGet.canManage, false);
  assert.equal(memberGet.channels[0].webhookUrl, undefined);
  assert.equal(memberGet.channels[0].hasWebhookUrl, true);
  assert.equal(memberGet.channels[0].hasSecret, true);
  assert.equal(memberGet.channels[0].signingSecret, undefined);
  assert.equal(memberGet.channels[1].botId, undefined);
  assert.equal(memberGet.channels[1].targetChatId, undefined);
  assert.doesNotMatch(JSON.stringify(memberGet), /secret-url-token|aib-secret-bot-id|wr_comp_a_group/);

  // 5. Non-admin member CANNOT call POST /digest (403)
  assert.equal(
    (await reqApi("/api/settings/internal-channels/digest", memberCookie, {companyId: "comp-a"}, "POST")).status,
    403,
  );

  // 6. Seed cross-company & cross-member records and verify strict companyId + ownerMemberId scoping in digest
  const accA = randomUUID();
  const accB = randomUUID();
  await store.pool.query(
    `INSERT INTO wa_accounts(id, workspace_id, member_id, wa_jid, status, company_id)
     VALUES($1, $2, $3, 'a@s.wa', 'active', 'comp-a'), ($4, $2, $3, 'b@s.wa', 'active', 'comp-b')`,
    [accA, wsId, adminUser.id, accB],
  );
  await store.pool.query(
    `INSERT INTO chat_threads(id, workspace_id, wa_account_id, peer_jid, customer_id, needs_reply)
     VALUES($1, $2, $3, 'p1@s.wa', 'cust-a1', true), ($4, $2, $5, 'p2@s.wa', 'cust-b1', true), ($6, $2, $5, 'p3@s.wa', 'cust-b2', true)`,
    [randomUUID(), wsId, accA, randomUUID(), accB, randomUUID()],
  );
  await store.pool.query(
    `INSERT INTO crm_profiles(workspace_id, customer_id, next_followup)
     VALUES($1, 'cust-a1', '2026-01-01'), ($1, 'cust-b1', '2026-01-01'), ($1, 'cust-b2', '2026-01-01')`,
    [wsId],
  );
  await store.pool.query(
    `INSERT INTO customer_itineraries(id, workspace_id, customer_id, title, visit_type, status, start_at, end_at, created_by)
     VALUES($1, $2, 'cust-a1', 'Visit A', 'visit', 'planned', now(), now() + interval '1 hour', $3),
           ($4, $2, 'cust-b1', 'Visit B', 'visit', 'confirmed', now(), now() + interval '1 hour', $3)`,
    [randomUUID(), wsId, adminUser.id, randomUUID()],
  );
  const botAdmin = randomUUID();
  const botMember = randomUUID();
  await store.pool.query(
    `INSERT INTO bot_profiles(workspace_id, owner_member_id, id, name)
     VALUES($1, $2, $3, 'Admin Bot'), ($1, $4, $5, 'Member Bot')`,
    [wsId, adminUser.id, botAdmin, memberUser.id, botMember],
  );
  await store.pool.query(
    `INSERT INTO bot_decisions(workspace_id, owner_member_id, bot_id, id, kind, op_id, semantic_key, payload, state, expires_at)
     VALUES($1, $2, $3, $4, 'decision_propose', $5, 'sem-a', '{"companyId":"comp-a"}'::jsonb, 'pending', now() + interval '1 day'),
           ($1, $6, $7, $8, 'decision_propose', $9, 'sem-m', '{"companyId":"comp-a"}'::jsonb, 'pending', now() + interval '1 day'),
           ($1, $2, $3, $10, 'decision_propose', $11, 'sem-b', '{"companyId":"comp-b"}'::jsonb, 'pending', now() + interval '1 day')`,
    [wsId, adminUser.id, botAdmin, randomUUID(), randomUUID(), memberUser.id, botMember, randomUUID(), randomUUID(), randomUUID(), randomUUID()],
  );

  const digestRes = await reqApi("/api/settings/internal-channels/digest", adminCookie, {companyId: "comp-a"}, "POST");
  assert.equal(digestRes.status, 200);
  const digestJson = await digestRes.json();
  assert.match(digestJson.digest.markdown, /待回客户会话：1 条/);
  assert.match(digestJson.digest.markdown, /到期或超期跟进：1 位/);
  assert.match(digestJson.digest.markdown, /近期客户行程事项：1 项/);
  assert.match(digestJson.digest.markdown, /待确认审批建议：1 项/);

  // 7. Digest perMinute rate limit (6 allowed, 7th returns 429)
  for (let i = 0; i < 5; i++) {
    const r = await reqApi("/api/settings/internal-channels/digest", adminCookie, {companyId: "comp-a"}, "POST");
    assert.equal(r.status, 200);
  }
  const throttled = await reqApi("/api/settings/internal-channels/digest", adminCookie, {companyId: "comp-a"}, "POST");
  assert.equal(throttled.status, 429);

  // 8. Real-time PG members verification (role downgrade & disabled fail-closed) + provider-scoped unbind
  const code1 = (await (await reqApi("/api/settings/internal-channels/bind-code", adminCookie, {}, "POST")).json()).bindCode.code;
  assert.equal((await redeemMemberBindCode(code1, "ext_same_id", "wecom")).ok, true);
  const code2 = (await (await reqApi("/api/settings/internal-channels/bind-code", adminCookie, {}, "POST")).json()).bindCode.code;
  assert.equal((await redeemMemberBindCode(code2, "ext_same_id", "feishu")).ok, true);

  // Provider-scoped revoke deletes ONLY wecom, preserving feishu!
  const revokeWecom = await reqApi("/api/settings/internal-channels/bindings/wecom/ext_same_id", adminCookie, {}, "DELETE");
  assert.equal(revokeWecom.status, 200);
  assert.equal(await findMemberBinding("ext_same_id", "wecom"), null);
  assert.equal((await findMemberBinding("ext_same_id", "feishu"))?.role, "admin");

  // Downgrade member in PG -> live role immediately reflects 'member'
  await store.pool.query("UPDATE members SET role='member' WHERE id=$1", [adminUser.id]);
  assert.equal((await findMemberBinding("ext_same_id", "feishu"))?.role, "member");

  // Disable member in PG -> findMemberBinding immediately fails closed (null)
  await store.pool.query("UPDATE members SET disabled=true WHERE id=$1", [adminUser.id]);
  assert.equal(await findMemberBinding("ext_same_id", "feishu"), null);

  // Re-enable admin for remaining checks
  await store.pool.query("UPDATE members SET disabled=false, role='admin' WHERE id=$1", [adminUser.id]);

  // 9. Bind-code brute-force rate limit (>5 attempts per minute for same externalUserId)
  resetBindCodeRateLimiters();
  for (let i = 0; i < 5; i++) {
    const attempt = await redeemMemberBindCode("000000", "wx_bruteforce", "wecom");
    assert.equal(attempt.ok, false);
    assert.equal(attempt.rateLimited, undefined);
  }
  const blockedAttempt = await redeemMemberBindCode("000000", "wx_bruteforce", "wecom");
  assert.equal(blockedAttempt.ok, false);
  assert.equal(blockedAttempt.rateLimited, true);

  // 10. Startup boot reconciles saved enabled wecom_openws channels and wires real company-scoped onGroupQuery
  const memberCode = (await (await reqApi("/api/settings/internal-channels/bind-code", memberCookie, {}, "POST")).json()).bindCode.code;
  resetBindCodeRateLimiters();
  assert.equal((await redeemMemberBindCode(memberCode, "wx_boot_member", "wecom")).ok, true);

  process.env.VELA_INTERNAL_IM_DISABLE_LIVE_WS = "0";
  process.env.VELA_WECOM_OPENWS_URL = bootWs.url;
  const bootedCount = await bootInternalImGateways();
  assert.equal(bootedCount, 1);
  await bootWs.waitFor(items => items.some(f => f.cmd === "aibot_subscribe"));

  // Push group @ query to the auto-booted gateway and verify real company-scoped digest reply (without private member bot_decisions!)
  bootWs.pushFrame({
    cmd: "aibot_msg_callback",
    headers: {req_id: "req-boot-query"},
    body: {event_id: "evt-boot-query", chattype: "group", chatid: "wr_comp_a_group", from: {userid: "wx_boot_member"}, text: {content: "@Vela 今日播报"}},
  });
  await bootWs.waitFor(items =>
    items.some(f => f.cmd === "aibot_respond_msg" && (f.headers as {req_id?: string})?.req_id === "req-boot-query"),
  );
  const bootReply = bootWs.received.find(
    f => f.cmd === "aibot_respond_msg" && (f.headers as {req_id?: string})?.req_id === "req-boot-query",
  ) as {body: {stream: {content: string}}};
  assert.match(bootReply.body.stream.content, /待回客户会话：1 条/);
  assert.match(bootReply.body.stream.content, /近期客户行程事项：1 项/);
  assert.match(bootReply.body.stream.content, /待确认审批建议：0 项/, "multi-person group query must not leak private member bot_decisions");

  stopAllInternalImGateways();
});
