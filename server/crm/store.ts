import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  CRM_TAG_CARDINALITY, type CrmActionReceipt, type CrmActionRequest, type CrmEvent,
  type CrmTagDefinition, type CrmTagLink,
} from "../../src/crm-domain.ts";
import { migrateLegacyCrm } from "../../src/crm-migration.ts";
import { ordersOf } from "../../src/customers.ts";
import { ApiError } from "../api-error.ts";
import type { User } from "../auth.ts";
import { hash, store, workspaceId } from "../store.ts";
import { authorize, resolve } from "./chat-signals.ts";
import {
  catalogState, initialize, readEntities, saveEvent, saveLink, saveOpportunity, saveProfile,
  saveTag, versionsOf, workspace,
} from "./sidecar.ts";
import { denied, invalid, validateRequest } from "./validation.ts";

export { getCrmEvents, getCrmSnapshot, getCustomerTimeline } from "./queries.ts";

export async function migrateWorkspaceToSidecar(user: User, { dryRun }: { dryRun: boolean }) {
  if (user.role !== "admin") denied();
  const data = await workspace();
  return store.transaction(async c => {
    const meta = await catalogState(c, dryRun ? "" : " FOR UPDATE");
    const legacy = migrateLegacyCrm(data, { catalog: meta.catalog, now: new Date().toISOString() });
    const { version, summary, anomalies } = legacy;
    if (!dryRun) {
      const existing = await c.query("SELECT customer_id FROM crm_profiles WHERE workspace_id=$1", [workspaceId]);
      const missing = new Set(legacy.profiles.map(p => p.customerId));
      for (const row of existing.rows) missing.delete(row.customer_id);
      await initialize(c, legacy, missing, true);
      if (legacy.catalog.length > meta.catalog.length)
        await c.query("UPDATE crm_catalog_meta SET version=version+1 WHERE workspace_id=$1", [workspaceId]);
      await c.query(`INSERT INTO crm_migration_state(workspace_id,mapping_version,summary,anomalies)
        VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id) DO UPDATE SET mapping_version=excluded.mapping_version,
        summary=excluded.summary,anomalies=excluded.anomalies,migrated_at=now()
        WHERE (crm_migration_state.mapping_version,crm_migration_state.summary,crm_migration_state.anomalies)
        IS DISTINCT FROM (excluded.mapping_version,excluded.summary,excluded.anomalies)`,
        [workspaceId, version, summary, JSON.stringify(anomalies)]);
    }
    return { dryRun, version, summary, anomalies };
  });
}

type Access = Awaited<ReturnType<typeof authorize>>;
type Versions = CrmActionRequest["expectedVersions"];

async function targets(c: PoolClient, request: CrmActionRequest, access: Access, route?: string) {
  const customers = new Set<string>();
  const ids = new Set<string>();
  const owners = new Map<string, string>();
  function add(id?: string) {
    if (!id || route && route !== id) invalid("命令与客户不匹配");
    customers.add(id);
  }
  for (const cmd of request.commands) {
    if (cmd.kind === "update_profile") add(cmd.customerId);
    if (cmd.kind === "save_opportunity") {
      const { id, customerId } = cmd.opportunity;
      if (owners.has(id)) invalid();
      owners.set(id, customerId);
      ids.add(id);
      add(customerId);
    }
    if (cmd.kind === "record_event") {
      const customer = cmd.event.customerId ?? route;
      add(customer);
      if (cmd.event.opportunityId) ids.add(cmd.event.opportunityId);
      for (const ref of cmd.event.evidenceRefs) if (ref.kind === "message" &&
        access.threads.get(ref.threadId)?.customerId !== customer) denied();
    }
    const target = cmd.kind === "link_tag" ? cmd.link : cmd.kind === "unlink_tag" ? cmd.target :
      cmd.kind === "decide_suggestion" ? access.suggestions.get(cmd.id) : undefined;
    if (target?.entityType === "customer") add(target.entityId);
    if (target?.entityType === "opportunity") ids.add(target.entityId);
    if (cmd.kind === "resolve_reply") add(access.threads.get(cmd.threadId)?.customerId);
  }
  const expected = new Set(Object.keys(request.expectedVersions.opportunities ?? {}));
  if (ids.size || expected.size) {
    const { rows } = await c.query(`SELECT id,customer_id FROM crm_opportunities
      WHERE workspace_id=$1 AND id=ANY($2)`, [workspaceId, [...ids, ...expected]]);
    for (const row of rows) {
      if (owners.has(row.id) && owners.get(row.id) !== row.customer_id) invalid("商机不能转给其他客户");
      owners.set(row.id, row.customer_id);
    }
    for (const id of ids) {
      if (id.startsWith("legacy:")) {
        if (owners.has(id) && owners.get(id) !== id.slice(7)) invalid();
        owners.set(id, id.slice(7));
      }
      if (!owners.has(id)) throw new ApiError(404, "商机不存在");
      add(owners.get(id));
    }
  }
  if (route && !customers.size) add(route);
  const locks = new Set([...customers, ...Object.keys(request.expectedVersions.profiles ?? {})]);
  for (const id of expected) {
    const owner = owners.get(id) ?? (id.startsWith("legacy:") ? id.slice(7) : undefined);
    if (owner) locks.add(owner);
  }
  return { customers, locks };
}

