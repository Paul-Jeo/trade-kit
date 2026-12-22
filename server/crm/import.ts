import { customer as validateCustomer } from "../validation/customers.ts";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { normalizePhone } from "../../src/chat-types.ts";
import { languages } from "../../src/companies.ts";
import { CRM_TAG_CARDINALITY, isCrmDate, type CrmOpportunity, type CrmProfile } from "../../src/crm-domain.ts";
import { migrateLegacyCrm } from "../../src/crm-migration.ts";
import { initialWorkspace, type Customer } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import { hash, lockWorkspaceTx, store, workspaceId } from "../store.ts";
import { catalogState, initialize, readEntities, saveOpportunity, saveProfile } from "./sidecar.ts";
import { linkTag } from "./store.ts";
import { denied, invalid, object } from "./validation.ts";

type Row = Record<string, unknown>;
type Outcome = { row: number; rowKey?: unknown; customerId?: string; action: "create" | "update" | "unchanged" | "ambiguous" | "rejected";
  reason?: string; version?: number; profileVersion?: number };
const contactFields = ["name","contact","phone","email","address","registration","currency","language","note","disabled"];
const profileFields = ["owner","cityPort","cycle","needs","latestSummary","nextAction","nextFollowup","doNotContact"];

function keys(row: Row | Customer) {
  const phone = normalizePhone(String(row.phone ?? ""));
  const email = String(row.email ?? "").trim().toLowerCase();
  return [phone && "p:"+phone, email && "e:"+email].filter(Boolean);
}

function patch(row: Row, fields: string[]) {
  return Object.fromEntries(fields.filter(k => Object.hasOwn(row,k)).map(k =>
    [k, typeof row[k] === "string" ? row[k].trim() : row[k]]));
}

