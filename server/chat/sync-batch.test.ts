import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { isAutomatedGreetingMergeable, isMetaKey, sanitizeDownloadFilename } from "../../src/chat-types.ts";
import type { ChatSyncMessage, ChatSyncPayload, ChatSyncResult } from "../../src/chat-types.ts";
import { pgBin } from "../../tests/runtime.ts";
import { maxMediaBytes } from "./media-store.ts";

const sentAt = "2026-05-01T10:05:00.000Z";
const earlier = "2026-05-01T10:01:00.000Z";
const incoming = { peerJid: "buyer", externalMsgId: "in", dir: "in", sentAt, bodyText: "price?" } as const;
const outgoing = { ...incoming, externalMsgId: "out", dir: "out", bodyText: "100", ack: 0 } as const;
const greeting = { ...outgoing, externalMsgId: "g1", msgType: "automated_greeting_message", bodyText: "Hello" };
const media = [{ filename: "same" }, { filename: "same", sizeBytes: maxMediaBytes + 1 }, { filename: "third" }];

type Packet = Pick<ChatSyncPayload, "threads" | "messages" | "fromHistory">;
const messageKey = (peer: string, direction: string, external: string | null, canonical: string | null) =>
  JSON.stringify([peer, direction, external, canonical]);
const attachmentKey = (message: string, position: number) => message + ":" + position;
const date = (s?: string | null) => s ? new Date(s) : null;

