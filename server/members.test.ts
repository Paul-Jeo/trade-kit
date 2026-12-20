import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

async function startIsolatedServer() {
  const tmp = await mkdtemp(join(tmpdir(), "trade-kit-members-"));
  const bin = process.env.QUOTE_PG_BIN || [
    "/opt/homebrew/opt/postgresql@17/bin", "/usr/local/opt/postgresql@17/bin", "C:/Program Files/PostgreSQL/17/bin",
  ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
  const cluster = join(tmp, "cluster");
  const control = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  const socket = createServer();
  await new Promise<void>((ok) => socket.listen(0, "127.0.0.1", ok));
  const addr = socket.address();
  assert.ok(addr && typeof addr !== "string");
  const port = addr.port;
  await new Promise<void>((ok) => socket.close(() => ok()));
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "member_test", "--locale=C", "--encoding=UTF8", "-A", "trust"], {
    stdio: "ignore",
  });
  control("-l", join(tmp, "postgres.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
  process.env.QUOTE_WORKSPACE_ID = "local";
  process.env.DATABASE_URL = `postgresql://member_test@127.0.0.1:${port}/postgres`;
  const { store } = await import("./store.ts");
  await store.migrate();
  const { authMiddleware } = await import("./auth.ts");
  const auth = authMiddleware();
  const server = createServer((req, res) => auth(req, res, () => res.writeHead(404).end()));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base,
    store,
    close: async () => {
      await new Promise<void>((ok) => server.close(() => ok()));
      await store.close();
      try {
        control("-m", "fast", "-w", "stop");
      } catch {}
      await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

test("DELETE /api/members/:id safely deletes empty members, deactivates and transfers members with business data, and enforces security guards", async () => {
  const prevEnv = { ...process.env };
  const env = await startIsolatedServer();
  const { base, store } = env;
  const postJson = (path: string, body: unknown, cookie = "", headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    });
  const deleteMember = (id: string, cookie = "", headers: Record<string, string> = { "Content-Type": "application/json" }) =>
    fetch(`${base}/api/members/${id}`, {
      method: "DELETE",
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: headers["Content-Type"] ? "{}" : undefined,
    });

  try {
    // 1. Open access rejects DELETE /api/members/:id with 409 (and still checks CSRF/content-type)
    process.env.QUOTE_OPEN_ACCESS = "1";
    const openDel = await deleteMember(randomUUID());
    assert.equal(openDel.status, 409);
    const openHostile = await deleteMember(randomUUID(), "", {
      "Content-Type": "application/json",
      Origin: "http://evil.example",
    });
    assert.equal(openHostile.status, 403);
    const openNoJson = await deleteMember(randomUUID(), "", {});
    assert.equal(openNoJson.status, 415);

    // 2. Switch to account mode and set up initial admin
    process.env.QUOTE_OPEN_ACCESS = "0";
    const setupRes = await postJson("/api/setup", { name: "admin-main", password: "admin-password-123" });
    assert.equal(setupRes.status, 200);
    const adminCookie = setupRes.headers.get("set-cookie")!.split(";")[0];
    const adminUser = (await setupRes.json()).user as { id: string; name: string; role: string };

    // Create an empty member (with policy only) and a busy member (with WA + chat + bot run + CRM job)
    const emptyRes = await postJson(
      "/api/members",
      { name: "member-empty", password: "member-password-123", role: "member" },
      adminCookie,
    );
    assert.equal(emptyRes.status, 200);
    const emptyUser = (await emptyRes.json()).user as { id: string; name: string; role: string };

    const busyRes = await postJson(
      "/api/members",
      { name: "member-busy", password: "member-password-456", role: "member" },
      adminCookie,
    );
    assert.equal(busyRes.status, 200);
    const busyUser = (await busyRes.json()).user as { id: string; name: string; role: string };

    // Log both members in so they have active sessions
    const emptyLogin = await postJson("/api/login", { name: "member-empty", password: "member-password-123" });
    assert.equal(emptyLogin.status, 200);
    const emptyCookie = emptyLogin.headers.get("set-cookie")!.split(";")[0];

    const busyLogin = await postJson("/api/login", { name: "member-busy", password: "member-password-456" });
    assert.equal(busyLogin.status, 200);
    const busyCookie = busyLogin.headers.get("set-cookie")!.split(";")[0];

    const botOnly = await postJson("/api/members",
      { name: "bot-only", password: "member-password-789", role: "member" }, adminCookie);
    assert.equal(botOnly.status, 200);
    const owner = (await botOnly.json()).user.id;
    const botId = randomUUID();
    const chatId = randomUUID();
    await store.pool.query(
      "INSERT INTO bot_policies(workspace_id,owner_member_id,kind,enabled) VALUES('local',$1,'crm_daily',false)",
      [emptyUser.id],
    );
    await store.pool.query(
      "INSERT INTO bot_profiles(id,workspace_id,owner_member_id,name) VALUES($1,'local',$2,'Empty Bot')",
      [botId, owner],
    );
    await store.pool.query(
      "INSERT INTO bot_chats(id,workspace_id,owner_member_id,bot_id,title,is_home) VALUES($1,'local',$2,$3,'Home',true)",
      [chatId, owner, botId],
    );
    await store.pool.query(
      "INSERT INTO bot_chat_messages(id,workspace_id,owner_member_id,bot_id,chat_id,role,content) VALUES($1,'local',$2,$3,$4,'assistant','hello')",
      [randomUUID(), owner, botId, chatId],
    );
    await store.pool.query(
      "INSERT INTO bot_automations(id,workspace_id,owner_member_id,bot_id,name,enabled) VALUES($1,'local',$2,$3,'Auto',false)",
      [randomUUID(), owner, botId],
    );

    // Seed real business data for busyUser: wa_accounts + chat_threads + chat_messages + chat_ai_suggestions + bot_policies + bot_runs + crm_extraction_jobs
    const waAccountId = randomUUID();
    const threadId = randomUUID();
    const messageId = randomUUID();
    const suggestionId = randomUUID();
    const runId = randomUUID();
    const busyBotId = randomUUID();
    await store.pool.query(
      `INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,display_phone,label,status,acl_epoch)
       VALUES($1,'local',$2,'84901234567@s.whatsapp.net','+84 90 123 4567','Sales WA','active',3)`,
      [waAccountId, busyUser.id],
    );
    await store.pool.query(
      `INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,peer_phone,peer_name,customer_id,message_count)
       VALUES($1,'local',$2,'84909999999@s.whatsapp.net','+84 90 999 9999','Buyer Co','cust-1',1)`,
      [threadId, waAccountId],
    );
    await store.pool.query(
      `INSERT INTO chat_messages(id,workspace_id,thread_id,wa_account_id,direction,body_text,sent_at)
       VALUES($1,'local',$2,$3,'in','Need quotation for glass bottles',now())`,
      [messageId, threadId, waAccountId],
    );
    await store.pool.query(
      `INSERT INTO chat_ai_suggestions(id,workspace_id,thread_id,wa_account_id,trigger_message_id,member_id,user_intent)
       VALUES($1,'local',$2,$3,$4,$5,'quote')`,
      [suggestionId, threadId, waAccountId, messageId, busyUser.id],
    );
    await store.pool.query(
      `INSERT INTO bot_policies(workspace_id,owner_member_id,kind,enabled,next_due_at,allowed_devices)
       VALUES('local',$1,'crm_daily',true,now()+interval '1 hour','["dev-1"]'::jsonb)`,
      [busyUser.id],
    );
    await store.pool.query(
      `INSERT INTO bot_profiles(id,workspace_id,owner_member_id,name,paused) VALUES($1,'local',$2,'Busy Bot',false)`,
      [busyBotId, busyUser.id],
    );
    await store.pool.query(
      `INSERT INTO bot_automations(id,workspace_id,owner_member_id,bot_id,name,enabled) VALUES($1,'local',$2,$3,'Daily CRM',true)`,
      [randomUUID(), busyUser.id, busyBotId],
    );
    await store.pool.query(
      `INSERT INTO bot_runs(workspace_id,owner_member_id,id,kind,trigger,slot_key,policy_version,scheduled_at,state)
       VALUES('local',$1,$2,'crm_daily','manual','slot-1',1,now(),'completed')`,
      [busyUser.id, runId],
    );
    await store.pool.query(
      `INSERT INTO crm_extraction_jobs(workspace_id,id,account_id,thread_id,customer_id,binding_generation,extractor_version,status,input_digest,actor_id,owner_member_id,run_id,origin)
       VALUES('local','job-1',$1,$2,'cust-1','1','crm-local-v2','completed','digest-1',$3,$4,$5,'desktop_manual')`,
      [waAccountId, threadId, busyUser.id, busyUser.id, runId],
    );

    // 3. Verify GET /api/members returns accurate hasBusinessData flags
    const listBefore = await (await fetch(base + "/api/members", { headers: { Cookie: adminCookie } })).json();
    assert.equal(listBefore.members.length, 4);
    const byName = new Map<string, { id: string; hasBusinessData: boolean }>(
      listBefore.members.map((m: { id: string; name: string; hasBusinessData: boolean }) => [m.name, m]),
    );
    assert.equal(byName.get("admin-main")?.hasBusinessData, false);
    assert.equal(byName.get("member-empty")?.hasBusinessData, false);
    assert.equal(byName.get("member-busy")?.hasBusinessData, true);

    // 4. Security & validation checks on DELETE /api/members/:id
    assert.equal((await deleteMember(emptyUser.id)).status, 401);
    const nonAdminDel = await deleteMember(busyUser.id, emptyCookie);
    assert.equal(nonAdminDel.status, 403);
    assert.match((await nonAdminDel.json()).error, /只有管理员可以维护成员/);

    assert.equal((await deleteMember(emptyUser.id, adminCookie, {})).status, 415);
    assert.equal(
      (await deleteMember(emptyUser.id, adminCookie, { "Content-Type": "application/json", Origin: "http://evil.example" })).status,
      403,
    );
    assert.equal((await deleteMember("not-a-uuid", adminCookie)).status, 404);
    assert.equal((await deleteMember(randomUUID(), adminCookie)).status, 404);

    const selfDel = await deleteMember(adminUser.id, adminCookie);
    assert.equal(selfDel.status, 400);
    assert.match((await selfDel.json()).error, /不能删除当前正在使用的账号/);

    assert.equal(byName.get("bot-only")?.hasBusinessData, true);
    const delBot = await deleteMember(owner, adminCookie);
    assert.deepEqual(await delBot.json(), { ok: true, mode: "deactivated", transferredAccounts: 0 });
    const retained = await store.pool.query(
      `SELECT m.disabled,b.paused,h.title,x.role,x.content,a.name FROM members m
       JOIN bot_profiles b ON b.owner_member_id=m.id JOIN bot_chats h ON h.bot_id=b.id
       JOIN bot_chat_messages x ON x.chat_id=h.id JOIN bot_automations a ON a.bot_id=b.id
       WHERE m.id=$1 AND h.id=$2`, [owner, chatId]);
    assert.deepEqual(retained.rows, [{ disabled: true, paused: true, title: "Home", role: "assistant", content: "hello", name: "Auto" }]);

    // 5. Physical delete for empty member
    const delEmpty = await deleteMember(emptyUser.id, adminCookie);
    assert.equal(delEmpty.status, 200);
    assert.deepEqual(await delEmpty.json(), { ok: true, mode: "deleted", transferredAccounts: 0 });

    const emptyRow = await store.pool.query("SELECT 1 FROM members WHERE id=$1", [emptyUser.id]);
    assert.equal(emptyRow.rowCount, 0);
    const emptySess = await (await fetch(base + "/api/session", { headers: { Cookie: emptyCookie } })).json();
    assert.equal(emptySess.user, null);
    assert.equal((await postJson("/api/login", { name: "member-empty", password: "member-password-123" })).status, 401);

    // 6. Deactivate & transfer for member with business data
    const delBusy = await deleteMember(busyUser.id, adminCookie);
    assert.equal(delBusy.status, 200);
    assert.deepEqual(await delBusy.json(), { ok: true, mode: "deactivated", transferredAccounts: 1 });

    // Excluded from GET /api/members
    const listAfter = await (await fetch(base + "/api/members", { headers: { Cookie: adminCookie } })).json();
    assert.deepEqual(
      listAfter.members.map((m: { name: string }) => m.name),
      ["admin-main"],
    );

    // Session invalidated & cannot log in
    const busySess = await (await fetch(base + "/api/session", { headers: { Cookie: busyCookie } })).json();
    assert.equal(busySess.user, null);
    assert.equal((await postJson("/api/login", { name: "member-busy", password: "member-password-456" })).status, 401);

    // Even if a raw session token exists in DB for a disabled member, session() rejects it
    const disabledMemberRow = (
      await store.pool.query("SELECT name,disabled FROM members WHERE id=$1", [busyUser.id])
    ).rows[0];
    assert.equal(disabledMemberRow.disabled, true);
    assert.match(disabledMemberRow.name, /^member-busy#disabled-/);
    assert.equal((await postJson("/api/login", { name: disabledMemberRow.name, password: "member-password-456" })).status, 401);

    // Second delete attempt returns 404
    assert.equal((await deleteMember(busyUser.id, adminCookie)).status, 404);

    // WA account disabled + transferred to admin + acl_epoch incremented, chat history & CRM intact
    const waRow = (
      await store.pool.query("SELECT status,member_id,acl_epoch FROM wa_accounts WHERE id=$1", [waAccountId])
    ).rows[0];
    assert.equal(waRow.status, "disabled");
    assert.equal(waRow.member_id, adminUser.id);
    assert.equal(Number(waRow.acl_epoch), 4);

    const preservedCounts = (
      await store.pool.query(
        `SELECT
          (SELECT count(*)::int FROM chat_threads WHERE id=$1) AS threads,
          (SELECT count(*)::int FROM chat_messages WHERE id=$2) AS messages,
          (SELECT count(*)::int FROM chat_ai_suggestions WHERE id=$3) AS suggestions,
          (SELECT count(*)::int FROM bot_runs WHERE id=$4) AS runs,
          (SELECT count(*)::int FROM crm_extraction_jobs WHERE id='job-1') AS jobs`,
        [threadId, messageId, suggestionId, runId],
      )
    ).rows[0];
    assert.deepEqual(preservedCounts, { threads: 1, messages: 1, suggestions: 1, runs: 1, jobs: 1 });

    // Bot policies / automations disabled & profiles paused
    const policyRow = (
      await store.pool.query("SELECT enabled,next_due_at,allowed_devices FROM bot_policies WHERE workspace_id='local' AND owner_member_id=$1", [busyUser.id])
    ).rows[0];
    assert.equal(policyRow.enabled, false);
    assert.equal(policyRow.next_due_at, null);
    assert.deepEqual(policyRow.allowed_devices, []);
    const autoRow = (
      await store.pool.query("SELECT enabled FROM bot_automations WHERE workspace_id='local' AND owner_member_id=$1", [busyUser.id])
    ).rows[0];
    assert.equal(autoRow.enabled, false);
    const profileRow = (
      await store.pool.query("SELECT paused FROM bot_profiles WHERE id=$1", [busyBotId])
    ).rows[0];
    assert.equal(profileRow.paused, true);

    // Original username can be re-created cleanly
    const recreateBusy = await postJson(
      "/api/members",
      { name: "member-busy", password: "new-member-password-789", role: "member" },
      adminCookie,
    );
    assert.equal(recreateBusy.status, 200);

    // 7. Concurrent mutual admin deletion preserves at least one active admin
    const admin2Res = await postJson(
      "/api/members",
      { name: "admin-second", password: "admin2-password-123", role: "admin" },
      adminCookie,
    );
    assert.equal(admin2Res.status, 200);
    const admin2User = (await admin2Res.json()).user as { id: string };
    const admin2Login = await postJson("/api/login", { name: "admin-second", password: "admin2-password-123" });
    assert.equal(admin2Login.status, 200);
    const admin2Cookie = admin2Login.headers.get("set-cookie")!.split(";")[0];

    const [r1, r2] = await Promise.all([
      deleteMember(admin2User.id, adminCookie),
      deleteMember(adminUser.id, admin2Cookie),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.equal(statuses[0], 200);
    assert.ok(statuses[1] === 409 || statuses[1] === 403 || statuses[1] === 401 || statuses[1] === 404, `unexpected second status: ${statuses[1]}`);
    const remainingAdmins = (
      await store.pool.query("SELECT count(*)::int AS n FROM members WHERE workspace_id='local' AND role='admin' AND NOT disabled")
    ).rows[0].n;
    assert.equal(remainingAdmins, 1);
  } finally {
    process.env = prevEnv;
    await env.close();
  }
});
