import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initialWorkspace } from "../../src/domain.ts";
import { create } from "../../src/customers.ts";
import type { BotClaimResponse } from "../../src/bot-types.ts";

test("Bots API and CRM on isolated PostgreSQL", async t => {
  const root = await mkdtemp(join(tmpdir(), "trade-bots-"));
  const bin = process.env.QUOTE_PG_BIN || "/opt/homebrew/opt/postgresql@17/bin";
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
        await c.query(legacy);
        await c.query("ALTER TABLE crm_extraction_jobs RENAME CONSTRAINT crm_extraction_jobs_status_check TO old_status");
        await c.query(`INSERT INTO crm_extraction_jobs(workspace_id,id,account_id,thread_id,customer_id,binding_generation,
          extractor_version,status,input_digest,actor_id) VALUES('old','old',gen_random_uuid(),gen_random_uuid(),'buyer','1',
          'crm-extract-v1','completed','digest','test')`);
      });
      for (let i = 0; i < 2; i++) await store.transaction(async c => {
        await c.query("SET LOCAL search_path TO prior");
        await c.query(sql);
        assert.deepEqual((await c.query("SELECT origin,status FROM crm_extraction_jobs")).rows,
          [{ origin: "legacy", status: "completed" }]);
      });
      assert.equal((await db.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'bot_%'")).rows[0].n, 6);
      t.diagnostic((await db.query("SHOW server_version")).rows[0].server_version);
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
    async function allow() {
      const me = await getMe();
      const approvedAccounts = [{ accountId, aclEpoch: me.ownAccounts[0].aclEpoch }];
      await call("/bots/me/policy", A, { expectedVersion: me.policy.version, approvedAccounts, desktopConfirmed: true }, 200, "PATCH");
    }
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
      return { step, h, root, context, job, release };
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

    await t.test("open, anonymous, other owner, no proof, CAS, pause and kill switches", async () => {
      await call("/bots/me", {}, undefined, 401);
      process.env.QUOTE_OPEN_ACCESS = "1";
      await call("/bots/me", web, undefined, 403);
      process.env.QUOTE_OPEN_ACCESS = "0";
      await call("/bots/runs", privileged, manual(threadId), 404);
      await call("/bots/claim", web, {}, 403);
      await call("/bots/claim", { ...A, "X-Bot-Device-Token": "wrong" }, {}, 403);
      await call("/bots/devices", { cookie: web.cookie }, {}, 403);
      const mine = await getMe();
      assert.ok(!JSON.stringify(mine).includes(A["X-Bot-Device-Token"]));
      assert.ok(!JSON.stringify(mine).includes("tokenHash"));
      const expectedVersion = mine.policy.version;
      const update = { expectedVersion, approvedAccounts: [{ accountId, aclEpoch: 1 }], desktopConfirmed: true };
      await call("/bots/me/policy", web, update, 403, "PATCH");
      await call("/bots/me/policy", privileged, { ...update, expectedVersion: 1 }, 404, "PATCH");
      await call("/bots/me/policy", A, { ...update, desktopConfirmed: false }, 403, "PATCH");
      await allow();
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
        { ...silent, profileHints: { needs: "unverified" } }, { ...silent, stageHint: { stage: "S2" } },
        { ...silent, followupDraft: { summary: "empty", detail: "", evidence: [] } }]) await commit(result, 422);
      assert.equal((await db.query("SELECT * FROM crm_extraction_watermarks")).rowCount, 0);
      const serverId = randomUUID();
      const legacy = async (version: string) => db.query(`INSERT INTO crm_ai_suggestions(workspace_id,id,entity_type,entity_id,
        tag_id,dedupe_key,evidence_version,evidence_refs,account_id) VALUES($1,$2,'customer',$3,$4,$5,$6,$7,$8)`,
        [workspaceId, serverId, customer.id, tag.tagId, "tag:" + tag.tagId, version,
          JSON.stringify([{ kind: "message", accountId, threadId, messageId, platform: "whatsapp" }]), accountId]);
      const receipt = await commit(valid);
      await legacy(receipt.resultVersion);
      assert.equal(receipt.actionableCount, 1);
      for (const replay of await Promise.all(Array.from({ length: 10 }, () => commit(valid)))) assert.deepEqual(replay, receipt);
      await commit(silent, 409);
      assert.equal((await db.query("SELECT completed_count FROM bot_runs")).rows[0].completed_count, 1);
      const review = (await call("/bots/review?limit=1", web)).data;
      assert.equal(review.pendingCount, 2);
      assert.equal(review.groups[0].pendingCount, 2);
      assert.ok(review.nextCursor);
      const page = (await call("/bots/review?cursor=" + review.nextCursor, web)).data;
      assert.equal(page.items.length, 1);
      assert.notEqual(page.items[0].id, review.items[0].id);
      assert.equal(page.nextCursor, null);
      await call("/bots/review?cursor=invalid", web, undefined, 400);
      const local = (await db.query("SELECT id FROM crm_ai_suggestions WHERE source_job_id IS NOT NULL")).rows[0];
      await decide(local.id, receipt.resultVersion, 200);
      assert.equal((await db.query("SELECT status FROM crm_ai_suggestions WHERE id=$1", [serverId])).rows[0].status, "invalidated");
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
      const receipt = await first.commit(valid);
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
      assert.equal((await getMe()).ownAccounts[0].approvalStale, true);
      await transfer.commit(silent, 409);
      await moved.release();
      await allow();
      const late = await run(threadId), attachment = await late.job();
      const media = randomUUID(), rev = (await dirty()).source_rev;
      await db.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,filename,size_bytes,status)
        VALUES($1,$2,$3,$4,'file.pdf',4,'pending')`, [media, workspaceId, accountId, messageId]);
      const blocker = await db.connect();
      let upload: Promise<unknown> | undefined;
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT id FROM chat_threads WHERE id=$1 FOR UPDATE", [threadId]);
        upload = saveMedia(user, media, hash("test"), { mime: "application/pdf", sizeBytes: 4 });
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
      await allow();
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
      await call("/bots/me/policy", web, { expectedVersion: p.version, enabled: true }, 403, "PATCH");
      const { data } = await call("/bots/me/policy", A, { expectedVersion: p.version, enabled: true,
        desktopConfirmed: true, dailyCap: 1 }, 200, "PATCH");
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
    await t.test("transferred approved accounts do not block Web narrowing or desktop expansion (BLOCKER-1)", async () => {
      const C = await proof("abcdef123458");
      const acc1 = randomUUID(), acc2 = randomUUID(), foreign = randomUUID();
      await db.query(`INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES
        ($1,$4,$5,'wa-ghost-1','active'),($2,$4,$5,'wa-ghost-2','active'),($3,$4,$6,'wa-foreign','active')`,
        [acc1, acc2, foreign, workspaceId, user.id, admin.data.user.id]);
      const me0 = await getMe();
      const acc0Epoch = me0.ownAccounts.find((a: { id: string; aclEpoch: number }) => a.id === accountId).aclEpoch;
      // Approve accountId + acc1 on desktop.
      await call("/bots/me/policy", C, {
        expectedVersion: me0.policy.version,
        approvedAccounts: [{ accountId, aclEpoch: acc0Epoch }, { accountId: acc1, aclEpoch: 1 }],
        desktopConfirmed: true,
      }, 200, "PATCH");
      // Admin transfers acc1 away to admin.
      await changeStatus(admin.data.user, acc1, "active", admin.data.user.id);
      const meAfterTransfer = await getMe();
      assert.equal(meAfterTransfer.ownAccounts.some((a: { id: string }) => a.id === acc1), false);
      // Brand-new foreign account still rejected with 404.
      await call("/bots/me/policy", C, {
        expectedVersion: meAfterTransfer.policy.version,
        approvedAccounts: [{ accountId, aclEpoch: acc0Epoch }, { accountId: foreign, aclEpoch: 1 }],
        desktopConfirmed: true,
      }, 404, "PATCH");
      // Desktop adding acc2 succeeds even if stale ghost acc1 is still included, and drops ghost acc1.
      const expanded = (await call("/bots/me/policy", C, {
        expectedVersion: meAfterTransfer.policy.version,
        approvedAccounts: [{ accountId, aclEpoch: acc0Epoch }, { accountId: acc1, aclEpoch: 1 }, { accountId: acc2, aclEpoch: 1 }],
        desktopConfirmed: true,
      }, 200, "PATCH")).data;
      assert.deepEqual(expanded.approvedAccounts.map((a: { accountId: string }) => a.accountId).sort(), [accountId, acc2].sort());
      // Transfer acc2 away too, then Web narrowing succeeds (both with and without ghost acc2) and drops ghost.
      await changeStatus(admin.data.user, acc2, "active", admin.data.user.id);
      const narrowed = (await call("/bots/me/policy", web, {
        expectedVersion: expanded.version,
        approvedAccounts: [{ accountId: acc2, aclEpoch: 1 }],
      }, 200, "PATCH")).data;
      assert.deepEqual(narrowed.approvedAccounts, []);
      // Restore approval of accountId for subsequent tests.
      await call("/bots/me/policy", C, {
        expectedVersion: narrowed.version,
        approvedAccounts: [{ accountId, aclEpoch: acc0Epoch }],
        desktopConfirmed: true,
      }, 200, "PATCH");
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
      const meBeforeAttach = await getMe();
      await call("/bots/me/policy", D, {
        expectedVersion: meBeforeAttach.policy.version,
        attachmentMode: "authorized",
        desktopConfirmed: true,
      }, 200, "PATCH");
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
      await call("/bots/me/policy", web, { expectedVersion: (await getMe()).policy.version, attachmentMode: "off" }, 200, "PATCH");
      await call("/bots/devices/" + D["X-Bot-Device-Id"], web, {}, 200, "DELETE");
    });

    await t.test("Orca-aligned custom Bots workspace: seed example, CRUD, multi-chats, messages, automations and member isolation", async () => {
      // First load auto-seeds 1 editable example Bot (CRM 助手) + homeChat + 1 daily automation
      const ws1 = (await call("/bots/workspace", web)).data;
      assert.equal(ws1.bots.length, 1);
      assert.equal(ws1.bots[0].name, "CRM 助手");
      assert.equal(ws1.chats.length, 1);
      assert.equal(ws1.chats[0].isHome, true);
      assert.equal(ws1.automations.length, 1);
      assert.equal(ws1.automations[0].kind, "crm_daily");

      // Rename example bot & edit soul/memory/MCPs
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

      // Automations CRUD
      const auto = (await call(`/bots/profiles/${created.bot.id}/automations`, web, {
        name: "午间整理",
        prompt: "汇总今日报价要点",
        scheduleKind: "daily",
        localTime: "12:30",
        enabled: true,
      }, 200, "POST")).data;
      assert.equal(auto.name, "午间整理");
      const autoUpdated = (await call(`/bots/automations/${auto.id}`, web, {
        enabled: false,
        markRun: true,
        lastStatus: "已完成",
      }, 200, "PATCH")).data;
      assert.equal(autoUpdated.enabled, false);
      assert.ok(autoUpdated.lastRunAt);

      // Cross-member isolation: admin cannot read or mutate user's bots/chats/messages/automations
      await call(`/bots/profiles/${created.bot.id}`, privileged, { name: "stolen" }, 404, "PATCH");
      await call(`/bots/chats/${secondChat.id}/messages`, privileged, undefined, 404, "GET");
      await call(`/bots/automations/${auto.id}`, privileged, {}, 404, "DELETE");

      // Delete non-home chat, clear home chat, delete custom bot
      await call(`/bots/chats/${secondChat.id}`, web, {}, 200, "DELETE");
      await call(`/bots/chats/${created.homeChat.id}`, web, {}, 200, "DELETE");
      await call(`/bots/automations/${auto.id}`, web, {}, 200, "DELETE");
      await call(`/bots/profiles/${created.bot.id}`, web, {}, 200, "DELETE");

      // Deleting the last bot must NOT re-seed on next /workspace call
      await call(`/bots/profiles/${ws1.bots[0].id}`, web, {}, 200, "DELETE");
      const wsEmpty = (await call("/bots/workspace", web)).data;
      assert.equal(wsEmpty.bots.length, 0);
    });
  } finally {
    await app.close();
  }
});