// A sequential model of the pre-batch matching rules. Keys stand in for database UUIDs.
function serialReference() {
  const revisionsByPeer = new Map<string, number>();
  const threads = new Map<string, { peer_jid: string; peer_phone: string; peer_name: string; detected_lang: string; is_group: boolean }>();
  const messages = new Map<string, {
    thread_id: string; direction: string; external_msg_id: string | null; canonical_key: string | null;
    msg_type: string; body_text: string; ack: number | null; sent_at: Date; first_sent_at: Date | null;
    edited_at: Date | null; deleted_at: Date | null; raw_meta: object; translated_text: string; translated_lang: string;
  }>();
  const aliases = new Map<string, { thread_id: string; external_msg_id: string; message_id: string }>();
  const revisions: { message_id: string; prev_body_text: string; new_body_text: string; edited_at: Date }[] = [];
  const files = new Map<string, object>();
  return (packet: Packet) => {
    const changed = new Set<string>();
    const peers = new Map((packet.threads ?? []).map(t => [t.peerJid, t]));
    for (const { peerJid } of packet.messages ?? []) if (!peers.has(peerJid)) peers.set(peerJid, { peerJid });
    for (const [peer, t] of peers) {
      const old = threads.get(peer);
      threads.set(peer, { peer_jid: peer, peer_name: t.peerName ?? old?.peer_name ?? "",
        peer_phone: isMetaKey(peer) ? "" : t.peerPhone ?? old?.peer_phone ?? "",
        detected_lang: t.detectedLang ?? old?.detected_lang ?? "", is_group: t.isGroup ?? old?.is_group ?? false });
    }
    const result: ChatSyncResult = { syncedThreads: peers.size, insertedMessages: 0, updatedMessages: 0, mergedGreetings: 0, mediaIds: [] };
    for (const msg of packet.messages ?? []) {
      const { peerJid: peer, externalMsgId: external, dir } = msg;
      const direct = messageKey(peer, dir, external ?? null, msg.canonicalKey ?? null);
      let key = direct;
      if (!messages.has(key) && dir === "out" && external) {
        key = aliases.get(direct)?.message_id ?? direct;
        if (!messages.has(key) && isAutomatedGreetingMergeable(msg)) {
          const candidates = [...messages].filter(([, m]) => m.thread_id === peer && m.direction === dir
            && m.msg_type === msg.msgType && m.body_text === msg.bodyText
            && Math.floor(+m.sent_at / 1000) === Math.floor(Date.parse(msg.sentAt) / 1000));
          if (candidates.length === 1) {
            key = candidates[0][0];
            aliases.set(direct, { thread_id: peer, external_msg_id: external, message_id: key });
            result.mergedGreetings++;
          }
        }
      }
      const m = messages.get(key);
      if (!m) {
        messages.set(key, { thread_id: peer, direction: dir, external_msg_id: external ?? null, canonical_key: msg.canonicalKey ?? null,
          msg_type: msg.msgType ?? "chat", body_text: msg.bodyText ?? "", ack: msg.ack ?? null, sent_at: new Date(msg.sentAt),
          first_sent_at: null, edited_at: date(msg.editedAt), deleted_at: date(msg.deletedAt), raw_meta: msg.rawMeta ?? {},
          translated_text: "", translated_lang: "" });
        result.insertedMessages++;
        changed.add(peer);
      } else {
        const history = msg.fromHistory ?? packet.fromHistory;
        const before = JSON.stringify(m);
        if (history && dir === "out" && external && m.external_msg_id === external && (msg.ack ?? 0) > 0
          && m.msg_type === "chat" && (msg.msgType ?? "chat") === "chat" && msg.bodyText?.trim()
          && m.body_text === msg.bodyText && +m.sent_at !== Date.parse(msg.sentAt)) {
          m.first_sent_at ??= m.sent_at;
          m.sent_at = new Date(msg.sentAt);
        }
        if (msg.ack != null && (m.ack === null || msg.ack > m.ack)) m.ack = msg.ack;
        m.deleted_at ??= date(msg.deletedAt);
        if (!m.deleted_at && msg.bodyText !== undefined && msg.bodyText !== m.body_text
          && !(m.edited_at && msg.editedAt && Date.parse(msg.editedAt) <= +m.edited_at)
          && !(history && m.edited_at && !msg.editedAt && revisions.some(r => r.message_id === key && r.prev_body_text === msg.bodyText))) {
          assert.ok(msg.editedAt, "use deterministic edit clocks in the comparison");
          m.edited_at = new Date(msg.editedAt);
          revisions.push({ message_id: key, prev_body_text: m.body_text, new_body_text: msg.bodyText, edited_at: m.edited_at });
          m.body_text = msg.bodyText;
        }
        if (JSON.stringify(m) !== before) {
          result.updatedMessages++;
          changed.add(peer);
        }
      }
      for (const [position, f] of (msg.media ?? []).entries()) {
        const id = attachmentKey(key, position);
        result.mediaIds.push(id);
        if (!files.has(id)) files.set(id, { position, message_id: key, sha256: null, detected_mime: "application/octet-stream",
          filename: sanitizeDownloadFilename(f.filename ?? ""), client_mime: f.clientMime ?? "", size_bytes: String(f.sizeBytes ?? 0),
          status: (f.sizeBytes ?? 0) > maxMediaBytes ? "too_large" : f.status ?? "pending" });
      }
    }
    for (const peer of changed) revisionsByPeer.set(peer, (revisionsByPeer.get(peer) ?? 0) + 1);
    const summaries = [...threads.values()].map(t => {
      const ordered = [...messages.values()].filter(m => m.thread_id === t.peer_jid).reverse().sort((a, b) => +b.sent_at - +a.sent_at);
      const latest = ordered[0];
      const human = ordered.find(m => !m.deleted_at && m.msg_type !== "automated_greeting_message");
      const activity_epoch = String(ordered.filter(m => m.direction === "out" && m.msg_type !== "automated_greeting_message").length);
      return { ...t, activity_epoch, customer_id: null, binding_epoch: "1", source_rev: String(revisionsByPeer.get(t.peer_jid) ?? 0),
        dirty_since: null, retry_at: null, message_count: ordered.length, last_message_at: latest?.sent_at ?? null,
        last_preview: latest?.deleted_at ? "[已撤回]" : latest?.body_text.slice(0, 200) ?? "",
        last_direction: latest?.direction ?? "", needs_reply: human?.direction === "in" };
    });
    return { chat_threads: summaries.sort((a, b) => a.peer_jid.localeCompare(b.peer_jid)), chat_messages: [...messages.values()],
      chat_message_aliases: [...aliases.values()], chat_message_revisions: revisions,
      chat_media: Object.fromEntries(files), result };
  };
}

