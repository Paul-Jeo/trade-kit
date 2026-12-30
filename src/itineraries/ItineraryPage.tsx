import {useCallback, useEffect, useMemo, useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {
  ITINERARY_STATUSES,
  ITINERARY_STATUS_LABELS,
  type ItineraryItem,
  type ItineraryStatus,
  type MeetingMinute,
} from '../itinerary-types';
import {useSession} from '../shared/Accounts';
import {
  deleteItinerary,
  deleteMeetingMinute,
  fetchItineraries,
  fetchMeetingMinutes,
  syncMeetingMinuteToCrm,
  toggleMinuteActionItem,
  updateItinerary,
} from '../shared/itinerary-client';
import {
  LinearCalPinIcon,
  LinearListIcon,
  LinearNotebookIcon,
  LinearPlusIcon,
  LinearSearchIcon,
} from '../shared/LinearIcons';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useStore} from '../shared/store-context';
import {Btn, Empty, IconBtn} from '../shared/ui';
import {ItineraryListView} from './ItineraryListView';
import {ItineraryModal} from './ItineraryModal';
import {MinuteEditorModal} from './MinuteEditorModal';
import {MinutesListView} from './MinutesListView';
import {shiftDays, startOfWeekMonday} from './schedule';
import {WeekScheduleView} from './WeekScheduleView';

type MainTab = 'itineraries' | 'minutes';
type ScheduleMode = 'week' | 'list';

