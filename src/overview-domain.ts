/**
 * Pure zero-UI overview & order currency metric calculations shared by frontend and server.
 */
import Decimal from 'decimal.js';
import { orderCompanyId } from './companies.ts';
import {
  computeSnapshotDashboard, confirmedTagsByCustomer, isRecentReplySignal, isSilentCustomer,
  opportunityBoardColumn, splitOwnerNames, volumeTagForCustomer, type CrmDashboardSnapshotInput,
} from './crm-dashboard.ts';
import { isCrmDate } from './crm-domain.ts';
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

function attentionOrder(q: Quote, stage: OrderStage, amount: Decimal | null): AttentionOrder {
  const currency = q.currency || 'USD';
  const needsProducts = stage !== 'quote' && !boughtProducts(q.schemes?.[0]?.products ?? []).length;
  let issueCount = needsProducts ? 1 : 0;
  let targetSection: OverviewSection = needsProducts ? 'products' : overviewStageDocs[stage][0];
  for (const [section, count] of computeOrderStageProblems(q, stage)) {
    if (count > 0 && section !== 'preview') {
      if (!issueCount) targetSection = section;
      issueCount += count;
    }
  }
  return {
    id: q.id,
    number: q.number || '未编号',
    customer: q.customer?.trim() || '未填买方',
    date: q.date || '',
    updated: q.updated || q.date || '',
    stage,
    currency,
    amountText: amount !== null ? `${currency} ${money(amount, currency)}` : '待填金额',
    issueCount,
    targetSection,
  };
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
    const row = attentionOrder(q, stage, amt);
    if (row.issueCount > 0) pendingIssueOrders++;
    attentionCandidates.push(row);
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

export type OverviewScope = 'team' | 'mine';
export type OverviewSession = {
  user: { id: string; name: string; role: 'admin' | 'member' };
  openAccess: boolean;
};
export type OverviewBiOptions = {
  scope?: OverviewScope;
  month?: string;
  currency?: string;
  now?: Date;
};
export type OverviewBiOrder = AttentionOrder & {
  amount: Decimal | null;
  customerId?: string;
  owners: string[];
};
export type OverviewBi = ReturnType<typeof computeOverviewBi>;

function resolveScope({ user, openAccess }: OverviewSession, requested?: OverviewScope) {
  // Workspace orders are shared, but a member's chat signals cover only their own accounts.
  const canViewTeam = openAccess || user.role === 'admin';
  const availableScopes: OverviewScope[] = openAccess ? ['team'] : canViewTeam ? ['team', 'mine'] : ['mine'];
  const scope = requested && availableScopes.includes(requested) ? requested : availableScopes[0];
  const unsupportedReason = openAccess ? '免登录工作区仅显示共享数据，无法识别个人归属或读取聊天信号。'
    : !canViewTeam ? '当前账号只能读取自己的聊天信号，仅显示本人负责的客户和关联订单。' : null;
  return { scope, scopeSupport: { availableScopes, canViewTeam, unsupportedReason } };
}

function customerSnapshot(snapshot: CrmDashboardSnapshotInput, owners: Map<string, string[]>, openAccess: boolean) {
  const profiles = snapshot.profiles.filter(p => owners.has(p.customerId))
    .map(p => ({ ...p, owner: owners.get(p.customerId)!.join(',') }));
  const opportunities = snapshot.opportunities.filter(o => owners.has(o.customerId));
  const signalsByCustomer: CrmDashboardSnapshotInput['signalsByCustomer'] = Object.fromEntries(profiles.map(({ customerId }) => {
    const signals = snapshot.signalsByCustomer[customerId];
    return [customerId, openAccess ? { mustReply: false, silentDays: null, dueFollowup: !!signals?.dueFollowup } : signals];
  }));
  const scoped = { ...snapshot, profiles, opportunities, signalsByCustomer };
  const dashboard = computeSnapshotDashboard(scoped);
  const tagsByCustomer = confirmedTagsByCustomer(scoped);
  const active = profiles.filter(p => !p.disabled && !p.archivedAt);
  const activeIds = new Set(active.map(p => p.customerId));
  const customers = active.map(p => {
    const { customerId, name, tier } = p;
    const signals = signalsByCustomer[customerId];
    const tags = tagsByCustomer.get(customerId) ?? [];
    return {
      customerId, name, tier, owners: owners.get(customerId)!, tags,
      volume: volumeTagForCustomer(tags, snapshot.catalog),
      mustReply: isRecentReplySignal(signals),
      dueFollowup: !!signals?.dueFollowup,
      silentActivate: isSilentCustomer(p, signals),
    };
  });
  const board = opportunities.filter(o => activeIds.has(o.customerId)).map(o => ({
    id: o.id, title: o.title, customerId: o.customerId, isPrimary: o.isPrimary, column: opportunityBoardColumn(o),
  }));
  const byOwner = new Map<string, typeof customers>();
  for (const customer of customers) {
    for (const owner of customer.owners.length ? customer.owners : ['未分配']) {
      const rows = byOwner.get(owner) ?? [];
      rows.push(customer);
      byOwner.set(owner, rows);
    }
  }
  return {
    ...dashboard, customers,
    dueCustomers: customers.filter(c => c.dueFollowup),
    mustReplyCustomers: customers.filter(c => c.mustReply),
    byStage: dashboard.byStage.map(s => ({ ...s, opportunities: board.filter(o => o.column === s.key) })),
    byOwner: dashboard.byOwner.map(o => {
      const rows = byOwner.get(o.label)!;
      return { ...o, customers: rows, dueFollowup: rows.filter(c => c.dueFollowup).length };
    }),
  };
}

function amountSummary(rows: readonly { amount: Decimal | null }[]) {
  let amount: Decimal | null = null;
  let validAmountCount = 0;
  for (const row of rows) {
    if (row.amount === null) continue;
    amount = amount === null ? row.amount : amount.plus(row.amount);
    validAmountCount++;
  }
  return { count: rows.length, amount, validAmountCount, missingAmountCount: rows.length - validAmountCount };
}

function stageBreakdown(orders: readonly OverviewBiOrder[]) {
  return overviewStageOrder.map(stage => {
    const rows = orders.filter(o => o.stage === stage);
    return { stage, ...amountSummary(rows), completeCount: rows.filter(o => !o.issueCount).length };
  });
}

function daysInMonth(month: string) {
  const date = new Date(month + '-01');
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.getUTCDate();
}

/** Orders use q.date and the current stage, including quotations, never cash receipts.
 * CRM is the current workspace snapshot, independent of the order month and currency. */
export function computeOverviewBi(
  data: Data,
  companyId: string,
  snapshot: CrmDashboardSnapshotInput | null | undefined,
  session: OverviewSession,
  options: OverviewBiOptions = {},
) {
  const { scope, scopeSupport } = resolveScope(session, options.scope);
  const name = session.user.name.trim();
  const owners = new Map<string, string[]>();
  const assignedIds = new Set<string>();
  let unassignedCustomers = 0;
  for (const profile of snapshot?.profiles ?? []) {
    const names = [...new Set(splitOwnerNames(profile.owner))];
    if (names.length) assignedIds.add(profile.customerId);
    else if (!profile.disabled && !profile.archivedAt) unassignedCustomers++;
    if (scope === 'team') owners.set(profile.customerId, names);
    else if (names.includes(name)) owners.set(profile.customerId, [name]);
  }
  const scopeNotice = !snapshot ? '客户资料暂不可用，无法核对负责人。'
    : scope === 'mine' && !owners.size ? '没有匹配当前账号姓名的负责人，未归属的订单和客户不计入我的范围。'
    : scopeSupport.unsupportedReason;
  const month = options.month && isCrmDate(options.month + '-01') ? options.month : today(options.now).slice(0, 7);
  const prior = new Date(month + '-01');
  prior.setUTCMonth(prior.getUTCMonth() - 1);
  const previousMonth = prior.toISOString().slice(0, 7);
  const company = companyOrders(data.quotes, companyId).filter(q => isCrmDate(q.date));
  const scoped = company.filter(q => scope === 'team' || owners.has(q.doc?.customerPick?.customerId ?? ''));
  const current = scoped.filter(q => q.date.startsWith(month));
  const amounts = new Map<Quote, { stage: OrderStage; amount: Decimal | null }>();
  function measure(q: Quote) {
    const cached = amounts.get(q);
    if (cached) return cached;
    const stage = orderStageOf(q)!;
    const row = { stage, amount: orderStageAmount(q, stage) };
    amounts.set(q, row);
    return row;
  }

  const currencies = [...new Set(scoped.map(q => q.currency || 'USD'))];
  if (!currencies.length) currencies.push('USD');
  const candidates = current.length ? current : scoped;
  const ranking = currencies.map(currency => ({
    currency, ...amountSummary(candidates.filter(q => (q.currency || 'USD') === currency).map(measure)),
  })).sort((a, b) => b.validAmountCount - a.validAmountCount ||
    (b.amount && a.amount ? b.amount.comparedTo(a.amount) : 0) || b.count - a.count || a.currency.localeCompare(b.currency));
  const currency = options.currency && currencies.includes(options.currency) ? options.currency : ranking[0].currency;
  const selected = (q: Quote) => (q.currency || 'USD') === currency;
  let latestActiveMonth: string | null = null;
  for (const q of scoped) {
    if (!selected(q)) continue;
    const candidate = q.date.slice(0, 7);
    if (latestActiveMonth === null || candidate > latestActiveMonth) latestActiveMonth = candidate;
  }
  const orders: OverviewBiOrder[] = current.filter(selected).map(q => {
    const customerId = q.doc?.customerPick?.customerId;
    const { stage, amount } = measure(q);
    return { ...attentionOrder(q, stage, amount), amount, customerId, owners: owners.get(customerId ?? '') ?? [] };
  }).sort((a, b) => b.issueCount - a.issueCount || b.date.localeCompare(a.date) || b.updated.localeCompare(a.updated));
  const missingOrders = orders.filter(o => o.issueCount > 0);
  const completeCount = orders.length - missingOrders.length;
  const previous = scoped.filter(q => selected(q) && q.date.startsWith(previousMonth))
    .map(q => ({ date: q.date, ...measure(q) }));
  const priorDays = daysInMonth(previousMonth);
  const daily = Array.from({ length: daysInMonth(month) }, (_, i) => {
    const day = i + 1;
    const suffix = '-' + String(day).padStart(2, '0');
    const date = month + suffix;
    const rows = orders.filter(o => o.date === date);
    return {
      day, date, ...amountSummary(rows), stages: stageBreakdown(rows),
      previous: day <= priorDays ? amountSummary(previous.filter(o => o.date === previousMonth + suffix)) : null,
    };
  });
  // Count missing links before personal filtering, without returning out-of-scope records.
  const unassigned = snapshot ? {
    orders: company.filter(q => selected(q) && q.date.startsWith(month) && !assignedIds.has(q.doc?.customerPick?.customerId ?? '')).length,
    customers: unassignedCustomers,
  } : null;
  return {
    scope, scopeSupport, scopeNotice, unassigned,
    month, previousMonth, latestActiveMonth, currencies: ranking.map(r => r.currency), currency,
    amountBasis: '按订单日期和当前阶段统计单证额（含报价，非实收）',
    orders, missingOrders, completeCount, completeRate: orders.length ? completeCount / orders.length : null,
    monthTotals: amountSummary(orders), previousTotals: amountSummary(previous), stages: stageBreakdown(orders), daily,
    crm: snapshot ? customerSnapshot(snapshot, owners, session.openAccess) : null,
  };
}
