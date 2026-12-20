import {
  CRM_ACTIVE_TIERS, CRM_OPPORTUNITY_STAGES, CRM_OPPORTUNITY_STATUSES, CRM_STAGE_LABELS,
  filterConfirmedTagLinks,
  type CrmActiveTier, type CrmEvent, type CrmOpportunity, type CrmOpportunityStage,
  type CrmOpportunityStatus, type CrmProfile, type CrmQueryFilter, type CrmTagDefinition,
  type CrmTagDimension, type CrmTagTone,
} from '../crm-domain.ts';
import {normalizePhone} from '../chat-types.ts';
import type {Customer} from '../domain.ts';
import {parseLegacyCrmUrlParams} from '../crm-migration.ts';
import type {CrmCustomerSignals, CrmSnapshot} from './crm-client.ts';

export type CrmBoardColumnKey = CrmOpportunityStage | 'won';
export type CrmDisplayMode = 'list' | 'kanban' | 'logs' | 'archived';
export type CrmQuickFilter = 'all' | 'must_reply' | 'due_followup' | 'tier_a' | 'silent_activate';
export type CrmProfileRow = CrmSnapshot['profiles'][number];

export const CRM_TONE_HEX: Record<CrmTagTone, string> = {
  sky: '#0284c7',
  indigo: '#4f46e5',
  amber: '#d97706',
  orange: '#ea580c',
  rose: '#e11d48',
  emerald: '#059669',
  violet: '#7c3aed',
  teal: '#0d9488',
  slate: '#64748b',
};

export const CRM_STAGE_TONES: Record<CrmOpportunityStage, CrmTagTone> = {
  S1: 'sky',
  S2: 'indigo',
  S3: 'amber',
  S4: 'orange',
  S5: 'rose',
};

export const CRM_BOARD_COLUMNS: readonly {
  key: CrmBoardColumnKey;
  label: string;
  shortLabel: string;
  tone: CrmTagTone;
}[] = [
  {key: 'S1', label: 'S1 线索', shortLabel: 'S1 线索', tone: 'sky'},
  {key: 'S2', label: 'S2 需求已核实', shortLabel: 'S2 需求核实', tone: 'indigo'},
  {key: 'S3', label: 'S3 方案已发', shortLabel: 'S3 方案已发', tone: 'amber'},
  {key: 'S4', label: 'S4 商务谈判', shortLabel: 'S4 商务谈判', tone: 'orange'},
  {key: 'S5', label: 'S5 待确认订单', shortLabel: 'S5 待确认', tone: 'rose'},
  {key: 'won', label: '已成交', shortLabel: '已成交', tone: 'emerald'},
];

export const CRM_STATUS_LABELS: Record<CrmOpportunityStatus, string> = {
  open: '推进中',
  paused: '暂缓',
  won: '已成交',
  lost: '输单',
};

export const CRM_ACTIVE_TIER_LABELS: Record<CrmActiveTier, string> = {
  A: 'A 档重点（1–2 工作日）',
  B: 'B 档中档（3 工作日）',
  C: 'C 档培育（5 工作日）',
};

export const CRM_ACTIVE_TIER_TONES: Record<CrmActiveTier, CrmTagTone> = {
  A: 'amber',
  B: 'sky',
  C: 'emerald',
};

export const CRM_TAG_DIMENSION_LABELS: Record<CrmTagDimension, string> = {
  interest: '意向品类 / 品牌',
  concern: '关注点',
  role: '客户身份',
  volume: '体量分级',
  channel: '沟通渠道',
  first_source: '首触来源',
  loss_reason: '丢单原因',
  custom: '自定义',
};

export const CRM_EVENT_KIND_LABELS: Record<CrmEvent['kind'], string> = {
  followup: '人工跟进',
  stage_change: '阶段轨迹',
  chat_summary: '聊天总结',
  tier_change: '档位变更',
  archive_change: '归档变更',
  order_link: '单证关联',
};

export const CRM_BATCH_LIMIT = 50;

