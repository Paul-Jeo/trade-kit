import Decimal from 'decimal.js';
import {money, today, totals, type Data, type Quote} from './domain.ts';
import {documentView} from './documents.ts';
import {companyOrders} from './order-records.ts';
import {orderStage, stageProblems, type Stage} from './order-stage.ts';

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

const stageOrder: Stage[] = ['quote', 'deal', 'shipping'];

/**
 * Compute an order's authoritative monetary total strictly according to its current stage:
 * - quote stage: full quotation view (all quoted items)
 * - deal / shipping stage: proforma view (purchased items only; returns null when no purchased items remain)
 */
export function orderStageAmount(q: Quote): Decimal | null {
  const stage: Stage = orderStage(q) ?? 'quote';
  const view = documentView(q, stage === 'quote' ? 'quotation' : 'proforma');
  const s = view.schemes?.[0];
  if (!s || !s.products.length) return null;
  const t = totals(s, q.currency || 'USD');
  if (t.invalid || !t.total.isFinite()) return null;
  return t.total;
}

function summarizeCurrencies(orders: readonly Quote[]): CurrencyBucket[] {
  const map = new Map<string, Decimal>();
  for (const q of orders) {
    const cur = q.currency || 'USD';
    const amt = orderStageAmount(q);
    if (amt !== null) {
      map.set(cur, (map.get(cur) ?? new Decimal(0)).plus(amt));
    }
  }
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
  const monthList = orders.filter(q => (q.date || '').startsWith(monthPrefix));

  const byStage = new Map<Stage, Quote[]>(stageOrder.map(s => [s, []]));
  const attentionCandidates: AttentionOrder[] = [];
  let pendingIssueOrders = 0;

  for (const q of orders) {
    const stage: Stage = orderStage(q) ?? 'quote';
    byStage.get(stage)!.push(q);
    const problems = stageProblems(q);
    let issueCount = 0;
    let targetSection = stage === 'quote' ? 'quotation' : stage === 'deal' ? 'proforma' : 'commercial';
    const hasBoughtProduct = Boolean(q.schemes?.[0]?.products?.some(p => !p.quoteOnly));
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
    const amt = orderStageAmount(q);
    const cur = q.currency || 'USD';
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
    monthOrders: monthList.length,
    monthTotals: summarizeCurrencies(monthList),
    activeTotals: summarizeCurrencies(orders),
    stages: stageOrder.map(stage => {
      const list = byStage.get(stage) ?? [];
      return {stage, count: list.length, totals: summarizeCurrencies(list)};
    }),
    attentionList: attentionCandidates.slice(0, 8),
  };
}
