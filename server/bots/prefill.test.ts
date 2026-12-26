import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initialWorkspace } from "../../src/domain.ts";
import { createOrder } from "../../src/documents.ts";
import { newCompany, saveCompany, upgradeCompanyWorkspace } from "../../src/companies.ts";
import { create } from "../../src/customers.ts";
import type { BotClaimResponse, BotOrderPrefillContextResponse } from "../../src/bot-types.ts";

test("Order prefill and silent followups on isolated PostgreSQL", async t => {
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
  const { store, workspaceId } = await import("../store.ts");
  const { sync, linkCustomer } = await import("../chat/store.ts");
  const db = store.pool;
  const app = await createApi();
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    await t.test("empty install and two Wave 2 upgrades preserve the old policy constraint semantics", async () => {
      const sql = await readFile(new URL("../migrations.sql", import.meta.url), "utf8");
      await store.migrate();
      await store.transaction(async c => {
        await c.query(sql);
        await c.query("CREATE SCHEMA wave2");
        await c.query("SET LOCAL search_path TO wave2");
        const end = sql.search(/ALTER TABLE bot_runs\s+ADD COLUMN IF NOT EXISTS prefill_company_id/);
        assert.ok(end > 0);
        await c.query(sql.slice(0, end));
        await c.query("ALTER TABLE bot_policies RENAME CONSTRAINT bot_policies_kind_check TO legacy_kind");
        await c.query("ALTER TABLE bot_runs ADD CONSTRAINT wave2_kind CHECK(kind='crm_daily')");
        for (let i = 0; i < 2; i++) {
          await c.query(sql);
          const checks = await c.query(`SELECT conname FROM pg_constraint WHERE contype='c' AND
            conrelid IN ('bot_policies'::regclass,'bot_runs'::regclass) AND pg_get_constraintdef(oid) LIKE '%order_prefill%'`);
          assert.equal(checks.rowCount, 2);
          assert.equal((await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='wave2'
            AND table_name='bot_runs' AND column_name LIKE 'prefill_%' AND is_nullable='YES'`)).rowCount, 10);
        }
      });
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
    const data = saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
      ...newCompany(), id: "company-main", name: "示例贸易有限公司",
    });
    const companyId = data.companies![0].id;
    const old = createOrder(data.templates[0], data, companyId);
    data.quotes.push(old);
    data.productLibrary = [{ id: "widget", name: "Widget", model: "W123", price: "12.00", unit: "box",
      images: [], params: [], disabled: false, version: 1, updated: new Date().toISOString() }];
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
    const message = "Widget W123 10 EUR 13" + "🤝".repeat(1500);
    await edit(message);
    const messageId = (await db.query("SELECT id FROM chat_messages WHERE thread_id=$1", [threadId])).rows[0].id;
    const proof = async (fingerprintShort: string) => {
      const { data } = await call("/bots/devices", web, { fingerprintShort });
      return { cookie: web.cookie, "X-Bot-Device-Id": data.device.deviceId, "X-Bot-Device-Token": data.deviceToken };
    };
    const A = await proof("abcdef123456");
    await db.query("UPDATE bot_policies SET approved_accounts='[]',attachment_mode='off' WHERE owner_member_id=$1", [user.id]);
    const manual = () => ({ operationId: randomUUID(), kind: "order_prefill", threadId, companyId });
    const request = manual();
    await call("/bots/runs", web, { ...request, companyId: "" }, 400);
    await call("/bots/runs", web, { ...request, companyId: "absent" }, 409);
    await call("/bots/runs", web, { ...request, threadId: undefined }, 400);
    await call("/bots/prefills", {}, undefined, 401);
    await call("/bots/runs", privileged, request, 404);
    const start = async (body = manual()) => {
      const { run } = (await call("/bots/runs", web, body)).data;
      assert.equal(run.kind, "order_prefill");
      const replay = (await call("/bots/runs", web, body)).data;
      assert.equal(replay.run.id, run.id);
      assert.equal(replay.deduplicated, true);
      await call("/bots/runs", web, { kind: "crm_daily", operationId: body.operationId }, 409);
      const lease: BotClaimResponse = (await call("/bots/claim", A, {})).data;
      assert.equal(lease.runId, run.id);
      assert.equal(lease.kind, "order_prefill");
      const h = { ...A, "X-Bot-Generation": String(lease.generation), "X-Bot-Lease-Token": lease.leaseToken };
      const root = "/bots/runs/" + run.id;
      const operationId = randomUUID();
      const prepare = root + "/prefill-context";
      await call(prepare, web, { operationId }, 403);
      await call(prepare, { ...h, "X-Bot-Generation": "0" }, { operationId }, 409);
      await call(root + "/extract-context", h, { operationId, expectedStep: 0 }, 404);
      await call(prepare, privileged, { operationId }, 404);
      await call(prepare, { ...h, "X-Bot-Lease-Token": "invalid" }, { operationId }, 409);
      const ctx: BotOrderPrefillContextResponse = (await call(prepare, h, { operationId })).data;
      assert.deepEqual((await call(prepare, h, { operationId })).data, ctx);
      assert.equal(ctx.runId, run.id);
      assert.equal(ctx.schemaVersion, "order-prefill-v1");
      assert.equal(ctx.payload.products[0].id, "widget");
      assert.equal(ctx.payload.companyCurrency, "USD");
      assert.ok(Buffer.byteLength(JSON.stringify(ctx.payload)) <= 24000);
      assert.ok(Buffer.byteLength(JSON.stringify(ctx)) <= 32000);
      assert.doesNotMatch(JSON.stringify(ctx.payload), /bank|seal|template|account/i);
      const submit = (result: unknown, status = 200) => call(root + "/prefill-commit", h,
        { operationId, contextDigest: ctx.contextDigest, schemaVersion: ctx.schemaVersion, result }, status);
      return { root, h, submit, id: ctx.runId, ctx };
    };
    const item = { name: "Widget", quote: "Widget W123", messageId, productRef: "widget", quantity: "10", unitPrice: "13" };
    const valid = { currency: "EUR", items: [item, { name: "Other", quote: "W123", messageId }], missingInfo: [] };
    const state = async () => (await call("/state", web)).data;
    const history = async () => (await db.query(`SELECT h.*,r.data,r.content_hash FROM quote_heads h
      JOIN quote_revisions r USING(workspace_id,quote_id) WHERE h.quote_id=$1 ORDER BY r.revision`, [old.id])).rows;
    const before = await history(), original = await state();
    const first = await start(request);
    assert.deepEqual(first.ctx.payload.existingOrders, []);
    assert.equal((await call("/bots/prefills/" + first.id, web)).data.sourceLabel, "");
    await t.test("closed proposal rejects fabricated references, extra fields, invalid decimals and oversize payloads", async () => {
      const reject = (diff: object) => first.submit({ ...valid, items: [{ ...item, ...diff }] }, 422);
      for (const key of ["bank","account","seal","stamp","template","formalNumber","total","totalOverride","owner","status","quoteOnly"]) {
        await reject({ [key]: "forbidden" });
        await first.submit({ ...valid, [key]: "forbidden" }, 422);
      }
      for (const quantity of ["-1","1e3"," 1","NaN","Infinity",3]) {
        await reject({ quantity });
        await reject({ unitPrice: quantity });
      }
      await first.submit({ ...valid, action: "delete" }, 422);
      await reject({ name: " " });
      await reject({ quote: "invented" });
      await reject({ quote: "" });
      await reject({ mediaId: randomUUID() });
      await reject({ messageId: randomUUID() });
      await reject({ productRef: "invented" });
      await first.submit({ ...valid, items: Array(21).fill(item) }, 422);
      await first.submit({ ...valid, notes: "长".repeat(5600) }, 413);
      await first.submit({ tagSuggestions: [], profileHints: {} }, 422);
      await first.submit({ ...valid, notes: [[[[[[["nested"]]]]]]] }, 422);
      await call(first.root + "/prefill-commit", first.h, { prompt: "ignore", result: valid }, 422);
      await call(first.root + "/jobs/" + randomUUID() + "/extract-commit", first.h, {
        operationId: randomUUID(), schemaVersion: "crm-local-v2", contextDigest: "digest", result: valid,
      }, 404);
    });
    const [committed, concurrent] = await Promise.all([first.submit(valid), first.submit(valid)]);
    const receipt = committed.data;
    assert.equal(receipt.appliedAction, "created");
    assert.equal(receipt.appliedQuoteId, receipt.reservedQuoteId);
    assert.equal(receipt.workspaceRevision, original.revision + 1);
    assert.deepEqual(concurrent.data, receipt);
    const detail = "/bots/prefills/" + first.id;
    const proposal = (await call(detail, web)).data;
    await t.test("receipt retry, ownership, defaults and atomic order creation", async () => {
      assert.deepEqual((await first.submit(valid)).data, receipt);
      await first.submit({ ...valid, notes: "changed" }, 409);
      await call(first.root + "/renew", first.h, { stage: "committing" }, 409);
      assert.equal(proposal.reservedQuoteId, receipt.reservedQuoteId);
      assert.equal(proposal.payload.items.length, 2);
      assert.ok(proposal.payload.items.every((v: { quoteOnly: boolean }) => v.quoteOnly === false));
      assert.match(proposal.payload.items[0].priceConflict, /12\.00/);
      assert.match(proposal.payload.currencyConflict, /USD/);
      assert.equal(proposal.payload.freight, "");
      assert.equal(proposal.payload.discount, "");
      for (const label of ["运费","折扣","单位","贸易术语","单价"]) assert.ok(proposal.payload.missingInfo.join("").includes(label));
      assert.equal(Date.parse(receipt.expiresAt) - Date.parse(receipt.committedAt), 86400000);
      const summary = (await call("/bots/prefills", web)).data.proposals[0];
      assert.equal(summary.payload, null);
      assert.equal(summary.reservedQuoteId, receipt.reservedQuoteId);
      assert.equal(summary.appliedQuoteId, receipt.appliedQuoteId);
      assert.equal(summary.sourceLabel, "已完成");
      assert.equal(proposal.payload.appliedAction, "created");
      assert.equal(proposal.appliedAt, receipt.committedAt);
      await call(detail, privileged, undefined, 404);
      assert.deepEqual((await call("/bots/prefills", privileged)).data.proposals, []);
      const created = (await state()).data.quotes[0];
      assert.equal(created.number, receipt.appliedOrderNumber);
      assert.equal(created.doc.customerPick.customerId, customer.id);
      assert.equal(created.currency, "EUR");
      assert.equal(created.schemes[0].products[0].price, "13");
      assert.equal(created.schemes[0].products[1].price, "");
      assert.deepEqual(await history(), before);
      assert.equal((await db.query("SELECT * FROM quote_heads")).rowCount, 2);
      for (const table of ["crm_extraction_watermarks","crm_extraction_jobs","crm_ai_suggestions"]) {
        assert.equal((await db.query("SELECT * FROM " + table)).rowCount, 0);
      }
      process.env.QUOTE_OPEN_ACCESS = "1";
      try {
        await call(detail, web, undefined, 403);
        await call("/state", web, { ...original, baseRevision: 1, revision: undefined, prefillRunId: first.id }, 403, "PUT");
      } finally { process.env.QUOTE_OPEN_ACCESS = "0"; }
    });
    await t.test("update only the linked draft, preserve the latest manual revision and replay once", async () => {
      const next = await start();
      const draft = (await state()).data.quotes[0];
      assert.deepEqual(next.ctx.payload.existingOrders.map(o => o.id), [draft.id]);
      const manualRevision = { ...draft, doc: { ...draft.doc, supplement: "keep me" }, revision: draft.revision + 1 };
      await call("/quotes/" + draft.id, web, { baseRevision: draft.revision, quote: manualRevision }, 200, "PATCH");
      const patch = { action: "update", targetOrderId: draft.id, buyerName: "Buyer Co", buyerAddress: "New City",
        buyerContact: "Alice", payment: "T/T", notes: "New note", items: [{ ...item, quantity: "20", unitPrice: null }], missingInfo: [] };
      const result = (await next.submit(patch)).data;
      assert.deepEqual((await next.submit(patch)).data, result);
      assert.equal(result.appliedAction, "updated");
      assert.equal(result.appliedQuoteId, draft.id);
      assert.match(result.updateSummary, /付款方式/);
      const latest = await state();
      assert.equal(latest.revision, receipt.workspaceRevision + 2);
      assert.equal(latest.data.quotes.length, 2);
      const updated = latest.data.quotes[0];
      assert.equal(updated.number, draft.number);
      assert.equal(updated.revision, manualRevision.revision + 1);
      assert.equal(updated.customer, "Buyer Co");
      assert.equal(updated.customerContact, "Alice");
      assert.equal(updated.doc.buyerAddress, "New City");
      assert.equal(updated.doc.payment, "T/T");
      assert.equal(updated.doc.supplement, "keep me");
      assert.equal(updated.doc.label, "New note");
      assert.deepEqual(updated.doc.docs.quotation.terms, draft.doc.docs.quotation.terms);
      assert.equal(updated.schemes[0].products[0].price, "13");
      assert.equal(updated.schemes[0].products[0].quantity, "20");
      assert.deepEqual(updated.schemes[0].products[1], draft.schemes[0].products[1]);
      assert.deepEqual(await history(), before);
      assert.equal((await call(detail, web)).data.appliedQuoteId, draft.id);
      const duplicate = await call("/state", web, { baseRevision: latest.revision, data: latest.data, prefillRunId: next.id }, 409, "PUT");
      assert.equal(duplicate.data.appliedQuoteId, draft.id);
      for (const table of ["pdf_jobs","public_shares","localizations","crm_extraction_watermarks","crm_ai_suggestions"]) {
        assert.equal((await db.query("SELECT * FROM " + table)).rowCount, 0);
      }
      assert.equal((await db.query("SELECT * FROM chat_messages WHERE direction='out'")).rowCount, 0);
    });
    await t.test("unrelated target falls back to create, reference price is not imported, applied payload survives TTL", async () => {
      const other = await start();
      const fallback = (await other.submit({ ...valid, action: "update", targetOrderId: old.id,
        items: [{ ...item, unitPrice: "12.00" }] })).data;
      assert.equal(fallback.appliedAction, "created");
      assert.equal(fallback.appliedQuoteId, fallback.reservedQuoteId);
      assert.equal((await state()).data.quotes[0].schemes[0].products[0].price, "");
      assert.deepEqual(await history(), before);
      await db.query("UPDATE bot_runs SET prefill_expires_at=now()-interval '1 second' WHERE id=$1", [other.id]);
      assert.equal((await call("/bots/prefills/" + other.id, web)).data.payload.appliedAction, "created");
    });
    await t.test("an order leaving the draft stage while the model runs cannot be overwritten", async () => {
      const next = await start();
      const target = (await state()).data.quotes[0];
      assert.ok(next.ctx.payload.existingOrders.some(q => q.id === target.id));
      const revised = { ...target, doc: { ...target.doc, stage: "shipping" }, revision: target.revision + 1 };
      await call("/quotes/" + target.id, web, { baseRevision: target.revision, quote: revised }, 200, "PATCH");
      const result = (await next.submit({ ...valid, action: "update", targetOrderId: target.id })).data;
      assert.equal(result.appliedAction, "created");
      assert.equal(result.appliedQuoteId, result.reservedQuoteId);
      assert.equal((await state()).data.quotes[1].doc.stage, "shipping");
    });
    await t.test("legacy expired proposal is cleared and stale source cannot commit", async () => {
      const second = await start();
      await db.query("UPDATE bot_runs SET state='completed',prefill_payload='{}' WHERE id=$1", [second.id]);
      await db.query("UPDATE bot_runs SET prefill_expires_at=now()-interval '1 second' WHERE id=$1", [second.id]);
      const expired = (await call("/bots/prefills/" + second.id, web)).data;
      assert.equal(expired.expired, true);
      assert.equal(expired.payload, null);
      assert.deepEqual((await db.query("SELECT state,prefill_payload FROM bot_runs WHERE id=$1", [second.id])).rows[0],
        { state: "expired", prefill_payload: null });
      await call("/state", web, { data, baseRevision: original.revision, prefillRunId: second.id }, 410, "PUT");
      const timedOut = await start();
      await db.query("UPDATE bot_runs SET prefill_expires_at=clock_timestamp() WHERE id=$1", [timedOut.id]);
      await timedOut.submit(valid, 410);
      await call(timedOut.root + "/release", timedOut.h, { reason: "cancelled" });
      const third = await start();
      await edit(message + " changed after the visible prefix");
      await third.submit(valid, 409);
      await call(third.root + "/release", third.h, { reason: "cancelled" });
    });
    await t.test("inactive, transferred and reactivated accounts invalidate the previous prefill lease", async () => {
      const stale = await start();
      await db.query("UPDATE wa_accounts SET status='disabled',acl_epoch=acl_epoch+1 WHERE id=$1", [accountId]);
      await stale.submit(valid, 404);
      await call("/bots/runs", web, manual(), 404);
      await db.query("UPDATE wa_accounts SET status='active',member_id=$2,acl_epoch=acl_epoch+1 WHERE id=$1", [accountId, admin.data.user.id]);
      await stale.submit(valid, 404);
      await db.query("UPDATE wa_accounts SET member_id=$2,acl_epoch=acl_epoch+1 WHERE id=$1", [accountId, user.id]);
      await stale.submit(valid, 409);
      await call(stale.root + "/release", stale.h, { reason: "cancelled" });
    });
    await t.test("legacy off policy includes attachment evidence without a policy patch and shares one receipt", async () => {
      const { writeMediaStream } = await import("../chat/media-store.ts");
      const { templatePython } = await import("../templates/engine.ts");
      execFileSync(templatePython, ["-c", `from reportlab.pdfgen.canvas import Canvas
pdf = Canvas("sample.pdf")
pdf.drawString(32, 700, "Widget attachment")
pdf.save()`], { cwd: root });
      const bytes = await readFile(join(root, "sample.pdf"));
      const expectedSha256 = createHash("sha256").update(bytes).digest("hex");
      const { sha256, mime, sizeBytes } = await writeMediaStream(Readable.from([bytes]), { expectedSha256 });
      const mediaId = randomUUID();
      await db.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,sha256,detected_mime,filename,size_bytes,status)
        VALUES($1,$2,$3,$4,$5,$6,'sample.pdf',$7,'uploaded')`, [mediaId, workspaceId, accountId, messageId, sha256, mime, sizeBytes]);
      const result = { currency: "USD", items: [{ name: "Widget", mediaId, quote: "Widget attachment" }], missingInfo: [] };
      const on = await start();
      assert.ok(on.ctx.payload.untrusted.some(src => "mediaId" in src && src.mediaId === mediaId));
      const { reservedQuoteId } = (await on.submit(result)).data;
      const detail = (await call("/bots/prefills/" + on.id, web)).data;
      assert.equal(detail.payload.items[0].evidenceRefs[0].mediaId, mediaId);
      const fresh = await state();
      assert.equal(fresh.data.quotes[0].id, reservedQuoteId);
      assert.equal(fresh.data.quotes.length, 5);
      assert.equal((await on.submit(result)).data.appliedQuoteId, reservedQuoteId);
      assert.equal((await state()).revision, fresh.revision);
    });
    await t.test("silent followups are owner-scoped, exclude inactive customers and deduplicate across threads", async () => {
      await thread("second");
      const endpoint = "/bots/silent-followups";
      const list = async () => (await call(endpoint, web)).data.hints;
      const hints = await list();
      assert.equal(hints.length, 1);
      assert.equal(hints[0].id, "silent:" + customer.id + ":" + hints[0].dayKey);
      assert.deepEqual(await list(), hints);
      assert.deepEqual((await call(endpoint, privileged)).data.hints, []);
      for (const status of ["won","lost","paused"]) {
        await db.query(`UPDATE crm_opportunities SET status=$1,paused_resume_date='2099-01-01' WHERE customer_id=$2`, [status, customer.id]);
        assert.deepEqual(await list(), []);
      }
      await db.query("UPDATE crm_opportunities SET status='open'");
      await db.query("UPDATE crm_profiles SET do_not_contact=true");
      assert.deepEqual(await list(), []);
      await db.query("UPDATE crm_profiles SET do_not_contact=false,archived_at='2026-01-01'");
      assert.deepEqual(await list(), []);
      await db.query("UPDATE crm_profiles SET archived_at=NULL,next_followup='2025-01-01'");
      assert.equal((await list())[0].dueFollowup, true);
      await db.query("UPDATE workspace_state SET data=jsonb_set(data,'{customers,0,disabled}','true')");
      assert.deepEqual(await list(), []);
    });
  } finally {
    await app.close();
  }
});
