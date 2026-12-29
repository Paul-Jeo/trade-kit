import {useMemo} from 'react';
import {Link} from 'react-router-dom';
import {
  MapPin,
  NotePencil,
  PencilSimple,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  ITINERARY_STATUSES,
  ITINERARY_STATUS_LABELS,
  ITINERARY_VISIT_TYPE_LABELS,
  type ItineraryItem,
  type ItineraryStatus,
} from '../itinerary-types';
import {Btn, Empty} from '../shared/ui';
import {detectLocalOverlapIds, formatDateTimeRange} from './schedule';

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
          <Empty title="暂无符合条件的行程安排">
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
              <th>时间</th>
              <th>行程与客户</th>
              <th>地点与负责人</th>
              <th>状态</th>
              <th className="itin-col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map(item => {
              const hasConflict = overlapIds.has(item.id);
              return (
                <tr key={item.id} className={item.status === 'cancelled' ? 'is-cancelled' : ''}>
                  <td className="itin-col-time itin-tabular">
                    <div>{formatDateTimeRange(item.startAt, item.endAt)}</div>
                    {hasConflict && (
                      <span className="itin-inline-conflict">
                        <WarningCircle size={12} aria-hidden="true"/>时间重叠
                      </span>
                    )}
                  </td>
                  <td>
                    <div className="itin-cell-title">
                      <button type="button" className="itin-row-title-btn" onClick={() => onEdit(item)}>
                        {item.title}
                      </button>
                      <span className="itin-type-pill">{ITINERARY_VISIT_TYPE_LABELS[item.visitType]}</span>
                    </div>
                    <div className="itin-cell-sub">
                      {item.customerId ? (
                        <Link to={`/customers?customer=${encodeURIComponent(item.customerId)}`}>
                          {item.customerName || item.customerId}
                        </Link>
                      ) : (
                        <span>未绑定客户</span>
                      )}
                      {item.objective && <span> · {item.objective}</span>}
                    </div>
                  </td>
                  <td>
                    <div className="itin-cell-loc">
                      {item.location ? (
                        <>
                          <MapPin size={13} aria-hidden="true"/>
                          <span>{item.location}</span>
                        </>
                      ) : (
                        <span>—</span>
                      )}
                    </div>
                    <div className="itin-cell-sub">
                      {item.owner || '未指定负责人'}
                      {item.attendees.length > 0 && ` · ${item.attendees.join('、')}`}
                    </div>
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
                  <td className="itin-col-actions">
                    <div className="itin-row-actions">
                      <Btn quiet className="itin-btn-sm" onClick={() => onRecordMinute(item)}>
                        <NotePencil size={14} aria-hidden="true"/>
                        记录纪要{item.minutesCount ? ` (${item.minutesCount})` : ''}
                      </Btn>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`编辑行程 ${item.title}`}
                        title="编辑"
                        onClick={() => onEdit(item)}
                      >
                        <PencilSimple size={15} aria-hidden="true"/>
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`删除行程 ${item.title}`}
                        title="删除"
                        onClick={() => onDelete(item)}
                      >
                        <Trash size={15} aria-hidden="true"/>
                      </button>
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
