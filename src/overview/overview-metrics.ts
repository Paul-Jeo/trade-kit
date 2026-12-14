import Decimal from 'decimal.js';
import {money, today, type Data, type Quote} from '../domain.ts';
import {boughtProducts} from '../documents.ts';
import {companyOrders} from '../orders/records.ts';
import {orderStage, stageDocs, stageOrder, stageProblems, type Stage} from '../orders/stage.ts';
import {
  addAmount,
  currencyBuckets,
  formatCurrencyBuckets,
  stageAmount,
  type CurrencyBucket,
  type CurrencyTotals,
} from '../shared/currency-metrics.ts';

export {addAmount, currencyBuckets, formatCurrencyBuckets, type CurrencyBucket, type CurrencyTotals};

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

export function orderStageAmount(q: Quote, stage = orderStage(q) ?? 'quote'): Decimal | null {
  return stageAmount(q, stage);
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