export function applyBatchSelectionLimit(
  current: Readonly<Record<string, boolean>>,
  targetIds: readonly string[],
  replaceAll = false,
  limit = CRM_BATCH_LIMIT,
): {next: Record<string, boolean>; truncated: boolean; count: number; limit: number} {
  const uniqueTargets = [...new Set(targetIds)];
  const cap = Math.max(1, limit);
  const cappedTargets = uniqueTargets.slice(0, cap);
  if (replaceAll) {
    const selectedInTargets = uniqueTargets.filter(id => current[id]).length;
    if (cappedTargets.length > 0 && selectedInTargets >= cappedTargets.length) {
      return {next: {}, truncated: false, count: 0, limit: cap};
    }
    const next = Object.fromEntries(cappedTargets.map(id => [id, true]));
    return {next, truncated: uniqueTargets.length > cap, count: cappedTargets.length, limit: cap};
  }
  const allTargetSelected = uniqueTargets.length > 0 && uniqueTargets.every(id => current[id]);
  const next: Record<string, boolean> = {...current};
  if (allTargetSelected) {
    for (const id of uniqueTargets) delete next[id];
    return {next, truncated: false, count: Object.keys(next).length, limit: cap};
  }
  let truncated = false;
  for (const id of uniqueTargets) {
    if (next[id]) continue;
    if (Object.keys(next).length >= cap) {
      truncated = true;
      break;
    }
    next[id] = true;
  }
  return {next, truncated, count: Object.keys(next).length, limit: cap};
}

export const CRM_STAGE_INDEX: Record<CrmOpportunityStage, number> = {
  S1: 0,
  S2: 1,
  S3: 2,
  S4: 3,
  S5: 4,
};

export function splitOwnerNames(owner?: string): string[] {
  return String(owner ?? '')
    .split(/[,，]/)
    .map(s => s.trim())
    .filter(Boolean);
}

function recentReply(signals?: CrmCustomerSignals) {
  return Boolean(signals?.mustReply && (signals.silentDays === null || signals.silentDays <= 7));
}

export function isSilentCustomer(
  profile: Pick<CrmProfile, 'legacySilentActivate'>,
  signals?: Pick<CrmCustomerSignals, 'silentDays'>,
): boolean {
  const days = signals?.silentDays;
  return (typeof days === 'number' && days >= 7) || Boolean(profile.legacySilentActivate);
}

export function opportunityBoardColumn(opp: Pick<CrmOpportunity, 'stage' | 'status'>): CrmBoardColumnKey | null {
  if (opp.status === 'won') return 'won';
  if (opp.status === 'open') return opp.stage;
  return null;
}

export function opportunityBadge(opp: Pick<CrmOpportunity, 'stage' | 'status'>): {label: string; tone: CrmTagTone} {
  if (opp.status === 'won') return {label: '已成交', tone: 'emerald'};
  if (opp.status === 'paused') return {label: `${opp.stage} · 暂缓`, tone: 'slate'};
  if (opp.status === 'lost') return {label: `${opp.stage} · 输单`, tone: 'rose'};
  return {label: `${opp.stage} ${CRM_STAGE_LABELS[opp.stage]}`, tone: CRM_STAGE_TONES[opp.stage]};
}

export function primaryOpportunityOf(
  opportunities: readonly CrmOpportunity[],
  customerId: string,
): CrmOpportunity | undefined {
  let fallback: CrmOpportunity | undefined;
  for (const opp of opportunities) {
    if (opp.customerId !== customerId) continue;
    if (opp.isPrimary) return opp;
    if (!fallback) fallback = opp;
  }
  return fallback;
}

export function confirmedTagsByCustomer(snapshot: Pick<CrmSnapshot, 'catalog' | 'tagLinks' | 'opportunities'>) {
  const catalogById = new Map(snapshot.catalog.map(t => [t.id, t]));
  const oppOwner = new Map(snapshot.opportunities.map(o => [o.id, o.customerId]));
  const confirmed = filterConfirmedTagLinks(snapshot.tagLinks, snapshot.catalog);
  const byCustomer = new Map<string, CrmTagDefinition[]>();
  const seen = new Map<string, Set<string>>();

  for (const link of confirmed) {
    const customerId = link.entityType === 'customer' ? link.entityId : oppOwner.get(link.entityId);
    const tag = catalogById.get(link.tagId);
    if (!customerId || !tag) continue;
    let ids = seen.get(customerId);
    if (!ids) {
      ids = new Set();
      seen.set(customerId, ids);
    }
    if (ids.has(tag.id)) continue;
    ids.add(tag.id);
    const list = byCustomer.get(customerId) ?? [];
    list.push(tag);
    byCustomer.set(customerId, list);
  }
  return byCustomer;
}

