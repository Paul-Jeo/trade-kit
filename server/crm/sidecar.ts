import type { PoolClient } from "pg";
import {
  DEFAULT_CRM_TAG_CATALOG, type CrmEvent, type CrmOpportunity, type CrmProfile, type CrmTagDefinition, type CrmTagLink,
} from "../../src/crm-domain.ts";
import { migrateLegacyCrm } from "../../src/crm-migration.ts";
import { initialWorkspace, type Data } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import { store, workspaceId } from "../store.ts";

export async function workspace(): Promise<Data> {
  return (await store.state()).data ?? initialWorkspace();
}

const profileFields = ["customerId","tier","archivedAt","doNotContact","owner","nextFollowup","nextAction",
  "cityPort","cycle","cycleDays","needs","latestSummary","legacySilentActivate","stageNeedsConfirm","version"] as const;
const opportunityFields = ["id","customerId","title","isPrimary","stage","status","pausedResumeDate","wonAt",
  "wonBasis","historicalWon","lostAt","lostFromStage","lossReasonTagIds","linkedOrderIds","nextFollowup","nextAction","version"] as const;
const tagFields = ["id","dimension","label","aliases","tone","system","disabled"] as const;
const linkFields = ["entityType","entityId","tagId","source","acceptance","evidenceVersion"] as const;
const eventFields = ["id","customerId","opportunityId","kind","actor","occurredAt","recordedAt","opId",
  "evidenceRefs","visibility","summary","detail","channel"] as const;

function column(key: string) {
  return key === "system" ? "is_system" : key.replace(/[A-Z]/g, letter => "_" + letter.toLowerCase());
}

function select(fields: readonly string[]) {
  return fields.map(key => column(key) + ' AS "' + key + '"').join(",");
}

export const eventColumns = select(eventFields);
export const linkColumns = select(linkFields);

// Only static field lists supply identifiers. PostgreSQL handles arrays and JSON in the same bulk insert.
async function insert<T>(c: PoolClient, table: string, fields: readonly (keyof T & string)[], rows: readonly T[],
  conflict = "DO NOTHING") {
  if (!rows.length) return 0;
  const columns = fields.map(column).join(",");
  const values = rows.map(row => Object.fromEntries(fields.map(key => [column(key), row[key]])));
  const result = await c.query(`INSERT INTO ${table}(workspace_id,${columns})
    SELECT $1,${columns} FROM jsonb_populate_recordset(NULL::${table},$2)
    ON CONFLICT ${conflict}`, [workspaceId, JSON.stringify(values)]);
  return result.rowCount;
}

function update(fields: readonly string[]) {
  return fields.map(column).map(key => key + "=excluded." + key).join(",");
}

export async function saveProfile(c: PoolClient, profile: CrmProfile) {
  await insert(c, "crm_profiles", profileFields, [profile],
    "(workspace_id,customer_id) DO UPDATE SET updated_at=now()," + update(profileFields.slice(1)));
}

export async function saveOpportunity(c: PoolClient, opportunity: CrmOpportunity) {
  // The server owns the stage clock, including writes from clients that predate it.
  const saved = await insert(c, "crm_opportunities", opportunityFields, [opportunity],
    `(workspace_id,id) DO UPDATE SET updated_at=now(),stage_entered_at=CASE
      WHEN (crm_opportunities.stage,crm_opportunities.status) IS DISTINCT FROM (excluded.stage,excluded.status)
      THEN now() ELSE crm_opportunities.stage_entered_at END,` + update(opportunityFields.slice(2)) +
    " WHERE crm_opportunities.customer_id=excluded.customer_id AND crm_opportunities.version=excluded.version-1");
  if (!saved) throw new ApiError(409, "商机编号冲突");
}

export async function saveTag(c: PoolClient, tag: CrmTagDefinition) {
  await insert(c, "crm_tag_catalog", tagFields, [tag],
    "(workspace_id,id) DO UPDATE SET " + update(["label","aliases","tone","disabled"]));
}

export async function saveLink(c: PoolClient, link: CrmTagLink) {
  await insert(c, "crm_tag_links", linkFields, [link],
    "(workspace_id,entity_type,entity_id,tag_id) DO UPDATE SET " + update(linkFields.slice(3)));
}

