/**
 * Pure zero-UI CRM dashboard metrics shared by frontend (`OverviewPage`, `crm-view-model`)
 * and server (`vela_overview_get`). Depends only on `src/crm-domain.ts`.
 */
import {
  filterConfirmedTagLinks,
  type CrmOpportunity,
  type CrmOpportunityStage,
  type CrmProfile,
  type CrmTagDefinition,
  type CrmTagDimension,
  type CrmTagLink,
  type CrmTagTone,
} from './crm-domain.ts';

export type CrmBoardColumnKey = CrmOpportunityStage | 'won';

export const CRM_BOARD_COLUMNS: readonly {
  key: CrmBoardColumnKey;
  label: string;
  shortLabel: string;
  tone: CrmTagTone;
}[] = [
  { key: 'S1', label: 'S1 线索', shortLabel: 'S1 线索', tone: 'sky' },
  { key: 'S2', label: 'S2 需求已核实', shortLabel: 'S2 需求核实', tone: 'indigo' },
  { key: 'S3', label: 'S3 方案已发', shortLabel: 'S3 方案已发', tone: 'amber' },
  { key: 'S4', label: 'S4 商务谈判', shortLabel: 'S4 商务谈判', tone: 'orange' },
  { key: 'S5', label: 'S5 待确认订单', shortLabel: 'S5 待确认', tone: 'rose' },
  { key: 'won', label: '已成交', shortLabel: '已成交', tone: 'emerald' },
];

export type CrmDashboardSignals = {
  mustReply: boolean;
  silentDays: number | null;
  dueFollowup: boolean;
};

export type CrmDashboardSnapshotInput = {
  profiles: readonly (CrmProfile & { name?: string; disabled: boolean })[];
  opportunities: readonly CrmOpportunity[];
  catalog: readonly CrmTagDefinition[];
  tagLinks: readonly CrmTagLink[];
  signalsByCustomer: Record<string, CrmDashboardSignals | undefined>;
};

export type CrmSnapshotDashboard = {
  totalActive: number;
  archived: number;
  disabled: number;
  mustReply: number;
  dueFollowup: number;
  tierA: number;
  silentActivate: number;
  boardOpportunities: number;
  byStage: { key: CrmBoardColumnKey; label: string; tone: CrmTagTone; count: number }[];
  byVolume: { tagId: string; label: string; tone: CrmTagTone; count: number }[];
  byPopularTag: { tagId: string; label: string; dimension: CrmTagDimension; tone: CrmTagTone; count: number }[];
  byOwner: { label: string; count: number; mustReply: number }[];
  owners: string[];
};

export function splitOwnerNames(owner?: string): string[] {
  return String(owner ?? '')
    .split(/[,，]/)
    .map(s => s.trim())
    .filter(Boolean);
}

export function isRecentReplySignal(signals?: Pick<CrmDashboardSignals, 'mustReply' | 'silentDays'>): boolean {
  return Boolean(signals?.mustReply && (signals.silentDays === null || signals.silentDays <= 7));
}

export function isSilentCustomer(
  profile: Pick<CrmProfile, 'legacySilentActivate'>,
  signals?: Pick<CrmDashboardSignals, 'silentDays'>,
): boolean {
  const days = signals?.silentDays;
  return (typeof days === 'number' && days >= 7) || Boolean(profile.legacySilentActivate);
}

export function opportunityBoardColumn(opp: Pick<CrmOpportunity, 'stage' | 'status'>): CrmBoardColumnKey | null {
  if (opp.status === 'won') return 'won';
  if (opp.status === 'open') return opp.stage;
  return null;
}

export function confirmedTagsByCustomer(
  snapshot: Pick<CrmDashboardSnapshotInput, 'catalog' | 'tagLinks' | 'opportunities'>,
) {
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

export function findUnclassifiedVolumeTag(catalog: readonly CrmTagDefinition[]): CrmTagDefinition {
  return catalog.find(t => t.id === 'volume:unclassified' && !t.disabled)
    ?? catalog.find(t => t.dimension === 'volume' && t.label === '未分级' && !t.disabled)
    ?? { id: 'volume:unclassified', dimension: 'volume', label: '未分级', aliases: [], tone: 'slate', system: true, disabled: false };
}

export function volumeTagForCustomer(
  customerTags: readonly CrmTagDefinition[],
  catalog: readonly CrmTagDefinition[],
): CrmTagDefinition {
  return customerTags.find(t => t.dimension === 'volume' && !t.disabled) ?? findUnclassifiedVolumeTag(catalog);
}

export function computeSnapshotDashboard(snapshot: CrmDashboardSnapshotInput): CrmSnapshotDashboard {
  let totalActive = 0;
  let archived = 0;
  let disabled = 0;
  let mustReply = 0;
  let dueFollowup = 0;
  let tierA = 0;
  let silentActivate = 0;

  const activeIds = new Set<string>();
  const tagsMap = confirmedTagsByCustomer(snapshot);
  const volumeMap = new Map<string, { tagId: string; label: string; tone: CrmTagTone; count: number }>();
  const popularTagMap = new Map<string, { tagId: string; label: string; dimension: CrmTagDimension; tone: CrmTagTone; count: number }>();
  const ownerMap = new Map<string, { count: number; mustReply: number }>();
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
    const must = isRecentReplySignal(signals);
    if (must) mustReply++;
    if (signals?.dueFollowup) dueFollowup++;
    if (profile.tier === 'A') tierA++;
    if (isSilentCustomer(profile, signals)) silentActivate++;

    const customerTags = tagsMap.get(profile.customerId) ?? [];
    const vol = volumeTagForCustomer(customerTags, snapshot.catalog);
    const volBucket = volumeMap.get(vol.id);
    if (volBucket) volBucket.count++;
    else volumeMap.set(vol.id, { tagId: vol.id, label: vol.label, tone: vol.tone, count: 1 });

    for (const tag of customerTags) {
      if (tag.dimension !== 'interest' && tag.dimension !== 'concern') continue;
      const bucket = popularTagMap.get(tag.id);
      if (bucket) bucket.count++;
      else popularTagMap.set(tag.id, { tagId: tag.id, label: tag.label, dimension: tag.dimension, tone: tag.tone, count: 1 });
    }

    const owners = splitOwnerNames(profile.owner);
    const ownerKeys = owners.length ? owners : ['未分配'];
    for (const o of ownerKeys) {
      const cur = ownerMap.get(o) ?? { count: 0, mustReply: 0 };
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
      .map(([label, v]) => ({ label, count: v.count, mustReply: v.mustReply }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN')),
    owners: [...allOwners].sort((a, b) => a.localeCompare(b, 'zh-CN')),
  };
}
