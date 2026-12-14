import {useNavigate} from 'react-router-dom';
import {CRM_STAGES, type CrmFollowupLog, type CrmStage, type CrmTier, type Customer} from '../domain';
import {Btn, Empty} from '../shared/ui';
import {usePresentationMode} from '../shared/presentation-mode';
import {CRM_STAGE_SHORT, cleanTodoLabel, isDueFollowup, isMustReply} from './model';
import {brandTone, splitBrands, stageTone, tierTone, volumeTone} from './palette';
import type {CustomerDraft} from './useCustomerDraft';
import type {CustomerFilters} from './useCustomerFilters';
import type {FeishuWrites} from './useFeishuWrites';

function CustomerName({customer, pending}: {customer: Customer; pending: boolean}) {
  return (
    <strong>
      {customer.name}
      {pending && <span className="crm-pill-sm is-rose crm-inline-pending">待回写飞书</span>}
    </strong>
  );
}

export function CustomerList({filters, editor, pendingCustomerIds}: {
  filters: CustomerFilters;
  editor: Pick<CustomerDraft, 'drawerId' | 'openDrawer'>;
  pendingCustomerIds: Set<string>;
}) {
  const navigate = useNavigate();
  const {selectedIds, toggleSelection, summaryMap, visibleCustomers, pickedIds, resetAllFilters} = filters;
  const {drawerId, openDrawer} = editor;
  return (
    <div className="crm-table-shell">
      {!visibleCustomers.length ? (
        <div className="ov-empty-wrap">
          <Empty title="当前筛选条件下没有客户">
            <Btn onClick={resetAllFilters}>重置筛选条件</Btn>
          </Empty>
        </div>
      ) : (
        <table className="crm-table">
          <thead>
            <tr>
              <th className="crm-col-check">
                <input
                  type="checkbox"
                  aria-label="全选当前列表客户"
                  checked={pickedIds.length === visibleCustomers.length && visibleCustomers.length > 0}
                  onChange={() => toggleSelection(visibleCustomers)}
                />
              </th>
              <th>客户 / 身份与港口</th>
              <th>销售阶段</th>
              <th>档位</th>
              <th>今日待办</th>
              <th>意向品牌与体量</th>
              <th>跟进人</th>
              <th className="ov-num">关联单证</th>
              <th>快捷操作</th>
            </tr>
          </thead>
          <tbody>
            {visibleCustomers.map(c => {
              const sum = summaryMap.get(c.id);
              const todo = cleanTodoLabel(c.crm?.todoStatus);
              const urgent = isMustReply(c);
              const due = isDueFollowup(c);
              const st: CrmStage = c.crm?.stage ?? CRM_STAGES[0];
              const tier: CrmTier = c.crm?.tier ?? 'B';
              const brands = splitBrands(c.crm?.brands);
              const silent = typeof c.crm?.silentDays === 'number' && c.crm.silentDays >= 7;
              const todoPillTone = urgent ? 'rose' : due ? 'amber' : silent ? 'violet' : 'emerald';
              return (
                <tr key={c.id} className={drawerId === c.id ? 'is-selected' : ''}>
                  <td className="crm-col-check" onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${c.name}`}
                      checked={Boolean(selectedIds[c.id])}
                      onChange={() => toggleSelection([c])}
                    />
                  </td>
                  <td className="crm-cell-main" onClick={() => void openDrawer(c.id)}>
                    <CustomerName customer={c} pending={pendingCustomerIds.has(c.id)} />
                    <small>{[c.crm?.role, c.crm?.cityPort || c.address].filter(Boolean).join(' · ') || '—'}</small>
                  </td>
                  <td onClick={() => void openDrawer(c.id)}>
                    <span className={`crm-pill is-${stageTone(st)}`}>{CRM_STAGE_SHORT[st]}</span>
                  </td>
                  <td onClick={() => void openDrawer(c.id)}>
                    <span className={`crm-pill is-${tierTone(tier)}`}>{tier} 档</span>
                  </td>
                  <td onClick={() => void openDrawer(c.id)}>
                    <span className={`crm-pill is-${todoPillTone}`}>
                      {todo || (silent ? `静默 ${c.crm?.silentDays} 天` : '正常')}
                    </span>
                  </td>
                  <td className="crm-cell-brands" onClick={() => void openDrawer(c.id)}>
                    <div className="crm-pill-group">
                      {brands.slice(0, 2).map(b => (
                        <span key={b} className={`crm-pill-sm is-${brandTone(b)}`}>{b}</span>
                      ))}
                      {brands.length > 2 && <span className="crm-pill-sm is-slate">+{brands.length - 2}</span>}
                      {c.crm?.volume && (
                        <span className={`crm-pill-sm is-${volumeTone(c.crm.volume)}`}>{c.crm.volume}</span>
                      )}
                      {!brands.length && !c.crm?.volume && <span className="crm-muted-dash">—</span>}
                    </div>
                  </td>
                  <td onClick={() => void openDrawer(c.id)}>
                    <span className={c.crm?.owner ? 'crm-owner-text' : 'crm-muted-dash'}>{c.crm?.owner || '未分配'}</span>
                  </td>
                  <td className="ov-num" onClick={() => void openDrawer(c.id)}>
                    {sum && sum.orderCount > 0 ? (
                      <div className="crm-order-stat">
                        <strong>{sum.totalSummary}</strong>
                        <small>{sum.orderCount} 单</small>
                      </div>
                    ) : '—'}
                  </td>
                  <td>
                    <div className="crm-row-ops">
                      <button type="button" className="btn quiet crm-op-btn" onClick={() => navigate(`/orders/new?customerId=${encodeURIComponent(c.id)}`)}>
                        转报价
                      </button>
                      <button type="button" className="btn quiet crm-op-btn" onClick={() => void openDrawer(c.id)}>
                        详情
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function CustomerLogs({customers, crmLogs, openDrawer, openLogComposer}: {
  customers: Customer[];
  crmLogs: CrmFollowupLog[];
  openDrawer: (id: string) => void;
  openLogComposer: (id: string) => void;
}) {
  const {clientMode} = usePresentationMode();
  return (
    <div className="crm-table-shell">
      {!crmLogs.length ? (
        <div className="ov-empty-wrap">
          <Empty title="还没有独立跟进日志">
            <Btn primary onClick={() => openLogComposer(customers[0]?.id || '')}>+ 记下第一笔跟进</Btn>
          </Empty>
        </div>
      ) : (
        <table className="crm-table">
          <thead>
            <tr>
              <th>跟进时间</th>
              <th>关联客户</th>
              <th>渠道 / 动作</th>
              <th>跟进摘要与报价详情</th>
              <th>跟进人</th>
            </tr>
          </thead>
          <tbody>
            {crmLogs.map(log => (
              <tr key={log.id}>
                <td className="crm-mono">{log.time}</td>
                <td>
                  {log.customerId ? (
                    <button type="button" className="crm-link-btn" onClick={() => void openDrawer(log.customerId!)}>
                      {log.customerName}
                    </button>
                  ) : <strong>{log.customerName}</strong>}
                </td>
                <td>{log.channel} · {log.actionType}</td>
                <td>
                  <strong>{log.summary}</strong>
                  {!clientMode && log.detail && <div className="crm-log-detail">{log.detail}</div>}
                </td>
                <td>{log.owner}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function ArchivedCustomers({visibleCustomers, sync, openDrawer, handleRestoreArchived}: {
  visibleCustomers: Customer[];
  sync: Pick<FeishuWrites, 'pendingCustomerIds' | 'retryPendingFeishu'>;
  openDrawer: (id: string) => void;
  handleRestoreArchived: (customer: Customer) => void;
}) {
  const {pendingCustomerIds, retryPendingFeishu} = sync;
  return (
    <div className="crm-table-shell">
      {!visibleCustomers.length ? (
        <div className="ov-empty-wrap">
          <Empty title="已归档（D 档）里暂时没有客户" />
        </div>
      ) : (
        <table className="crm-table">
          <thead>
            <tr>
              <th>客户名</th>
              <th>归档前原档位</th>
              <th>最后阶段</th>
              <th>意向品牌 / 需求</th>
              <th>跟进人</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visibleCustomers.map(c => (
              <tr key={c.id}>
                <td onClick={() => void openDrawer(c.id)} className="crm-cell-main">
                  <CustomerName customer={c} pending={pendingCustomerIds.has(c.id)} />
                  <small>{c.crm?.cityPort || c.address || '—'}</small>
                </td>
                <td>{c.crm?.archivedPrevTier ? `${c.crm.archivedPrevTier} 档` : '未记录（默认恢复 B 档）'}</td>
                <td>{CRM_STAGE_SHORT[c.crm?.stage ?? CRM_STAGES[0]]}</td>
                <td className="crm-cell-brands">{[c.crm?.brands, c.crm?.needs].filter(Boolean).join(' · ') || '—'}</td>
                <td><span className="crm-owner-text">{c.crm?.owner || '未分配'}</span></td>
                <td>
                  <div className="crm-row-ops">
                    {pendingCustomerIds.has(c.id) && (
                      <Btn onClick={() => retryPendingFeishu([c])}>重试回写</Btn>
                    )}
                    <Btn onClick={() => handleRestoreArchived(c)}>恢复原档位</Btn>
                    <Btn quiet onClick={() => void openDrawer(c.id)}>查看</Btn>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
