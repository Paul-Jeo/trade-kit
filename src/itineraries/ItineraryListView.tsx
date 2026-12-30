import {useMemo} from 'react';
import {Link} from 'react-router-dom';
import {PencilSimple, Trash} from '@phosphor-icons/react';
import {
  ITINERARY_STATUSES,
  ITINERARY_STATUS_LABELS,
  ITINERARY_VISIT_TYPE_LABELS,
  type ItineraryItem,
  type ItineraryStatus,
} from '../itinerary-types';
import {LinearNotebookIcon} from '../shared/LinearIcons';
import {Btn, Empty, IconBtn} from '../shared/ui';
import {detectLocalOverlapIds, formatDateTimeRange, formatMonogram} from './schedule';

function statusDotClass(status: ItineraryStatus, hasConflict: boolean): string {
  if (hasConflict) return 'is-danger';
  if (status === 'confirmed') return 'is-ok';
  if (status === 'planned') return 'is-warn';
  return 'is-muted';
}

export function ItineraryListView({
  items,
  onCreate,
  onEdit,
  onStatusChange,
  onRecordMinute,
  onDelete,
}: {
  items: readonly ItineraryItem[];
  onCreate: () => void;
  onEdit: (item: ItineraryItem) => void;
  onStatusChange: (item: ItineraryItem, status: ItineraryStatus) => void;
  onRecordMinute: (item: ItineraryItem) => void;
  onDelete: (item: ItineraryItem) => void;
}) {
  const overlapIds = useMemo(() => detectLocalOverlapIds(items), [items]);

  if (!items.length) {
    return (
      <div className="itin-surface">
        <div className="itin-empty-wrap">
          <Empty variant="calendar" title="暂无行程与安排">
            <Btn primary onClick={onCreate}>新增行程</Btn>
          </Empty>
        </div>
      </div>
    );
  }

  return (
    <div className="itin-surface">
      <div className="itin-table-wrap">
        <table className="itin-table">
          <thead>
            <tr>
              <th>行程</th>
              <th>负责人</th>
              <th>状态</th>
              <th className="itin-col-right">时间</th>
              <th className="itin-col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map(item => {
              const hasConflict = overlapIds.has(item.id);
              const monogram = formatMonogram(item.customerName || item.title);
              return (
                <tr key={item.id} className={item.status === 'cancelled' ? 'is-cancelled' : ''}>
                  <td>
                    <div className="itin-row-lead">
                      <span
                        className={`itin-dot ${statusDotClass(item.status, hasConflict)}`}
                        aria-hidden="true"
                      />
                      <span className="itin-avatar" aria-hidden="true">{monogram}</span>
                      <div className="itin-row-mid">
                        <div className="itin-cell-title">
                          <button type="button" className="itin-row-title-btn" onClick={() => onEdit(item)}>
                            {item.title}
                          </button>
                          <span className="itin-type-meta">{ITINERARY_VISIT_TYPE_LABELS[item.visitType]}</span>
                        </div>
                        <div className="itin-cell-sub">
                          {item.customerId ? (
                            <Link to={`/customers?customer=${encodeURIComponent(item.customerId)}`}>
                              {item.customerName || item.customerId}
                            </Link>
                          ) : (
                            <span>未绑定客户</span>
                          )}
                          {item.location && <span> · {item.location}</span>}
                          {item.objective && <span> · {item.objective}</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="itin-cell-owner">{item.owner || '—'}</div>
                    {item.attendees.length > 0 && (
                      <div className="itin-cell-sub">{item.attendees.join('、')}</div>
                    )}
                  </td>
                  <td>
                    <select
                      className={`itin-status-select is-${item.status}`}
                      aria-label={`${item.title}状态`}
                      value={item.status}
                      onChange={e => onStatusChange(item, e.target.value as ItineraryStatus)}
                    >
                      {ITINERARY_STATUSES.map(status => (
                        <option key={status} value={status}>{ITINERARY_STATUS_LABELS[status]}</option>
                      ))}
                    </select>
                  </td>
                  <td className="itin-col-time itin-col-right itin-tabular">
                    <div>{formatDateTimeRange(item.startAt, item.endAt)}</div>
                    {hasConflict && (
                      <span className="itin-inline-conflict">时间重叠</span>
                    )}
                  </td>
                  <td className="itin-col-actions">
                    <div className="itin-row-actions">
                      <IconBtn
                        compact
                        label={`记录纪要${item.minutesCount ? ` (${item.minutesCount})` : ''}`}
                        onClick={() => onRecordMinute(item)}
                      >
                        <LinearNotebookIcon size={15} />
                      </IconBtn>
                      <IconBtn
                        compact
                        label={`编辑行程 ${item.title}`}
                        onClick={() => onEdit(item)}
                      >
                        <PencilSimple size={15} aria-hidden="true"/>
                      </IconBtn>
                      <IconBtn
                        compact
                        label={`删除行程 ${item.title}`}
                        onClick={() => onDelete(item)}
                      >
                        <Trash size={15} aria-hidden="true"/>
                      </IconBtn>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