function checkVersions(expected: Versions, current: ReturnType<typeof versionsOf>) {
  const stale = (["profiles","opportunities"] as const).some(key =>
    Object.entries(expected[key] ?? {}).some(([id, v]) => (Object.hasOwn(current[key], id) ? current[key][id] : 0) !== v));
  if (stale || expected.catalog !== undefined && expected.catalog !== current.catalog)
    throw Object.assign(new ApiError(409, "CRM 信息已更新，请刷新后重试"), { versions: current });
}

function enabled(tags: Map<string, CrmTagDefinition>, id: string) {
  const tag = tags.get(id);
  if (!tag || tag.disabled) invalid("标签不存在或已停用");
  return tag;
}

export async function linkTag(c: PoolClient, tags: Map<string, CrmTagDefinition>, link: CrmTagLink) {
  const tag = enabled(tags, link.tagId);
  if (link.acceptance === "confirmed" && CRM_TAG_CARDINALITY[tag.dimension] === "single") {
    await c.query(`DELETE FROM crm_tag_links l USING crm_tag_catalog t WHERE l.workspace_id=$1
      AND l.entity_type=$2 AND l.entity_id=$3 AND l.acceptance='confirmed'
      AND t.workspace_id=l.workspace_id AND t.id=l.tag_id AND t.dimension=$4`,
      [workspaceId, link.entityType, link.entityId, tag.dimension]);
  }
  await saveLink(c, link);
}

export async function executeCrmActions(user: User, request: unknown, route?: string) {
  validateRequest(user, request);
  const data = await workspace();
  return store.transaction(c => executeCrmActionsTx(c, user, request, { route, data }));
}

/** Same actions, committed in a transaction the caller already owns. */
export async function executeCrmActionsIn(c: PoolClient, user: User, request: unknown, route?: string) {
  const data = await workspace();
  return executeCrmActionsTx(c, user, request, { route, data });
}

