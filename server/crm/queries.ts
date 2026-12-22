import type { PoolClient } from "pg";
import {
  computeDueFollowup, filterConfirmedTagLinks, suggestOrderStageHint, type CrmEvent, type CrmQueryFilter,
  type CrmSnapshotSummary, type CrmTagLink,
} from "../../src/crm-domain.ts";
import { migrateLegacyCrm } from "../../src/crm-migration.ts";
import { ordersOf } from "../../src/customers.ts";
import { today } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import { openAccess, type User } from "../auth.ts";
import { store, workspaceId } from "../store.ts";
import { chatSignals } from "./chat-signals.ts";
import { catalogState, eventColumns, linkColumns, readEntities, versionsOf, workspace } from "./sidecar.ts";
import { invalid } from "./validation.ts";

function grouped<T>(rows: T[], key: (row: T) => string | undefined) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!id) continue;
    const items = groups.get(id) ?? [];
    items.push(row);
    groups.set(id, items);
  }
  return groups;
}

function visible(user: User) {
  if (openAccess()) return { sql: "visibility='workspace_shared' AND $2::uuid IS NULL", member: null };
  return {
    sql: `(visibility='workspace_shared' OR EXISTS (SELECT 1 FROM wa_accounts a WHERE a.workspace_id=$1
      AND a.id=e.account_id AND a.status='active' AND ($2::uuid IS NULL OR a.member_id=$2)))`,
    member: user.role === "admin" ? null : user.id,
  };
}

async function followups(c: PoolClient, user: User, accounts?: string[]) {
  const scope = visible(user);
  const { rows } = await c.query<{ customerId: string; last: Date }>(`SELECT customer_id AS "customerId",max(occurred_at) AS last
    FROM crm_events e WHERE workspace_id=$1 AND kind='followup' AND occurred_at IS NOT NULL AND ${scope.sql}
    AND (visibility='workspace_shared' OR $3::uuid[] IS NULL OR account_id=ANY($3)) GROUP BY customer_id`, [workspaceId, scope.member, accounts]);
  return new Map(rows.map(row => [row.customerId, today(row.last)]));
}

export async function getCrmSnapshot(user: User, filter: CrmQueryFilter = {}) {
  const data = await workspace();
  const now = new Date();
  return store.transaction(async c => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return getCrmSnapshotTx(c,user,data,now,filter);
  });
}