async function snapshot(pool: pg.Pool, account: string, result: ChatSyncResult) {
  const rows = async (sql: string) => (await pool.query(sql, [account])).rows;
  const threads = await rows(`SELECT * FROM chat_threads WHERE wa_account_id=$1`);
  const messages = await rows(`SELECT * FROM chat_messages WHERE wa_account_id=$1 ORDER BY created_at,id`);
  const aliases = await rows(`SELECT * FROM chat_message_aliases WHERE wa_account_id=$1 ORDER BY created_at,external_msg_id`);
  const revisions = await rows(`SELECT r.* FROM chat_message_revisions r JOIN chat_messages m ON m.id=r.message_id
    WHERE m.wa_account_id=$1 ORDER BY r.edited_at`);
  const files = await rows(`SELECT * FROM chat_media WHERE wa_account_id=$1`);
  const peer = new Map(threads.map(t => [t.id, t.peer_jid]));
  const keys = new Map(messages.map(m => [m.id, messageKey(peer.get(m.thread_id), m.direction, m.external_msg_id, m.canonical_key)]));
  const fileKeys = new Map(files.map(f => [f.id, attachmentKey(keys.get(f.message_id)!, f.position)]));
  for (const row of [...threads, ...messages, ...aliases, ...revisions, ...files]) {
    if ("workspace_id" in row) assert.equal(row.workspace_id, "batch");
    if ("wa_account_id" in row) assert.equal(row.wa_account_id, account);
    if ("thread_id" in row) row.thread_id = peer.get(row.thread_id);
    if ("message_id" in row) row.message_id = keys.get(row.message_id);
    for (const field of ["id", "workspace_id", "wa_account_id", "created_at", "updated_at"]) delete row[field];
  }
  return { chat_threads: threads.sort((a, b) => a.peer_jid.localeCompare(b.peer_jid)), chat_messages: messages,
    chat_message_aliases: aliases, chat_message_revisions: revisions,
    chat_media: Object.fromEntries(files.map(f => [attachmentKey(f.message_id, f.position), f])),
    result: { ...result, mediaIds: result.mediaIds.map(id => fileKeys.get(id)) } };
}

