import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ChatReminder, WaAccount } from "../../src/chat-types.ts";

async function unusedPort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const addr = socket.address();
  assert.ok(addr && typeof addr !== "string");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return addr.port;
}

test("reminder lifecycle with isolated PostgreSQL and team sessions", async t => {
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
    process.env.QUOTE_OPEN_ACCESS = "0";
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
      const { id } = await register(a, "a@wa");
      const policy = "/accounts/" + id + "/reminder-policy";
      const change = (status: string, memberId?: string) => ok("/accounts/" + id + "/status", admin, { status, memberId });
      const list = async (cookie = a, pending = true): Promise<ChatReminder[]> =>
        (await ok("/reminders" + (pending ? "?includePending=1" : ""), cookie)).reminders;
      const sync = (data: object) => ok("/sync", a, { waAccountId: id, syncSource: "realtime", ...data });
      let seq = 0;
      const at = (ms = 0) => new Date(Date.now() + ms).toISOString();
      const incoming = (peerJid: string) => ({ peerJid, dir: "in", externalMsgId: String(++seq),
        sentAt: at(1000), bodyText: "private https://example.org/quote" });
      const create = async (peer: string) => {
        const msg = incoming(peer);
        await sync({ threads: [{ peerJid: peer, detectedLang: "vi-VN", peerName: "Minh" }], messages: [msg] });
        const item = (await list()).find(r => r.peerJid === peer);
        assert.ok(item, peer);
        return { item, msg };
      };
      const record = async (r: ChatReminder) => (await store.pool.query(
        "SELECT status,cancel_reason,draft_text,audit_meta FROM chat_reply_reminders WHERE id=$1", [r.id])).rows[0];
      const reason = async (r: ChatReminder, expected: string) => {
        const row = await record(r);
        assert.equal(row.status, expected === "reconcile_reset" ? "expired" : "cancelled");
        assert.equal(row.cancel_reason, expected);
        assert.doesNotMatch(JSON.stringify(row.audit_meta), /private|https/);
      };
      const action = (r: ChatReminder, kind = "draft") => "/reminders/" + r.id + "/" + kind;
      await t.test("only newly inserted, enabled, realtime individual messages can trigger", async () => {
        await status(403, policy, a, { enabled: true });
        await change("active");
        const off = incoming("off");
        await sync({ messages: [off] });
        await status(403, policy, b, { enabled: true });
        for (const delaySeconds of [59, 7201, null, 1.5]) await status(400, policy, a, { enabled: true, delaySeconds });
        const enabled = (await ok(policy, a, { enabled: true })).account;
        assert.ok(enabled.reminderEnabledAt);
        assert.equal(enabled.reminderDelaySeconds, 600);
        assert.equal((await ok(policy, admin, { enabled: true })).account.reminderEnabledAt, enabled.reminderEnabledAt);
        await status(400, "/sync", a, { waAccountId: id, syncSource: "new" });
        await status(400, "/sync", a, { waAccountId: id, messages: [{ ...off, syncSource: "invalid" }] });
        await sync({ messages: [off] });
        await sync({ syncSource: undefined, messages: [incoming("legacy")] });
        await sync({ fromHistory: true, messages: [{ ...incoming("old"), fromHistory: false }] });
        await sync({ syncSource: "reconcile", messages: [incoming("resume")] });
        await sync({ syncSource: "history", messages: [{ ...incoming("import"), syncSource: "realtime" }] });
        await sync({ threads: [{ peerJid: "group", isGroup: true }], messages: [
          incoming("group"), incoming("status@broadcast"), { ...incoming("flag"), rawMeta: { broadcast: true } },
          { ...incoming("early"), sentAt: at(-60000) }, { ...incoming("future"), sentAt: at(360000) },
          { ...incoming("history"), fromHistory: true }, { ...incoming("old2"), syncSource: "history" },
          { ...incoming("greeting"), msgType: "automated_greeting_message" }, { ...incoming("gone"), deletedAt: at() },
        ] });
        await store.pool.query("UPDATE wa_accounts SET reminder_enabled_at=now()-interval '1 hour' WHERE id=$1", [id]);
        await sync({ messages: [{ ...incoming("stale"), sentAt: at(-960000) }] });
        assert.equal((await store.pool.query("SELECT * FROM chat_reply_reminders")).rowCount, 0);
      });

      await t.test("server time, immutable trigger, supersession, safe preview and dismissal", async () => {
        const { item, msg } = await create("buyer");
        assert.equal(Date.parse(item.dueAt) - Date.parse(item.observedAt), 600000);
        await sync({ messages: [msg] });
        assert.deepEqual(await list(), [item]);
        assert.deepEqual(await list(b), []);
        assert.deepEqual(await list(a, false), []);
        const { item: next } = await create("buyer");
        assert.equal(next.firstInboundAt, item.firstInboundAt);
        assert.notEqual(next.triggerMessageId, item.triggerMessageId);
        await reason(item, "superseded");
        await store.pool.query("UPDATE chat_reply_reminders SET due_at=now() WHERE id=$1", [next.id]);
        const due = await list(a, false);
        assert.equal(due.length, 1);
        assert.equal(due[0].status, "due");
        assert.doesNotMatch(JSON.stringify(due), /private|https|bodyText|rawMeta|auditMeta/);
        await status(404, action(next), b, {});
        await status(404, action(next, "dismiss"), b, {});
        const draft = (await ok(action(next), a, {})).reminder;
        assert.equal(draft.draftLang, "vi");
        assert.equal(draft.draftZhSource, "template_reference");
        assert.match(draft.draftZhReference, /规格、多少数量/);
        assert.equal((await list())[0].draftZhReference, draft.draftZhReference);
        assert.match(draft.draftText, /Cảm ơn/);
        assert.doesNotMatch(draft.draftText, /giá|ngày|private|https|\d/);
        assert.equal((await list())[0].draftText, draft.draftText);
        await status(409, action(next,"dismiss"), a, { expectedDraftVersion: 0 });
        await store.pool.query(`UPDATE chat_reply_reminders SET draft_source='bot',draft_text='AI draft',
          draft_meta='{"zhReference":"中文对照"}',draft_version=draft_version+1 WHERE id=$1`, [next.id]);
        await status(409, action(next), a, { expectedDraftVersion: 2 });
        assert.equal((await list())[0].draftText, "AI draft");
        assert.equal((await list())[0].draftZhReference, "中文对照");
        await ok(action(next, "dismiss"), a, { expectedDraftVersion: 2 });
        assert.equal((await record(next)).status, "dismissed");
        await status(409, action(next), a, {});
      });

      await t.test("edit, retract, reply, pending outbound, reconcile and CRM resolution invalidate the timer", async () => {
        for (const why of ["trigger_edited", "trigger_retracted", "replied", "outbound_pending", "reconcile_reset"]) {
          const { item, msg } = await create(why);
          if (why === "trigger_edited") await sync({ messages: [{ ...msg, bodyText: "changed", editedAt: at() }] });
          else if (why === "trigger_retracted") await sync({ messages: [{ ...msg, deletedAt: at() }] });
          else if (why === "reconcile_reset") {
            await sync({ syncSource: "reconcile", messages: [msg] });
            assert.equal((await record(item)).status, "pending");
            await store.pool.query("UPDATE chat_reply_reminders SET due_at=now() WHERE id=$1", [item.id]);
            await sync({ syncSource: "reconcile", threads: [{ peerJid: msg.peerJid }] });
          }
          else {
            const sent = { ...incoming(why), dir: "out", ack: why === "replied" ? 1 : 0 };
            await sync({ messages: [sent] });
            await sync({ messages: [sent] });
            assert.equal((await store.pool.query("SELECT activity_epoch FROM chat_threads WHERE id=$1", [item.threadId])).rows[0].activity_epoch, "1");
          }
          await reason(item, why);
        }
        for (const path of ["draft", "list"]) {
          const { item } = await create("crm-" + path);
          await store.pool.query(`INSERT INTO crm_reply_resolutions(workspace_id,thread_id,wa_account_id,resolved_inbound_message_id,resolved_by)
            VALUES($1,$2,$3,$4,$5)`, [workspaceId, item.threadId, id, item.triggerMessageId, aId]);
          if (path === "draft") await status(409, action(item), a, {});
          else assert.deepEqual(await list(), []);
          await reason(item, "crm_resolved");
        }
      });

      await t.test("one active trigger per burst, language allowlist, no links and no revival after dismissal", async () => {
        const languages = ["en", "vi", "es", "fr", "de", "pt", "ru", "ar", "ja", "ko", "th", "id", "zh", "unsupported"];
        const threads = languages.map(detectedLang => ({ peerJid: "lang-" + detectedLang, detectedLang,
          peerName: "https://private.example/detail" }));
        const messages = threads.flatMap(({ peerJid }) => [incoming(peerJid), incoming(peerJid)]);
        await sync({ threads, messages });
        const reminders = await list();
        assert.equal(reminders.length, languages.length);
        assert.equal(new Set(reminders.map(r => r.threadId)).size, languages.length);
        assert.doesNotMatch(JSON.stringify(reminders), /private|https/);
        const drafts = new Set<string>();
        for (const item of reminders) {
          const lang = item.peerJid.slice(5);
          const draft = (await ok(action(item), a, {})).reminder;
          assert.equal(draft.draftLang, lang === "unsupported" ? "en" : lang);
          assert.doesNotMatch(draft.draftText, /private|https|[0-9$]|price|delivery/i);
          assert.equal(draft.draftZhSource, lang === "zh" ? "" : "template_reference");
          if (lang === "zh") assert.equal(draft.draftZhReference, "");
          drafts.add(draft.draftText);
          await ok(action(item, "dismiss"), a, {});
        }
        assert.equal(drafts.size, 13);
        await sync({ threads, messages });
        assert.deepEqual(await list(), []);
      });

      await t.test("doNotContact, archived and disabled customers block new reminders and cancel active ones", async () => {
        for (const state of ["dnc", "archived", "disabled"]) {
          const peer = "customer-" + state;
          const { item } = await create(peer);
          await store.pool.query("UPDATE chat_threads SET customer_id=$2 WHERE id=$1", [item.threadId, peer]);
          await store.pool.query(`INSERT INTO crm_profiles(workspace_id,customer_id,do_not_contact,archived_at)
            VALUES($1,$2,$3,$4)`, [workspaceId, peer, state === "dnc", state === "archived" ? at() : null]);
          await store.pool.query(`INSERT INTO workspace_state(workspace_id,data) VALUES($1,$2)
            ON CONFLICT(workspace_id) DO UPDATE SET data=excluded.data`,
            [workspaceId, { customers: [{ id: peer, disabled: state === "disabled" }] }]);
          await status(409, action(item), a, {});
          await reason(item, state === "dnc" ? "do_not_contact" : "customer_inactive");
          await sync({ messages: [incoming(peer)] });
          assert.deepEqual(await list(), []);
          assert.equal((await store.pool.query("SELECT id FROM chat_reply_reminders WHERE thread_id=$1", [item.threadId])).rowCount, 1);
        }
      });

      await t.test("human activity wins the thread lock, stale drafts cannot write", async () => {
        const { item } = await create("human");
        const path = "/threads/" + item.threadId + "/activity";
        await status(404, path, b, { kind: "opened" });
        await status(400, path, a, { kind: "other" });
        const lock = await store.pool.connect();
        try {
          await lock.query("BEGIN");
          await lock.query("SELECT id FROM chat_threads WHERE id=$1 FOR UPDATE", [item.threadId]);
          const human = ok(path, a, { kind: "typing" });
          const limit = Date.now() + 1500;
          while (!(await lock.query("SELECT 1 FROM pg_locks WHERE NOT granted")).rowCount) assert.ok(Date.now() < limit);
          const stale = status(409, action(item), a, {});
          await lock.query("COMMIT");
          assert.equal((await human).activityEpoch, 1);
          await stale;
        } finally {
          await lock.query("ROLLBACK");
          lock.release();
        }
        await reason(item, "human_typing");
        assert.equal((await record(item)).draft_text, "");
      });

      await t.test("disable, transfer and revocation invalidate previously authorized work", async () => {
        const first = await create("policy");
        await ok(policy, a, { enabled: false });
        await reason(first.item, "policy_disabled");
        await ok(policy, a, { enabled: true, delaySeconds: 60 });
        const second = await create("transfer");
        assert.equal(Date.parse(second.item.dueAt) - Date.parse(second.item.observedAt), 60000);
        await change("active", bId);
        await reason(second.item, "account_revoked");
        await status(404, action(second.item), a, {});
        await change("active", aId);
        const last = await create("disabled");
        await change("disabled");
        await reason(last.item, "account_revoked");
        await status(404, action(last.item), admin, {});
        await status(403, policy, a, { enabled: true });
        assert.deepEqual(await list(admin), []);
      });
    } finally {
      await app.close();
    }
  } finally {
    pgCtl("-m", "immediate", "stop");
  }
});
