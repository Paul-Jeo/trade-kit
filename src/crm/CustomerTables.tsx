import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import type {CrmEvent} from '../crm-domain';
import {fetchCrmEvents, type CrmSnapshot} from '../shared/crm-client';
import {isAbortError, useCrmStore} from '../shared/crm-store';
import {
  CRM_ACTIVE_TIER_TONES, CRM_BATCH_LIMIT, CRM_EVENT_KIND_LABELS, customerSignalBadge,
  formatCrmTime, opportunityBadge, type CrmProfileRow,
} from '../shared/crm-view-model';
import {
  LinearMailIcon, LinearPhoneIcon, LinearWhatsAppIcon,
} from '../shared/LinearIcons';
import {useStore} from '../shared/store-context';
import {Btn, Empty} from '../shared/ui';
import type {CustomerActions} from './useCustomerActions';
import type {CustomerDraft} from './useCustomerDraft';
import type {CustomerFilters} from './useCustomerFilters';

function ChannelMicroIcons({email, phone, whatsapp}: {email?: string; phone?: string; whatsapp?: string}) {
  const hasMail = Boolean(email?.trim());
  const hasPhone = Boolean(phone?.trim());
  const hasWa = Boolean(whatsapp?.trim());
  return (
    <span className="crm-chan-icons" aria-label="已登记联系方式">
      <span className={hasMail ? '' : 'is-dim'} title={hasMail ? `邮箱：${email}` : '未填邮箱'}>
        <LinearMailIcon size={14} />
      </span>
      <span className={hasPhone ? '' : 'is-dim'} title={hasPhone ? `电话：${phone}` : '未填电话'}>
        <LinearPhoneIcon size={14} />
      </span>
      <span className={hasWa ? '' : 'is-dim'} title={hasWa ? 'WhatsApp' : '未关联 WhatsApp'}>
        <LinearWhatsAppIcon size={14} />
      </span>
    </span>
  );
}

