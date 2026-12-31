import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { IncomingMessage } from "node:http";
import { createServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ChatMessage, ChatThread, WaAccount } from "../../src/chat-types.ts";
import { maxMediaBytes, mediaPath, mediaResponseHeaders, sniffMime, writeMediaStream } from "./media-store.ts";

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const svg = Buffer.from("<svg onload=alert(1)>");

test("only four exact image signatures allow inline display", () => {
  for (const [prefix, mime] of [["\xff\xd8\xff", "image/jpeg"], ["GIF87a", "image/gif"], ["GIF89a", "image/gif"],
    ["RIFF1234WEBP", "image/webp"], ["%PDF-", "application/pdf"], ["OggS", "audio/ogg"], ["ID3", "audio/mpeg"],
    ["RIFF1234WAVE", "audio/wav"], ["0000ftyp", "video/mp4"], ["PK\x03\x04", "application/zip"],
    ["PK\x03\x04[Content_Types].xmlword/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]]) {
    assert.deepEqual(sniffMime(Buffer.from(prefix, "latin1")), { mime, inlineSafe: mime.startsWith("image/") });
  }
  for (const bytes of [png.subarray(0, 7), svg, Buffer.from("<html>"), Buffer.from("<?xml"), Buffer.from("GIF89")]) {
    assert.deepEqual(sniffMime(bytes), { mime: "application/octet-stream", inlineSafe: false });
  }
  const headers = mediaResponseHeaders("image/svg+xml", true, "发票'(*).svg\r\nInjected: x");
  assert.equal(headers["Content-Type"], "application/octet-stream");
  assert.match(headers["Content-Disposition"], /^attachment;.*filename\*=UTF-8''%E5.*%27%28%2A%29/);
  assert.doesNotMatch(headers["Content-Disposition"], /[\r\n]/);
  assert.throws(() => mediaPath("../" + "a".repeat(61)), { status: 400 });
});

async function unusedPort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const addr = socket.address();
  assert.ok(addr && typeof addr !== "string");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return addr.port;
}

test("archive API with isolated PostgreSQL, sessions and media", async t => {
  const tmp = await mkdtemp(join(tmpdir(), "trade-kit-chat-"));
  const bin = process.env.QUOTE_PG_BIN || "/opt/homebrew/opt/postgresql@17/bin";
  const cluster = join(tmp, "cluster");
  const root = join(tmp, "media");
  const port = await unusedPort();
  const env = { ...process.env };
  t.after(async () => {
    for (const key of ["DATABASE_URL", "QUOTE_WORKSPACE_ID", "QUOTE_CHAT_MEDIA_ROOT", "QUOTE_OPEN_ACCESS", "QUOTE_TRUST_PROXY"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    await rm(tmp, { recursive: true, force: true });
  });
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "chat_test", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  const pgCtl = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  pgCtl("-l", join(tmp, "pg.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
  try {
    process.env.DATABASE_URL = `postgresql://chat_test@127.0.0.1:${port}/postgres`;
    process.env.QUOTE_WORKSPACE_ID = "chat-test";
    process.env.QUOTE_CHAT_MEDIA_ROOT = root;
    delete process.env.QUOTE_OPEN_ACCESS;
    delete process.env.QUOTE_TRUST_PROXY;
    const { createApi } = await import("../api.ts");
    const { store, workspaceId } = await import("../store.ts");
    const app = await createApi();
    try {
      const base = await app.listen({ host: "127.0.0.1", port: 0 });
      const request = (path: string, cookie = "", data?: unknown, headers: Record<string, string> = {}) =>
        fetch(base + "/api" + path, { method: data === undefined ? "GET" : "POST",
          headers: { cookie, "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
      async function ok(path: string, cookie: string, data?: unknown) {
        const r = await request("/chat" + path, cookie, data);
        const value = await r.json();
        assert.equal(r.status, 200, path + " " + JSON.stringify(value));
        return value;
      }
      async function status(code: number, path: string, cookie: string, data?: unknown) {
        const r = await request("/chat" + path, cookie, data);
        assert.equal(r.status, code, path);
        return r.json();
      }
      await t.test("default and explicit open access forbid all chat paths, team access requires a session", async () => {
        for (const mode of [undefined, "1"]) {
          if (mode) process.env.QUOTE_OPEN_ACCESS = mode;
          const routes = ["", "/accounts", "/threads", "/threads/foo/messages", "/media/foo", "/unknown"];
          for (const path of routes) assert.deepEqual(await status(403, path, ""), { error: "聊天功能需先开启团队账号登录后才能使用。" });
          for (const path of ["/sync", "/media/check", "/accounts/register", "/accounts/foo/status", "/threads/foo/link-customer"]) {
            await status(403, path, "", {});
          }
          assert.equal((await fetch(base + "/api/chat/media/foo", { method: "PUT" })).status, 403);
        }
        assert.equal(store.ready, undefined);
        process.env.QUOTE_OPEN_ACCESS = "0";
        await status(401, "/threads", "");
      });

      const password = "test-password-42";
      async function signIn(name: string, admin = "") {
        if (admin) assert.equal((await request("/members", admin, { name, password, role: "member" })).status, 200);
        const r = await request(admin ? "/login" : "/setup", "", { name, password });
        assert.equal(r.status, 200);
        const cookie = r.headers.get("set-cookie")!.split(";")[0];
        return { cookie, id: (await r.json()).user.id };
      }
      const { cookie: admin } = await signIn("supervisor");
      const { cookie: a, id: aId } = await signIn("Alice", admin);
      const { cookie: b, id: bId } = await signIn("Bob", admin);
      const register = async (cookie: string, waJid: string): Promise<WaAccount> =>
        (await ok("/accounts/register", cookie, { waJid, label: "work" })).account;
      const account = await register(a, "a@wa");
      const other = await register(b, "b@wa");
      const waAccountId = account.id;
      const approval = "/accounts/" + waAccountId + "/status";
      const sync = (data: object) => ok("/sync", a, { waAccountId, ...data });
      await t.test("registration cannot take over an account, and only its active owner can sync", async () => {
        assert.equal(account.status, "pending");
        assert.equal((await register(a, "a@wa")).id, waAccountId);
        assert.equal((await register(admin, "supervisor@wa")).status, "active");
        assert.deepEqual(await status(409, "/accounts/register", b, { waJid: "a@wa" }),
          { error: "该账号已被占用，请联系管理员" });
        await status(403, "/sync", a, { waAccountId });
        await status(403, approval, a, { status: "active" });
        await ok(approval, admin, { status: "active" });
        await ok("/accounts/" + other.id + "/status", admin, { status: "active" });
        await status(403, "/sync", admin, { waAccountId });
        await status(403, "/sync", b, { waJid: "a@wa" });
        await status(400, "/sync", a, { waAccountId, waJid: "b@wa" });
        await status(413, "/sync", a, { waAccountId, large: "a".repeat(2 * 1024 * 1024) });
        await ok("/sync", a, { waJid: account.waJid, cursor: 10 });
        assert.equal((await ok("/accounts", a)).accounts.length, 1);
        const all: WaAccount[] = (await ok("/accounts", admin)).accounts;
        assert.equal(all.length, 3);
        assert.equal(all.find(item => item.id === waAccountId)?.memberName, "Alice");
      });

      const peerJid = "buyer@wa";
      const sentAt = "2026-03-01T10:20:30.000Z";
      const later = "2026-03-01T10:21:30.000Z";
      const last = "2026-03-01T10:22:30.000Z";
      const incoming = { peerJid, sentAt, dir: "in", externalMsgId: "in1", bodyText: "price?" };
      await t.test("six replays queue before checkout and leave the session endpoint responsive", async t => {
        const { sync } = await import("./store.ts");
        const user = { id: aId, name: "Alice", role: "member" } as const;
        assert.equal(store.pool.options.max, 5);
        const lock = await store.pool.connect();
        await lock.query("BEGIN");
        await lock.query("SELECT id FROM wa_accounts WHERE id=$1 FOR UPDATE", [waAccountId]);
        const lookups = t.mock.method(store.pool, "query");
        const transactions = t.mock.method(store, "transaction");
        const pending = Promise.all(Array.from({ length: 6 }, (_, i) =>
          sync(user, i % 2 ? { waAccountId } : { waJid: account.waJid })));
        try {
          assert.equal(lookups.mock.callCount(), 1);
          await lookups.mock.calls[0].result;
          const until = Date.now() + 1500;
          while (!(await lock.query("SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))")).rowCount) {
            assert.ok(Date.now() < until, "sync never attempted the account lock");
            await delay(10);
          }
          assert.equal(transactions.mock.callCount(), 1);
          assert.equal(store.pool.totalCount - store.pool.idleCount, 2);
          assert.equal(store.pool.waitingCount, 0);
          const start = performance.now();
          assert.equal((await (await request("/session", a)).json()).user.id, aId);
          assert.ok(performance.now() - start < 1000);
        } finally {
          await lock.query("ROLLBACK");
          lock.release();
          await pending;
        }
      });
      const greeting = { peerJid, sentAt: later, dir: "out", externalMsgId: "g1", bodyText: "Welcome",
        msgType: "automated_greeting_message", ack: 1 };
      const fixture = { cursor: 3, threads: [{ peerJid, peerPhone: "+86 (123)-456", peerName: "Buyer" }],
        messages: [incoming, greeting, { ...greeting, externalMsgId: "g2", sentAt: "2026-03-01T10:21:30.999Z", ack: 3 },
          ...[1, 2].map(n => ({ peerJid, sentAt, dir: "in", bodyText: "ok", canonicalKey: sentAt + ":" + n }))] };
      const list = async (cookie: string, query = ""): Promise<ChatThread[]> => (await ok("/threads" + query, cookie)).threads;
      await t.test("simultaneous replays merge only the cross-device greeting and retain both ok messages", async () => {
        const [one, two] = await Promise.all([sync(fixture), sync(fixture)]);
        assert.equal(one.insertedMessages + two.insertedMessages, 4);
        assert.equal(one.mergedGreetings + two.mergedGreetings, 1);
        assert.equal((await sync(fixture)).updatedMessages, 0);
        assert.equal((await ok("/accounts", a)).accounts[0].lastCursor, 10);
        const [thread] = await list(a, "?needsReply=1");
        assert.equal(thread.messageCount, 4);
        assert.equal(thread.lastMessageAt, later);
        const { rows } = await store.pool.query("SELECT external_msg_id FROM chat_message_aliases");
        assert.deepEqual(rows, [{ external_msg_id: "g2" }]);
        await status(400, "/sync", a, { waAccountId, messages: [{ peerJid, sentAt, dir: "in", bodyText: "ok", canonicalKey: "ok" }] });
      });
      const [thread] = await list(a);
      const path = "/threads/" + thread.id;
      const lookup = "/threads/lookup?accountId=" + waAccountId + "&peerJid=" + encodeURIComponent(peerJid);
      await t.test("lookup resolves a peer in one statement, without exposing another owner's account", async t => {
        const queries = t.mock.method(store.pool, "query");
        assert.deepEqual(await ok(lookup, a), { thread: { id: thread.id, detectedLang: thread.detectedLang } });
        const statements = queries.mock.calls.map(call => String(call.arguments[0])).filter(sql => !sql.includes("sessions"));
        assert.equal(statements.length, 1);
        assert.match(statements[0], /peer_jid\s*=/);
        assert.doesNotMatch(statements[0], /offset/i);
        await status(403, lookup, b);
        assert.deepEqual(await ok(lookup + "missing", admin), { thread: null });
      });
      const messages = async (cookie = a): Promise<ChatMessage[]> => (await ok(path + "/messages", cookie)).messages;
      await t.test("history calibration, receipts, edits, withdrawal and reply status preserve the original", async () => {
        const original = await messages();
        assert.equal(original.filter(m => m.bodyText === "ok").length, 2);
        assert.equal(original.find(m => m.externalMsgId === "g1")?.ack, 3);
        const outgoing = { peerJid, dir: "out", msgType: "chat", sentAt: later, externalMsgId: "reply", bodyText: "100" };
        const send = (changes: object) => sync({ messages: [{ ...outgoing, ...changes }] });
        await send({ ack: 0 });
        assert.equal((await list(a))[0].needsReply, false);
        const reply = async () => (await messages()).find(m => m.externalMsgId === "reply")!;
        await send({ sentAt: last, ack: 1 });
        assert.equal((await reply()).sentAt, later);
        await send({ sentAt: last, fromHistory: true, ack: 0 });
        assert.equal((await reply()).firstSentAt, null);
        await send({ sentAt: last, fromHistory: true, ack: 2 });
        assert.equal((await reply()).sentAt, last);
        assert.equal((await reply()).firstSentAt, later);
        await send({ sentAt, fromHistory: true, ack: 3, bodyText: "120", editedAt: last });
        const edited = await reply();
        assert.equal(edited.sentAt, last);
        assert.equal(edited.bodyText, "120");
        assert.equal(edited.revisionsCount, 1);
        await send({ fromHistory: true, ack: 2 });
        assert.equal((await reply()).bodyText, "120");
        assert.deepEqual((await store.pool.query("SELECT prev_body_text,new_body_text FROM chat_message_revisions")).rows,
          [{ prev_body_text: "100", new_body_text: "120" }]);
        await send({ deletedAt: last, bodyText: "" });
        await send({ deletedAt: later, bodyText: "lost" });
        await send({ bodyText: "revived" });
        assert.equal((await reply()).deletedAt, last);
        assert.equal((await reply()).bodyText, "120");
        assert.equal((await list(a))[0].needsReply, true);
        assert.equal((await list(a))[0].messageCount, 5);
        const page = await ok(path + "/messages?limit=2", a);
        assert.equal(page.hasMore, true);
        assert.equal(page.messages[1].id, edited.id);
      });

      await t.test("customer links resolve against current workspace state and fall back to phone candidates", async () => {
        const customer = { id: "c1", name: "Sun Import", contact: "Tim", phone: "0086-123456", disabled: false };
        const candidate = { ...customer, id: "c2", name: "ABC" };
        const save = (customers: typeof customer[]) => store.pool.query(`INSERT INTO workspace_state(workspace_id,data)
          VALUES($1,$2) ON CONFLICT(workspace_id) DO UPDATE SET data=excluded.data`, [workspaceId, { customers }]);
        await save([customer, candidate]);
        const link = path + "/link-customer";
        await status(404, link, b, { customerId: "c1" });
        await status(400, link, a, { customerId: "missing" });
        const { pending } = await store.transaction(async c => {
          await c.query("SELECT id FROM chat_threads WHERE id=$1 FOR UPDATE", [thread.id]);
          const pending = request("/chat" + link, a, { customerId: "c1" });
          const deadline = Date.now() + 5000;
          while (!(await c.query("SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))")).rowCount) {
            assert.ok(Date.now() < deadline, "link request did not wait for the thread lock");
            await delay(10);
          }
          await c.query("UPDATE workspace_state SET data=$2 WHERE workspace_id=$1",
            [workspaceId, { customers: [{ ...customer, disabled: true }, candidate] }]);
          return { pending };
        });
        assert.equal((await pending).status, 400);
        await status(400, link, a, { customerId: "c1" });
        assert.equal((await store.pool.query("SELECT customer_id FROM chat_threads WHERE id=$1", [thread.id])).rows[0].customer_id, null);
        await save([customer, candidate]);
        assert.equal((await ok(link, a, { customerId: "c1" })).thread.customer.name, customer.name);
        assert.equal((await list(a, "?q=sun"))[0].id, thread.id);
        await save([candidate]);
        const current = (await ok(path + "/messages", a)).thread;
        assert.equal(current.customerId, null);
        assert.equal(current.customerCandidates[0].id, "c2");
        assert.equal((await ok(link, admin, { customerId: null })).thread.customer, null);
      });

      const placeholders = { messages: [{ ...incoming, externalMsgId: "files", media: [
        { filename: "image.png" }, { filename: "发票\r\n.svg", clientMime: "image/png" }, {}, {},
        { sizeBytes: maxMediaBytes + 1 }] }] };
      const { mediaIds }: { mediaIds: string[] } = await sync(placeholders);
      const [imageId, svgId, copyId, largeId, tooLargeId] = mediaIds;
      const put = (cookie: string, id: string, bytes: Buffer, hash = digest(bytes), type = "application/octet-stream", origin?: string) =>
        fetch(base + "/api/chat/media/" + id, { method: "PUT", body: new Uint8Array(bytes),
          headers: { cookie, "content-type": type, "x-media-sha256": hash, ...(origin ? { origin } : {}) } });
      const media = "/media/" + imageId;
      const sha256 = digest(png);
      const check = (cookie: string, id: string) => ok("/media/check", cookie, { waAccountId: id, sha256 });
      const reuse = { sha256, reuseExisting: true };
      await t.test("guard MIME boundaries, size, streamed digest, temp cleanup and retry", async () => {
        for (const type of ["text/plain", "multipart/form-data", "application/octet-streaming", ""]) {
          assert.equal((await put(a, imageId, png, sha256, type)).status, 415);
        }
        const noType = await fetch(base + "/api/chat" + media, { method: "PUT", headers: { cookie: a, "x-media-sha256": sha256 } });
        assert.equal(noType.status, 415);
        for (const type of ["application/octet-stream", "application/jsonp", "text/plain"]) {
          assert.equal((await request("/chat/sync", a, { waAccountId }, { "content-type": type })).status, 415);
        }
        assert.equal((await put(a, imageId, png, sha256, "application/octet-stream", "https://other.test")).status, 403);
        assert.equal((await put(admin, imageId, png)).status, 404);
        assert.equal((await put(a, imageId, png, sha256.toUpperCase())).status, 400);
        assert.equal((await put(a, imageId, png, digest(svg))).status, 400);
        assert.equal((await put(a, tooLargeId, png)).status, 413);
        assert.equal((await put(a, largeId, Buffer.alloc(maxMediaBytes + 1), sha256)).status, 413);
        assert.deepEqual((await readdir(root)).filter(f => f.endsWith(".tmp")), []);
        assert.deepEqual(await check(a, waAccountId), { exists: false });
        assert.equal((await put(a, imageId, png, sha256, "application/octet-stream; charset=binary")).status, 200);
        assert.equal((await put(a, svgId, svg)).status, 200);
        assert.equal((await put(a, imageId, svg)).status, 409);
        assert.deepEqual((await sync(placeholders)).mediaIds, mediaIds);
        const files = (await messages()).find(m => m.externalMsgId === "files")!.media;
        assert.equal(files.length, 5);
        assert.equal(files.find(m => m.id === imageId)?.status, "uploaded");
        const before = await stat(mediaPath(sha256));
        const saved = await writeMediaStream(Readable.from([png.subarray(0, 2), png.subarray(2)]), { expectedSha256: sha256 });
        assert.equal(saved.mime, "image/png");
        assert.equal((await stat(mediaPath(sha256))).mtimeMs, before.mtimeMs);
      });

      await t.test("same-digest uploads repair truncation and same-size corruption", async () => {
        for (const corrupt of [png.subarray(0, 7), Buffer.alloc(png.length)]) {
          await writeFile(mediaPath(sha256), corrupt);
          assert.equal((await put(a, imageId, png)).status, 200);
          assert.deepEqual(await readFile(mediaPath(sha256)), png);
        }
      });

      await t.test("upload slots and byte budget are released after interrupted streams", async () => {
        const upload = (stream: Readable) => writeMediaStream(stream, { expectedSha256: sha256 });
        const chunk = Buffer.alloc(40 * 1024 * 1024);
        let release!: () => void;
        const paused = new Promise<void>(resolve => { release = resolve; });
        const pending: Promise<void>[] = [];
        try {
          for (let i = 0; i < 3; i++) {
            let ready!: () => void;
            const written = new Promise<void>(resolve => { ready = resolve; });
            const stream = Readable.from((async function* () {
              yield chunk;
              ready();
              await paused;
              throw new Error("interrupted");
            })(), { highWaterMark: 0 });
            const task = assert.rejects(upload(stream), /interrupted/);
            pending.push(task);
            await Promise.race([written, task]);
          }
          const fourth = upload(Readable.from([png]));
          await assert.rejects(upload(Readable.from([])), { status: 429 });
          await assert.rejects(fourth, { status: 429 });
        } finally {
          release();
          await Promise.all(pending);
        }
        assert.ok(!(await readdir(root)).some(f => f.endsWith(".tmp")));
        assert.equal((await upload(Readable.from([png]))).sha256, sha256);
      });

      await t.test("downloads sniff original bytes and enforce private, sandboxed responses", async () => {
        for (const [id, bytes, mime, disposition] of [[imageId, png, "image/png", /^inline;/],
          [svgId, svg, "application/octet-stream", /^attachment;.*filename\*=UTF-8''%/]] as const) {
          const response = await request("/chat/media/" + id, a);
          assert.equal(response.status, 200);
          assert.equal(response.headers.get("content-type"), mime);
          assert.match(response.headers.get("content-disposition")!, disposition);
          assert.equal(response.headers.get("content-security-policy"), "default-src 'none'; sandbox");
          assert.equal(response.headers.get("x-content-type-options"), "nosniff");
          assert.equal(response.headers.get("cache-control"), "private, no-store");
          assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
        }
      });
      await t.test("member isolation, account-local reuse, admin read and ownership transfers", async () => {
        const bSync = await ok("/sync", b, { waAccountId: other.id, ...placeholders });
        const [bThread] = await list(b);
        assert.equal(bThread.waAccountId, other.id);
        await status(403, "/threads?memberId=" + aId, b);
        await status(403, "/threads?accountId=" + waAccountId, b);
        await status(404, path + "/messages", b);
        await status(404, media, b);
        assert.equal((await put(b, imageId, png)).status, 404);
        assert.deepEqual(await check(a, waAccountId), { exists: true });
        assert.deepEqual(await check(b, other.id), { exists: false });
        await status(403, "/media/check", admin, { waAccountId, sha256 });
        await status(404, "/media/" + bSync.mediaIds[0] + "/reuse", b, reuse);
        await ok("/media/" + copyId + "/reuse", a, reuse);
        assert.equal((await put(b, bSync.mediaIds[0], png)).status, 200);
        assert.equal((await list(admin)).length, 2);
        assert.equal((await list(admin, "?memberId=" + bId)).length, 1);
        for (const [target, id] of [[thread.id, imageId], [bThread.id, bSync.mediaIds[0]]]) {
          assert.ok((await ok("/threads/" + target + "/messages", admin)).messages.length);
          assert.deepEqual(Buffer.from(await (await request("/chat/media/" + id, admin)).arrayBuffer()), png);
        }
        await ok(approval, admin, { status: "disabled" });
        assert.deepEqual((await ok("/accounts", a)).accounts, []);
        const audit: WaAccount[] = (await ok("/accounts", admin)).accounts;
        assert.equal(audit.find(item => item.id === waAccountId)?.status, "disabled");
        await status(403, "/sync", a, { waAccountId });
        assert.equal((await put(a, imageId, png)).status, 404);
        assert.deepEqual(await list(a), []);
        await status(403, "/threads?accountId=" + waAccountId, a);
        await status(403, lookup, a);
        assert.equal((await ok(lookup, admin)).thread.id, thread.id);
        await status(404, path + "/messages", a);
        await status(404, media, a);
        assert.equal((await list(admin, "?accountId=" + waAccountId))[0].id, thread.id);
        assert.ok((await messages(admin)).length);
        assert.deepEqual(Buffer.from(await (await request("/chat" + media, admin)).arrayBuffer()), png);
        for (const cookie of [a, admin]) {
          await status(403, "/media/check", cookie, { waAccountId, sha256 });
          await status(404, media + "/reuse", cookie, reuse);
          await status(404, path + "/link-customer", cookie, { customerId: null });
          await status(404, path + "/quick-customer", cookie, { name: "Disabled" });
        }
        await ok(approval, admin, { status: "active", memberId: bId });
        await status(404, path + "/messages", a);
        await status(404, media, a);
        assert.ok((await messages(b)).length);
      });
      await t.test("ambiguous and placeholder greetings stay separate, and aliases cannot cross threads", async () => {
        const ambiguous = { ...greeting, peerJid: "other@wa", externalMsgId: null };
        const batch = [
          { ...ambiguous, canonicalKey: later + ":a" },
          { ...ambiguous, canonicalKey: later + ":b" },
          { ...ambiguous, externalMsgId: "g2" },
          { ...ambiguous, sentAt: last, externalMsgId: "g3", bodyText: "[自动欢迎语]" },
          { ...ambiguous, sentAt: last, externalMsgId: "g4", bodyText: "[自动欢迎语]" },
        ];
        const result = await ok("/sync", b, { waAccountId, messages: batch });
        assert.equal(result.insertedMessages, 5);
        assert.equal(result.mergedGreetings, 0);
        assert.equal((await ok("/sync", b, { waAccountId, messages: batch })).insertedMessages, 0);
        const [newThread] = await list(b, "?q=自动欢迎语");
        assert.equal(newThread.messageCount, 5);
        await assert.rejects(store.pool.query("UPDATE chat_messages SET wa_account_id=$1 WHERE thread_id=$2",
          [other.id, newThread.id]), { code: "23503" });
      });
      await t.test("Meta labels follow the owner, platform filters preserve access and page-scoped message ids", async () => {
        const waJid = "meta:100001234567890";
        const registerPage = async (label: string): Promise<WaAccount> =>
          (await ok("/accounts/register", a, { waJid, displayPhone: "", label })).account;
        const first = await registerPage("Page A");
        assert.equal(first.displayPhone, "");
        assert.equal(first.label, "Page A");
        assert.equal(first.status, "pending");
        await ok("/accounts/" + first.id + "/status", admin, { status: "active" });
        const second = await registerPage("Page B");
        assert.equal(second.id, first.id);
        assert.equal(second.label, "Page B");
        assert.equal(second.status, "active");
        await status(409, "/accounts/register", b, { waJid, label: "Not the owner" });
        assert.equal((await registerPage("  ")).label, "Page B");
        const peers = ["meta:1298205913382739_100003884558189", "meta:999999999999999_100003884558189"];
        const externalMsgId = "mid.$abc_123";
        const result = await ok("/sync", a, { waJid, threads: peers.map(peerJid => ({ peerJid, peerPhone: "" })),
          messages: peers.map(peerJid => ({ peerJid, externalMsgId, dir: "in", bodyText: peerJid, sentAt: new Date().toISOString() })) });
        assert.equal(result.insertedMessages, 2);
        const metaThreads = await list(admin, "?platform=meta");
        assert.deepEqual(metaThreads.map(t => t.peerJid).sort(), peers);
        assert.equal((await list(b, "?platform=meta")).length, 0);
        for (const thread of metaThreads) {
          assert.equal(thread.peerPhone, "");
          const { messages } = await ok("/threads/" + thread.id + "/messages", a);
          assert.equal(messages[0].externalMsgId, externalMsgId);
          assert.equal(messages[0].bodyText, thread.peerJid);
        }
        for (const path of ["accounts", "threads"]) {
          const ids = async (query: string) => (await ok("/" + path + query, admin))[path].map((row: { id: string }) => row.id).sort();
          const metaIds = await ids("?platform=meta");
          const waIds = await ids("?platform=whatsapp");
          assert.deepEqual(metaIds, path === "accounts" ? [first.id] : metaThreads.map(t => t.id).sort());
          assert.ok(waIds.length && waIds.every((id: string) => !metaIds.includes(id)));
          assert.deepEqual(await ids(""), [...metaIds, ...waIds].sort());
          await status(400, "/" + path + "?platform=foo", admin);
          await status(400, "/" + path + "?platform=", admin);
        }
      });
      await t.test("platform filtering preserves Zalo account ownership, labels and three-platform archives", async () => {
        const waJid = "zalo:123456789012345678";
        const peerJid = "zalo:9876543210123456789";
        const add = async (label: string): Promise<WaAccount> =>
          (await ok("/accounts/register", admin, { waJid, displayPhone: "", label })).account;
        const empty = await add("");
        await status(409, "/accounts/register", b, { waJid, label: "other" });
        const zalo = await add("Minh");
        assert.equal(zalo.id, empty.id);
        assert.equal(zalo.label, "Minh");
        assert.equal(zalo.displayPhone, "");
        assert.equal((await add("changed")).label, "Minh");
        const bodyText = "Đơn hàng của tôi";
        const result = await ok("/sync", admin, { waJid, threads: [{ peerJid, peerPhone: "", peerName: "Lan" }],
          messages: [{ peerJid, externalMsgId: "123", dir: "in", sentAt, bodyText }] });
        assert.equal(result.insertedMessages, 1);
        const accounts = async (query = ""): Promise<WaAccount[]> => (await ok("/accounts" + query, admin)).accounts;
        const zaloAccounts = await accounts("?platform=zalo");
        const metaAccounts = await accounts("?platform=meta");
        const waAccounts = await accounts("?platform=whatsapp");
        assert.deepEqual(zaloAccounts.map(row => row.id), [zalo.id]);
        const all = await accounts();
        assert.ok(all.some(row => row.id === waAccountId) && all.some(row => row.id === zalo.id) && metaAccounts.length === 1);
        assert.deepEqual(waAccounts.map(row => row.id).sort(),
          all.filter(row => !row.waJid.startsWith("zalo:") && !row.waJid.startsWith("meta:")).map(row => row.id).sort());
        assert.deepEqual([...waAccounts, ...zaloAccounts, ...metaAccounts].map(row => row.id).sort(), all.map(row => row.id).sort());
        const archived = await list(admin);
        const threads = await list(admin, "?platform=zalo");
        const metaThreads = await list(admin, "?platform=meta");
        const waThreads = await list(admin, "?platform=whatsapp");
        assert.equal(threads.length, 1);
        assert.equal(threads[0].peerJid, peerJid);
        assert.equal(threads[0].lastPreview, bodyText);
        assert.deepEqual([...waThreads, ...threads, ...metaThreads].map(row => row.id).sort(), archived.map(row => row.id).sort());
        assert.ok(archived.some(row => row.waAccountId === waAccountId) && archived.some(row => row.waAccountId === zalo.id));
        assert.deepEqual(await list(b, "?platform=zalo"), []);
        assert.deepEqual(await list(admin, "?platform=whatsapp&accountId=" + zalo.id), []);
        for (const path of ["/accounts", "/threads"]) {
          for (const value of ["foo", "", "toString", "zalo&platform=whatsapp"]) await status(400, path + "?platform=" + value, admin);
        }
      });
      await t.test("PATCH /api/chat/accounts/:id syncs label, companyId and draftAssistEnabled across WA, Zalo and Meta including pending slots", async () => {
        const patch = async (id: string, cookie: string, body: unknown, expectedStatus = 200) => {
          const r = await fetch(base + "/api/chat/accounts/" + id, {
            method: "PATCH",
            headers: { cookie, "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = await r.json();
          assert.equal(r.status, expectedStatus, JSON.stringify(data));
          return data;
        };

        // Pending (inactive) WhatsApp slot registered with companyId can be renamed & updated by its owner
        const pendingWa: WaAccount = (await ok("/accounts/register", a, {
          waJid: "pending-wa@wa",
          displayPhone: "+8613800138000",
          label: "初始号",
          companyId: "factory-a",
        })).account;
        assert.equal(pendingWa.status, "pending");
        assert.equal(pendingWa.companyId, "factory-a");
        assert.equal(pendingWa.draftAssistEnabled, false);

        const patchedPending: WaAccount = (await patch(pendingWa.id, a, {
          label: "华妍-WA主号",
          companyId: "factory-b",
          draftAssistEnabled: true,
        })).account;
        assert.equal(patchedPending.label, "华妍-WA主号");
        assert.equal(patchedPending.companyId, "factory-b");
        assert.equal(patchedPending.draftAssistEnabled, true);
        assert.ok(patchedPending.reminderEnabledAt);

        // Verify draftAssistEnabled genuinely syncs takeover_mode='draft_only' (never auto_guarded) and binds default crm bot
        const botId = randomUUID();
        await store.pool.query(
          `INSERT INTO bot_profiles(id,workspace_id,owner_member_id,name,description,avatar,preset_kind,soul,capabilities,core_grants)
           VALUES($1,$2,$3,'CRM 助手','','robot','crm','','{"crmSync":true,"orderPrefill":true,"browserAutomation":true}'::jsonb,'{"schemaVersion":2,"enabled":true,"writeMode":"direct","modules":{"chat":true,"crm":true,"orders":true,"kb":true,"products":true,"glossary":true,"templates":true,"companies":true,"prospecting":true,"overview":true},"allowAllAccounts":true,"accountIds":[],"allowAllCompanies":true,"companyIds":[],"allowAllCustomers":true,"allowProposals":true}'::jsonb)`,
          [botId, workspaceId, aId],
        );
        const rawAfterEnable = (await store.pool.query(
          `SELECT takeover_mode,takeover_bot_id,takeover_policy,reminder_enabled_at FROM wa_accounts WHERE id=$1`,
          [pendingWa.id],
        )).rows[0];
        assert.equal(rawAfterEnable.takeover_mode, "draft_only");
        assert.equal(rawAfterEnable.takeover_policy.draftAssistEnabled, undefined);
        assert.ok(rawAfterEnable.reminder_enabled_at);

        // Re-toggling draftAssistEnabled on an account without takeover_bot_id binds the active crm bot
        await patch(pendingWa.id, a, { draftAssistEnabled: false });
        const rawAfterDisable = (await store.pool.query(
          `SELECT takeover_mode,takeover_bot_id,takeover_policy FROM wa_accounts WHERE id=$1`,
          [pendingWa.id],
        )).rows[0];
        assert.equal(rawAfterDisable.takeover_mode, "off");
        assert.equal(rawAfterDisable.takeover_bot_id, null);
        assert.equal(rawAfterDisable.takeover_policy.draftAssistEnabled, undefined);

        const reEnabled: WaAccount = (await patch(pendingWa.id, a, { draftAssistEnabled: true })).account;
        assert.equal(reEnabled.draftAssistEnabled, true);
        const rawBound = (await store.pool.query(
          `SELECT takeover_mode,takeover_bot_id FROM wa_accounts WHERE id=$1`,
          [pendingWa.id],
        )).rows[0];
        assert.equal(rawBound.takeover_mode, "draft_only");
        assert.equal(rawBound.takeover_bot_id, botId);

        // Turning takeover_mode off directly via DB / takeover settings immediately reflects draftAssistEnabled=false
        await store.pool.query(`UPDATE wa_accounts SET takeover_mode='off',takeover_bot_id=NULL WHERE id=$1`, [pendingWa.id]);
        const listedAfterTakeoverOff: WaAccount[] = (await ok("/accounts", a)).accounts;
        assert.equal(listedAfterTakeoverOff.find(item => item.id === pendingWa.id)?.draftAssistEnabled, false);

        // Zalo and Meta slots also sync label, companyId=null clear, and draftAssistEnabled
        const pendingZalo: WaAccount = (await ok("/accounts/register", a, {
          waJid: "zalo:pending_slot_99",
          displayPhone: "",
          label: "",
        })).account;
        const patchedZalo: WaAccount = (await patch(pendingZalo.id, a, {
          label: "越南-Zalo",
          companyId: "factory-vn",
        })).account;
        assert.equal(patchedZalo.label, "越南-Zalo");
        assert.equal(patchedZalo.companyId, "factory-vn");

        const clearedZalo: WaAccount = (await patch(pendingZalo.id, a, {
          companyId: null,
          draftAssistEnabled: false,
        })).account;
        assert.equal(clearedZalo.companyId, null);
        assert.equal(clearedZalo.draftAssistEnabled, false);

        const metaAcc: WaAccount = (await ok("/accounts/register", a, {
          waJid: "meta:20000999999",
          displayPhone: "",
          label: "Page Old",
          companyId: "factory-m1",
        })).account;
        const patchedMeta: WaAccount = (await patch(metaAcc.id, a, {
          label: "中东-Meta",
          companyId: "factory-m2",
          draftAssistEnabled: true,
        })).account;
        assert.equal(patchedMeta.label, "中东-Meta");
        assert.equal(patchedMeta.companyId, "factory-m2");
        assert.equal(patchedMeta.draftAssistEnabled, true);

        // Access control & validation checks
        await patch(pendingWa.id, b, { label: "偷改" }, 403);
        await patch(pendingWa.id, a, {}, 400);
        await patch(pendingWa.id, a, { unknownField: 1 }, 400);
        await patch(pendingWa.id, a, { draftAssistEnabled: "yes" }, 400);
        await patch("00000000-0000-4000-8000-000000000099", admin, { label: "missing" }, 404);

        // Admin can patch any workspace account, and disabled accounts block non-admin edits
        await ok("/accounts/" + pendingWa.id + "/status", admin, { status: "disabled" });
        await patch(pendingWa.id, a, { label: "已停用改名" }, 403);
        const adminPatched: WaAccount = (await patch(pendingWa.id, admin, { label: "管理员修正" })).account;
        assert.equal(adminPatched.label, "管理员修正");
      });
      await t.test("sync limits and byte pagination preserve complete messages and progress", async () => {
        const peerJid = "large@wa";
        const message = { ...incoming, peerJid };
        const post = (value: object) => ({ waAccountId, messages: [{ ...message, ...value }] });
        await status(413, "/sync", b, post({ bodyText: "中".repeat(350000) }));
        await status(413, "/sync", b, post({ rawMeta: { text: "x".repeat(65536) } }));
        await status(413, "/sync", b, post({ media: Array(1500).fill({}) }));
        const body = "📦".repeat(245000);
        for (let i = 0; i < 6; i++) await ok("/sync", b, post({ externalMsgId: String(i), bodyText: body + i }));
        const { thread } = await ok("/threads/lookup?accountId=" + waAccountId + "&peerJid=" + peerJid, b);
        const url = "/threads/" + thread.id + "/messages?limit=200";
        const first = await ok(url, b);
        assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 4 * 1024 * 1024);
        assert.equal(first.hasMore, true);
        const second = await ok(url + "&offset=" + first.messages.length, b);
        assert.equal(second.hasMore, false);
        assert.deepEqual([...second.messages, ...first.messages].map(m => m.bodyText === body + m.externalMsgId && m.externalMsgId),
          ["0", "1", "2", "3", "4", "5"]);
        await store.pool.query("UPDATE chat_messages SET body_text=repeat('x',4200000) WHERE id=$1", [first.messages.at(-1).id]);
        const single = await ok(url, b);
        assert.equal(single.messages.length, 1);
        assert.equal(single.messages[0].bodyText.length, 4200000);
        assert.equal(single.hasMore, true);
      });
      await t.test("proxy login and setup rate keys trust only a single valid IP from loopback with opt-in", async () => {
        const { loginRateKey } = await import("../auth.ts");
        const key = (remoteAddress: string, ip: string | string[]) => {
          const req = new IncomingMessage(new Socket());
          Object.defineProperty(req.socket, "remoteAddress", { value: remoteAddress });
          req.headers["x-real-ip"] = ip;
          return loginRateKey(req);
        };
        const first = "192.0.2.50";
        const second = "192.0.2.51";
        assert.equal(key("127.0.0.1", first), "127.0.0.1");
        process.env.QUOTE_TRUST_PROXY = "1";
        assert.equal(key("192.0.2.1", first), "192.0.2.1");
        for (const local of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
          assert.equal(key(local, first), first);
          for (const ip of ["", "invalid", first + "," + second, [first, second], "x".repeat(65), "::1%eth0"]) {
            assert.equal(key(local, ip), local);
          }
        }
        const attempt = async (ip: string, url = "/login") => (await request(url, "", {}, { "x-real-ip": ip })).status;
        for (let i = 0; i < 15; i++) assert.equal(await attempt(first), 400);
        assert.equal(await attempt(first, "/setup"), 429);
        assert.equal(await attempt(second), 400);
        delete process.env.QUOTE_TRUST_PROXY;
        // Setup plus two successful logins already consumed three attempts on this socket address.
        for (let i = 0; i < 12; i++) assert.equal(await attempt(first), 400);
        assert.equal(await attempt(second), 429);
      });
    } finally {
      await app.close();
    }
  } finally {
    pgCtl("-m", "immediate", "stop");
  }
});
