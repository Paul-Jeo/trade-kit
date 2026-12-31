import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { newCompany, saveCompany, upgradeCompanyWorkspace } from "../../src/companies.ts";
import { create, pickIntoOrder } from "../../src/customers.ts";
import { createOrder } from "../../src/documents.ts";
import { initialWorkspace, type Quote } from "../../src/domain.ts";
import { advanceToDeal } from "../../src/orders/stage.ts";
import type { OverviewPriorityQueue } from "../../src/overview-domain.ts";
import { pgBin } from "../../tests/runtime.ts";
import { isolatedPg } from "../prospecting/pg-fixture.ts";

test("GET /api/overview/priority-queue aggregates PG17 CRM, stagnation, repurchase, and silent-outbox attachments", async t => {
  const ephemeralUrl = process.env.QUOTE_TEST_EPHEMERAL_DATABASE_URL?.trim();
  if (ephemeralUrl) {
    const prev = { ...process.env };
    t.after(() => {
      for (const key of Object.keys(process.env)) if (!(key in prev)) delete process.env[key];
      Object.assign(process.env, prev);
    });
    Object.assign(process.env, {
      DATABASE_URL: ephemeralUrl,
      QUOTE_OPEN_ACCESS: "0",
      QUOTE_WORKSPACE_ID: `overview-test-${randomUUID().slice(0, 8)}`,
      QUOTE_PUBLIC_ORIGIN: "",
      VELA_STANDALONE: "0",
      QUOTE_STANDALONE: "0",
    });
  } else {
    await isolatedPg(t, pgBin);
  }
  const { createApi } = await import("../api.ts");
  const { store, workspaceId } = await import("../store.ts");
  const app = await createApi();
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  t.after(async () => {
    await app.close();
  });

  const request = (path: string, cookie = "", body?: unknown, method = body === undefined ? "GET" : "POST") =>
    fetch(base + "/api" + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });

  // Unauthenticated -> 401
  assert.equal((await request("/overview/priority-queue")).status, 401);

  const password = "overview-test-password";
  const setupRes = await request("/setup", "", { name: "admin", password });
  assert.equal(setupRes.status, 200);
  const adminCookie = setupRes.headers.get("set-cookie")!.split(";")[0];
  const adminId: string = (await setupRes.json()).user.id;

  const createMember = await request("/members", adminCookie, { name: "sales2", password, role: "member" });
  assert.equal(createMember.status, 200);
  const loginMember = await request("/login", "", { name: "sales2", password });
  assert.equal(loginMember.status, 200);
  const memberCookie = loginMember.headers.get("set-cookie")!.split(";")[0];
  const memberId: string = (await loginMember.json()).user.id;

  // Invalid asOf -> 400
  assert.equal((await request("/overview/priority-queue?asOf=not-a-date", adminCookie)).status, 400);

  // Honest empty state when workspace has no customers
  const emptyRes = await request("/overview/priority-queue?asOf=2026-12-10", adminCookie);
  assert.equal(emptyRes.status, 200);
  const emptyQueue: OverviewPriorityQueue = await emptyRes.json();
  assert.deepEqual(emptyQueue.items, []);
  assert.deepEqual(emptyQueue.counts, {
    all: 0,
    reply: 0,
    followup: 0,
    stalled_opportunity: 0,
    repurchase: 0,
    pending_draft: 0,
  });

  // Populate workspace company, customers, and one historical deal order
  const data = saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
    ...newCompany(),
    id: "company-main",
    name: "光帆新能源有限公司",
  });
  const cReply = create({ name: "Manila Grid", address: "", phone: "", contact: "", email: "", registration: "", note: "" });
  const cStalled = create({ name: "Cebu Solar", address: "", phone: "", contact: "", email: "", registration: "", note: "" });
  const cReorder = create({ name: "Davao Reorder", address: "", phone: "", contact: "", email: "", registration: "", note: "" });
  const cFresh = create({ name: "Fresh Lead", address: "", phone: "", contact: "", email: "", registration: "", note: "" });
  data.customers = [cReply, cStalled, cReorder, cFresh];

  let dealOrder: Quote = pickIntoOrder(createOrder(data.templates[0], data, "company-main"), cReorder).order;
  dealOrder.date = "2026-11-01";
  dealOrder = advanceToDeal(dealOrder, [dealOrder.schemes[0].products[0].id]);
  data.quotes.push(dealOrder);

  const putState = await request("/state", adminCookie, { baseRevision: 0, data }, "PUT");
  assert.equal(putState.status, 200);

  const waAccId = randomUUID();
  const zaloAccId = randomUUID();
  const memberAccId = randomUUID();
  const replyThreadId = randomUUID();
  const draftThreadId = randomUUID();
  const memberThreadId = randomUUID();
  const adminBotId = randomUUID();
  const memberBotId = randomUUID();
  const kbAssetId = randomUUID();
  const draftId = randomUUID();
  const memberDraftId = randomUUID();
  const kbHash = "1".repeat(64);
  const directHash = "2".repeat(64);

  await store.transaction(async c => {
    // Profiles: cReply due followup, cReorder cycle_days=30, cFresh cycle_days=30 (no orders)
    await c.query(
      `INSERT INTO crm_profiles(workspace_id, customer_id, tier, owner, next_followup, next_action, cycle_days, version)
       VALUES
         ($1, $2, 'A', 'admin', '2026-12-09', '核对回款计划', NULL, 1),
         ($1, $3, 'B', 'admin', NULL, '确认商务条款', NULL, 1),
         ($1, $4, 'A', 'admin', NULL, '推送补货报价', 30, 1),
         ($1, $5, 'C', 'admin', NULL, NULL, 30, 1)`,
      [workspaceId, cReply.id, cStalled.id, cReorder.id, cFresh.id],
    );

    // Opportunities: cStalled in S4 entered 9 days before 2026-12-10 (> 5d threshold); cFresh in S5 entered 1 day before (< 3d)
    await c.query(
      `INSERT INTO crm_opportunities(workspace_id, id, customer_id, title, is_primary, stage, stage_entered_at, status, version)
       VALUES
         ($1, 'opp-stalled', $2, 'Cebu 1MW Project', true, 'S4', '2026-12-01T00:00:00Z', 'open', 1),
         ($1, 'opp-fresh', $3, 'Fresh S5 Deal', true, 'S5', '2026-12-09T12:00:00Z', 'open', 1)`,
      [workspaceId, cStalled.id, cFresh.id],
    );

    // Chat accounts & threads
    await c.query(
      `INSERT INTO wa_accounts(id, workspace_id, member_id, wa_jid, status, company_id, acl_epoch)
       VALUES
         ($1, $4, $5, 'wa:admin', 'active', 'company-main', 1),
         ($2, $4, $5, 'zalo:admin', 'active', 'company-main', 1),
         ($3, $4, $6, 'meta:sales2', 'active', 'company-main', 1)`,
      [waAccId, zaloAccId, memberAccId, workspaceId, adminId, memberId],
    );

    await c.query(
      `INSERT INTO chat_threads(id, workspace_id, wa_account_id, peer_jid, peer_name, customer_id, is_group, activity_epoch, binding_epoch, last_message_at)
       VALUES
         ($1, $4, $5, '639171234567@s.whatsapp.net', 'Manila Contact', $8, false, 1, 1, '2026-12-10T03:00:00Z'),
         ($2, $4, $6, 'zalo:cebu', 'Cebu Contact', $9, false, 2, 1, '2026-12-09T03:00:00Z'),
         ($3, $4, $7, 'meta:other', 'Other Contact', $9, false, 1, 1, '2026-12-09T03:00:00Z')`,
      [replyThreadId, draftThreadId, memberThreadId, workspaceId, waAccId, zaloAccId, memberAccId, cReply.id, cStalled.id],
    );

    // Recent inbound message for cReply -> triggers 必回
    await c.query(
      `INSERT INTO chat_messages(id, workspace_id, wa_account_id, thread_id, external_msg_id, direction, msg_type, body_text, sent_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'wamid-1', 'in', 'chat', 'Can you confirm freight cost?', '2026-12-10T03:00:00Z')`,
      [workspaceId, waAccId, replyThreadId],
    );

    // Assets & KB asset linked to assets table
    await c.query(
      `INSERT INTO assets(workspace_id, hash, mime, bytes)
       VALUES ($1, $2, 'image/png', '\\x89504e47'::bytea), ($1, $3, 'image/png', '\\x89504e47'::bytea)`,
      [workspaceId, kbHash, directHash],
    );
    await c.query(`INSERT INTO kb_companies(workspace_id, company_id) VALUES ($1, 'company-main')`, [workspaceId]);
    await c.query(
      `INSERT INTO kb_assets(workspace_id, company_id, id, asset_hash, data)
       VALUES ($1, 'company-main', $2, $3, '{"title":"715W 组件实拍","filename":"ja-715w.png","sendPolicy":"allow"}'::jsonb)`,
      [workspaceId, kbAssetId, kbHash],
    );

    // Bot profiles & silent outbox drafts (admin's draft with 2 attachments + member's draft for isolation check)
    await c.query(
      `INSERT INTO bot_profiles(id, workspace_id, owner_member_id, name)
       VALUES ($1, $3, $4, '跟进助手'), ($2, $3, $5, '同事助手')`,
      [adminBotId, memberBotId, workspaceId, adminId, memberId],
    );

    await c.query(
      `INSERT INTO bot_silent_outbox(
         id, workspace_id, owner_member_id, bot_id, account_id, thread_id, customer_id,
         peer_jid, peer_name, platform, draft_text, zh_reference, language, status,
         scheduled_send_at, activity_epoch, version, audit_meta, attachment_asset_ids
       ) VALUES (
         $1, $3, $4, $5, $6, $7, $8,
         'zalo:cebu', 'Cebu Contact', 'zalo', 'Attached is our 715W panel photo and packing photo.',
         '附上 715W 组件和装箱实拍图，供核对。', 'en', 'needs_review',
         '2026-12-10T04:00:00Z', 2, 3, '{"aclEpoch":"1","bindingEpoch":"1","companyId":"company-main"}'::jsonb,
         $9::jsonb
       ), (
         $2, $3, $10, $11, $12, $13, $8,
         'meta:other', 'Other Contact', 'meta', 'Member private draft',
         '同事草稿', 'en', 'needs_review',
         '2026-12-10T04:00:00Z', 1, 1, '{"aclEpoch":"1","bindingEpoch":"1","companyId":"company-main"}'::jsonb,
         '[]'::jsonb
       )`,
      [
        draftId, memberDraftId, workspaceId, adminId, adminBotId, zaloAccId, draftThreadId, cStalled.id,
        JSON.stringify([kbAssetId, directHash]),
        memberId, memberBotId, memberAccId, memberThreadId,
      ],
    );
  });

  const res = await request("/overview/priority-queue?companyId=company-main&asOf=2026-12-10", adminCookie);
  assert.equal(res.status, 200);
  const queue: OverviewPriorityQueue = await res.json();

  assert.equal(queue.dayKey, "2026-12-10");
  assert.equal(queue.companyId, "company-main");
  assert.deepEqual(queue.counts, {
    all: 5,
    reply: 1,
    pending_draft: 1,
    followup: 1,
    stalled_opportunity: 1,
    repurchase: 1,
  });

  // 1. Reply item
  const replyItem = queue.items.find(i => i.kind === "reply")!;
  assert.equal(replyItem.customerId, cReply.id);
  assert.equal(replyItem.threadId, replyThreadId);
  assert.equal(replyItem.platform, "whatsapp");

  // 2. Pending draft item with resolved kb_assets + assets attachments and sendAdapter passthrough
  const draftItem = queue.items.find(i => i.kind === "pending_draft")!;
  assert.equal(draftItem.draftId, draftId);
  assert.equal(draftItem.platform, "zalo");
  assert.equal(draftItem.companyName, "光帆新能源有限公司");
  assert.deepEqual(draftItem.attachmentAssetIds, [kbAssetId, directHash]);
  assert.equal(draftItem.attachments?.length, 2);
  assert.equal(draftItem.attachments?.[0].title, "715W 组件实拍");
  assert.equal(draftItem.attachments?.[0].previewUrl, `/api/assets/${kbHash}/preview`);
  assert.equal(draftItem.attachments?.[1].previewUrl, `/api/assets/${directHash}/preview`);
  assert.deepEqual(draftItem.sendAdapter?.attachmentAssetIds, [kbAssetId, directHash]);
  assert.equal(draftItem.sendAdapter?.draftVersion, 3);
  assert.equal(draftItem.sendAdapter?.platform, "zalo");

  // Member's private draft must not leak into admin's queue
  assert.equal(queue.items.some(i => i.draftId === memberDraftId), false);

  // 3. Stalled opportunity via stage_entered_at (cFresh S5 < 3d is excluded)
  const stalledItem = queue.items.find(i => i.kind === "stalled_opportunity")!;
  assert.equal(stalledItem.opportunityId, "opp-stalled");
  assert.equal(stalledItem.stalledDays, 9);

  // 4. Repurchase radar via cycle_days (cReorder 39 days >= 30 days)
  const reorderItem = queue.items.find(i => i.kind === "repurchase")!;
  assert.equal(reorderItem.customerId, cReorder.id);
  assert.equal(reorderItem.cycleDays, 30);
  assert.equal(reorderItem.daysSinceLastOrder, 39);

  // 5. Member request sees only their own draft (not admin's draft)
  const memberRes = await request("/overview/priority-queue?companyId=company-main&asOf=2026-12-10", memberCookie);
  assert.equal(memberRes.status, 200);
  const memberQueue: OverviewPriorityQueue = await memberRes.json();
  const memberDrafts = memberQueue.items.filter(i => i.kind === "pending_draft");
  assert.equal(memberDrafts.length, 1);
  assert.equal(memberDrafts[0].draftId, memberDraftId);

  // 6. Fail-closed forbidden attachment guard (including cross-company same-asset_hash conflict)
  const forbiddenKbId = randomUUID();
  const conflictAllowKbId = randomUUID();
  const conflictForbiddenKbId = randomUUID();
  const conflictHash = "3".repeat(64);
  const forbiddenOnlyHash = "4".repeat(64);
  const forbiddenDraftId = randomUUID();

  await store.transaction(async c => {
    await c.query(
      `INSERT INTO assets(workspace_id, hash, mime, bytes)
       VALUES ($1, $2, 'image/png', '\\x89504e47'::bytea), ($1, $3, 'image/png', '\\x89504e47'::bytea)`,
      [workspaceId, conflictHash, forbiddenOnlyHash],
    );
    await c.query(`INSERT INTO kb_companies(workspace_id, company_id) VALUES ($1, 'company-other')`, [workspaceId]);
    // Same asset_hash marked 'allow' in company-main and 'forbidden' in company-other -> must fail closed as forbidden!
    await c.query(
      `INSERT INTO kb_assets(workspace_id, company_id, id, asset_hash, data)
       VALUES
         ($1, 'company-main', $2, $3, '{"title":"内部成本表","filename":"internal.png","sendPolicy":"forbidden"}'::jsonb),
         ($1, 'company-main', $4, $5, '{"title":"公共产品图","filename":"shared.png","sendPolicy":"allow"}'::jsonb),
         ($1, 'company-other', $6, $5, '{"title":"同哈希禁发版","filename":"shared-secret.png","sendPolicy":"forbidden"}'::jsonb)`,
      [workspaceId, forbiddenKbId, forbiddenOnlyHash, conflictAllowKbId, conflictHash, conflictForbiddenKbId],
    );
    // Replace admin's draft attachments with [kbAssetId (allow), forbiddenKbId (forbidden), conflictHash (cross-company forbidden)]
    // and also insert a manualDraft='true' draft matching source_rev / needs_reply=false / last_message_at<=created_at
    await c.query(
      `UPDATE bot_silent_outbox SET attachment_asset_ids = $2::jsonb WHERE id = $1`,
      [draftId, JSON.stringify([kbAssetId, forbiddenKbId, conflictHash])],
    );
    await c.query(
      `INSERT INTO bot_silent_outbox(
         id, workspace_id, owner_member_id, bot_id, account_id, thread_id, customer_id,
         peer_jid, peer_name, platform, draft_text, zh_reference, language, status,
         scheduled_send_at, activity_epoch, version, audit_meta, attachment_asset_ids, created_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         'zalo:cebu', 'Cebu Contact', 'zalo', 'Manual proactive draft',
         '手工主动跟进草稿', 'en', 'needs_review',
         '2026-12-10T04:10:00Z', 99, 1,
         '{"manualDraft":true,"aclEpoch":"1","bindingEpoch":"1","sourceRev":"0","companyId":"company-main"}'::jsonb,
         '[]'::jsonb, '2026-12-10T04:10:00Z'
       )`,
      [forbiddenDraftId, workspaceId, adminId, adminBotId, zaloAccId, draftThreadId, cStalled.id],
    );
  });

  const guardRes = await request("/overview/priority-queue?companyId=company-main&asOf=2026-12-10", adminCookie);
  assert.equal(guardRes.status, 200);
  const guardQueue: OverviewPriorityQueue = await guardRes.json();
  const guardedDraft = guardQueue.items.find(i => i.draftId === draftId)!;
  assert.deepEqual(guardedDraft.attachmentAssetIds, [kbAssetId]);
  assert.deepEqual(guardedDraft.sendAdapter?.attachmentAssetIds, [kbAssetId]);
  assert.equal(guardedDraft.blockedAttachmentCount, 2);
  assert.equal(guardedDraft.sendAdapter?.blockedAttachmentCount, 2);

  // Manual proactive draft is visible while source_rev matches, needs_reply=false, and last_message_at <= created_at
  assert.equal(guardQueue.items.some(i => i.draftId === forbiddenDraftId), true);

  // 7. Parity with NeedsYou (`pendingSilentDrafts`): once customer replies (needs_reply=true / newer message) or source_rev/epoch changes, draft disappears immediately
  await store.transaction(async c => {
    await c.query(
      `UPDATE chat_threads SET needs_reply = true, last_message_at = '2026-12-10T05:00:00Z' WHERE id = $1`,
      [draftThreadId],
    );
  });
  const afterReplyQueue: OverviewPriorityQueue = await (
    await request("/overview/priority-queue?companyId=company-main&asOf=2026-12-10", adminCookie)
  ).json();
  assert.equal(
    afterReplyQueue.items.some(i => i.draftId === forbiddenDraftId),
    false,
    "manualDraft must disappear immediately once customer replies",
  );

  // Restore needs_reply/last_message_at, then bump source_rev -> manualDraft must still stay hidden; bump binding_epoch -> scheduled draft must also disappear
  await store.transaction(async c => {
    await c.query(
      `UPDATE chat_threads SET needs_reply = false, last_message_at = '2026-12-09T03:00:00Z', source_rev = 1 WHERE id = $1`,
      [draftThreadId],
    );
  });
  const afterSourceRevQueue: OverviewPriorityQueue = await (
    await request("/overview/priority-queue?companyId=company-main&asOf=2026-12-10", adminCookie)
  ).json();
  assert.equal(afterSourceRevQueue.items.some(i => i.draftId === forbiddenDraftId), false, "sourceRev drift must hide manualDraft");
  assert.equal(afterSourceRevQueue.items.some(i => i.draftId === draftId), true, "non-manual draft still visible before epoch drift");

  await store.transaction(async c => {
    await c.query(`UPDATE chat_threads SET binding_epoch = 2 WHERE id = $1`, [draftThreadId]);
  });
  const afterEpochQueue: OverviewPriorityQueue = await (
    await request("/overview/priority-queue?companyId=company-main&asOf=2026-12-10", adminCookie)
  ).json();
  assert.equal(afterEpochQueue.items.some(i => i.draftId === draftId), false, "bindingEpoch drift must hide draft");
});
