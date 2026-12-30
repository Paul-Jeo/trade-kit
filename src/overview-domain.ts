/**
 * Pure zero-UI overview & order currency metric calculations shared by frontend and server.
 * Depends only on `decimal.js` and `src/` core modules (`domain`, `documents`, `companies`).
 */
import Decimal from 'decimal.js';
import { orderCompanyId } from './companies.ts';
import { boughtProducts, docTypes, documentView, isOrder, orderDocumentTypes } from './documents.ts';
import { money, orderStages, quoteIssues, today, totals, type Data, type DocType, type OrderStage, type Quote, type QuoteIssue } from './domain.ts';

export type CurrencyBucket = { currency: string; amount: string; raw: Decimal };
export type CurrencyTotals = Map<string, Decimal>;

export type OverviewStage = OrderStage;
export const overviewStageOrder: readonly OverviewStage[] = orderStages;
export const overviewStageDocs: Record<OverviewStage, DocType[]> = {
  quote: ['quotation'],
  deal: ['proforma', 'contract'],
  shipping: ['commercial', 'packing'],
};

const shippingFields = ['transport', 'loadingPlace', 'destination', 'vehicle', 'shipDate', 'marks'] as const;
const dealFields = ['place', 'prepayment', 'balance', 'inspectionDays', 'latePolicy', 'law', 'forum', 'supplement'] as const;
const sellerFields = ['公司名称', '卖方名称', '甲方名称', '卖方地址', '收款人户名', '银行账号', '开户银行', 'SWIFT', '银行地址'];
const tradeFields = ['币种', '贸易术语', '贸易术语与地点', '自填贸易术语与地点', '地点', '付款方式', '交货期'];

export type OverviewSection = 'buyer' | 'products' | 'terms' | 'preview' | DocType;

export type OverviewPriorityAction = {
  id: string;
  kind: 'reply' | 'followup' | 'stalled_opportunity' | 'repurchase';
  priority: number;
  reason: string;
  nextAction: string;
  customerId: string;
  customerName: string;
  opportunityId?: string;
  accountId?: string;
  threadId?: string;
};

export type OverviewPriorityQueue = {
  dayKey: string;
  items: OverviewPriorityAction[];
};

export type StageSummary = {
  stage: OverviewStage;
  count: number;
  totals: CurrencyBucket[];
};

export type AttentionOrder = {
  id: string;
  number: string;
  customer: string;
  date: string;
  updated: string;
  stage: OverviewStage;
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

export function companyOrders(quotes: readonly Quote[], companyId: string): Quote[] {
  return quotes.filter(q => q.docType === 'order' && orderCompanyId(q) === companyId);
}

export function inferOrderStage(q: Quote): OverviewStage {
  const products = q.schemes[0].products;
  const d = q.doc;
  const hasPacking = products.some(p => Object.entries(p.packing ?? {}).some(([key, value]) => key !== 'packing' && value.trim()));
  if (hasPacking || shippingFields.some(key => d?.[key]?.trim())) return 'shipping';
  const bought = boughtProducts(products);
  if (products.length && !bought.length) return 'quote';
  if (bought.length < products.length || dealFields.some(key => d?.[key]?.trim())) return 'deal';
  return 'quote';
}

export function orderStageOf(q: Quote): OverviewStage | undefined {
  return isOrder(q) ? q.doc?.stage ?? inferOrderStage(q) : undefined;
}

/**
 * Compute an order's authoritative monetary total strictly according to the given stage:
 * - quote stage: full quotation view (all quoted items)
 * - deal / shipping stage: proforma view (purchased items only; returns null when no purchased items remain)
 */
export function stageAmount(q: Quote, stage: OrderStage): Decimal | null {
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
    .map(([currency, raw]) => ({ currency, raw, amount: money(raw, currency) }));
}

export function formatCurrencyBuckets(buckets: readonly CurrencyBucket[]): string {
  if (!buckets.length) return '0';
  return buckets.map(b => `${b.currency} ${b.amount}`).join(' · ');
}

export function orderStageAmount(q: Quote, stage = orderStageOf(q) ?? 'quote'): Decimal | null {
  return stageAmount(q, stage);
}

function issueSection(issue: QuoteIssue, kind: DocType): OverviewSection {
  if (issue.rowId || issue.quoteField === '产品') return 'products';
  const field = issue.quoteField ?? issue.field ?? '';
  if (sellerFields.includes(field) || ['买方名称', '乙方名称', '买方地址', '订单编号', '订单日期'].includes(field)) return 'buyer';
  if (tradeFields.includes(field) || (issue.groupId && !issue.rowId)) return 'terms';
  if (!issue.quoteField) return 'buyer';
  return kind;
}

function computeOrderStageProblems(q: Quote, stage: OverviewStage): Map<OverviewSection, number> {
  const activeDocuments = overviewStageDocs[stage];
  const views = orderDocumentTypes(q);
  const issues = views.flatMap(view => quoteIssues(documentView(q, view)).map(issue => ({ view, issue })));
  const found = new Map<OverviewSection, Set<string>>();
  const docTotals = new Map<DocType, number>(docTypes.map(type => [type, 0]));
  for (const { view, issue } of issues) {
    docTotals.set(view, (docTotals.get(view) ?? 0) + 1);
    if (!activeDocuments.includes(view)) continue;
    const section = issueSection(issue, view);
    found.set(section, (found.get(section) ?? new Set()).add(issue.message));
  }
  const counts = new Map<OverviewSection, number>([...found].map(([key, messages]) => [key, messages.size]));
  for (const [type, count] of docTotals) counts.set(type, count);
  return counts;
}

export function computeOverviewMetrics(
  data: Data,
  companyId: string,
  now = new Date(),
  asOfDate?: string,
): OverviewMetrics {
  const orders = companyOrders(data.quotes, companyId);
  const dateStr = typeof asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : today(now);
  const monthPrefix = dateStr.slice(0, 7);
  const active: CurrencyTotals = new Map();
  const monthly: CurrencyTotals = new Map();
  const byStage = new Map(overviewStageOrder.map(stage => [stage, { stage, count: 0, totals: new Map<string, Decimal>() }]));
  let monthOrders = 0;
  const attentionCandidates: AttentionOrder[] = [];
  let pendingIssueOrders = 0;

  for (const q of orders) {
    const stage: OverviewStage = orderStageOf(q) ?? 'quote';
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
    const problems = computeOrderStageProblems(q, stage);
    let issueCount = 0;
    let targetSection: string = overviewStageDocs[stage][0];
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
    stages: [...byStage.values()].map(({ stage, count, totals: stageTotals }) => ({
      stage,
      count,
      totals: currencyBuckets(stageTotals),
    })),
    attentionList: attentionCandidates.slice(0, 8),
  };
}
