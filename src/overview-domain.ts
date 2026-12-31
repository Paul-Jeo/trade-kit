/**
 * Pure zero-UI overview & order currency metric calculations shared by frontend and server.
 * Depends only on `decimal.js` and `src/` core modules (`domain`, `documents`, `companies`, `crm-domain`, `chat-types`).
 */
import Decimal from 'decimal.js';
import type { ChatPlatform } from './chat-types.ts';
import { orderCompanyId } from './companies.ts';
import {
  CRM_STAGE_LABELS,
  isCrmDate,
  isCrmInstant,
  type CrmActiveTier,
  type CrmOpportunity,
  type CrmOpportunityStage,
  type CrmProfile,
} from './crm-domain.ts';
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

export const OVERVIEW_PRIORITY_KINDS = [
  'reply',
  'followup',
  'stalled_opportunity',
  'repurchase',
  'pending_draft',
] as const;

export type OverviewPriorityKind = (typeof OVERVIEW_PRIORITY_KINDS)[number];

export const OVERVIEW_STAGE_STAGNATION_DAYS: Readonly<Record<CrmOpportunityStage, number>> = {
  S1: 7,
  S2: 7,
  S3: 5,
  S4: 5,
  S5: 3,
};

export type OverviewPriorityAttachment = {
  assetId: string;
  assetHash?: string | null;
  title: string;
  filename: string;
  previewUrl?: string | null;
  sendPolicy?: 'allow' | 'forbidden';
};

export type OverviewSendAdapterPayload = {
  sourceKind: 'silent_outbox' | 'direct_followup';
  draftId?: string;
  draftVersion?: number;
  platform?: ChatPlatform;
  accountId?: string;
  threadId?: string;
  peerJid?: string;
  peerName?: string;
  customerId: string;
  draftText?: string;
  zhReference?: string;
  language?: string;
  attachmentAssetIds: string[];
  attachments: OverviewPriorityAttachment[];
  blockedAttachmentCount?: number;
};

export type OverviewPriorityAction = {
  id: string;
  kind: OverviewPriorityKind;
  priority: number;
  reason: string;
  nextAction: string;
  customerId: string;
  customerName: string;
  companyId?: string;
  companyName?: string;
  owner?: string;
  tier?: CrmActiveTier;
  stage?: CrmOpportunityStage;
  stalledDays?: number;
  cycleDays?: number;
  daysSinceLastOrder?: number;
  silentDays?: number | null;
  opportunityId?: string;
  opportunityTitle?: string;
  platform?: ChatPlatform;
  accountId?: string;
  threadId?: string;
  peerJid?: string;
  peerName?: string;
  draftId?: string;
  draftVersion?: number;
  draftBotId?: string;
  draftStatus?: 'draft_ready' | 'needs_review';
  draftText?: string;
  zhReference?: string;
  language?: string;
  attachmentAssetIds?: string[];
  attachments?: OverviewPriorityAttachment[];
  blockedAttachmentCount?: number;
  sendAdapter?: OverviewSendAdapterPayload;
  occurredAt?: string | null;
};

export type OverviewPriorityCounts = Record<OverviewPriorityKind, number> & {
  all: number;
};

export type OverviewPriorityQueue = {
  dayKey: string;
  companyId?: string;
  counts?: OverviewPriorityCounts;
  items: OverviewPriorityAction[];
};

export type OverviewPrioritySignalInput = {
  mustReply: boolean;
  mustReplyThreadCount: number;
  pendingThreads?: readonly {
    platform: ChatPlatform;
    accountId: string;
    threadId: string;
    inboundMessageId?: string;
  }[];
  lastInboundAt: string | null;
  silentDays: number | null;
  dueFollowup: boolean;
};

export type OverviewPriorityThreadHint = {
  platform: ChatPlatform;
  accountId: string;
  threadId: string;
  peerJid?: string;
  peerName?: string;
};

export type OverviewPendingDraftInput = {
  draftId: string;
  draftVersion: number;
  botId: string;
  accountId: string;
  threadId: string;
  customerId: string;
  platform: ChatPlatform;
  peerJid: string;
  peerName: string;
  draftText: string;
  zhReference: string;
  language: string;
  status: 'draft_ready' | 'needs_review';
  scheduledSendAt: string;
  companyId?: string | null;
  attachmentAssetIds: readonly string[];
  attachments?: readonly OverviewPriorityAttachment[];
  blockedAttachmentCount?: number;
};