export async function getCrmSnapshotTx(c: PoolClient, user: User, data: Awaited<ReturnType<typeof workspace>>,
  now: Date, filter: CrmQueryFilter = {}, accounts?: string[]) {
    const meta = await catalogState(c);
    const entities = await readEntities(c);
    const stored = new Map(entities.profiles.map(p => [p.customerId,p]));
    const missing = new Set(data.customers?.filter(customer => !stored.has(customer.id)).map(customer => customer.id));
    const legacy = missing.size ? migrateLegacyCrm(data, { catalog: meta.catalog }) : undefined;
    const catalog = legacy?.catalog ?? meta.catalog;
    for (const { raw, disabled, source, ...profile } of legacy?.profiles ?? []) {
      if (missing.has(profile.customerId)) stored.set(profile.customerId, profile);
    }
    const allCards = [...entities.opportunities, ...legacy?.opportunities.filter(o => missing.has(o.customerId)) ?? []];
    const cards = grouped(allCards, o => o.customerId);
    const links = await c.query<CrmTagLink>(`SELECT ${linkColumns} FROM crm_tag_links WHERE workspace_id=$1`, [workspaceId]);
    const allLinks = [...links.rows, ...legacy?.tagLinks.filter(t => missing.has(t.entityId)) ?? []];
    const owners = new Map(allCards.map(o => [o.id,o.customerId]));
    const customerOf = (t: CrmTagLink) => t.entityType === "customer" ? t.entityId : owners.get(t.entityId);
    const confirmed = grouped(filterConfirmedTagLinks(allLinks, catalog), customerOf);
    const signals = await chatSignals(c, user, now.toISOString(), accounts);
    const last = await followups(c, user, accounts);
    for (const e of legacy?.events ?? []) if (e.customerId && missing.has(e.customerId) && e.occurredAt) {
      const date = today(new Date(e.occurredAt));
      if (date > (last.get(e.customerId) ?? "")) last.set(e.customerId, date);
    }
    const summary: CrmSnapshotSummary = { active: 0, archived: 0, disabled: 0, opportunities: 0, mustReply: 0,
      mustReplyThreadCount: 0, dueFollowup: 0, byStage: { S1: 0,S2: 0,S3: 0,S4: 0,S5: 0 }, byTagId: Object.create(null) };
    const profiles = [];
    const day = today(now);
    const signalsByCustomer = new Map<string, ReturnType<typeof signals> & { dueFollowup: boolean }>();
    const hints = new Map<string, ReturnType<typeof suggestOrderStageHint>>();
    for (const { id, name, disabled } of data.customers ?? []) {
      const p = stored.get(id)!;
      const opportunities = cards.get(id) ?? [];
      const primary = opportunities.find(o => o.isPrimary);
      const tags = new Set(confirmed.get(id)?.map(t => t.tagId));
      const chat = signals(id);
      const dueFollowup = computeDueFollowup({ ...p, today: day, disabled, lastFollowupDate: last.get(id),
        status: primary?.status, pausedResumeDate: primary?.pausedResumeDate, nextFollowup: p.nextFollowup || primary?.nextFollowup });
      if (filter.noMatch || filter.view === "archived" && !p.archivedAt ||
        filter.owner && filter.owner !== p.owner || filter.tier && filter.tier !== p.tier ||
        filter.legacySilentActivate !== undefined && filter.legacySilentActivate !== p.legacySilentActivate ||
        filter.stageNeedsConfirm !== undefined && filter.stageNeedsConfirm !== p.stageNeedsConfirm ||
        (filter.stage || filter.status) && !opportunities.some(o => (!filter.stage || o.stage === filter.stage) &&
          (!filter.status || o.status === filter.status)) || filter.tagIds?.some(tag => !tags.has(tag)) ||
        filter.filter === "must_reply" && !chat.mustReply || filter.filter === "due_followup" && !dueFollowup ||
        filter.filter === "tier_a" && p.tier !== "A" || filter.filter === "silent_activate" && !p.legacySilentActivate) continue;
      profiles.push({ ...p, name, disabled });
      signalsByCustomer.set(id, { ...chat, dueFollowup });
      hints.set(id, suggestOrderStageHint(ordersOf(data, id)));
      summary[disabled ? "disabled" : p.archivedAt ? "archived" : "active"]++;
      if (chat.mustReply) summary.mustReply++;
      summary.mustReplyThreadCount += chat.mustReplyThreadCount;
      if (dueFollowup) summary.dueFollowup++;
      for (const tag of tags) summary.byTagId[tag] = (summary.byTagId[tag] ?? 0) + 1;
      for (const o of opportunities) summary.byStage[o.stage]++;
    }
    const opportunities = allCards.filter(o => signalsByCustomer.has(o.customerId));
    summary.opportunities = opportunities.length;
    const hasLegacy = Boolean(data.crmLogs?.length) || data.customers?.some(c =>
      Object.values(c.crm ?? {}).some(v => Array.isArray(v) ? v.length > 0 :
        typeof v === "string" ? v.trim().length > 0 : v != null && v !== false));
    const migrated = !hasLegacy || !!(await c.query("SELECT 1 FROM crm_migration_state WHERE workspace_id=$1", [workspaceId])).rowCount;
    return { profiles, opportunities, catalog, tagLinks: allLinks.filter(t => signalsByCustomer.has(customerOf(t) ?? "")),
      signalsByCustomer: Object.fromEntries(signalsByCustomer), orderHintsByCustomer: Object.fromEntries(hints),
      summary, versions: versionsOf(profiles, opportunities, meta.version), migrated };
}

export async function getCustomerTimeline(user: User, customerId: string, { limit = 50, cursor }: { limit?: number; cursor?: string }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
  const data = await workspace();
  if (!data.customers?.some(customer => customer.id === customerId)) throw new ApiError(404, "客户不存在");
  let events: CrmEvent[];
  if (!(await store.pool.query("SELECT 1 FROM crm_profiles WHERE workspace_id=$1 AND customer_id=$2", [workspaceId, customerId])).rowCount) {
    const legacy = migrateLegacyCrm(data).events.filter(e => e.customerId === customerId)
      .map(({ raw, association, source, ...event }) => event);
    const time = (event: CrmEvent) => event.occurredAt ? Date.parse(event.occurredAt) : -Infinity;
    legacy.sort((a, b) => time(b) - time(a) || (a.id < b.id ? -1 : 1));
    const from = cursor ? legacy.findIndex(e => e.id === cursor) + 1 : 0;
    if (cursor && !from) invalid("翻页位置无效");
    events = legacy.slice(from, from + limit + 1);
  } else {
    const scope = visible(user);
    const result = await store.pool.query<CrmEvent>(`WITH visible_events AS NOT MATERIALIZED (
      SELECT * FROM crm_events e WHERE workspace_id=$1 AND customer_id=$3 AND ${scope.sql})
      SELECT ${eventColumns} FROM visible_events e WHERE ($4::text IS NULL OR EXISTS (
        SELECT 1 FROM visible_events anchor WHERE anchor.id=$4
        AND (COALESCE(anchor.occurred_at,'-infinity')>COALESCE(e.occurred_at,'-infinity')
          OR anchor.occurred_at IS NOT DISTINCT FROM e.occurred_at AND anchor.id<e.id)))
      ORDER BY occurred_at DESC NULLS LAST,id LIMIT $5`,
      [workspaceId, scope.member, customerId, cursor, limit + 1]);
    events = result.rows;
  }
  return { events: events.slice(0, limit), nextCursor: events.length > limit ? events[limit - 1].id : null };
}

