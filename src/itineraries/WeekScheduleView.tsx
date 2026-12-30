import {useMemo} from 'react';
import {Link} from 'react-router-dom';
import {PencilSimple} from '@phosphor-icons/react';
import {
  ITINERARY_STATUS_LABELS,
  ITINERARY_VISIT_TYPE_LABELS,
  type ItineraryItem,
  type ItineraryStatus,
} from '../itinerary-types';
import {
  LinearChevronLeftIcon,
  LinearChevronRightIcon,
  LinearNotebookIcon,
} from '../shared/LinearIcons';
import {Btn, IconBtn} from '../shared/ui';
import {
  buildWeekColumns,
  detectLocalOverlapIds,
  formatShortTime,
  formatWeekRangeLabel,
  groupItinerariesByDay,
} from './schedule';

function slotDotClass(status: ItineraryStatus, hasConflict: boolean): string {
  if (hasConflict) return 'is-danger';
  if (status === 'confirmed') return 'is-ok';
  if (status === 'planned') return 'is-warn';
  return 'is-muted';
}

export function WeekScheduleView({
  weekStart,
  items,
  onPrevWeek,
  onToday,
  onNextWeek,
  onEdit,
  onRecordMinute,
}: {
  weekStart: Date;
  items: readonly ItineraryItem[];
  onPrevWeek: () => void;
  onToday: () => void;
  onNextWeek: () => void;
  onEdit: (item: ItineraryItem) => void;
  onRecordMinute: (item: ItineraryItem) => void;
}) {
  const columns = useMemo(() => buildWeekColumns(weekStart), [weekStart]);
  const grouped = useMemo(() => groupItinerariesByDay(items, columns), [items, columns]);
  const overlapIds = useMemo(() => detectLocalOverlapIds(items), [items]);

  return (
    <section className="itin-week-section" aria-label="周排程视图">
      <div className="itin-week-bar">
        <div className="itin-week-nav">
          <IconBtn compact label="上一周" onClick={onPrevWeek}>
            <LinearChevronLeftIcon size={14} />
          </IconBtn>
          <Btn quiet onClick={onToday}>本周</Btn>
          <IconBtn compact label="下一周" onClick={onNextWeek}>
            <LinearChevronRightIcon size={14} />
          </IconBtn>
        </div>
        <strong className="itin-week-range itin-tabular">{formatWeekRangeLabel(weekStart)}</strong>
      </div>

      <div className="itin-week-grid">
        {columns.map(col => {
          const dayItems = grouped.get(col.dateKey) ?? [];
          return (
            <div key={col.dateKey} className={`itin-day-col${col.isToday ? ' is-today' : ''}`}>
              <header className="itin-day-head">
                <span className="itin-day-weekday">{col.weekdayLabel}</span>
                <span className="itin-day-date itin-tabular">{col.monthDay}</span>
              </header>
              <div className="itin-day-body">
                {dayItems.length === 0 ? (
                  <span className="itin-day-empty">—</span>
                ) : (
                  dayItems.map(item => {
                    const hasConflict = overlapIds.has(item.id);
                    return (
                      <article
                        key={item.id}
                        className={`itin-slot is-${item.status}${hasConflict ? ' has-conflict' : ''}`}
                      >
                        <div className="itin-slot-top">
                          <span className="itin-status-dot-label">
                            <span className={`itin-dot ${slotDotClass(item.status, hasConflict)}`} aria-hidden="true" />
                            <span>{hasConflict ? '时间冲突' : ITINERARY_STATUS_LABELS[item.status]}</span>
                          </span>
                          <span className="itin-slot-time itin-tabular">
                            {formatShortTime(item.startAt)}–{formatShortTime(item.endAt)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="itin-slot-title"
                          onClick={() => onEdit(item)}
                        >
                          {item.title}
                        </button>
                        <div className="itin-slot-meta">
                          <span>{ITINERARY_VISIT_TYPE_LABELS[item.visitType]}</span>
                          {item.customerId && (
                            <Link to={`/customers?customer=${encodeURIComponent(item.customerId)}`}>
                              {item.customerName || item.customerId}
                            </Link>
                          )}
                          {item.location && <span>{item.location}</span>}
                        </div>
                        <div className="itin-slot-actions">
                          <button
                            type="button"
                            className="itin-link-btn"
                            onClick={() => onRecordMinute(item)}
                          >
                            <LinearNotebookIcon size={13} />
                            <span>记纪要{item.minutesCount ? ` (${item.minutesCount})` : ''}</span>
                          </button>
                          <button
                            type="button"
                            className="itin-link-btn"
                            onClick={() => onEdit(item)}
                          >
                            <PencilSimple size={13} aria-hidden="true"/>
                            <span>编辑</span>
                          </button>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