export async function saveEvent(c: PoolClient, event: CrmEvent, actorId: string) {
  const accountId = event.evidenceRefs.find(ref => ref.kind === "message")?.accountId;
  if (!await insert(c, "crm_events", [...eventFields,"actorId","accountId"], [{ ...event, actorId, accountId }]))
    throw new ApiError(409, "记录编号已存在");
}

export async function catalogState(c: PoolClient, lock: "" | " FOR SHARE" | " FOR UPDATE" = "") {
  if (lock) await c.query("INSERT INTO crm_catalog_meta(workspace_id) VALUES($1) ON CONFLICT DO NOTHING", [workspaceId]);
  const meta = await c.query("SELECT version FROM crm_catalog_meta WHERE workspace_id=$1" + lock, [workspaceId]);
  const tags = await c.query<CrmTagDefinition>(`SELECT ${select(tagFields)} FROM crm_tag_catalog
    WHERE workspace_id=$1 ORDER BY id`, [workspaceId]);
  const catalog = new Map(DEFAULT_CRM_TAG_CATALOG.map(tag => [tag.id, tag]));
  for (const tag of tags.rows) catalog.set(tag.id, tag);
  if (lock && tags.rows.length < catalog.size) await insert(c, "crm_tag_catalog", tagFields, DEFAULT_CRM_TAG_CATALOG);
  return { version: Number(meta.rows[0]?.version ?? 1), catalog: [...catalog.values()] };
}

export async function readEntities(c: PoolClient, customers?: Set<string>) {
  const args = customers ? [workspaceId, [...customers]] : [workspaceId];
  const scope = customers ? " AND customer_id=ANY($2)" : "";
  const lock = customers ? " FOR UPDATE" : "";
  const profiles = await c.query<CrmProfile>(`SELECT ${select(profileFields)} FROM crm_profiles
    WHERE workspace_id=$1${scope} ORDER BY customer_id${lock}`, args);
  const opportunities = await c.query<CrmOpportunity>(`SELECT ${select(opportunityFields)},
    to_char(stage_entered_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "stageEnteredAt" FROM crm_opportunities
    WHERE workspace_id=$1${scope} ORDER BY id${lock}`, args);
  for (const row of [...profiles.rows, ...opportunities.rows]) {
    for (const [key, value] of Object.entries(row)) if (value === null) Reflect.deleteProperty(row, key);
  }
  return { profiles: profiles.rows, opportunities: opportunities.rows };
}

export function versionsOf(profiles: CrmProfile[], opportunities: CrmOpportunity[], catalog: number) {
  return { profiles: Object.fromEntries(profiles.map(p => [p.customerId, p.version])),
    opportunities: Object.fromEntries(opportunities.map(o => [o.id, o.version])), catalog };
}

export type Legacy = ReturnType<typeof migrateLegacyCrm>;

export async function initialize(c: PoolClient, legacy: Legacy, missing: Set<string>, migrateAll = false) {
  await insert(c, "crm_tag_catalog", tagFields, legacy.catalog);
  const profiles = legacy.profiles.filter(p => missing.has(p.customerId));
  await insert(c, "crm_profiles", profileFields, profiles);
  const opportunities = legacy.opportunities.filter(o => missing.has(o.customerId));
  if (opportunities.length && await insert(c, "crm_opportunities", opportunityFields, opportunities) !== opportunities.length)
    throw new ApiError(409, "旧商机编号冲突");
  await insert(c, "crm_tag_links", linkFields, legacy.tagLinks.filter(t => missing.has(t.entityId)));
  const events = legacy.events.filter(e => migrateAll || e.customerId && missing.has(e.customerId));
  await insert(c, "crm_events", [...eventFields,"rawLegacy"], events.map(e => ({ ...e, rawLegacy: e.raw })));
  if (events.length && (await c.query(`SELECT 1 FROM crm_events WHERE workspace_id=$1 AND id=ANY($2)
    AND raw_legacy IS NULL LIMIT 1`, [workspaceId, events.map(e => e.id)])).rowCount)
    throw new ApiError(409, "旧跟进记录编号冲突");
}