test("batch sync on isolated PostgreSQL", async t => {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const tmp = await mkdtemp(join(tmpdir(), "sync-"));
  const cluster = join(tmp, "pg");
  const env = { ...process.env };
  const ctl = (...args: string[]) => execFileSync(join(pgBin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  let started = false;
  t.after(async () => {
    process.env = env;
    if (started) ctl("-m", "immediate", "stop");
    await rm(tmp, { recursive: true, force: true });
  });
  execFileSync(join(pgBin, "initdb"), ["-D", cluster, "-U", "tester", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  ctl("-l", join(tmp, "pg.log"), "-o", `-h 127.0.0.1 -p ${address.port}`, "-w", "start");
  started = true;
  process.env.DATABASE_URL = `postgresql://tester@127.0.0.1:${address.port}/postgres`;
  process.env.QUOTE_WORKSPACE_ID = "batch";
  const { store, workspaceId } = await import("../store.ts");
  const { registerAccount, sync, listMessages, lookupThread } = await import("./store.ts");
  const { pool } = store;
  const admin = { id: randomUUID(), name: "owner", role: "admin" } as const;
  const account = async (name: string) => (await registerAccount(admin, name, "", "")).id;
  const read = async (waAccountId: string, peer = "buyer") => {
    const { thread } = await lookupThread(admin, waAccountId, peer);
    assert.ok(thread?.id);
    return listMessages(admin, thread.id, { limit: 200, offset: 0 });
  };
  try {
    await store.migrate();
    await pool.query("INSERT INTO members(id,workspace_id,name,role,password_hash) VALUES($1,$2,'owner','admin','fixture')",
      [admin.id, workspaceId]);

    await t.test("60 threads / 532 messages use bounded SQL including transaction control", async t => {
      const waAccountId = await account("counts");
      const threads = Array.from({ length: 60 }, (_, i) => ({ peerJid: "peer" + i, peerName: "Buyer" + i }));
      const messages = Array.from({ length: 532 }, (_, i) =>
        ({ ...incoming, peerJid: threads[i % 60].peerJid, externalMsgId: String(i) }));
      const queries = t.mock.method(pg.Client.prototype, "query");
      const run = () => sync(admin, { waAccountId, threads, messages });
      assert.equal((await run()).insertedMessages, 532);
      const fresh = queries.mock.callCount();
      const replay = await run();
      const repeated = queries.mock.callCount() - fresh;
      t.diagnostic(`SQL fresh=${fresh}, replay=${repeated}`);
      const statements = queries.mock.calls.map(call => String(call.arguments[0]));
      for (const sql of [/^BEGIN/, /set_config/, /UPDATE wa_accounts/, /^COMMIT/])
        assert.equal(statements.filter(s => sql.test(s)).length, 2);
      assert.equal(replay.syncedThreads, 60);
      assert.equal(replay.insertedMessages + replay.updatedMessages, 0);
      assert.ok(fresh <= 25 && repeated <= 12);
    });

    await t.test("every table and result match the serial model after each packet", async () => {
      const waAccountId = await account("diff");
      const reference = serialReference();
      const edit1 = "2026-05-01T10:06:00.000Z";
      const edit2 = "2026-05-01T10:07:00.000Z";
      const canon: ChatSyncMessage = { peerJid: "buyer", dir: "in", canonicalKey: sentAt + ":1", sentAt, bodyText: "ok" };
      const other = { ...outgoing, peerJid: "second", media };
      const alias = { ...greeting, externalMsgId: "g2", sentAt: "2026-05-01T10:05:00.999Z", ack: 2 };
      const packets: Packet[] = [
        { threads: [{ peerJid: "buyer", peerName: "A", peerPhone: "123", isGroup: true, detectedLang: "vi" },
          { peerJid: "meta:1_2", peerPhone: "hidden" }, { peerJid: "empty" }],
          messages: [{ ...incoming, media, rawMeta: { quoted: "a,b", payload: [{ value: 1 }] } }, greeting,
            { ...canon, media: [{ filename: "a/b", clientMime: "text/plain" }] }, { ...alias, media },
            other, outgoing, { ...incoming, peerJid: "meta:1_2" },
            { ...incoming, externalMsgId: canon.canonicalKey, bodyText: "external" }] },
        { threads: [{ peerJid: "buyer", peerPhone: "discard" }, { peerJid: "buyer", peerName: "B", isGroup: false }],
          messages: [{ ...incoming, bodyText: "price 1", editedAt: edit1, media },
            { ...alias, msgType: "chat", bodyText: "Welcome", editedAt: "2026-05-01T10:06:30.000Z", ack: 3 },
            { ...greeting, msgType: "chat", bodyText: "Welcome", ack: 1 },
            { ...incoming, bodyText: "price 2", editedAt: edit2, media },
            { ...incoming, bodyText: "stale", editedAt: edit1 },
            { ...other, sentAt: earlier, fromHistory: true, ack: 2 },
            { ...canon, ack: 1 }, { ...canon, ack: 0 }, { ...outgoing, ack: 3 }] },
        { fromHistory: true, messages: [incoming, { ...outgoing, ack: 1, sentAt: earlier, fromHistory: false },
          { ...canon, deletedAt: edit2, bodyText: "" }, { ...other, ack: 1, sentAt: earlier },
          { ...greeting, externalMsgId: "g3", bodyText: "Welcome", ack: 4 }] },
        { messages: [{ ...canon, bodyText: "revive" }, { ...incoming, deletedAt: edit2 },
          { ...incoming, bodyText: "revive", media }, { ...other, ack: 1 }] },
      ];
      for (const packet of packets) {
        const result = await sync(admin, { waAccountId, ...packet });
        assert.deepEqual(await snapshot(pool, waAccountId, result), reference(packet));
      }
    });

    await t.test("five simultaneous replays insert one copy and preserve every attachment mapping", async () => {
      const waAccountId = await account("concurrent");
      const payload = { waAccountId, messages: [{ ...incoming, media }, outgoing, greeting, { ...greeting, externalMsgId: "g2" }] };
      const runs = await Promise.all(Array.from({ length: 5 }, () => sync(admin, payload)));
      assert.equal(runs.reduce((n, r) => n + r.insertedMessages, 0), 3);
      assert.equal(runs.reduce((n, r) => n + r.mergedGreetings, 0), 1);
      for (const run of runs) assert.deepEqual(run.mediaIds, runs[0].mediaIds);
      const page = await read(waAccountId);
      assert.equal(page.thread.messageCount, 3);
      assert.equal(page.messages.length, 3);
      assert.equal(page.messages[0].media.length, 3);
    });

    await t.test("a reader bypasses a full sync queue, locks in order and rechecks ownership after transfer", async () => {
      const { changeStatus } = await import("./store.ts");
      const waAccountId = await account("queue");
      const owner = { id: randomUUID(), name: "first", role: "member" } as const;
      const next = { id: randomUUID(), name: "second", role: "member" } as const;
      for (const user of [owner, next]) await pool.query(
        "INSERT INTO members(id,workspace_id,name,role,password_hash) VALUES($1,$2,$3,'member','fixture')",
        [user.id, workspaceId, user.name]);
      await changeStatus(admin, waAccountId, "active", owner.id);
      await sync(owner, { waAccountId, messages: [incoming] });
      const { thread } = await read(waAccountId);
      const lock = await pool.connect();
      await lock.query("BEGIN");
      await lock.query("SELECT id FROM chat_threads WHERE id=$1 FOR UPDATE", [thread.id]);
      const pending = Promise.all(Array.from({ length: 13 }, () => sync(owner, { waAccountId, messages: [outgoing] })));
      const page = { limit: 10, offset: 0 };
      const waitForLock = async (blocker: number) => {
        const until = Date.now() + 1800;
        for (;;) {
          const { rows } = await lock.query<{ pid: number }>(`SELECT pid FROM pg_locks
            WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))`, [blocker]);
          if (rows.length) return rows[0].pid;
          assert.ok(Date.now() < until, "expected lock wait behind " + blocker);
          await delay(10);
        }
      };
      let reader;
      try {
        const writer = await waitForLock((await lock.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
        await assert.rejects(sync(owner, { waAccountId }), { status: 503 });
        reader = listMessages(owner, thread.id, page);
        await Promise.race([waitForLock(writer), reader]);
      } finally {
        await lock.query("ROLLBACK");
        lock.release();
        await pending;
      }
      assert.equal((await reader).messages.length, 2);
      const transfer = changeStatus(admin, waAccountId, "active", next.id);
      await assert.rejects(sync(owner, { waAccountId, messages: [greeting] }), { status: 403 });
      await transfer;
      await assert.rejects(listMessages(owner, thread.id, page), { status: 404 });
      assert.equal((await listMessages(next, thread.id, page)).messages.length, 2);
    });

    await t.test("partial unique conflicts roll back earlier rows, revisions, thread fields and cursor", async () => {
      const waAccountId = await account("rollback");
      const before = await sync(admin, { waAccountId, messages: [incoming] });
      const expected = await snapshot(pool, waAccountId, before);
      await pool.query(`CREATE FUNCTION force_duplicate() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.external_msg_id='collision' THEN NEW.external_msg_id:='in'; END IF;
          IF NEW.canonical_key IS NOT NULL THEN NEW.canonical_key:='duplicate'; END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER duplicate BEFORE INSERT ON chat_messages FOR EACH ROW EXECUTE FUNCTION force_duplicate()`);
      try {
        const canonical = { peerJid: "buyer", sentAt, dir: "in" } as const;
        const conflicts = [[{ ...incoming, externalMsgId: "collision" }],
          [{ ...canonical, canonicalKey: sentAt + ":a" }, { ...canonical, canonicalKey: sentAt + ":b" }]];
        for (const group of conflicts) {
          await assert.rejects(sync(admin, { waAccountId, cursor: 42, threads: [{ peerJid: "buyer", peerName: "rollback" }],
            messages: [{ ...incoming, bodyText: "changed" }, greeting, { ...incoming, peerJid: "new", media }, ...group] }),
          { status: 409, message: "消息已变化，请重新同步" });
          assert.deepEqual(await snapshot(pool, waAccountId, before), expected);
          assert.equal((await pool.query("SELECT last_cursor FROM wa_accounts WHERE id=$1", [waAccountId])).rows[0].last_cursor, "0");
        }
      } finally {
        await pool.query("DROP TRIGGER duplicate ON chat_messages; DROP FUNCTION force_duplicate()");
      }
    });

    await t.test("calibration can move the latest time backwards and unchanged replay leaves the thread alone", async () => {
      const waAccountId = await account("calibrate");
      await sync(admin, { waAccountId, messages: [outgoing] });
      const payload = { waAccountId, fromHistory: true, messages: [{ ...outgoing, sentAt: earlier, ack: 2 }] };
      assert.equal((await sync(admin, payload)).updatedMessages, 1);
      const { thread, messages } = await read(waAccountId);
      assert.equal(new Date(thread.lastMessageAt!).toISOString(), earlier);
      assert.equal(new Date(messages[0].firstSentAt!).toISOString(), sentAt);
      const stamp = async () => (await pool.query("SELECT updated_at::text FROM chat_threads WHERE id=$1", [thread.id])).rows[0];
      const before = await stamp();
      await sync(admin, payload);
      await sync(admin, { waAccountId, threads: [{ peerJid: "buyer" }] });
      assert.deepEqual(await stamp(), before);
    });

    await t.test("equal timestamps preserve input order across greeting, ack zero and withdrawal", async () => {
      const waAccountId = await account("preview");
      const summary = async (lastPreview: string, needsReply: boolean) => {
        const { thread } = await read(waAccountId);
        assert.equal(thread.lastPreview, lastPreview);
        assert.equal(thread.needsReply, needsReply);
      };
      await sync(admin, { waAccountId, messages: [incoming, greeting] });
      await summary("Hello", true);
      await sync(admin, { waAccountId, messages: [outgoing] });
      await summary("100", false);
      await sync(admin, { waAccountId, messages: [{ ...outgoing, deletedAt: sentAt }] });
      await summary("[已撤回]", true);
    });

    await t.test("media IDs sort as 1,2,0 but both replay and reads preserve positions and uploaded data", async () => {
      const waAccountId = await account("files");
      await sync(admin, { waAccountId, messages: [incoming] });
      const id = "00000000-0000-0000-0000-000000000020";
      await pool.query("UPDATE chat_messages SET id=$1 WHERE wa_account_id=$2", [id, waAccountId]);
      const msg = { ...incoming, media };
      const { mediaIds } = await sync(admin, { waAccountId, messages: [msg] });
      const [a, b, c] = mediaIds;
      assert.deepEqual([...mediaIds].sort(), [b, c, a]);
      await pool.query("UPDATE chat_media SET status='uploaded',sha256=repeat('a',64),size_bytes=42 WHERE id=$1", [a]);
      const replay = await sync(admin, { waAccountId, messages: [{ ...msg, media: media.slice().reverse() }, msg] });
      assert.deepEqual(replay.mediaIds, [...mediaIds, ...mediaIds]);
      const files = (await read(waAccountId)).messages[0].media;
      assert.deepEqual(files.map(f => f.id), mediaIds);
      assert.deepEqual(files.map(f => f.filename), ["same", "same", "third"]);
      assert.deepEqual(files.map(f => f.status), ["uploaded", "too_large", "pending"]);
      assert.equal(files[0].sizeBytes, 42);
      assert.equal(files[0].sha256, "a".repeat(64));
      assert.deepEqual((await pool.query("SELECT position FROM chat_media WHERE message_id=$1 ORDER BY position", [id]))
        .rows.map(r => r.position), [0, 1, 2]);
    });
  } finally {
    await store.close();
  }
});