export async function upsertCustomersBatchTx(c: PoolClient, input: Row, opId: string, allowed?: Set<string>) {
  const { items, baseRevision, dryRun = false } = input;
  if (!Array.isArray(items) || !items.length || items.length > 100) invalid();
  await lockWorkspaceTx(c);
  const { revision, data: saved } = await store.stateTx(c);
  if (baseRevision !== undefined && baseRevision !== revision)
    throw Object.assign(new ApiError(409,"工作区版本已变化"), { versions: { workspace: revision } });
  const data = saved ?? initialWorkspace();
  const customers = new Map((data.customers ?? []).map(v => [v.id,v]));
  const index = new Map<string, Set<string>>();
  for (const customer of customers.values()) for (const key of keys(customer)) {
    const ids = index.get(key) ?? new Set<string>();
    ids.add(customer.id);
    index.set(key,ids);
  }
  const seen = new Map<string, Outcome>();
  const rows: Outcome[] = [];
  const plans = items.map((item: unknown,i) => {
    object(item);
    const out: Outcome = { row: i+1, rowKey: item.rowKey, action: "unchanged" };
    rows.push(out);
    const identity = keys(item);
    const hits = new Set(identity.flatMap(k => [...index.get(k) ?? []]));
    const explicit = typeof item.customerId === "string" ? item.customerId : undefined;
    const id = explicit ?? [...hits][0] ?? randomUUID();
    const previous = customers.get(id);
    if (allowed && (!allowed.has(id) || [...hits].some(hit => !allowed.has(hit)))) denied();
    if (hits.size > 1 || hits.size && !hits.has(id)) {
      out.action = "ambiguous"; out.reason = "电话或邮箱对应多个客户，或与客户编号冲突";
    } else if (explicit && !previous) {
      out.action = "rejected"; out.reason = "客户编号不存在";
    }
    for (const k of [...identity, "id:"+id, ...(item.rowKey ? ["row:"+item.rowKey] : [])]) {
      const other = seen.get(k);
      if (other) {
        out.action = other.action = "ambiguous";
        out.reason = other.reason = "批内客户、联系方式或行号重复";
      }
      seen.set(k,out);
    }
    return { item, out, id, previous };
  });
  const meta = await catalogState(c, dryRun ? "" : " FOR UPDATE");
  const tags = new Map(meta.catalog.map(t => [t.id,t]));
  const ids = new Set(plans.map(p => p.id));
  const entities = await readEntities(c, ids);
  const missing = new Set(plans.filter(p => p.previous && !entities.profiles.some(v => v.customerId === p.id)).map(p => p.id));
  const legacy = missing.size ? migrateLegacyCrm(data,{catalog:meta.catalog}) : undefined;
  const links = (await c.query("SELECT entity_id,tag_id FROM crm_tag_links WHERE workspace_id=$1 AND entity_type='customer' AND entity_id=ANY($2) AND acceptance='confirmed'",
    [workspaceId,[...ids]])).rows;
  const now = new Date().toISOString();
  const writes: { profile: CrmProfile; card: CrmOpportunity; saveCard: boolean; tagIds: string[] }[] = [];
  let workspaceChanged = false;
  for (const { item, out, id, previous } of plans) {
    if (out.reason) continue;
    const old = entities.profiles.find(v => v.customerId === id) ?? legacy?.profiles.find(v => v.customerId === id);
    const primary = entities.opportunities.find(o => o.customerId === id && o.isPrimary) ??
      legacy?.opportunities.find(o => o.customerId === id && o.isPrimary);
    const customer: Customer = { id, name:"", phone:"", email:"", contact:"", address:"", registration:"", note:"",
      disabled:false, version:0, updated:now, ...previous, ...patch(item,contactFields) };
    const profile: CrmProfile = { customerId:id, doNotContact:false, legacySilentActivate:false, stageNeedsConfirm:false,
      version:0, ...old, ...patch(item,profileFields) };
    if (item.archived === true) profile.archivedAt ??= now;
    if (item.archived === false) delete profile.archivedAt;
    if (item.tier === "none") delete profile.tier;
    else if (item.tier === "A" || item.tier === "B" || item.tier === "C") profile.tier = item.tier;
    const clear = Array.isArray(item.clearFields) ? item.clearFields : [];
    for (const k of clear) {
      if (["contact","phone","email","address","registration","note"].includes(k)) Object.assign(customer,{[k]:""});
      else if ([...profileFields,"tier"].includes(k) && k !== "doNotContact") Reflect.deleteProperty(profile,k);
      else out.reason = "不支持清空该字段";
    }
    const card: CrmOpportunity = primary ? { ...primary } : { id:"opp:"+id, customerId:id, title:customer.name,
      isPrimary:true, stage:"S1", status:"open", historicalWon:false, version:0, linkedOrderIds:[], lossReasonTagIds:[] };
    if (typeof item.opportunityTitle === "string") card.title = item.opportunityTitle.trim();
    if (item.stage !== undefined) Object.assign(card,{stage:item.stage});
    const dimensions = new Set<string>();
    const tagIds: string[] = [];
    for (const key of Array.isArray(item.tagIds) ? item.tagIds : []) {
      const tag = tags.get(key);
      if (!tag || tag.disabled || (CRM_TAG_CARDINALITY[tag.dimension] === "single" && dimensions.has(tag.dimension))) {
        out.reason = "标签不存在、已停用或单选维度重复"; break;
      }
      dimensions.add(tag.dimension);
      if (!links.some(v => v.entity_id === id && v.tag_id === key) && !tagIds.includes(key)) tagIds.push(key);
    }
    if (!customer.name || !card.title) out.reason = "客户名称和商机标题不能为空";
    if (customer.language && !languages.includes(customer.language)) out.reason = "语言无效";
    if (customer.email && !/^[^\s@]+@[^\s@]+$/.test(customer.email)) out.reason = "邮箱无效";
    if (customer.phone && !normalizePhone(customer.phone)) out.reason = "电话无效";
    if (profile.nextFollowup && !isCrmDate(profile.nextFollowup)) out.reason = "跟进日期无效";
    if (item.expectedVersion !== undefined && item.expectedVersion !== customer.version ||
      item.expectedProfileVersion !== undefined && item.expectedProfileVersion !== profile.version) out.reason = "版本冲突";
    if (!previous && customers.size >= 5000) out.reason = "客户总数超过 5000";
    try { validateCustomer({...customer,version:customer.version || 1}); }
    catch (err) { if (!(err instanceof ApiError)) throw err; out.reason = err.message; }
    if (out.reason) {
      out.action = "rejected";
      out.version = customer.version;
      out.profileVersion = profile.version;
      continue;
    }
    const changed = !previous || hash(previous) !== hash(customer);
    const saveCard = !primary || hash(primary) !== hash(card);
    if (changed) {
      customer.updated = now;
      customer.version++;
      customers.set(id,customer);
      workspaceChanged = true;
    }
    if (changed || !old || missing.has(id) || hash(profile) !== hash(old) || saveCard || tagIds.length) {
      profile.version++;
      if (saveCard) card.version++;
      writes.push({profile,card,saveCard,tagIds});
      out.action = previous ? "update" : "create";
    }
    Object.assign(out,{customerId:id,version:customer.version,profileVersion:profile.version});
  }
  const failed = rows.find(r => r.reason);
  if (!dryRun && failed) throw Object.assign(new ApiError(failed.action === "ambiguous" || failed.reason === "版本冲突" ? 409 : 400,
    `第 ${failed.row} 行：${failed.reason}`), { code: failed.action, versions: { workspace: revision, customer:failed.version, profile:failed.profileVersion } });
  if (!dryRun) {
    if (workspaceChanged) await c.query("UPDATE workspace_state SET revision=revision+1,data=coalesce(data,$2::jsonb)||$3::jsonb WHERE workspace_id=$1",
      [workspaceId,initialWorkspace(),{ customers:[...customers.values()] }]);
    if (legacy) await initialize(c,legacy,missing);
    for (const { profile, card, saveCard, tagIds } of writes) {
      await saveProfile(c,profile);
      if (saveCard) await saveOpportunity(c,card);
      for (const tagId of tagIds) await linkTag(c,tags,{entityId:profile.customerId,entityType:"customer",tagId,
        acceptance:"confirmed",source:"import",evidenceVersion:opId});
    }
  }
  const count = (action: Outcome["action"]) => rows.filter(row => row.action === action).length;
  return { dryRun:!!dryRun, workspaceChanged:!dryRun && workspaceChanged, rows, created:count("create"), updated:count("update"), unchanged:count("unchanged"),
    ambiguous:count("ambiguous"), rejected:count("rejected"), workspaceRevision: revision + Number(!dryRun && workspaceChanged) };
}
