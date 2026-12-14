import {useState} from 'react';
import {MagnifyingGlass, X} from '@phosphor-icons/react';
import {CRM_TIERS, type CrmStage, type CrmTier} from '../domain';
import {Btn} from '../ui';
import {CRM_STAGES, CRM_TIER_LABELS} from '../crm-model';
import {brandTone, stageTone, volumeTone} from '../crm-palette';
import type {FeishuWrites} from './useFeishuWrites';
import type {CustomerActions} from './useCustomerActions';
import {modes, priorities, type CustomerFilters} from './useCustomerFilters';

export function CustomerToolbar({filters, actions, sync, logCount}: {
  filters: CustomerFilters;
  actions: Pick<CustomerActions, 'applyBatchStage' | 'applyBatchTier'>;
  sync: Pick<FeishuWrites, 'pendingCustomerIds' | 'retryPendingFeishu'>;
  logCount: number;
}) {
  const {displayMode, quickFilter, owner, tier, stage, brand, volume, query, setQuery, showDisabledOnly,
    stats, disabledCount, owners, pickedIds, changeDrillFilter, resetAllFilters, changeMode, clearSelection} = filters;
  const {pendingCustomerIds, retryPendingFeishu} = sync;
  const {applyBatchStage, applyBatchTier} = actions;
  const [batchStage, setBatchStage] = useState<CrmStage>(CRM_STAGES[2]);
  const [batchTier, setBatchTier] = useState<CrmTier>('A');
  const counts = {list: stats.totalActive, kanban: null, logs: logCount, archived: stats.archived};
  const activeView = displayMode === 'list' || displayMode === 'kanban';

  return (
    <>
      <div className="crm-toolbar">
        <div className="cust-view-bar" role="tablist" aria-label="CRM 工作视图">
          {modes.map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={displayMode === key}
              className={displayMode === key ? 'is-active' : ''} onClick={() => changeMode(key)}>
              {label} {counts[key] !== null && <span className="cust-tab-count">{counts[key]}</span>}
            </button>
          ))}
        </div>

        {displayMode !== 'logs' && (
          <div className="crm-filter-controls">
            <select aria-label="按跟进人筛选" value={owner} onChange={e => changeDrillFilter('owner', e.target.value)}>
              <option value="">全部跟进人</option>
              {owners.map(o => <option key={o} value={o}>{o}</option>)}
              <option value="未分配">未分配</option>
            </select>
            {displayMode !== 'archived' && (
              <select aria-label="按档位筛选" value={tier} onChange={e => changeDrillFilter('tier', e.target.value)}>
                <option value="">全部档位</option>
                <option value="A">A 档重点</option>
                <option value="B">B 档中档</option>
                <option value="C">C 档培育</option>
              </select>
            )}
            <label className="crm-search-box">
              <MagnifyingGlass size={15} aria-hidden />
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="搜客户、城市、品牌、需求..."
                aria-label="搜索 CRM 客户"
              />
            </label>
          </div>
        )}
      </div>

      {activeView && (
        <div className="crm-quick-bar" role="group" aria-label="跟进优先级快筛">
          {priorities.map(([key, label, metric]) => (
            <button
              key={key}
              type="button"
              className={`crm-chip${!showDisabledOnly && quickFilter === key ? ' is-active' : ''}${key === 'must_reply' && stats[metric] > 0 ? ' is-urgent' : ''}`}
              aria-pressed={!showDisabledOnly && quickFilter === key}
              onClick={() => changeMode('list', key)}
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

      {(stage || brand || volume) && (
        <div className="crm-active-filters" role="region" aria-label="已生效的大看板下钻筛选">
          <span className="crm-active-label">当前下钻：</span>
          {([
            ['stage', '阶段', stage, stageTone(stage as CrmStage)],
            ['brand', '品牌', brand, brandTone(brand)],
            ['volume', '体量', volume, volumeTone(volume)],
          ] as const).map(([key, label, value, tone]) => value && (
            <button key={key} type="button" className={`crm-pill is-${tone} crm-pill-removable`} onClick={() => changeDrillFilter(key)}>
              <span>{label}：{value}</span>
              <X size={12} aria-hidden />
            </button>
          ))}
          <button type="button" className="btn quiet crm-op-btn" onClick={resetAllFilters}>清除筛选</button>
        </div>
      )}

      {pendingCustomerIds.size > 0 && (
        <div className="crm-pending-bar" role="status" aria-live="polite">
          <span>有 <strong>{pendingCustomerIds.size}</strong> 位客户的修改暂未回写飞书（含已归档客户），本地修改已保留</span>
          <Btn onClick={() => retryPendingFeishu()}>立即重试回写飞书</Btn>
        </div>
      )}

      {activeView && pickedIds.length > 0 && (
        <div className="crm-batch-bar" role="region" aria-label="批量操作">
          <span>已选 <strong>{pickedIds.length}</strong> 位客户</span>
          <div className="crm-batch-actions">
            <select aria-label="批量目标阶段" value={batchStage} onChange={e => setBatchStage(e.target.value as CrmStage)}>
              {CRM_STAGES.map(st => <option key={st} value={st}>{st}</option>)}
            </select>
            <Btn onClick={() => applyBatchStage(batchStage)}>批量移阶段</Btn>
            <select aria-label="批量目标档位" value={batchTier} onChange={e => setBatchTier(e.target.value as CrmTier)}>
              {CRM_TIERS.map(t => <option key={t} value={t}>{CRM_TIER_LABELS[t]}</option>)}
            </select>
            <Btn onClick={() => applyBatchTier(batchTier)}>批量改档位</Btn>
            <Btn quiet onClick={() => applyBatchTier('D')}>批量归档 D 档</Btn>
            <Btn quiet onClick={clearSelection}>取消勾选</Btn>
          </div>
        </div>
      )}
    </>
  );
}
