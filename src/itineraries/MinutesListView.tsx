import {useState} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowsClockwise,
  CalendarBlank,
  Check,
  CheckCircle,
  Copy,
  MapPin,
  PencilSimple,
  Printer,
  Trash,
  Users,
} from '@phosphor-icons/react';
import type {MeetingMinute} from '../itinerary-types';
import {Btn, Empty} from '../shared/ui';
import {formatDateTimeLabel, formatMinuteMarkdown} from './schedule';

export function MinutesListView({
  items,
  selectedId,
  syncingId,
  togglingKey,
  onSelect,
  onCreate,
  onEdit,
  onDelete,
  onToggleAction,
  onSyncCrm,
  onCopied,
}: {
  items: readonly MeetingMinute[];
  selectedId: string | null;
  syncingId: string | null;
  togglingKey: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onEdit: (item: MeetingMinute) => void;
  onDelete: (item: MeetingMinute) => void;
  onToggleAction: (minute: MeetingMinute, itemId: string, done: boolean) => void;
  onSyncCrm: (minute: MeetingMinute) => void;
  onCopied: (ok: boolean) => void;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!items.length) {
    return (
      <div className="itin-surface">
        <div className="itin-empty-wrap">
          <Empty title="暂无会议纪要">
            <Btn primary onClick={onCreate}>新建会议纪要</Btn>
          </Empty>
        </div>
      </div>
    );
  }

  const active = items.find(item => item.id === selectedId) ?? items[0];

  async function handleCopy(minute: MeetingMinute) {
    try {
      await navigator.clipboard.writeText(formatMinuteMarkdown(minute));
      setCopiedId(minute.id);
      onCopied(true);
      setTimeout(() => setCopiedId(prev => (prev === minute.id ? null : prev)), 1800);
    } catch {
      onCopied(false);
    }
  }

  return (
    <div className="itin-surface itin-minutes-split">
      <div className="itin-minutes-list" role="list" aria-label="会议纪要列表">
        {items.map(item => {
          const isSelected = item.id === active.id;
          const totalActions = item.actionItems.length;
          const doneActions = item.actionItems.filter(a => a.done).length;
          return (
            <button
              key={item.id}
              type="button"
              role="listitem"
              className={`itin-minute-row${isSelected ? ' is-active' : ''}`}
              onClick={() => onSelect(item.id)}
            >
              <div className="itin-minute-row-top">
                <strong>{item.title}</strong>
                <span className="itin-tabular">{formatDateTimeLabel(item.metAt)}</span>
              </div>
              <div className="itin-minute-row-meta">
                <span>{item.customerName || item.customerId}</span>
                {item.location && <span> · {item.location}</span>}
              </div>
              <div className="itin-minute-row-tags">
                {totalActions > 0 && (
                  <span className="itin-meta-tag itin-tabular">
                    待办 {doneActions}/{totalActions}
                  </span>
                )}
                {item.syncedCrmEventId && (
                  <span className="itin-meta-tag is-synced">已同步跟进</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      <article className="itin-minute-detail" aria-label="会议纪要详情">
        <header className="itin-minute-head">
          <div>
            <h2>{active.title}</h2>
            <div className="itin-minute-sub">
              <Link to={`/customers?customer=${encodeURIComponent(active.customerId)}`}>
                {active.customerName || active.customerId}
              </Link>
              <span className="itin-tabular">{formatDateTimeLabel(active.metAt)}</span>
              {active.location && (
                <span className="itin-inline-icon">
                  <MapPin size={13} aria-hidden="true"/>{active.location}
                </span>
              )}
              {active.itineraryTitle && (
                <span className="itin-inline-icon">
                  <CalendarBlank size={13} aria-hidden="true"/>{active.itineraryTitle}
                </span>
              )}
            </div>
          </div>
          <div className="itin-minute-actions">
            <Btn quiet className="itin-btn-sm" onClick={() => void handleCopy(active)}>
              {copiedId === active.id ? <Check size={14} aria-hidden="true"/> : <Copy size={14} aria-hidden="true"/>}
              {copiedId === active.id ? '已复制' : '复制 Markdown'}
            </Btn>
            <Btn quiet className="itin-btn-sm" onClick={() => window.print()}>
              <Printer size={14} aria-hidden="true"/>打印
            </Btn>
            {active.syncedCrmEventId ? (
              <span className="itin-synced-badge">
                <CheckCircle size={14} aria-hidden="true"/>已同步客户跟进
              </span>
            ) : (
              <Btn
                quiet
                className="itin-btn-sm"
                disabled={syncingId === active.id}
                onClick={() => onSyncCrm(active)}
              >
                <ArrowsClockwise size={14} aria-hidden="true"/>
                {syncingId === active.id ? '同步中…' : '同步客户跟进'}
              </Btn>
            )}
            <Btn quiet className="itin-btn-sm" onClick={() => onEdit(active)}>
              <PencilSimple size={14} aria-hidden="true"/>编辑
            </Btn>
            <button
              type="button"
              className="icon-btn"
              aria-label={`删除纪要 ${active.title}`}
              title="删除"
              onClick={() => onDelete(active)}
            >
              <Trash size={15} aria-hidden="true"/>
            </button>
          </div>
        </header>

        {(active.attendees.length > 0 || active.nextFollowUpAt) && (
          <div className="itin-minute-facts">
            {active.attendees.length > 0 && (
              <span className="itin-inline-icon">
                <Users size={13} aria-hidden="true"/>参与人：{active.attendees.join('、')}
              </span>
            )}
            {active.nextFollowUpAt && (
              <span className="itin-tabular">下次跟进：{active.nextFollowUpAt}</span>
            )}
          </div>
        )}

        <div className="itin-minute-sections">
          {active.summary && (
            <section className="itin-detail-block">
              <h3>会谈摘要</h3>
              <p>{active.summary}</p>
            </section>
          )}

          {active.customerNeeds && (
            <section className="itin-detail-block">
              <h3>客户需求与规格</h3>
              <p>{active.customerNeeds}</p>
            </section>
          )}

          {active.commercialSignals && (
            <section className="itin-detail-block">
              <h3>商务信号</h3>
              <p>{active.commercialSignals}</p>
            </section>
          )}

          <section className="itin-detail-block">
            <h3>行动项（<span className="itin-tabular">{active.actionItems.length}</span>）</h3>
            {active.actionItems.length > 0 ? (
              <ul className="itin-action-list">
                {active.actionItems.map(item => {
                  const busy = togglingKey === `${active.id}:${item.id}`;
                  return (
                    <li key={item.id} className={item.done ? 'is-done' : ''}>
                      <label>
                        <input
                          type="checkbox"
                          checked={item.done}
                          disabled={busy}
                          onChange={e => onToggleAction(active, item.id, e.target.checked)}
                        />
                        <span>{item.text}</span>
                      </label>
                      <div className="itin-action-meta">
                        {item.owner && <span>{item.owner}</span>}
                        {item.dueDate && <span className="itin-tabular">{item.dueDate}</span>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="itin-muted-empty">暂无行动项</p>
            )}
          </section>
        </div>
      </article>
    </div>
  );
}
