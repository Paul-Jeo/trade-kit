import {useMemo, useState, type DragEvent} from 'react';
import {useNavigate} from 'react-router-dom';
import {Archive, PauseCircle, XCircle} from '@phosphor-icons/react';
import type {CrmOpportunity} from '../crm-domain';
import type {CrmSnapshot} from '../shared/crm-client';
import {
  CRM_ACTIVE_TIER_TONES, CRM_BOARD_COLUMNS, CRM_STATUS_LABELS, customerSignalBadge,
  opportunityBoardColumn, type CrmBoardColumnKey, type CrmProfileRow,
} from '../shared/crm-view-model';
import {usePresentationMode} from '../shared/presentation-mode';
import {Btn, Empty} from '../shared/ui';
import type {CustomerActions} from './useCustomerActions';
import type {CustomerDraft} from './useCustomerDraft';
import type {CustomerFilters} from './useCustomerFilters';

type DropZoneKey = CrmBoardColumnKey | 'archive' | 'paused' | 'lost';

export function CustomerBoard({
  filters,
  snapshot,
  actions,
  openDrawer,
}: {
  filters: CustomerFilters;
  snapshot: CrmSnapshot;
  actions: Pick<CustomerActions, 'moveOpportunityWithUndo' | 'archiveCustomerWithUndo'>;
  openDrawer: CustomerDraft['openDrawer'];
}) {
  const navigate = useNavigate();
  const {clientMode} = usePresentationMode();
  const {
    visibleProfiles, visibleOpportunities, oppsByCustomer, tagsByCustomer,
    selectedOppIds, toggleOppSelection, noMatch, resetAllFilters,
  } = filters;
  const {moveOpportunityWithUndo, archiveCustomerWithUndo} = actions;

  const [draggingOppId, setDraggingOppId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<DropZoneKey | null>(null);

  const profileById = useMemo(
    () => new Map<string, CrmProfileRow>(visibleProfiles.map(p => [p.customerId, p])),
    [visibleProfiles],
  );
  const oppById = useMemo(
    () => new Map<string, CrmOpportunity>(visibleOpportunities.map(o => [o.id, o])),
    [visibleOpportunities],
  );

  const offBoardOpps = useMemo(
    () => visibleOpportunities.filter(o => o.status === 'paused' || o.status === 'lost'),
    [visibleOpportunities],
  );

  function endDrag() {
    setDraggingOppId(null);
    setDragOver(null);
  }

  function dropZone(zone: DropZoneKey) {
    return {
      onDragOver(e: DragEvent) {
        if (!draggingOppId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDragOver(zone);
      },
      onDragLeave(e: DragEvent) {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOver === zone) setDragOver(null);
      },
      onDrop(e: DragEvent) {
        e.preventDefault();
        const droppedId = draggingOppId || e.dataTransfer.getData('text/plain');
        endDrag();
        const opp = oppById.get(droppedId);
        if (!opp) return;
        const profile = profileById.get(opp.customerId);
        if (!profile) return;
        if (zone === 'archive') void archiveCustomerWithUndo(profile);
        else void moveOpportunityWithUndo(opp, profile.name, zone);
      },
    };
  }

  if (noMatch) {
    return (
      <div className="crm-table-shell">
        <div className="ov-empty-wrap">
          <Empty title="筛选条件无效或没有匹配的商机">
            <Btn onClick={resetAllFilters}>重置筛选条件</Btn>
          </Empty>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="crm-kanban" role="region" aria-label="6 列可拖拽商机看板">
        {CRM_BOARD_COLUMNS.map(colDef => {
          const cards = visibleOpportunities.filter(o => opportunityBoardColumn(o) === colDef.key);
          const oppIdsInCol = cards.map(o => o.id);
          const pickedInCol = oppIdsInCol.filter(id => selectedOppIds[id]).length;
          const allColPicked = oppIdsInCol.length > 0 && pickedInCol === oppIdsInCol.length;
          const isOver = dragOver === colDef.key && Boolean(draggingOppId);

          return (
            <section
              className={`crm-kanban-col${isOver ? ' is-drop-over' : ''}`}
              key={colDef.key}
              aria-label={colDef.label}
              {...dropZone(colDef.key)}
            >
              <header className="crm-kanban-head">
                <div className="crm-kanban-head-left">
                  <i className={`crm-dot is-${colDef.tone}`} aria-hidden="true" />
                  <strong>{colDef.label}</strong>
                  <span className={`crm-pill-sm is-${colDef.tone} crm-num`}>{cards.length}</span>
                </div>
                {oppIdsInCol.length > 0 && (
                  <button
                    type="button"
                    className={`crm-col-select${allColPicked ? ' is-active' : ''}`}
                    aria-pressed={allColPicked}
                    onClick={() => toggleOppSelection(oppIdsInCol)}
                  >
                    {allColPicked ? `已选 ${pickedInCol}` : pickedInCol > 0 ? `${pickedInCol}/${oppIdsInCol.length}` : '全选'}
                  </button>
                )}
              </header>

              <div className="crm-kanban-list">
                {!cards.length ? (
                  <div className="crm-kanban-empty">{isOver ? '松手移入本列' : '暂无商机'}</div>
                ) : cards.map(opp => {
                  const profile = profileById.get(opp.customerId);
                  if (!profile) return null;
                  const signals = snapshot.signalsByCustomer[profile.customerId];
                  const signalBadge = customerSignalBadge(profile, signals);
                  const allTags = (tagsByCustomer.get(profile.customerId) ?? []).filter(t => t.dimension !== 'loss_reason');
                  const multiOpp = (oppsByCustomer.get(profile.customerId)?.length ?? 0) > 1;
                  const showOppTitle = multiOpp || (opp.title.trim() && opp.title.trim() !== profile.name.trim());
                  const picked = Boolean(selectedOppIds[opp.id]);
                  const isDragging = draggingOppId === opp.id;
                  const selectValue = opp.status === 'won' ? 'won' : opp.stage;

                  return (
                    <article
                      className={`crm-kcard${picked ? ' is-picked' : ''}${isDragging ? ' is-dragging' : ''}`}
                      key={opp.id}
                      draggable
                      onDragStart={e => {
                        setDraggingOppId(opp.id);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', opp.id);
                      }}
                      onDragEnd={endDrag}
                    >
                      <div className="crm-kcard-head-row">
                        <input
                          type="checkbox"
                          className="crm-kcard-check"
                          aria-label={showOppTitle ? `选择 ${profile.name} · ${opp.title}` : `选择 ${profile.name}`}
                          checked={picked}
                          onChange={() => toggleOppSelection([opp.id])}
                        />
                        <button type="button" className="crm-kcard-name-btn" onClick={() => void openDrawer(profile.customerId)}>
                          <strong>{profile.name}</strong>
                          {showOppTitle && <span className="crm-kcard-opp-title">{opp.title}</span>}
                        </button>
                        {profile.tier && (
                          <span className={`crm-pill-sm is-${CRM_ACTIVE_TIER_TONES[profile.tier]}`}>{profile.tier} 档</span>
                        )}
                      </div>

                      <button type="button" className="crm-kcard-body" onClick={() => void openDrawer(profile.customerId)}>
                        <div className="crm-pill-group">
                          {signalBadge.label !== '正常' && (
                            <span className={`crm-pill-sm is-${signalBadge.tone}`}>{signalBadge.label}</span>
                          )}
                          {allTags.slice(0, 3).map(tag => (
                            <span key={tag.id} className={`crm-pill-sm is-${tag.tone}`}>{tag.label}</span>
                          ))}
                          {allTags.length > 3 && <span className="crm-pill-sm is-slate">+{allTags.length - 3}</span>}
                        </div>
                        {!clientMode && profile.needs && <p className="crm-kcard-needs">{profile.needs}</p>}
                        <div className="crm-kcard-foot">
                          <span>{[profile.owner || '未分配', profile.cityPort].filter(Boolean).join(' · ')}</span>
                          {typeof signals?.silentDays === 'number' && (
                            <span className="crm-num">静默 {signals.silentDays} 天</span>
                          )}
                        </div>
                      </button>

                      <div className="crm-kcard-actions">
                        <select
                          aria-label={`修改 ${profile.name} 商机阶段`}
                          value={selectValue}
                          onChange={e => void moveOpportunityWithUndo(
                            opp,
                            profile.name,
                            e.target.value as CrmBoardColumnKey | 'paused' | 'lost',
                          )}
                        >
                          {CRM_BOARD_COLUMNS.map(c => <option key={c.key} value={c.key}>{c.shortLabel}</option>)}
                          <option value="paused">标记暂缓</option>
                          <option value="lost">标记输单</option>
                        </select>
                        <button
                          type="button"
                          className="btn quiet crm-op-btn"
                          onClick={() => navigate(`/orders/new?customerId=${encodeURIComponent(profile.customerId)}`)}
                        >
                          报价
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      {offBoardOpps.length > 0 && (
        <div className="crm-offboard-strip" role="region" aria-label="暂缓与输单商机">
          <span className="crm-offboard-label">
            其他状态商机（<strong className="crm-num">{offBoardOpps.length}</strong>）
          </span>
          <div className="crm-pill-group">
            {offBoardOpps.slice(0, 12).map(opp => {
              const profile = profileById.get(opp.customerId);
              if (!profile) return null;
              return (
                <button
                  key={opp.id}
                  type="button"
                  className={`crm-pill-sm is-${opp.status === 'lost' ? 'rose' : 'slate'} crm-pill-removable`}
                  onClick={() => void openDrawer(opp.customerId)}
                >
                  {profile.name} · {CRM_STATUS_LABELS[opp.status]}
                </button>
              );
            })}
            {offBoardOpps.length > 12 && (
              <span className="crm-pill-sm is-slate">+{offBoardOpps.length - 12}</span>
            )}
          </div>
        </div>
      )}

      <div
        className={`crm-board-dropbar${draggingOppId ? ' is-visible' : ''}`}
        role="region"
        aria-label="拖拽快捷操作区"
        aria-hidden={!draggingOppId}
      >
        <div
          className={`crm-drop-action${dragOver === 'paused' ? ' is-over is-warn' : ''}`}
          {...dropZone('paused')}
        >
          <PauseCircle size={16} aria-hidden="true" />
          <span>{dragOver === 'paused' ? '松手标记暂缓' : '拖入标记暂缓'}</span>
        </div>
        <div
          className={`crm-drop-action${dragOver === 'lost' ? ' is-over is-danger' : ''}`}
          {...dropZone('lost')}
        >
          <XCircle size={16} aria-hidden="true" />
          <span>{dragOver === 'lost' ? '松手标记输单' : '拖入标记输单'}</span>
        </div>
        <div
          className={`crm-drop-action${dragOver === 'archive' ? ' is-over is-danger' : ''}`}
          {...dropZone('archive')}
        >
          <Archive size={16} aria-hidden="true" />
          <span>{dragOver === 'archive' ? '松手移入归档池' : '拖入归档池'}</span>
        </div>
      </div>
    </>
  );
}
