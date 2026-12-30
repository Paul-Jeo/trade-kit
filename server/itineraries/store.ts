import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type {
  ItineraryConflict,
  ItineraryItem,
  ItineraryListFilter,
  ItineraryPatchInput,
  ItineraryStatus,
  ItineraryVisitType,
  MeetingActionItem,
  MeetingMinute,
  MeetingMinuteListFilter,
  MeetingMinutePatchInput,
  MeetingMinuteSyncSkipped,
} from "../../src/itinerary-types.ts";
import { ApiError } from "../api-error.ts";
import type { User } from "../auth.ts";
import { executeCrmActionsIn } from "../crm/store.ts";
import { store, workspaceId } from "../store.ts";
import { isStaleVersion, parseItineraryCreate, parseItineraryPatch, parseMinuteCreate, parseMinutePatch } from "./validation.ts";

interface ItineraryRow {
  id: string;
  workspace_id: string;
  customer_id: string | null;
  title: string;
  visit_type: ItineraryVisitType;
  status: ItineraryStatus;
  start_at: Date | string;
  end_at: Date | string;
  location: string;
  owner_name: string;
  attendees: string[];
  objective: string;
  travel_notes: string;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
  minutes_count?: number;
}

interface MinuteRow {
  id: string;
  workspace_id: string;
  customer_id: string;
  itinerary_id: string | null;
  itinerary_title?: string | null;
  title: string;
  met_at: Date | string;
  location: string;
  attendees: string[];
  summary: string;
  customer_needs: string;
  commercial_signals: string;
  action_items: MeetingActionItem[];
  next_follow_up_at: string | null;
  synced_crm_event_id: string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function assertCurrentVersion(expected: string | undefined, savedAt: Date | string): void {
  if (isStaleVersion(expected, iso(savedAt))) {
    throw new ApiError(409, "这条记录已被别人更新，请刷新后对照最新内容再保存");
  }
}

async function customerMap(): Promise<Map<string, { id: string; name: string; disabled: boolean }>> {
  const { data } = await store.state();
  const map = new Map<string, { id: string; name: string; disabled: boolean }>();
  for (const customer of data?.customers ?? []) {
    map.set(customer.id, { id: customer.id, name: customer.name, disabled: Boolean(customer.disabled) });
  }
  return map;
}

async function assertCustomerExists(customerId: string) {
  const customers = await customerMap();
  if (!customers.has(customerId)) {
    throw new ApiError(404, "绑定的客户不存在，请刷新后重新选择");
  }
  return customers;
}

function mapItinerary(
  row: ItineraryRow,
  customers: Map<string, { id: string; name: string; disabled: boolean }>,
): ItineraryItem {
  const customer = row.customer_id ? customers.get(row.customer_id) : undefined;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    customerId: row.customer_id,
    customerName: customer?.name,
    title: row.title,
    visitType: row.visit_type,
    status: row.status,
    startAt: iso(row.start_at),
    endAt: iso(row.end_at),
    location: row.location,
    owner: row.owner_name,
    attendees: Array.isArray(row.attendees) ? row.attendees : [],
    objective: row.objective,
    travelNotes: row.travel_notes,
    minutesCount: row.minutes_count !== undefined ? Number(row.minutes_count) : undefined,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapMinute(
  row: MinuteRow,
  customers: Map<string, { id: string; name: string; disabled: boolean }>,
): MeetingMinute {
  const customer = customers.get(row.customer_id);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    customerId: row.customer_id,
    customerName: customer?.name,
    itineraryId: row.itinerary_id,
    itineraryTitle: row.itinerary_title ?? undefined,
    title: row.title,
    metAt: iso(row.met_at),
    location: row.location,
    attendees: Array.isArray(row.attendees) ? row.attendees : [],
    summary: row.summary,
    customerNeeds: row.customer_needs,
    commercialSignals: row.commercial_signals,
    actionItems: Array.isArray(row.action_items) ? row.action_items : [],
    nextFollowUpAt: row.next_follow_up_at,
    syncedCrmEventId: row.synced_crm_event_id,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

async function queryConflicts(
  db: Pick<PoolClient, "query">,
  params: { owner: string; startAt: string; endAt: string; excludeId?: string },
  customers: Map<string, { id: string; name: string; disabled: boolean }>,
): Promise<ItineraryConflict[]> {
  const owner = params.owner.trim();
  if (!owner) return [];
  const args: unknown[] = [workspaceId, owner, params.endAt, params.startAt];
  let excludeClause = "";
  if (params.excludeId) {
    args.push(params.excludeId);
    excludeClause = ` AND id <> $${args.length}`;
  }
  const { rows } = await db.query<ItineraryRow>(
    `SELECT id, customer_id, title, status, start_at, end_at, location, owner_name
     FROM customer_itineraries
     WHERE workspace_id=$1
       AND status <> 'cancelled'
       AND lower(owner_name) = lower($2)
       AND start_at < $3::timestamptz
       AND end_at > $4::timestamptz${excludeClause}
     ORDER BY start_at ASC`,
    args,
  );
  return rows.map(row => ({
    id: row.id,
    title: row.title,
    customerId: row.customer_id,
    customerName: row.customer_id ? customers.get(row.customer_id)?.name : undefined,
    owner: row.owner_name,
    startAt: iso(row.start_at),
    endAt: iso(row.end_at),
    status: row.status,
    location: row.location,
  }));
}

export async function findItineraryConflicts(params: {
  owner: string;
  startAt: string;
  endAt: string;
  excludeId?: string;
}): Promise<{ conflicts: ItineraryConflict[] }> {
  await store.migrate();
  const customers = await customerMap();
  const conflicts = await queryConflicts(store.pool, params, customers);
  return { conflicts };
}

export async function listItineraries(filter: ItineraryListFilter): Promise<{
  items: ItineraryItem[];
  owners: string[];
}> {
  await store.migrate();
  const customers = await customerMap();
  const where: string[] = ["i.workspace_id=$1"];
  const args: unknown[] = [workspaceId];

  if (filter.from) {
    args.push(filter.from);
    where.push(`i.end_at >= $${args.length}::timestamptz`);
  }
  if (filter.to) {
    args.push(filter.to);
    where.push(`i.start_at <= $${args.length}::timestamptz`);
  }
  if (filter.customerId) {
    args.push(filter.customerId);
    where.push(`i.customer_id = $${args.length}`);
  }
  if (filter.status) {
    args.push(filter.status);
    where.push(`i.status = $${args.length}`);
  }
  if (filter.visitType) {
    args.push(filter.visitType);
    where.push(`i.visit_type = $${args.length}`);
  }
  if (filter.owner) {
    args.push(filter.owner);
    where.push(`lower(i.owner_name) = lower($${args.length})`);
  }

  const [{ rows }, ownerRows] = await Promise.all([
    store.pool.query<ItineraryRow>(
      `SELECT i.*,
         (SELECT count(*)::int FROM meeting_minutes m
          WHERE m.workspace_id=i.workspace_id AND m.itinerary_id=i.id) AS minutes_count
       FROM customer_itineraries i
       WHERE ${where.join(" AND ")}
       ORDER BY i.start_at ASC, i.created_at DESC`,
      args,
    ),
    store.pool.query<{ owner_name: string }>(
      `SELECT DISTINCT owner_name FROM customer_itineraries
       WHERE workspace_id=$1 AND owner_name <> ''
       ORDER BY owner_name ASC`,
      [workspaceId],
    ),
  ]);

  let items = rows.map(row => mapItinerary(row, customers));
  if (filter.q) {
    const q = filter.q.toLowerCase();
    items = items.filter(item =>
      [item.title, item.customerName ?? "", item.location, item.owner, item.objective, item.travelNotes, ...item.attendees]
        .some(field => field.toLowerCase().includes(q)),
    );
  }
  return {
    items,
    owners: ownerRows.rows.map(r => r.owner_name),
  };
}

export async function getItinerary(id: string): Promise<{
  item: ItineraryItem;
  conflicts: ItineraryConflict[];
  minutes: MeetingMinute[];
}> {
  await store.migrate();
  const customers = await customerMap();
  const { rows } = await store.pool.query<ItineraryRow>(
    `SELECT i.*,
       (SELECT count(*)::int FROM meeting_minutes m
        WHERE m.workspace_id=i.workspace_id AND m.itinerary_id=i.id) AS minutes_count
     FROM customer_itineraries i
     WHERE i.workspace_id=$1 AND i.id=$2`,
    [workspaceId, id],
  );
  if (!rows.length) throw new ApiError(404, "找不到这条行程");
  const item = mapItinerary(rows[0], customers);
  const [conflicts, minuteRows] = await Promise.all([
    item.status === "cancelled"
      ? Promise.resolve([])
      : queryConflicts(store.pool, {
        owner: item.owner,
        startAt: item.startAt,
        endAt: item.endAt,
        excludeId: item.id,
      }, customers),
    store.pool.query<MinuteRow>(
      `SELECT m.*, i.title AS itinerary_title
       FROM meeting_minutes m
       LEFT JOIN customer_itineraries i ON i.workspace_id=m.workspace_id AND i.id=m.itinerary_id
       WHERE m.workspace_id=$1 AND m.itinerary_id=$2
       ORDER BY m.met_at DESC, m.created_at DESC`,
      [workspaceId, id],
    ),
  ]);
  return {
    item,
    conflicts,
    minutes: minuteRows.rows.map(row => mapMinute(row, customers)),
  };
}

export async function createItinerary(user: User, body: unknown): Promise<{
  item: ItineraryItem;
  conflicts: ItineraryConflict[];
}> {
  await store.migrate();
  const input = parseItineraryCreate(body, user.name);
  const customers = input.customerId ? await assertCustomerExists(input.customerId) : await customerMap();
  const id = randomUUID();
  return store.transaction(async c => {
    const { rows } = await c.query<ItineraryRow>(
      `INSERT INTO customer_itineraries(
        id, workspace_id, customer_id, title, visit_type, status, start_at, end_at,
        location, owner_name, attendees, objective, travel_notes, created_by, created_by_name
      ) VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz,$9,$10,$11::jsonb,$12,$13,$14,$15)
      RETURNING *, 0 AS minutes_count`,
      [
        id,
        workspaceId,
        input.customerId,
        input.title,
        input.visitType,
        input.status,
        input.startAt,
        input.endAt,
        input.location,
        input.owner,
        JSON.stringify(input.attendees),
        input.objective,
        input.travelNotes,
        user.id,
        user.name,
      ],
    );
    const item = mapItinerary(rows[0], customers);
    const conflicts = item.status === "cancelled"
      ? []
      : await queryConflicts(c, {
        owner: item.owner,
        startAt: item.startAt,
        endAt: item.endAt,
        excludeId: item.id,
      }, customers);
    return { item, conflicts };
  });
}

export async function updateItinerary(id: string, body: unknown): Promise<{
  item: ItineraryItem;
  conflicts: ItineraryConflict[];
}> {
  await store.migrate();
  const patch: ItineraryPatchInput = parseItineraryPatch(body);
  const customers = patch.customerId ? await assertCustomerExists(patch.customerId) : await customerMap();
  return store.transaction(async c => {
    const current = await c.query<ItineraryRow>(
      "SELECT * FROM customer_itineraries WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [workspaceId, id],
    );
    if (!current.rows.length) throw new ApiError(404, "找不到这条行程");
    const row = current.rows[0];
    assertCurrentVersion(patch.expectedUpdatedAt, row.updated_at);
    const nextStart = patch.startAt ?? iso(row.start_at);
    const nextEnd = patch.endAt ?? iso(row.end_at);
    if (Date.parse(nextEnd) <= Date.parse(nextStart)) {
      throw new ApiError(400, "结束时间必须晚于开始时间");
    }
    const nextCustomerId = "customerId" in patch ? (patch.customerId ?? null) : row.customer_id;
    const nextTitle = patch.title ?? row.title;
    const nextVisitType = patch.visitType ?? row.visit_type;
    const nextStatus = patch.status ?? row.status;
    const nextLocation = patch.location ?? row.location;
    const nextOwner = patch.owner ?? row.owner_name;
    const nextAttendees = patch.attendees ?? (Array.isArray(row.attendees) ? row.attendees : []);
    const nextObjective = patch.objective ?? row.objective;
    const nextTravelNotes = patch.travelNotes ?? row.travel_notes;

    const updated = await c.query<ItineraryRow>(
      `UPDATE customer_itineraries SET
         customer_id=$3, title=$4, visit_type=$5, status=$6,
         start_at=$7::timestamptz, end_at=$8::timestamptz, location=$9,
         owner_name=$10, attendees=$11::jsonb, objective=$12, travel_notes=$13,
         updated_at=now()
       WHERE workspace_id=$1 AND id=$2
       RETURNING *,
         (SELECT count(*)::int FROM meeting_minutes m
          WHERE m.workspace_id=customer_itineraries.workspace_id AND m.itinerary_id=customer_itineraries.id) AS minutes_count`,
      [
        workspaceId,
        id,
        nextCustomerId,
        nextTitle,
        nextVisitType,
        nextStatus,
        nextStart,
        nextEnd,
        nextLocation,
        nextOwner,
        JSON.stringify(nextAttendees),
        nextObjective,
        nextTravelNotes,
      ],
    );
    const item = mapItinerary(updated.rows[0], customers);
    const conflicts = item.status === "cancelled"
      ? []
      : await queryConflicts(c, {
        owner: item.owner,
        startAt: item.startAt,
        endAt: item.endAt,
        excludeId: item.id,
      }, customers);
    return { item, conflicts };
  });
}

export async function deleteItinerary(id: string): Promise<{ ok: true; id: string }> {
  await store.migrate();
  return store.transaction(async c => {
    await c.query(
      "UPDATE meeting_minutes SET itinerary_id=NULL, updated_at=now() WHERE workspace_id=$1 AND itinerary_id=$2",
      [workspaceId, id],
    );
    const result = await c.query(
      "DELETE FROM customer_itineraries WHERE workspace_id=$1 AND id=$2",
      [workspaceId, id],
    );
    if (!result.rowCount) throw new ApiError(404, "找不到这条行程");
    return { ok: true, id };
  });
}

export async function listCustomerItinerariesAndMinutes(customerId: string): Promise<{
  customerId: string;
  itineraries: ItineraryItem[];
  minutes: MeetingMinute[];
}> {
  await store.migrate();
  const customers = await customerMap();
  const [itineraryRows, minuteRows] = await Promise.all([
    store.pool.query<ItineraryRow>(
      `SELECT i.*,
         (SELECT count(*)::int FROM meeting_minutes m
          WHERE m.workspace_id=i.workspace_id AND m.itinerary_id=i.id) AS minutes_count
       FROM customer_itineraries i
       WHERE i.workspace_id=$1 AND i.customer_id=$2
       ORDER BY i.start_at DESC`,
      [workspaceId, customerId],
    ),
    store.pool.query<MinuteRow>(
      `SELECT m.*, i.title AS itinerary_title
       FROM meeting_minutes m
       LEFT JOIN customer_itineraries i ON i.workspace_id=m.workspace_id AND i.id=m.itinerary_id
       WHERE m.workspace_id=$1 AND m.customer_id=$2
       ORDER BY m.met_at DESC, m.created_at DESC`,
      [workspaceId, customerId],
    ),
  ]);
  return {
    customerId,
    itineraries: itineraryRows.rows.map(row => mapItinerary(row, customers)),
    minutes: minuteRows.rows.map(row => mapMinute(row, customers)),
  };
}

export async function listMeetingMinutes(filter: MeetingMinuteListFilter): Promise<{
  items: MeetingMinute[];
}> {
  await store.migrate();
  const customers = await customerMap();
  const where: string[] = ["m.workspace_id=$1"];
  const args: unknown[] = [workspaceId];

  if (filter.customerId) {
    args.push(filter.customerId);
    where.push(`m.customer_id = $${args.length}`);
  }
  if (filter.itineraryId) {
    args.push(filter.itineraryId);
    where.push(`m.itinerary_id = $${args.length}`);
  }
  if (filter.from) {
    args.push(filter.from);
    where.push(`m.met_at >= $${args.length}::timestamptz`);
  }
  if (filter.to) {
    args.push(filter.to);
    where.push(`m.met_at <= $${args.length}::timestamptz`);
  }

  const { rows } = await store.pool.query<MinuteRow>(
    `SELECT m.*, i.title AS itinerary_title
     FROM meeting_minutes m
     LEFT JOIN customer_itineraries i ON i.workspace_id=m.workspace_id AND i.id=m.itinerary_id
     WHERE ${where.join(" AND ")}
     ORDER BY m.met_at DESC, m.created_at DESC`,
    args,
  );
  let items = rows.map(row => mapMinute(row, customers));
  if (filter.q) {
    const q = filter.q.toLowerCase();
    items = items.filter(item =>
      [
        item.title,
        item.customerName ?? "",
        item.itineraryTitle ?? "",
        item.location,
        item.summary,
        item.customerNeeds,
        item.commercialSignals,
        ...item.attendees,
        ...item.actionItems.map(a => `${a.text} ${a.owner}`),
      ].some(field => field.toLowerCase().includes(q)),
    );
  }
  return { items };
}

export async function getMeetingMinute(id: string): Promise<{ item: MeetingMinute }> {
  await store.migrate();
  const customers = await customerMap();
  const { rows } = await store.pool.query<MinuteRow>(
    `SELECT m.*, i.title AS itinerary_title
     FROM meeting_minutes m
     LEFT JOIN customer_itineraries i ON i.workspace_id=m.workspace_id AND i.id=m.itinerary_id
     WHERE m.workspace_id=$1 AND m.id=$2`,
    [workspaceId, id],
  );
  if (!rows.length) throw new ApiError(404, "找不到这条会议纪要");
  return { item: mapMinute(rows[0], customers) };
}

async function assertItineraryMatchesCustomer(c: PoolClient, itineraryId: string, customerId: string): Promise<string> {
  const { rows } = await c.query<{ title: string; customer_id: string | null }>(
    "SELECT title, customer_id FROM customer_itineraries WHERE workspace_id=$1 AND id=$2",
    [workspaceId, itineraryId],
  );
  if (!rows.length) throw new ApiError(404, "关联的行程不存在");
  if (rows[0].customer_id && rows[0].customer_id !== customerId) {
    throw new ApiError(400, "所选行程已绑定其他客户，请重新核对");
  }
  return rows[0].title;
}

export async function createMeetingMinute(user: User, body: unknown): Promise<{
  item: MeetingMinute;
  syncedEventId?: string;
  syncSkipped?: MeetingMinuteSyncSkipped;
}> {
  await store.migrate();
  const input = parseMinuteCreate(body);
  const customers = await assertCustomerExists(input.customerId);
  const id = randomUUID();
  // The minute, its CRM follow-up and the "synced" marker commit together: a failed sync leaves
  // no minute behind, so saving again cannot create a second one.
  const crmDisabled = process.env.QUOTE_CRM_DISABLED === "1";
  return store.transaction(async c => {
    const itineraryTitle = input.itineraryId
      ? await assertItineraryMatchesCustomer(c, input.itineraryId, input.customerId)
      : null;
    const { rows } = await c.query<MinuteRow>(
      `INSERT INTO meeting_minutes(
        id, workspace_id, customer_id, itinerary_id, title, met_at, location,
        attendees, summary, customer_needs, commercial_signals, action_items,
        next_follow_up_at, created_by, created_by_name
      ) VALUES($1,$2,$3,$4,$5,$6::timestamptz,$7,$8::jsonb,$9,$10,$11,$12::jsonb,$13,$14,$15)
      RETURNING *`,
      [
        id,
        workspaceId,
        input.customerId,
        input.itineraryId,
        input.title,
        input.metAt,
        input.location,
        JSON.stringify(input.attendees),
        input.summary,
        input.customerNeeds,
        input.commercialSignals,
        JSON.stringify(input.actionItems),
        input.nextFollowUpAt,
        user.id,
        user.name,
      ],
    );
    const created = mapMinute({ ...rows[0], itinerary_title: itineraryTitle }, customers);
    if (!input.syncToCrm) return { item: created };
    if (crmDisabled) return { item: created, syncSkipped: "crm_disabled" as const };
    const eventId = await syncMinuteCrmTx(c, user, created);
    return { item: await markMinuteSynced(c, created.id, eventId, customers), syncedEventId: eventId };
  });
}

export async function updateMeetingMinute(id: string, body: unknown): Promise<{ item: MeetingMinute }> {
  await store.migrate();
  const patch: MeetingMinutePatchInput = parseMinutePatch(body);
  const customers = patch.customerId ? await assertCustomerExists(patch.customerId) : await customerMap();
  return store.transaction(async c => {
    const current = await c.query<MinuteRow>(
      "SELECT * FROM meeting_minutes WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [workspaceId, id],
    );
    if (!current.rows.length) throw new ApiError(404, "找不到这条会议纪要");
    const row = current.rows[0];
    assertCurrentVersion(patch.expectedUpdatedAt, row.updated_at);
    const nextCustomerId = patch.customerId ?? row.customer_id;
    const nextItineraryId = "itineraryId" in patch ? (patch.itineraryId ?? null) : row.itinerary_id;
    const itineraryTitle = nextItineraryId
      ? await assertItineraryMatchesCustomer(c, nextItineraryId, nextCustomerId)
      : null;

    const updated = await c.query<MinuteRow>(
      `UPDATE meeting_minutes SET
         customer_id=$3, itinerary_id=$4, title=$5, met_at=$6::timestamptz, location=$7,
         attendees=$8::jsonb, summary=$9, customer_needs=$10, commercial_signals=$11,
         action_items=$12::jsonb, next_follow_up_at=$13, updated_at=now()
       WHERE workspace_id=$1 AND id=$2
       RETURNING *`,
      [
        workspaceId,
        id,
        nextCustomerId,
        nextItineraryId,
        patch.title ?? row.title,
        patch.metAt ?? iso(row.met_at),
        patch.location ?? row.location,
        JSON.stringify(patch.attendees ?? (Array.isArray(row.attendees) ? row.attendees : [])),
        patch.summary ?? row.summary,
        patch.customerNeeds ?? row.customer_needs,
        patch.commercialSignals ?? row.commercial_signals,
        JSON.stringify(patch.actionItems ?? (Array.isArray(row.action_items) ? row.action_items : [])),
        "nextFollowUpAt" in patch ? (patch.nextFollowUpAt ?? null) : row.next_follow_up_at,
      ],
    );
    return { item: mapMinute({ ...updated.rows[0], itinerary_title: itineraryTitle }, customers) };
  });
}

export async function toggleMeetingActionItem(
  minuteId: string,
  itemId: string,
  desiredDone?: boolean,
): Promise<{ item: MeetingMinute }> {
  await store.migrate();
  const customers = await customerMap();
  return store.transaction(async c => {
    const current = await c.query<MinuteRow>(
      `SELECT m.*, i.title AS itinerary_title
       FROM meeting_minutes m
       LEFT JOIN customer_itineraries i ON i.workspace_id=m.workspace_id AND i.id=m.itinerary_id
       WHERE m.workspace_id=$1 AND m.id=$2
       FOR UPDATE OF m`,
      [workspaceId, minuteId],
    );
    if (!current.rows.length) throw new ApiError(404, "找不到这条会议纪要");
    const row = current.rows[0];
    const list: MeetingActionItem[] = Array.isArray(row.action_items) ? row.action_items : [];
    let matched = false;
    const nextList = list.map(entry => {
      if (entry.id !== itemId) return entry;
      matched = true;
      return { ...entry, done: desiredDone === undefined ? !entry.done : desiredDone };
    });
    if (!matched) throw new ApiError(404, "找不到这条待办事项");
    const updated = await c.query<MinuteRow>(
      `UPDATE meeting_minutes SET action_items=$3::jsonb, updated_at=now()
       WHERE workspace_id=$1 AND id=$2
       RETURNING *`,
      [workspaceId, minuteId, JSON.stringify(nextList)],
    );
    return { item: mapMinute({ ...updated.rows[0], itinerary_title: row.itinerary_title }, customers) };
  });
}

function buildMinuteFollowupDetail(minute: MeetingMinute): string {
  const sections: string[] = [];
  if (minute.location) sections.push(`地点：${minute.location}`);
  if (minute.attendees.length) sections.push(`参与人：${minute.attendees.join("、")}`);
  if (minute.summary) sections.push(`会谈摘要：\n${minute.summary}`);
  if (minute.customerNeeds) sections.push(`客户需求与规格：\n${minute.customerNeeds}`);
  if (minute.commercialSignals) sections.push(`商务信号：\n${minute.commercialSignals}`);
  if (minute.actionItems.length) {
    const lines = minute.actionItems.map(item => {
      const mark = item.done ? "[x]" : "[ ]";
      const meta = [item.owner, item.dueDate].filter(Boolean).join(" · ");
      return `${mark} ${item.text}${meta ? `（${meta}）` : ""}`;
    });
    sections.push(`行动项：\n${lines.join("\n")}`);
  }
  return sections.join("\n\n").slice(0, 15000);
}

export async function syncMeetingMinuteToCrm(user: User, minuteId: string): Promise<{
  item: MeetingMinute;
  eventId: string;
  alreadySynced: boolean;
}> {
  if (process.env.QUOTE_CRM_DISABLED === "1") {
    throw new ApiError(503, "CRM 已停用，无法同步跟进记录");
  }
  await store.migrate();
  const customers = await customerMap();
  // The CRM event, its receipt and the marker on the minute commit together.
  return store.transaction(async c => {
    const current = await c.query<MinuteRow>(
      `SELECT m.*, i.title AS itinerary_title
       FROM meeting_minutes m
       LEFT JOIN customer_itineraries i ON i.workspace_id=m.workspace_id AND i.id=m.itinerary_id
       WHERE m.workspace_id=$1 AND m.id=$2
       FOR UPDATE OF m`,
      [workspaceId, minuteId],
    );
    if (!current.rows.length) throw new ApiError(404, "找不到这条会议纪要");
    const item = mapMinute(current.rows[0], customers);
    if (item.syncedCrmEventId) {
      return { item, eventId: item.syncedCrmEventId, alreadySynced: true };
    }
    const eventId = await syncMinuteCrmTx(c, user, item);
    return { item: await markMinuteSynced(c, item.id, eventId, customers), eventId, alreadySynced: false };
  });
}

// Runs inside the caller's transaction, so the follow-up lands exactly when the minute does.
async function syncMinuteCrmTx(c: PoolClient, user: User, item: MeetingMinute): Promise<string> {
  const eventId = `minute-followup:${item.id}`;
  const detail = buildMinuteFollowupDetail(item);
  const commands: unknown[] = [
    {
      kind: "record_event",
      event: {
        id: eventId,
        customerId: item.customerId,
        kind: "followup",
        occurredAt: item.metAt,
        visibility: "workspace_shared",
        evidenceRefs: [],
        channel: "线下会面",
        summary: `线下会议纪要：${item.title}`.slice(0, 4000),
        ...(detail ? { detail } : {}),
      },
    },
  ];
  if (item.nextFollowUpAt) {
    commands.push({
      kind: "update_profile",
      customerId: item.customerId,
      patch: { nextFollowup: item.nextFollowUpAt },
    });
  }
  await executeCrmActionsIn(c, user, {
    opId: `minute-sync:${item.id}`,
    expectedVersions: {},
    commands,
  }, item.customerId);
  return eventId;
}

async function markMinuteSynced(
  c: PoolClient,
  minuteId: string,
  eventId: string,
  customers: Map<string, { id: string; name: string; disabled: boolean }>,
): Promise<MeetingMinute> {
  const updated = await c.query<MinuteRow>(
    `UPDATE meeting_minutes m
     SET synced_crm_event_id=$3, updated_at=now()
     WHERE m.workspace_id=$1 AND m.id=$2
     RETURNING m.*,
       (SELECT title FROM customer_itineraries i WHERE i.workspace_id=m.workspace_id AND i.id=m.itinerary_id) AS itinerary_title`,
    [workspaceId, minuteId, eventId],
  );
  return mapMinute(updated.rows[0], customers);
}

export async function deleteMeetingMinute(id: string): Promise<{ ok: true; id: string }> {
  await store.migrate();
  const result = await store.pool.query(
    "DELETE FROM meeting_minutes WHERE workspace_id=$1 AND id=$2",
    [workspaceId, id],
  );
  if (!result.rowCount) throw new ApiError(404, "找不到这条会议纪要");
  return { ok: true, id };
}
