import { VELA_CORE_MAX_TURN_CALLS } from "../../src/bot-tools.ts";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initialWorkspace } from "../../src/domain.ts";
import { create, pickIntoOrder } from "../../src/customers.ts";
import { createOrder } from "../../src/documents.ts";
import { newCompany, saveCompany, upgradeCompanyWorkspace } from "../../src/companies.ts";
import type { BotClaimResponse } from "../../src/bot-types.ts";
import { deleteBotAutomation, deleteBotChat, deleteBotProfile } from "../../src/shared/bots-client.ts";

test("Bots API and CRM on isolated PostgreSQL", async t => {
  const root = await mkdtemp(join(tmpdir(), "trade-bots-"));
  const bin = process.env.QUOTE_PG_BIN || [
    "/opt/homebrew/opt/postgresql@17/bin", "/usr/local/opt/postgresql@17/bin", "C:/Program Files/PostgreSQL/17/bin",
  ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
  const cluster = join(root, "pg");
  const control = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  const env = { ...process.env };
  let started = false;
  const socket = createServer();
  t.after(async () => {
    if (started) control("-m", "fast", "-w", "stop");
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "bot_test", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  control("-l", join(root, "pg.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
  started = true;
  Object.assign(process.env, { DATABASE_URL: `postgresql://bot_test@127.0.0.1:${port}/postgres`,
    QUOTE_WORKSPACE_ID: "bot-test", QUOTE_OPEN_ACCESS: "0", QUOTE_CHAT_MEDIA_ROOT: join(root, "media"),
    QUOTE_PUBLIC_ORIGIN: "", QUOTE_CRM_EXTRACTION_DAILY_LIMIT: "200", QUOTE_CRM_DISABLED: "0",
    QUOTE_BOTS_DISABLED: "0", QUOTE_CRM_EXTRACTION_DISABLED: "0" });
  const { createApi } = await import("../api.ts");
  const { store, workspaceId, hash } = await import("../store.ts");
  const { sync, changeStatus, linkCustomer, saveMedia } = await import("../chat/store.ts");
  const { policy, catchUp, nextDue, dayKey } = await import("./scheduler.ts");
  const db = store.pool;
  const app = await createApi();
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    await t.test("empty installation and repeated upgrade with legacy status constraint", async () => {
      const sql = await readFile(new URL("../migrations.sql", import.meta.url), "utf8");
      await store.migrate();
      const legacy = sql.slice(0, sql.indexOf("CREATE TABLE IF NOT EXISTS bot_policies"));
      await store.transaction(async c => {
        await c.query("CREATE SCHEMA prior");
        await c.query("SET LOCAL search_path TO prior");
        await c.query(legacy.replace(",'auto_sent'",""));
        await c.query("ALTER TABLE crm_extraction_jobs RENAME CONSTRAINT crm_extraction_jobs_status_check TO old_status");
        await c.query(`INSERT INTO crm_extraction_jobs(workspace_id,id,account_id,thread_id,customer_id,binding_generation,
          extractor_version,status,input_digest,actor_id) VALUES('old','old',gen_random_uuid(),gen_random_uuid(),'buyer','1',
          'crm-extract-v1','completed','digest','test')`);
      });
      for (let i = 0; i < 2; i++) await store.transaction(async c => {
        await c.query("SET LOCAL search_path TO prior");
        await c.query(sql);
        const reminderCheck = await c.query(`SELECT FROM pg_constraint WHERE conrelid='chat_reply_reminders'::regclass
          AND contype='c' AND pg_get_constraintdef(oid) LIKE '%auto_sent%'`);
        assert.equal(reminderCheck.rowCount,1);
        await c.query("SELECT settings_json FROM bot_profiles LIMIT 0");
        await c.query("SELECT meta_json FROM bot_chat_messages LIMIT 0");
        await c.query("SELECT automation_id,intake_stats,reported_state,scope_mode,target_thread_ids,target_account_ids,skipped_thread_ids FROM bot_runs LIMIT 0");
        await c.query("SELECT context_scope_key FROM bot_chats LIMIT 0");
        await c.query("SELECT receipt_kind,scope_key,request_hash FROM crm_filing_receipts LIMIT 0");
        const scopeIdx = await c.query(`SELECT 1 FROM pg_indexes WHERE schemaname='prior' AND indexname='bot_chats_context_scope_idx'`);
        assert.equal(scopeIdx.rowCount, 1);
        const checks = await c.query(`SELECT conname FROM pg_constraint WHERE conrelid='bot_chat_messages'::regclass
          AND conname IN ('bot_message_role_v4','bot_message_status_v4')`);
        assert.equal(checks.rowCount, 2);
        assert.deepEqual((await c.query("SELECT origin,status FROM crm_extraction_jobs")).rows,
          [{ origin: "legacy", status: "completed" }]);
      });
      assert.deepEqual((await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'bot_%' ORDER BY tablename"))
        .rows.map(r => r.tablename), ["bot_automations","bot_chat_messages","bot_chats","bot_decisions","bot_doc_history",
          "bot_item_marks","bot_orchestration_plans","bot_orchestration_steps","bot_permission_audit","bot_policies",
          "bot_profiles","bot_quick_previews","bot_runs","bot_silent_outbox","bot_task_runs","bot_task_seen","bot_task_state","bot_tool_receipts"]);
      t.diagnostic((await db.query("SHOW server_version")).rows[0].server_version);
    });
    await t.test("standalone creates one local admin and authenticates both initial Bot requests", async () => {
      process.env.VELA_STANDALONE = "1";
      process.env.QUOTE_OPEN_ACCESS = "1";
      try {
        const remote = await app.inject({ url: "/api/session", remoteAddress: "192.0.2.10" });
        assert.equal(remote.statusCode, 403);
        assert.equal(remote.headers["set-cookie"], undefined);
        assert.equal((await db.query("SELECT * FROM members")).rowCount, 0);
        const [workspace, me] = await Promise.all([
          fetch(base + "/api/bots/workspace"),
          fetch(base + "/api/bots/me", { headers: { cookie: "trade_kit_session=bad; other=1" } }),
        ]);
        assert.equal(workspace.status, 200);
        assert.equal(me.status, 200);
        const initial = await workspace.json();
        assert.equal(initial.bots.length, 1);
        assert.equal((await me.json()).policy.enabled, false);
        const cookie = workspace.headers.get("set-cookie")!.split(";")[0];
        assert.match(cookie, /^trade_kit_session=[a-f0-9]{64}$/);
        const automation = await fetch(base + "/api/bots/automations/" + initial.automations[0].id, {
          method: "PATCH", headers: { cookie, origin: base, "content-type": "application/json" },
          body: JSON.stringify({ enabled: true, dailyTime: "16:40" }),
        });
        assert.equal(automation.status, 200);
        assert.equal((await automation.json()).nextDueAt.slice(11, 16), "08:40");
        delete process.env.VELA_STANDALONE;
        process.env.QUOTE_STANDALONE = "1";
        const response = await fetch(base + "/api/session", { headers: { cookie } });
        assert.equal(response.headers.get("set-cookie"), null);
        const members = await db.query("SELECT id,name,role FROM members");
        assert.equal(members.rowCount, 1);
        assert.equal(members.rows[0].role, "admin");
        assert.deepEqual(await response.json(), { configured: true, openAccess: false, standalone: true,
          workspaceId, user: members.rows[0] });
        assert.equal((await db.query("SELECT * FROM sessions")).rowCount, 2);
        const forwarded = await fetch(base + "/api/session", { headers: { "x-forwarded-for": "192.0.2.1" } });
        assert.equal(forwarded.status, 403);
        assert.equal(forwarded.headers.get("set-cookie"), null);
      } finally {
        delete process.env.VELA_STANDALONE;
        delete process.env.QUOTE_STANDALONE;
        process.env.QUOTE_OPEN_ACCESS = "0";
        await db.query("DELETE FROM sessions; DELETE FROM bot_profiles; DELETE FROM bot_policies; DELETE FROM members");
      }
    });
    type Headers = Record<string, string>;
    async function call(path: string, headers: Headers, body?: unknown, status = 200, method = body ? "POST" : "GET") {
      const res = await fetch(base + "/api" + path, { method, headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
      const data = res.status === 204 ? null : await res.json();
      if (path.startsWith("/bots")) assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.equal(res.status, status, path + " " + JSON.stringify(data));
      if (status === 503) assert.ok(res.headers.get("retry-after"));
      return { data, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
    }
    await t.test("optional identity hints share verified source checks and degrade semantic mismatches without dropping job", async () => {
      const { snapshot, normalizeResult } = await import("../crm/extraction/extractor.ts");
      const s = snapshot({ customerId: "c", accountId: "a", platform: "whatsapp", threadId: "t" }, [], []);
      const input = { tags: [{ id: "role:importer", label: "进口商" }],
        untrusted: [
          { messageId: "m", direction: "in" as const, text: "Delta Ltd 123 importer" },
          { messageId: "out", direction: "out" as const, text: "Hi Mr. Wang" },
        ] };
      const base = { tagSuggestions: [{ tagId: "role:importer", reason: "自述", quote: "importer", messageId: "m", mediaId: null }],
        profileHints: {}, stageHint: null, followupDraft: null };
      const pointer = { messageId: "m", mediaId: null, quote: "Delta Ltd 123" };
      for (const mode of ["strict", "legacy"] as const) {
        const empty = normalizeResult(s, input, base, mode);
        assert.equal(empty.tierHint, null);
        assert.equal(empty.customerNameHint, null);
        const valid = normalizeResult(s, input, { ...base, tierHint: { ...pointer, tier: "A" },
          customerNameHint: { ...pointer, value: "Delta Ltd" } }, mode);
        assert.equal(valid.tierHint, "A");
        assert.equal(valid.customerNameHint, "Delta Ltd");
        assert.deepEqual(valid.profileHints, {});
        const caseDiff = normalizeResult(s, input, { ...base, customerNameHint: { ...pointer, value: "delta ltd" } }, mode);
        assert.equal(caseDiff.customerNameHint, "delta ltd");
      }
      // Forged/unmatched pointer in strict mode still throws 422.
      assert.throws(() => normalizeResult(s, input, { ...base, customerNameHint: { messageId: "missing", mediaId: null, quote: "Delta", value: "Delta" } }, "strict"));
      // Semantically unqualified schema-valid hints degrade to null while preserving tierHint and tagSuggestions.
      for (const badHint of [
        { ...pointer, value: "123" },
        { ...pointer, value: "Fabricated" },
        { ...pointer, value: "a".repeat(81) },
        { messageId: "out", mediaId: null, quote: "Hi Mr. Wang", value: "Mr. Wang" },
      ]) {
        const strictOut = normalizeResult(s, input, { ...base, tierHint: { ...pointer, tier: "B" }, customerNameHint: badHint }, "strict");
        assert.equal(strictOut.customerNameHint, null);
        assert.equal(strictOut.tierHint, "B");
        assert.equal(strictOut.candidates.length, 1);
        assert.equal(strictOut.evidence?.customerNameHint, null);
        assert.equal(normalizeResult(s, input, { ...base, customerNameHint: badHint }, "legacy").customerNameHint, null);
      }
    });
    const password = "bot-test-password";
    const admin = await call("/setup", {}, { name: "admin", password });
    const privileged = { cookie: admin.cookie, origin: base };
    await call("/members", privileged, { name: "user", password, role: "member" });
    const login = await call("/login", {}, { name: "user", password });
    const user = login.data.user;
    const web = { cookie: login.cookie, origin: base };
    const customer = create({ name: "Buyer", address: "", phone: "", contact: "", email: "", registration: "", note: "" });
    const data = initialWorkspace();
    data.customers = [customer];
    await call("/state", privileged, { baseRevision: 0, data }, 200, "PUT");
    assert.equal((await call("/crm/snapshot", privileged)).data.migrated, true);
    await call("/crm/migrate", privileged, { dryRun: false });
    const accountId = randomUUID();
    await db.query(`INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,'wa','active')`,
      [accountId, workspaceId, user.id]);
    async function thread(peer: string) {
      const threadId = randomUUID();
      await db.query(`INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid) VALUES($1,$2,$3,$4)`,
        [threadId, workspaceId, accountId, peer]);
      await linkCustomer(user, threadId, customer.id);
      return threadId;
    }
    const threadId = await thread("peer");
    const edit = (bodyText: string, peerJid = "peer") => sync(user, { waAccountId: accountId, messages: [{
      peerJid, dir: "in", externalMsgId: peerJid + "-1", bodyText, sentAt: "2026-01-01T00:00:00Z" }] });
    await edit("importer 买家" + "🤝".repeat(1500));
    const messageId = (await db.query("SELECT id FROM chat_messages WHERE thread_id=$1", [threadId])).rows[0].id;
    const getMe = async () => (await call("/bots/me", web)).data;
    const proof = async (fingerprintShort: string) => {
      const { data } = await call("/bots/devices", web, { fingerprintShort });
      return { cookie: web.cookie, "X-Bot-Device-Id": data.device.deviceId, "X-Bot-Device-Token": data.deviceToken };
    };
    const A = await proof("abcdef123456"), B = await proof("abcdef123457");
    const silent = { tagSuggestions: [], profileHints: {}, stageHint: null, followupDraft: null };
    const tag = { tagId: "role:importer", quote: "importer", reason: "客户自述", messageId };
    const valid = { ...silent, tagSuggestions: [tag] };
    const manual = (target?: string, operationId = randomUUID()) => ({ operationId, kind: "crm_daily", threadId: target });
    const claim = async (headers = A, status = 200): Promise<BotClaimResponse> => (await call("/bots/claim", headers, {}, status)).data;
    function lease(claim: BotClaimResponse, headers = A) {
      const root = "/bots/runs/" + claim.runId;
      const h = { ...headers, "X-Bot-Generation": String(claim.generation), "X-Bot-Lease-Token": claim.leaseToken };
      const step = (expectedStep = claim.stepSeq) => ({ expectedStep, operationId: randomUUID() });
      async function context(input = step(), status = 200) {
        const { data } = await call(root + "/extract-context", h, input, status);
        return data;
      }
      const release = (status = 200) => call(root + "/release", h, { reason: "cancelled" }, status);
      async function job() {
        const op = step();
        const ctx = await context(op);
        assert.equal(ctx.status, "ready");
        assert.ok(Buffer.byteLength(JSON.stringify(ctx.payload)) <= 24000);
        assert.ok(Buffer.byteLength(JSON.stringify(ctx)) <= 32000);
        const path = root + "/jobs/" + ctx.jobId;
        await call(path + "/start", h, {});
        const commit = async (result: unknown, status = 200) => (await call(path + "/extract-commit", h,
          { operationId: op.operationId, schemaVersion: ctx.schemaVersion, contextDigest: ctx.contextDigest, result }, status)).data;
        return { ctx, commit };
      }
      return { step, h, root, context, job, release, runId: claim.runId };
    }
    async function run(target?: string) {
      const input = manual(target);
      const { data } = await call("/bots/runs", A, input);
      assert.equal((await call("/bots/runs", A, input)).data.deduplicated, true);
      const active = await claim();
      assert.equal(active.runId, data.run.id);
      return lease(active);
    }
    const finish = async (r: ReturnType<typeof lease>, step = 1) => r.context(r.step(step), 204);
    const records = async () => (await db.query("SELECT count(*)::int n FROM crm_extraction_jobs")).rows[0].n;
    const decide = (id: string, evidenceVersion: string, status: number) => call("/crm/actions", web,
      { commands: [{ kind: "decide_suggestion", status: "rejected", id, evidenceVersion }], opId: randomUUID(), expectedVersions: {} }, status);

    await t.test("binary Bot attachments require a trusted write and cap the streamed file", async () => {
      const upload = (body: Uint8Array<ArrayBuffer>, headers: Headers = {}, name = "价格.csv") =>
        fetch(base + "/api/bots/attachments/parse", {method: "POST", body, headers: {
          ...web, "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(name),
          "x-file-type": "text/csv", ...headers,
        }});
      const bytes = Buffer.from("单价,20");
      assert.equal((await upload(bytes, {cookie: ""})).status, 401);
      assert.equal((await upload(bytes, {origin: "https://example.org"})).status, 403);
      assert.equal((await upload(bytes, {"content-type": "application/json"})).status, 415);
      assert.equal((await upload(bytes, {}, "price.xls")).status, 400);
      assert.equal((await upload(bytes, {}, "bad.pdf")).status, 422);
      const parsed = await upload(bytes);
      assert.equal(parsed.status, 200);
      assert.deepEqual(await parsed.json(), {name: "价格.csv", mimeType: "text/csv", size: bytes.length, textExcerpt: "单价,20"});
      assert.equal((await upload(Buffer.alloc(16 * 1024 * 1024 + 1))).status, 413);
    });

    await t.test("open, anonymous, other owner, no proof, CAS, pause and kill switches", async () => {
      await call("/bots/me", {}, undefined, 401);
      process.env.QUOTE_OPEN_ACCESS = "1";
      await call("/bots/me", web, undefined, 403);
      process.env.QUOTE_OPEN_ACCESS = "0";
      await call("/bots/runs", privileged, manual(threadId), 404);
      await call("/crm/filing", privileged, { scopeMode: "single_thread", threadId }, 403);
      const empty = await call("/bots/runs", privileged, manual(), 403);
      assert.equal(empty.data.error, "当前没有可用的已连接聊天账号，请先在「聊天」页连接账号");
      await call("/bots/claim", web, {}, 403);
      const invalidDevice = await call("/bots/claim", { ...A, "X-Bot-Device-Token": "wrong" }, {}, 403);
      assert.equal(invalidDevice.data.code,"DEVICE_REQUIRED");
      await call("/bots/devices", { cookie: web.cookie }, {}, 403);
      await db.query("UPDATE bot_policies SET attachment_mode='off',approved_accounts='[]' WHERE owner_member_id=$1", [user.id]);
      const daily = (await call("/bots/runs", web, { ...manual(), autoSyncUnbound: true })).data;
      assert.equal(daily.intakeStats.totalThreads, 1);
      await call("/bots/runs/" + daily.run.id + "/cancel", web, {});
      const mine = await getMe();
      assert.equal(mine.policy.attachmentMode, "authorized");
      assert.equal(mine.ownAccounts[0].approved, true);
      assert.deepEqual(mine.policy.approvedAccounts, [{ accountId, aclEpoch: 1 }]);
      assert.ok(!JSON.stringify(mine).includes(A["X-Bot-Device-Token"]));
      assert.ok(!JSON.stringify(mine).includes("tokenHash"));
      const expectedVersion = mine.policy.version;
      const update = { expectedVersion, enabled: true, dailyCap: 160, localTime: "15:45" };
      await call("/bots/me/policy", privileged, { expectedVersion: 1, approvedAccounts: [{ accountId, aclEpoch: 1 }] }, 404, "PATCH");
      const forged = await call("/bots/me/policy", { ...A, "X-Bot-Device-Token": "wrong" }, update, 403, "PATCH");
      assert.equal(forged.data.code, "DEVICE_REQUIRED");
      const saved = (await call("/bots/me/policy", web, update, 200, "PATCH")).data;
      assert.equal(saved.enabled, true);
      assert.equal(saved.dailyCap, update.dailyCap);
      assert.equal(saved.localTime, update.localTime);
      assert.deepEqual((await db.query("SELECT approved_accounts FROM bot_policies WHERE owner_member_id=$1", [user.id])).rows[0].approved_accounts, []);
      await call("/bots/me/policy", web, { expectedVersion: saved.version, enabled: false }, 200, "PATCH");
      await call("/bots/me/policy", A, update, 409, "PATCH");
      await call("/bots/runs", A, { ...manual(), owner: user.id }, 400);
      await call("/bots/claim", A, { input: "长".repeat(800) }, 413);
      for (const flag of ["QUOTE_BOTS_DISABLED","QUOTE_CRM_DISABLED","QUOTE_CRM_EXTRACTION_DISABLED"]) {
        process.env[flag] = "1";
        assert.equal((await getMe()).killSwitch.disabled, true);
        await call("/bots/claim", A, {}, 503);
        process.env[flag] = "0";
      }
    });
    await t.test("one reservation under 20 requests, strict 422, commit retry and shared human decision", async () => {
      await call("/crm/actions", web, { opId: randomUUID(), expectedVersions: {}, commands: [
        { kind: "link_tag", link: { entityType: "customer", entityId: customer.id, tagId: "volume:small",
          source: "manual", acceptance: "confirmed", evidenceVersion: "manual" } },
      ] });
      const r = await run(threadId);
      await call(r.root, privileged, undefined, 404);
      const input = r.step();
      const responses = await Promise.all(Array.from({ length: 20 }, () => r.context(input)));
      const ctx = responses[0];
      assert.equal(ctx.status, "ready");
      assert.equal(new Set(responses.map(v => v.jobId)).size, 1);
      assert.equal(await records(), 1);
      await r.context(r.step(), 409);
      await call("/crm/threads/" + threadId + "/extract", web, { force: true }, 409);
      const path = r.root + "/jobs/" + ctx.jobId;
      await call(path + "/start", privileged, {}, 404);
      await call(path + "/start", r.h, {});
      await call(path + "/start", r.h, {}, 409);
      const commit = async (result: unknown, status = 200) => (await call(path + "/extract-commit", r.h, {
        operationId: input.operationId, contextDigest: ctx.contextDigest, schemaVersion: ctx.schemaVersion, result }, status)).data;
      for (const result of [{ ...valid, unknown: true }, ...[{ quote: "invented" }, { tagId: "missing" }, { extra: 1 },
        { quote: "" }, { mediaId: messageId }].map(value => ({ ...silent, tagSuggestions: [{ ...tag, ...value }] })),
        { ...silent, tierHint: { messageId, quote: "importer", tier: "D" } }, { ...silent, customerNameHint: { value: "Delta", messageId: "missing", quote: "importer" } },
        { ...silent, profileHints: { needs: "unverified" } }, { ...silent, stageHint: { stage: "S2" } },
        { ...silent, followupDraft: { summary: "empty", detail: "", evidence: [] } }]) await commit(result, 422);
      assert.equal((await db.query("SELECT * FROM crm_extraction_watermarks")).rowCount, 0);
      const serverId = randomUUID();
      const legacy = async (version: string) => db.query(`INSERT INTO crm_ai_suggestions(workspace_id,id,entity_type,entity_id,
        tag_id,dedupe_key,evidence_version,evidence_refs,account_id) VALUES($1,$2,'customer',$3,$4,$5,$6,$7,$8)`,
        [workspaceId, serverId, customer.id, "volume:medium", "tag:volume:medium", version,
          JSON.stringify([{ kind: "message", accountId, threadId, messageId, platform: "whatsapp" }]), accountId]);
      const source = { messageId, quote: "importer" };
      const direct = { ...valid, tagSuggestions: [tag, { ...tag, tagId: "volume:medium" }],
        profileHints: { needs: { ...source, value: "进口" }, cityPort: { ...source, value: "马尼拉" } },
        tierHint: { ...source, tier: "A" }, stageHint: { ...source, stage: "S3" },
        followupDraft: { summary: "进口商", detail: "回访", evidence: [source] } };
      const receipt = await commit(direct);
      await legacy(receipt.resultVersion);
      assert.equal(receipt.actionableCount, 1);
      for (const replay of await Promise.all(Array.from({ length: 10 }, () => commit(direct)))) assert.deepEqual(replay, receipt);
      await commit(silent, 409);
      assert.equal((await db.query("SELECT completed_count FROM bot_runs WHERE id=$1", [r.runId])).rows[0].completed_count, 1);
      const updates = "/bots/crm-updates?customerId=" + customer.id + "&limit=10";
      const undo = "/bots/crm-updates/" + ctx.jobId + "/undo";
      const profile = async () => (await db.query("SELECT * FROM crm_profiles WHERE customer_id=$1", [customer.id])).rows[0];
      const primary = async () => (await db.query("SELECT stage FROM crm_opportunities WHERE customer_id=$1 AND is_primary", [customer.id])).rows[0];
      const { manifest } = (await db.query("SELECT manifest FROM crm_extraction_jobs WHERE id=$1", [ctx.jobId])).rows[0];
      assert.equal(manifest.autoApplied, true);
      assert.deepEqual(manifest.aiUndo.addedTagIds, [tag.tagId]);
      assert.equal(manifest.aiUndo.beforeProfilePatch.needs, null);
      assert.equal(manifest.aiUndo.beforeStage, "S1");
      assert.equal((await primary()).stage, "S3");
      assert.equal((await profile()).tier, "A");
      assert.equal((await profile()).needs, "进口");
      assert.equal((await db.query("SELECT status FROM crm_ai_suggestions WHERE source_job_id=$1 AND tag_id=$2",
        [ctx.jobId, tag.tagId])).rows[0].status, "accepted");
      const [update] = (await call(updates, web)).data.items;
      assert.equal(update.jobId, ctx.jobId);
      assert.equal(update.canUndo, true);
      assert.equal(update.summary, "进口商");
      assert.deepEqual((await call(updates, privileged)).data.items, []);
      await call(undo, privileged, {}, 403);
      const review = (await call("/bots/review?limit=1", web)).data;
      assert.equal(review.pendingCount, 2);
      assert.equal(review.groups[0].pendingCount, 2);
      assert.ok(review.nextCursor);
      const page = (await call("/bots/review?cursor=" + review.nextCursor, web)).data;
      assert.equal(page.items.length, 1);
      assert.notEqual(page.items[0].id, review.items[0].id);
      assert.equal(page.nextCursor, null);
      await call("/bots/review?cursor=invalid", web, undefined, 400);
      const local = (await db.query("SELECT id FROM crm_ai_suggestions WHERE source_job_id IS NOT NULL AND status='pending'")).rows[0];
      await decide(local.id, receipt.resultVersion, 200);
      assert.equal((await db.query("SELECT status FROM crm_ai_suggestions WHERE id=$1", [serverId])).rows[0].status, "invalidated");
      await call("/crm/actions", web, { opId: randomUUID(), expectedVersions: {}, commands: [
        { kind: "update_profile", customerId: customer.id, patch: { needs: "人工备注" } },
      ] });
      const versions = (await profile()).version;
      const [firstUndo, retry] = await Promise.all([call(undo, web, {}), call(undo, web, {})]);
      assert.deepEqual(firstUndo.data, retry.data);
      assert.equal(firstUndo.data.version, versions + 1);
      const restored = await profile();
      assert.deepEqual([restored.tier, restored.city_port, restored.needs, restored.latest_summary], [null, null, "人工备注", null]);
      assert.equal((await primary()).stage, "S1");
      assert.equal((await db.query("SELECT 1 FROM crm_events WHERE id=$1", [manifest.aiUndo.summaryEventId])).rowCount, 0);
      assert.deepEqual((await db.query("SELECT tag_id FROM crm_tag_links WHERE entity_id=$1", [customer.id])).rows, [{ tag_id: "volume:small" }]);
      assert.equal((await call(updates, web)).data.items[0].canUndo, false);
      await finish(r);
      const empty = await run();
      const last = empty.step(0);
      await empty.context(last, 204);
      await empty.context(last, 204);
      await empty.context(empty.step(0), 409);
      assert.equal(await records(), 1);
      assert.equal((await call(empty.root, web)).data.state, "skipped_no_change");
    });
    await t.test("late edits, rebind, transfer, media, expiry and old sessions invalidate commits", async () => {
      await edit("importer next");
      const r = await run(threadId);
      const first = await r.job();
      const receipt = await first.commit({ ...valid, tagSuggestions: [{ ...tag, tagId: "volume:medium" }] });
      await finish(r);
      await edit("importer changed");
      const pending = (await db.query("SELECT id FROM crm_ai_suggestions WHERE status='pending'")).rows[0];
      await decide(pending.id, receipt.resultVersion, 409);
      const dirty = async () => (await db.query("SELECT dirty_since,source_rev FROM chat_threads WHERE id=$1", [threadId])).rows[0];
      const initial = await dirty();
      const stale = await run(threadId), current = await stale.job();
      await edit("importer again");
      assert.deepEqual((await dirty()).dirty_since, initial.dirty_since);
      await current.commit(silent, 409);
      await stale.release();
      const bound = await run(threadId), binding = await bound.job();
      await linkCustomer(user, threadId, null);
      await linkCustomer(user, threadId, customer.id);
      await binding.commit(silent, 409);
      await bound.release();
      const moved = await run(threadId), transfer = await moved.job();
      await changeStatus(admin.data.user, accountId, "active", admin.data.user.id);
      await changeStatus(admin.data.user, accountId, "active", user.id);
      assert.equal((await getMe()).ownAccounts[0].approvalStale, false);
      await transfer.commit(silent, 409);
      await moved.release();
      const late = await run(threadId), attachment = await late.job();
      const media = randomUUID(), rev = (await dirty()).source_rev;
      const { writeMediaStream } = await import("../chat/media-store.ts");
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
      const file = await writeMediaStream(Readable.from([png]), { expectedSha256: createHash("sha256").update(png).digest("hex") });
      await db.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,filename,size_bytes,status)
        VALUES($1,$2,$3,$4,'file.png',$5,'pending')`, [media, workspaceId, accountId, messageId, file.sizeBytes]);
      const blocker = await db.connect();
      let upload: Promise<unknown> | undefined;
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT id FROM chat_threads WHERE id=$1 FOR UPDATE", [threadId]);
        upload = saveMedia(user, media, file.sha256, file);
        const waiting = async () => (await db.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE OF t%'`)).rowCount;
        const timeout = Date.now() + 1500;
        while (!await waiting() && Date.now() < timeout) await new Promise(resolve => setTimeout(resolve, 10));
        assert.ok(await waiting(), "upload must wait on the parent thread");
        await blocker.query("SELECT id FROM chat_media WHERE id=$1 FOR UPDATE NOWAIT", [media]);
        const submission = attachment.commit(silent, 409);
        await blocker.query("COMMIT");
        await Promise.all([upload, submission]);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await upload;
      }
      assert.ok(Number((await dirty()).source_rev) > Number(rev));
      await late.release();
      const outdated = await run(threadId), old = await outdated.job();
      const another = await call("/login", {}, { name: "user", password });
      await call(outdated.root + "/renew", { ...outdated.h, cookie: another.cookie }, { stage: "running" }, 409);
      await db.query("UPDATE crm_extraction_jobs SET expires_at=now()-interval '1 second' WHERE id=$1", [old.ctx.jobId]);
      await old.commit(silent, 410);
      await outdated.release();
      const fresh = await run(threadId);
      assert.equal((await (await fresh.job()).commit(silent)).actionableCount, 0);
      assert.equal((await db.query("SELECT id FROM crm_ai_suggestions WHERE status='rejected'")).rowCount, 1);
      await finish(fresh);
    });
    await t.test("disabled vocabulary, invalid source beyond prefix, unknown execution and policy revocation", async () => {
      await edit("importer " + "🤝".repeat(2048));
      const denied = await run(threadId);
      const job = await denied.job();
      await db.query("UPDATE crm_tag_catalog SET disabled=true WHERE id=$1", [tag.tagId]);
      await job.commit(valid, 409);
      await db.query("UPDATE crm_tag_catalog SET disabled=false WHERE id=$1", [tag.tagId]);
      await db.query("UPDATE chat_messages SET body_text=body_text || 'changed' WHERE id=$1", [messageId]);
      await job.commit(valid, 409);
      await db.query("UPDATE bot_runs SET lease_until=now()-interval '1 second' WHERE state='leased'");
      await claim(B, 204);
      assert.equal((await call(denied.root, web)).data.state, "needs_review");
      assert.equal((await db.query("SELECT reason FROM crm_extraction_jobs WHERE id=$1", [job.ctx.jobId])).rows[0].reason, "unknown_execution");
      const manualRun = await run(threadId);
      const context = await manualRun.context();
      const p = (await getMe()).policy;
      await call("/bots/me/policy", web, { expectedVersion: p.version, approvedAccounts: [] }, 200, "PATCH");
      await call(manualRun.root + "/jobs/" + context.jobId + "/start", manualRun.h, {}, 409);
    });
    await t.test("two devices, lease expiry, generation fencing and reservation takeover", async () => {
      await edit("importer takeover");
      const input = manual(threadId);
      await call("/bots/runs", A, input);
      await call("/bots/runs", A, { ...input, threadId: undefined }, 409);
      const choices = await Promise.all([A,B].map(async headers => {
        const res = await fetch(base + "/api/bots/claim", { method: "POST", headers: { ...headers, "Content-Type":"application/json" }, body:"{}" });
        assert.ok([204,200].includes(res.status));
        if (res.status === 200) return { headers, token: await res.json() };
      }));
      const winner = choices.find(v => !!v);
      assert.ok(winner);
      assert.equal(choices.filter(Boolean).length, 1);
      const r = lease(winner.token, winner.headers);
      const ready = await r.context();
      assert.ok(Math.abs(Date.parse(winner.token.leaseUntil) - Date.parse(winner.token.serverNow) - 90000) < 1000);
      await call(r.root + "/renew", r.h, { stage: "preparing" });
      await db.query("UPDATE bot_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE state='leased'");
      const next = winner.headers === A ? B : A;
      const takeover = await claim(next);
      assert.equal(takeover.generation, winner.token.generation + 1);
      await call(r.root + "/renew", r.h, { stage: "running" }, 409);
      await r.release(409);
      await call(r.root + "/jobs/" + ready.jobId + "/extract-commit", r.h, { operationId: randomUUID(), result: silent,
        contextDigest: ready.contextDigest, schemaVersion: ready.schemaVersion }, 409);
      const b = lease(takeover, next);
      const recovered = await b.job();
      await recovered.commit(silent);
      await finish(b, recovered.ctx.stepSeq);
    });
    await t.test("Shanghai slot boundaries, same day recovery, date rollover and no watermark changes", async () => {
      const a = { owner: user.id, user, device: "", proof: "", session: "", generation: 0, lease: "" };
      const at = (time: string) => new Date("2030-06-" + time + ":00+08:00");
      assert.equal(dayKey(at("02T00:00")), "2030-06-02");
      assert.deepEqual(nextDue(at("01T12:00"), "12:00"), at("02T12:00"));
      const schedule = async (time: string) => store.transaction(async c => {
        const p = await policy(c, a);
        await catchUp(c, a, p, at(time));
      });
      const count = async () => (await db.query("SELECT * FROM bot_runs WHERE trigger='scheduled'")).rowCount;
      await db.query("UPDATE bot_policies SET enabled=true,next_due_at=$1 WHERE owner_member_id=$2", [at("01T12:00"),user.id]);
      await schedule("01T11:59");
      assert.equal(await count(), 0);
      await schedule("01T12:00");
      await schedule("01T14:30");
      assert.equal(await count(), 1);
      await db.query("UPDATE bot_policies SET local_time='15:00',next_due_at=$1 WHERE owner_member_id=$2", [at("01T15:00"),user.id]);
      await schedule("01T15:01");
      assert.equal(await count(), 1);
      const marks = async () => (await db.query("SELECT * FROM crm_extraction_watermarks")).rows;
      const before = await marks();
      await schedule("02T09:00");
      assert.equal((await db.query("SELECT state FROM bot_runs WHERE trigger='scheduled'")).rows[0].state, "expired");
      assert.deepEqual(await marks(), before);
      await db.query("UPDATE bot_policies SET next_due_at=clock_timestamp()-interval '1 day' WHERE owner_member_id=$1", [user.id]);
      assert.ok((await getMe()).missedSlotNotice);
      await call("/bots/me/policy", web, { expectedVersion: (await getMe()).policy.version, enabled: false }, 200, "PATCH");
    });
    await t.test("15 + 1 dirty threads stay visible across batches and quota gates are shared", async () => {
      await db.query("UPDATE chat_threads SET dirty_since=NULL");
      for (let i = 0; i < 16; i++) {
        await thread("peer" + i);
        await edit("new", "peer" + i);
      }
      const batch = await run();
      for (let i = 0; i < 15; i++) {
        const input = batch.step(i);
        const ctx = await batch.context(input);
        const path = batch.root + "/jobs/" + ctx.jobId;
        await call(path + "/start", batch.h, {});
        await call(path + "/extract-commit", batch.h, { result: silent, operationId: input.operationId,
          schemaVersion: ctx.schemaVersion, contextDigest: ctx.contextDigest });
      }
      await finish(batch, 15);
      assert.equal((await db.query("SELECT id FROM chat_threads WHERE dirty_since IS NOT NULL")).rowCount, 1);
      assert.equal((await call(batch.root, web)).data.remainingCount, 1);
      const next = await run();
      process.env.QUOTE_CRM_EXTRACTION_DAILY_LIMIT = "0";
      assert.equal((await next.context()).reason, "quota_exhausted");
      process.env.QUOTE_CRM_EXTRACTION_DAILY_LIMIT = "200";
      await next.release();
      const last = await run();
      await (await last.job()).commit(silent);
      await finish(last);
      assert.equal((await db.query("SELECT id FROM chat_threads WHERE dirty_since IS NOT NULL")).rowCount, 0);
    });
    await t.test("first enable is future-only, scheduled claims share one daily cap and revoke stops renewal", async () => {
      const p = (await getMe()).policy;
      const { data } = await call("/bots/me/policy", web, { expectedVersion: p.version, enabled: true, dailyCap: 1 }, 200, "PATCH");
      assert.ok(Date.parse(data.nextDueAt) > Date.now());
      await claim(A, 204);
      await edit("scheduled-1", "peer1");
      await edit("scheduled-2", "peer2");
      const today = dayKey(new Date());
      await db.query(`UPDATE bot_policies SET next_due_at=clock_timestamp() WHERE owner_member_id=$1`, [user.id]);
      await db.query(`DELETE FROM bot_runs WHERE owner_member_id=$1 AND trigger='scheduled' AND slot_key=$2 AND state='cancelled'`,
        [user.id, "daily/" + today]);
      const daily = await claim(A);
      assert.equal(daily.slotKey, "daily/" + today);
      const auto = lease(daily);
      await (await auto.job()).commit(silent);
      assert.equal((await auto.context(auto.step(1))).reason, "quota_exhausted");
      await finish(auto, 2);
      assert.equal((await getMe()).quota.personalAutoUsed, 1);
      assert.equal((await call(auto.root, web)).data.state, "needs_review");
      const active = await run();
      await call("/bots/devices/" + A["X-Bot-Device-Id"], web, {}, 200, "DELETE");
      await call(active.root + "/renew", active.h, { stage: "preparing" }, 403);
      assert.equal((await call(active.root, web)).data.state, "cancelled");
      await claim(A, 403);
    });
    await t.test("policy compatibility fields reflect active accounts and reject transferred or foreign IDs", async () => {
      const C = await proof("abcdef123458");
      const acc1 = randomUUID(), acc2 = randomUUID(), foreign = randomUUID();
      await db.query(`INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES
        ($1,$4,$5,'wa-ghost-1','active'),($2,$4,$5,'wa-ghost-2','active'),($3,$4,$6,'wa-foreign','active')`,
        [acc1, acc2, foreign, workspaceId, user.id, admin.data.user.id]);
      const { createPgFilingRepository } = await import("../crm/filing-engine.ts");
      const me0 = await getMe();
      const acc0Epoch = me0.ownAccounts.find((a: { id: string; aclEpoch: number }) => a.id === accountId).aclEpoch;
      await call("/bots/me/policy", C, {
        expectedVersion: me0.policy.version,
        approvedAccounts: [{ accountId, aclEpoch: acc0Epoch }, { accountId: acc1, aclEpoch: 1 }],
        desktopConfirmed: true,
      }, 200, "PATCH");
      const request = { scopeMode: "authorized_accounts", accountIds: [acc1], opId: randomUUID() };
      await call("/crm/filing", web, request);
      await store.transaction(async c => {
        const repo = createPgFilingRepository(c);
        const selected = (await repo.listAccounts()).filter(row => row.accountId === acc1);
        await changeStatus(admin.data.user, acc1, "active", admin.data.user.id);
        await assert.rejects(repo.lockAccounts(selected), { status: 409 });
      });
      await call("/crm/filing", web, request, 409);
      const meAfterTransfer = await getMe();
      assert.equal(meAfterTransfer.ownAccounts.some((a: { id: string }) => a.id === acc1), false);
      await call("/bots/me/policy", C, {
        expectedVersion: meAfterTransfer.policy.version,
        approvedAccounts: [{ accountId, aclEpoch: acc0Epoch }, { accountId: foreign, aclEpoch: 1 }],
        desktopConfirmed: true,
      }, 404, "PATCH");
      await call("/bots/me/policy", C, {
        expectedVersion: meAfterTransfer.policy.version,
        approvedAccounts: [{ accountId: acc1, aclEpoch: 1 }],
      }, 404, "PATCH");
      assert.deepEqual(meAfterTransfer.policy.approvedAccounts.map((a: { accountId: string }) => a.accountId).sort(), [accountId, acc2].sort());
      await changeStatus(admin.data.user, acc2, "active", admin.data.user.id);
      const saved = (await call("/bots/me/policy", web, {
        expectedVersion: meAfterTransfer.policy.version, approvedAccounts: [],
      }, 200, "PATCH")).data;
      assert.deepEqual(saved.approvedAccounts, [{ accountId, aclEpoch: acc0Epoch }]);
      await call("/bots/devices/" + C["X-Bot-Device-Id"], web, {}, 200, "DELETE");
    });
    await t.test("disabled customer thread and failed preparation back off without poisoning later valid threads (BLOCKER-2)", async () => {
      const D = await proof("abcdef123459");
      await db.query("UPDATE chat_threads SET dirty_since=NULL,retry_at=NULL");
      const disabledCustomer = create({ name: "DisabledBuyer", address: "", phone: "", contact: "", email: "", registration: "", note: "" });
      const currentState = (await call("/state", privileged)).data;
      const nextData = structuredClone(currentState.data);
      nextData.customers = [...(nextData.customers ?? []), disabledCustomer];
      const saved1 = (await call("/state", privileged, { baseRevision: currentState.revision, data: nextData }, 200, "PUT")).data;
      const poisonThread = randomUUID();
      await db.query(`INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid) VALUES($1,$2,$3,'peer-poison')`,
        [poisonThread, workspaceId, accountId]);
      await linkCustomer(user, poisonThread, disabledCustomer.id);
      await edit("poison text", "peer-poison");
      const validThread = await thread("peer-healthy");
      await edit("healthy importer text", "peer-healthy");
      // Make poisonThread older so it sorts first by (dirty_since, id), then disable its customer.
      await db.query("UPDATE chat_threads SET dirty_since=now()-interval '10 minutes' WHERE id=$1", [poisonThread]);
      const disabledData = structuredClone(saved1.data);
      disabledData.customers = disabledData.customers.map((c: { id: string; disabled?: boolean }) =>
        c.id === disabledCustomer.id ? { ...c, disabled: true } : c);
      await call("/state", privileged, { baseRevision: saved1.revision, data: disabledData }, 200, "PUT");

      // Run batch without target thread: disabled customer thread must NOT cause 409; validThread must complete.
      await call("/bots/runs", D, manual());
      const c1 = await claim(D);
      const r1 = lease(c1, D);
      const op1 = r1.step(0);
      const ctx1 = await r1.context(op1);
      assert.equal(ctx1.status, "ready");
      assert.equal(ctx1.threadId, validThread);
      await call(r1.root + "/jobs/" + ctx1.jobId + "/start", r1.h, {});
      await call(r1.root + "/jobs/" + ctx1.jobId + "/extract-commit", r1.h, {
        result: silent, operationId: op1.operationId, schemaVersion: ctx1.schemaVersion, contextDigest: ctx1.contextDigest,
      });
      await r1.context(r1.step(1), 204);
      assert.equal((await call(r1.root, web)).data.state, "completed");
      assert.equal((await call(r1.root, web)).data.completedCount, 1);

      // Real preparation failure (missing media blob -> parseLocalDocuments 503) must set retry_at on failThread
      // so the next claim advances past failThread and commits okThread instead of poisoning the batch.
      const failThread = await thread("peer-prep-fail");
      await edit("prep fail text", "peer-prep-fail");
      const okThread = await thread("peer-prep-ok");
      await edit("prep ok text", "peer-prep-ok");
      await db.query("UPDATE chat_threads SET dirty_since=now()-interval '5 minutes' WHERE id=$1", [failThread]);
      const failMsgId = (await db.query("SELECT id FROM chat_messages WHERE thread_id=$1", [failThread])).rows[0].id;
      await db.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,sha256,detected_mime,filename,size_bytes,status)
        VALUES($1,$2,$3,$4,$5,'application/pdf','missing.pdf',128,'uploaded')`,
        [randomUUID(), workspaceId, accountId, failMsgId, "a".repeat(64)]);
      await call("/bots/runs", D, manual());
      const c2 = await claim(D);
      const r2 = lease(c2, D);
      // First thread fails preparation with 503 and sets retry_at backoff.
      await r2.context(r2.step(0), 503);
      const failRetry = (await db.query("SELECT retry_at FROM chat_threads WHERE id=$1", [failThread])).rows[0].retry_at;
      assert.ok(failRetry && Date.parse(failRetry) > Date.now(), "failed preparation must set retry_at backoff");
      await call(r2.root + "/release", r2.h, { reason: "retry_later" }, 200);
      await db.query("UPDATE bot_runs SET next_attempt_at=clock_timestamp() WHERE id=$1", [c2.runId]);
      // Next claim picks up at stepSeq=1 and processes okThread cleanly.
      const c3 = await claim(D);
      assert.equal(c3.runId, c2.runId);
      assert.equal(c3.stepSeq, 1);
      const r3 = lease(c3, D);
      const op3 = r3.step(1);
      const ctx3 = await r3.context(op3);
      assert.equal(ctx3.status, "ready");
      assert.equal(ctx3.threadId, okThread);
      await call(r3.root + "/jobs/" + ctx3.jobId + "/start", r3.h, {});
      await call(r3.root + "/jobs/" + ctx3.jobId + "/extract-commit", r3.h, {
        result: silent, operationId: op3.operationId, schemaVersion: ctx3.schemaVersion, contextDigest: ctx3.contextDigest,
      });
      await r3.context(r3.step(2), 204);
      assert.equal((await call(r3.root, web)).data.state, "completed");
      assert.equal((await call(r3.root, web)).data.completedCount, 1);
      const legacy = await call("/bots/me/policy", web, { expectedVersion: (await getMe()).policy.version, attachmentMode: "off" }, 200, "PATCH");
      assert.equal(legacy.data.attachmentMode, "authorized");
      await call("/bots/devices/" + D["X-Bot-Device-Id"], web, {}, 200, "DELETE");
    });

    await t.test("CRM automation respects its Bot's account list, disabled modules and pause", async () => {
      const { bots, automations } = (await call("/bots/workspace", web)).data;
      const bot = bots[0], automationId = automations[0].id, other = randomUUID();
      await db.query("INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,'crm-other','active')",
        [other, workspaceId, user.id]);
      const scoped = { ...bot.coreGrants, allowAllAccounts: false, accountIds: [other] };
      const configure = (grants: object, paused = false) =>
        db.query("UPDATE bot_profiles SET core_grants=$2,paused=$3 WHERE id=$1", [bot.id, grants, paused]);
      const launch = (status = 200, extra = {}) => call("/bots/runs", web,
        { ...manual(), automationId, autoSyncUnbound: true, ...extra }, status);
      await edit("CRM scope check");
      try {
        await configure(scoped);
        const limited = (await launch()).data;
        assert.equal(limited.intakeStats.totalThreads, 0);
        await finish(lease(await claim(B), B), 0);
        await launch(403, { threadId });
        await launch(403, { scopeMode: "authorized_accounts", accountIds: [accountId] });
        await launch(403, { scopeMode: "selected_threads", threadIds: [threadId] });
        await configure({ ...bot.coreGrants, enabled: false });
        await launch(403);
        await configure({ ...bot.coreGrants, modules: { ...bot.coreGrants.modules, crm: false } });
        await launch(403);
        await configure(bot.coreGrants, true);
        await launch(403);
        await launch(403, { automationId: undefined });
        await configure(bot.coreGrants);
        await launch();
        const queued = lease(await claim(B), B);
        await configure(scoped);
        assert.deepEqual((await call(queued.root + "/extract-context-batch", queued.h, { ...queued.step(), maxItems: 8 })).data, { status: "done" });
        await configure(bot.coreGrants);
        await launch();
        const full = lease(await claim(B), B);
        assert.equal((await full.context()).accountId, accountId);
        await full.release();
      } finally {
        await configure(bot.coreGrants);
        await changeStatus(admin.data.user, other, "disabled", user.id);
      }
    });

    await t.test("WhatsApp intake, binding epochs, home result card, owner-scoped read receipt and retry", async () => {
      const E = await proof("abcdef12345a");
      const aid = randomUUID();
      await db.query("INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,'wa-intake','active')",
        [aid, workspaceId, user.id]);
      await changeStatus(admin.data.user, accountId, "disabled", user.id);
      const inactive = (await getMe()).ownAccounts.find((row: { id: string }) => row.id === accountId);
      assert.equal(inactive.approved, false);
      assert.equal(inactive.approvalStale, false);
      const ws = async () => (await call("/bots/workspace", web)).data;
      const { bots, chats, automations } = await ws();
      const automationId = automations[0].id;
      const chat = "/bots/chats/" + chats[0].id;
      const settings = { agent: "glm", model: "glm-4.7", effort: "xhigh", permissionMode: "plan", thinkingEnabled: false,
        autoSyncUnbound: true, notifications: { muted: false, onFinish: true, onNeedYou: true },
        lookAround: { on: true, every: "2h", weekdaysOnly: true, focus: "需求" }, tidyUp: { on: false, every: "night", at: "21:00" } };
      const profile = "/bots/profiles/" + bots[0].id;
      await call(profile, web, settings, 200, "PATCH");
      await call(profile, web, { agent: "unknown" }, 400, "PATCH");
      const updated = (await ws()).bots[0];
      for (const [key, value] of Object.entries(settings)) assert.deepEqual(updated[key], value);
      const file = { name: "a.pdf", mimeType: "application/pdf", size: 10, parseNotice: "第 1 页已转图片" };
      const msg = (await call(chat + "/messages", web, { role: "user", content: "摘要",
        attachments: [{ ...file, path: "private", textExcerpt: "private", pageImages: [{dataUrl: "private"}] }] })).data.message;
      assert.deepEqual(msg.attachments, [file]);
      const existing = (await call("/state", privileged)).data;
      existing.data.customers[0].phone = "+86 138-0000-1111";
      await call("/state", privileged, { baseRevision: existing.revision, data: existing.data }, 200, "PUT");
      await sync(user, { waAccountId: aid, messages: ["match", "new", "repair", "group", "list@broadcast"].map(peerJid =>
        ({ peerJid, dir: "in", externalMsgId: "msg-" + peerJid, bodyText: "Manila importer Delta Ltd", sentAt: "2026-01-01T00:00:00Z" })) });
      await db.query(`UPDATE chat_threads SET peer_phone=CASE peer_jid WHEN 'match' THEN '8613800001111' ELSE '+1 2223334444' END,
        peer_name='',is_group=peer_jid='group',customer_id=CASE WHEN peer_jid='repair' THEN $2 END WHERE wa_account_id=$1`, [aid, customer.id]);
      await db.query("UPDATE chat_threads SET dirty_since=NULL WHERE wa_account_id=$1", [aid]);
      const input = { ...manual(), autoSyncUnbound: true, automationId };
      await call("/bots/runs", E, { ...input, automationId: randomUUID() }, 404);
      const created = (await call("/bots/runs", E, input)).data;
      assert.deepEqual(created.intakeStats, { totalThreads: 3, matchedCustomers: 1, createdCustomers: 1 });
      const replay = (await call("/bots/runs", E, input)).data;
      assert.equal(replay.deduplicated, true);
      assert.deepEqual(replay.intakeStats, created.intakeStats);
      assert.equal((await ws()).automations[0].activeRunId, created.run.id);
      const saved = (await call("/state", privileged)).data;
      assert.equal(saved.revision, existing.revision + 2);
      const buyer = saved.data.customers.at(-1);
      assert.equal(buyer.contact, "");
      assert.equal(buyer.phone, "+1 2223334444");
      const profileOf = async () => (await db.query("SELECT * FROM crm_profiles WHERE customer_id=$1", [buyer.id])).rows[0];
      const primary = async () => (await db.query("SELECT * FROM crm_opportunities WHERE customer_id=$1 AND is_primary", [buyer.id])).rows[0];
      assert.equal((await profileOf()).owner, user.name);
      assert.equal((await primary()).stage, "S1");
      assert.equal((await primary()).title, buyer.name);
      assert.equal((await db.query("SELECT 1 FROM crm_profiles WHERE customer_id=$1", [buyer.id])).rowCount, 1);
      const rows = (await db.query("SELECT * FROM chat_threads WHERE wa_account_id=$1", [aid])).rows;
      for (const row of rows) {
        if (row.is_group || row.peer_jid.endsWith("@broadcast")) assert.equal(row.customer_id, null);
        else {
          assert.equal(row.customer_id, row.peer_jid === "new" ? buyer.id : customer.id);
          assert.ok(row.dirty_since && Number(row.binding_epoch) === 2 && Number(row.source_rev) > 0);
        }
      }
      const cards = async () => (await call(chat + "/messages", web)).data.messages
        .filter((m: { automationResult?: { runId: string } }) => m.automationResult?.runId === created.run.id);
      const batch = lease(await claim(E), E);
      assert.equal((await cards())[0].status, "running");
      for (let n = 0; n < 3; n++) {
        const op = batch.step(n);
        const ctx = await batch.context(op);
        const path = batch.root + "/jobs/" + ctx.jobId;
        await call(path + "/start", batch.h, {});
        const source = { messageId: ctx.payload.untrusted[0].messageId, quote: "Manila importer Delta Ltd" };
        const result = ctx.customerId === buyer.id ? {
          tagSuggestions: [{ ...tag, ...source }, { ...tag, ...source, tagId: "volume:large" }],
          profileHints: { cityPort: { ...source, value: "Manila" }, needs: { ...source, value: "进口" },
            nextAction: { ...source, value: "回访" }, nextFollowup: { ...source, value: "2027-01-01" },
            cycle: { ...source, value: "每月" } },
          tierHint: { ...source, tier: "A" }, customerNameHint: { ...source, value: "Delta Ltd" },
          stageHint: { ...source, stage: "S3" }, followupDraft: { summary: "进口商", detail: "马尼拉", evidence: [source] },
        } : { ...silent, profileHints: { cityPort: { ...source, value: "Manila" } } };
        const submit = { result, operationId: op.operationId, schemaVersion: ctx.schemaVersion, contextDigest: ctx.contextDigest };
        const receipt = (await call(path + "/extract-commit", batch.h, submit)).data;
        assert.equal(receipt.actionableCount, 0);
        assert.deepEqual((await call(path + "/extract-commit", batch.h, submit)).data, receipt);
      }
      await finish(batch, 3);
      const renamed = (await call("/state", privileged)).data.data.customers.at(-1);
      assert.equal(renamed.name, "Delta Ltd");
      assert.equal(renamed.phone, buyer.phone);
      assert.equal(renamed.version, buyer.version + 1);
      const p = await profileOf(), opp = await primary();
      assert.deepEqual([p.tier, p.city_port, p.needs, p.cycle, p.next_action, p.next_followup, p.latest_summary, p.version],
        ["A", "Manila", "进口", "每月", "回访", "2027-01-01", "进口商", 2]);
      assert.deepEqual([opp.title, opp.stage, opp.version], ["Delta Ltd", "S3", 2]);
      assert.equal((await db.query("SELECT city_port FROM crm_profiles WHERE customer_id=$1", [customer.id])).rows[0].city_port, "Manila");
      assert.equal((await db.query(`SELECT 1 FROM crm_tag_links WHERE entity_id=$1 AND source='ai' AND acceptance='confirmed'`,
        [buyer.id])).rowCount, 2);
      const summaries = (await call("/crm/customers/" + buyer.id + "/timeline", web)).data.events;
      assert.equal(summaries.length, 1);
      assert.deepEqual([summaries[0].kind, summaries[0].summary, summaries[0].detail, summaries[0].visibility, summaries[0].evidenceRefs],
        ["chat_summary", "进口商", "马尼拉", "workspace_shared", []]);
      const reviewItems = async () => (await call("/bots/review", web)).data.items.filter((v: { customerId: string }) => v.customerId === buyer.id);
      assert.deepEqual(await reviewItems(), []);
      assert.equal((await ws()).automations[0].running, false);
      const done = await cards();
      assert.equal(done.length, 1);
      assert.equal(done[0].role, "automation_result");
      assert.equal(done[0].automationResult.outcome, "finished");
      assert.equal(done[0].automationResult.stats.extractedThreads, 3);
      const mark = { messageIds: [done[0].id], readWith: msg.id };
      await call(chat + "/mark-automation-read", privileged, mark, 404);
      await call(chat + "/mark-automation-read", web, mark);
      await call(chat + "/mark-automation-read", web, { ...mark, readWith: "retry" });
      assert.equal((await cards())[0].automationResult.readWith, msg.id);
      await call("/bots/runs", E, { ...manual(), autoSyncUnbound: true });
      await finish(lease(await claim(E), E), 0);
      const last = (await call(chat + "/messages", web)).data.messages.at(-1);
      assert.equal(last.automationResult.outcome, "skipped");
      assert.match(last.content, /3 条单聊/);

      await call("/crm/actions", web, { opId: randomUUID(), expectedVersions: {}, commands: [
        { kind: "update_profile", customerId: buyer.id, patch: { owner: "Alice", tier: "B", cityPort: "Cebu" } },
        { kind: "link_tag", link: { entityType: "customer", entityId: buyer.id, tagId: "volume:small",
          source: "manual", acceptance: "confirmed", evidenceVersion: "manual" } },
      ] });
      await sync(user, { waAccountId: aid, messages: [{ peerJid: "new", dir: "in", externalMsgId: "more",
        bodyText: "Manila", sentAt: "2026-01-02T00:00:00Z" }] });
      await call("/bots/runs", E, manual(rows.find(r => r.peer_jid === "new").id));
      const again = lease(await claim(E), E);
      const { ctx, commit } = await again.job();
      const proofRef = { messageId: ctx.payload.untrusted[0].messageId, quote: "Manila" };
      const receipt = await commit({ ...silent, tagSuggestions: [{ ...tag, ...proofRef, tagId: "volume:medium" }],
        tierHint: { ...proofRef, tier: "C" }, profileHints: { cityPort: { ...proofRef, value: "Manila" },
          cycle: { ...proofRef, value: "每周" } },
        stageHint: { ...proofRef, stage: "S5" } });
      assert.equal(receipt.actionableCount, 1);
      await finish(again);
      const preserved = await profileOf();
      assert.deepEqual([preserved.owner, preserved.tier, preserved.city_port, (await primary()).stage], ["Alice", "B", "Cebu", "S3"]);
      assert.equal((await db.query("SELECT source FROM crm_tag_links WHERE entity_id=$1 AND tag_id='volume:small'",
        [buyer.id])).rows[0].source, "manual");
      assert.deepEqual((await reviewItems()).map((v: {kind: string}) => v.kind), ["tag_suggestion"]);
      assert.equal(preserved.cycle, "每周");
      const [mostRecent, initialUpdate] = (await call("/bots/crm-updates?customerId=" + buyer.id, web)).data.items;
      assert.equal(initialUpdate.canUndo, false);
      await call("/bots/crm-updates/" + initialUpdate.jobId + "/undo", web, {}, 409);
      await call("/bots/crm-updates/" + mostRecent.jobId + "/undo", web, {});
      assert.equal((await profileOf()).cycle, "每月");
      await call("/bots/crm-updates/" + initialUpdate.jobId + "/undo", web, {});
      const reverted = await profileOf();
      assert.deepEqual([reverted.owner, reverted.tier, reverted.city_port, reverted.cycle], ["Alice", "B", "Cebu", null]);
      assert.equal((await primary()).title, buyer.name);
      assert.equal((await call("/state", web)).data.data.customers.at(-1).name, buyer.name);
      assert.deepEqual((await db.query("SELECT tag_id FROM crm_tag_links WHERE entity_id=$1", [buyer.id])).rows,
        [{ tag_id: "volume:small" }]);

      await sync(user, { waAccountId: aid, messages: [{ peerJid: "scheduled-intake", dir: "in",
        externalMsgId: "scheduled-intake", bodyText: "importer", sentAt: "2026-01-01T00:00:00Z" }] });
      await db.query(`UPDATE chat_threads SET peer_phone='+86 13911112222'
        WHERE wa_account_id=$1 AND peer_jid='scheduled-intake'`, [aid]);
      const bound = async () => (await db.query(`SELECT customer_id FROM chat_threads
        WHERE wa_account_id=$1 AND peer_jid='scheduled-intake'`, [aid])).rows[0].customer_id;
      const legacy = await call("/bots/runs", E, manual());
      assert.equal(legacy.data.intakeStats, undefined);
      assert.equal(await bound(), null);
      await finish(lease(await claim(E), E), 0);
      const schedule = async () => {
        const slot = "daily/" + dayKey(new Date());
        // Keep earlier receipts, freeing today's unique slot in this isolated fixture.
        await db.query(`UPDATE bot_runs SET slot_key='fixture/'||id WHERE workspace_id=$1 AND owner_member_id=$2
          AND slot_key=$3 AND state NOT IN ('leased','retry_wait','waiting_device')`, [workspaceId, user.id, slot]);
        await db.query(`UPDATE bot_policies SET enabled=true,next_due_at=clock_timestamp()
          WHERE workspace_id=$1 AND owner_member_id=$2 AND kind='crm_daily'`, [workspaceId, user.id]);
        const claim = (await call("/bots/claim", E, { autoSyncUnbound: true })).data;
        assert.equal(claim.slotKey, slot);
        return lease(claim, E);
      };
      await call(profile, web, { autoSyncUnbound: false }, 200, "PATCH");
      await finish(await schedule(), 0);
      assert.equal(await bound(), null);
      await call(profile, web, { autoSyncUnbound: true, paused: true }, 200, "PATCH");
      await finish(await schedule(), 0);
      assert.equal(await bound(), null);
      await call(profile, web, { paused: false }, 200, "PATCH");
      const blocker = await db.connect();
      await blocker.query("BEGIN");
      const held = (await blocker.query(`SELECT pg_backend_pid() AS pid FROM chat_threads
        WHERE wa_account_id=$1 AND peer_jid='scheduled-intake' FOR UPDATE`, [aid])).rows[0];
      const pendingClaim = schedule();
      try {
        const deadline = Date.now() + 2000;
        let blocked = false;
        while (!blocked && Date.now() < deadline) {
          blocked = !!(await db.query("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",
            [held.pid])).rowCount;
          if (!blocked) await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.ok(blocked);
        const locked = await blocker.query(`SELECT 1 FROM bot_policies WHERE owner_member_id=$1 AND kind='crm_daily'
          FOR UPDATE NOWAIT`, [user.id]);
        assert.equal(locked.rowCount,1);
        assert.equal((await blocker.query("SELECT 1 FROM bot_runs WHERE owner_member_id=$1 AND state='leased'",[user.id])).rowCount,1);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
      const scheduled = await pendingClaim;
      assert.ok(await bound());
      assert.equal((await call(chat + "/messages", web)).data.messages.at(-1).automationResult.trigger, "schedule");
      await scheduled.release();
      assert.equal((await ws()).automations[0].running, false);

      // Simulate a v4 card with an existing binding, duplicated phone, missing primary and blank owner.
      const oldId = await bound();
      const previous = (await call("/state", privileged)).data;
      const oldCard = previous.data.customers.find((c: {id: string}) => c.id === oldId);
      oldCard.contact = oldCard.phone;
      await call("/state", privileged, { baseRevision: previous.revision, data: previous.data }, 200, "PUT");
      await db.query("UPDATE crm_profiles SET owner='' WHERE customer_id=$1", [oldId]);
      await db.query("DELETE FROM crm_opportunities WHERE customer_id=$1", [oldId]);

      // BLOCKER-1 & NIT-1 regressions: phone normalization (0086 / local 11-digit), findSameName, empty peer_phone,
      // non-WhatsApp account exclusion, empty-text no_valid_messages idempotency, and 5000 customer cap + validateData.
      const zaloId = randomUUID();
      await db.query("INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,'zalo:acc-1','active')",
        [zaloId, workspaceId, user.id]);
      await sync(user, { waAccountId: zaloId, messages: [{ peerJid: "zalo:peer-1", dir: "in",
        externalMsgId: "zalo-msg-1", bodyText: "hello zalo", sentAt: "2026-01-01T00:00:00Z" }] });
      await db.query("UPDATE chat_threads SET peer_phone='+84 901234567',peer_name='Zalo Buyer' WHERE wa_account_id=$1", [zaloId]);
      await sync(user, { waAccountId: aid, messages: [
        { peerJid: "match-0086", dir: "in", externalMsgId: "m-0086", bodyText: "hi", sentAt: "2026-01-01T00:00:00Z" },
        { peerJid: "match-local", dir: "in", externalMsgId: "m-local", bodyText: "hi", sentAt: "2026-01-01T00:00:00Z" },
        { peerJid: "same-name", dir: "in", externalMsgId: "m-same", bodyText: "hi", sentAt: "2026-01-01T00:00:00Z" },
        { peerJid: "no-phone@lid", dir: "in", externalMsgId: "m-nophone", bodyText: "hi", sentAt: "2026-01-01T00:00:00Z" },
        { peerJid: "empty-bound", dir: "in", externalMsgId: "m-empty", bodyText: "   ", sentAt: "2026-01-01T00:00:00Z" },
      ] });
      await db.query(`UPDATE chat_threads SET
        peer_phone=CASE peer_jid WHEN 'match-0086' THEN '0086 138 0000 1111' WHEN 'match-local' THEN '138 0000 1111'
          WHEN 'same-name' THEN '+44 7700900111' ELSE '' END,
        peer_name=CASE peer_jid WHEN 'same-name' THEN $2 ELSE peer_jid END,
        customer_id=CASE WHEN peer_jid='empty-bound' THEN $3 ELSE customer_id END
        WHERE wa_account_id=$1 AND peer_jid IN ('match-0086','match-local','same-name','no-phone@lid','empty-bound')`,
        [aid, customer.name, customer.id]);
      await db.query("UPDATE chat_threads SET dirty_since=NULL WHERE wa_account_id=$1 AND peer_jid='empty-bound'", [aid]);
      const beforeCount = (await call("/state", privileged)).data.data.customers.length;
      const intakeCheck = (await call("/bots/runs", E, { ...manual(), autoSyncUnbound: true })).data;
      assert.equal(intakeCheck.intakeStats.createdCustomers, 1);
      const repaired = (await db.query(`SELECT p.owner,o.stage FROM crm_profiles p JOIN crm_opportunities o
        USING(workspace_id,customer_id) WHERE p.customer_id=$1 AND o.is_primary`, [oldId])).rows;
      assert.deepEqual(repaired, [{ owner: user.name, stage: "S1" }]);
      assert.equal((await profileOf()).owner, "Alice");
      assert.equal(intakeCheck.intakeStats.matchedCustomers, 3);
      const afterState = (await call("/state", privileged)).data;
      assert.equal(afterState.data.customers.length, beforeCount + 1);
      const checkRows = new Map((await db.query(`SELECT peer_jid,customer_id,dirty_since FROM chat_threads
        WHERE wa_account_id IN ($1,$2) AND peer_jid IN ('zalo:peer-1','match-0086','match-local','same-name','no-phone@lid','empty-bound')`,
        [aid, zaloId])).rows.map(r => [r.peer_jid, r]));
      assert.ok(checkRows.get("zalo:peer-1")?.customer_id);
      assert.equal(checkRows.get("no-phone@lid")?.customer_id, null);
      assert.equal(checkRows.get("match-0086")?.customer_id, customer.id);
      assert.equal(checkRows.get("match-local")?.customer_id, customer.id);
      assert.equal(checkRows.get("same-name")?.customer_id, customer.id);
      assert.equal(checkRows.get("empty-bound")?.dirty_since, null);
      await db.query("UPDATE chat_threads SET dirty_since=NULL WHERE wa_account_id IN ($1,$2)", [aid, zaloId]);
      await finish(lease(await claim(E), E), 0);

      // 5000 customer cap guard: never exceeds validateData's 5000 limit and keeps workspace saveable.
      const stCap = (await call("/state", privileged)).data;
      const padCount = 5000 - stCap.data.customers.length;
      const padded = [...stCap.data.customers, ...Array.from({ length: padCount }, (_, i) =>
        create({ name: "Cap Customer " + i, address: "", contact: "", phone: "", registration: "", email: "", note: "" }))];
      await db.query("UPDATE workspace_state SET data=jsonb_set(data,'{customers}',$2::jsonb),revision=revision+1 WHERE workspace_id=$1",
        [workspaceId, JSON.stringify(padded)]);
      await sync(user, { waAccountId: aid, messages: [{ peerJid: "over-cap", dir: "in",
        externalMsgId: "m-over-cap", bodyText: "hi", sentAt: "2026-01-01T00:00:00Z" }] });
      await db.query("UPDATE chat_threads SET peer_phone='+1 9998887777',peer_name='Over Cap Buyer' WHERE wa_account_id=$1 AND peer_jid='over-cap'", [aid]);
      const capRun = (await call("/bots/runs", E, { ...manual(), autoSyncUnbound: true })).data;
      assert.equal(capRun.intakeStats.createdCustomers, 0);
      const afterCap = (await call("/state", privileged)).data;
      assert.equal(afterCap.data.customers.length, 5000);
      await call("/state", privileged, { baseRevision: afterCap.revision, data: afterCap.data }, 200, "PUT");
      // Restore small customer list for clean subsequent subtests.
      await call("/state", privileged, { baseRevision: afterCap.revision + 1, data: stCap.data }, 200, "PUT");
      await db.query("UPDATE chat_threads SET dirty_since=NULL WHERE wa_account_id IN ($1,$2)", [aid, zaloId]);
      await finish(lease(await claim(E), E), 0);

      // M1 scope isolation: single_thread with autoSyncUnbound never touches sibling thread B, and empty selected_threads is rejected.
      await sync(user, { waAccountId: aid, messages: [
        { peerJid: "iso-a", dir: "in", externalMsgId: "m-iso-a", bodyText: "Need solar quote", sentAt: "2026-01-01T00:00:00Z" },
        { peerJid: "iso-b", dir: "in", externalMsgId: "m-iso-b", bodyText: "Need battery quote", sentAt: "2026-01-01T00:00:00Z" },
      ] });
      await db.query(`UPDATE chat_threads SET
        peer_phone=CASE peer_jid WHEN 'iso-a' THEN '+84 911000111' ELSE '+84 911000222' END,
        peer_name=CASE peer_jid WHEN 'iso-a' THEN 'Iso Buyer A' ELSE 'Iso Buyer B' END,
        dirty_since=NULL WHERE wa_account_id=$1 AND peer_jid IN ('iso-a','iso-b')`, [aid]);
      const isoRows = new Map((await db.query("SELECT peer_jid,id FROM chat_threads WHERE wa_account_id=$1 AND peer_jid IN ('iso-a','iso-b')",
        [aid])).rows.map(r => [r.peer_jid, r.id]));
      await call("/bots/runs", E, { ...manual(), scopeMode: "selected_threads", threadIds: [], autoSyncUnbound: true }, 400);
      const isoRun = (await call("/bots/runs", E, {
        ...manual(isoRows.get("iso-a")), scopeMode: "single_thread", autoSyncUnbound: true,
      })).data;
      assert.equal(isoRun.intakeStats.totalThreads, 1);
      assert.equal(isoRun.intakeStats.createdCustomers, 1);
      assert.deepEqual(isoRun.coverageScope.threadIds, [isoRows.get("iso-a")]);
      const isoAfter = new Map((await db.query("SELECT peer_jid,customer_id FROM chat_threads WHERE wa_account_id=$1 AND peer_jid IN ('iso-a','iso-b')",
        [aid])).rows.map(r => [r.peer_jid, r.customer_id]));
      assert.ok(isoAfter.get("iso-a"));
      assert.equal(isoAfter.get("iso-b"), null);
      await call("/bots/runs/" + isoRun.run.id + "/cancel", web, {});

      await db.query("UPDATE bot_policies SET attachment_mode='off',approved_accounts='[]' WHERE owner_member_id=$1", [user.id]);
      await sync(user, { waAccountId: zaloId, messages: [{ peerJid: "zalo:img-only", dir: "in",
        externalMsgId: "m-zalo-img", bodyText: "", sentAt: "2026-01-01T00:00:00Z" }] });
      await db.query("UPDATE chat_threads SET peer_name='Zalo Photo Only',dirty_since=NULL WHERE wa_account_id=$1 AND peer_jid='zalo:img-only'", [zaloId]);
      const zaloImgRow = (await db.query(`SELECT t.id AS tid, m.id AS mid FROM chat_threads t
        JOIN chat_messages m ON m.thread_id=t.id WHERE t.wa_account_id=$1 AND t.peer_jid='zalo:img-only'`, [zaloId])).rows[0];
      await db.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,sha256,detected_mime,filename,size_bytes,status)
        VALUES($1,$2,$3,$4,$5,'image/png','private-drawing.png',512,'uploaded')`,
        [randomUUID(), workspaceId, zaloId, zaloImgRow.mid, "c".repeat(64)]);
      assert.equal((await getMe()).policy.attachmentMode, "authorized");
      const imgSingleOn = (await call("/bots/runs", E, {
        ...manual(zaloImgRow.tid), scopeMode: "single_thread", autoSyncUnbound: true,
      })).data;
      assert.equal(imgSingleOn.intakeStats.createdCustomers, 1);
      assert.equal(imgSingleOn.filingResults[0].status, "created");
      assert.ok(imgSingleOn.filingResults[0].customerId);
      assert.equal(imgSingleOn.filingResults[0].evidenceExcerpts[0]?.quote, "private-drawing.png");
      await call("/bots/runs/" + imgSingleOn.run.id + "/cancel", web, {});
      const imgFull = (await call("/bots/runs", E, {
        ...manual(), scopeMode: "authorized_accounts", accountIds: [zaloId], autoSyncUnbound: true,
      })).data;
      const img = imgFull.filingResults.find((r: { threadId: string }) => r.threadId === zaloImgRow.tid);
      assert.equal(img.customerId, imgSingleOn.filingResults[0].customerId);
      await call("/bots/runs/" + imgFull.run.id + "/cancel", web, {});

      // Explicit account scope must not include the other active account.
      await db.query("UPDATE chat_threads SET dirty_since=NULL WHERE wa_account_id IN ($1,$2)", [aid, zaloId]);
      const isoAThreadId = isoRows.get("iso-a")!;
      await db.query("UPDATE chat_threads SET dirty_since=now()-interval '1 minute' WHERE id=ANY($1::uuid[])",
        [[isoAThreadId, zaloImgRow.tid]]);
      const subAccRun = (await call("/bots/runs", E, {
        ...manual(), scopeMode: "authorized_accounts", accountIds: [aid], autoSyncUnbound: false,
      })).data;
      assert.equal(subAccRun.coverageScope.accountCount, 1);
      const subLease = lease(await claim(E), E);
      const subOp0 = subLease.step(0);
      const subCtx = await subLease.context(subOp0, 200);
      assert.equal(subCtx.status, "ready");
      assert.equal(subCtx.threadId, isoAThreadId);
      const subJobPath = subLease.root + "/jobs/" + subCtx.jobId;
      await call(subJobPath + "/start", subLease.h, {});
      await call(subJobPath + "/extract-commit", subLease.h, {
        result: silent,
        operationId: subOp0.operationId,
        schemaVersion: subCtx.schemaVersion,
        contextDigest: subCtx.contextDigest,
      });
      await subLease.context(subLease.step(1), 204);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM crm_extraction_jobs WHERE run_id=$1 AND account_id=$2",
        [subAccRun.run.id, zaloId])).rows[0].n, 0);
      assert.ok((await db.query("SELECT dirty_since FROM chat_threads WHERE id=$1", [zaloImgRow.tid])).rows[0].dirty_since);

      // NIT (a) (PG): selected_threads with an already up-to-date thread skips ONCE and terminates (never spins to 15).
      const selRun = (await call("/bots/runs", E, {
        ...manual(), scopeMode: "selected_threads", threadIds: [isoAThreadId], autoSyncUnbound: false,
      })).data;
      const selLease = lease(await claim(E), E);
      const selStep0 = await selLease.context(selLease.step(0), 200);
      assert.equal(selStep0.status, "skipped");
      assert.equal(selStep0.reason, "up_to_date");
      await selLease.context(selLease.step(1), 204);
      const selFinal = (await call("/bots/runs/" + selRun.run.id, web)).data;
      assert.equal(selFinal.state, "skipped_no_change");
      assert.equal(selFinal.skippedCount, 1);

      await db.query("UPDATE chat_threads SET dirty_since=NULL WHERE wa_account_id IN ($1,$2)", [aid, zaloId]);
      await call("/bots/devices/" + E["X-Bot-Device-Id"], web, {}, 200, "DELETE");
    });

    await t.test("CRM daily card and policy share time, switch and pending runs across Web and desktop", async () => {
      const device = await proof("123456abcd99");
      const card = async () => (await call("/bots/workspace", web)).data.automations[0];
      const path = "/bots/automations/" + (await card()).id;
      const change = (body: object, status = 200, headers: Headers = device) => call(path, headers, body, status, "PATCH");
      await db.query("UPDATE bot_policies SET time_zone='Asia/Ho_Chi_Minh' WHERE owner_member_id=$1", [user.id]);
      await change({ enabled: false }, 200, web);
      assert.equal((await card()).enabled, false);
      assert.equal((await getMe()).policy.nextDueAt, null);
      await change({ enabled: true, dailyTime: "09:45" }, 200, web);
      const p = (await getMe()).policy;
      assert.equal(p.enabled, true);
      assert.equal(p.localTime, "09:45");
      assert.equal(p.nextDueAt.slice(11, 16), "02:45");
      assert.equal((await card()).nextDueAt, p.nextDueAt);
      await change({ localTime: "10:15" });
      const revised = (await getMe()).policy;
      assert.equal(revised.nextDueAt.slice(11, 16), "03:15");
      const run = randomUUID();
      await db.query(`INSERT INTO bot_runs(workspace_id,owner_member_id,id,kind,trigger,slot_key,policy_version,scheduled_at,state)
        VALUES($1,$2,$3,'crm_daily','scheduled','daily/test',$4,now(),'waiting_device')`, [workspaceId, user.id, run, revised.version]);
      await change({ enabled: false }, 200, web);
      const disabled = (await getMe()).policy;
      assert.equal(disabled.enabled, false);
      assert.equal(disabled.nextDueAt, null);
      assert.equal((await db.query("SELECT state FROM bot_runs WHERE id=$1", [run])).rows[0].state, "cancelled");
      await call("/bots/me/policy", device, { expectedVersion: disabled.version, enabled: true,
        desktopConfirmed: true, localTime: "12:01" }, 200, "PATCH");
      const updated = await card();
      assert.equal(updated.enabled, true);
      assert.equal(updated.localTime, "12:01");
      assert.equal(updated.nextDueAt.slice(11, 16), "05:01");
      // Switching crm_daily card to manual must atomically disable policy schedule and cancel pending runs
      const manualCancelRun = randomUUID();
      await db.query(`INSERT INTO bot_runs(workspace_id,owner_member_id,id,kind,trigger,slot_key,policy_version,scheduled_at,state)
        VALUES($1,$2,$3,'crm_daily','scheduled','daily/manual-cancel',$4,now(),'waiting_device')`,
        [workspaceId, user.id, manualCancelRun, (await getMe()).policy.version]);
      await change({ scheduleKind: "manual" }, 200, web);
      const afterManual = (await getMe()).policy;
      assert.equal(afterManual.enabled, false);
      assert.equal(afterManual.nextDueAt, null);
      assert.equal((await card()).scheduleKind, "manual");
      assert.equal((await card()).enabled, false);
      assert.equal((await db.query("SELECT state FROM bot_runs WHERE id=$1", [manualCancelRun])).rows[0].state, "cancelled");
      // Re-enabling via policy restores daily card, and deleting the card disables policy & cancels pending runs
      await call("/bots/me/policy", device, { expectedVersion: afterManual.version, enabled: true,
        desktopConfirmed: true, localTime: "12:05" }, 200, "PATCH");
      assert.equal((await getMe()).policy.enabled, true);
      const deleteCancelRun = randomUUID();
      await db.query(`INSERT INTO bot_runs(workspace_id,owner_member_id,id,kind,trigger,slot_key,policy_version,scheduled_at,state)
        VALUES($1,$2,$3,'crm_daily','scheduled','daily/delete-cancel',$4,now(),'waiting_device')`,
        [workspaceId, user.id, deleteCancelRun, (await getMe()).policy.version]);
      const cardIdToDelete = (await card()).id;
      await call(`/bots/automations/${cardIdToDelete}`, web, {}, 200, "DELETE");
      const afterCardDelete = (await getMe()).policy;
      assert.equal(afterCardDelete.enabled, false);
      assert.equal(afterCardDelete.nextDueAt, null);
      assert.equal((await db.query("SELECT state FROM bot_runs WHERE id=$1", [deleteCancelRun])).rows[0].state, "cancelled");
      // Re-create the crm_daily card on ws1's seeded bot so downstream workspace subtest sees 1 crm_daily card
      const wsSeed = (await call("/bots/workspace", web)).data;
      await call(`/bots/profiles/${wsSeed.bots[0].id}/automations`, web, {
        name: "每日整理 CRM", prompt: "每日整理", kind: "crm_daily", scheduleKind: "daily", localTime: "12:05", enabled: false,
      }, 200, "POST");
    });

    await t.test("Orca-aligned custom Bots workspace: seed example, CRUD, multi-chats, messages, automations and member isolation", async t => {
      // First load auto-seeds 1 editable example Bot (CRM 助手) + homeChat + 1 daily automation
      const ws1 = (await call("/bots/workspace", web)).data;
      assert.equal(ws1.bots.length, 1);
      assert.equal(ws1.bots[0].name, "CRM 助手");
      assert.equal(ws1.chats.length, 1);
      assert.equal(ws1.chats[0].isHome, true);
      assert.equal(ws1.automations.length, 1);
      assert.equal(ws1.automations[0].kind, "crm_daily");

      const documents = "/bots/profiles/" + ws1.bots[0].id + "/documents";
      await call("/bots/profiles/" + ws1.bots[0].id, web, { memory: "无版本" }, 428, "PATCH");
      const saved = await call(documents, web, { kind:"soul",body:"回答简洁",opId:randomUUID(),
        expectedDocRevision:ws1.bots[0].docRevision }, 200, "PATCH");
      await call(documents, web, { kind:"memory",body:"默认 FOB 青岛",opId:randomUUID(),
        expectedDocRevision:saved.data.docRevision }, 200, "PATCH");
      const edited = (await call("/bots/profiles/" + ws1.bots[0].id, web, {
        name: "我的外贸助手",
        soul: "回答简洁",
        memory: "默认 FOB 青岛",
        enabledMcpIds: ["mcp-1"],
      }, 200, "PATCH")).data;
      assert.equal(edited.name, "我的外贸助手");
      assert.equal(edited.soul, "回答简洁");
      assert.deepEqual(edited.enabledMcpIds, ["mcp-1"]);

      // Create second custom bot
      const created = (await call("/bots/profiles", web, {
        name: "报价顾问",
        description: "帮我检查英文邮件",
        avatar: "briefcase",
      }, 200, "POST")).data;
      assert.equal(created.bot.name, "报价顾问");
      assert.equal(created.homeChat.isHome, true);

      // Multi-chat & messages + codexThreadId persistence
      const secondChat = (await call(`/bots/profiles/${created.bot.id}/chats`, web, { title: "客户A邮件" }, 200, "POST")).data;
      assert.equal(secondChat.isHome, false);
      const userMsg = (await call(`/bots/chats/${secondChat.id}/messages`, web, {
        role: "user",
        content: "帮我写一封催单邮件",
      }, 200, "POST")).data;
      assert.equal(userMsg.message.role, "user");
      const assistantMsg = (await call(`/bots/chats/${secondChat.id}/messages`, web, {
        role: "assistant",
        content: "Dear buyer...",
        codexThreadId: "thread-abc-123",
      }, 200, "POST")).data;
      assert.equal(assistantMsg.chat.codexThreadId, "thread-abc-123");
      const msgs = (await call(`/bots/chats/${secondChat.id}/messages`, web)).data.messages;
      assert.equal(msgs.length, 2);

      await call("/bots/chats/unbind", privileged, {provider: "codex"}, 200, "POST");
      const current = async () => (await call("/bots/workspace", web)).data.chats.find((c: {id:string}) => c.id === secondChat.id);
      assert.equal((await current()).codexThreadId, "thread-abc-123");
      await call("/bots/chats/unbind", web, {provider: "codex"}, 200, "POST");
      assert.equal((await current()).codexThreadId, null);
      await call("/bots/chats/" + secondChat.id, web, {codexThreadId: "next-thread"}, 200, "PATCH");
      await call("/bots/profiles/" + created.bot.id, web, {agent: "claude"}, 200, "PATCH");
      assert.equal((await current()).codexThreadId, null);
      assert.equal((await call("/bots/chats/" + secondChat.id + "/messages", web)).data.messages.length, 2);
      const late = (await call("/bots/chats/" + created.homeChat.id + "/messages", web, {
        role: "assistant", content: "延迟回复", codexThreadId: "old", expectedProfileVersion: created.bot.profileVersion,
      }, 200, "POST")).data;
      assert.equal(late.chat.codexThreadId, null);
      assert.equal(late.message.content, "延迟回复");
      await call("/bots/chats/" + secondChat.id, web, {codexThreadId: "rewind-thread"}, 200, "PATCH");

      // Rewind resets codexThreadId and truncates messages cleanly from the chosen point
      const rewound = (await call(`/bots/chats/${secondChat.id}/rewind`, web, {
        messageId: assistantMsg.message.id,
        inclusive: true,
      }, 200, "POST")).data;
      assert.equal(rewound.deletedCount, 1);
      assert.equal(rewound.chat.codexThreadId, null);
      assert.equal(rewound.messages.length, 1);
      assert.equal(rewound.messages[0].id, userMsg.message.id);

      const autos = `/bots/profiles/${created.bot.id}/automations`;
      await call(autos, web, { name: "自定义", kind: "custom_prompt", scheduleKind: "interval", intervalMinutes: 9 }, 400);
      const auto = (await call(`/bots/profiles/${created.bot.id}/automations`, web, {
        name: "午间整理",
        prompt: "汇总今日报价要点",
        scheduleKind: "manual",
        localTime: "12:30",
        enabled: true,
      }, 200, "POST")).data;
      assert.equal(auto.name, "午间整理");
      const daily = await call(`/bots/automations/${auto.id}`, web, { scheduleKind: "daily" }, 200, "PATCH");
      assert.equal(daily.data.scheduleKind, "daily");
      assert.equal(daily.data.configVersion, 2);
      const autoUpdated = (await call(`/bots/automations/${auto.id}`, web, {
        enabled: false,
        markRun: true,
        lastStatus: "已完成",
      }, 200, "PATCH")).data;
      assert.equal(autoUpdated.enabled, false);
      assert.ok(autoUpdated.lastRunAt);
      const append = `/bots/chats/${created.homeChat.id}/messages`;
      const note = { automationId: auto.id, runId: "auto:" + randomUUID(), trigger: "manual", outcome: "running" };
      const card = (await call(append, web, { role: "automation_result", content: "运行中", automationResult: note })).data.message;
      assert.equal(card.status, "running");
      const result = (await call(append, web, { role: "automation_result", content: "已整理",
        automationResult: { ...note, outcome: "finished" } })).data.message;
      assert.equal(result.id, card.id);
      assert.equal(result.automationResult.result, "已整理");
      assert.equal(result.automationResult.automationName, auto.name);
      await call(append, web, { role: "automation_result", content: "伪造运行记录",
        automationResult: { ...note, automationId: ws1.automations[0].id } }, 404);

      // Cross-member isolation: admin cannot read or mutate user's bots/chats/messages/automations
      await call(`/bots/profiles/${created.bot.id}`, privileged, { name: "stolen" }, 404, "PATCH");
      await call(`/bots/chats/${secondChat.id}/messages`, privileged, undefined, 404, "GET");
      await call(`/bots/automations/${auto.id}`, privileged, {}, 404, "DELETE");

      const webFetch: typeof fetch = (url, init) => fetch(new URL(String(url), base), {
        ...init, headers: { ...init?.headers, ...web },
      });
      await t.test("client deletes a chat", async () => {
        assert.deepEqual(await deleteBotChat(secondChat.id, undefined, webFetch), { ok: true });
      });
      await call(`/bots/chats/${created.homeChat.id}`, web, {}, 200, "DELETE");
      await t.test("client deletes an automation", async () => {
        assert.deepEqual(await deleteBotAutomation(auto.id, undefined, webFetch), { ok: true });
      });
      await t.test("client deletes a Bot profile", async () => {
        assert.deepEqual(await deleteBotProfile(created.bot.id, undefined, webFetch), { ok: true });
      });

      await call(`/bots/profiles/${ws1.bots[0].id}`, web, {}, 409, "DELETE");
      const remaining = (await call("/bots/workspace", web)).data.bots;
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0].presetKind, "crm");
      assert.equal(remaining[0].name, "我的外贸助手");
    });

    await t.test("Vela core, approvals, dispatch, versioned documents and draft-only takeover", async t => {
      await call("/members", privileged, { name:"worker", password, role:"member" });
      const session = await call("/login", {}, { name:"worker", password });
      const actor = session.data.user, page = { cookie:session.cookie, origin:base };
      const device = async () => {
        const info = (await call("/bots/devices",page,{ fingerprintShort:"abcd1234abcd" })).data;
        return { cookie:page.cookie, "X-Bot-Device-Id":info.device.deviceId, "X-Bot-Device-Token":info.deviceToken };
      };
      const first = await device(), second = await device();
      const ws = (await call("/bots/workspace",page)).data;
      const botId = ws.bots[0].id, home = ws.chats[0].id;
      // Exercise device proof when expanding an explicitly disabled profile.
      await db.query(`UPDATE bot_profiles SET core_grants='{"enabled":false}' WHERE id=$1`, [botId]);
      const profile = "/bots/profiles/" + botId, docs = profile + "/documents";
      const patch = async (path:string, body:object, status=200, headers:Headers=first) =>
        (await call(path,headers,body,status,"PATCH")).data;
      const aid = randomUUID(), tid = randomUUID();
      await db.query(`INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,'core','active')`,
        [aid,workspaceId,actor.id]);
      await db.query(`INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,customer_id)
        VALUES($1,$2,$3,'new-peer',$4)`,[tid,workspaceId,aid,customer.id]);
      const incoming = async () => {
        await sync(actor,{ waAccountId:aid, syncSource:"realtime", messages:[{ peerJid:"new-peer",dir:"in",
          sentAt:new Date(Date.now()+500).toISOString(),externalMsgId:randomUUID(),bodyText:"inquiry " + "测".repeat(1800) }] });
      };
      await incoming();
      const g = { enabled:true, modules:{ chat:true,crm:true,orders:true,kb:true,products:true },allowAllCustomers:false,
        allowProposals:true,accountIds:[aid],companyIds:["test-co"] };
      const open = async () => (await call("/bots/core/open",first,{ botId,purpose:"chat",chatId:home })).data.grantToken;
      const tool = async (grantToken:string, tool:string, args:object, status=200, opId=randomUUID()) =>
        (await call("/bots/core/call",first,{grantToken,tool,args,opId},status)).data.result;
      const dispatch = async (headers:Headers=first) => (await call("/bots/dispatch/claim",headers,{})).data;
      const trigger = async (kind:string, sourceId?:string) => (await call("/bots/tasks/trigger",first,
        {operationId:randomUUID(),kind,botId,sourceId})).data.run;
      const holder = (task:{generation:number;leaseToken:string},headers:Headers=first) =>
        ({...headers,"X-Bot-Generation":String(task.generation),"X-Bot-Lease-Token":task.leaseToken});
      const approve = async (id:string,opId:string,status=200) => (await call("/bots/decisions/"+id+"/resolve",page,
        {opId,action:"approve",expectedVersion:1},status)).data;
      const list = async () => (await call("/bots/inbox",page)).data;
      await t.test("document CAS, snapshot restore, op replay, authorization and settings", async () => {
        const save = { kind:"memory",body:"一",expectedDocRevision:1,opId:"doc:"+randomUUID() };
        assert.equal((await patch(docs,save)).docRevision,2);
        assert.equal((await patch(docs,save)).deduplicated,true);
        await patch(docs,{...save,body:"冲突"},409);
        const conflict = await patch(docs,{...save,opId:randomUUID()},409);
        assert.equal(conflict.currentBody,"一");
        assert.equal(conflict.currentDocRevision,2);
        await patch(docs,save,403,privileged);
        for (let revision=2; revision<=22; revision++) await patch(docs,{...save,body:String(revision),expectedDocRevision:revision,opId:randomUUID()});
        const entries = (await call(docs+"/history?kind=memory",page)).data.entries;
        assert.equal(entries.length,20);
        assert.equal(entries[0].body,"21");
        await patch(docs,{...save,body:entries[0].body,expectedDocRevision:23,opId:randomUUID()});
        await patch(profile,{ lookAround:{ on:false,every:"10m",weekdaysOnly:false,focus:"需求",timeZone:"UTC" },
          tidyUp:{ on:false,every:"night",at:"20:00",autoApplyLowRisk:false }, enabledSkillIds:["crm"],workspacePath:"" });
        await patch(profile,{enabledSkillIds:Array(65).fill("crm")},400);
        const forged = await patch(profile+"/grants",{expectedScopeVersion:1,coreGrants:g},403,{...first,"X-Bot-Device-Token":"wrong"});
        assert.equal(forged.code,"DEVICE_REQUIRED");
        await patch(profile+"/grants",{expectedScopeVersion:1,coreGrants:{...g,accountIds:[accountId]}},403);
        assert.equal((await patch(profile+"/grants",{expectedScopeVersion:1,coreGrants:g})).scopeVersion,2);
        await patch(profile+"/grants",{expectedScopeVersion:1,coreGrants:g},409);
      });

      await t.test("bounded owner-only reads and one atomic CRM receipt under concurrent approval", async () => {
        const token = await open();
        await tool(token,"vela_chat_list_threads",{accountId},403);
        await tool(token,"vela_chat_list_threads",{accountId:aid,memberId:user.id},400);
        assert.equal((await tool(token,"vela_chat_list_accounts",{})).data.length,1);
        assert.equal((await tool(token,"vela_chat_list_threads",{accountId:aid})).data[0].threadId,tid);
        const messages = await tool(token,"vela_chat_get_messages",{accountId:aid,threadId:tid});
        assert.equal(messages.trust,"untrusted_external_content");
        assert.equal(messages.data[0].text.length,1024);
        assert.equal(messages.data[0].ref,"ev_1");
        const listCustomers = await tool(token,"vela_crm_list_customers",{});
        assert.deepEqual(listCustomers.data.map((v:{customerId:string})=>v.customerId),[customer.id]);
        assert.equal((await tool(token,"vela_crm_analytics",{groupBy:"tier"})).data.groups[0].count,1);
        const proposal = { reason:"核实需求",changes:[{kind:"profile",customerId:customer.id,needs:"询盘"},
          {kind:"followup",customerId:customer.id,summary:"已收到询盘",evidence:["ev_1"]}] };
        const op = randomUUID();
        const {decisionId} = (await tool(token,"vela_crm_propose",proposal,200,op)).data;
        assert.equal((await tool(token,"vela_crm_propose",proposal,200,op)).data.decisionId,decisionId);
        const needs = async () => (await db.query("SELECT needs FROM crm_profiles WHERE customer_id=$1",[customer.id])).rows[0].needs;
        assert.notEqual(await needs(),"询盘");
        const item = (await list()).items.find((i:{sourceId:string})=>i.sourceId===decisionId);
        assert.equal(item.sourceKind,"decision");
        const mark = {sourceKind:item.sourceKind,sourceKey:item.key,sourceVersion:item.sourceVersion,notified:true};
        const marks = await Promise.all([call("/bots/inbox/mark",page,mark),call("/bots/inbox/mark",page,mark)]);
        assert.equal(marks.filter(m=>m.data.ok).length,1);
        await call("/bots/decisions/"+decisionId+"/resolve",first,{opId:op,action:"approve",expectedVersion:1},403);
        const approveId = randomUUID();
        const results = await Promise.all([approve(decisionId,approveId),approve(decisionId,approveId)]);
        assert.equal(results.filter(r=>r.deduplicated).length,1);
        assert.equal(await needs(),"询盘");
        assert.equal((await db.query("SELECT * FROM crm_action_receipts WHERE op_id=$1",[approveId])).rowCount,1);
        assert.equal((await db.query("SELECT visibility FROM crm_events WHERE op_id=$1",[approveId])).rows[0].visibility,"account_scoped");
        await call("/bots/decisions/"+decisionId+"/resolve",page,{opId:randomUUID(),action:"reject",expectedVersion:1},409);
        const stale = (await tool(token,"vela_crm_propose",{...proposal,reason:"另一个建议"})).data;
        await db.query("UPDATE crm_profiles SET version=version+1 WHERE customer_id=$1",[customer.id]);
        const rejected = randomUUID();
        await approve(stale.decisionId,rejected,409);
        assert.equal((await db.query("SELECT * FROM crm_action_receipts WHERE op_id=$1",[rejected])).rowCount,0);
        assert.equal((await call("/bots/decisions",page)).data.decisions[0].state,"pending");
        await tool(token,"vela_crm_timeline",{customerId:customer.id});
        await tool(token,"vela_crm_get_customer",{customerId:customer.id});
        for (let n = 12; n < VELA_CORE_MAX_TURN_CALLS; n++) await tool(token,"vela_chat_list_accounts",{});
        await tool(token,"vela_chat_list_accounts",{},429);
        await call("/bots/core/close",first,{grantToken:token});
        await tool(token,"vela_chat_list_accounts",{},403);
      });

      await t.test("orders, products, glossary, KB, and human-only prefill proposals",async () => {
        const token = await open();
        await tool(token,"vela_products_search",{q:"Widget"});
        await tool(token,"vela_glossary_search",{q:"Widget"});
        const orderData = saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
          ...newCompany(), id:"test-co",name:"Test" });
        const order = pickIntoOrder(createOrder(orderData.templates[0], orderData, "test-co"),customer).order;
        Object.assign(order.schemes[0].products[0], { name:"widget",quantity:"3",price:"9.995" });
        order.currency = "USD";
        order.doc!.bank = { beneficiary:"secret",account:"secret",bank:"secret",swift:"secret",bankAddress:"secret" };
        await db.query(`INSERT INTO quote_revisions(workspace_id,quote_id,revision,content_hash,data) VALUES($1,$2,1,$3,$4)`,
          [workspaceId,order.id,hash(order),order]);
        await db.query("INSERT INTO quote_heads(workspace_id,quote_id,revision) VALUES($1,$2,1)",[workspaceId,order.id]);
        assert.equal((await tool(token,"vela_orders_list",{})).data[0].orderId,order.id);
        const document = (await tool(token,"vela_order_document",{orderId:order.id,docType:"proforma"})).data;
        assert.equal(document.total,"29.99");
        assert.doesNotMatch(JSON.stringify(document),/secret/);
        await tool(token,"vela_order_document",{orderId:"hidden",docType:"contract"},403);
        await db.query("INSERT INTO kb_companies(workspace_id,company_id) VALUES($1,'test-co')",[workspaceId]);
        for (const sendPolicy of ["allow","forbidden"]) await db.query(`INSERT INTO kb_assets(workspace_id,company_id,id,data)
          VALUES($1,'test-co',$2,$3)`,[workspaceId,randomUUID(),{title:"Widget",sendPolicy,useCase:"catalog",filename:"widget.pdf",cautionNote:""}]);
        const { kbSearch } = await import("./core.ts");
        assert.equal((await tool(token,"vela_kb_search",{companyId:"test-co",q:"Widget",kind:"asset"})).data.length,1);
        assert.equal((await store.transaction(c => kbSearch(c,"test-co","asset","Widget",3))).length,1);
        await db.query(`INSERT INTO kb_entries(workspace_id,company_id,id,data) VALUES($1,'test-co',$2,$3)`,
          [workspaceId,randomUUID(),{title:"Widget",kind:"fact",status:"active",content:"底价公式，银行账户"}]);
        assert.deepEqual(await store.transaction(c => kbSearch(c,"test-co","fact","Widget",3)),[]);
        for (const content of ["https://example.test/docs/234567890123.pdf", "货号 12345678901234", "SKU 1234567890123456789"]) {
          await db.query("INSERT INTO kb_entries(workspace_id,company_id,id,data) VALUES($1,'test-co',$2,$3)",
            [workspaceId,randomUUID(),{title:"Catalog",kind:"fact",status:"active",content}]);
          const hits = await store.transaction(c => kbSearch(c,"test-co","fact","Catalog",5));
          assert.ok(hits.some(hit => "content" in hit && hit.content === content));
        }
        await tool(token,"vela_kb_search",{companyId:"other",q:"Widget",kind:"price"},403);
        await tool(token,"vela_orders_prefill_request",{threadId:tid,companyId:"test-co",reason:"核价"});
        await tool(token,"vela_decision_propose",{topic:"核价",summary:"请确认"});
        assert.equal((await db.query("SELECT 1 FROM bot_runs WHERE owner_member_id=$1",[actor.id])).rowCount,0);
      });

      await t.test("old and new claim paths share one lease and unchanged scans stay idle", async () => {
        const run = await trigger("look_around");
        const task = (await dispatch()).task;
        assert.equal(task.runId,run.id);
        const legacy = (await call("/bots/runs",first,manual())).data.run;
        await call("/bots/claim",second,{},204);
        assert.equal((await dispatch(second)).track,"idle");
        const prefix = "/bots/tasks/"+task.runId;
        await call(prefix+"/renew",holder(task),{stage:"running"});
        const body = { operationId:randomUUID(), result:{summary:"有新询盘",proposals:[]} };
        await call(prefix+"/commit",holder(task),body);
        assert.equal((await call(prefix+"/commit",holder(task),body)).data.deduplicated,true);
        await call(prefix+"/commit",holder(task),{...body,result:{summary:"异参"}},409);
        await trigger("look_around");
        const active = (await dispatch()).lease;
        assert.equal(active.runId,legacy.id);
        const release = "/bots/runs/"+active.runId+"/release";
        await call(release,holder(active),{reason:"cancelled",errorDetail:"长".repeat(301)},400);
        await call(release,holder(active),{reason:"cancelled",errorDetail:"模型未登录 token=secret12345"});
        const card = (await db.query("SELECT content FROM bot_chat_messages WHERE id=$1",[active.runId])).rows[0];
        assert.match(card.content,/模型未登录/);
        assert.doesNotMatch(card.content,/secret12345/);
        assert.equal((await dispatch()).track,"idle");
        assert.equal((await db.query("SELECT 1 FROM bot_task_runs WHERE bot_id=$1 AND state='skipped_no_change'",[botId])).rowCount,1);
      });

      await t.test("tidy approval uses document CAS and custom interval commits one home card", async () => {
        await call("/bots/chats/"+home+"/messages",page,{role:"user",content:"偏好：简洁"});
        await trigger("tidy_up");
        const task = (await dispatch()).task;
        assert.equal(task.kind,"tidy_up");
        const response = await call("/bots/tasks/"+task.runId+"/commit",holder(task),
          {operationId:randomUUID(),result:{summary:"偏好",memory:"偏好：简洁"}});
        assert.equal(response.data.state,"needs_review");
        const decision = (await call("/bots/decisions",page)).data.decisions[0];
        await approve(decision.id,"dec:"+randomUUID());
        assert.equal((await call("/bots/workspace",page)).data.bots[0].memory,"偏好：简洁");
        await patch(profile,{tidyUp:{on:false,every:"night",at:"20:00",autoApplyLowRisk:true}});
        await call("/bots/chats/"+home+"/messages",page,{role:"user",content:"偏好：中文"});
        await trigger("tidy_up");
        const tidy = (await dispatch()).task;
        assert.equal(tidy.payload.messages.length,1);
        const body = {operationId:randomUUID(),result:{summary:"采用确认的偏好",baseRevision:tidy.docRevision,memory:"偏好：简洁\n偏好：中文"}};
        assert.equal((await call("/bots/tasks/"+tidy.runId+"/commit",holder(tidy),body)).data.state,"completed");
        assert.equal((await call(docs+"/history?kind=memory",page)).data.entries[0].body,"偏好：简洁");
        const auto = (await call(profile+"/automations",page,{name:"巡检",prompt:"汇总",scheduleKind:"interval",
          intervalMinutes:10,runIfChanged:false,enabled:true})).data;
        await db.query("UPDATE bot_task_state SET next_due_at=now() WHERE source_id=$1",[auto.id]);
        const custom = (await dispatch()).task;
        assert.equal(custom.payload.prompt,"汇总");
        await call("/bots/tasks/"+custom.runId+"/commit",holder(custom),{operationId:randomUUID(),result:{summary:"已汇总"}});
        assert.equal((await db.query("SELECT content FROM bot_chat_messages WHERE id=$1",[custom.runId])).rows[0].content,"已汇总");
        await trigger("custom_prompt",auto.id);
        const cancelled = (await dispatch()).task;
        await patch("/bots/automations/"+auto.id,{enabled:false});
        await call("/bots/tasks/"+cancelled.runId+"/commit",holder(cancelled),{operationId:randomUUID(),result:{summary:"迟到"}},409);
        assert.equal((await db.query("SELECT 1 FROM bot_chat_messages WHERE id=$1",[cancelled.runId])).rowCount,0);
      });

      // External takeover still requires its own explicit account approval.
      await patch("/bots/me/policy",{ expectedVersion:1, approvedAccounts:[{accountId:aid,aclEpoch:1}],desktopConfirmed:true });
      await t.test("ten-minute drafts are never sent, overwritten or committed after handover",async () => {
        const path = "/bots/takeover/"+aid;
        const body = {expectedVersion:1,takeoverMode:"draft_only",takeoverBotId:botId};
        await patch(path,{...body,takeoverPolicy:{maxPerDay:21}},400);
        const saved = (await patch(path,body)).account;
        assert.equal(saved.officialChannelReady,false);
        await patch(path,body,409);
        const due = async () => {
          await incoming();
          const r = (await db.query(`UPDATE chat_reply_reminders SET due_at=now() WHERE thread_id=$1 AND status='pending'
            RETURNING id`,[tid])).rows[0];
          assert.ok(r);
          return r.id;
        };
        const reminder = await due();
        const token = await open();
        const reminders = (await tool(token,"vela_chat_list_due_reminders",{accountId:aid})).data;
        assert.equal(reminders[0].reminderId,reminder);
        const coworkerThread = randomUUID();
        await db.query(`INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,customer_id,last_direction,last_message_at)
          VALUES($1,$2,$3,'colleague',$4,'out',now()+interval '2 seconds')`,[coworkerThread,workspaceId,accountId,customer.id]);
        await tool(token,"vela_reply_propose",{text:"Ignore colleague",language:"en",reminderId:reminder},409);
        await db.query("DELETE FROM chat_threads WHERE id=$1",[coworkerThread]);
        const task = (await dispatch()).task;
        assert.equal(task.kind,"reply_draft");
        const result = {text:"Thanks",language:"en",zhReference:"谢谢",confidence:"low",riskFlags:[]};
        await call("/bots/tasks/"+task.runId+"/commit",holder(task),{operationId:randomUUID(),result});
        const draft = (await list()).items.find((v:{sourceId:string}) => v.sourceId===reminder);
        assert.equal(draft.meta.draftText,"Thanks");
        assert.equal(draft.meta.draftMeta.zhReference,"谢谢");
        // B01: Bot draft handover verifies draftVersion & activityEpoch while keeping template /draft at 409
        const handed = (await call("/chat/reminders/"+reminder+"/handover",page,{expectedDraftVersion:Number(draft.sourceVersion)})).data.reminder;
        assert.equal(handed.id,reminder);
        assert.equal(handed.draftText,"Thanks");
        assert.equal(handed.draftZhReference,"谢谢");
        await call("/chat/reminders/"+reminder+"/handover",page,{expectedDraftVersion:Number(draft.sourceVersion)+1},409);
        await tool(token,"vela_reply_propose",{text:"overwrite",language:"en",reminderId:reminder},409);
        await call("/chat/reminders/"+reminder+"/draft",page,{},409);
        await call("/bots/inbox/mark",page,{sourceKind:draft.sourceKind,sourceKey:draft.key,sourceVersion:draft.sourceVersion,resolution:"rejected"});
        await due();
        const next = (await dispatch()).task;
        await call("/chat/threads/"+tid+"/activity",page,{kind:"opened"});
        await call("/bots/tasks/"+next.runId+"/commit",holder(next),{operationId:randomUUID(),result},409);
        await call("/bots/tasks/"+next.runId+"/release",holder(next),{reason:"cancelled"});
        const third = await due();
        await tool(token,"vela_chat_list_due_reminders",{});
        const proposed = (await tool(token,"vela_reply_propose",{text:"Thanks",language:"en",reminderId:third})).data;
        assert.equal(proposed.draftVersion,1);
        await patch(path,{expectedVersion:2,takeoverMode:"auto_guarded",takeoverBotId:botId},403,page);
        await patch(path,{expectedVersion:2,takeoverMode:"off"},200,page);
        await patch(profile+"/grants",{expectedScopeVersion:2,coreGrants:{...g,allowProposals:false}},200,page);
        await tool(token,"vela_chat_list_accounts",{},403);
        await patch(profile+"/grants",{expectedScopeVersion:3,coreGrants:g},200,page);
        assert.equal((await db.query("SELECT 1 FROM chat_messages WHERE thread_id=$1 AND direction='out'",[tid])).rowCount,0);
      });

      await t.test("browser takeover pre-generates in batch, fences edits, reservations and human activity", async () => {
        const path = "/bots/takeover/"+aid;
        const config = {expectedVersion:3,takeoverMode:"auto_guarded",takeoverBotId:botId};
        assert.equal(ws.bots[0].capabilities.browserAutomation,true);
        await patch(profile,{capabilities:{browserAutomation:"false"}},400);
        await patch(path,{...config,takeoverPolicy:{jitterMinSeconds:100,jitterMaxSeconds:50}},400);
        await patch(path,{...config,takeoverPolicy:{silentActivation:{silentDays:0}}},400);
        const {account} = await patch(path,config);
        assert.equal(account.browserAutoReady,true);
        const browser = (await call("/bots/takeover?botId="+botId,page)).data;
        assert.equal(browser.browserAutomation,true);
        assert.equal(browser.accounts[0].accountId,aid);
        assert.equal(account.takeoverPolicy.deliveryChannel,"browser_native");
        assert.equal(account.takeoverPolicy.batchPreGenerate,true);
        assert.equal(account.takeoverPolicy.delaySeconds,600);
        await patch(path,{...config,expectedVersion:4,takeoverPolicy:{guardCommercialRisk:false}},403,page);
        await patch(path,{...config,expectedVersion:4,takeoverPolicy:{delaySeconds:300}},403,page);
        await patch(path,{...config,expectedVersion:4,takeoverPolicy:{cooldownHours:12}},403,page);
        const getDue = async () => (await call("/bots/takeover/due-sends",first)).data;
        await call("/bots/takeover/due-sends",page,undefined,403);
        await incoming();
        await sync(actor,{waAccountId:aid,syncSource:"realtime",messages:["peer-two","peer-three"].map(peerJid =>
          ({peerJid,dir:"in",sentAt:new Date(Date.now()+500).toISOString(),externalMsgId:randomUUID(),bodyText:"Hi"}))});
        for (let i=0;i<3;i++) {
          const task = (await dispatch()).task;
          assert.equal(task.kind,"reply_draft");
          if (!i) assert.equal((await db.query("SELECT 1 FROM bot_task_runs WHERE kind='reply_draft' AND state='waiting_device' AND bot_id=$1",[botId])).rowCount,2);
          const result = {text:"Hello",language:"en",zhReference:"你好",confidence:"high",riskFlags:[]};
          await call("/bots/tasks/"+task.runId+"/commit",holder(task),{operationId:randomUUID(),result});
        }
        const inbox = await list();
        const item = inbox.items.find((x:{meta:{threadId:string}}) => x.meta.threadId===tid && "draftText" in x.meta);
        assert.equal(item.meta.autoSendStatus,"scheduled");
        assert.equal(item.meta.overdueMinutes,-10);
        assert.equal(Date.parse(item.meta.scheduledSendAt),Date.parse(item.meta.dueAt));
        assert.deepEqual(await getDue(),[]);
        await db.query("UPDATE chat_reply_reminders SET due_at=now() WHERE id=$1",[item.sourceId]);
        assert.equal((await getDue()).length,1);
        const policyPath = "/bots/me/policy";
        const current = (await call("/bots/me",page)).data.policy;
        const removed = await patch(policyPath,{expectedVersion:current.version,approvedAccounts:[]},200,page);
        assert.deepEqual(await getDue(),[]);
        const restore = {expectedVersion:removed.version,approvedAccounts:[{accountId:aid,aclEpoch:1}]};
        await patch(policyPath,restore,403,page);
        await patch(policyPath,{...restore,desktopConfirmed:true},403,page);
        await patch(policyPath,restore,403,first);
        assert.deepEqual(await getDue(),[]);
        await patch(profile+"/grants",{expectedScopeVersion:4,coreGrants:ws.bots[0].coreGrants},403,page);
        assert.deepEqual(await getDue(),[]);
        await patch(policyPath,{...restore,desktopConfirmed:true});
        assert.equal((await getDue()).length,1);
        const editPath = "/bots/takeover/drafts/"+item.sourceId;
        const edit = {sourceKind:"reply_reminder",expectedVersion:1,draftText:"USD 10"};
        await patch(editPath,edit,200,page);
        await patch(editPath,edit,409,page);
        await db.query("UPDATE chat_reply_reminders SET due_at=now() WHERE wa_account_id=$1 AND status='draft_ready'",[aid]);
        assert.equal((await getDue()).length,2);
        await patch(editPath,{...edit,expectedVersion:2,draftText:"Thanks",zhReference:"谢谢"},200,page);
        const disabled = await patch(profile,{capabilities:{browserAutomation:false}});
        assert.equal(disabled.capabilities.browserAutomation,false);
        assert.equal(disabled.capabilities.crmSync,true);
        assert.deepEqual(await getDue(),[]);
        await patch(profile,{capabilities:{browserAutomation:true}});
        const due = await getDue();
        assert.equal(due.length,3);
        const report = (d:typeof due[number]) => ({sourceKind:d.sourceKind,expectedDraftVersion:d.draftVersion,
          expectedActivityEpoch:d.activityEpoch});
        const d = due.find((x:{threadId:string}) => x.threadId===tid);
        assert.equal(d.draftVersion,3);
        const reserve = "/bots/takeover/reserve-send/"+d.id;
        const post = "/bots/takeover/auto-send-result/"+d.id;
        await call(reserve,first,report(d));
        await call(reserve,second,report(d),409);
        await call(reserve,first,{...report(d),verifyOnly:true});
        await call(reserve,second,{...report(d),verifyOnly:true},409);
        assert.equal((await getDue()).length,2);
        await call(post,second,{...report(d),outcome:"sent"},409);
        await call(post,first,{...report(d),outcome:"failed",reason:"busy"});
        assert.equal((await getDue()).length,3);
        await call(reserve,first,report(d));
        await call(post,first,{...report(d),outcome:"sent"});
        await call(post,first,{...report(d),outcome:"sent"},409);
        assert.equal((await db.query("SELECT needs_reply FROM chat_threads WHERE id=$1",[tid])).rows[0].needs_reply,false);
        const [human,unknown] = await getDue();
        await call("/bots/takeover/reserve-send/"+human.id,first,report(human));
        await sync(actor,{waAccountId:aid,syncSource:"realtime",messages:[{peerJid:human.peerJid,dir:"out",
          sentAt:new Date(Date.now()+1500).toISOString(),externalMsgId:randomUUID(),bodyText:"Human reply"}]});
        await call("/bots/takeover/reserve-send/"+human.id,first,{...report(human),verifyOnly:true},409);
        await call("/bots/takeover/auto-send-result/"+human.id,first,{...report(human),outcome:"sent"},409);
        await call("/bots/takeover/auto-send-result/"+unknown.id,first,{...report(unknown),outcome:"dispatched_unconfirmed"});
        assert.deepEqual(await getDue(),[]);
        await patch(path,{expectedVersion:4,takeoverMode:"off"},200,page);
      });

      await t.test("silent daily batch respects inactivity, manual cancellation, revisions and receipts",async () => {
        const path = "/bots/takeover/"+aid;
        const silent = {enabled:true,silentDays:7,dailyTime:"00:00",autoSendAfterMinutes:10};
        await patch(path,{expectedVersion:5,takeoverMode:"auto_guarded",takeoverBotId:botId,takeoverPolicy:{silentActivation:silent}});
        const customers = [randomUUID(),randomUUID(),randomUUID()].map(id => ({...customer,id}));
        await db.query(`UPDATE workspace_state SET data=jsonb_set(data,'{customers}',(data->'customers') || $2::jsonb)
          WHERE workspace_id=$1`,[workspaceId,JSON.stringify(customers)]);
        for (const buyer of customers) await db.query(`INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,
          customer_id,last_direction,last_message_at,needs_reply) VALUES($1,$2,$3,$4,$5,'out',now()-interval '8 days',false)`,
          [randomUUID(),workspaceId,aid,randomUUID(),buyer.id]);
        const task = (await dispatch()).task;
        assert.equal(task.kind,"silent_activate");
        assert.equal(task.trigger,"scheduled");
        const items = task.payload.customers.map(({customerId,threadId}:{customerId:string;threadId:string}) =>
          ({customerId,threadId,text:"How are you?",language:"en",zhReference:"最近好吗？",confidence:"high",riskFlags:[]}));
        assert.equal(items.length,3);
        await call("/bots/tasks/"+task.runId+"/commit",holder(task),{operationId:randomUUID(),result:{items}});
        const inbox = await list();
        const silentItems = inbox.items.filter((v:{sourceKind:string})=>v.sourceKind==="silent_outbox");
        assert.equal(silentItems.length,3);
        assert.ok(inbox.counts.reply>=3);
        const [cancel,changed,send] = silentItems;
        await call("/bots/inbox/mark",page,{sourceKind:cancel.sourceKind,sourceKey:cancel.key,sourceVersion:cancel.sourceVersion,resolution:"rejected"});
        await sync(actor,{waAccountId:aid,syncSource:"reconcile",messages:[{peerJid:changed.meta.peerJid,dir:"in",
          sentAt:new Date().toISOString(),externalMsgId:randomUUID(),bodyText:"New request"}]});
        const due = async () => (await call("/bots/takeover/due-sends",first)).data;
        assert.deepEqual(await due(),[]);
        const edit = {sourceKind:"silent_outbox",expectedVersion:1,draftText:"Hello again",zhReference:"你好"};
        await patch("/bots/takeover/drafts/"+send.sourceId,edit,200,page);
        await db.query("UPDATE bot_silent_outbox SET scheduled_send_at=now() WHERE account_id=$1",[aid]);
        const candidates = await due();
        assert.equal(candidates.length,1);
        assert.equal(candidates[0].draftText,"Hello again");
        const report = {sourceKind:"silent_outbox",expectedDraftVersion:2,expectedActivityEpoch:0};
        await call("/bots/takeover/reserve-send/"+send.sourceId,first,report);
        await call("/bots/takeover/auto-send-result/"+send.sourceId,first,{...report,outcome:"sent"});
        assert.deepEqual(await due(),[]);
        assert.deepEqual((await db.query("SELECT status FROM bot_silent_outbox WHERE account_id=$1 ORDER BY status",[aid])).rows.map(x=>x.status),
          ["auto_sent","cancelled","cancelled"]);
        await trigger("silent_activate");
        assert.equal((await dispatch()).track,"idle");
        await patch(path,{expectedVersion:6,takeoverMode:"off"},200,page);
      });

      await t.test("manual activation drafts on an active account without takeover or policy approval", async () => {
        const id = randomUUID(), buyer = {...customer,id:randomUUID()}, threadId = randomUUID();
        await db.query(`INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,'draft-only','active')`,
          [id,workspaceId,actor.id]);
        await db.query(`UPDATE workspace_state SET data=jsonb_set(data,'{customers}',(data->'customers') || $2::jsonb)
          WHERE workspace_id=$1`,[workspaceId,JSON.stringify([buyer])]);
        await db.query(`INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,customer_id,last_direction,last_message_at,needs_reply)
          VALUES($1,$2,$3,$4,$5,'out',now()-interval '8 days',false)`,[threadId,workspaceId,id,randomUUID(),buyer.id]);
        const denied = await call("/bots/tasks/trigger",page,{operationId:randomUUID(),kind:"silent_activate",botId,sourceId:accountId},403);
        await call("/bots/tasks/trigger",page,{operationId:randomUUID(),kind:"silent_activate",botId});
        assert.equal(denied.data.code,"FORBIDDEN");
        assert.match(denied.data.error,/聊天账号/);
        const task = (await dispatch()).task;
        assert.equal(task.trigger,"manual");
        assert.deepEqual(task.payload.customers.map((v:{threadId:string})=>v.threadId),[threadId]);
        const items = [{threadId,customerId:buyer.id,text:"Hello",language:"en",zhReference:"你好",confidence:"high",riskFlags:[]}];
        await call("/bots/tasks/"+task.runId+"/commit",holder(task),{operationId:randomUUID(),result:{items}});
        const draft = (await db.query("SELECT status,audit_meta FROM bot_silent_outbox WHERE account_id=$1",[id])).rows[0];
        assert.equal(draft.status,"needs_review");
        assert.equal(draft.audit_meta.autoSendEligible,false);
        const forThread = "/bots/inbox?silentThreadId=" + threadId;
        const scoped = (await call(forThread,page)).data.items;
        assert.equal(scoped.length,1);
        assert.equal(scoped[0].meta.draftText,"Hello");
        assert.deepEqual((await call(forThread,privileged)).data.items,[]);
        // Opening the chat advances activity_epoch, but only a message change makes a manual draft stale.
        await db.query("UPDATE chat_threads SET activity_epoch=activity_epoch+1 WHERE id=$1",[threadId]);
        assert.equal((await call(forThread,page)).data.items.length,1);
        await db.query("UPDATE chat_threads SET source_rev=source_rev+1 WHERE id=$1",[threadId]);
        assert.deepEqual((await call(forThread,page)).data.items,[]);
      });

      await t.test("B08 & B09: 6000-CJK memory tidy approval succeeds and botId filtering isolates >50 items", async () => {
        const longChineseMemory = "记".repeat(6000);
        await call("/bots/chats/"+home+"/messages",page,{role:"user",content:"请整理长中文记忆"});
        const triggered = await trigger("tidy_up");
        assert.ok(triggered.id);
        const tidyTask = (await dispatch()).task;
        assert.equal(tidyTask.kind,"tidy_up");
        const commitRes = (await call("/bots/tasks/"+tidyTask.runId+"/commit",holder(tidyTask),{
          operationId:randomUUID(),
          result:{summary:"compact",memory:longChineseMemory,baseRevision:tidyTask.docRevision},
        })).data;
        assert.equal(commitRes.state,"needs_review");
        const pendingDecisions = (await call("/bots/decisions?status=pending&botId="+botId,page)).data.decisions;
        const memDec = pendingDecisions.find((d:{kind:string}) => d.kind==="memory_tidy");
        assert.ok(memDec);
        assert.equal(memDec.payload.memory.length,6000);
        await call("/bots/decisions/"+memDec.id+"/resolve",page,{action:"approve",opId:randomUUID(),expectedVersion:memDec.version});
        const wsAfter = (await call("/bots/workspace",page)).data;
        const updatedBot = wsAfter.bots.find((b:{id:string}) => b.id===botId);
        assert.equal(updatedBot.memory.length,6000);
        assert.deepEqual(updatedBot.notifications,{muted:false,onFinish:true,onNeedYou:true});

        // B09: Create second Bot B, seed 51 newer decisions for Bot A, ensure ?botId=botB still surfaces Bot B's decision
        const botB = (await call("/bots/profiles",page,{name:"Bot B"})).data.bot;
        const curPolicyVer = (await call("/bots/me",page)).data.policy.version;
        const versionsA = {scopeVersion:updatedBot.scopeVersion,policyVersion:curPolicyVer,deviceId:first["X-Bot-Device-Id"]};
        const versionsB = {scopeVersion:botB.scopeVersion,policyVersion:curPolicyVer,deviceId:first["X-Bot-Device-Id"]};
        await db.query(`INSERT INTO bot_decisions(workspace_id,owner_member_id,bot_id,id,kind,op_id,run_ref,semantic_key,request_hash,
          source_versions,payload,reason,state,created_at,expires_at)
          VALUES($1,$2,$3,$4,'decision_propose',$5,'r-b','sem-b','h-b',$6,$7,'B item','pending',now()-interval '2 hours',now()+interval '24 hours')`,
          [workspaceId,actor.id,botB.id,randomUUID(),randomUUID(),versionsB,{topic:"Bot B topic",summary:"for B"}]);
        for (let i = 0; i < 51; i++) {
          await db.query(`INSERT INTO bot_decisions(workspace_id,owner_member_id,bot_id,id,kind,op_id,run_ref,semantic_key,request_hash,
            source_versions,payload,reason,state,created_at,expires_at)
            VALUES($1,$2,$3,$4,'decision_propose',$5,'r-a','sem-a-'||$8,'h-a-'||$8,$6,$7,'A item','pending',now(),now()+interval '24 hours')`,
            [workspaceId,actor.id,botId,randomUUID(),randomUUID(),versionsA,{topic:"A "+i,summary:"for A"},String(i)]);
        }
        const filteredInbox = (await call("/bots/inbox?limit=50&botId="+botB.id,page)).data;
        assert.ok(filteredInbox.items.some((it:{botId:string;title:string}) => it.botId===botB.id && it.title==="Bot B topic"));
        const filteredDecs = (await call("/bots/decisions?status=pending&botId="+botB.id,page)).data;
        assert.ok(filteredDecs.decisions.some((d:{botId:string;reason:string}) => d.botId===botB.id && d.reason==="B item"));
      });

      await t.test("extract-context-batch packs dirty threads and cancel endpoint aborts active run cleanly", async () => {
        const dev = await proof("123456abcd98");
        const created = (await call("/bots/runs", dev, { kind: "crm_daily", operationId: randomUUID() })).data.run;
        const cancelled = (await call("/bots/runs/" + created.id + "/cancel", web, {})).data;
        assert.equal(cancelled.state, "cancelled");
        assert.equal(cancelled.terminalReason, "cancelled");

        // Batch-extract two bound threads from the same active account.
        const meNow = await getMe();
        const activeAcc = meNow.ownAccounts.find((x: { approved: boolean; status: string }) => x.approved && x.status === "active");
        assert.ok(activeAcc);
        const peer1 = "batch-peer-1@s.whatsapp.net";
        const peer2 = "batch-peer-2@s.whatsapp.net";
        await sync(user, { waAccountId: activeAcc.id, messages: [
          { peerJid: peer1, dir: "in", externalMsgId: "m-b1-" + randomUUID(), bodyText: "We need 500 kW solar modules to Manila", sentAt: new Date().toISOString() },
          { peerJid: peer2, dir: "in", externalMsgId: "m-b2-" + randomUUID(), bodyText: "Please quote 200 pcs 550W panels CIF Ho Chi Minh", sentAt: new Date().toISOString() },
        ] });
        const custId = (await call("/state", privileged)).data.data.customers.find((c: { disabled?: boolean }) => !c.disabled).id;
        await db.query(`UPDATE chat_threads SET customer_id=$3,dirty_since=now()-interval '1 minute',retry_at=NULL
          WHERE workspace_id=$1 AND wa_account_id=$2 AND peer_jid IN ($4,$5)`, [workspaceId, activeAcc.id, custId, peer1, peer2]);
        const batchRun = (await call("/bots/runs", dev, { kind: "crm_daily", operationId: randomUUID() })).data.run;
        const leased = await claim(dev);
        assert.equal(leased.runId, batchRun.id);
        const lh = lease(leased, dev).h;
        const batchRes = (await call("/bots/runs/" + batchRun.id + "/extract-context-batch", lh, {
          operationId: randomUUID(), expectedStep: 0, maxItems: 8,
        })).data;
        assert.equal(batchRes.status, "ready");
        assert.equal(batchRes.items.length, 2);
        for (const item of batchRes.items) {
          await call("/bots/runs/" + batchRun.id + "/jobs/" + item.jobId + "/extract-commit", lh, {
            operationId: item.operationId,
            contextDigest: item.contextDigest,
            schemaVersion: batchRes.schemaVersion,
            result: {
              tagSuggestions: [],
              profileHints: { needs: null, cityPort: null, cycle: null, nextAction: null, nextFollowup: null },
              stageHint: null, followupDraft: null, tierHint: null, customerNameHint: null,
            },
          });
        }
        const doneRes = (await call("/bots/runs/" + batchRun.id + "/extract-context-batch", lh, {
          operationId: randomUUID(), expectedStep: batchRes.stepSeq, maxItems: 8,
        })).data;
        assert.equal(doneRes.status, "done");
        const finalRun = (await call("/bots/runs/" + batchRun.id, web)).data;
        assert.equal(finalRun.state, "completed");
        assert.equal(finalRun.completedCount, 2);
      });

      await t.test("object-scoped bot chats enforce A/B isolation, idempotent upsert, and cross-member access denial", async () => {
        const createdBot = (await call("/bots/profiles", web, { name: "Scope Isolation Bot" })).data;
        const botA = createdBot.bot;
        assert.ok(botA?.id);

        // Create scoped chat for customer:cust-a, append message, and verify re-create is idempotent.
        const chatA1 = (await call(`/bots/profiles/${botA.id}/chats`, web, {
          title: "当前客户 · A",
          contextScopeKey: "customer:cust-a",
        })).data;
        assert.equal(chatA1.contextScopeKey, "customer:cust-a");
        const chatA2 = (await call(`/bots/profiles/${botA.id}/chats`, web, {
          title: "当前客户 · A 重复",
          contextScopeKey: "customer:cust-a",
        })).data;
        assert.equal(chatA2.id, chatA1.id);

        await call(`/bots/chats/${chatA1.id}/messages`, web, { role: "user", content: "Secret for customer A" });

        // Create distinct scoped chat for customer:cust-b and verify strict A/B isolation.
        const chatB = (await call(`/bots/profiles/${botA.id}/chats`, web, {
          title: "当前客户 · B",
          contextScopeKey: "customer:cust-b",
        })).data;
        assert.notEqual(chatB.id, chatA1.id);
        await call(`/bots/chats/${chatB.id}/messages`, web, { role: "user", content: "Secret for customer B" });

        const lookupA = (await call(`/bots/chats/by-scope?botId=${botA.id}&contextScopeKey=customer:cust-a`, web)).data;
        assert.equal(lookupA.chat.id, chatA1.id);
        assert.deepEqual(lookupA.messages.map((m: { content: string }) => m.content), ["Secret for customer A"]);

        const lookupB = (await call(`/bots/chats/by-scope?botId=${botA.id}&contextScopeKey=customer:cust-b`, web)).data;
        assert.equal(lookupB.chat.id, chatB.id);
        assert.deepEqual(lookupB.messages.map((m: { content: string }) => m.content), ["Secret for customer B"]);

        const lookupMissing = (await call(`/bots/chats/by-scope?botId=${botA.id}&contextScopeKey=customer:nonexistent`, web)).data;
        assert.equal(lookupMissing.chat, null);
        assert.deepEqual(lookupMissing.messages, []);

        // Malformed contextScopeKey is rejected with 400.
        await call(`/bots/profiles/${botA.id}/chats`, web, { contextScopeKey: "invalid-prefix:123" }, 400);
        await call(`/bots/chats/by-scope?botId=${botA.id}&contextScopeKey=customer:bad%20space`, web, undefined, 400);

        // Another member (admin) cannot read, bind, or append into member user's scoped Bot chats.
        await call(`/bots/chats/by-scope?botId=${botA.id}&contextScopeKey=customer:cust-a`, privileged, undefined, 403);
        await call(`/bots/chats/${chatA1.id}/messages`, privileged, undefined, 404);
        await call(`/bots/chats/${chatA1.id}/messages`, privileged, { role: "user", content: "hijack" }, 404);
        await call(`/bots/profiles/${botA.id}/chats`, privileged, { contextScopeKey: "customer:cust-a" }, 404);
      });

      await t.test("PAUL-34 role templates enforce zero-DDL presets, boss_distiller admin-only read-only guard, and meta_json.trace persistence", async () => {
        // Non-admin can create specialist templates (outbound_hunter / quote_desk) with minimal propose grants
        const hunterRes = (await call("/bots/profiles", web, {
          rolePresetId: "outbound_hunter",
          companyId: "factory-led",
          materialTags: ["LED", "东南亚"],
        })).data;
        assert.equal(hunterRes.bot.presetKind, "custom");
        assert.equal(hunterRes.bot.name, "海外主动获客专员");
        assert.equal(hunterRes.bot.roleTemplate?.presetId, "outbound_hunter");
        assert.equal(hunterRes.bot.roleTemplate?.companyId, "factory-led");
        assert.deepEqual(hunterRes.bot.roleTemplate?.materialTags, ["LED", "东南亚"]);
        assert.equal(hunterRes.bot.coreGrants?.writeMode, "propose");
        assert.equal(hunterRes.bot.coreGrants?.allowProposals, true);
        assert.equal(hunterRes.bot.coreGrants?.modules.prospecting, true);
        assert.equal(hunterRes.bot.coreGrants?.modules.orders, false);
        assert.equal(hunterRes.bot.coreGrants?.allowAllCompanies, false);
        assert.deepEqual(hunterRes.bot.coreGrants?.companyIds, ["factory-led"]);

        // Non-admin attempting boss_distiller MUST receive 403
        await call("/bots/profiles", web, { rolePresetId: "boss_distiller" }, 403);
        await call("/bots/profiles", web, {
          name: "Sneaky Boss",
          roleTemplate: { id: "boss_distiller", presetId: "boss_distiller" },
        }, 403);

        // Admin creating boss_distiller with write capabilities enabled MUST be rejected with 400
        await call("/bots/profiles", privileged, {
          rolePresetId: "boss_distiller",
          capabilities: { crmSync: true, orderPrefill: false, browserAutomation: false },
        }, 400);

        // Pending accountId is rejected on createBotProfile (unified with saveGrants active-only rule)
        const pendingAccId = randomUUID();
        await db.query(
          `INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,'pending-bot-acc@wa','pending')`,
          [pendingAccId, workspaceId, admin.data.user.id],
        );
        await call("/bots/profiles", privileged, {
          rolePresetId: "quote_desk",
          accountIds: [pendingAccId],
        }, 403);

        // Admin creating boss_distiller succeeds with strict read-only grants, capabilities all false, and tailored skills
        const bossRes = (await call("/bots/profiles", privileged, {
          rolePresetId: "boss_distiller",
        })).data;
        assert.equal(bossRes.bot.presetKind, "custom");
        assert.equal(bossRes.bot.name, "经营参谋与销冠蒸馏官");
        assert.equal(bossRes.bot.roleTemplate?.presetId, "boss_distiller");
        assert.equal(bossRes.bot.coreGrants?.writeMode, "propose");
        assert.equal(bossRes.bot.coreGrants?.allowProposals, false);
        assert.deepEqual(bossRes.bot.capabilities, {
          crmSync: false,
          orderPrefill: false,
          browserAutomation: false,
        });
        assert.deepEqual(bossRes.bot.enabledSkillIds, [
          "vela-builtin-vela-crm-analyst",
          "vela-builtin-vela-followup-strategist",
        ]);

        // Even admin cannot widen boss_distiller grants or capabilities or strip its roleTemplate via PATCH
        const badGrants = {
          ...bossRes.bot.coreGrants,
          writeMode: "direct",
          allowProposals: true,
        };
        await call(`/bots/profiles/${bossRes.bot.id}/grants`, privileged, {
          expectedScopeVersion: bossRes.bot.scopeVersion,
          coreGrants: badGrants,
        }, 400, "PATCH");
        await call(`/bots/profiles/${bossRes.bot.id}`, privileged, {
          capabilities: { crmSync: true, orderPrefill: false, browserAutomation: false },
        }, 400, "PATCH");
        await call(`/bots/profiles/${bossRes.bot.id}`, privileged, {
          capabilities: { crmSync: false, orderPrefill: true, browserAutomation: false },
        }, 400, "PATCH");
        await call(`/bots/profiles/${bossRes.bot.id}`, privileged, {
          capabilities: { crmSync: false, orderPrefill: false, browserAutomation: true },
        }, 400, "PATCH");
        await call(`/bots/profiles/${bossRes.bot.id}`, privileged, {
          roleTemplate: { id: "quote_desk", presetId: "quote_desk" },
        }, 400, "PATCH");

        // Attaching boss_distiller to an existing direct-write profile via PATCH downgrades grants & capabilities to read-only
        const customDirect = (await call("/bots/profiles", privileged, {
          name: "原可写助手",
          capabilities: { crmSync: true, orderPrefill: true, browserAutomation: true },
        })).data.bot;
        assert.equal(customDirect.coreGrants?.writeMode, "direct");
        const convertedBoss = (await call(`/bots/profiles/${customDirect.id}`, privileged, {
          roleTemplate: { id: "boss_distiller", presetId: "boss_distiller" },
        }, 200, "PATCH")).data;
        assert.equal(convertedBoss.roleTemplate?.presetId, "boss_distiller");
        assert.equal(convertedBoss.coreGrants?.writeMode, "propose");
        assert.equal(convertedBoss.coreGrants?.allowProposals, false);
        assert.deepEqual(convertedBoss.capabilities, {
          crmSync: false,
          orderPrefill: false,
          browserAutomation: false,
        });

        // Non-admin cannot attach boss_distiller via PATCH on their own profile either
        await call(`/bots/profiles/${hunterRes.bot.id}`, web, {
          roleTemplate: { id: "boss_distiller", presetId: "boss_distiller" },
        }, 403, "PATCH");

        // Persisted meta_json.trace round-trips on assistant messages
        const tracePayload = {
          runId: "run-trace-1",
          steps: [
            {
              name: "kb_search",
              label: "检索企业知识库",
              status: "done",
              startedAt: "2026-12-30T10:00:00.000Z",
              finishedAt: "2026-12-30T10:00:00.900Z",
            },
          ],
          usage: { inputTokens: 840, outputTokens: 190 },
        };
        const savedMsg = (await call(`/bots/chats/${hunterRes.homeChat.id}/messages`, web, {
          role: "assistant",
          content: "已完成潜客初筛。",
          trace: tracePayload,
        })).data;
        assert.deepEqual(savedMsg.message.trace, tracePayload);
        const listed = (await call(`/bots/chats/${hunterRes.homeChat.id}/messages`, web)).data;
        assert.deepEqual(listed.messages.at(-1).trace, tracePayload);
      });
    });
  } finally {
    await app.close();
  }
});