export function customerPickerRow(
  customer: Pick<Customer, 'name' | 'contact' | 'phone' | 'address'>,
  profile?: CrmProfile,
  tags: readonly CrmTagDefinition[] = [],
) {
  const phones = new Set<string>();
  const [name, ...contacts] = [customer.name, customer.contact, customer.phone].map(raw => {
    const text = raw.trim();
    const number = /^[+\d\s().-]+$/.test(text) ? normalizePhone(text) : '';
    if (!number) return text;
    if (phones.has(number)) return '';
    phones.add(number);
    return text;
  });
  const roles = tags.filter(t => t.dimension === 'role').map(t => t.label);
  const others = tags.filter(t => t.dimension !== 'role').slice(0, 3).map(t => t.label);
  const tier = profile?.tier && `${profile.tier} 档`;
  const identity = [tier, ...roles, profile?.cityPort, ...contacts, ...others, customer.address].filter(Boolean).join(' · ');
  const summary = Array.from(profile?.needs?.trim() || profile?.latestSummary || '').slice(0, 60).join('');
  const search = [name, customer.contact, customer.phone, ...phones, customer.address, tier, profile?.cityPort,
    ...tags.map(t => t.label), profile?.needs, profile?.latestSummary].filter(Boolean).join(' ').toLowerCase();
  return {identity, summary, search};
}

export function findUnclassifiedVolumeTag(catalog: readonly CrmTagDefinition[]): CrmTagDefinition {
  return catalog.find(t => t.id === 'volume:unclassified' && !t.disabled)
    ?? catalog.find(t => t.dimension === 'volume' && t.label === '未分级' && !t.disabled)
    ?? {id: 'volume:unclassified', dimension: 'volume', label: '未分级', aliases: [], tone: 'slate', system: true, disabled: false};
}

export function volumeTagForCustomer(
  customerTags: readonly CrmTagDefinition[],
  catalog: readonly CrmTagDefinition[],
): CrmTagDefinition {
  return customerTags.find(t => t.dimension === 'volume' && !t.disabled) ?? findUnclassifiedVolumeTag(catalog);
}

export type CrmSnapshotDashboard = {
  totalActive: number;
  archived: number;
  disabled: number;
  mustReply: number;
  dueFollowup: number;
  tierA: number;
  silentActivate: number;
  boardOpportunities: number;
  byStage: {key: CrmBoardColumnKey; label: string; tone: CrmTagTone; count: number}[];
  byVolume: {tagId: string; label: string; tone: CrmTagTone; count: number}[];
  byPopularTag: {tagId: string; label: string; dimension: CrmTagDimension; tone: CrmTagTone; count: number}[];
  byOwner: {label: string; count: number; mustReply: number}[];
  owners: string[];
};

