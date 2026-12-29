import {useCallback, useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowsClockwise,
  CalendarBlank,
  Check,
  CheckCircle,
  Copy,
  NotePencil,
  Plus,
} from '@phosphor-icons/react';
import type {Customer} from '../domain';
import {
  ITINERARY_STATUS_LABELS,
  type ItineraryItem,
  type MeetingMinute,
} from '../itinerary-types';
import {ItineraryModal} from '../itineraries/ItineraryModal';
import {MinuteEditorModal} from '../itineraries/MinuteEditorModal';
import {
  formatDateTimeLabel,
  formatDateTimeRange,
  formatMinuteMarkdown,
} from '../itineraries/schedule';
import {useSession} from '../shared/Accounts';
import {
  fetchCustomerItinerariesAndMinutes,
  syncMeetingMinuteToCrm,
  toggleMinuteActionItem,
} from '../shared/itinerary-client';
import {useStore} from '../shared/store-context';

export function CustomerItinerarySection({
  customer,
  onSyncedToTimeline,
}: {
  customer: Customer;
  onSyncedToTimeline: () => void;
}) {
  const {data, notify} = useStore();
  const {user} = useSession();
  const customers = data.customers ?? [];

  const [itineraries, setItineraries] = useState<ItineraryItem[]>([]);
  const [minutes, setMinutes] = useState<MeetingMinute[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [itineraryModalOpen, setItineraryModalOpen] = useState(false);
  const [editingItinerary, setEditingItinerary] = useState<ItineraryItem | null>(null);
  const [minuteModalOpen, setMinuteModalOpen] = useState(false);
  const [editingMinute, setEditingMinute] = useState<MeetingMinute | null>(null);
  const [minuteForItinerary, setMinuteForItinerary] = useState<ItineraryItem | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchCustomerItinerariesAndMinutes(customer.id, signal);
      if (signal?.aborted) return;
      setItineraries(res.itineraries);
      setMinutes(res.minutes);
    } catch (err) {
      if (signal?.aborted) return;
      setError(err instanceof Error && err.message ? err.message : '行程与纪要暂时无法读取');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [customer.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function handleToggleAction(minute: MeetingMinute, itemId: string, done: boolean) {
    try {
      const res = await toggleMinuteActionItem(minute.id, itemId, done);
      setMinutes(prev => prev.map(entry => (entry.id === minute.id ? res.item : entry)));
    } catch (err) {
      notify({text: err instanceof Error ? err.message : '更新待办失败', kind: 'error'});
    }
  }

  async function handleSync(minute: MeetingMinute) {
    setSyncingId(minute.id);
    try {
      const res = await syncMeetingMinuteToCrm(minute.id);
      setMinutes(prev => prev.map(entry => (entry.id === minute.id ? res.item : entry)));
      onSyncedToTimeline();
      notify({
        text: res.alreadySynced ? '该纪要已同步至跟进记录' : '已同步回客户跟进记录',
        kind: 'success',
      });
    } catch (err) {
      notify({text: err instanceof Error ? err.message : '同步跟进记录失败', kind: 'error'});
    } finally {
      setSyncingId(null);
    }
  }

  async function handleCopy(minute: MeetingMinute) {
    try {
      await navigator.clipboard.writeText(formatMinuteMarkdown(minute));
      setCopiedId(minute.id);
      notify({text: '已复制 Markdown 纪要', kind: 'success'});
      setTimeout(() => setCopiedId(prev => (prev === minute.id ? null : prev)), 1800);
    } catch {
      notify({text: '复制失败，请检查剪贴板权限', kind: 'error'});
    }
  }

  return (
    <section className="crm-section">
      <div className="crm-section-head">
        <h3>
          行程与会议纪要（<span className="crm-num">{itineraries.length + minutes.length}</span>）
        </h3>
        <div className="itin-drawer-head-btns">
          <button
            type="button"
            className="btn quiet crm-op-btn"
            onClick={() => {
              setEditingItinerary(null);
              setItineraryModalOpen(true);
            }}
          >
            <Plus size={13} aria-hidden="true"/>安排行程
          </button>
          <button
            type="button"
            className="btn quiet crm-op-btn"
            onClick={() => {
              setEditingMinute(null);
              setMinuteForItinerary(null);
              setMinuteModalOpen(true);
            }}
          >
            <NotePencil size={13} aria-hidden="true"/>记会议纪要
          </button>
        </div>
      </div>

      {error ? (
        <div className="crm-tl-status">
          <span className="inline-error">{error}</span>
          <button type="button" className="btn quiet crm-op-btn" onClick={() => void load()}>重试</button>
        </div>
      ) : loading && !itineraries.length && !minutes.length ? (
        <p className="ov-muted-empty" role="status">正在加载行程与会议纪要…</p>
      ) : !itineraries.length && !minutes.length ? (
        <p className="ov-muted-empty">暂无拜访行程或线下会议纪要。</p>
      ) : (
        <div className="itin-drawer-list">
          {itineraries.slice(0, 4).map(item => (
            <div key={item.id} className="itin-drawer-row">
              <div className="itin-drawer-row-main">
                <div className="itin-drawer-row-title">
                  <CalendarBlank size={13} aria-hidden="true"/>
                  <button
                    type="button"
                    className="itin-row-title-btn"
                    onClick={() => {
                      setEditingItinerary(item);
                      setItineraryModalOpen(true);
                    }}
                  >
                    {item.title}
                  </button>
                  <span className={`itin-status-tag is-${item.status}`}>
                    {ITINERARY_STATUS_LABELS[item.status]}
                  </span>
                </div>
                <div className="itin-drawer-row-meta itin-tabular">
                  {formatDateTimeRange(item.startAt, item.endAt)}
                  {item.location ? ` · ${item.location}` : ''}
                </div>
              </div>
              <button
                type="button"
                className="itin-link-btn"
                onClick={() => {
                  setEditingMinute(null);
                  setMinuteForItinerary(item);
                  setMinuteModalOpen(true);
                }}
              >
                <NotePencil size={13} aria-hidden="true"/>记纪要
              </button>
            </div>
          ))}

          {minutes.slice(0, 4).map(minute => {
            const pendingCount = minute.actionItems.filter(a => !a.done).length;
            return (
              <div key={minute.id} className="itin-drawer-minute">
                <div className="itin-drawer-row">
                  <div className="itin-drawer-row-main">
                    <div className="itin-drawer-row-title">
                      <NotePencil size={13} aria-hidden="true"/>
                      <button
                        type="button"
                        className="itin-row-title-btn"
                        onClick={() => {
                          setEditingMinute(minute);
                          setMinuteForItinerary(null);
                          setMinuteModalOpen(true);
                        }}
                      >
                        {minute.title}
                      </button>
                      {minute.syncedCrmEventId && (
                        <span className="itin-meta-tag is-synced">已同步</span>
                      )}
                    </div>
                    <div className="itin-drawer-row-meta itin-tabular">
                      {formatDateTimeLabel(minute.metAt)}
                      {minute.location ? ` · ${minute.location}` : ''}
                      {pendingCount > 0 ? ` · ${pendingCount} 项待办` : ''}
                    </div>
                  </div>
                  <div className="itin-drawer-mini-ops">
                    <button
                      type="button"
                      className="itin-link-btn"
                      onClick={() => void handleCopy(minute)}
                    >
                      {copiedId === minute.id ? <Check size={12} aria-hidden="true"/> : <Copy size={12} aria-hidden="true"/>}
                      复制
                    </button>
                    {!minute.syncedCrmEventId ? (
                      <button
                        type="button"
                        className="itin-link-btn"
                        disabled={syncingId === minute.id}
                        onClick={() => void handleSync(minute)}
                      >
                        <ArrowsClockwise size={12} aria-hidden="true"/>同步跟进
                      </button>
                    ) : (
                      <span className="itin-drawer-synced-icon" title="已同步至客户跟进记录">
                        <CheckCircle size={13} aria-hidden="true"/>
                      </span>
                    )}
                  </div>
                </div>
                {minute.summary && <p className="itin-drawer-excerpt">{minute.summary}</p>}
                {minute.actionItems.some(a => !a.done) && (
                  <ul className="itin-drawer-todos">
                    {minute.actionItems.filter(a => !a.done).slice(0, 3).map(act => (
                      <li key={act.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={act.done}
                            onChange={e => void handleToggleAction(minute, act.id, e.target.checked)}
                          />
                          <span>{act.text}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}

          <div className="itin-drawer-more">
            <Link to={`/itineraries?customerId=${encodeURIComponent(customer.id)}`}>
              在行程与纪要中查看全部
            </Link>
          </div>
        </div>
      )}

      {itineraryModalOpen && (
        <ItineraryModal
          customers={customers}
          defaultOwner={user.name}
          initialCustomerId={customer.id}
          editing={editingItinerary}
          onClose={() => {
            setItineraryModalOpen(false);
            setEditingItinerary(null);
          }}
          onSaved={(_item, conflicts) => {
            setItineraryModalOpen(false);
            setEditingItinerary(null);
            void load();
            notify({
              text: conflicts.length > 0
                ? `行程已保存，注意与「${conflicts[0].title}」存在时间重叠`
                : '客户行程已保存',
              kind: conflicts.length > 0 ? 'info' : 'success',
            });
          }}
        />
      )}

      {minuteModalOpen && (
        <MinuteEditorModal
          customers={customers}
          itineraries={itineraries}
          defaultOwner={user.name}
          initialCustomerId={customer.id}
          initialItinerary={minuteForItinerary}
          editing={editingMinute}
          onClose={() => {
            setMinuteModalOpen(false);
            setEditingMinute(null);
            setMinuteForItinerary(null);
          }}
          onSaved={(_saved, syncedEventId) => {
            setMinuteModalOpen(false);
            setEditingMinute(null);
            setMinuteForItinerary(null);
            void load();
            if (syncedEventId) onSyncedToTimeline();
            notify({
              text: syncedEventId ? '会议纪要已保存并同步回客户跟进' : '会议纪要已保存',
              kind: 'success',
            });
          }}
        />
      )}
    </section>
  );
}
