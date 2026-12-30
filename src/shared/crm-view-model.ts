import {
  CRM_ACTIVE_TIERS, CRM_OPPORTUNITY_STAGES, CRM_OPPORTUNITY_STATUSES, CRM_STAGE_LABELS,
  type CrmActiveTier, type CrmEvent, type CrmOpportunity, type CrmOpportunityStage,
  type CrmOpportunityStatus, type CrmProfile, type CrmQueryFilter, type CrmTagDefinition,
  type CrmTagDimension, type CrmTagTone,
} from '../crm-domain.ts';
import {normalizePhone} from '../chat-types.ts';
import type {Customer} from '../domain.ts';
import {parseLegacyCrmUrlParams} from '../crm-migration.ts';
import type {CrmCustomerSignals, CrmSnapshot} from './crm-client.ts';

import {
  CRM_BOARD_COLUMNS,
  CRM_TAG_TONES,
  computeSnapshotDashboard,
  confirmedTagsByCustomer,
  findUnclassifiedVolumeTag,
  isCrmTagTone,
  isRecentReplySignal as recentReply,
  isSilentCustomer,
  opportunityBoardColumn,
  resolveSemanticTagTone,
  splitOwnerNames,
  volumeTagForCustomer,
  type CrmBoardColumnKey,
  type CrmSnapshotDashboard,
  type SemanticTagToneInput,
} from '../crm-dashboard.ts';

export {
  CRM_BOARD_COLUMNS,
  CRM_TAG_TONES,
  computeSnapshotDashboard,
  confirmedTagsByCustomer,
  findUnclassifiedVolumeTag,
  isCrmTagTone,
  isSilentCustomer,
  opportunityBoardColumn,
  resolveSemanticTagTone,
  splitOwnerNames,
  volumeTagForCustomer,
  type CrmBoardColumnKey,
  type CrmSnapshotDashboard,
  type SemanticTagToneInput,
};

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
  S3: 'violet',
  S4: 'orange',
  S5: 'rose',
};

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
