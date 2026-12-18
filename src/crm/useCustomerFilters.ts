import {useMemo, useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {DEFAULT_CRM_TAG_CATALOG, type CrmOpportunity, type CrmQueryFilter, type CrmTagDefinition} from '../crm-domain.ts';
import type {Data} from '../domain.ts';
import type {CrmSnapshot} from '../shared/crm-client.ts';
import {
  applyBatchSelectionLimit, computeSnapshotDashboard, confirmedTagsByCustomer, CRM_BATCH_LIMIT,
  filterSnapshotData, parseCrmUrlParams, primaryOpportunityOf,
  type CrmDisplayMode, type CrmProfileRow, type CrmQuickFilter, type CrmSnapshotDashboard,
} from '../shared/crm-view-model.ts';
import {guardCrmNotify} from '../shared/presentation-state.ts';
import {useStore} from '../shared/store-context.ts';
import {summarizeCustomers} from './customer-views.ts';

export const modes = [
  ['list', '清单筛选'],
  ['kanban', '商机看板'],
  ['logs', '跟进日志'],
  ['archived', '已归档'],
] as const satisfies readonly [CrmDisplayMode, string][];

export const priorities = [
  ['all', '全部活跃', 'totalActive'],
  ['must_reply', '客户刚回 · 必回', 'mustReply'],
  ['due_followup', '今日到期 / 超期', 'dueFollowup'],
  ['tier_a', 'A 档重点', 'tierA'],
  ['silent_activate', '静默 ≥7 天', 'silentActivate'],
] as const satisfies readonly [CrmQuickFilter, string, keyof Pick<CrmSnapshotDashboard, 'totalActive' | 'mustReply' | 'dueFollowup' | 'tierA' | 'silentActivate'>][];

const EMPTY_DASHBOARD: CrmSnapshotDashboard = {
  totalActive: 0,
  archived: 0,
  disabled: 0,
  mustReply: 0,
  dueFollowup: 0,
  tierA: 0,
  silentActivate: 0,
  boardOpportunities: 0,
  byStage: [
    {key: 'S1', label: 'S1 线索', tone: 'sky', count: 0},
    {key: 'S2', label: 'S2 需求已核实', tone: 'indigo', count: 0},
    {key: 'S3', label: 'S3 方案已发', tone: 'amber', count: 0},
    {key: 'S4', label: 'S4 商务谈判', tone: 'orange', count: 0},
    {key: 'S5', label: 'S5 待确认订单', tone: 'rose', count: 0},
    {key: 'won', label: '已成交', tone: 'emerald', count: 0},
  ],
  byVolume: [],
  byPopularTag: [],
  byOwner: [],
  owners: [],
};

export type DrillKey = 'owner' | 'tier' | 'stage' | 'status' | 'volume' | 'brand';

export type CustomerFilters = ReturnType<typeof useCustomerFilters>;

export function useCustomerFilters(data: Data, snapshot: CrmSnapshot | null) {
  const {notify: rawNotify} = useStore();
  const notify = guardCrmNotify(rawNotify);
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [showDisabledOnly, setShowDisabledOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [selectedOppIds, setSelectedOppIds] = useState<Record<string, boolean>>({});

  const catalog = snapshot?.catalog ?? DEFAULT_CRM_TAG_CATALOG;
  const parsed: CrmQueryFilter = useMemo(() => parseCrmUrlParams(params, catalog), [params, catalog]);

  const rawView = params.get('view');
  const displayMode: CrmDisplayMode = parsed.view
    ?? modes.find(([key]) => key === rawView)?.[0]
    ?? 'list';
  const quickFilter: CrmQuickFilter = parsed.filter ?? 'all';
  const owner = parsed.owner ?? '';
  const tier = parsed.tier ?? '';
  const stage = parsed.stage;
  const status = parsed.status;
  const activeTagIds = parsed.tagIds ?? [];
  const noMatch = Boolean(parsed.noMatch);

  const stats = useMemo(
    () => (snapshot ? computeSnapshotDashboard(snapshot) : EMPTY_DASHBOARD),
    [snapshot],
  );

  const tagsByCustomer = useMemo(
    () => (snapshot ? confirmedTagsByCustomer(snapshot) : new Map<string, CrmTagDefinition[]>()),
    [snapshot],
  );

  const oppsByCustomer = useMemo(() => {
    const map = new Map<string, CrmOpportunity[]>();
    for (const opp of snapshot?.opportunities ?? []) {
      const list = map.get(opp.customerId) ?? [];
      list.push(opp);
      map.set(opp.customerId, list);
    }
    return map;
  }, [snapshot]);

  const primaryOppByCustomer = useMemo(() => {
    const map = new Map<string, CrmOpportunity>();
    for (const [customerId, list] of oppsByCustomer) {
      const primary = primaryOpportunityOf(list, customerId);
      if (primary) map.set(customerId, primary);
    }
    return map;
  }, [oppsByCustomer]);

  const extraTextByCustomer = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of data.customers ?? []) {
      map.set(c.id, [c.contact, c.phone, c.address, c.email].filter(Boolean).join(' '));
    }
    return map;
  }, [data.customers]);

  const summaryMap = useMemo(() => new Map(summarizeCustomers(data).map(s => [s.customer.id, s])), [data]);

  const filtered = useMemo(() => {
    if (!snapshot) return {profiles: [] as CrmProfileRow[], opportunities: [] as CrmOpportunity[]};
    return filterSnapshotData(snapshot, {
      archived: displayMode === 'archived',
      onlyDisabled: displayMode === 'list' && showDisabledOnly,
      filter: parsed,
      query,
      extraTextByCustomer,
    });
  }, [snapshot, displayMode, showDisabledOnly, parsed, query, extraTextByCustomer]);

  const visibleProfiles = filtered.profiles;
  const visibleOpportunities = filtered.opportunities;

  const matchedOppsByCustomer = useMemo(() => {
    const map = new Map<string, CrmOpportunity[]>();
    for (const opp of visibleOpportunities) {
      const list = map.get(opp.customerId) ?? [];
      list.push(opp);
      map.set(opp.customerId, list);
    }
    return map;
  }, [visibleOpportunities]);

  const pickedIds = useMemo(
    () => visibleProfiles.filter(p => selectedIds[p.customerId]).map(p => p.customerId),
    [visibleProfiles, selectedIds],
  );
  const pickedOpps = useMemo(
    () => visibleOpportunities.filter(o => selectedOppIds[o.id]),
    [visibleOpportunities, selectedOppIds],
  );
  const pickedOppIds = useMemo(() => pickedOpps.map(o => o.id), [pickedOpps]);

  const hasActiveCustomerFilter = Boolean(
    noMatch
    || quickFilter !== 'all'
    || owner
    || tier
    || stage
    || status
    || activeTagIds.length > 0
    || parsed.legacySilentActivate
    || parsed.stageNeedsConfirm !== undefined
    || query.trim()
    || showDisabledOnly,
  );

  function changeDrillFilter(key: DrillKey, value = '') {
    const next = new URLSearchParams(params);
    if (key === 'stage') {
      next.delete('stage');
      if (!value) next.delete('status');
    }
    if (key === 'status' && !value) {
      next.delete('status');
      if (next.get('stage') === 'won') next.delete('stage');
    }
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, {replace: true});
  }

  function addTagFilter(tagId: string) {
    if (!tagId) return;
    const next = new URLSearchParams(params);
    const existing = next.getAll('tag');
    if (!existing.includes(tagId)) next.append('tag', tagId);
    setParams(next, {replace: true});
  }

  function removeTagFilter(tagId: string) {
    const next = new URLSearchParams(params);
    const kept = next.getAll('tag').filter(id => id !== tagId);
    next.delete('tag');
    for (const id of kept) next.append('tag', id);
    const keptLegacyIds = next.getAll('tagIds').filter(id => id !== tagId);
    next.delete('tagIds');
    for (const id of keptLegacyIds) next.append('tagIds', id);
    const def = catalog.find(t => t.id === tagId);
    if (def?.dimension === 'interest' && next.has('brand')) next.delete('brand');
    if (def?.dimension === 'volume' && next.has('volume')) next.delete('volume');
    setParams(next, {replace: true});
  }

  function changeMode(mode: CrmDisplayMode, filter = quickFilter, disabled = false) {
    setShowDisabledOnly(disabled);
    setSelectedIds({});
    setSelectedOppIds({});
    const next = new URLSearchParams(params);
    if (mode !== 'archived' && next.get('tier') === 'D') next.delete('tier');
    next.set('view', mode);
    if (mode === 'archived') {
      // Remove active-pool-only quick filters and stage filters when explicitly switching to archived tab
      next.delete('filter');
      next.delete('stage');
      next.delete('status');
    } else if (filter === 'all') {
      next.delete('filter');
    } else {
      next.set('filter', filter);
    }
    setParams(next, {replace: true});
  }

  function resetAllFilters() {
    setQuery('');
    setShowDisabledOnly(false);
    setSelectedIds({});
    setSelectedOppIds({});
    setParams(displayMode === 'list' ? {} : {view: displayMode}, {replace: true});
  }

  function clearUrlParams() {
    setQuery('');
    setShowDisabledOnly(false);
    setSelectedIds({});
    setSelectedOppIds({});
    setParams({}, {replace: true});
  }

  function toggleSelection(ids: readonly string[], replaceAll = false) {
    const res = applyBatchSelectionLimit(selectedIds, ids, replaceAll, CRM_BATCH_LIMIT);
    setSelectedIds(res.next);
    if (res.truncated) {
      notify({text: `单次批量操作最多支持 ${CRM_BATCH_LIMIT} 项，已选中前 ${CRM_BATCH_LIMIT} 项`, kind: 'info'});
    }
  }

  function toggleOppSelection(oppIds: readonly string[], replaceAll = false) {
    const res = applyBatchSelectionLimit(selectedOppIds, oppIds, replaceAll, CRM_BATCH_LIMIT);
    setSelectedOppIds(res.next);
    if (res.truncated) {
      notify({text: `单次批量操作最多支持 ${CRM_BATCH_LIMIT} 项，已选中前 ${CRM_BATCH_LIMIT} 项`, kind: 'info'});
    }
  }

  function clearSelection() {
    setSelectedIds({});
    setSelectedOppIds({});
  }

  return {
    stats,
    owners: stats.owners,
    catalog,
    tagsByCustomer,
    oppsByCustomer,
    primaryOppByCustomer,
    matchedOppsByCustomer,
    summaryMap,
    disabledCount: stats.disabled,
    displayMode,
    quickFilter,
    owner,
    tier,
    stage,
    status,
    activeTagIds,
    parsed,
    noMatch,
    hasActiveCustomerFilter,
    query,
    setQuery,
    showDisabledOnly,
    changeMode,
    changeDrillFilter,
    addTagFilter,
    removeTagFilter,
    resetAllFilters,
    clearUrlParams,
    visibleProfiles,
    visibleOpportunities,
    pickedIds,
    selectedIds,
    toggleSelection,
    pickedOpps,
    pickedOppIds,
    selectedOppIds,
    toggleOppSelection,
    clearSelection,
  };
}
