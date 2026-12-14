import {useState, type DragEvent} from 'react';
import {useNavigate} from 'react-router-dom';
import {Archive} from '@phosphor-icons/react';
import {CRM_STAGES, type CrmStage, type CrmTier, type Customer} from '../domain';
import {usePresentationMode} from '../shared/presentation-mode';
import {CRM_STAGE_SHORT, cleanTodoLabel, isDueFollowup, isMustReply} from './model';
import {brandTone, splitBrands, stageTone, tierTone, volumeTone} from './palette';
import type {CustomerDraft} from './useCustomerDraft';
import type {CustomerActions} from './useCustomerActions';
import type {CustomerFilters} from './useCustomerFilters';
export function CustomerBoard({filters, actions, customers, openDrawer}: {
  filters: CustomerFilters;
  actions: Pick<CustomerActions, 'moveCustomerStageWithUndo' | 'archiveCustomerWithUndo'>;
  customers: Customer[];
  openDrawer: CustomerDraft['openDrawer'];
}) {
  const navigate = useNavigate();
  const {clientMode} = usePresentationMode();
  const {visibleCustomers, selectedIds, toggleSelection} = filters;
  const {moveCustomerStageWithUndo, archiveCustomerWithUndo} = actions;
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<CrmStage | 'archive' | null>(null);

  function endKanbanDrag() {
    setDraggingId(null);
    setDragOver(null);
  }

  function dropZone(zone: CrmStage | 'archive') {
    return {
      onDragOver(e: DragEvent) {
        if (!draggingId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDragOver(zone);
      },
      onDragLeave(e: DragEvent) {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOver === zone) setDragOver(null);
      },
      onDrop(e: DragEvent) {
        e.preventDefault();
        const droppedId = draggingId || e.dataTransfer.getData('text/plain');
        endKanbanDrag();
        const target = customers.find(c => c.id === droppedId);
        if (!target) return;
        if (zone === 'archive') archiveCustomerWithUndo(target);
        else moveCustomerStageWithUndo(target, zone);
      },
    };
  }

  return (
    <>
      <div className="crm-kanban" role="region" aria-label="7 阶段可拖拽销售看板">
        {CRM_STAGES.map(stage => {
          const col = visibleCustomers.filter(c => (c.crm?.stage ?? CRM_STAGES[0]) === stage);
          const tone = stageTone(stage);
          const pickedInCol = col.filter(c => selectedIds[c.id]).length;
          const allColPicked = col.length > 0 && pickedInCol === col.length;
          const isOver = dragOver === stage && Boolean(draggingId);
          return (
            <section
              className={`crm-kanban-col${isOver ? ' is-drop-over' : ''}`}
              key={stage}
              aria-label={stage}
              {...dropZone(stage)}
            >
              <header className="crm-kanban-head">
                <div className="crm-kanban-head-left">
                  <i className={`crm-dot is-${tone}`} aria-hidden="true" />
                  <strong>{stage}</strong>
                  <span className={`crm-pill-sm is-${tone}`}>{col.length}</span>
                </div>
                {col.length > 0 && (
                  <button
                    type="button"
                    className={`crm-col-select${allColPicked ? ' is-active' : ''}`}
                    aria-pressed={allColPicked}
                    onClick={() => toggleSelection(col)}
                  >
                    {allColPicked ? `已选 ${pickedInCol}` : pickedInCol > 0 ? `${pickedInCol}/${col.length}` : '全选'}
                  </button>
                )}
              </header>
              <div className="crm-kanban-list">
                {!col.length ? (
                  <div className="crm-kanban-empty">{isOver ? '松手移入本阶段' : '暂无客户'}</div>
                ) : col.map(c => {
                  const todo = cleanTodoLabel(c.crm?.todoStatus);
                  const urgent = isMustReply(c);
                  const due = isDueFollowup(c);
                  const tier: CrmTier = c.crm?.tier ?? 'B';
                  const brands = splitBrands(c.crm?.brands);
                  const picked = Boolean(selectedIds[c.id]);
                  const isDragging = draggingId === c.id;
                  const todoTone = urgent ? 'rose' : due ? 'amber' : 'slate';
                  return (
                    <article
                      className={`crm-kcard${picked ? ' is-picked' : ''}${isDragging ? ' is-dragging' : ''}`}
                      key={c.id}
                      draggable
                      onDragStart={e => {
                        setDraggingId(c.id);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', c.id);
                      }}
                      onDragEnd={endKanbanDrag}
                    >
                      <div className="crm-kcard-head-row">
                        <input
                          type="checkbox"
                          className="crm-kcard-check"
                          aria-label={`选择 ${c.name}`}
                          checked={picked}
                          onChange={() => toggleSelection([c])}
                        />
                        <button type="button" className="crm-kcard-name-btn" onClick={() => void openDrawer(c.id)}>
                          <strong>{c.name}</strong>
                        </button>
                        <span className={`crm-pill-sm is-${tierTone(tier)}`}>{tier} 档</span>
                      </div>
                      <button type="button" className="crm-kcard-body" onClick={() => void openDrawer(c.id)}>
                        <div className="crm-pill-group">
                          {todo && <span className={`crm-pill-sm is-${todoTone}`}>{todo}</span>}
                          {c.crm?.volume && <span className={`crm-pill-sm is-${volumeTone(c.crm.volume)}`}>{c.crm.volume}</span>}
                          {brands.slice(0, 2).map(b => (
                            <span key={b} className={`crm-pill-sm is-${brandTone(b)}`}>{b}</span>
                          ))}
                          {brands.length > 2 && <span className="crm-pill-sm is-slate">+{brands.length - 2}</span>}
                        </div>
                        {!clientMode && c.crm?.needs && <p className="crm-kcard-needs">{c.crm.needs}</p>}
                        <div className="crm-kcard-foot">
                          <span>{[c.crm?.owner || '未分配', c.crm?.cityPort].filter(Boolean).join(' · ')}</span>
                          {typeof c.crm?.silentDays === 'number' && <span>静默 {c.crm.silentDays}天</span>}
                        </div>
                      </button>
                      <div className="crm-kcard-actions">
                        <select
                          aria-label={`修改 ${c.name} 阶段`}
                          value={stage}
                          onChange={e => moveCustomerStageWithUndo(c, e.target.value as CrmStage)}
                        >
                          {CRM_STAGES.map(s => <option key={s} value={s}>{CRM_STAGE_SHORT[s]}</option>)}
                        </select>
                        <button type="button" className="btn quiet crm-op-btn" onClick={() => navigate(`/orders/new?customerId=${encodeURIComponent(c.id)}`)}>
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

      <div
        className={`crm-archive-dropzone${draggingId ? ' is-visible' : ''}${dragOver === 'archive' ? ' is-over' : ''}`}
        role="region"
        aria-label="拖入 D 档归档区"
        aria-hidden={!draggingId}
        {...dropZone('archive')}
      >
        <Archive size={18} aria-hidden />
        <span>{dragOver === 'archive' ? '松手即可移入 D 档归档（可随时撤回或恢复）' : '拖到这里移入 D 档归档（不跟进）'}</span>
      </div>
    </>
  );
}