export function computeSnapshotDashboard(snapshot: CrmSnapshot): CrmSnapshotDashboard {
  let totalActive = 0;
  let archived = 0;
  let disabled = 0;
  let mustReply = 0;
  let dueFollowup = 0;
  let tierA = 0;
  let silentActivate = 0;

  const activeIds = new Set<string>();
  const tagsMap = confirmedTagsByCustomer(snapshot);
  const volumeMap = new Map<string, {tagId: string; label: string; tone: CrmTagTone; count: number}>();
  const popularTagMap = new Map<string, {tagId: string; label: string; dimension: CrmTagDimension; tone: CrmTagTone; count: number}>();
  const ownerMap = new Map<string, {count: number; mustReply: number}>();
  const allOwners = new Set<string>();

  for (const profile of snapshot.profiles) {
    for (const o of splitOwnerNames(profile.owner)) allOwners.add(o);
    if (profile.disabled) {
      disabled++;
      continue;
    }
    if (profile.archivedAt) {
      archived++;
      continue;
    }
    totalActive++;
    activeIds.add(profile.customerId);

    const signals = snapshot.signalsByCustomer[profile.customerId];
    const must = recentReply(signals);
    if (must) mustReply++;
    if (signals?.dueFollowup) dueFollowup++;
    if (profile.tier === 'A') tierA++;
    if (isSilentCustomer(profile, signals)) silentActivate++;

    const customerTags = tagsMap.get(profile.customerId) ?? [];
    const vol = volumeTagForCustomer(customerTags, snapshot.catalog);
    const volBucket = volumeMap.get(vol.id);
    if (volBucket) volBucket.count++;
    else volumeMap.set(vol.id, {tagId: vol.id, label: vol.label, tone: vol.tone, count: 1});

    for (const tag of customerTags) {
      if (tag.dimension !== 'interest' && tag.dimension !== 'concern') continue;
      const bucket = popularTagMap.get(tag.id);
      if (bucket) bucket.count++;
      else popularTagMap.set(tag.id, {tagId: tag.id, label: tag.label, dimension: tag.dimension, tone: tag.tone, count: 1});
    }

    const owners = splitOwnerNames(profile.owner);
    const ownerKeys = owners.length ? owners : ['未分配'];
    for (const o of ownerKeys) {
      const cur = ownerMap.get(o) ?? {count: 0, mustReply: 0};
      cur.count++;
      if (must) cur.mustReply++;
      ownerMap.set(o, cur);
    }
  }

  const stageCounts = new Map<CrmBoardColumnKey, number>(CRM_BOARD_COLUMNS.map(c => [c.key, 0]));
  let boardOpportunities = 0;
  for (const opp of snapshot.opportunities) {
    if (!activeIds.has(opp.customerId)) continue;
    const col = opportunityBoardColumn(opp);
    if (!col) continue;
    boardOpportunities++;
    stageCounts.set(col, (stageCounts.get(col) ?? 0) + 1);
  }

  return {
    totalActive,
    archived,
    disabled,
    mustReply,
    dueFollowup,
    tierA,
    silentActivate,
    boardOpportunities,
    byStage: CRM_BOARD_COLUMNS.map(col => ({
      key: col.key,
      label: col.label,
      tone: col.tone,
      count: stageCounts.get(col.key) ?? 0,
    })),
    byVolume: [...volumeMap.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN')),
    byPopularTag: [...popularTagMap.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN')),
    byOwner: [...ownerMap.entries()]
      .map(([label, v]) => ({label, count: v.count, mustReply: v.mustReply}))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN')),
    owners: [...allOwners].sort((a, b) => a.localeCompare(b, 'zh-CN')),
  };
}

const MODERN_STAGE_KEYS = new Set<string>([...CRM_OPPORTUNITY_STAGES, 'won']);

/**
 * Parses both modern PR 3 drilldown URLs (stage=S1..S5|won, status=..., tag=...)
 * and legacy CRM URLs via parseLegacyCrmUrlParams. Unknown or contradictory
 * parameters return `{noMatch: true}` rather than broadening silently.
 */
export function parseCrmUrlParams(
  params: URLSearchParams | string,
  catalog: readonly CrmTagDefinition[],
): CrmQueryFilter {
  const search = typeof params === 'string'
    ? new URLSearchParams(params.split('#')[0].replace(/^(?:https?:\/\/[^/?#]+)?\/customers(?=\?|$)/, ''))
    : params;

  const enabledById = new Map(catalog.filter(t => !t.disabled).map(t => [t.id, t]));
  const legacyParams = new URLSearchParams();
  const seen = new Set<string>();
  const extraTagIds: string[] = [];
  let modernStage: CrmBoardColumnKey | undefined;
  let explicitStatus: CrmOpportunityStatus | undefined;

  for (const [key, raw] of search) {
    const value = raw.trim();
    if (key === 'tag' || key === 'tagIds') {
      if (!value) continue;
      if (!enabledById.has(value)) return {noMatch: true};
      if (!extraTagIds.includes(value)) extraTagIds.push(value);
      continue;
    }
    if (seen.has(key)) return {noMatch: true};
    seen.add(key);

    if (key === 'status') {
      if (!value) continue;
      const found = CRM_OPPORTUNITY_STATUSES.find(s => s === value);
      if (!found) return {noMatch: true};
      explicitStatus = found;
      continue;
    }

    if (key === 'stage' && MODERN_STAGE_KEYS.has(value)) {
      modernStage = value as CrmBoardColumnKey;
      continue;
    }

    legacyParams.append(key, raw);
  }

  const parsed = parseLegacyCrmUrlParams(legacyParams, catalog);
  if (parsed.noMatch) return {noMatch: true};

  if (modernStage === 'won') {
    if (explicitStatus && explicitStatus !== 'won') return {noMatch: true};
    parsed.status = 'won';
  } else if (modernStage) {
    parsed.stage = modernStage;
    if (explicitStatus) parsed.status = explicitStatus;
    else parsed.status = 'open';
  } else if (explicitStatus) {
    if (parsed.status && parsed.status !== explicitStatus) return {noMatch: true};
    parsed.status = explicitStatus;
  }

  if (extraTagIds.length) {
    const merged = new Set(parsed.tagIds ?? []);
    for (const id of extraTagIds) merged.add(id);
    parsed.tagIds = [...merged];
  }

  // Contradiction checks:
  // 1) legacy tier=D combined with an active tier
  if (parsed.view === 'archived' && parsed.tier && CRM_ACTIVE_TIERS.includes(parsed.tier) && search.get('tier')?.trim() === 'D') {
    return {noMatch: true};
  }
  // 2) archived view combined with active-only quick filters or legacy silent queue
  if (
    parsed.view === 'archived'
    && ((parsed.filter && parsed.filter !== 'all') || parsed.legacySilentActivate || parsed.stageNeedsConfirm !== undefined)
  ) {
    return {noMatch: true};
  }

  return parsed;
}

export function opportunityMatchesFilter(opp: CrmOpportunity, filter: CrmQueryFilter): boolean {
  if (filter.stage && opp.stage !== filter.stage) return false;
  if (filter.status && opp.status !== filter.status) return false;
  return true;
}

export type FilterSnapshotOptions = {
  archived: boolean;
  onlyDisabled: boolean;
  filter: CrmQueryFilter;
  query: string;
  extraTextByCustomer?: ReadonlyMap<string, string>;
};

export function filterSnapshotData(snapshot: CrmSnapshot, opts: FilterSnapshotOptions): {
  profiles: CrmProfileRow[];
  opportunities: CrmOpportunity[];
} {
  const {archived, onlyDisabled, filter, query, extraTextByCustomer} = opts;
  if (filter.noMatch) return {profiles: [], opportunities: []};

  const quick = filter.filter ?? 'all';
  if (archived && (quick !== 'all' || filter.legacySilentActivate || filter.stageNeedsConfirm !== undefined)) {
    return {profiles: [], opportunities: []};
  }

  const q = query.trim().toLowerCase();
  const tagsMap = confirmedTagsByCustomer(snapshot);
  const catalogById = new Map(snapshot.catalog.map(t => [t.id, t]));
  const oppsByCustomer = new Map<string, CrmOpportunity[]>();
  for (const opp of snapshot.opportunities) {
    const list = oppsByCustomer.get(opp.customerId) ?? [];
    list.push(opp);
    oppsByCustomer.set(opp.customerId, list);
  }

  const matchedProfiles: CrmProfileRow[] = [];
  const matchedCustomerIds = new Set<string>();

  for (const profile of snapshot.profiles) {
    if (onlyDisabled) {
      if (!profile.disabled) continue;
    } else {
      if (profile.disabled) continue;
      if (Boolean(profile.archivedAt) !== archived) continue;
      if (!archived) {
        const signals = snapshot.signalsByCustomer[profile.customerId];
        if (quick === 'must_reply' && !recentReply(signals)) continue;
        if (quick === 'due_followup' && !signals?.dueFollowup) continue;
        if (quick === 'tier_a' && profile.tier !== 'A') continue;
        if (quick === 'silent_activate' && !isSilentCustomer(profile, signals)) continue;
        if (filter.legacySilentActivate !== undefined && profile.legacySilentActivate !== filter.legacySilentActivate) continue;
        if (filter.stageNeedsConfirm !== undefined && profile.stageNeedsConfirm !== filter.stageNeedsConfirm) continue;
      }

      if (filter.tier && profile.tier !== filter.tier) continue;

      const opps = oppsByCustomer.get(profile.customerId) ?? [];
      if ((filter.stage || filter.status) && !opps.some(o => opportunityMatchesFilter(o, filter))) continue;

      if (filter.tagIds?.length) {
        const customerTags = tagsMap.get(profile.customerId) ?? [];
        const tagIdSet = new Set(customerTags.map(t => t.id));
        const effectiveVolumeId = volumeTagForCustomer(customerTags, snapshot.catalog).id;
        const allMatch = filter.tagIds.every(reqId => {
          const def = catalogById.get(reqId);
          if (def?.dimension === 'volume') return effectiveVolumeId === reqId;
          return tagIdSet.has(reqId);
        });
        if (!allMatch) continue;
      }
    }

    if (filter.owner) {
      const owners = splitOwnerNames(profile.owner);
      if (filter.owner === '未分配') {
        if (owners.length > 0) continue;
      } else if (!owners.includes(filter.owner)) {
        continue;
      }
    }

    if (q) {
      const customerTags = tagsMap.get(profile.customerId) ?? [];
      const opps = oppsByCustomer.get(profile.customerId) ?? [];
      const haystack = [
        profile.name,
        profile.owner,
        profile.cityPort,
        profile.needs,
        profile.latestSummary,
        profile.nextAction,
        ...customerTags.map(t => t.label),
        ...opps.map(o => o.title),
        extraTextByCustomer?.get(profile.customerId),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) continue;
    }

    matchedProfiles.push(profile);
    matchedCustomerIds.add(profile.customerId);
  }

  const matchedOpportunities = snapshot.opportunities.filter(opp => {
    if (!matchedCustomerIds.has(opp.customerId)) return false;
    if (!onlyDisabled && (filter.stage || filter.status)) {
      return opportunityMatchesFilter(opp, filter);
    }
    return true;
  });

  return {profiles: matchedProfiles, opportunities: matchedOpportunities};
}

export function formatCrmTime(iso: string | null | undefined): string {
  if (!iso) return '时间待补';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  const d = new Date(parsed);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function suggestStageForAction(action: string): CrmBoardColumnKey | '' {
  if (action === '发送报价') return 'S3';
  if (action === '核对运费/条款') return 'S4';
  if (action === '视频看仓/促单') return 'S5';
  if (action === '确认订单') return 'won';
  return '';
}

export function customerSignalBadge(
  profile: Pick<CrmProfile, 'legacySilentActivate'>,
  signals?: CrmCustomerSignals,
): {label: string; tone: CrmTagTone; title?: string} {
  if (signals?.mustReply && !recentReply(signals)) {
    return {label: `沉默 ${signals.silentDays} 天 · 待跟进`, tone: 'slate'};
  }
  if (signals?.mustReply) {
    const label = signals.mustReplyThreadCount > 1 ? `必回 · ${signals.mustReplyThreadCount}` : '必回';
    return {label, tone: 'rose', title: '客户刚发来消息，等待回复'};
  }
  if (signals?.dueFollowup) {
    return {label: '今日到期 / 超期', tone: 'amber', title: '已到计划跟进时间'};
  }
  if (typeof signals?.silentDays === 'number' && signals.silentDays >= 7) {
    return {label: `静默 ${signals.silentDays} 天`, tone: 'violet', title: `最近一次客户来信已过 ${signals.silentDays} 天`};
  }
  if (profile.legacySilentActivate) {
    return {label: '待激活', tone: 'violet', title: '历史沉默待激活客户'};
  }
  if (typeof signals?.silentDays === 'number' && signals.silentDays > 0) {
    return {label: `静默 ${signals.silentDays} 天`, tone: 'slate'};
  }
  return {label: '正常', tone: 'emerald'};
}