const CRM_EVENT_KINDS = new Set<CrmEvent["kind"]>([
  "followup", "chat_summary", "stage_change", "tier_change", "archive_change", "order_link",
]);

export async function getCrmEvents(
  user: User,
  { limit = 50, cursor, kind, customerId }: {
    limit?: number;
    cursor?: string;
    kind?: CrmEvent["kind"];
    customerId?: string;
  } = {},
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
  if (kind !== undefined && !CRM_EVENT_KINDS.has(kind)) invalid();
  const data = await workspace();
  if (customerId && !data.customers?.some(customer => customer.id === customerId)) throw new ApiError(404, "客户不存在");
  return store.transaction(async c => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const scope = visible(user);
    const migrated = !!(await c.query("SELECT 1 FROM crm_migration_state WHERE workspace_id=$1", [workspaceId])).rowCount;
    const storedRows = await c.query<{ customer_id: string }>(
      "SELECT customer_id FROM crm_profiles WHERE workspace_id=$1", [workspaceId],
    );
    const stored = new Set(storedRows.rows.map(r => r.customer_id));
    const missing = new Set((data.customers ?? []).filter(customer => !stored.has(customer.id)).map(customer => customer.id));
    const needsLegacy = customerId ? missing.has(customerId) : (!migrated || missing.size > 0);
    if (!needsLegacy) {
      const result = await c.query<CrmEvent>(`WITH visible_events AS NOT MATERIALIZED (
        SELECT * FROM crm_events e WHERE workspace_id=$1 AND ${scope.sql}
          AND ($3::text IS NULL OR customer_id=$3)
          AND ($4::text IS NULL OR kind=$4))
        SELECT ${eventColumns} FROM visible_events e WHERE ($5::text IS NULL OR EXISTS (
          SELECT 1 FROM visible_events anchor WHERE anchor.id=$5
          AND (COALESCE(anchor.occurred_at,'-infinity')>COALESCE(e.occurred_at,'-infinity')
            OR anchor.occurred_at IS NOT DISTINCT FROM e.occurred_at AND anchor.id<e.id)))
        ORDER BY occurred_at DESC NULLS LAST,id LIMIT $6`,
        [workspaceId, scope.member, customerId ?? null, kind ?? null, cursor ?? null, limit + 1]);
      if (cursor && !result.rows.length) {
        const hasAnchor = await c.query(`SELECT 1 FROM crm_events e WHERE workspace_id=$1 AND id=$3 AND ${scope.sql}
          AND ($4::text IS NULL OR customer_id=$4) AND ($5::text IS NULL OR kind=$5)`,
          [workspaceId, scope.member, cursor, customerId ?? null, kind ?? null]);
        if (!hasAnchor.rowCount) invalid("翻页位置无效");
      }
      const events = result.rows;
      return { events: events.slice(0, limit), nextCursor: events.length > limit ? events[limit - 1].id : null };
    }

    const dbRows = await c.query<CrmEvent>(`SELECT ${eventColumns} FROM crm_events e
      WHERE workspace_id=$1 AND ${scope.sql}
        AND ($3::text IS NULL OR customer_id=$3)
        AND ($4::text IS NULL OR kind=$4)`,
      [workspaceId, scope.member, customerId ?? null, kind ?? null]);
    const byId = new Map<string, CrmEvent>(dbRows.rows.map(row => [row.id, row]));
    for (const { raw, association, source, ...event } of migrateLegacyCrm(data).events) {
      if (byId.has(event.id)) continue;
      if (customerId) {
        if (event.customerId !== customerId) continue;
      } else if (event.customerId ? !missing.has(event.customerId) : migrated) {
        continue;
      }
      if (kind && event.kind !== kind) continue;
      byId.set(event.id, event);
    }
    const merged = [...byId.values()];
    const time = (event: CrmEvent) => event.occurredAt ? Date.parse(event.occurredAt) : -Infinity;
    merged.sort((a, b) => time(b) - time(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const from = cursor ? merged.findIndex(e => e.id === cursor) + 1 : 0;
    if (cursor && !from) invalid("翻页位置无效");
    const events = merged.slice(from, from + limit + 1);
    return { events: events.slice(0, limit), nextCursor: events.length > limit ? events[limit - 1].id : null };
  });
}
