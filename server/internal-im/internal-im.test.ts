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
  INTERNAL_IM_SECRET_MASK,
  UNBOUND_USER_NOTICE,
  type InternalImMemberBinding,
} from "../../src/internal-im-domain.ts";
import {IdempotencyGuard} from "./idempotency.ts";
import {
  WeComSlidingRateLimiter,
  buildDingTalkSignedUrl,
  buildFeishuWebhookPayload,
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

async function startMockWsServer() {
  const received: Array<Record<string, unknown>> = [];
  const sockets = new Set<Socket>();
  const waiters: Array<() => void> = [];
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
            if (parsed.cmd === "aibot_subscribe") {
              const reqId = (parsed.headers as {req_id?: string} | undefined)?.req_id ?? "";
              socket.write(encodeWsTextFrame(JSON.stringify({
                cmd: "aibot_subscribe_ack",
                headers: {req_id: reqId},
                errcode: 0,
                errmsg: "ok",
              })));
            } else if (parsed.cmd === "ping") {
              const reqId = (parsed.headers as {req_id?: string} | undefined)?.req_id ?? "";
              socket.write(encodeWsTextFrame(JSON.stringify({
                cmd: "pong",
                headers: {req_id: reqId},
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

test("Feishu & DingTalk HMAC-SHA256 signatures and WeCom 20/min sliding-window coalescer", () => {
  // Feishu exact spec: HMAC-SHA256(key = `${ts}\n${secret}`, msg = '') base64
  const tsSec = 1735603200;
  const feishuSecret = "fs-signing-key-99";
  const expectedFeishu = createHmac("sha256", `${tsSec}\n${feishuSecret}`).update("").digest("base64");
  assert.equal(computeFeishuSignature(tsSec, feishuSecret), expectedFeishu);
  const feishuPayload = buildFeishuWebhookPayload(
    {title: "测试卡片", body: "成本价 19.50"},
    feishuSecret,
    tsSec,
  );
  assert.equal(feishuPayload.timestamp, String(tsSec));
  assert.equal(feishuPayload.sign, expectedFeishu);
  assert.equal(feishuPayload.msg_type, "interactive");
  assert.doesNotMatch(JSON.stringify(feishuPayload), /19\.50/);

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

test("WeComOpenWsClient handshake, ping, idempotency dedupe, bind code, redacted group reply, and card update", async t => {
  const mockWs = await startMockWsServer();
  t.after(() => mockWs.close());

  const bindings = new Map<string, InternalImMemberBinding>();
  const activeCodes = new Map<string, {userId: string; displayName: string; role: "admin" | "member"}>([
    ["654321", {userId: "u-sales-1", displayName: "林晓", role: "member"}],
  ]);
  let queryCalls = 0;
  let cardCalls = 0;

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
    onCardAction: async ({binding, actionKey}) => {
      cardCalls++;
      return {
        title: `审批状态：${actionKey === "approve" ? "已内部同意" : "已退回"}`,
        desc: `处理人：${binding.displayName}`,
        statusText: "已更新审批记录，外部客户消息需在 Vela 手动确认发送。",
      };
    },
  });
  t.after(() => client.stop());

  client.start();
  await mockWs.waitFor(items => items.some(f => f.cmd === "aibot_subscribe") && items.some(f => f.cmd === "ping"));
  const sub = mockWs.received.find(f => f.cmd === "aibot_subscribe") as {body: {bot_id: string; secret: string}};
  assert.equal(sub.body.bot_id, "aib-bot-01");
  assert.equal(sub.body.secret, "aib-sec-01");
  assert.equal(client.getStatus(), "connected");

  // 1. Unbound user query & card callback must fail closed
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
  assert.equal(unboundResp.body.stream.finish, true);
  assert.equal(unboundResp.body.stream.content, UNBOUND_USER_NOTICE);
  assert.equal(queryCalls, 0);

  mockWs.pushFrame({
    cmd: "aibot_event_callback",
    headers: {req_id: "req-card-unbound"},
    body: {event_id: "evt-card-unbound", from: {userid: "wx_stranger"}, event: {event_key: "approval_1", selected_key: "approve"}},
  });
  await mockWs.waitFor(items =>
    items.some(f => f.cmd === "aibot_respond_update_msg" && (f.headers as {req_id?: string})?.req_id === "req-card-unbound"),
  );
  const unboundCard = mockWs.received.find(
    f => f.cmd === "aibot_respond_update_msg" && (f.headers as {req_id?: string})?.req_id === "req-card-unbound",
  ) as {body: {template_card: {sub_title_text: string}}};
  assert.equal(unboundCard.body.template_card.sub_title_text, UNBOUND_USER_NOTICE);
  assert.equal(cardCalls, 0);

  // 2. Private message 6-digit bind code binds wx_linxiao -> u-sales-1
  mockWs.pushFrame({
    cmd: "aibot_msg_callback",
    headers: {req_id: "req-bind-1"},
    body: {event_id: "evt-bind-1", chattype: "single", from: {userid: "wx_linxiao"}, text: {content: "绑定 654321"}},
  });
  await mockWs.waitFor(items =>
    items.some(f => f.cmd === "aibot_respond_msg" && (f.headers as {req_id?: string})?.req_id === "req-bind-1"),
  );
  assert.equal(bindings.get("wx_linxiao")?.userId, "u-sales-1");

  // 3. Group @ message from bound user: fast ACK + idempotency dedupe + strict redaction
  const groupFrame = {
    cmd: "aibot_msg_callback",
    headers: {req_id: "req-grp-1"},
    body: {event_id: "evt-grp-1", chattype: "group", chatid: "grp-9", from: {userid: "wx_linxiao"}, text: {content: "@Vela 今日报价进度"}},
  };
  mockWs.pushFrame(groupFrame);
  mockWs.pushFrame(groupFrame); // duplicate delivery must be ignored by idempotency guard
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
  assert.equal(grpReply.body.stream.finish, true);
  assert.match(grpReply.body.stream.content, /USD 18\.5/);
  assert.doesNotMatch(grpReply.body.stream.content, /12\.10/);
  assert.doesNotMatch(grpReply.body.stream.content, /cost \* 1\.35/);
  assert.doesNotMatch(grpReply.body.stream.content, /28%/);
  assert.doesNotMatch(grpReply.body.stream.content, /工厂底价表_秘密\.xlsx/);

  // 4. Card approval callback updates card in place via aibot_respond_update_msg
  mockWs.pushFrame({
    cmd: "aibot_event_callback",
    headers: {req_id: "req-card-ok"},
    body: {event_id: "evt-card-ok", from: {userid: "wx_linxiao"}, event: {event_key: "approval_1", selected_key: "approve"}},
  });
  await mockWs.waitFor(items =>
    items.some(f => f.cmd === "aibot_respond_update_msg" && (f.headers as {req_id?: string})?.req_id === "req-card-ok"),
  );
  const okCard = mockWs.received.find(
    f => f.cmd === "aibot_respond_update_msg" && (f.headers as {req_id?: string})?.req_id === "req-card-ok",
  ) as {body: {response_type: string; template_card: {main_title: {title: string}; sub_title_text: string}}};
  assert.equal(cardCalls, 1);
  assert.equal(okCard.body.response_type, "update_template_card");
  assert.match(okCard.body.template_card.main_title.title, /已内部同意/);
  assert.match(okCard.body.template_card.sub_title_text, /手动确认发送/);
});

test("PG17 /api/settings/internal-channels* RBAC, openAccess fail-closed, secret preservation, company scoping, bind code, and digest", async t => {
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

  // Local mock webhook sink capturing requests + query params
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

  const wsId = `im-ws-${randomUUID().slice(0, 8)}`;
  process.env.DATABASE_URL = `postgresql://im_test@127.0.0.1:${pgPort}/postgres`;
  process.env.QUOTE_WORKSPACE_ID = wsId;
  process.env.QUOTE_OPEN_ACCESS = "0";
  process.env.VELA_INTERNAL_IM_ALLOW_LOCAL_TEST = "1";
  process.env.VELA_INTERNAL_IM_DISABLE_LIVE_WS = "1";

  t.after(async () => {
    await new Promise<void>(resolve => hookServer.close(() => resolve()));
    try { control("-m", "fast", "-w", "stop"); } catch {}
    for (const key of [
      "DATABASE_URL",
      "QUOTE_WORKSPACE_ID",
      "QUOTE_OPEN_ACCESS",
      "VELA_INTERNAL_IM_ALLOW_LOCAL_TEST",
      "VELA_INTERNAL_IM_DISABLE_LIVE_WS",
    ]) {
      if (envBackup[key] === undefined) delete process.env[key];
      else process.env[key] = envBackup[key];
    }
    await rm(root, {recursive: true, force: true});
  });

  const {createApi} = await import("../api.ts");
  const {store} = await import("../store.ts");
  const {redeemMemberBindCode} = await import("./store.ts");
  const app = await createApi();
  const base = await app.listen({host: "127.0.0.1", port: 0});
  t.after(async () => {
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

  const createMemberRes = await reqApi(
    "/api/members",
    adminCookie,
    {name: "sales-im", password: "strong-password-123", role: "member"},
    "POST",
  );
  assert.equal(createMemberRes.status, 200);

  const loginMemberRes = await reqApi(
    "/api/login",
    "",
    {name: "sales-im", password: "strong-password-123"},
    "POST",
  );
  assert.equal(loginMemberRes.status, 200);
  const memberCookie = loginMemberRes.headers.get("set-cookie")!.split(";")[0];

  // 2. openAccess === true must fail closed (403) on every internal-channels endpoint
  process.env.QUOTE_OPEN_ACCESS = "1";
  assert.equal((await reqApi("/api/settings/internal-channels")).status, 403);
  assert.equal((await reqApi("/api/settings/internal-channels", "", {channels: []}, "PUT")).status, 403);
  assert.equal((await reqApi("/api/settings/internal-channels/bind-code", "", {}, "POST")).status, 403);
  assert.equal((await reqApi("/api/settings/internal-channels/digest", "", {}, "POST")).status, 403);
  process.env.QUOTE_OPEN_ACCESS = "0";

  // 3. Unauthenticated must get 401
  assert.equal((await reqApi("/api/settings/internal-channels")).status, 401);

  // 4. Member RBAC: GET 200 (canManage: false), PUT 403, POST /:id/test 403
  const memberGet = await reqApi("/api/settings/internal-channels?companyId=comp-a", memberCookie);
  assert.equal(memberGet.status, 200);
  const memberPayload = await memberGet.json();
  assert.equal(memberPayload.canManage, false);
  assert.deepEqual(memberPayload.channels, []);

  const memberPut = await reqApi(
    "/api/settings/internal-channels",
    memberCookie,
    {companyId: "comp-a", channels: []},
    "PUT",
  );
  assert.equal(memberPut.status, 403);

  // 5. Admin saves Feishu + DingTalk + WeCom channels with real secrets
  const feishuSecret = "feishu-real-secret-xyz";
  const dingSecret = "SEC_ding_real_secret_xyz";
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
          webhookUrl: `${hookBase}/feishu`,
          signingSecret: feishuSecret,
        },
        {
          id: "ch-ding",
          name: "催厂钉钉群",
          provider: "dingtalk",
          mode: "webhook",
          enabled: true,
          triggers: ["shipment_qc"],
          webhookUrl: `${hookBase}/dingtalk?access_token=tok1`,
          signingSecret: dingSecret,
        },
      ],
    },
    "PUT",
  );
  assert.equal(saveRes.status, 200);
  const savedJson = await saveRes.json();
  assert.equal(savedJson.channels.length, 2);
  assert.equal(savedJson.channels[0].hasSecret, true);
  assert.equal(savedJson.channels[0].signingSecret, INTERNAL_IM_SECRET_MASK);
  assert.equal(savedJson.runtimeByChannelId["ch-feishu"], "webhook_ready");

  // Member test call must still be rejected 403
  assert.equal(
    (await reqApi("/api/settings/internal-channels/ch-feishu/test", memberCookie, {companyId: "comp-a"}, "POST")).status,
    403,
  );

  // 6. Re-saving with masked '••••••••' secret MUST preserve the stored secret
  const editRes = await reqApi(
    "/api/settings/internal-channels",
    adminCookie,
    {
      companyId: "comp-a",
      channels: [
        {
          id: "ch-feishu",
          name: "外贸飞书大群",
          provider: "feishu",
          mode: "webhook",
          enabled: true,
          triggers: ["morning_digest"],
          webhookUrl: `${hookBase}/feishu`,
          signingSecret: INTERNAL_IM_SECRET_MASK,
        },
        {
          id: "ch-ding",
          name: "催厂钉钉群",
          provider: "dingtalk",
          mode: "webhook",
          enabled: true,
          triggers: ["shipment_qc"],
          webhookUrl: `${hookBase}/dingtalk?access_token=tok1`,
          signingSecret: INTERNAL_IM_SECRET_MASK,
        },
      ],
    },
    "PUT",
  );
  assert.equal(editRes.status, 200);

  // Test Feishu webhook -> verify signature matches ORIGINAL feishuSecret!
  const testFeishu = await reqApi(
    "/api/settings/internal-channels/ch-feishu/test",
    adminCookie,
    {companyId: "comp-a"},
    "POST",
  );
  assert.equal(testFeishu.status, 200);
  const testFeishuJson = await testFeishu.json();
  assert.equal(testFeishuJson.ok, true);
  const feishuHook = receivedHooks.find(h => h.path === "/feishu");
  assert.ok(feishuHook);
  const feishuTs = Number(feishuHook.body.timestamp);
  assert.equal(feishuHook.body.sign, computeFeishuSignature(feishuTs, feishuSecret));

  // Test DingTalk webhook -> verify URL signature matches ORIGINAL dingSecret!
  const testDing = await reqApi(
    "/api/settings/internal-channels/ch-ding/test",
    adminCookie,
    {companyId: "comp-a"},
    "POST",
  );
  assert.equal(testDing.status, 200);
  const dingHook = receivedHooks.find(h => h.path === "/dingtalk");
  assert.ok(dingHook);
  const dingTs = Number(dingHook.query.get("timestamp"));
  assert.equal(
    encodeURIComponent(dingHook.query.get("sign") || ""),
    computeDingTalkSignature(dingTs, dingSecret),
  );

  // 7. Company isolation + /api/state never leaks secrets & preserves _botPreferences.internalIm
  const compB = await reqApi("/api/settings/internal-channels?companyId=comp-b", adminCookie);
  assert.equal((await compB.json()).channels.length, 0);

  const stateBefore = await (await reqApi("/api/state", adminCookie)).json();
  assert.equal("_botPreferences" in (stateBefore.data ?? {}), false);
  assert.doesNotMatch(JSON.stringify(stateBefore), new RegExp(feishuSecret));
  const putState = await reqApi(
    "/api/state",
    adminCookie,
    {baseRevision: stateBefore.revision, data: stateBefore.data},
    "PUT",
  );
  assert.equal(putState.status, 200);
  const afterStateSave = await (await reqApi("/api/settings/internal-channels?companyId=comp-a", adminCookie)).json();
  assert.equal(afterStateSave.channels.length, 2);

  // 8. 6-digit binding code generation, redemption, and RBAC revocation
  const adminCodeRes = await reqApi("/api/settings/internal-channels/bind-code", adminCookie, {}, "POST");
  assert.equal(adminCodeRes.status, 200);
  const {bindCode: adminCode} = await adminCodeRes.json();
  assert.match(adminCode.code, /^\d{6}$/);
  const redeemed = await redeemMemberBindCode(adminCode.code, "wx_admin_01", "wecom");
  assert.equal(redeemed.ok, true);

  // Member cannot revoke admin's binding
  assert.equal(
    (await reqApi("/api/settings/internal-channels/bindings/wx_admin_01", memberCookie, {}, "DELETE")).status,
    403,
  );
  // Admin revokes own binding -> 200
  const revokeRes = await reqApi("/api/settings/internal-channels/bindings/wx_admin_01", adminCookie, {}, "DELETE");
  assert.equal(revokeRes.status, 200);
  assert.deepEqual((await revokeRes.json()).bindings, []);

  // 9. Digest endpoint dispatches to enabled morning_digest channels with forbidden KB assets scrubbed
  await store.pool.query(
    `INSERT INTO kb_companies(workspace_id, company_id) VALUES($1, 'comp-a') ON CONFLICT DO NOTHING`,
    [wsId],
  );
  await store.pool.query(
    `INSERT INTO kb_assets(id, workspace_id, company_id, data)
     VALUES($1, $2, 'comp-a', $3::jsonb)`,
    [
      randomUUID(),
      wsId,
      JSON.stringify({
        filename: "secret_cost.xlsx",
        relativePath: "finance/secret_cost.xlsx",
        title: "秘密底价表",
        sendPolicy: "forbidden",
      }),
    ],
  );
  const prevCount = receivedHooks.length;
  const digestRes = await reqApi(
    "/api/settings/internal-channels/digest",
    memberCookie,
    {companyId: "comp-a"},
    "POST",
  );
  assert.equal(digestRes.status, 200);
  const digestJson = await digestRes.json();
  assert.equal(digestJson.ok, true);
  assert.equal(digestJson.dispatched, 1);
  assert.equal(receivedHooks.length, prevCount + 1);
  assert.doesNotMatch(JSON.stringify(receivedHooks.at(-1)!.body), /secret_cost\.xlsx|秘密底价表/);

  // Direct sendInternalImWebhook rejects local test URL when allowLocalTest is false
  const blocked = await sendInternalImWebhook(
    {id: "x", provider: "wecom", webhookUrl: `${hookBase}/wecom`},
    {title: "T", body: "B"},
    {allowLocalTest: false},
  );
  assert.equal(blocked.ok, false);
});
