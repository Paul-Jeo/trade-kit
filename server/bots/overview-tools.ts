import type { PoolClient } from "pg";
import type { BotCoreGrants } from "../../src/bot-types.ts";
import { computeOverviewMetrics } from "../../src/overview-domain.ts";
import { computeSnapshotDashboard } from "../../src/crm-dashboard.ts";
import { isCrmDate } from "../../src/crm-domain.ts";
import { initialWorkspace } from "../../src/domain.ts";
import { getCrmSnapshotTx } from "../crm/queries.ts";
import { store } from "../store.ts";
import { customerIdsTx } from "./crm-tools.ts";
import { reviewQuery } from "./store.ts";
import { visibleDecision } from "./decisions.ts";
import { owned, ownerKey } from "./scheduler.ts";
import { bad, type Actor } from "./validation.ts";

export async function overviewTx(c: PoolClient, a: Actor, g: BotCoreGrants, accounts: string[], args: Record<string,unknown>) {
  const companyId = String(args.companyId);
  const asOf = typeof args.asOf === "string" ? args.asOf : undefined;
  if (asOf && !isCrmDate(asOf)) bad();
  const now = new Date();
  const data = (await store.stateTx(c)).data ?? initialWorkspace();
  const allowed = await customerIdsTx(c,g,accounts);
  if (allowed) {
    data.customers = data.customers?.filter(customer => allowed.has(customer.id));
    data.quotes = data.quotes.filter(q => allowed.has(q.doc?.customerPick?.customerId ?? ""));
  }
  const { orders, crm, chat } = g.modules;
  const orderMetrics = orders ? computeOverviewMetrics(data,companyId,now,asOf) : null;
  const metrics = orderMetrics && !crm ? {...orderMetrics,totalCustomers:null,activeCustomers:null} : orderMetrics;
  const dashboard = crm ? computeSnapshotDashboard(await getCrmSnapshotTx(c,a.user,data,now,{},chat ? accounts : [])) : null;
  const pendingReviewCount = crm && chat ? (await c.query(`${reviewQuery}
    SELECT count(*)::int AS total FROM items i JOIN eligible e ON e.tid=i.tid WHERE e.aid=ANY($3::uuid[])`,
    [...ownerKey(a),accounts])).rows[0].total : null;
  const pending = await c.query(`SELECT count(*)::int AS n FROM bot_decisions d WHERE ${owned}
    AND state='pending' AND expires_at>now() AND ${visibleDecision}`,ownerKey(a));
  return { companyId, metrics, crm:dashboard, pendingReviewCount, pendingDecisions:pending.rows[0].n,
    partial:!orders || !crm || !chat || !!allowed || !g.allowAllAccounts,
    effectiveScope:{ orders,crm,chat,companyId,allowAllCustomers:g.allowAllCustomers,accountIds:chat ? accounts : [] } };
}