export function ItineraryPage() {
  const {data, notify} = useStore();
  const {user} = useSession();
  const [params, setParams] = useSearchParams();
  const customers = data.customers ?? [];

  const initialTab: MainTab = params.get('tab') === 'minutes' ? 'minutes' : 'itineraries';
  const [tab, setTab] = useState<MainTab>(initialTab);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>('week');
  const [weekStart, setWeekStart] = useState<Date>(() => startOfWeekMonday(new Date()));

  const [customerFilter, setCustomerFilter] = useState(params.get('customerId') ?? '');
  const [statusFilter, setStatusFilter] = useState<ItineraryStatus | ''>('');
  const [ownerFilter, setOwnerFilter] = useState('');
  const [query, setQuery] = useState('');

  const [itineraries, setItineraries] = useState<ItineraryItem[]>([]);
  const [owners, setOwners] = useState<string[]>([]);
  const [minutes, setMinutes] = useState<MeetingMinute[]>([]);
  const [selectedMinuteId, setSelectedMinuteId] = useState<string | null>(params.get('minuteId'));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [itineraryModalOpen, setItineraryModalOpen] = useState(false);
  const [editingItinerary, setEditingItinerary] = useState<ItineraryItem | null>(null);
  const [minuteModalOpen, setMinuteModalOpen] = useState(false);
  const [editingMinute, setEditingMinute] = useState<MeetingMinute | null>(null);
  const [minuteForItinerary, setMinuteForItinerary] = useState<ItineraryItem | null>(null);
  const [syncingMinuteId, setSyncingMinuteId] = useState<string | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);

  useEffect(() => {
    const paramTab = params.get('tab');
    if (paramTab === 'minutes' || paramTab === 'itineraries') setTab(paramTab);
    const paramCustomer = params.get('customerId');
    if (paramCustomer !== null) setCustomerFilter(paramCustomer);
    const paramMinute = params.get('minuteId');
    if (paramMinute) setSelectedMinuteId(paramMinute);
  }, [params]);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const [itinRes, minRes] = await Promise.all([
        fetchItineraries(
          {
            customerId: customerFilter || undefined,
            status: statusFilter || undefined,
            owner: ownerFilter || undefined,
            q: query.trim() || undefined,
          },
          signal,
        ),
        fetchMeetingMinutes(
          {
            customerId: customerFilter || undefined,
            q: query.trim() || undefined,
          },
          signal,
        ),
      ]);
      if (signal?.aborted) return;
      setItineraries(itinRes.items);
      setOwners(itinRes.owners);
      setMinutes(minRes.items);
    } catch (err) {
      if (signal?.aborted) return;
      setError(err instanceof Error && err.message ? err.message : '数据暂时无法加载');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [customerFilter, statusFilter, ownerFilter, query]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadData(controller.signal);
    }, query ? 180 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [loadData, query]);

  const activeCustomers = useMemo(
    () => customers.filter(c => !c.disabled),
    [customers],
  );

  function switchTab(next: MainTab) {
    setTab(next);
    const updated = new URLSearchParams(params);
    updated.set('tab', next);
    setParams(updated, {replace: true});
  }

  function openNewItinerary() {
    setEditingItinerary(null);
    setItineraryModalOpen(true);
  }

  function openEditItinerary(item: ItineraryItem) {
    setEditingItinerary(item);
    setItineraryModalOpen(true);
  }

  function openNewMinute(fromItinerary?: ItineraryItem) {
    setEditingMinute(null);
    setMinuteForItinerary(fromItinerary ?? null);
    setMinuteModalOpen(true);
  }

  function openEditMinute(minute: MeetingMinute) {
    setEditingMinute(minute);
    setMinuteForItinerary(null);
    setMinuteModalOpen(true);
  }

  async function handleStatusChange(item: ItineraryItem, nextStatus: ItineraryStatus) {
    try {
      const res = await updateItinerary(item.id, {status: nextStatus});
      setItineraries(prev => prev.map(entry => (entry.id === item.id ? res.item : entry)));
      notify({text: `已更新状态为「${ITINERARY_STATUS_LABELS[nextStatus]}」`, kind: 'success'});
    } catch (err) {
      notify({text: err instanceof Error ? err.message : '更新状态失败', kind: 'error'});
    }
  }

  async function handleDeleteItinerary(item: ItineraryItem) {
    if (!window.confirm(`确定删除行程「${item.title}」吗？已记录的会议纪要会保留在对应客户下。`)) return;
    try {
      await deleteItinerary(item.id);
      setItineraries(prev => prev.filter(entry => entry.id !== item.id));
      notify({text: '行程已删除', kind: 'success'});
    } catch (err) {
      notify({text: err instanceof Error ? err.message : '删除行程失败', kind: 'error'});
    }
  }

  async function handleDeleteMinute(minute: MeetingMinute) {
    if (!window.confirm(`确定删除会议纪要「${minute.title}」吗？`)) return;
    try {
      await deleteMeetingMinute(minute.id);
      setMinutes(prev => prev.filter(entry => entry.id !== minute.id));
      if (selectedMinuteId === minute.id) setSelectedMinuteId(null);
      notify({text: '会议纪要已删除', kind: 'success'});
    } catch (err) {
      notify({text: err instanceof Error ? err.message : '删除纪要失败', kind: 'error'});
    }
  }

  async function handleToggleAction(minute: MeetingMinute, itemId: string, done: boolean) {
    const key = `${minute.id}:${itemId}`;
    setTogglingKey(key);
    try {
      const res = await toggleMinuteActionItem(minute.id, itemId, done);
      setMinutes(prev => prev.map(entry => (entry.id === minute.id ? res.item : entry)));
    } catch (err) {
      notify({text: err instanceof Error ? err.message : '更新待办失败', kind: 'error'});
    } finally {
      setTogglingKey(null);
    }
  }

  async function handleSyncCrm(minute: MeetingMinute) {
    setSyncingMinuteId(minute.id);
    try {
      const res = await syncMeetingMinuteToCrm(minute.id);
      setMinutes(prev => prev.map(entry => (entry.id === minute.id ? res.item : entry)));
      notify({
        text: res.alreadySynced ? '该纪要已同步至客户跟进记录' : '已同步回客户跟进记录',
        kind: 'success',
      });
    } catch (err) {
      notify({text: err instanceof Error ? err.message : '同步失败，请稍后重试', kind: 'error'});
    } finally {
      setSyncingMinuteId(null);
    }
  }

  return (
    <div className="page itin-page">
      <header className="page-heading itin-heading">
        <div className="itin-head-left">
          <div className="itin-head-title">
            <LinearCalPinIcon size={16} />
            <h1>行程与纪要</h1>
          </div>
          <div className="itin-tabs" role="tablist" aria-label="行程与纪要视图">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'itineraries'}
              className={tab === 'itineraries' ? 'is-active' : ''}
              onClick={() => switchTab('itineraries')}
            >
              行程规划
              <span className="itin-tab-count itin-tabular">{itineraries.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'minutes'}
              className={tab === 'minutes' ? 'is-active' : ''}
              onClick={() => switchTab('minutes')}
            >
              会议纪要
              <span className="itin-tab-count itin-tabular">{minutes.length}</span>
            </button>
          </div>
        </div>
        <div className="itin-head-actions">
          {tab === 'itineraries' ? (
            <>
              <IconBtn compact label="新建会议纪要" onClick={() => openNewMinute()}>
                <LinearNotebookIcon size={15} />
              </IconBtn>
              <Btn primary onClick={openNewItinerary}>
                <LinearPlusIcon size={14} />新增行程
              </Btn>
            </>
          ) : (
            <>
              <IconBtn compact label="新增行程" onClick={openNewItinerary}>
                <LinearCalPinIcon size={15} />
              </IconBtn>
              <Btn primary onClick={() => openNewMinute()}>
                <LinearPlusIcon size={14} />新建会议纪要
              </Btn>
            </>
          )}
          <ShellRightPanelToggle placement="header"/>
        </div>
      </header>

      <div className="itin-toolbar">
        <div className="itin-filters">
          <label className="itin-search-box">
            <LinearSearchIcon size={14} />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="主题、客户、地点"
              aria-label="搜索行程或纪要"
            />
          </label>

          <select
            aria-label="按客户筛选"
            value={customerFilter}
            onChange={e => setCustomerFilter(e.target.value)}
          >
            <option value="">全部客户</option>
            {activeCustomers.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>

          {tab === 'itineraries' && (
            <>
              <select
                aria-label="按状态筛选"
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value as ItineraryStatus | '')}
              >
                <option value="">全部状态</option>
                {ITINERARY_STATUSES.map(status => (
                  <option key={status} value={status}>{ITINERARY_STATUS_LABELS[status]}</option>
                ))}
              </select>

              {owners.length > 0 && (
                <select
                  aria-label="按负责人筛选"
                  value={ownerFilter}
                  onChange={e => setOwnerFilter(e.target.value)}
                >
                  <option value="">全部负责人</option>
                  {owners.map(owner => (
                    <option key={owner} value={owner}>{owner}</option>
                  ))}
                </select>
              )}
            </>
          )}
        </div>

        {tab === 'itineraries' && (
          <div className="itin-mode-switch" role="group" aria-label="行程展示方式">
            <button
              type="button"
              className={scheduleMode === 'week' ? 'is-active' : ''}
              onClick={() => setScheduleMode('week')}
            >
              <LinearCalPinIcon size={14} />周排程
            </button>
            <button
              type="button"
              className={scheduleMode === 'list' ? 'is-active' : ''}
              onClick={() => setScheduleMode('list')}
            >
              <LinearListIcon size={14} />列表
            </button>
          </div>
        )}
      </div>

      {error ? (
        <div className="itin-surface">
          <div className="itin-empty-wrap">
            <Empty variant="error" title="数据暂时无法加载">
              <p>{error}</p>
              <Btn primary onClick={() => void loadData()}>重试</Btn>
            </Empty>
          </div>
        </div>
      ) : loading && itineraries.length === 0 && minutes.length === 0 ? (
        <div className="itin-surface">
          <div className="itin-empty-wrap" role="status">
            <p className="itin-muted-empty">正在读取行程与会议纪要…</p>
          </div>
        </div>
      ) : tab === 'itineraries' ? (
        scheduleMode === 'week' ? (
          <WeekScheduleView
            weekStart={weekStart}
            items={itineraries}
            onPrevWeek={() => setWeekStart(prev => shiftDays(prev, -7))}
            onToday={() => setWeekStart(startOfWeekMonday(new Date()))}
            onNextWeek={() => setWeekStart(prev => shiftDays(prev, 7))}
            onEdit={openEditItinerary}
            onRecordMinute={item => openNewMinute(item)}
          />
        ) : (
          <ItineraryListView
            items={itineraries}
            onCreate={openNewItinerary}
            onEdit={openEditItinerary}
            onStatusChange={(item, status) => void handleStatusChange(item, status)}
            onRecordMinute={item => openNewMinute(item)}
            onDelete={item => void handleDeleteItinerary(item)}
          />
        )
      ) : (
        <MinutesListView
          items={minutes}
          selectedId={selectedMinuteId}
          syncingId={syncingMinuteId}
          togglingKey={togglingKey}
          onSelect={setSelectedMinuteId}
          onCreate={() => openNewMinute()}
          onEdit={openEditMinute}
          onDelete={minute => void handleDeleteMinute(minute)}
          onToggleAction={(minute, itemId, done) => void handleToggleAction(minute, itemId, done)}
          onSyncCrm={minute => void handleSyncCrm(minute)}
          onCopied={ok => notify(ok ? {text: '已复制 Markdown 纪要', kind: 'success'} : {text: '复制失败，请检查剪贴板权限', kind: 'error'})}
        />
      )}

      {itineraryModalOpen && (
        <ItineraryModal
          customers={customers}
          defaultOwner={user.name}
          initialCustomerId={customerFilter || undefined}
          editing={editingItinerary}
          onClose={() => {
            setItineraryModalOpen(false);
            setEditingItinerary(null);
          }}
          onSaved={(saved, conflicts) => {
            setItineraryModalOpen(false);
            setEditingItinerary(null);
            setWeekStart(startOfWeekMonday(new Date(saved.startAt)));
            void loadData();
            notify({
              text: conflicts.length > 0
                ? `行程已保存，注意与「${conflicts[0].title}」存在时间重叠`
                : '行程已保存',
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
          initialCustomerId={minuteForItinerary?.customerId ?? (customerFilter || undefined)}
          initialItinerary={minuteForItinerary}
          editing={editingMinute}
          onClose={() => {
            setMinuteModalOpen(false);
            setEditingMinute(null);
            setMinuteForItinerary(null);
          }}
          onSaved={(saved, syncedEventId) => {
            setMinuteModalOpen(false);
            setEditingMinute(null);
            setMinuteForItinerary(null);
            setSelectedMinuteId(saved.id);
            switchTab('minutes');
            void loadData();
            notify({
              text: syncedEventId ? '会议纪要已保存并同步回客户跟进' : '会议纪要已保存',
              kind: 'success',
            });
          }}
        />
      )}
    </div>
  );
}
