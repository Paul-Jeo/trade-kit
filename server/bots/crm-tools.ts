import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { BotCoreGrants } from "../../src/bot-types.ts";
import type { CrmEvidenceRef } from "../../src/crm-domain.ts";
import { initialWorkspace } from "../../src/domain.ts";
import { orderCompanyId } from "../../src/companies.ts";
import { direct } from "../chat/takeover.ts";
import { upsertCustomersBatchTx } from "../crm/import.ts";
import { catalogState, readEntities } from "../crm/sidecar.ts";
import { executeCrmActionsTx } from "../crm/store.ts";
import { lockWorkspaceTx, store, workspaceId } from "../store.ts";
import type { WriteResult } from "./core.ts";
import { bad, conflict, forbidden, type Actor } from "./validation.ts";

export async function customerIdsTx(c: PoolClient, g: BotCoreGrants, accounts: string[], lock = false) {
  if (g.allowAllCustomers) return undefined;
  const { rows } = await c.query<{ customer_id: string }>(`SELECT customer_id FROM chat_threads t
    WHERE t.workspace_id=$1 AND t.wa_account_id=ANY($2) AND t.customer_id IS NOT NULL AND ${direct}
    ORDER BY t.id ${lock ? "FOR SHARE" : ""}`,[workspaceId,accounts]);
  return new Set(rows.map(r => r.customer_id));
}

export async function crmWriteTx(c: PoolClient, a: Actor, g: BotCoreGrants, accounts: string[], tool: string,
  args: Record<string, unknown>, opId: string, evidenceRefs: CrmEvidenceRef[]): Promise<WriteResult> {
  const allowed = await customerIdsTx(c,g,accounts,true);
  const customerId = String(args.customerId ?? "");
  if (customerId && allowed && !allowed.has(customerId)) forbidden();
  if (tool === "vela_crm_upsert_customers" || tool === "vela_crm_update_customer") {
    const batch = tool === "vela_crm_update_customer" ? { items:[args],baseRevision:args.baseRevision } : args;
    const data = await upsertCustomersBatchTx(c,batch,opId,allowed);
    const { created, updated, unchanged, workspaceRevision, dryRun } = data;
    return { data, created, updated, unchanged, workspaceRevision, status:dryRun ? "preview" : "committed",
      ids: data.rows.flatMap(r => r.customerId ? [r.customerId] : []),
      conflicts: data.rows.flatMap(r => r.reason ? [{row:r.row,reason:r.reason}] : []),
      mutatedScopes: dryRun || !(created+updated) ? [] : data.workspaceChanged ? ["workspace","crm"] : ["crm"] };
  }
  await lockWorkspaceTx(c);
  const data = (await store.stateTx(c)).data ?? initialWorkspace();
  const commands: unknown[] = [];
  const opportunities: Record<string,number> = {};
  const ids: string[] = [];
  if (tool === "vela_crm_record_event") {
    const { evidence: _, ...event } = args;
    commands.push({kind:"record_event",event:{...event,id:randomUUID(),evidenceRefs,
      visibility:args.visibility ?? (evidenceRefs.length ? "account_scoped" : "workspace_shared"),
      occurredAt:args.occurredAt ?? new Date().toISOString()}});
  } else if (tool === "vela_crm_manage_tags") {
    if (args.action === "create_tag" || args.action === "disable_tag") {
      if (a.user.role !== "admin") forbidden();
      const current = (await catalogState(c," FOR UPDATE")).catalog.find(t => t.id === args.tagId);
      if (args.action === "create_tag" && current) conflict();
      const tag = args.action === "create_tag" ? {id:args.tagId ?? randomUUID(),dimension:args.dimension ?? "custom",
        label:args.label,tone:args.tone ?? "slate",aliases:args.aliases ?? [],disabled:false,system:false} :
        {...current ?? bad(),disabled:args.disabled ?? true};
      ids.push(String(tag.id));
      commands.push({kind:"save_tag",tag});
    } else {
      const target = {entityType:args.opportunityId ? "opportunity" : "customer",entityId:args.opportunityId ?? customerId,tagId:args.tagId};
      commands.push(args.action === "assign" ? {kind:"link_tag",link:{...target,source:"manual",acceptance:"confirmed",evidenceVersion:opId}} :
        {kind:"unlink_tag",target});
    }
  } else if (tool === "vela_crm_manage_opportunity") {
    await catalogState(c," FOR UPDATE");
    const cards = (await readEntities(c,new Set([customerId]))).opportunities;
    const old = cards.find(o => o.id === args.opportunityId);
    if (args.action === "create" ? old : !old) conflict();
    const id = old?.id ?? String(args.opportunityId ?? randomUUID());
    ids.push(id);
    opportunities[id] = Number(args.expectedVersion ?? old?.version ?? 0);
    const primary = args.action === "set_primary" || (args.isPrimary ?? old?.isPrimary ?? !cards.length);
    for (const o of cards) if (primary && o.isPrimary && o.id !== id) {
      opportunities[o.id] = o.version;
      commands.push({kind:"save_opportunity",opportunity:{...o,isPrimary:false}});
    }
    const { action, opportunityId: _, expectedVersion: _version, orderId, ...fields } = args;
    const linked = new Set(old?.linkedOrderIds);
    if (action === "link_order") {
      const order = data.quotes.find(q => q.id === orderId && q.docType === "order");
      if (!g.modules.orders || !order || !g.companyIds.includes(orderCompanyId(order))) forbidden();
      linked.add(order.id);
    }
    const opportunity = {id,title:"主商机",stage:"S1",status:"open",historicalWon:false,lossReasonTagIds:[],
      version:0,...old,...fields,isPrimary:primary,linkedOrderIds:[...linked]};
    commands.push({kind:"save_opportunity",opportunity});
  } else bad();
  const result = await executeCrmActionsTx(c,a.user,{opId,commands,expectedVersions:{opportunities}},
    {data,route:customerId || undefined,customerIds:allowed && [...allowed]});
  return { data:result, mutatedScopes:["crm"], ids:ids.length ? ids : result.eventIds };
}
