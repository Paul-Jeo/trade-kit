import {mapsSearch, officialMapsUrl} from '../prospect-rules.ts';
import type {
  FollowupQueue,
  LeadSummary,
  ProspectAddress,
  ProspectAddressKind,
  ProspectBatchSummary,
  ProspectContact,
  ProspectContactLog,
  ProspectMapsVerdict,
  ProspectOutreachDraft,
  ProspectSource,
} from '../prospect-types.ts';
import {sourceModeLabel} from './prospecting-state.ts';

export type ProspectingViewId =
  | 'home'
  | 'jobs'
  | 'verify'
  | 'all'
  | 'contacts'
  | 'draft'
  | 'due'
  | 'logs'
  | 'feedback'
  | 'crm'
  | 'dnc';

export type SemanticTone =
  | 'slate'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'sky'
  | 'violet'
  | 'teal'
  | 'indigo';

export interface ProspectingNavGroup {
  id: 'acquisition' | 'directory' | 'outreach' | 'archive';
  title: string;
  items: readonly ProspectingViewId[];
}

export const PROSPECTING_NAV_GROUPS: readonly ProspectingNavGroup[] = [
  {id: 'acquisition', title: '主动获客', items: ['home', 'jobs']},
  {id: 'directory', title: '企业资料', items: ['verify', 'all', 'contacts']},
  {id: 'outreach', title: '联系与跟进', items: ['draft', 'due', 'logs', 'feedback']},
  {id: 'archive', title: '归档', items: ['crm', 'dnc']},
];

export const PROSPECTING_VIEW_LABELS: Record<ProspectingViewId, string> = {
  home: '获客概览',
  jobs: '搜客任务',
  verify: '企业核验',
  all: '企业库',
  contacts: '联系人',
  draft: '草稿审批',
  due: '待跟进',
  logs: '联系记录',
  feedback: '回复与退信',
  crm: '已转客户',
  dnc: '禁联名单',
};

const VIEW_ALIASES: Record<string, ProspectingViewId> = {
  home: 'home',
  overview: 'home',
  jobs: 'jobs',
  research: 'jobs',
  verify: 'verify',
  dossier: 'verify',
  all: 'all',
  leads: 'all',
  contacts: 'contacts',
  draft: 'draft',
  drafts: 'draft',
  outreach: 'draft',
  due: 'due',
  followups: 'due',
  logs: 'logs',
  feedback: 'feedback',
  crm: 'crm',
  dnc: 'dnc',
};

const CANONICAL_VIEW_PATHS: Record<ProspectingViewId, string> = {
  home: '/prospecting',
  jobs: '/prospecting/jobs',
  verify: '/prospecting/verify',
  all: '/prospecting/leads',
  contacts: '/prospecting/contacts',
  draft: '/prospecting/drafts',
  due: '/prospecting/due',
  logs: '/prospecting/logs',
  feedback: '/prospecting/feedback',
  crm: '/prospecting/crm',
  dnc: '/prospecting/dnc',
};

export function resolveProspectingView(pathname: string, search = ''): ProspectingViewId {
  const clean = pathname.split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
  if (clean.startsWith('/prospecting/')) {
    const segment = clean.slice('/prospecting/'.length).split('/')[0] ?? '';
    if (segment && Object.hasOwn(VIEW_ALIASES, segment)) {
      return VIEW_ALIASES[segment];
    }
    return 'home';
  }
  const tab = new URLSearchParams(search).get('tab')?.trim().toLowerCase() ?? '';
  if (tab && Object.hasOwn(VIEW_ALIASES, tab)) {
    return VIEW_ALIASES[tab];
  }
  return 'home';
}

export function readProspectingQuery(search: string): {
  batchId: string | null;
  leadId: string | null;
} {
  const params = new URLSearchParams(search);
  const batchId = params.get('batchId')?.trim() || null;
  const leadId = params.get('leadId')?.trim() || params.get('lead')?.trim() || null;
  return {batchId, leadId};
}