export type OverviewPriorityQueueInput = {
  now?: Date;
  dayKey?: string;
  companyId?: string;
  companyNamesById?: Readonly<Record<string, string>>;
  profiles: readonly (CrmProfile & { name: string; disabled: boolean })[];
  opportunities: readonly CrmOpportunity[];
  signalsByCustomer: Readonly<Record<string, OverviewPrioritySignalInput | undefined>>;
  latestThreadByCustomer?: Readonly<Record<string, OverviewPriorityThreadHint | undefined>>;
  orders?: readonly Quote[];
  pendingDrafts?: readonly OverviewPendingDraftInput[];
  stageStagnationDays?: Readonly<Partial<Record<CrmOpportunityStage, number>>>;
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

const PLATFORM_LABELS: Readonly<Record<ChatPlatform, string>> = {
  whatsapp: 'WhatsApp',
  zalo: 'Zalo',
  meta: 'Meta',
};

const STAGE_ORDER_INDEX: Readonly<Record<CrmOpportunityStage, number>> = {
  S1: 0,
  S2: 1,
  S3: 2,
  S4: 3,
  S5: 4,
};

const STAGE_DEFAULT_NEXT_ACTION: Readonly<Record<CrmOpportunityStage, string>> = {
  S1: '首次回访核实需求与采购计划',
  S2: '确认规格数量并尽快发出报价方案',
  S3: '跟进已发方案反馈与目标价',
  S4: '核对付款、交期与运费条款推进成交',
  S5: '确认合同细节与定金排产',
};

export function normalizeAttachmentAssetIds(ids?: readonly unknown[] | null): string[] {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function filterOutboundAttachments(
  rawIds: readonly unknown[] | null | undefined,
  rawAttachments: readonly OverviewPriorityAttachment[] | undefined,
  inheritedBlockedCount = 0,
): {
  attachmentAssetIds: string[];
  attachments: OverviewPriorityAttachment[];
  blockedAttachmentCount: number;
} {
  const normalizedIds = normalizeAttachmentAssetIds(rawIds);
  const normalizedAttachments = (rawAttachments ?? [])
    .filter(a => Boolean(a && typeof a.assetId === 'string' && a.assetId.trim()))
    .map(a => ({
      assetId: a.assetId.trim(),
      assetHash: a.assetHash ?? null,
      title: a.title || a.filename || a.assetId.trim(),
      filename: a.filename || a.title || a.assetId.trim(),
      previewUrl: a.previewUrl ?? null,
      sendPolicy: a.sendPolicy,
    }));

  const forbiddenKeys = new Set<string>();
  const allowedAttachments: OverviewPriorityAttachment[] = [];
  let strippedFromAttachments = 0;

  for (const att of normalizedAttachments) {
    if (att.sendPolicy === 'forbidden') {
      forbiddenKeys.add(att.assetId);
      if (att.assetHash) forbiddenKeys.add(att.assetHash);
      strippedFromAttachments += 1;
      continue;
    }
    allowedAttachments.push(att);
  }

  let strippedFromIds = 0;
  const attachmentAssetIds = normalizedIds.filter(id => {
    if (forbiddenKeys.has(id)) {
      strippedFromIds += 1;
      return false;
    }
    return true;
  });

  const strippedHere = Math.max(strippedFromIds, strippedFromAttachments);
  const blockedAttachmentCount = Math.max(0, inheritedBlockedCount) + strippedHere;
  return {
    attachmentAssetIds,
    attachments: allowedAttachments,
    blockedAttachmentCount,
  };
}

export function buildOverviewSendAdapterPayload(
  action: Pick<
    OverviewPriorityAction,
    | 'kind'
    | 'draftId'
    | 'draftVersion'
    | 'platform'
    | 'accountId'
    | 'threadId'
    | 'peerJid'
    | 'peerName'
    | 'customerId'
    | 'draftText'
    | 'zhReference'
    | 'language'
    | 'attachmentAssetIds'
    | 'attachments'
    | 'blockedAttachmentCount'
    | 'sendAdapter'
  >,
): OverviewSendAdapterPayload {
  const existing = action.sendAdapter;
  const filtered = filterOutboundAttachments(
    action.attachmentAssetIds ?? existing?.attachmentAssetIds,
    action.attachments ?? existing?.attachments,
    action.blockedAttachmentCount ?? existing?.blockedAttachmentCount ?? 0,
  );

  return {
    sourceKind: action.kind === 'pending_draft' || existing?.sourceKind === 'silent_outbox'
      ? 'silent_outbox'
      : 'direct_followup',
    ...(action.draftId ?? existing?.draftId ? { draftId: action.draftId ?? existing?.draftId } : {}),
    ...(action.draftVersion ?? existing?.draftVersion
      ? { draftVersion: action.draftVersion ?? existing?.draftVersion }
      : {}),
    ...(action.platform ?? existing?.platform ? { platform: action.platform ?? existing?.platform } : {}),
    ...(action.accountId ?? existing?.accountId ? { accountId: action.accountId ?? existing?.accountId } : {}),
    ...(action.threadId ?? existing?.threadId ? { threadId: action.threadId ?? existing?.threadId } : {}),
    ...(action.peerJid ?? existing?.peerJid ? { peerJid: action.peerJid ?? existing?.peerJid } : {}),
    ...(action.peerName ?? existing?.peerName ? { peerName: action.peerName ?? existing?.peerName } : {}),
    customerId: action.customerId,
    ...(action.draftText ?? existing?.draftText ? { draftText: action.draftText ?? existing?.draftText } : {}),
    ...(action.zhReference ?? existing?.zhReference
      ? { zhReference: action.zhReference ?? existing?.zhReference }
      : {}),
    ...(action.language ?? existing?.language ? { language: action.language ?? existing?.language } : {}),
    attachmentAssetIds: filtered.attachmentAssetIds,
    attachments: filtered.attachments,
    ...(filtered.blockedAttachmentCount > 0 ? { blockedAttachmentCount: filtered.blockedAttachmentCount } : {}),
  };
}

export type OverviewActionTarget = {
  href: string;
  actionLabel: string;
  targetKind: 'chat' | 'draft' | 'customer';
  sendAdapter: OverviewSendAdapterPayload;
};

export function buildOverviewActionTarget(action: OverviewPriorityAction): OverviewActionTarget {
  const sendAdapter = buildOverviewSendAdapterPayload(action);
  const attachmentParam = sendAdapter.attachmentAssetIds.length
    ? sendAdapter.attachmentAssetIds.join(',')
    : '';

  if (action.kind === 'pending_draft' && action.draftId) {
    const params = new URLSearchParams();
    if (action.draftBotId) params.set('bot', action.draftBotId);
    params.set('item', `silent_outbox:${action.draftId}`);
    if (attachmentParam) params.set('attachmentAssetIds', attachmentParam);
    return {
      href: `/bots?${params.toString()}`,
      actionLabel: '审核草稿',
      targetKind: 'draft',
      sendAdapter,
    };
  }

  if ((action.kind === 'reply' || action.kind === 'repurchase') && action.threadId) {
    const params = new URLSearchParams();
    params.set('platform', action.platform ?? 'whatsapp');
    params.set('thread', action.threadId);
    if (attachmentParam) params.set('attachmentAssetIds', attachmentParam);
    return {
      href: `/chat?${params.toString()}`,
      actionLabel: action.kind === 'reply' ? '打开会话' : '联系复购',
      targetKind: 'chat',
      sendAdapter,
    };
  }

  const params = new URLSearchParams();
  params.set('customer', action.customerId);
  if (attachmentParam) params.set('attachmentAssetIds', attachmentParam);
  const actionLabel = action.kind === 'stalled_opportunity'
    ? '推进商机'
    : action.kind === 'repurchase'
      ? '查看复购'
      : '查看客户';
  return {
    href: `/customers?${params.toString()}`,
    actionLabel,
    targetKind: 'customer',
    sendAdapter,
  };
}

export function computeOverviewPriorityCounts(
  items: readonly Pick<OverviewPriorityAction, 'kind'>[],
): OverviewPriorityCounts {
  const counts: OverviewPriorityCounts = {
    all: items.length,
    reply: 0,
    followup: 0,
    stalled_opportunity: 0,
    repurchase: 0,
    pending_draft: 0,
  };
  for (const item of items) {
    counts[item.kind] += 1;
  }
  return counts;
}

function dayDiff(laterDate: string, earlierDate: string): number {
  return Math.floor((Date.parse(laterDate) - Date.parse(earlierDate)) / 86_400_000);
}

function latestPurchaseDateForCustomer(
  customerId: string,
  opportunities: readonly CrmOpportunity[],
  orders: readonly Quote[],
  preferredCompanyId?: string,
): { date: string; companyId?: string } | null {
  let latestWonDate = '';
  for (const opp of opportunities) {
    if (opp.status !== 'won' || !opp.wonAt) continue;
    const candidate = opp.wonAt.slice(0, 10);
    if (isCrmDate(candidate) && candidate > latestWonDate) latestWonDate = candidate;
  }

  const closedOrders = orders.filter(q => {
    if (q.docType !== 'order' || q.doc?.customerPick?.customerId !== customerId || !isCrmDate(q.date || '')) {
      return false;
    }
    const stage = orderStageOf(q);
    return stage === 'deal' || stage === 'shipping';
  });
  const scopedOrders = preferredCompanyId
    ? closedOrders.filter(q => orderCompanyId(q) === preferredCompanyId)
    : closedOrders;
  const effectiveOrders = scopedOrders.length ? scopedOrders : closedOrders;

  let latestOrderDate = '';
  let latestOrderCompanyId: string | undefined;
  for (const q of effectiveOrders) {
    if (q.date > latestOrderDate) {
      latestOrderDate = q.date;
      latestOrderCompanyId = orderCompanyId(q);
    }
  }

  if (!latestWonDate && !latestOrderDate) return null;
  if (latestOrderDate >= latestWonDate) {
    return { date: latestOrderDate, companyId: latestOrderCompanyId };
  }
  return { date: latestWonDate, companyId: latestOrderCompanyId };
}

export function computeOverviewPriorityQueue(input: OverviewPriorityQueueInput): OverviewPriorityQueue {
  const now = input.now ?? new Date();
  const dayKey = input.dayKey && isCrmDate(input.dayKey) ? input.dayKey : today(now);
  const thresholds: Record<CrmOpportunityStage, number> = {
    ...OVERVIEW_STAGE_STAGNATION_DAYS,
    ...input.stageStagnationDays,
  };
  const companyNames = input.companyNamesById ?? {};
  const orders = input.orders ?? [];

  const activeProfiles = new Map<string, CrmProfile & { name: string; disabled: boolean }>();
  for (const profile of input.profiles) {
    if (profile.disabled || profile.archivedAt || profile.doNotContact) continue;
    activeProfiles.set(profile.customerId, profile);
  }

  const oppsByCustomer = new Map<string, CrmOpportunity[]>();
  for (const opp of input.opportunities) {
    if (!activeProfiles.has(opp.customerId)) continue;
    const list = oppsByCustomer.get(opp.customerId) ?? [];
    list.push(opp);
    oppsByCustomer.set(opp.customerId, list);
  }

  const latestCompanyByCustomer = new Map<string, string>();
  for (const q of orders) {
    if (q.docType !== 'order') continue;
    const cid = q.doc?.customerPick?.customerId;
    if (!cid || !activeProfiles.has(cid)) continue;
    const qCompany = orderCompanyId(q);
    if (!latestCompanyByCustomer.has(cid) || (input.companyId && qCompany === input.companyId)) {
      latestCompanyByCustomer.set(cid, qCompany);
    }
  }

  const items: OverviewPriorityAction[] = [];

  for (const profile of activeProfiles.values()) {
    const cid = profile.customerId;
    const customerOpps = oppsByCustomer.get(cid) ?? [];
    const primaryOpp = customerOpps.find(o => o.isPrimary) ?? customerOpps[0];
    const signals = input.signalsByCustomer[cid];
    const threadHint = input.latestThreadByCustomer?.[cid];
    const companyId = latestCompanyByCustomer.get(cid) ?? input.companyId;
    const companyName = companyId ? companyNames[companyId] : undefined;

    // 1. 必回 (recent inbound reply waiting)
    const isRecentMustReply = Boolean(
      signals?.mustReply && (signals.silentDays === null || signals.silentDays <= 7),
    );
    if (isRecentMustReply && signals) {
      const pendingThread = signals.pendingThreads?.[0];
      const platform = pendingThread?.platform ?? threadHint?.platform;
      const accountId = pendingThread?.accountId ?? threadHint?.accountId;
      const threadId = pendingThread?.threadId ?? threadHint?.threadId;
      const priority = profile.tier === 'A' ? 10 : profile.tier === 'B' ? 12 : 14;
      const reason = signals.mustReplyThreadCount > 1
        ? `客户有 ${signals.mustReplyThreadCount} 条会话等待回复`
        : '客户刚发来消息，等待回复';
      items.push({
        id: `reply:${cid}:${threadId ?? 'customer'}`,
        kind: 'reply',
        priority,
        reason,
        nextAction: profile.nextAction?.trim() || primaryOpp?.nextAction?.trim() || '及时回复客户消息',
        customerId: cid,
        customerName: profile.name,
        companyId,
        companyName,
        owner: profile.owner,
        tier: profile.tier,
        stage: primaryOpp?.stage,
        silentDays: signals.silentDays,
        opportunityId: primaryOpp?.id,
        opportunityTitle: primaryOpp?.title,
        platform,
        accountId,
        threadId,
        peerJid: threadHint?.peerJid,
        peerName: threadHint?.peerName,
        occurredAt: signals.lastInboundAt,
      });
    }

    // 2. 到期跟进
    if (signals?.dueFollowup) {
      const plannedDate = profile.nextFollowup || primaryOpp?.nextFollowup;
      const overdueDays = plannedDate && isCrmDate(plannedDate) ? dayDiff(dayKey, plannedDate) : null;
      const priority = overdueDays !== null && overdueDays > 0
        ? 20
        : overdueDays === 0
          ? 22
          : 24;
      const reason = overdueDays !== null && overdueDays > 0
        ? `计划跟进已超期 ${overdueDays} 天（原定 ${plannedDate}）`
        : overdueDays === 0
          ? `计划今日跟进（${plannedDate}）`
          : `${profile.tier ? `${profile.tier} 档客户` : '客户'}已到跟进节奏`;
      items.push({
        id: `followup:${cid}:${dayKey}`,
        kind: 'followup',
        priority,
        reason,
        nextAction: profile.nextAction?.trim() || primaryOpp?.nextAction?.trim() || '跟进客户并更新下一步计划',
        customerId: cid,
        customerName: profile.name,
        companyId,
        companyName,
        owner: profile.owner,
        tier: profile.tier,
        stage: primaryOpp?.stage,
        silentDays: signals.silentDays,
        opportunityId: primaryOpp?.id,
        opportunityTitle: primaryOpp?.title,
        platform: threadHint?.platform,
        accountId: threadHint?.accountId,
        threadId: threadHint?.threadId,
        peerJid: threadHint?.peerJid,
        peerName: threadHint?.peerName,
        occurredAt: plannedDate ?? null,
      });
    }

    // 3. 商机阶段停滞预警 (based on crm_opportunities.stage_entered_at)
    for (const opp of customerOpps) {
      if (opp.status !== 'open' || !opp.stageEnteredAt || !isCrmInstant(opp.stageEnteredAt)) continue;
      const threshold = thresholds[opp.stage];
      const stalledDays = Math.floor((now.getTime() - Date.parse(opp.stageEnteredAt)) / 86_400_000);
      if (stalledDays < threshold) continue;
      const priority = 30 + (4 - STAGE_ORDER_INDEX[opp.stage]);
      items.push({
        id: `stalled:${opp.id}`,
        kind: 'stalled_opportunity',
        priority,
        reason: `停留在 ${opp.stage} ${CRM_STAGE_LABELS[opp.stage]} 已 ${stalledDays} 天（超过 ${threshold} 天预警线）`,
        nextAction: opp.nextAction?.trim() || profile.nextAction?.trim() || STAGE_DEFAULT_NEXT_ACTION[opp.stage],
        customerId: cid,
        customerName: profile.name,
        companyId,
        companyName,
        owner: profile.owner,
        tier: profile.tier,
        stage: opp.stage,
        stalledDays,
        opportunityId: opp.id,
        opportunityTitle: opp.title,
        platform: threadHint?.platform,
        accountId: threadHint?.accountId,
        threadId: threadHint?.threadId,
        peerJid: threadHint?.peerJid,
        peerName: threadHint?.peerName,
        occurredAt: opp.stageEnteredAt,
      });
    }

    // 4. 老客复购雷达 (based on crm_profiles.cycle_days + latest purchase/won date)
    if (typeof profile.cycleDays === 'number' && Number.isFinite(profile.cycleDays) && profile.cycleDays > 0) {
      const anchor = latestPurchaseDateForCustomer(cid, customerOpps, orders, input.companyId);
      if (anchor) {
        const daysSinceLastOrder = dayDiff(dayKey, anchor.date);
        if (daysSinceLastOrder >= profile.cycleDays) {
          const overdueDays = daysSinceLastOrder - profile.cycleDays;
          const priority = overdueDays >= 14 ? 40 : overdueDays >= 7 ? 41 : overdueDays > 0 ? 42 : 43;
          const reorderCompanyId = anchor.companyId ?? companyId;
          items.push({
            id: `repurchase:${cid}:${dayKey}`,
            kind: 'repurchase',
            priority,
            reason: overdueDays > 0
              ? `距上次下单已 ${daysSinceLastOrder} 天，超出 ${profile.cycleDays} 天复购周期 ${overdueDays} 天`
              : `距上次下单已满 ${profile.cycleDays} 天复购周期`,
            nextAction: profile.nextAction?.trim() || '回访老客确认补货计划与新报价',
            customerId: cid,
            customerName: profile.name,
            companyId: reorderCompanyId,
            companyName: reorderCompanyId ? companyNames[reorderCompanyId] : undefined,
            owner: profile.owner,
            tier: profile.tier,
            stage: primaryOpp?.stage,
            cycleDays: profile.cycleDays,
            daysSinceLastOrder,
            opportunityId: primaryOpp?.id,
            opportunityTitle: primaryOpp?.title,
            platform: threadHint?.platform,
            accountId: threadHint?.accountId,
            threadId: threadHint?.threadId,
            peerJid: threadHint?.peerJid,
            peerName: threadHint?.peerName,
            occurredAt: anchor.date,
          });
        }
      }
    }
  }

  // 5. 待审主动草稿 (from bot_silent_outbox including attachment_asset_ids, fail-closed on forbidden assets)
  for (const draft of input.pendingDrafts ?? []) {
    const profile = activeProfiles.get(draft.customerId);
    if (!profile) continue;
    if (input.companyId && draft.companyId && draft.companyId !== input.companyId) continue;
    const customerOpps = oppsByCustomer.get(draft.customerId) ?? [];
    const primaryOpp = customerOpps.find(o => o.isPrimary) ?? customerOpps[0];
    const filtered = filterOutboundAttachments(
      draft.attachmentAssetIds,
      draft.attachments,
      draft.blockedAttachmentCount ?? 0,
    );
    const { attachmentAssetIds, attachments, blockedAttachmentCount } = filtered;
    const draftCompanyId = draft.companyId ?? latestCompanyByCustomer.get(draft.customerId) ?? input.companyId;
    const platformLabel = PLATFORM_LABELS[draft.platform] ?? draft.platform;
    const reasonParts = [`待审主动草稿已就绪`, platformLabel];
    if (attachmentAssetIds.length > 0) reasonParts.push(`附带 ${attachmentAssetIds.length} 项素材`);
    if (blockedAttachmentCount > 0) reasonParts.push(`已拦截 ${blockedAttachmentCount} 项禁发素材`);
    const reason = reasonParts.join(' · ');
    const nextAction = draft.zhReference.trim() || draft.draftText.trim().slice(0, 72) || '审核草稿后发送';
    const action: OverviewPriorityAction = {
      id: `draft:${draft.draftId}`,
      kind: 'pending_draft',
      priority: draft.status === 'needs_review' ? 15 : 17,
      reason,
      nextAction,
      customerId: draft.customerId,
      customerName: profile.name,
      companyId: draftCompanyId,
      companyName: draftCompanyId ? companyNames[draftCompanyId] : undefined,
      owner: profile.owner,
      tier: profile.tier,
      stage: primaryOpp?.stage,
      opportunityId: primaryOpp?.id,
      opportunityTitle: primaryOpp?.title,
      platform: draft.platform,
      accountId: draft.accountId,
      threadId: draft.threadId,
      peerJid: draft.peerJid,
      peerName: draft.peerName,
      draftId: draft.draftId,
      draftVersion: draft.draftVersion,
      draftBotId: draft.botId,
      draftStatus: draft.status,
      draftText: draft.draftText,
      zhReference: draft.zhReference,
      language: draft.language,
      attachmentAssetIds,
      attachments,
      ...(blockedAttachmentCount > 0 ? { blockedAttachmentCount } : {}),
      occurredAt: draft.scheduledSendAt,
    };
    action.sendAdapter = buildOverviewSendAdapterPayload(action);
    items.push(action);
  }

  items.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const aSeverity = a.stalledDays ?? a.daysSinceLastOrder ?? 0;
    const bSeverity = b.stalledDays ?? b.daysSinceLastOrder ?? 0;
    if (aSeverity !== bSeverity) return bSeverity - aSeverity;
    const timeCmp = (b.occurredAt ?? '').localeCompare(a.occurredAt ?? '');
    if (timeCmp !== 0) return timeCmp;
    return a.customerName.localeCompare(b.customerName, 'zh-CN') || a.id.localeCompare(b.id);
  });

  return {
    dayKey,
    ...(input.companyId ? { companyId: input.companyId } : {}),
    counts: computeOverviewPriorityCounts(items),
    items,
  };
}
