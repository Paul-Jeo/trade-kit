import {useMemo, useState} from 'react';
import {MagnifyingGlass, X} from '@phosphor-icons/react';
import {
  CRM_ACTIVE_TIERS, CRM_STAGE_LABELS, type CrmActiveTier, type CrmTagDimension,
} from '../crm-domain';
import {
  CRM_ACTIVE_TIER_LABELS, CRM_BATCH_LIMIT, CRM_BOARD_COLUMNS, CRM_STAGE_TONES, CRM_STATUS_LABELS,
  CRM_TAG_DIMENSION_LABELS, type CrmBoardColumnKey,
} from '../shared/crm-view-model';
import {Btn} from '../shared/ui';
import type {CustomerActions} from './useCustomerActions';
import {modes, priorities, type CustomerFilters} from './useCustomerFilters';

const FILTERABLE_TAG_DIMENSIONS: readonly CrmTagDimension[] = [
  'interest', 'concern', 'role', 'channel', 'volume', 'first_source', 'custom',
];

export function CustomerToolbar({
  filters,
  actions,
  showMigrationHint,
  migrating,
  onRunMigration,
}: {
  filters: CustomerFilters;
  actions: Pick<CustomerActions, 'applyBatchStage' | 'applyBatchTier' | 'applyBatchArchive' |
    'resolveCustomerReplies' | 'pendingReplyIds' | 'resolvingIds'>;
  showMigrationHint: boolean;
  migrating: boolean;
  onRunMigration: () => void;
}) {
  const {
    displayMode, quickFilter, owner, tier, stage, status, activeTagIds, parsed, noMatch,
    query, setQuery, showDisabledOnly, stats, disabledCount, owners, catalog,
    pickedIds, pickedOppIds,
    changeDrillFilter, addTagFilter, removeTagFilter, resetAllFilters, changeMode, clearSelection,
  } = filters;
  const {applyBatchStage, applyBatchTier, applyBatchArchive} = actions;
  const {resolveCustomerReplies, pendingReplyIds, resolvingIds} = actions;
  const [batchStage, setBatchStage] = useState<CrmBoardColumnKey>('S3');
  const [batchTier, setBatchTier] = useState<CrmActiveTier>('A');

  const counts = {
    list: stats.totalActive,
    kanban: stats.boardOpportunities,
    logs: null,
    archived: stats.archived,
  };
  const activeView = displayMode === 'list' || displayMode === 'kanban';
  const batchCount = displayMode === 'kanban' ? pickedOppIds.length : pickedIds.length;
  const batchUnit = displayMode === 'kanban' ? '个商机' : '位客户';
  const catalogById = useMemo(() => new Map(catalog.map(t => [t.id, t])), [catalog]);
  const enabledTagsByDim = useMemo(() => {
    return FILTERABLE_TAG_DIMENSIONS
      .map(dim => ({
        dim,
        label: CRM_TAG_DIMENSION_LABELS[dim],
        tags: catalog.filter(t => !t.disabled && t.dimension === dim),
      }))
      .filter(g => g.tags.length > 0);
  }, [catalog]);

  const hasDrillPills = Boolean(
    noMatch || stage || status || activeTagIds.length > 0 || parsed.legacySilentActivate,
  );

  return (
    <>
      {showMigrationHint && (
        <div className="crm-migrate-bar" role="status">
          <span>检测到旧版客户资料尚未完成独立迁移校验，点击即可无损迁移（不影响原有单证）。</span>
          <Btn disabled={migrating} onClick={onRunMigration}>
            {migrating ? '迁移中…' : '立即迁移'}
          </Btn>
        </div>
      )}

      <div className="crm-toolbar">
        <div className="cust-view-bar" role="tablist" aria-label="客户管理视图">
          {modes.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={displayMode === key}
              className={displayMode === key ? 'is-active' : ''}
              onClick={() => changeMode(key)}
            >
              {label} {counts[key] !== null && <span className="cust-tab-count">{counts[key]}</span>}
            </button>
          ))}
        </div>

        <div className="crm-filter-controls">
          <select aria-label="按跟进人筛选" value={owner} onChange={e => changeDrillFilter('owner', e.target.value)}>
            <option value="">全部跟进人</option>
            {owners.map(o => <option key={o} value={o}>{o}</option>)}
            <option value="未分配">未分配</option>
          </select>
          <select aria-label="按档位筛选" value={tier} onChange={e => changeDrillFilter('tier', e.target.value)}>
            <option value="">全部档位</option>
            <option value="A">A 档重点</option>
            <option value="B">B 档中档</option>
            <option value="C">C 档培育</option>
          </select>
          <select
            aria-label="按标签筛选"
            value=""
            onChange={e => {
              if (e.target.value) addTagFilter(e.target.value);
            }}
          >
            <option value="">按标签筛选…</option>
            {enabledTagsByDim.map(group => (
              <optgroup key={group.dim} label={group.label}>
                {group.tags.map(tag => (
                  <option key={tag.id} value={tag.id} disabled={activeTagIds.includes(tag.id)}>
                    {tag.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <label className="crm-search-box">
            <MagnifyingGlass size={15} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="搜客户、城市、标签、需求…"
              aria-label="搜索客户"
            />
            {query && (
              <button
                type="button"
                className="crm-search-clear"
                aria-label="清除搜索"
                title="清除搜索"
                onClick={() => setQuery('')}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </label>
        </div>
      </div>

      {activeView && (
        <div className="crm-quick-bar" role="group" aria-label="跟进优先级快筛">
          {priorities.map(([key, label, metric]) => (
            <button
              key={key}
              type="button"
              className={`crm-chip${!showDisabledOnly && quickFilter === key ? ' is-active' : ''}${key === 'must_reply' && stats[metric] > 0 ? ' is-urgent' : ''}`}
              aria-pressed={!showDisabledOnly && quickFilter === key}
              onClick={() => changeMode(displayMode, key)}
            >
              <span>{label}</span>
              <span className="crm-chip-cnt">{stats[metric]}</span>
            </button>
          ))}
          {(disabledCount > 0 || showDisabledOnly) && (
            <button
              key="disabled"
              type="button"
              className={`crm-chip${showDisabledOnly ? ' is-active' : ''}`}
              aria-pressed={showDisabledOnly}
              onClick={() => changeMode('list', quickFilter, !showDisabledOnly)}
            >
              <span>已停用</span>
              <span className="crm-chip-cnt">{disabledCount}</span>
            </button>
          )}
        </div>
      )}

      {hasDrillPills && (
        <div className="crm-active-filters" role="region" aria-label="当前生效的筛选条件">
          <span className="crm-active-label">当前筛选：</span>
          {noMatch && (
            <span className="crm-pill is-rose">筛选条件无效或包含冲突参数</span>
          )}
          {stage && (
            <button
              type="button"
              className={`crm-pill is-${CRM_STAGE_TONES[stage]} crm-pill-removable`}
              onClick={() => changeDrillFilter('stage')}
            >
              <span>阶段：{stage} {CRM_STAGE_LABELS[stage]}</span>
              <X size={12} aria-hidden="true" />
            </button>
          )}
          {status && (status !== 'open' || !stage) && (
            <button
              type="button"
              className={`crm-pill is-${status === 'won' ? 'emerald' : status === 'lost' ? 'rose' : 'slate'} crm-pill-removable`}
              onClick={() => changeDrillFilter('status')}
            >
              <span>状态：{CRM_STATUS_LABELS[status]}</span>
              <X size={12} aria-hidden="true" />
            </button>
          )}
          {parsed.legacySilentActivate && (
            <button
              type="button"
              className="crm-pill is-violet crm-pill-removable"
              onClick={resetAllFilters}
            >
              <span>历史沉默待激活</span>
              <X size={12} aria-hidden="true" />
            </button>
          )}
          {activeTagIds.map(tagId => {
            const def = catalogById.get(tagId);
            const tone = def?.tone ?? 'slate';
            const dimLabel = def ? CRM_TAG_DIMENSION_LABELS[def.dimension] : '标签';
            return (
              <button
                key={tagId}
                type="button"
                className={`crm-pill is-${tone} crm-pill-removable`}
                onClick={() => removeTagFilter(tagId)}
              >
                <span>{dimLabel}：{def?.label ?? tagId}</span>
                <X size={12} aria-hidden="true" />
              </button>
            );
          })}
          <button type="button" className="btn quiet crm-op-btn" onClick={resetAllFilters}>清除筛选</button>
        </div>
      )}

      {activeView && batchCount > 0 && (
        <div className="crm-batch-bar" role="region" aria-label="批量操作">
          <span>
            已选 <strong className="crm-num">{batchCount}</strong> {batchUnit}
            {batchCount >= CRM_BATCH_LIMIT && `（单次上限 ${CRM_BATCH_LIMIT} 项）`}
          </span>
          <div className="crm-batch-actions">
            {pendingReplyIds.length > 0 && (
              <Btn disabled={resolvingIds.length > 0} onClick={() => void resolveCustomerReplies(pendingReplyIds)}>
                消除必回（{pendingReplyIds.length}）
              </Btn>
            )}
            <select aria-label="批量目标阶段" value={batchStage} onChange={e => setBatchStage(e.target.value as CrmBoardColumnKey)}>
              {CRM_BOARD_COLUMNS.map(col => <option key={col.key} value={col.key}>{col.label}</option>)}
            </select>
            <Btn onClick={() => void applyBatchStage(batchStage)}>批量移阶段</Btn>
            <select aria-label="批量目标档位" value={batchTier} onChange={e => setBatchTier(e.target.value as CrmActiveTier)}>
              {CRM_ACTIVE_TIERS.map(t => <option key={t} value={t}>{CRM_ACTIVE_TIER_LABELS[t]}</option>)}
            </select>
            <Btn onClick={() => void applyBatchTier(batchTier)}>批量改档位</Btn>
            <Btn quiet onClick={() => void applyBatchArchive()}>批量归档</Btn>
            <Btn quiet onClick={clearSelection}>取消勾选</Btn>
          </div>
        </div>
      )}
    </>
  );
}