export function buildProspectingUrl(
  view: ProspectingViewId,
  params?: {batchId?: string | null; leadId?: string | null},
): string {
  const base = CANONICAL_VIEW_PATHS[view] ?? '/prospecting';
  const query = new URLSearchParams();
  if (params?.batchId) query.set('batchId', params.batchId);
  if (params?.leadId) query.set('leadId', params.leadId);
  const qs = query.toString();
  return qs ? `${base}?${qs}` : base;
}

export const ADDRESS_KIND_LABELS: Record<ProspectAddressKind, string> = {
  operating: '经营地址',
  registered: '注册地址',
  other: '其他地址',
};

export const MAPS_VERDICT_META: Record<ProspectMapsVerdict, {label: string; tone: SemanticTone}> = {
  unverified: {label: '未核对', tone: 'slate'},
  verified: {label: '相符', tone: 'emerald'},
  mismatch: {label: '不相符', tone: 'rose'},
  uncertain: {label: '暂不确定', tone: 'amber'},
};

export function createLocalItemId(prefix: 'addr' | 'contact'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function effectiveLeadAddresses(lead: LeadSummary): ProspectAddress[] {
  return Array.isArray(lead.addresses) ? lead.addresses : [];
}

export function effectiveLeadContacts(lead: LeadSummary): ProspectContact[] {
  if (Array.isArray(lead.contacts) && lead.contacts.length > 0) {
    return lead.contacts;
  }
  const hasTopLevel = Boolean(
    lead.contactPerson?.trim() ||
    lead.email?.trim() ||
    lead.phone?.trim() ||
    lead.whatsapp?.trim(),
  );
  if (!hasTopLevel) return [];
  return [
    {
      id: `primary-${lead.id}`,
      name: lead.contactPerson?.trim() || '主联系人',
      title: lead.contactTitle?.trim() || '',
      email: lead.email?.trim() || '',
      phone: lead.phone?.trim() || '',
      whatsapp: lead.whatsapp?.trim() || '',
      isPrimary: true,
      note: '顶层联系资料',
    },
  ];
}

export function hasAddressMismatch(lead: LeadSummary): boolean {
  return Boolean(lead.addresses?.some(item => item.mapsVerdict === 'mismatch'));
}

export function primaryOperatingAddress(lead: LeadSummary): ProspectAddress | null {
  const list = effectiveLeadAddresses(lead);
  return list.find(item => item.kind === 'operating') ?? list[0] ?? null;
}

export function hasOperatingAddress(lead: LeadSummary): boolean {
  return Boolean(effectiveLeadAddresses(lead).some(item => item.address.trim().length > 0));
}

export function isLeadContacted(
  lead: LeadSummary,
  draft?: ProspectOutreachDraft | null,
): boolean {
  if (lead.hasContacted) return true;
  if (lead.outreachStatus === 'sent' || lead.outreachStatus === 'manually_sent') return true;
  if (draft && (draft.status === 'sent' || draft.status === 'manually_sent')) return true;
  return false;
}

export function isLeadBounced(
  lead: LeadSummary,
  logsByLead: ReadonlyMap<string, readonly ProspectContactLog[]>,
): boolean {
  const logs = logsByLead.get(lead.id);
  return Boolean(logs?.some(item => item.eventKind === 'bounced'));
}

export function isLeadReplied(
  lead: LeadSummary,
  logsByLead: ReadonlyMap<string, readonly ProspectContactLog[]>,
): boolean {
  if (lead.hasReplied) return true;
  const logs = logsByLead.get(lead.id);
  return Boolean(logs?.some(item => item.eventKind === 'replied'));
}

export function isLeadQualified(lead: LeadSummary): boolean {
  return (
    lead.status === 'active' &&
    !lead.dnc &&
    !lead.verificationHold &&
    !hasAddressMismatch(lead) &&
    lead.outreachEligibility.eligible
  );
}

export function leadNeedsVerification(
  lead: LeadSummary,
  draft: ProspectOutreachDraft | null | undefined,
  logsByLead: ReadonlyMap<string, readonly ProspectContactLog[]>,
): boolean {
  if (lead.status !== 'active' || lead.ignored) return false;
  if (lead.dnc || isLeadBounced(lead, logsByLead)) return false;
  if (isLeadContacted(lead, draft)) return false;
  return !isLeadQualified(lead) || Boolean(lead.verificationHold) || hasAddressMismatch(lead);
}

export function isDraftPendingApproval(
  draft: ProspectOutreachDraft | null | undefined,
): boolean {
  if (!draft) return false;
  if (draft.lead.dnc) return false;
  if (draft.status === 'sent' || draft.status === 'manually_sent' || draft.status === 'sending') {
    return false;
  }
  if (draft.pendingSendOpId) return false;
  return true;
}

export function isDraftSendingLocked(
  draft: ProspectOutreachDraft | null | undefined,
): boolean {
  if (!draft) return false;
  return (
    draft.status === 'sending' ||
    draft.status === 'sent' ||
    draft.status === 'manually_sent' ||
    Boolean(draft.pendingSendOpId)
  );
}

export function verificationReasonMeta(lead: LeadSummary): {label: string; tone: SemanticTone} {
  if (hasAddressMismatch(lead)) return {label: '地址不符', tone: 'rose'};
  if (lead.dimensions.company_identity === 'conflict' || lead.dimensions.contact_channel === 'conflict') {
    return {label: '证据冲突', tone: 'rose'};
  }
  if (lead.verificationHold) return {label: '待补资料', tone: 'amber'};
  if (!lead.email?.trim()) return {label: '缺联系邮箱', tone: 'amber'};
  if (!hasOperatingAddress(lead)) return {label: '缺经营地址', tone: 'amber'};
  if (lead.dimensions.direct_import_signal !== 'verified') return {label: '核对采购记录', tone: 'slate'};
  if (lead.dimensions.company_identity !== 'verified') return {label: '核对主体', tone: 'slate'};
  if (lead.dimensions.product_fit !== 'verified') return {label: '核对产品', tone: 'slate'};
  if (lead.dimensions.contact_channel !== 'verified') return {label: '核对渠道', tone: 'amber'};
  return {label: '核对地址', tone: 'slate'};
}

export function leadStatusPill(
  lead: LeadSummary,
  draft: ProspectOutreachDraft | null | undefined,
  followups: readonly FollowupQueue['followups'][number][],
  logsByLead: ReadonlyMap<string, readonly ProspectContactLog[]>,
): {label: string; tone: SemanticTone} {
  if (draft?.pendingSendOpId || draft?.status === 'sending' || lead.outreachStatus === 'sending') {
    return {label: '发送中', tone: 'amber'};
  }
  if (lead.dnc) return {label: '已禁联', tone: 'rose'};
  if (isLeadBounced(lead, logsByLead)) return {label: '已退信', tone: 'rose'};
  if (lead.linkedCrmCustomerId) return {label: '已转客户', tone: 'emerald'};
  if (isLeadReplied(lead, logsByLead)) return {label: '已回复', tone: 'emerald'};
  if (isLeadContacted(lead, draft)) {
    const activeFu = followups.find(item => item.leadId === lead.id && item.status === 'scheduled' && !item.stopped);
    if (activeFu) {
      return {label: activeFu.stepKind === 'day_7' ? '第 7 天跟进' : '第 3 天跟进', tone: 'violet'};
    }
    return {label: '已联系', tone: 'slate'};
  }
  if (draft && isDraftPendingApproval(draft)) {
    return {label: '待审草稿', tone: 'sky'};
  }
  if (hasAddressMismatch(lead)) return {label: '地址冲突', tone: 'rose'};
  if (lead.verificationHold) return {label: '待补资料', tone: 'amber'};
  if (!isLeadQualified(lead)) return {label: '待核验', tone: 'amber'};
  return {label: '已核验', tone: 'emerald'};
}

export function buildAddressMapsUrl(
  lead: Pick<LeadSummary, 'companyName' | 'country'>,
  address: Pick<ProspectAddress, 'address' | 'country' | 'mapsUrl'>,
): string {
  if (address.mapsUrl && officialMapsUrl(address.mapsUrl)) {
    return address.mapsUrl;
  }
  const query = [lead.companyName, address.address, address.country || lead.country]
    .map(part => (part ?? '').trim())
    .filter(Boolean)
    .join(', ');
  return mapsSearch(query || lead.companyName || 'Google Maps');
}

export interface OpenMapsResult {
  ok: boolean;
  mode: 'desktop' | 'web';
  url: string;
  error?: string;
}

export async function openProspectMapsUrl(
  url: string,
  deps?: {
    openBrowserSpace?: (input: {space?: 'prospect-maps'; url: string}) => Promise<{ok: true}>;
    windowOpen?: (url: string, target: string, features: string) => unknown;
  },
): Promise<OpenMapsResult> {
  if (!officialMapsUrl(url)) {
    return {ok: false, mode: 'web', url, error: '仅允许打开官方 Google Maps 链接'};
  }
  const desktopOpen =
    deps?.openBrowserSpace ??
    (typeof window !== 'undefined' ? window.tradeKitDesktop?.openBrowserSpace : undefined);
  if (typeof desktopOpen === 'function') {
    try {
      await desktopOpen({space: 'prospect-maps', url});
      return {ok: true, mode: 'desktop', url};
    } catch (err) {
      return {
        ok: false,
        mode: 'desktop',
        url,
        error: err instanceof Error && err.message.trim()
          ? err.message.trim()
          : '无法在 Vela Browser 中打开 Google Maps，请改用外部浏览器打开',
      };
    }
  }
  const winOpen = deps?.windowOpen ?? (typeof window !== 'undefined' ? window.open.bind(window) : undefined);
  if (typeof winOpen === 'function') {
    winOpen(url, '_blank', 'noopener,noreferrer');
    return {ok: true, mode: 'web', url};
  }
  return {ok: false, mode: 'web', url, error: '当前环境不支持打开新标签页，请复制链接手动打开'};
}

export function classifyFollowupUrgency(
  dueAtIso: string,
  nowMs = Date.now(),
): 'overdue' | 'today' | 'upcoming' {
  const dueMs = Date.parse(dueAtIso);
  if (!Number.isFinite(dueMs)) return 'upcoming';
  const offset = 8 * 3600 * 1000;
  const dueDay = Math.floor((dueMs + offset) / 86400000);
  const today = Math.floor((nowMs + offset) / 86400000);
  if (dueDay < today) return 'overdue';
  if (dueDay === today) return 'today';
  return 'upcoming';
}

export interface ProspectingOverviewMetrics {
  totalLeads: number;
  verifiedLeads: number;
  toVerifyCount: number;
  mismatchCount: number;
  missingEmailCount: number;
  pendingDraftCount: number;
  contactedCount: number;
  repliedCount: number;
  bouncedCount: number;
  dncCount: number;
  crmCount: number;
  dueTotal: number;
  dueOverdue: number;
  dueToday: number;
  dueUpcoming: number;
  replyRatePct: number | null;
  sourceBreakdown: {source: ProspectSource; label: string; count: number}[];
  distributionSeries: number[];
}

export function computeProspectingOverviewMetrics({
  leads,
  drafts,
  followups,
  logs,
  batches,
  nowMs = Date.now(),
}: {
  leads: readonly LeadSummary[];
  drafts: readonly ProspectOutreachDraft[];
  followups: readonly FollowupQueue['followups'][number][];
  logs: readonly ProspectContactLog[];
  batches: readonly ProspectBatchSummary[];
  nowMs?: number;
}): ProspectingOverviewMetrics {
  const draftByLead = new Map<string, ProspectOutreachDraft>();
  for (const d of drafts) draftByLead.set(d.leadId, d);
  const logsByLead = new Map<string, ProspectContactLog[]>();
  for (const l of logs) {
    const arr = logsByLead.get(l.leadId) ?? [];
    arr.push(l);
    logsByLead.set(l.leadId, arr);
  }
  const batchSourceById = new Map<string, ProspectSource>();
  for (const b of batches) batchSourceById.set(b.id, b.effectiveSource ?? b.sourceMode);

  const activeLeads = leads.filter(l => l.status === 'active' && !l.ignored);
  let verifiedLeads = 0;
  let toVerifyCount = 0;
  let mismatchCount = 0;
  let missingEmailCount = 0;
  let contactedCount = 0;
  let repliedCount = 0;
  let bouncedCount = 0;
  let dncCount = 0;
  let crmCount = 0;
  const sourceCounts = new Map<ProspectSource, number>();
  const countrySourceCounts = new Map<string, number>();

  for (const lead of activeLeads) {
    const draft = draftByLead.get(lead.id);
    if (isLeadQualified(lead)) verifiedLeads += 1;
    if (leadNeedsVerification(lead, draft, logsByLead)) {
      toVerifyCount += 1;
      if (!lead.email?.trim()) missingEmailCount += 1;
    }
    if (hasAddressMismatch(lead)) mismatchCount += 1;
    if (isLeadContacted(lead, draft)) contactedCount += 1;
    if (isLeadReplied(lead, logsByLead)) repliedCount += 1;
    if (isLeadBounced(lead, logsByLead)) bouncedCount += 1;
    if (lead.dnc) dncCount += 1;
    if (lead.linkedCrmCustomerId) crmCount += 1;

    const src: ProspectSource =
      lead.sourceTypes?.[0] ?? batchSourceById.get(lead.sourceBatchId) ?? 'public_web';
    sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);
    const countryKey = `${lead.country?.trim() || '未标注'}::${src}`;
    countrySourceCounts.set(countryKey, (countrySourceCounts.get(countryKey) ?? 0) + 1);
  }

  const pendingDraftCount = drafts.filter(d => isDraftPendingApproval(d)).length;
  const activeFollowups = followups.filter(f => f.status === 'scheduled' && !f.stopped);
  let dueOverdue = 0;
  let dueToday = 0;
  let dueUpcoming = 0;
  for (const fu of activeFollowups) {
    const urgency = classifyFollowupUrgency(fu.dueAt, nowMs);
    if (urgency === 'overdue') dueOverdue += 1;
    else if (urgency === 'today') dueToday += 1;
    else dueUpcoming += 1;
  }

  const sourceBreakdown = [...sourceCounts.entries()]
    .map(([source, count]) => ({source, label: sourceModeLabel(source), count}))
    .sort((a, b) => b.count - a.count);

  const distributionSeries = [...countrySourceCounts.values()].slice(0, 12);

  return {
    totalLeads: activeLeads.length,
    verifiedLeads,
    toVerifyCount,
    mismatchCount,
    missingEmailCount,
    pendingDraftCount,
    contactedCount,
    repliedCount,
    bouncedCount,
    dncCount,
    crmCount,
    dueTotal: activeFollowups.length,
    dueOverdue,
    dueToday,
    dueUpcoming,
    replyRatePct: contactedCount > 0 ? (repliedCount * 100) / contactedCount : null,
    sourceBreakdown,
    distributionSeries,
  };
}

