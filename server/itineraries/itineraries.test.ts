import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newCompany, saveCompany, upgradeCompanyWorkspace } from "../../src/companies.ts";
import { create as createCustomer } from "../../src/customers.ts";
import { initialWorkspace } from "../../src/domain.ts";

async function unusedPort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const addr = socket.address();
  assert.ok(addr && typeof addr !== "string");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return addr.port;
}

test("itinerary & meeting minutes APIs: CRUD, overlap detection, customer binding, action toggle, CRM sync, and workspace isolation", async t => {
  const env = { ...process.env };
  const externalDb = process.env.ITINERARY_TEST_DATABASE_URL;
  let root = "";
  let started = false;
  let stopPg = () => {};

  if (externalDb) {
    process.env.DATABASE_URL = externalDb;
  } else {
    root = await mkdtemp(join(tmpdir(), "trade-kit-itin-"));
    const bin = process.env.QUOTE_PG_BIN || [
      "/opt/homebrew/opt/postgresql@17/bin",
      "/usr/local/opt/postgresql@17/bin",
      "/usr/lib/postgresql/17/bin",
      "C:/Program Files/PostgreSQL/17/bin",
    ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
    const cluster = join(root, "cluster");
    const port = await unusedPort();
    const control = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
    execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "itin_test", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
    control("-l", join(root, "pg.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
    started = true;
    stopPg = () => control("-m", "fast", "-w", "stop");
    process.env.DATABASE_URL = `postgresql://itin_test@127.0.0.1:${port}/postgres`;
  }

  const wsId = `itin-ws-${randomUUID().slice(0, 8)}`;
  process.env.QUOTE_WORKSPACE_ID = wsId;
  process.env.QUOTE_OPEN_ACCESS = "0";
  delete process.env.QUOTE_CRM_DISABLED;

  t.after(async () => {
    if (started) stopPg();
    for (const key of ["DATABASE_URL", "QUOTE_WORKSPACE_ID", "QUOTE_OPEN_ACCESS", "QUOTE_CRM_DISABLED"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    if (root) await rm(root, { recursive: true, force: true });
  });

  const { createApi } = await import("../api.ts");
  const { store } = await import("../store.ts");
  const app = await createApi();
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  t.after(async () => {
    await app.close();
  });

  const request = (
    path: string,
    cookie: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
    headers: Record<string, string> = {},
  ) => fetch(base + "/api" + path, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(method !== "GET" ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : method !== "GET" ? "{}" : undefined,
    signal: AbortSignal.timeout(8000),
  });

  async function expectJson(status: number, path: string, cookie: string, body?: unknown, method?: string) {
    const res = await request(path, cookie, body, method);
    const json = await res.json();
    assert.equal(res.status, status, `${method ?? (body ? "POST" : "GET")} ${path} -> ${res.status} ${JSON.stringify(json)}`);
    return json;
  }

  const password = "itinerary-test-password";
  const setupRes = await request("/setup", "", { name: "Alice", password }, "POST");
  assert.equal(setupRes.status, 200);
  const adminCookie = setupRes.headers.get("set-cookie")!.split(";")[0];

  // Seed two customers into workspace_state
  const workspace = saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
    ...newCompany(),
    id: "company-main",
    name: "示例贸易有限公司",
  });
  const custA = createCustomer({
    name: "Saigon Solar Ltd",
    address: "Ho Chi Minh City",
    phone: "+84 900 111 222",
    contact: "Mr. Minh",
    email: "minh@saigon.example",
    registration: "",
    note: "",
  });
  const custB = createCustomer({
    name: "Hanoi Power Co",
    address: "Hanoi",
    phone: "+84 900 333 444",
    contact: "Ms. Lan",
    email: "lan@hanoi.example",
    registration: "",
    note: "",
  });
  workspace.customers = [custA, custB];
  await expectJson(200, "/state", adminCookie, { baseRevision: 0, data: workspace }, "PUT");

  await t.test("unauthenticated requests are rejected with 401", async () => {
    await expectJson(401, "/itineraries", "");
    await expectJson(401, "/meeting-minutes", "");
  });

  let visit1Id = "";
  let visit2Id = "";

  await t.test("itinerary CRUD, customer binding, filtering, and overlap detection", async () => {
    // Reject binding to nonexistent customer
    await expectJson(404, "/itineraries", adminCookie, {
      customerId: "nonexistent-customer",
      title: "无效客户拜访",
      visitType: "visit",
      startAt: "2026-07-01T02:00:00Z",
      endAt: "2026-07-01T04:00:00Z",
    });

    // Reject invalid time range (end <= start)
    await expectJson(400, "/itineraries", adminCookie, {
      customerId: custA.id,
      title: "倒挂时间",
      visitType: "visit",
      startAt: "2026-07-01T05:00:00Z",
      endAt: "2026-07-01T04:00:00Z",
    });

    // Create first itinerary
    const created1 = await expectJson(201, "/itineraries", adminCookie, {
      customerId: custA.id,
      title: "胡志明客户上门拜访",
      visitType: "visit",
      status: "confirmed",
      startAt: "2026-07-01T02:00:00Z",
      endAt: "2026-07-01T04:00:00Z",
      location: "胡志明第一郡",
      owner: "Alice",
      attendees: ["Alice", "Mr. Minh"],
      objective: "带 550W 样品并核对交期",
      travelNotes: "住市中心酒店",
    });
    visit1Id = created1.item.id;
    assert.equal(created1.item.customerId, custA.id);
    assert.equal(created1.item.customerName, "Saigon Solar Ltd");
    assert.equal(created1.conflicts.length, 0);

    // Overlap check endpoint detects same-owner overlap
    const conflictCheck = await expectJson(
      200,
      "/itineraries/conflicts?owner=alice&startAt=2026-07-01T03:00:00Z&endAt=2026-07-01T05:00:00Z",
      adminCookie,
    );
    assert.equal(conflictCheck.conflicts.length, 1);
    assert.equal(conflictCheck.conflicts[0].id, visit1Id);

    // Adjacent slot (04:00-05:00) has zero conflicts
    const adjacentCheck = await expectJson(
      200,
      "/itineraries/conflicts?owner=Alice&startAt=2026-07-01T04:00:00Z&endAt=2026-07-01T05:00:00Z",
      adminCookie,
    );
    assert.equal(adjacentCheck.conflicts.length, 0);

    // Different owner has zero conflicts
    const otherOwnerCheck = await expectJson(
      200,
      "/itineraries/conflicts?owner=Bob&startAt=2026-07-01T03:00:00Z&endAt=2026-07-01T05:00:00Z",
      adminCookie,
    );
    assert.equal(otherOwnerCheck.conflicts.length, 0);

    // Creating overlapping itinerary for same owner returns conflict list
    const created2 = await expectJson(201, "/itineraries", adminCookie, {
      customerId: custB.id,
      title: "河内客户午宴",
      visitType: "dinner",
      status: "planned",
      startAt: "2026-07-01T03:30:00Z",
      endAt: "2026-07-01T05:00:00Z",
      location: "胡志明展馆附近",
      owner: "Alice",
    });
    visit2Id = created2.item.id;
    assert.equal(created2.conflicts.length, 1);
    assert.equal(created2.conflicts[0].id, visit1Id);

    // Filtering by customer, status, date range, keyword
    const byCust = await expectJson(200, `/itineraries?customerId=${encodeURIComponent(custA.id)}`, adminCookie);
    assert.equal(byCust.items.length, 1);
    assert.equal(byCust.items[0].id, visit1Id);

    const byStatus = await expectJson(200, "/itineraries?status=planned", adminCookie);
    assert.equal(byStatus.items.length, 1);
    assert.equal(byStatus.items[0].id, visit2Id);

    const bySearch = await expectJson(200, "/itineraries?q=%E8%83%A1%E5%BF%97%E6%98%8E", adminCookie);
    assert.equal(bySearch.items.length, 2);

    // Cancelling visit2 clears conflict on visit1
    const cancelled = await expectJson(200, `/itineraries/${visit2Id}`, adminCookie, { status: "cancelled" }, "PATCH");
    assert.equal(cancelled.item.status, "cancelled");
    assert.equal(cancelled.conflicts.length, 0);

    const visit1Detail = await expectJson(200, `/itineraries/${visit1Id}`, adminCookie);
    assert.equal(visit1Detail.conflicts.length, 0);
  });

  let minuteId = "";
  let action1Id = "";

  await t.test("meeting minutes CRUD, customer/itinerary validation, action-item toggle, and CRM sync", async () => {
    // Reject missing customerId
    await expectJson(400, "/meeting-minutes", adminCookie, {
      title: "无客户纪要",
      metAt: "2026-07-01T04:00:00Z",
    });

    // Reject mismatched itinerary customer
    await expectJson(400, "/meeting-minutes", adminCookie, {
      customerId: custB.id,
      itineraryId: visit1Id,
      title: "客户不匹配的纪要",
      metAt: "2026-07-01T04:00:00Z",
    });

    // Create meeting minute bound to custA and visit1
    const created = await expectJson(201, "/meeting-minutes", adminCookie, {
      customerId: custA.id,
      itineraryId: visit1Id,
      title: "胡志明现场面谈纪要",
      metAt: "2026-07-01T03:00:00Z",
      location: "Saigon Solar Office",
      attendees: ["Alice", "Mr. Minh"],
      summary: "客户确认 2 柜 550W 组件采购意向。",
      customerNeeds: "双玻 550W，需提供越南清关 CO。",
      commercialSignals: "目标价 $0.105/W，下周签 PI。",
      actionItems: [
        { text: "发送正式 PI 报价", owner: "Alice", dueDate: "2026-07-03", done: false },
        { text: "确认船期", owner: "Bob", dueDate: "2026-07-04", done: false },
      ],
      nextFollowUpAt: "2026-07-03",
      syncToCrm: false,
    });
    minuteId = created.item.id;
    action1Id = created.item.actionItems[0].id;
    assert.equal(created.item.customerName, "Saigon Solar Ltd");
    assert.equal(created.item.itineraryTitle, "胡志明客户上门拜访");
    assert.equal(created.item.actionItems.length, 2);
    assert.equal(created.item.syncedCrmEventId, null);

    // Filter minutes by customerId, itineraryId, keyword
    const byItinerary = await expectJson(200, `/meeting-minutes?itineraryId=${visit1Id}`, adminCookie);
    assert.equal(byItinerary.items.length, 1);
    const byKeyword = await expectJson(200, "/meeting-minutes?q=550W", adminCookie);
    assert.equal(byKeyword.items.length, 1);

    // Toggle action item done -> true -> false
    const toggledTrue = await expectJson(
      200,
      `/meeting-minutes/${minuteId}/action-items/${encodeURIComponent(action1Id)}`,
      adminCookie,
      { done: true },
      "PATCH",
    );
    assert.equal(toggledTrue.item.actionItems[0].done, true);
    assert.equal(toggledTrue.item.actionItems[1].done, false);

    const toggledFalse = await expectJson(
      200,
      `/meeting-minutes/${minuteId}/action-items/${encodeURIComponent(action1Id)}`,
      adminCookie,
      { done: false },
      "PATCH",
    );
    assert.equal(toggledFalse.item.actionItems[0].done, false);

    // Sync meeting minute to CRM follow-up record (idempotent)
    const synced1 = await expectJson(200, `/meeting-minutes/${minuteId}/sync-crm`, adminCookie, {}, "POST");
    assert.equal(synced1.alreadySynced, false);
    assert.ok(synced1.eventId);
    assert.equal(synced1.item.syncedCrmEventId, synced1.eventId);

    const synced2 = await expectJson(200, `/meeting-minutes/${minuteId}/sync-crm`, adminCookie, {}, "POST");
    assert.equal(synced2.alreadySynced, true);
    assert.equal(synced2.eventId, synced1.eventId);

    // Verify synced event appears in customer CRM timeline & nextFollowup updated
    const timeline = await expectJson(200, `/crm/customers/${encodeURIComponent(custA.id)}/timeline`, adminCookie);
    assert.ok(timeline.events.some((ev: { id: string; channel?: string }) => ev.id === synced1.eventId && ev.channel === "线下会面"));

    // Customer summary endpoint returns both itineraries and minutes
    const custSummary = await expectJson(200, `/itineraries/customer/${encodeURIComponent(custA.id)}`, adminCookie);
    assert.equal(custSummary.itineraries.length, 1);
    assert.equal(custSummary.minutes.length, 1);
  });

  await t.test("workspace isolation blocks cross-workspace reads, conflicts, updates, and deletes", async () => {
    const foreignItineraryId = randomUUID();
    const foreignMinuteId = randomUUID();
    await store.pool.query(
      `INSERT INTO customer_itineraries(
        id, workspace_id, customer_id, title, visit_type, status, start_at, end_at,
        location, owner_name, created_by, created_by_name
      ) VALUES($1,'other-workspace',$2,'他租户行程','visit','confirmed','2026-07-01T02:00:00Z','2026-07-01T04:00:00Z','Bangkok','Alice','ext','Ext')`,
      [foreignItineraryId, custA.id],
    );
    await store.pool.query(
      `INSERT INTO meeting_minutes(
        id, workspace_id, customer_id, itinerary_id, title, met_at, location, created_by, created_by_name
      ) VALUES($1,'other-workspace',$2,$3,'他租户纪要','2026-07-01T03:00:00Z','Bangkok','ext','Ext')`,
      [foreignMinuteId, custA.id, foreignItineraryId],
    );

    const listItin = await expectJson(200, "/itineraries", adminCookie);
    assert.ok(listItin.items.every((item: { id: string }) => item.id !== foreignItineraryId));

    const listMin = await expectJson(200, "/meeting-minutes", adminCookie);
    assert.ok(listMin.items.every((item: { id: string }) => item.id !== foreignMinuteId));

    // Foreign itinerary does not trigger conflicts in our workspace
    const conflicts = await expectJson(
      200,
      `/itineraries/conflicts?owner=Alice&startAt=2026-07-01T02:00:00Z&endAt=2026-07-01T04:00:00Z&excludeId=${visit1Id}`,
      adminCookie,
    );
    assert.equal(conflicts.conflicts.length, 0);

    // Direct GET / PATCH / DELETE on foreign IDs return 404
    await expectJson(404, `/itineraries/${foreignItineraryId}`, adminCookie);
    await expectJson(404, `/itineraries/${foreignItineraryId}`, adminCookie, { title: "hijack" }, "PATCH");
    await expectJson(404, `/itineraries/${foreignItineraryId}`, adminCookie, undefined, "DELETE");
    await expectJson(404, `/meeting-minutes/${foreignMinuteId}`, adminCookie);
    await expectJson(404, `/meeting-minutes/${foreignMinuteId}`, adminCookie, { title: "hijack" }, "PATCH");
    await expectJson(404, `/meeting-minutes/${foreignMinuteId}`, adminCookie, undefined, "DELETE");
  });

  await t.test("deleting an itinerary preserves its meeting minutes with itineraryId cleared", async () => {
    await expectJson(200, `/itineraries/${visit1Id}`, adminCookie, undefined, "DELETE");
    const survivingMinute = await expectJson(200, `/meeting-minutes/${minuteId}`, adminCookie);
    assert.equal(survivingMinute.item.id, minuteId);
    assert.equal(survivingMinute.item.customerId, custA.id);
    assert.equal(survivingMinute.item.itineraryId, null);

    await expectJson(200, `/meeting-minutes/${minuteId}`, adminCookie, undefined, "DELETE");
    await expectJson(404, `/meeting-minutes/${minuteId}`, adminCookie);
  });

  await t.test("an editor cannot overwrite a newer save, and a save leaves action items it did not edit alone", async () => {
    const created = await expectJson(201, "/meeting-minutes", adminCookie, {
      customerId: custB.id,
      title: "并发编辑回归纪要",
      metAt: "2026-07-05T01:00:00Z",
      actionItems: [{ text: "寄样", owner: "Alice", dueDate: null, done: false }],
    });
    const id = created.item.id;
    const itemId = created.item.actionItems[0].id;

    // Someone else ticks the action item after the editor loaded the minute.
    await expectJson(200, `/meeting-minutes/${id}/action-items/${encodeURIComponent(itemId)}`, adminCookie, { done: true }, "PATCH");

    // Saving with the version the editor loaded is refused and changes nothing.
    await expectJson(409, `/meeting-minutes/${id}`, adminCookie, { summary: "过期覆盖", expectedUpdatedAt: created.item.updatedAt }, "PATCH");
    const unchanged = await expectJson(200, `/meeting-minutes/${id}`, adminCookie);
    assert.equal(unchanged.item.summary, created.item.summary);
    assert.equal(unchanged.item.actionItems[0].done, true);

    // With the current version the text goes through, and the tick made elsewhere survives because
    // the editor did not send action items of its own.
    const saved = await expectJson(200, `/meeting-minutes/${id}`, adminCookie, { summary: "基于最新内容", expectedUpdatedAt: unchanged.item.updatedAt }, "PATCH");
    assert.equal(saved.item.summary, "基于最新内容");
    assert.equal(saved.item.actionItems[0].done, true);

    // Itineraries follow the same rule.
    const itinerary = await expectJson(201, "/itineraries", adminCookie, {
      title: "并发编辑回归行程", startAt: "2026-07-06T01:00:00Z", endAt: "2026-07-06T02:00:00Z",
    });
    await expectJson(200, `/itineraries/${itinerary.item.id}`, adminCookie, { location: "同事改的地点" }, "PATCH");
    await expectJson(409, `/itineraries/${itinerary.item.id}`, adminCookie, { location: "过期地点", expectedUpdatedAt: itinerary.item.updatedAt }, "PATCH");
    const itineraryNow = await expectJson(200, `/itineraries/${itinerary.item.id}`, adminCookie);
    assert.equal(itineraryNow.item.location, "同事改的地点");
    await expectJson(200, `/itineraries/${itinerary.item.id}`, adminCookie, undefined, "DELETE");
  });

  await t.test("saving a minute with CRM sync commits the follow-up with it, and never reports a save that did not happen", async () => {
    const saved = await expectJson(201, "/meeting-minutes", adminCookie, {
      customerId: custB.id,
      title: "保存并同步的纪要",
      metAt: "2026-07-07T01:00:00Z",
      nextFollowUpAt: "2026-07-09",
      syncToCrm: true,
    });
    assert.equal(saved.syncSkipped, undefined);
    assert.equal(saved.item.syncedCrmEventId, saved.syncedEventId);
    assert.ok(saved.syncedEventId);
    const timeline = await expectJson(200, `/crm/customers/${encodeURIComponent(custB.id)}/timeline`, adminCookie);
    assert.ok(timeline.events.some((ev: { id: string }) => ev.id === saved.syncedEventId));

    // With CRM disabled the save succeeds once and the response says the follow-up was not written,
    // instead of failing after the minute was already stored.
    process.env.QUOTE_CRM_DISABLED = "1";
    try {
      const unsynced = await expectJson(201, "/meeting-minutes", adminCookie, {
        customerId: custB.id,
        title: "CRM 停用时保存的纪要",
        metAt: "2026-07-08T01:00:00Z",
        syncToCrm: true,
      });
      assert.equal(unsynced.syncSkipped, "crm_disabled");
      assert.equal(unsynced.syncedEventId, undefined);
      assert.equal(unsynced.item.syncedCrmEventId, null);
      const listed = await expectJson(200, `/meeting-minutes?q=${encodeURIComponent("CRM 停用时保存的纪要")}`, adminCookie);
      assert.equal(listed.items.length, 1, "one save, one minute");
    } finally {
      delete process.env.QUOTE_CRM_DISABLED;
    }
  });
});