export function CustomerList({
  filters,
  snapshot,
  actions,
  editor,
  openLogComposer,
}: {
  filters: CustomerFilters;
  snapshot: CrmSnapshot;
  actions: Pick<CustomerActions, 'resolvingIds' | 'resolveCustomerReplies'>;
  editor: Pick<CustomerDraft, 'drawerId' | 'openDrawer'>;
  openLogComposer: (id: string) => void;
}) {
  const navigate = useNavigate();
  const {data} = useStore();
  const {
    selectedIds, toggleSelection, summaryMap, tagsByCustomer, oppsByCustomer,
    primaryOppByCustomer, matchedOppsByCustomer, visibleProfiles, pickedIds,
    stage, status, resetAllFilters, noMatch,
  } = filters;
  const {drawerId, openDrawer} = editor;
  const customerById = useMemo(
    () => new Map((data.customers ?? []).map(c => [c.id, c])),
    [data.customers],
  );
  const allVisibleIds = visibleProfiles.map(p => p.customerId);
  const cappedTargetCount = Math.min(visibleProfiles.length, CRM_BATCH_LIMIT);
  const allCappedSelected = cappedTargetCount > 0 && pickedIds.length >= cappedTargetCount;
  const stageFiltered = Boolean(stage || status);

  return (
    <div className="crm-table-shell">
      {!visibleProfiles.length ? (
        <div className="ov-empty-wrap">
          <Empty variant="tray" title={noMatch ? '筛选条件无效或没有匹配的客户' : '当前筛选条件下没有客户'}>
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
                  checked={allCappedSelected}
                  onChange={() => toggleSelection(allVisibleIds, true)}
                />
              </th>
              <th>客户</th>
              <th>阶段</th>
              <th>档位</th>
              <th>跟进状态</th>
              <th>渠道</th>
              <th>标签</th>
              <th>跟进人</th>
              <th className="ov-num">关联单证</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visibleProfiles.map(profile => {
              const id = profile.customerId;
              const sum = summaryMap.get(id);
              const master = customerById.get(id);
              const signals = snapshot.signalsByCustomer[id];
              const signalBadge = customerSignalBadge(profile, signals);
              const allOpps = oppsByCustomer.get(id) ?? [];
              const matchedOpps = matchedOppsByCustomer.get(id) ?? [];
              const displayOpp = stageFiltered ? (matchedOpps[0] ?? primaryOppByCustomer.get(id)) : primaryOppByCustomer.get(id);
              const stageBadge = displayOpp ? opportunityBadge(displayOpp) : null;
              const showMatchedOppTitle = Boolean(
                stageFiltered && displayOpp && displayOpp.title.trim() && displayOpp.title.trim() !== profile.name.trim(),
              );
              const allTags = (tagsByCustomer.get(id) ?? []).filter(t => t.dimension !== 'loss_reason');
              const roleLabels = allTags.filter(t => t.dimension === 'role').map(t => t.label);
              const displayTags = allTags.filter(t => t.dimension !== 'role');
              const shownTags = displayTags.length ? displayTags : allTags;
              const subLine = [roleLabels.join(' / '), profile.cityPort].filter(Boolean).join(' · ');

              return (
                <tr key={id} className={drawerId === id ? 'is-selected' : ''}>
                  <td className="crm-col-check" onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${profile.name}`}
                      checked={Boolean(selectedIds[id])}
                      onChange={() => toggleSelection([id])}
                    />
                  </td>
                  <td className="crm-cell-main" onClick={() => void openDrawer(id)}>
                    <strong>{profile.name}</strong>
                    <small>
                      {subLine || '—'}
                      {showMatchedOppTitle ? ` · ${displayOpp!.title}` : ''}
                      {stageFiltered && matchedOpps.length > 1
                        ? ` · ${matchedOpps.length} 商机`
                        : !stageFiltered && allOpps.length > 1
                          ? ` · ${allOpps.length} 商机`
                          : ''}
                    </small>
                  </td>
                  <td onClick={() => void openDrawer(id)}>
                    {stageBadge ? (
                      <span className={`crm-pill is-${stageBadge.tone}`}>{stageBadge.label}</span>
                    ) : <span className="crm-muted-dash">—</span>}
                  </td>
                  <td onClick={() => void openDrawer(id)}>
                    {profile.tier ? (
                      <span className={`crm-pill is-${CRM_ACTIVE_TIER_TONES[profile.tier]}`}>{profile.tier} 档</span>
                    ) : <span className="crm-muted-dash">—</span>}
                  </td>
                  <td onClick={e => { if (signals?.pendingThreads.length) { e.stopPropagation(); return; } void openDrawer(id); }}>
                    {signals?.pendingThreads.length ? (
                      <button type="button" className={`crm-pill crm-pill-action is-${signalBadge.tone}`}
                        title="点击标记已处理 / 无需回复" aria-label={`${profile.name} · ${signalBadge.label}，标记无需回复`}
                        disabled={actions.resolvingIds.length > 0} aria-busy={actions.resolvingIds.includes(id)}
                        onClick={e => { e.stopPropagation(); void actions.resolveCustomerReplies([id]); }}>
                        {actions.resolvingIds.includes(id) ? '处理中…' : signalBadge.label}
                      </button>
                    ) : (
                      <span className={`crm-pill is-${signalBadge.tone}`} title={signalBadge.title}>{signalBadge.label}</span>
                    )}
                  </td>
                  <td onClick={() => void openDrawer(id)}>
                    <ChannelMicroIcons
                      email={master?.email}
                      phone={master?.phone}
                      whatsapp={master?.crm?.whatsappUrl}
                    />
                  </td>
                  <td className="crm-cell-brands" onClick={() => void openDrawer(id)}>
                    <div className="crm-pill-group">
                      {shownTags.slice(0, 2).map(tag => (
                        <span key={tag.id} className={`crm-pill-sm is-${tag.tone}`}>{tag.label}</span>
                      ))}
                      {shownTags.length > 2 && <span className="crm-muted-dash">+{shownTags.length - 2}</span>}
                      {!shownTags.length && <span className="crm-muted-dash">—</span>}
                    </div>
                  </td>
                  <td onClick={() => void openDrawer(id)}>
                    <span className={profile.owner ? 'crm-owner-text' : 'crm-muted-dash'}>
                      {profile.owner || '未分配'}
                    </span>
                  </td>
                  <td className="ov-num" onClick={() => void openDrawer(id)}>
                    {sum && sum.orderCount > 0 ? (
                      <div className="crm-order-stat">
                        <strong>{sum.totalSummary}</strong>
                        <small>{sum.orderCount} 单</small>
                      </div>
                    ) : '—'}
                  </td>
                  <td>
                    <div className="crm-row-ops">
                      <button type="button" className="btn quiet crm-op-btn" onClick={() => openLogComposer(id)}>
                        记跟进
                      </button>
                      <button
                        type="button"
                        className="btn quiet crm-op-btn"
                        onClick={() => navigate(`/orders/new?customerId=${encodeURIComponent(id)}`)}
                      >
                        转报价
                      </button>
                      <button type="button" className="btn quiet crm-op-btn" onClick={() => void openDrawer(id)}>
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

type LogKindFilter = 'all' | 'followup' | 'stage_change' | 'chat_summary';

const LOG_KIND_TABS: readonly [LogKindFilter, string][] = [
  ['all', '全部'],
  ['followup', '人工跟进'],
  ['stage_change', '阶段轨迹'],
  ['chat_summary', '聊天总结'],
];

const MAX_AUTO_FILTER_PAGES = 3;

export function CustomerLogs({
  filters,
  snapshot,
  openDrawer,
  openLogComposer,
}: {
  filters: CustomerFilters;
  snapshot: CrmSnapshot;
  openDrawer: (id: string) => void;
  openLogComposer: (id: string) => void;
}) {
  const crm = useCrmStore();
  const [kindFilter, setKindFilter] = useState<LogKindFilter>('all');
  const [events, setEvents] = useState<CrmEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const {visibleProfiles, hasActiveCustomerFilter, resetAllFilters} = filters;
  const profileNameMap = useMemo(
    () => new Map(snapshot.profiles.map(p => [p.customerId, p.name])),
    [snapshot.profiles],
  );
  const visibleIdSet = useMemo(
    () => new Set(visibleProfiles.map(p => p.customerId)),
    [visibleProfiles],
  );

  const reqSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const filterStateRef = useRef({hasActiveCustomerFilter, visibleIdSet});
  filterStateRef.current = {hasActiveCustomerFilter, visibleIdSet};

  const fetchOnePage = useCallback(async (
    kind: LogKindFilter,
    cursor: string | undefined,
    localController: AbortController,
  ) => {
    return crm.trackRequest(crmSignal => {
      const onAbort = () => localController.abort();
      if (crmSignal.aborted) localController.abort();
      else crmSignal.addEventListener('abort', onAbort, {once: true});
      return fetchCrmEvents(
        {limit: 50, cursor, kind: kind === 'all' ? undefined : kind},
        localController.signal,
      ).finally(() => crmSignal.removeEventListener('abort', onAbort));
    });
  }, [crm]);

  const loadEvents = useCallback(async (cursor?: string) => {
    const isMore = Boolean(cursor);
    const seq = isMore ? reqSeqRef.current : ++reqSeqRef.current;

    if (!isMore) {
      activeAbortRef.current?.abort();
      setEvents([]);
      setNextCursor(null);
      setError('');
      setLoading(true);
      setLoadingMore(false);
    } else {
      setError('');
      setLoadingMore(true);
    }

    const localController = new AbortController();
    activeAbortRef.current = localController;

    try {
      const collected: CrmEvent[] = [];
      let currentCursor = cursor;
      const {hasActiveCustomerFilter: filtering, visibleIdSet: allowedIds} = filterStateRef.current;
      const maxPages = filtering && allowedIds.size > 0 ? MAX_AUTO_FILTER_PAGES : 1;

      for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
        const page = await fetchOnePage(kindFilter, currentCursor, localController);
        if (seq !== reqSeqRef.current || localController.signal.aborted) return;
        collected.push(...page.events);
        currentCursor = page.nextCursor ?? undefined;
        if (!currentCursor) break;
        if (!filtering) break;
        if (collected.some(e => Boolean(e.customerId && allowedIds.has(e.customerId)))) break;
      }

      if (seq !== reqSeqRef.current || localController.signal.aborted) return;
      setEvents(prev => (isMore ? [...prev, ...collected] : collected));
      setNextCursor(currentCursor ?? null);
    } catch (err) {
      if (seq !== reqSeqRef.current || isAbortError(err)) return;
      setError(err instanceof Error && err.message ? err.message : '跟进日志暂时无法加载，请稍后重试');
    } finally {
      if (seq === reqSeqRef.current) {
        if (isMore) setLoadingMore(false);
        else setLoading(false);
      }
    }
  }, [kindFilter, fetchOnePage]);

  useEffect(() => {
    void loadEvents();
    return () => {
      reqSeqRef.current += 1;
      activeAbortRef.current?.abort();
    };
  }, [kindFilter, crm.eventsRevision, loadEvents]);

  const displayedEvents = useMemo(() => {
    if (!hasActiveCustomerFilter) return events;
    return events.filter(e => Boolean(e.customerId && visibleIdSet.has(e.customerId)));
  }, [events, hasActiveCustomerFilter, visibleIdSet]);

  const firstActiveId = visibleProfiles[0]?.customerId ?? snapshot.profiles.find(p => !p.disabled && !p.archivedAt)?.customerId ?? '';

  return (
    <div className="crm-logs-wrap">
      <div className="crm-logs-bar">
        <div className="crm-quick-bar crm-logs-kinds" role="group" aria-label="日志事件类型">
          {LOG_KIND_TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`crm-chip${kindFilter === key ? ' is-active' : ''}`}
              aria-pressed={kindFilter === key}
              onClick={() => setKindFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        {hasActiveCustomerFilter && (
          <div className="crm-logs-scope">
            <span>当前筛选 <strong className="crm-num">{visibleProfiles.length}</strong> 位客户</span>
            <button type="button" className="btn quiet crm-op-btn" onClick={resetAllFilters}>查看全部客户</button>
          </div>
        )}
      </div>

      <div className="crm-table-shell">
        {error ? (
          <div className="ov-empty-wrap">
            <Empty variant="error" title="日志读取失败">
              <p>{error}</p>
              <Btn onClick={() => void loadEvents()}>重试</Btn>
            </Empty>
          </div>
        ) : loading && !events.length ? (
          <div className="ov-empty-wrap" role="status">
            <p className="ov-muted-empty">正在读取跟进日志…</p>
          </div>
        ) : !displayedEvents.length ? (
          <div className="ov-empty-wrap">
            <Empty
              variant="tray"
              title={
                hasActiveCustomerFilter && nextCursor
                  ? `已检查前 ${events.length} 条记录，暂未命中当前筛选客户`
                  : hasActiveCustomerFilter
                    ? '当前筛选客户下暂无匹配日志'
                    : '还没有跟进记录'
              }
            >
              <div className="row-actions">
                {nextCursor && (
                  <Btn disabled={loadingMore} onClick={() => void loadEvents(nextCursor)}>
                    {loadingMore ? '加载中…' : '继续加载更早记录'}
                  </Btn>
                )}
                {hasActiveCustomerFilter && <Btn onClick={resetAllFilters}>重置筛选</Btn>}
                <Btn primary onClick={() => openLogComposer(firstActiveId)}>记下第一笔跟进</Btn>
              </div>
            </Empty>
          </div>
        ) : (
          <>
            <table className="crm-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>关联客户</th>
                  <th>类型 / 渠道</th>
                  <th>摘要</th>
                  <th>记录人</th>
                </tr>
              </thead>
              <tbody>
                {displayedEvents.map(ev => {
                  const customerName = ev.customerId ? (profileNameMap.get(ev.customerId) ?? '未知客户') : '未关联客户';
                  const kindTone = ev.kind === 'followup' ? 'sky' : ev.kind === 'stage_change' ? 'amber' : ev.kind === 'chat_summary' ? 'teal' : 'slate';
                  return (
                    <tr key={ev.id}>
                      <td className="crm-mono">{formatCrmTime(ev.occurredAt)}</td>
                      <td>
                        {ev.customerId ? (
                          <button type="button" className="crm-link-btn" onClick={() => void openDrawer(ev.customerId!)}>
                            {customerName}
                          </button>
                        ) : <span className="crm-muted-dash">{customerName}</span>}
                      </td>
                      <td>
                        <div className="crm-pill-group">
                          <span className={`crm-pill-sm is-${kindTone}`}>{CRM_EVENT_KIND_LABELS[ev.kind]}</span>
                          {ev.channel && <span className="crm-muted-dash">{ev.channel}</span>}
                        </div>
                      </td>
                      <td>
                        <strong>{ev.summary}</strong>
                        {ev.detail && <div className="crm-log-detail">{ev.detail}</div>}
                      </td>
                      <td><span className="crm-owner-text">{ev.actor || '—'}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {nextCursor && (
              <div className="crm-load-more">
                <Btn quiet disabled={loadingMore} onClick={() => void loadEvents(nextCursor)}>
                  {loadingMore ? '加载中…' : '加载更多记录'}
                </Btn>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function ArchivedCustomers({
  filters,
  openDrawer,
  handleRestoreArchived,
}: {
  filters: CustomerFilters;
  openDrawer: (id: string) => void;
  handleRestoreArchived: (profile: CrmProfileRow) => void;
}) {
  const {visibleProfiles, tagsByCustomer, primaryOppByCustomer, hasActiveCustomerFilter, noMatch, resetAllFilters} = filters;
  return (
    <div className="crm-table-shell">
      {!visibleProfiles.length ? (
        <div className="ov-empty-wrap">
          <Empty
            variant="tray"
            title={
              noMatch
                ? '筛选条件无效或包含冲突参数'
                : hasActiveCustomerFilter
                  ? '当前筛选条件下没有已归档客户'
                  : '已归档池里暂时没有客户'
            }
          >
            {hasActiveCustomerFilter && <Btn onClick={resetAllFilters}>重置筛选条件</Btn>}
          </Empty>
        </div>
      ) : (
        <table className="crm-table">
          <thead>
            <tr>
              <th>客户</th>
              <th>原档位</th>
              <th>归档时间</th>
              <th>阶段</th>
              <th>标签 / 需求</th>
              <th>跟进人</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visibleProfiles.map(profile => {
              const id = profile.customerId;
              const opp = primaryOppByCustomer.get(id);
              const badge = opp ? opportunityBadge(opp) : null;
              const tags = (tagsByCustomer.get(id) ?? []).filter(t => t.dimension !== 'loss_reason');
              return (
                <tr key={id}>
                  <td onClick={() => void openDrawer(id)} className="crm-cell-main">
                    <strong>{profile.name}</strong>
                    <small>{profile.cityPort || '—'}</small>
                  </td>
                  <td>{profile.tier ? `${profile.tier} 档` : '未分档'}</td>
                  <td className="crm-mono">{profile.archivedAt && profile.archivedAt !== 'unknown' ? formatCrmTime(profile.archivedAt) : '—'}</td>
                  <td>
                    {badge ? <span className={`crm-pill is-${badge.tone}`}>{badge.label}</span> : '—'}
                  </td>
                  <td className="crm-cell-brands">
                    <div className="crm-pill-group">
                      {tags.slice(0, 2).map(t => <span key={t.id} className={`crm-pill-sm is-${t.tone}`}>{t.label}</span>)}
                      {profile.needs && <small>{profile.needs}</small>}
                      {!tags.length && !profile.needs && <span className="crm-muted-dash">—</span>}
                    </div>
                  </td>
                  <td><span className="crm-owner-text">{profile.owner || '未分配'}</span></td>
                  <td>
                    <div className="crm-row-ops">
                      <Btn onClick={() => void handleRestoreArchived(profile)}>恢复跟进</Btn>
                      <Btn quiet onClick={() => void openDrawer(id)}>查看</Btn>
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
