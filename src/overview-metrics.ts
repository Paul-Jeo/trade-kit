import Decimal from 'decimal.js';
import {money, today, totals, type Data, type Quote} from './domain.ts';
import {boughtProducts, documentView} from './documents.ts';
import {companyOrders} from './orders/records.ts';
import {orderStage, stageDocs, stageOrder, stageProblems, type Stage} from './orders/stage.ts';

export type CurrencyBucket = {currency: string; amount: string; raw: Decimal};

export type StageSummary = {
  stage: Stage;
  count: number;
  totals: CurrencyBucket[];
};

export type AttentionOrder = {
  id: string;
  number: string;
  customer: string;
  date: string;
  updated: string;
  stage: Stage;
  currency: string;
  amountText: string;
  issueCount: number;
  targetSection: string;
};

export type OverviewMetrics = {
  totalOrders: number;
  pendingIssueOrders: number;
  totalCustomers: number;
  activeCustomers: number;
  monthOrders: number;
  monthTotals: CurrencyBucket[];
  activeTotals: CurrencyBucket[];
  stages: StageSummary[];
  attentionList: AttentionOrder[];
};

export type CurrencyTotals = Map<string, Decimal>;

/**
 * Compute an order's authoritative monetary total strictly according to its current stage:
 * - quote stage: full quotation view (all quoted items)
 * - deal / shipping stage: proforma view (purchased items only; returns null when no purchased items remain)
 */
export function orderStageAmount(q: Quote, stage = orderStage(q) ?? 'quote'): Decimal | null {
  const view = documentView(q, stage === 'quote' ? 'quotation' : 'proforma');
  const s = view.schemes?.[0];
  if (!s || !s.products.length) return null;
  const t = totals(s, q.currency || 'USD');
  if (t.invalid || !t.total.isFinite()) return null;
  return t.total;
}

export function addAmount(map: CurrencyTotals, currency: string, amount: Decimal | null) {
  if (amount !== null) map.set(currency, (map.get(currency) ?? new Decimal(0)).plus(amount));
}

export function currencyBuckets(map: CurrencyTotals): CurrencyBucket[] {
  return [...map.entries()]
    .sort((a, b) => b[1].comparedTo(a[1]) || a[0].localeCompare(b[0]))
    .map(([currency, raw]) => ({currency, raw, amount: money(raw, currency)}));
}

export function formatCurrencyBuckets(buckets: readonly CurrencyBucket[]): string {
  if (!buckets.length) return '0';
  return buckets.map(b => `${b.currency} ${b.amount}`).join(' · ');
}

export function computeOverviewMetrics(data: Data, companyId: string, now = new Date()): OverviewMetrics {
  const orders = companyOrders(data.quotes, companyId);
  const monthPrefix = today(now).slice(0, 7);
  const active: CurrencyTotals = new Map(), monthly: CurrencyTotals = new Map();
  const byStage = new Map(stageOrder.map(stage => [stage, {stage, count: 0, totals: new Map<string, Decimal>()}]));
  let monthOrders = 0;
  const attentionCandidates: AttentionOrder[] = [];
  let pendingIssueOrders = 0;

  for (const q of orders) {
    const stage: Stage = orderStage(q) ?? 'quote';
    const amt = orderStageAmount(q, stage);
    const cur = q.currency || 'USD';
    const group = byStage.get(stage)!;
    group.count++;
    addAmount(group.totals, cur, amt);
    addAmount(active, cur, amt);
    if ((q.date || '').startsWith(monthPrefix)) {
      monthOrders++;
      addAmount(monthly, cur, amt);
    }
    const problems = stageProblems(q);
    let issueCount = 0;
    let targetSection: string = stageDocs[stage][0];
    const hasBoughtProduct = boughtProducts(q.schemes?.[0]?.products ?? []).length > 0;
    if (stage !== 'quote' && !hasBoughtProduct) {
      issueCount += 1;
      targetSection = 'products';
    }
    for (const [sec, count] of problems.entries()) {
      if (count > 0 && sec !== 'preview') {
        if (issueCount === 0) targetSection = sec;
        issueCount += count;
      }
    }
    if (issueCount > 0) pendingIssueOrders++;
    attentionCandidates.push({
      id: q.id,
      number: q.number || '未编号',
      customer: q.customer?.trim() || '未填买方',
      date: q.date || '',
      updated: q.updated || q.date || '',
      stage,
      currency: cur,
      amountText: amt !== null ? `${cur} ${money(amt, cur)}` : '待填金额',
      issueCount,
      targetSection,
    });
  }

  attentionCandidates.sort((a, b) => {
    const aHas = a.issueCount > 0 ? 1 : 0;
    const bHas = b.issueCount > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    return b.updated.localeCompare(a.updated) || b.date.localeCompare(a.date);
  });

  const enabledCustomers = (data.customers ?? []).filter(c => !c.disabled);
  const orderedCustomerIds = new Set(
    orders.map(q => q.doc?.customerPick?.customerId).filter((id): id is string => Boolean(id)),
  );
  const activeCustomers = enabledCustomers.filter(c => orderedCustomerIds.has(c.id)).length;

  return {
    totalOrders: orders.length,
    pendingIssueOrders,
    totalCustomers: enabledCustomers.length,
    activeCustomers,
    monthOrders,
    monthTotals: currencyBuckets(monthly),
    activeTotals: currencyBuckets(active),
    stages: [...byStage.values()].map(({stage, count, totals}) => ({stage, count, totals: currencyBuckets(totals)})),
    attentionList: attentionCandidates.slice(0, 8),
  };
}
