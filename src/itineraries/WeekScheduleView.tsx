import {useMemo} from 'react';
import {Link} from 'react-router-dom';
import {
  CaretLeft,
  CaretRight,
  MapPin,
  NotePencil,
  PencilSimple,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  ITINERARY_STATUS_LABELS,
  ITINERARY_VISIT_TYPE_LABELS,
  type ItineraryItem,
} from '../itinerary-types';
import {Btn} from '../shared/ui';
import {
  buildWeekColumns,
  detectLocalOverlapIds,
  formatShortTime,
  formatWeekRangeLabel,
  groupItinerariesByDay,
} from './schedule';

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
          <Btn quiet onClick={onPrevWeek} title="上一周">
            <CaretLeft size={14} aria-hidden="true"/>上周
          </Btn>
          <Btn quiet onClick={onToday}>本周</Btn>
          <Btn quiet onClick={onNextWeek} title="下一周">
            下周<CaretRight size={14} aria-hidden="true"/>
          </Btn>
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
                          <span className="itin-slot-time itin-tabular">
                            {formatShortTime(item.startAt)}–{formatShortTime(item.endAt)}
                          </span>
                          <span className={`itin-status-tag is-${item.status}`}>
                            {ITINERARY_STATUS_LABELS[item.status]}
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
                        </div>
                        {item.location && (
                          <div className="itin-slot-loc">
                            <MapPin size={12} aria-hidden="true"/>
                            <span>{item.location}</span>
                          </div>
                        )}
                        {hasConflict && (
                          <div className="itin-slot-conflict">
                            <WarningCircle size={12} aria-hidden="true"/>
                            <span>时间冲突</span>
                          </div>
                        )}
                        <div className="itin-slot-actions">
                          <button
                            type="button"
                            className="itin-link-btn"
                            onClick={() => onRecordMinute(item)}
                          >
                            <NotePencil size={13} aria-hidden="true"/>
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