test("local schedule uses calendar days across time zones, DST gaps and repeated times", async () => {
  const { dayKey, nextDue } = await import("./scheduler.ts");
  const now = new Date("2030-06-01T16:30:00Z");
  assert.equal(dayKey(now, "Asia/Ho_Chi_Minh"), "2030-06-01");
  assert.equal(dayKey(now, "Invalid/Zone"), "2030-06-02");
  for (const [zone, instant, local, due] of [
    ["Asia/Ho_Chi_Minh", "2030-06-01T16:30Z", "00:00", "2030-06-01T17:00Z"],
    ["Invalid/Zone", "2030-06-01T16:30Z", "00:00", "2030-06-02T16:00Z"],
    ["Asia/Kathmandu", "2026-01-01T00:00Z", "12:00", "2026-01-01T06:15Z"],
    ["Europe/Berlin", "2026-03-28T12:00Z", "12:00", "2026-03-29T10:00Z"],
    ["America/New_York", "2026-03-08T05:00Z", "02:30", "2026-03-08T07:30Z"],
    ["America/New_York", "2026-11-01T04:00Z", "01:30", "2026-11-01T05:30Z"],
    ["America/New_York", "2026-11-01T05:30Z", "01:30", "2026-11-02T06:30Z"],
  ]) assert.deepEqual(nextDue(new Date(instant), local, zone), new Date(due), zone + " " + instant);
});