export function formatPct(numerator: number, denominator: number): string {
  if (denominator <= 0) return '—';
  return `${((numerator * 100) / denominator).toFixed(1)}%`;
}

export interface BotSearchFormValues {
  product: string;
  region: string;
  buyerType: string;
  exclude: string;
}

export function buildProspectingBotPrompt(values: BotSearchFormValues): string {
  const product = values.product.trim();
  const region = values.region.trim();
  const buyerType = values.buyerType.trim() || '经销商';
  const exclude = values.exclude.trim();
  const excludeClause = exclude ? `，排除${exclude}` : '';
  return `找${region}的${product}${buyerType}${excludeClause}，挑 10 家写入获客库完成四维背调，并写好首封英文开发信草稿给我审（绝不自动发信）。`;
}

export function matchesLeadSearch(lead: LeadSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const addresses = effectiveLeadAddresses(lead).map(a => a.address);
  const contacts = effectiveLeadContacts(lead).flatMap(c => [c.name, c.title ?? '', c.email ?? '', c.phone ?? '']);
  const hay = [
    lead.companyName,
    lead.domain ?? '',
    lead.email ?? '',
    lead.country ?? '',
    lead.phone ?? '',
    lead.contactPerson ?? '',
    lead.contactTitle ?? '',
    lead.notes ?? '',
    ...addresses,
    ...contacts,
  ].join(' ').toLowerCase();
  return hay.includes(q);
}

export function companyMonogram(name: string): string {
  const clean = name.trim();
  if (!clean) return 'CO';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}