export async function executeCrmActionsTx(c: PoolClient, user: User, request: unknown,
  scope: { route?: string; data?: Awaited<ReturnType<typeof workspace>>; customerIds?: string[] } = {}) {
  validateRequest(user, request);
  const { opId, commands, expectedVersions } = request;
  const { data, route } = scope;
  const digest = hash({ request, route });
  await authorize(c, user, commands, route, false);
  const key = [workspaceId, user.id, opId];
  // Serialize concurrent first submissions without reserving a receipt outside the transaction.
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify(key)]);
  const previous = await c.query<{ request_hash: string; receipt: CrmActionReceipt }>(
    "SELECT request_hash,receipt FROM crm_action_receipts WHERE workspace_id=$1 AND actor_id=$2 AND op_id=$3", key);
  if (previous.rows.length) {
    if (previous.rows[0].request_hash !== digest) throw new ApiError(409, "操作编号已用于其他请求");
    return previous.rows[0].receipt;
  }

  const access = await authorize(c, user, commands, route, true);
  const { customers, locks } = await targets(c, request, access, route);
  const allowed = scope.customerIds;
  if (allowed && [...locks].some(id => !allowed.includes(id))) denied();
  const existing = await c.query("SELECT customer_id FROM crm_profiles WHERE workspace_id=$1 AND customer_id=ANY($2)",
    [workspaceId, [...customers]]);
  const saveCatalog = commands.some(cmd => cmd.kind === "save_tag");
  const meta = await catalogState(c, saveCatalog || existing.rowCount !== customers.size ? " FOR UPDATE" : " FOR SHARE");
  const entities = await readEntities(c, locks);
  const profiles = new Map(entities.profiles.map(p => [p.customerId,p]));
  const cards = new Map(entities.opportunities.map(o => [o.id,o]));
  const missing = new Set([...customers].filter(id => !profiles.has(id)));
  const recordedAt = new Date().toISOString();
  if (!data && profiles.size < locks.size) throw new ApiError(409, "请先在客户页完成档案迁移");
  const legacy = data && profiles.size < locks.size ? migrateLegacyCrm(data, { now: recordedAt, catalog: meta.catalog }) : undefined;
  if (legacy) {
    const projected = new Set([...locks].filter(id => !profiles.has(id)));
    for (const p of legacy.profiles) if (projected.has(p.customerId)) profiles.set(p.customerId, p);
    for (const o of legacy.opportunities) if (projected.has(o.customerId)) cards.set(o.id, o);
    for (const id of missing) if (!profiles.has(id)) throw new ApiError(404, "客户不存在");
  }
  const versions = () => versionsOf([...profiles.values()], [...cards.values()], meta.version);
  checkVersions(expectedVersions, versions());
  if (legacy && missing.size) await initialize(c, legacy, missing);
  const tags = new Map((legacy && missing.size ? legacy.catalog : meta.catalog).map(tag => [tag.id, tag]));
  const dirtyProfiles = new Set<string>();
  const dirtyCards = new Set<string>();
  const eventIds: string[] = [];
  async function record(event: Omit<CrmEvent, "actor" | "opId" | "recordedAt">) {
    await saveEvent(c, { ...event, actor: user.name, opId, recordedAt }, user.id);
    eventIds.push(event.id);
  }
  function change(customerId: string, kind: CrmEvent["kind"], summary: string, opportunityId?: string) {
    return record({ id: randomUUID(), kind, summary, customerId, opportunityId, occurredAt: recordedAt,
      visibility: "workspace_shared", evidenceRefs: [] });
  }
  function touch(target: Pick<CrmTagLink, "entityType" | "entityId">) {
    if (target.entityType === "customer") dirtyProfiles.add(target.entityId);
    else {
      if (!cards.has(target.entityId)) invalid("商机不存在");
      dirtyCards.add(target.entityId);
    }
  }
  for (const cmd of commands) {
    switch (cmd.kind) {
      case "update_profile": {
        const p = profiles.get(cmd.customerId)!;
        if (cmd.patch.tier !== undefined && cmd.patch.tier !== p.tier)
          await change(p.customerId, "tier_change", "档位调整为" + (cmd.patch.tier ?? "未分级"));
        if (cmd.patch.archivedAt !== undefined && !!cmd.patch.archivedAt !== !!p.archivedAt)
          await change(p.customerId, "archive_change", cmd.patch.archivedAt ? "已归档" : "已恢复");
        Object.assign(p, cmd.patch);
        dirtyProfiles.add(cmd.customerId);
        break;
      }
      case "save_opportunity": {
        const o = cmd.opportunity;
        const previous = cards.get(o.id);
        if (previous && previous.customerId !== o.customerId) invalid();
        if (o.isPrimary && [...cards.values()].some(other => other.customerId === o.customerId && other.id !== o.id && other.isPrimary))
          throw new ApiError(409, "客户已有主商机");
        if (o.lossReasonTagIds.some(id => enabled(tags, id).dimension !== "loss_reason")) invalid();
        if (data) {
          const orders = new Set(ordersOf(data, o.customerId).map(q => q.id));
          if (o.linkedOrderIds.some(id => !orders.has(id))) invalid("关联订单与客户不匹配");
        } else if (!previous || previous.status !== "open" ||
          hash({ ...previous, stage: o.stage }) !== hash({ ...o, stageEnteredAt: o.stageEnteredAt ?? previous.stageEnteredAt }))
          invalid("仅允许调整已有商机阶段");
        if (previous?.stage !== o.stage || previous?.status !== o.status)
          await change(o.customerId, "stage_change", o.title + " · " + o.stage + " · " + o.status, o.id);
        cards.set(o.id, { ...o, version: previous?.version ?? 0 });
        dirtyCards.add(o.id);
        break;
      }
      case "save_tag": {
        const old = tags.get(cmd.tag.id);
        if (old && old.dimension !== cmd.tag.dimension) invalid("不能变更已有标签的维度");
        const tag = { ...cmd.tag, system: old?.system ?? false };
        await saveTag(c, tag);
        tags.set(tag.id, tag);
        break;
      }
      case "link_tag":
        touch(cmd.link);
        await linkTag(c, tags, cmd.link);
        break;
      case "unlink_tag": {
        const t = cmd.target;
        touch(t);
        await c.query("DELETE FROM crm_tag_links WHERE workspace_id=$1 AND entity_type=$2 AND entity_id=$3 AND tag_id=$4",
          [workspaceId, t.entityType, t.entityId, t.tagId]);
        break;
      }
      case "decide_suggestion": {
        const s = access.suggestions.get(cmd.id)!;
        if (s.sourceJobId && (!tags.has(s.tagId) || tags.get(s.tagId)?.disabled)) throw new ApiError(409, "标签已停用");
        const decision = await c.query(`UPDATE crm_ai_suggestions SET status=$3,decided_at=now(),decided_by=$4
          WHERE workspace_id=$1 AND id=$2 AND status='pending' AND evidence_version=$5
          AND account_id IS NOT DISTINCT FROM $6 AND entity_type=$7 AND entity_id=$8 AND tag_id=$9
          AND source_job_id IS NOT DISTINCT FROM $10`,
          [workspaceId, s.id, cmd.status, user.id, cmd.evidenceVersion, s.accountId, s.entityType, s.entityId, s.tagId, s.sourceJobId]);
        if (!decision.rowCount) throw new ApiError(409, "建议已处理或证据已更新");
        await c.query(`UPDATE crm_ai_suggestions other SET status='invalidated',decided_at=now(),decided_by=$3
          FROM crm_ai_suggestions chosen WHERE chosen.workspace_id=$1 AND chosen.id=$2 AND other.status='pending'
          AND other.workspace_id=chosen.workspace_id AND other.entity_type=chosen.entity_type AND other.entity_id=chosen.entity_id
          AND other.account_id=chosen.account_id AND other.dedupe_key=chosen.dedupe_key
          AND other.evidence_version=chosen.evidence_version AND other.evidence_refs->0->>'threadId'=chosen.evidence_refs->0->>'threadId'
          AND (other.source_job_id IS NULL)<>(chosen.source_job_id IS NULL)`, [workspaceId, s.id, user.id]);
        if (cmd.status === "accepted") {
          touch(s);
          await linkTag(c, tags, { entityType: s.entityType, entityId: s.entityId, tagId: s.tagId,
            source: "ai", acceptance: "confirmed", evidenceVersion: cmd.evidenceVersion });
        }
        break;
      }
      case "record_event": {
        const customerId = cmd.event.customerId ?? route;
        if (cmd.event.opportunityId && cards.get(cmd.event.opportunityId)?.customerId !== customerId) invalid();
        await record({ ...cmd.event, customerId });
        break;
      }
      case "resolve_reply":
        await resolve(c, user, access.threads.get(cmd.threadId)!, cmd.resolvedInboundMessageId);
        break;
    }
  }
  for (const id of dirtyProfiles) {
    const p = profiles.get(id)!;
    p.version++;
    await saveProfile(c, p);
  }
  for (const id of dirtyCards) {
    const o = cards.get(id)!;
    o.version++;
    await saveOpportunity(c, o);
  }
  if (saveCatalog || tags.size > meta.catalog.length) {
    await c.query("UPDATE crm_catalog_meta SET version=version+1 WHERE workspace_id=$1", [workspaceId]);
    meta.version++;
  }
  const receipt: CrmActionReceipt = { opId, versions: versions(), eventIds, recordedAt };
  await c.query(`INSERT INTO crm_action_receipts(workspace_id,actor_id,op_id,request_hash,receipt)
    VALUES($1,$2,$3,$4,$5)`, [...key, digest, receipt]);
  return receipt;
}
