import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initialWorkspace } from "../../src/domain.ts";
import { newCompany, saveCompany, upgradeCompanyWorkspace } from "../../src/companies.ts";
import { create, pickIntoOrder } from "../../src/customers.ts";
import { createOrder } from "../../src/documents.ts";
import type { CrmSnapshot, CrmTimeline } from "../../src/shared/crm-client.ts";

async function unusedPort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const addr = socket.address();
  assert.ok(addr && typeof addr !== "string");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return addr.port;
}

test("CRM sidecar with isolated PostgreSQL and HTTP sessions", async t => {
  const root = await mkdtemp(join(tmpdir(), "trade-kit-crm-"));
  const bin = process.env.QUOTE_PG_BIN || [
    "/opt/homebrew/opt/postgresql@17/bin", "/usr/local/opt/postgresql@17/bin", "C:/Program Files/PostgreSQL/17/bin",
  ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
  const cluster = join(root, "cluster");
  const port = await unusedPort();
  const env = { ...process.env };
  const control = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  let started = false;
  t.after(async () => {
    if (started) control("-m", "fast", "-w", "stop");
    for (const key of ["DATABASE_URL","QUOTE_WORKSPACE_ID","QUOTE_OPEN_ACCESS","QUOTE_CRM_DISABLED"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    await rm(root, { recursive: true, force: true });
  });
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "crm_test", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  control("-l", join(root, "pg.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
  started = true;
  process.env.DATABASE_URL = `postgresql://crm_test@127.0.0.1:${port}/postgres`;
  process.env.QUOTE_WORKSPACE_ID = "crm-test";
  process.env.QUOTE_OPEN_ACCESS = "0";
  delete process.env.QUOTE_CRM_DISABLED;
  const { createApi } = await import("../api.ts");
  const { store, workspaceId } = await import("../store.ts");
  const app = await createApi();
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  try {
    const request = (path: string, cookie: string, body?: unknown, method = body === undefined ? "GET" : "POST",
      headers: Record<string, string> = {}) => fetch(base + "/api" + path, {
      method, headers: { cookie, "content-type": "application/json", ...headers }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    async function expect(status: number, path: string, cookie: string, body?: unknown, method?: string) {
      const r = await request(path, cookie, body, method);
      const json = await r.json();
      assert.equal(r.status, status, path + " " + JSON.stringify(json));
      return json;
    }
    const password = "crm-test-password";
    async function login(name: string, admin = "") {
      if (admin) await expect(200, "/members", admin, { name, password, role: "member" });
      const r = await request(admin ? "/login" : "/setup", "", { name, password });
      assert.equal(r.status, 200);
      return { cookie: r.headers.get("set-cookie")!.split(";")[0], id: (await r.json()).user.id };
    }
    const { cookie: admin, id: adminId } = await login("admin");
    const { cookie: member, id: memberId } = await login("member", admin);
    assert.equal((await expect(200, "/crm/snapshot", admin)).migrated, true);
    const data = saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
      ...newCompany(), id: "company-main", name: "示例贸易有限公司",
    });
    const customer = create({ name: "Buyer", address: "", phone: "", contact: "", email: "", registration: "", note: "",
      crm: { tier: "C", volume: "小单", brands: "样品, 特殊" } });
    const id = customer.id;
    data.customers = [customer, { ...customer, id: "other", name: "Other", disabled: true }];
    data.crmLogs = [{ id: "log", customerId: id, customerName: customer.name, time: "昨天", channel: "邮件",
      actionType: "跟进", summary: "报价", detail: "", owner: "李" }];
    const order = pickIntoOrder(createOrder(data.templates[0], data, "company-main"), customer).order;
    data.quotes.push(order);
    await expect(200, "/state", admin, { baseRevision: 0, data }, "PUT");
    const snapshot = (cookie = admin, query = ""): Promise<CrmSnapshot> => expect(200, "/crm/snapshot" + query, cookie);
    const timeline = (cookie = admin, query = ""): Promise<CrmTimeline> =>
      expect(200, "/crm/customers/" + id + "/timeline" + query, cookie);
    const events = (cookie = admin, query = ""): Promise<CrmTimeline> =>
      expect(200, "/crm/events" + query, cookie);
    const path = "/crm/customers/" + id + "/actions";
    const profile = (tier: string) => ({ kind: "update_profile", customerId: id, patch: { tier } });
    const link = (tagId: string) => ({ kind: "link_tag", link: { entityType: "customer", entityId: id,
      tagId, source: "manual", acceptance: "confirmed", evidenceVersion: "v1" } });
    const event = { id: "note", kind: "followup", customerId: id, visibility: "workspace_shared",
      occurredAt: "2026-01-01T12:00:00Z", evidenceRefs: [], summary: "Confirmed delivery" };
    const actions = (...commands: unknown[]) => ({ commands, opId: randomUUID(), expectedVersions: {} });
    const raw = async () => (await store.pool.query("SELECT * FROM workspace_state")).rows;
    const counts = async () => (await store.pool.query(`SELECT (SELECT count(*) FROM crm_profiles)::int AS profiles,
      (SELECT count(*) FROM crm_events)::int AS events,(SELECT count(*) FROM crm_opportunities)::int AS opportunities,
      (SELECT count(*) FROM crm_tag_links)::int AS links,(SELECT count(*) FROM crm_tag_catalog)::int AS tags`)).rows[0];

    await t.test("read projection and dry run do not persist, migration conserves all rows and is idempotent", async () => {
      const before = await raw();
      const preview = await snapshot();
      assert.equal(preview.migrated, false);
      assert.equal(preview.profiles.length, 2);
      assert.equal((await timeline()).events[0].occurredAt, null);
      assert.equal((await events()).events[0].id, "log");
      assert.equal((await events(admin, "?kind=stage_change")).events.length, 0);
      const dry = await expect(200, "/crm/migrate", admin, { dryRun: true });
      assert.deepEqual(await counts(), { profiles: 0, events: 0, opportunities: 0, links: 0, tags: 0 });
      assert.equal(dry.summary.customers, dry.summary.active + dry.summary.disabled + dry.summary.archived);
      for (let n = 0; n < 2; n++) {
        const result = await expect(200, "/crm/migrate", admin, { dryRun: false });
        assert.deepEqual(result.summary, dry.summary);
        assert.deepEqual(await counts(), { profiles: 2, events: 1, opportunities: 2, links: preview.tagLinks.length, tags: preview.catalog.length });
      }
      assert.deepEqual(await raw(), before);
      assert.equal((await snapshot()).migrated, true);
    });

    await t.test("CRM commits while workspace_state is locked, alongside PATCH and subsequent PUT in another session", async () => {
      const before = await snapshot();
      const card = before.opportunities.find(o => o.customerId === id)!;
      const batch = { ...actions(profile("A"), { kind: "save_opportunity", opportunity: { ...card, stage: "S4" } },
        link("volume:large"), link("role:retailer"), link("role:importer"), { kind: "record_event", event }),
        expectedVersions: before.versions };
      const q = structuredClone(order);
      q.revision++;
      q.doc!.stage = "deal";
      const lock = await store.pool.connect();
      await lock.query("BEGIN");
      await lock.query("SELECT 1 FROM workspace_state FOR UPDATE");
      const patch = expect(200, "/quotes/" + q.id, admin, { baseRevision: order.revision, quote: q }, "PATCH");
      try {
        const receipt = await expect(200, path, member, batch);
        assert.equal(receipt.versions.profiles[id], 2);
        assert.equal(receipt.versions.opportunities[card.id], 2);
      } finally {
        await lock.query("ROLLBACK");
        lock.release();
      }
      const updated = await patch;
      assert.equal((await snapshot()).orderHintsByCustomer[id], "S5");
      const next = { ...data, quotes: [updated.quote, createOrder(data.templates[0], data)] };
      await Promise.all([
        expect(200, "/state", admin, { baseRevision: updated.workspaceRevision, data: next }, "PUT"),
        expect(200, path, member, actions(link("first_source:website"))),
      ]);
      const state = await expect(200, "/state", admin);
      assert.equal(state.revision, 3);
      assert.equal(state.data.customers[0].version, 1);
      assert.equal(state.data.customers[0].crm.tier, "C");
      assert.equal(state.data.quotes.length, 2);
      const saved = await snapshot(member, "?stage=S4&tier=A&tagIds=role%3Aimporter");
      assert.equal(saved.profiles.length, 1);
      assert.equal(saved.summary.byTagId["role:retailer"], 1);
      assert.equal(saved.summary.byTagId["volume:large"], 1);
      assert.equal(saved.summary.byTagId["volume:small"], undefined);
      assert.ok((await timeline()).events.some(e => e.id === "note" && e.actor === "member"));
    });

    await t.test("replays, stale versions, rollback, tag permissions and customer route boundaries", async () => {
      const before = await snapshot();
      const cmd = { ...actions(profile("B")), expectedVersions: { profiles: { [id]: before.versions.profiles[id] } } };
      const results = await Promise.all([expect(200, path, member, cmd), expect(200, path, member, cmd)]);
      assert.deepEqual(results[0], results[1]);
      await expect(409, path, member, { ...cmd, commands: [profile("C")] });
      await expect(200, path, member, actions(profile("A")));
      const stale = await expect(409, path, member, { ...cmd, opId: randomUUID() });
      assert.equal(stale.versions.profiles[id], before.versions.profiles[id] + 2);
      const tag = before.catalog.find(t => t.id === "volume:medium")!;
      const disable = actions({ kind: "save_tag", tag: { ...tag, disabled: true } });
      await expect(403, "/crm/actions", member, disable);
      await expect(403, "/crm/migrate", member, { dryRun: true });
      await expect(200, "/crm/actions", admin, disable);
      await expect(409, "/crm/actions", admin, { ...disable, opId: randomUUID(), expectedVersions: { catalog: before.versions.catalog } });
      const history = await timeline();
      await expect(400, path, member, actions(profile("B"), link(tag.id)));
      await expect(400, path, member, actions(link("unknown")));
      assert.deepEqual(await timeline(), history);
      await expect(404, "/crm/actions", member, actions({ ...profile("A"), customerId: "missing" }));
      await expect(400, path, member, actions({ ...profile("A"), customerId: "other" }));
      await expect(400, path, member, actions({ ...profile("A"), patch: { version: 123 } }));
      await expect(401, "/crm/snapshot", "");
      await expect(404, "/crm/unknown", admin);
      await expect(404, "/crm/unknown", admin, {});
      assert.equal((await request(path, admin, cmd, "POST", { origin: "https://elsewhere.invalid" })).status, 403);
      await expect(413, path, admin, { large: "x".repeat(270000) });
      process.env.QUOTE_CRM_DISABLED = "1";
      await expect(503, "/crm/snapshot", admin);
      await expect(503, path, admin, cmd);
      delete process.env.QUOTE_CRM_DISABLED;
    });

    async function thread(jid: string, owner: string, status = "active", workspace = workspaceId) {
      const accountId = randomUUID(), threadId = randomUUID();
      await store.pool.query("INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,$4,$5)",
        [accountId, workspace, owner, jid, status]);
      await store.pool.query("INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,customer_id) VALUES($1,$2,$3,'peer',$4)",
        [threadId, workspace, accountId, id]);
      async function message(direction: string, hour: number, type = "chat", deleted = false, ack = 1) {
        const msg = randomUUID();
        await store.pool.query(`INSERT INTO chat_messages(id,workspace_id,wa_account_id,thread_id,direction,sent_at,msg_type,deleted_at,ack)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [msg, workspace, accountId, threadId, direction,
          "2026-03-10T" + hour + ":00:00Z", type, deleted ? new Date() : null, ack]);
        return msg;
      }
      return { threadId, accountId, message };
    }

    await t.test("per-thread reply anchors and scoped evidence respect team, workspace and open access", async () => {
      const wa = await thread("wa", memberId);
      const zalo = await thread("zalo:z", memberId);
      const meta = await thread("meta:m", adminId);
      await wa.message("in", 10);
      await wa.message("out", 13);
      const inbound = await zalo.message("in", 11);
      await zalo.message("out", 12, "automated_greeting_message");
      await zalo.message("out", 13, "chat", false, 0);
      await zalo.message("out", 14, "chat", true);
      await zalo.message("in", 15, "chat", true);
      await (await thread("disabled", memberId, "disabled")).message("in", 18);
      await (await thread("foreign", memberId, "active", "foreign")).message("in", 19);
      const otherInbound = await meta.message("in", 16);
      const ref = { platform: "meta", threadId: meta.threadId, accountId: meta.accountId };
      const scoped = actions({ kind: "record_event", event: { ...event, id: "private", visibility: "account_scoped",
        kind: "chat_summary", evidenceRefs: [{ kind: "message", ...ref, messageId: otherInbound }] } });
      await expect(200, path, admin, scoped);
      await expect(403, path, member, scoped);
      const other = actions({ kind: "resolve_reply", ...ref, resolvedInboundMessageId: otherInbound });
      await expect(403, path, member, other);
      assert.equal((await snapshot()).summary.mustReplyThreadCount, 2);
      const mine = (await snapshot(member)).signalsByCustomer[id];
      assert.equal(mine.mustReplyThreadCount, 1);
      assert.equal(mine.lastInboundAt, "2026-03-10T11:00:00.000Z");
      assert.equal(mine.pendingThreads[0].platform, "zalo");
      assert.ok((await timeline()).events.some(e => e.id === "private"));
      assert.ok(!(await timeline(member)).events.some(e => e.id === "private"));
      assert.ok((await events()).events.some(e => e.id === "private"));
      assert.ok(!(await events(member)).events.some(e => e.id === "private"));
      assert.ok((await events(admin, "?kind=chat_summary")).events.every(e => e.kind === "chat_summary"));
      assert.ok((await events(admin, "?customerId=" + encodeURIComponent(id))).events.every(e => e.customerId === id));
      await expect(400, "/crm/events?kind=invalid", admin);
      await expect(404, "/crm/events?customerId=missing", admin);
      const resolve = actions({ kind: "resolve_reply", platform: "zalo", threadId: zalo.threadId,
        accountId: zalo.accountId, resolvedInboundMessageId: inbound });
      await expect(200, path, member, resolve);
      assert.equal((await snapshot(member)).summary.mustReply, 0);
      await zalo.message("in", 17);
      assert.equal((await snapshot(member)).summary.mustReply, 1);
      await expect(409, path, member, { ...resolve, opId: randomUUID() });
      const pending = (await snapshot()).signalsByCustomer[id].pendingThreads;
      assert.equal(pending.length, 2);
      await expect(200, "/crm/actions", admin, actions(...pending.map(({ inboundMessageId, ...thread }) => ({
        kind: "resolve_reply", ...thread, resolvedInboundMessageId: inboundMessageId,
      }))));
      assert.equal((await snapshot()).summary.mustReplyThreadCount, 0);
      await store.pool.query("UPDATE wa_accounts SET status='disabled' WHERE id=$1", [zalo.accountId]);
      await expect(403, path, member, resolve);
      process.env.QUOTE_OPEN_ACCESS = "1";
      try {
        const open = await snapshot("");
        assert.equal(open.summary.mustReply, 0);
        assert.equal(open.signalsByCustomer[id].lastInboundAt, null);
        assert.equal(open.signalsByCustomer[id].silentDays, null);
        assert.ok(!(await timeline("")).events.some(e => e.id === "private"));
        assert.ok(!(await events("")).events.some(e => e.id === "private"));
        await expect(403, path, "", resolve);
      } finally {
        process.env.QUOTE_OPEN_ACCESS = "0";
      }
      const all = await timeline();
      const paged = [];
      let cursor: string | null = null;
      do {
        const page = await timeline(admin, "?limit=2" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
        paged.push(...page.events);
        cursor = page.nextCursor;
      } while (cursor);
      assert.deepEqual(paged, all.events);
      assert.equal(paged.at(-1)?.occurredAt, null);
      const allEvents = await events();
      const pagedEvents = [];
      let evCursor: string | null = null;
      do {
        const page = await events(admin, "?limit=2" + (evCursor ? "&cursor=" + encodeURIComponent(evCursor) : ""));
        pagedEvents.push(...page.events);
        evCursor = page.nextCursor;
      } while (evCursor);
      assert.deepEqual(pagedEvents, allEvents.events);
    });

    await t.test("one atomic suggestion decision, both single dimensions replace confirmed links and migration never reverts", async () => {
      await store.pool.query(`INSERT INTO crm_ai_suggestions(workspace_id,id,entity_type,entity_id,tag_id,dedupe_key,evidence_version)
        VALUES($1,'s','customer',$2,'volume:small','v','ev')`, [workspaceId, id]);
      const decide = { kind: "decide_suggestion", id: "s", status: "accepted", evidenceVersion: "ev" };
      await expect(409, path, member, actions({ ...decide, evidenceVersion: "old" }));
      const responses = await Promise.all([request(path, member, actions(decide)), request(path, member, actions(decide))]);
      assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
      await expect(200, path, admin, actions(link("first_source:referral")));
      await expect(200, "/crm/migrate", admin, { dryRun: false });
      const links = (await snapshot()).tagLinks.filter(t => t.entityId === id);
      assert.deepEqual(links.filter(l => l.tagId.startsWith("volume:")).map(l => [l.source, l.tagId]), [["ai","volume:small"]]);
      assert.deepEqual(links.filter(l => l.tagId.startsWith("first_source:")).map(l => l.tagId), ["first_source:referral"]);
    });

    await t.test("first command imports only its own customer, without persisting other projected versions", async () => {
      const state = await expect(200, "/state", admin);
      state.data.customers.push({ ...customer, id: "new" }, { ...customer, id: "later" });
      await expect(200, "/state", admin, { baseRevision: state.revision, data: state.data }, "PUT");
      const projected = await snapshot();
      const batch = { ...actions({ ...profile("B"), customerId: "new" }), expectedVersions: projected.versions };
      const url = "/crm/customers/new/actions";
      const concurrent = await Promise.all([request(url, member, batch), request(url, member, { ...batch, opId: randomUUID() })]);
      assert.deepEqual(concurrent.map(r => r.status).sort(), [200,409]);
      const result = await snapshot();
      assert.equal(result.versions.profiles.new, 2);
      assert.equal(result.versions.profiles.later, 1);
      assert.equal((await counts()).profiles, 3);
      assert.equal(result.profiles.find(p => p.customerId === "new")?.tier, "B");
      await expect(200, "/crm/migrate", admin, { dryRun: false });
      assert.equal((await counts()).profiles, 4);
      assert.equal((await snapshot()).versions.profiles.new, 2);
    });

    await t.test("unified /api/crm/filing enforces single-thread scope isolation, rejects invalid scopes and deduplicates concurrent triggers", async () => {
      const accMember = randomUUID();
      const accAdmin = randomUUID();
      await store.pool.query(
        `INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,label,status)
         VALUES($1,$2,$3,'8613800001001@s.whatsapp.net','成员账号','active'),
               ($4,$2,$5,'8613800001002@s.whatsapp.net','管理员账号','active')`,
        [accMember, workspaceId, memberId, accAdmin, adminId],
      );
      const tidA = randomUUID(), tidB = randomUUID(), tidGroup = randomUUID(), tidOther = randomUUID();
      await store.pool.query(
        `INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,peer_phone,peer_name,is_group,message_count)
         VALUES($1,$2,$3,'84901000001@s.whatsapp.net','+84 901 000 001','Scope Thread A',false,1),
               ($4,$2,$3,'84901000002@s.whatsapp.net','+84 901 000 002','Scope Thread B',false,1),
               ($5,$2,$3,'1203630001@g.us','','询价群',true,1),
               ($6,$2,$7,'84901000003@s.whatsapp.net','+84 901 000 003','Admin Private',false,1)`,
        [tidA, workspaceId, accMember, tidB, tidGroup, tidOther, accAdmin],
      );
      for (const [tid, acc, text] of [
        [tidA, accMember, "Need 200pcs inverter FOB Shenzhen"],
        [tidB, accMember, "Need 500pcs battery"],
        [tidGroup, accMember, "group hello"],
        [tidOther, accAdmin, "admin thread"],
      ] as const) {
        await store.pool.query(
          `INSERT INTO chat_messages(id,workspace_id,thread_id,wa_account_id,external_msg_id,direction,body_text,sent_at)
           VALUES($1,$2,$3,$4,$5,'in',$6,now())`,
          [randomUUID(), workspaceId, tid, acc, "ext-" + tid, text],
        );
      }

      // Reject empty selection, group chat, missing thread, and cross-member thread with 0 mutations
      await expect(400, "/crm/filing", member, { scopeMode: "selected_threads", threadIds: [] });
      await expect(400, "/crm/filing", member, { scopeMode: "single_thread", threadId: tidGroup });
      await expect(404, "/crm/filing", member, { scopeMode: "single_thread", threadId: randomUUID() });
      await expect(403, "/crm/filing", member, { scopeMode: "single_thread", threadId: tidOther });

      // Concurrent event_auto + single_thread on thread A -> strictly 1 customer created, thread B 0 touched
      const [r1, r2] = await Promise.all([
        expect(200, "/crm/filing", member, { scopeMode: "event_auto", threadId: tidA, opId: "op-ev-a" }),
        expect(200, "/crm/filing", member, { scopeMode: "single_thread", threadId: tidA, opId: "op-sg-a" }),
      ]);
      assert.equal(r1.results[0].customerId, r2.results[0].customerId);
      assert.equal([r1.results[0].deduplicated, r2.results[0].deduplicated].filter(Boolean).length, 1);
      const threadRows = new Map((await store.pool.query(
        "SELECT id,customer_id FROM chat_threads WHERE workspace_id=$1 AND id=ANY($2::uuid[])",
        [workspaceId, [tidA, tidB]],
      )).rows.map(r => [r.id, r.customer_id]));
      assert.ok(threadRows.get(tidA));
      assert.equal(threadRows.get(tidB), null);

      // NIT (c): Web HTTP /api/crm/filing MUST reject client-forged hintsByThread (prevents forged AI tags/events)
      await expect(400, "/crm/filing", member, {
        scopeMode: "single_thread",
        threadId: tidA,
        hintsByThread: { [tidA]: { tagIds: ["volume:large"], followupDraft: { summary: "forged", detail: "bad" } } },
      });

      // Only the owner can file an image-only conversation and read its attachment evidence.
      const accZalo = randomUUID();
      const tidZaloImg = randomUUID();
      const msgZaloImg = randomUUID();
      await store.pool.query(
        `INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,label,status)
         VALUES($1,$2,$3,'zalo:member-img-acc','Zalo测试','active')`,
        [accZalo, workspaceId, memberId],
      );
      await store.pool.query(
        `INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,peer_phone,peer_name,is_group,message_count)
         VALUES($1,$2,$3,'zalo:img-peer','','Zalo Photo Buyer',false,1)`,
        [tidZaloImg, workspaceId, accZalo],
      );
      await store.pool.query(
        `INSERT INTO chat_messages(id,workspace_id,thread_id,wa_account_id,external_msg_id,direction,body_text,sent_at)
         VALUES($1,$2,$3,$4,'ext-zalo-img','in','',now())`,
        [msgZaloImg, workspaceId, tidZaloImg, accZalo],
      );
      await store.pool.query(
        `INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,sha256,detected_mime,filename,size_bytes,status)
         VALUES($1,$2,$3,$4,$5,'image/png','secret-spec.png',128,'uploaded')`,
        [randomUUID(), workspaceId, accZalo, msgZaloImg, "b".repeat(64)],
      );
      const imageRequest = { scopeMode: "single_thread", threadId: tidZaloImg };
      await expect(403, "/crm/filing", admin, imageRequest);
      const image = await expect(200, "/crm/filing", member, imageRequest);
      assert.equal(image.results[0].status, "created");
      assert.ok(image.results[0].customerId);
      assert.equal(image.results[0].evidenceRefs[0].kind, "attachment");
      assert.equal(image.results[0].evidenceRefs[0].messageId, msgZaloImg);
      assert.equal(image.results[0].evidenceExcerpts[0].quote, "secret-spec.png");
      const denied = await expect(403, "/crm/filing", admin, imageRequest);
      assert.doesNotMatch(JSON.stringify(denied), /secret-spec/);
    });
  } finally {
    await app.close();
  }
});
