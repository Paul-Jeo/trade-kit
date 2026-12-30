import {useState} from 'react';
import {Link} from 'react-router-dom';
import {Check, PencilSimple, Printer, Trash} from '@phosphor-icons/react';
import type {MeetingMinute} from '../itinerary-types';
import {
  LinearCalPinIcon,
  LinearCopyIcon,
  LinearNotebookIcon,
  LinearSyncIcon,
} from '../shared/LinearIcons';
import {Btn, Empty, IconBtn} from '../shared/ui';
import {formatDateTimeLabel, formatMinuteMarkdown, formatMonogram} from './schedule';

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
          <Empty variant="calendar" title="暂无会议纪要">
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
          const pendingActions = item.actionItems.filter(a => !a.done).length;
          const doneActions = totalActions - pendingActions;
          const dotTone = item.syncedCrmEventId ? 'is-ok' : pendingActions > 0 ? 'is-brand' : 'is-off';
          const monogram = formatMonogram(item.customerName || item.title);
          const subText = [item.customerName || item.customerId, item.location].filter(Boolean).join(' · ');

          return (
            <button
              key={item.id}
              type="button"
              role="listitem"
              className={`itin-minute-row${isSelected ? ' is-active' : ''}`}
              onClick={() => onSelect(item.id)}
            >
              <div className="itin-u-left">
                <span className={`itin-dot ${dotTone}`} aria-hidden="true" />
                <span className="itin-avatar" aria-hidden="true">{monogram}</span>
              </div>
              <div className="itin-u-mid">
                <strong className="itin-u-title">{item.title}</strong>
                <span className="itin-u-sub">{subText}</span>
              </div>
              <div className="itin-u-right">
                <span className="itin-u-time itin-tabular">{formatDateTimeLabel(item.metAt)}</span>
                <span className="itin-u-meta itin-tabular">
                  {totalActions > 0 && <span>{doneActions}/{totalActions}</span>}
                  {item.syncedCrmEventId && <LinearSyncIcon size={12} />}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <article className="itin-minute-detail" aria-label="会议纪要详情">
        <header className="itin-minute-head">
          <div className="itin-minute-head-main">
            <h2>{active.title}</h2>
            <div className="itin-minute-sub">
              <Link to={`/customers?customer=${encodeURIComponent(active.customerId)}`}>
                {active.customerName || active.customerId}
              </Link>
              <span className="itin-tabular">{formatDateTimeLabel(active.metAt)}</span>
              {active.location && <span>{active.location}</span>}
              {active.itineraryTitle && (
                <span className="itin-inline-icon">
                  <LinearCalPinIcon size={13} />{active.itineraryTitle}
                </span>
              )}
            </div>
          </div>
          <div className="itin-minute-actions">
            <IconBtn
              compact
              active={copiedId === active.id}
              label={copiedId === active.id ? '已复制 Markdown' : '复制 Markdown'}
              onClick={() => void handleCopy(active)}
            >
              {copiedId === active.id ? <Check size={15} aria-hidden="true"/> : <LinearCopyIcon size={15} />}
            </IconBtn>
            <IconBtn compact label="打印" onClick={() => window.print()}>
              <Printer size={15} aria-hidden="true"/>
            </IconBtn>
            {active.syncedCrmEventId ? (
              <span className="itin-status-dot-label">
                <span className="itin-dot is-ok" aria-hidden="true" />
                <span>已同步</span>
              </span>
            ) : (
              <IconBtn
                compact
                label={syncingId === active.id ? '同步中…' : '同步客户跟进'}
                disabled={syncingId === active.id}
                onClick={() => onSyncCrm(active)}
              >
                <LinearSyncIcon size={15} />
              </IconBtn>
            )}
            <IconBtn compact label="编辑" onClick={() => onEdit(active)}>
              <PencilSimple size={15} aria-hidden="true"/>
            </IconBtn>
            <IconBtn compact label={`删除纪要 ${active.title}`} onClick={() => onDelete(active)}>
              <Trash size={15} aria-hidden="true"/>
            </IconBtn>
          </div>
        </header>

        {(active.attendees.length > 0 || active.nextFollowUpAt) && (
          <div className="itin-minute-facts">
            {active.attendees.length > 0 && (
              <>
                <span className="itin-kv-k">参与人</span>
                <span className="itin-kv-v">{active.attendees.join('、')}</span>
              </>
            )}
            {active.nextFollowUpAt && (
              <>
                <span className="itin-kv-k">下次跟进</span>
                <span className="itin-kv-v itin-tabular">{active.nextFollowUpAt}</span>
              </>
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
            <h3 className="itin-inline-icon">
              <LinearNotebookIcon size={14} />
              <span>行动项（<span className="itin-tabular">{active.actionItems.length}</span>）</span>
            </h3>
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
              <p className="itin-muted-empty">—</p>
            )}
          </section>
        </div>
      </article>
    </div>
  );
}
