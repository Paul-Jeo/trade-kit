import {useMemo, useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import type {Customer, Data} from '../domain.ts';
import {summarizeCustomers} from './customer-views.ts';
import {allCrmOwners, computeCrmDashboard, filterCrmCustomers, type CrmDisplayMode, type CrmQuickFilter} from './model.ts';

export const modes = [
  ['list', '清单筛选'], ['kanban', '7 阶段看板'], ['logs', '跟进日志'], ['archived', '已归档 D 档'],
] as const satisfies readonly [CrmDisplayMode, string][];
export const priorities = [
  ['all', '全部活跃', 'totalActive'],
  ['must_reply', '客户刚回 · 必回', 'mustReply'],
  ['due_followup', '超期 / 今日到期', 'dueFollowup'],
  ['tier_a', 'A 档重点', 'tierA'],
  ['silent_activate', '静默 ≥7 天待激活', 'silentActivate'],
] as const satisfies readonly [CrmQuickFilter, string, string][];

type Drill = 'owner' | 'tier' | 'stage' | 'brand' | 'volume';

export type CustomerFilters = ReturnType<typeof useCustomerFilters>;

export function useCustomerFilters(data: Data) {
  const customers = data.customers ?? [];
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [showDisabledOnly, setShowDisabledOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});

  const displayMode = modes.find(([key]) => key === params.get('view'))?.[0] ?? 'list';
  const quickFilter = priorities.find(([key]) => key === params.get('filter'))?.[0] ?? 'all';
  const drill = (key: Drill) => params.get(key) ?? '';
  const owner = drill('owner'), tier = drill('tier'), stage = drill('stage'), brand = drill('brand'), volume = drill('volume');
  const stats = useMemo(() => computeCrmDashboard(customers), [customers]);
  const disabledCount = useMemo(() => customers.filter(c => c.disabled).length, [customers]);
  const owners = useMemo(() => allCrmOwners(customers), [customers]);
  const summaryMap = useMemo(() => new Map(summarizeCustomers(data).map(s => [s.customer.id, s])), [data]);
  const visibleCustomers = useMemo(() => filterCrmCustomers(customers, {
    archived: displayMode === 'archived', onlyDisabled: displayMode === 'list' && showDisabledOnly,
    quickFilter, owner, tier, stage, brand, volume, query,
  }), [customers, displayMode, showDisabledOnly, quickFilter, owner, tier, stage, brand, volume, query]);
  const pickedIds = visibleCustomers.filter(c => selectedIds[c.id]).map(c => c.id);

  function changeDrillFilter(key: Drill, value = '') {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, {replace: true});
  }

  function changeMode(mode: CrmDisplayMode, filter = quickFilter, disabled = false) {
    setShowDisabledOnly(disabled);
    setSelectedIds({});
    const next = new URLSearchParams(params);
    next.set('view', mode);
    if (filter === 'all') next.delete('filter');
    else next.set('filter', filter);
    setParams(next, {replace: true});
  }

  function resetAllFilters() {
    setQuery('');
    setShowDisabledOnly(false);
    setParams({view: displayMode}, {replace: true});
  }

  function toggleSelection(group: readonly Customer[]) {
    setSelectedIds(prev => {
      const allPicked = group.every(c => prev[c.id]);
      if (group === visibleCustomers) return allPicked ? {} : Object.fromEntries(group.map(c => [c.id, true]));
      const next = {...prev};
      for (const c of group) {
        if (allPicked) delete next[c.id];
        else next[c.id] = true;
      }
      return next;
    });
  }

  return {
    stats, owners, summaryMap, disabledCount, displayMode, quickFilter, owner, tier, stage, brand, volume,
    query, setQuery, showDisabledOnly, changeMode, changeDrillFilter, resetAllFilters, visibleCustomers,
    pickedIds, selectedIds, toggleSelection, clearSelection: () => setSelectedIds({}),
  };
}
