import {useCallback, useEffect, useMemo, useRef, useState, type FormEvent} from 'react';
import {
  Check,
  ClockCountdown,
  NotePencil,
  Prohibit,
  Warning,
  X,
} from '@phosphor-icons/react';
import type {
  ContactEvent,
  FollowupAction,
  LeadSummary,
  ProspectAnalyticsSummary,
  ProspectContactLog,
  ProspectMailbox,
} from '../prospect-types';
import {workspaceMutationBus} from '../shared/mutation-events';
import {isProspectingConflictError, prospectingClient} from '../shared/prospecting-client';
import {useStore} from '../shared/store-context';
import {Btn, Empty, Modal, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  CONTACT_EVENT_META,
  PERMANENT_DNC_WARNING,
  buildFollowupLeadOptions,
  canResolveFollowupItem,
  canSubmitContactEvent,
  contactEventMeta,
  contactLogKindMeta,
  filterFollowupItems,
  followupStatusMeta,
  followupStepLabel,
  formatShanghaiDateTime,
  formatSyncRepliesFeedback,
  isPermanentDncConfirmed,
  isPermanentDncEvent,
  permanentDncConfirmationKey,
  summarizeFollowupQueue,
  type FollowupFilter,
  type FollowupQueueItem,
} from './followups-state';
import {
  OutreachAnalyticsPanel,
  type SyncRepliesNotice,
} from './OutreachAnalyticsPanel';
import {mailChannelLabel} from './outreach-send-state';
import {createOutreachOpId} from './outreach-state';
import {cleanSingleLineSnippet} from './prospecting-state';

function RecordContactEventModal({
  leads,
  initialLeadId,
  onClose,
  onRecorded,
}: {
  leads: readonly LeadSummary[];
  initialLeadId: string | null;
  onClose: () => void;
  onRecorded: (eventKind: ContactEvent, leadName: string) => Promise<void> | void;
}) {
  const [leadId, setLeadId] = useState<string>(() => {
    if (initialLeadId && leads.some(item => item.id === initialLeadId)) return initialLeadId;
    return leads[0]?.id ?? '';
  });
  const [eventKind, setEventKind] = useState<ContactEvent>('replied');
  const [note, setNote] = useState('');
  const [confirmedDncKey, setConfirmedDncKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const mountedRef = useRef(true);
  const opRef = useRef<{signature: string; opId: string} | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const currentMeta = contactEventMeta(eventKind);
  const isPermanent = isPermanentDncEvent(eventKind);
  const expectedDncKey = permanentDncConfirmationKey(leadId, eventKind);
  const isDncConfirmed = isPermanentDncConfirmed({leadId, eventKind, confirmedDncKey});
  const selectedLeadName = leads.find(item => item.id === leadId)?.companyName ?? '该潜客';
  const submitEnabled = canSubmitContactEvent({
    leadId,
    eventKind,
    confirmedDncKey,
    submitting,
  });

  function resolveStableOpId(): string {
    const signature = `${leadId}|${eventKind}|${note.trim()}`;
    if (opRef.current?.signature === signature) return opRef.current.opId;
    const opId = createOutreachOpId('contact-event');
    opRef.current = {signature, opId};
    return opId;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!submitEnabled) return;
    if (isPermanent && (!expectedDncKey || confirmedDncKey !== expectedDncKey)) return;
    setSubmitting(true);
    setSubmitError('');
    const opId = resolveStableOpId();
    try {
      const receipt = await prospectingClient.recordContactEvent(leadId, {
        opId,
        eventKind,
        ...(note.trim() ? {note: note.trim()} : {}),
      });
      if (!mountedRef.current) return;
      opRef.current = null;
      if (isPermanent) {
        workspaceMutationBus.emit({
          opId: receipt.opId,
          mutatedScopes: ['crm'],
          ids: [receipt.leadId],
          tool: 'prospecting.contact_event',
          at: receipt.occurredAt,
        });
      }
      const leadName = leads.find(item => item.id === leadId)?.companyName ?? '该潜客';
      await onRecorded(eventKind, leadName);
    } catch (err) {
      if (!mountedRef.current) return;
      setSubmitError(
        readableError(err instanceof Error ? err.message : '', '登记联系结果失败，请重试'),
      );
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  return (
    <Modal
      title="登记联系结果"
      subtitle="按客户实际反馈记录回信、退信、休假、退订或拒联，系统会自动停发关联跟进。"
      onClose={onClose}
      closeDisabled={submitting}
      className="prospecting-event-modal"
    >
      <form
        className="prospecting-event-form"
        onSubmit={handleSubmit}
        onKeyDown={preventImeSubmit}
        noValidate
      >
        <label className="form-field">
          <span>潜客企业</span>
          <select
            name="leadId"
            aria-label="潜客企业"
            value={leadId}
            disabled={submitting}
            onChange={e => {
              setLeadId(e.target.value);
              setConfirmedDncKey(null);
              setSubmitError('');
            }}
          >
            {leads.map(item => (
              <option key={item.id} value={item.id}>
                {item.companyName}
                {item.email ? `（${item.email}）` : ''}
                {item.dnc ? ' · 已禁联' : ''}
              </option>
            ))}
          </select>
        </label>

        <label className="form-field">
          <span>联系结果</span>
          <select
            name="eventKind"
            aria-label="联系结果"
            value={eventKind}
            disabled={submitting}
            onChange={e => {
              const next = e.target.value as ContactEvent;
              setEventKind(next);
              setConfirmedDncKey(null);
              setSubmitError('');
            }}
          >
            {CONTACT_EVENT_META.map(item => (
              <option key={item.kind} value={item.kind}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        {isPermanent ? (
          <div className="prospecting-dnc-confirm-box" role="alert">
            <div className="prospecting-banner-lead">
              <Prohibit size={16} weight="fill" aria-hidden="true"/>
              <span>
                <strong>永久双向禁联提示：</strong>
                {PERMANENT_DNC_WARNING}
              </span>
            </div>
            <label className="prospecting-dnc-checkbox">
              <input
                type="checkbox"
                checked={isDncConfirmed}
                disabled={submitting}
                onChange={e => setConfirmedDncKey(e.target.checked ? expectedDncKey : null)}
              />
              <span>
                我已确认对方退订或明确拒联，同意将「{selectedLeadName}」永久写入获客与 CRM 双向禁联名单
              </span>
            </label>
          </div>
        ) : (
          <p className="prospecting-form-hint">{currentMeta.effect}</p>
        )}

        <label className="form-field">
          <span>备注（选填）</span>
          <textarea
            name="note"
            rows={3}
            disabled={submitting}
            value={note}
            onChange={e => setNote(e.target.value)}
            placeholder="可记录对方回复摘要、退信代码或休假返岗日期…"
          />
        </label>

        {submitError && (
          <p className="prospecting-inline-error" role="alert">
            {submitError}
          </p>
        )}

        <div className="modal-actions prospecting-event-modal-foot">
          <Btn quiet onClick={onClose} disabled={submitting}>
            取消
          </Btn>
          <Btn
            type="submit"
            primary={!isPermanent}
            danger={isPermanent}
            disabled={!submitEnabled}
          >
            {submitting
              ? '正在登记…'
              : isPermanent
                ? '确认永久禁联并登记'
                : '确认登记结果'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export function FollowupsSection({
  mailbox = null,
  mailboxError = null,
  initialLeadId,
  onClearInitialLeadId,
  onJumpToOutreach,
}: {
  mailbox?: ProspectMailbox | null;
  mailboxError?: string | null;
  initialLeadId: string | null;
  onClearInitialLeadId: () => void;
  onJumpToOutreach: (leadId?: string) => void;
}) {
  const {notify} = useStore();

  const [followups, setFollowups] = useState<FollowupQueueItem[]>([]);
  const [logs, setLogs] = useState<ProspectContactLog[]>([]);
  const [leads, setLeads] = useState<LeadSummary[]>([]);
  const [analytics, setAnalytics] = useState<ProspectAnalyticsSummary | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [analyticsError, setAnalyticsError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<SyncRepliesNotice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [filter, setFilter] = useState<FollowupFilter>('all');
  const [highlightLeadId, setHighlightLeadId] = useState<string | null>(initialLeadId);
  const [busyFollowupId, setBusyFollowupId] = useState<string | null>(null);
  const [interceptBanner, setInterceptBanner] = useState('');

  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [eventModalLeadId, setEventModalLeadId] = useState<string | null>(initialLeadId);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAnalytics = useCallback(async (signal?: AbortSignal) => {
    setAnalyticsLoading(true);
    setAnalyticsError('');
    try {
      const summaryData = await prospectingClient.getProspectAnalytics(signal);
      if (!mountedRef.current || signal?.aborted) return;
      setAnalytics(summaryData);
    } catch (err) {
      if (!mountedRef.current || signal?.aborted) return;
      setAnalyticsError(
        readableError(err instanceof Error ? err.message : '', '读取触达分析统计失败，请重试'),
      );
    } finally {
      if (mountedRef.current && !signal?.aborted) setAnalyticsLoading(false);
    }
  }, []);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError('');
      const analyticsPromise = loadAnalytics(signal);
      try {
        const [queue, allLeads] = await Promise.all([
          prospectingClient.listFollowups(signal),
          prospectingClient.listLeads(signal),
        ]);
        if (!mountedRef.current || signal?.aborted) return;
        setFollowups(queue.followups);
        setLogs(queue.logs);
        setLeads(allLeads);
      } catch (err) {
        if (!mountedRef.current || signal?.aborted) return;
        setError(
          readableError(err instanceof Error ? err.message : '', '读取跟进队列与联系日志失败，请重试'),
        );
      } finally {
        if (mountedRef.current && !signal?.aborted) setLoading(false);
      }
      await analyticsPromise;
    },
    [loadAnalytics],
  );

  async function handleSyncReplies() {
    if (!mailbox || syncing) return;
    setSyncing(true);
    setSyncNotice(null);
    try {
      const result = await prospectingClient.syncProspectReplies({
        opId: createOutreachOpId('sync-replies'),
        mailChannel: mailbox.mailChannel,
      });
      if (!mountedRef.current) return;
      const text = formatSyncRepliesFeedback(result);
      setSyncNotice({kind: result.syncedCount > 0 ? 'success' : 'info', text});
      notify({text, kind: result.syncedCount > 0 ? 'success' : 'info'});
      await loadData();
    } catch (err) {
      if (!mountedRef.current) return;
      const text = readableError(
        err instanceof Error ? err.message : '',
        '同步回信与退信失败，请检查绑定邮箱状态后重试',
      );
      setSyncNotice({kind: 'danger', text});
    } finally {
      if (mountedRef.current) setSyncing(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  useEffect(() => {
    if (!initialLeadId) return;
    setHighlightLeadId(initialLeadId);
    setEventModalLeadId(initialLeadId);
    onClearInitialLeadId();
  }, [initialLeadId, onClearInitialLeadId]);

  const leadOptions = useMemo(
    () => buildFollowupLeadOptions(followups, leads),
    [followups, leads],
  );
  const leadNameMap = useMemo(() => {
    const map = new Map<string, LeadSummary>();
    for (const lead of leadOptions) map.set(lead.id, lead);
    return map;
  }, [leadOptions]);

  const summary = useMemo(() => summarizeFollowupQueue(followups), [followups]);
  const visibleFollowups = useMemo(
    () => filterFollowupItems(followups, filter),
    [followups, filter],
  );

  async function handleResolveFollowup(item: FollowupQueueItem, action: FollowupAction) {
    if (busyFollowupId) return;
    setBusyFollowupId(item.id);
    setInterceptBanner('');
    try {
      await prospectingClient.resolveFollowup(item.id, action);
      if (!mountedRef.current) return;
      await loadData();
      notify({
        text:
          action === 'complete'
            ? `已将「${item.lead.companyName}」${followupStepLabel(item.stepKind)}标为已完成`
            : `已忽略「${item.lead.companyName}」${followupStepLabel(item.stepKind)}跟进`,
        kind: action === 'complete' ? 'success' : 'info',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '更新跟进状态失败，请刷新后重试',
      );
      if (isProspectingConflictError(err)) {
        setInterceptBanner(
          `已拦截：${item.lead.companyName} 的该条跟进已因并发退订、回信或他人操作停发，队列已立即刷新。`,
        );
        await loadData();
      } else {
        setInterceptBanner(msg);
      }
    } finally {
      if (mountedRef.current) setBusyFollowupId(null);
    }
  }

  function openEventModal(leadId?: string | null) {
    setEventModalLeadId(leadId ?? highlightLeadId ?? leadOptions[0]?.id ?? null);
    setEventModalOpen(true);
  }

  async function handleEventRecorded(eventKind: ContactEvent, leadName: string) {
    setEventModalOpen(false);
    setInterceptBanner('');
    await loadData();
    const meta = contactEventMeta(eventKind);
    notify({
      text: meta.permanent
        ? `已为「${leadName}」登记${meta.label}，已永久写入获客与 CRM 双向禁联并停发未到期跟进`
        : `已为「${leadName}」登记${meta.label}，关联未到期跟进已自动停发`,
      kind: meta.permanent ? 'info' : 'success',
    });
  }

  if (error && followups.length === 0 && logs.length === 0) {
    return (
      <div className="prospecting-followups-shell">
        <div className="prospecting-banner is-danger" role="alert">
          <span>{error}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={() => void loadData()}>
            重试
          </Btn>
        </div>
      </div>
    );
  }

  if (loading && followups.length === 0 && logs.length === 0) {
    return (
      <div className="prospecting-state-box" role="status">
        正在读取 +3 / +7 跟进队列与人工联系日志…
      </div>
    );
  }

  return (
    <div className="prospecting-followups-shell">
      <OutreachAnalyticsPanel
        analytics={analytics}
        analyticsLoading={analyticsLoading}
        analyticsError={analyticsError}
        mailbox={mailbox}
        mailboxError={mailboxError}
        syncing={syncing}
        syncNotice={syncNotice}
        onSyncReplies={() => void handleSyncReplies()}
        onRetryAnalytics={() => void loadAnalytics()}
        onDismissSyncNotice={() => setSyncNotice(null)}
        onJumpToOutreach={leadId => onJumpToOutreach(leadId)}
        onRecordEventForLead={leadId => openEventModal(leadId)}
      />

      <div className="prospecting-followups-bar">
        <div className="prospecting-bucket-row" role="group" aria-label="按跟进状态筛选">
          {(
            [
              {id: 'all', label: '全部排期', count: summary.total},
              {id: 'scheduled', label: '待跟进', count: summary.scheduled},
              {id: 'completed', label: '已完成', count: summary.completed},
              {id: 'stopped', label: '已停发 / 禁联', count: summary.stopped},
            ] as const
          ).map(item => {
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`prospecting-bucket-btn${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => setFilter(item.id)}
              >
                <span>{item.label}</span>
                <strong className="prospecting-num">{item.count}</strong>
              </button>
            );
          })}
        </div>

        <div className="prospecting-followups-bar-actions">
          <Btn
            quiet
            className="prospecting-sm-btn"
            disabled={loading}
            onClick={() => void loadData()}
          >
            刷新
          </Btn>
          <Btn
            primary
            className="prospecting-sm-btn"
            disabled={leadOptions.length === 0}
            onClick={() => openEventModal()}
          >
            <NotePencil size={13} aria-hidden="true"/>
            登记联系结果
          </Btn>
        </div>
      </div>

      {error && (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{error}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={() => void loadData()}>
            重试
          </Btn>
        </div>
      )}

      {interceptBanner && (
        <div className="prospecting-banner is-warn" role="alert">
          <div className="prospecting-banner-lead">
            <Warning size={16} weight="fill" aria-hidden="true"/>
            <span>{interceptBanner}</span>
          </div>
          <Btn
            quiet
            className="prospecting-sm-btn"
            onClick={() => setInterceptBanner('')}
          >
            知道了
          </Btn>
        </div>
      )}

      <section className="prospecting-followups-section" aria-label="+3 / +7 工作日跟进队列">
        <div className="prospecting-section-strip">
          <div className="prospecting-section-strip-title">
            <ClockCountdown size={15} aria-hidden="true"/>
            <h2>+3 / +7 工作日跟进队列</h2>
            <span className="prospecting-muted-note">按上海时间（Asia/Shanghai）工作日排定</span>
          </div>
          {summary.blockedDnc > 0 && (
            <span className="prospecting-chip is-danger prospecting-num">
              禁联拦截 {summary.blockedDnc}
            </span>
          )}
        </div>

        {visibleFollowups.length === 0 ? (
          <div className="prospecting-state-box">
            <Empty
              title={
                followups.length === 0
                  ? '还没有 +3 / +7 跟进提醒'
                  : '当前筛选下没有跟进记录'
              }
            >
              <p>
                {followups.length === 0
                  ? '在「首封开发信」完成门禁核查并登记为已手工联系后，系统会自动排定 D+3 与 D+7 工作日跟进。'
                  : '可切换上方状态筛选查看全部排期。'}
              </p>
              <div className="prospecting-empty-actions">
                {followups.length === 0 ? (
                  <Btn primary={leadOptions.length === 0} onClick={() => onJumpToOutreach()}>
                    前往首封开发信
                  </Btn>
                ) : (
                  <Btn quiet onClick={() => setFilter('all')}>
                    查看全部排期
                  </Btn>
                )}
              </div>
            </Empty>
          </div>
        ) : (
          <div className="prospecting-table-wrap">
            <table className="prospecting-table">
              <thead>
                <tr>
                  <th>潜客企业</th>
                  <th>跟进节点</th>
                  <th>到期时间（上海）</th>
                  <th>状态</th>
                  <th>停发 / 处理说明</th>
                  <th className="prospecting-col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleFollowups.map(item => {
                  const statusMeta = followupStatusMeta(item.status, {
                    stopped: item.stopped,
                    dnc: item.lead.dnc,
                  });
                  const resolvable = canResolveFollowupItem(item);
                  const isBusy = busyFollowupId === item.id;
                  const isHighlighted = highlightLeadId === item.leadId;

                  return (
                    <tr
                      key={item.id}
                      data-followup-id={item.id}
                      data-followup-status={item.status}
                      className={isHighlighted ? 'is-selected' : undefined}
                    >
                      <td>
                        <div className="prospecting-cell-company">
                          <div className="prospecting-followup-company-row">
                            <strong>{item.lead.companyName}</strong>
                            {item.lead.dnc && (
                              <span className="prospecting-chip is-danger">永久禁联</span>
                            )}
                          </div>
                          <span className="prospecting-cell-sub">
                            {item.lead.email || item.lead.domain || '—'}
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className="prospecting-chip is-muted prospecting-num">
                          {followupStepLabel(item.stepKind)}
                        </span>
                      </td>
                      <td className="prospecting-num prospecting-due-cell">
                        {formatShanghaiDateTime(item.dueAt)}
                      </td>
                      <td>
                        <span className={`prospecting-chip is-${statusMeta.tone}`}>
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="prospecting-cell-reason">
                        {item.cancelReason ? (
                          <span className="pr-clamp-2" title={item.cancelReason}>{cleanSingleLineSnippet(item.cancelReason)}</span>
                        ) : item.resolvedAt ? (
                          <span className="prospecting-num">
                            完成于 {formatShanghaiDateTime(item.resolvedAt)}
                          </span>
                        ) : item.stopped ? (
                          <span className="pr-clamp-2">已命中回信或禁联规则</span>
                        ) : (
                          <span className="prospecting-muted-note">待按时手工跟进</span>
                        )}
                      </td>
                      <td className="prospecting-col-actions">
                        <div className="prospecting-row-ops">
                          {resolvable && (
                            <>
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                disabled={Boolean(busyFollowupId)}
                                onClick={() => void handleResolveFollowup(item, 'complete')}
                              >
                                <Check size={12} aria-hidden="true"/>
                                {isBusy ? '处理中…' : '标为已完成'}
                              </Btn>
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                disabled={Boolean(busyFollowupId)}
                                onClick={() => void handleResolveFollowup(item, 'dismiss')}
                              >
                                <X size={12} aria-hidden="true"/>
                                忽略
                              </Btn>
                            </>
                          )}
                          <Btn
                            quiet
                            className="prospecting-sm-btn"
                            onClick={() => openEventModal(item.leadId)}
                          >
                            登记结果
                          </Btn>
                          <Btn
                            quiet
                            className="prospecting-sm-btn"
                            onClick={() => onJumpToOutreach(item.leadId)}
                          >
                            查看开发信
                          </Btn>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="prospecting-followups-section" aria-label="人工联系日志时间线">
        <div className="prospecting-section-strip">
          <div className="prospecting-section-strip-title">
            <h2>人工联系日志</h2>
            <span className="prospecting-muted-note prospecting-num">
              共 {logs.length} 条记录
            </span>
          </div>
        </div>

        {logs.length === 0 ? (
          <div className="prospecting-state-box">
            <span className="prospecting-muted-note">
              尚无人工联系或客户反馈日志。
            </span>
          </div>
        ) : (
          <ul className="prospecting-log-list">
            {logs.map(log => {
              const kindMeta = contactLogKindMeta(log.eventKind);
              const lead = leadNameMap.get(log.leadId);
              return (
                <li
                  key={log.id}
                  className="prospecting-log-row"
                  data-log-kind={log.eventKind}
                >
                  <div className="prospecting-log-main">
                    <div className="prospecting-log-top">
                      <span className={`prospecting-chip is-${kindMeta.tone}`}>
                        {kindMeta.label}
                      </span>
                      <strong>{lead?.companyName ?? '潜客记录'}</strong>
                      {log.contactEmail && (
                        <span className="prospecting-mono prospecting-muted-note">
                          {log.contactEmail}
                        </span>
                      )}
                      {log.mailChannel && (
                        <span className="prospecting-chip is-muted">
                          {mailChannelLabel(log.mailChannel)}
                        </span>
                      )}
                      {log.providerThreadId && (
                        <span className="prospecting-mono prospecting-muted-note">
                          会话 {log.providerThreadId}
                        </span>
                      )}
                    </div>
                    {log.note && (
                      <p className="prospecting-log-note pr-clamp-2" title={log.note}>
                        {cleanSingleLineSnippet(log.note)}
                      </p>
                    )}
                  </div>
                  <span className="prospecting-log-time prospecting-num">
                    {formatShanghaiDateTime(log.occurredAt)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {eventModalOpen && leadOptions.length > 0 && (
        <RecordContactEventModal
          leads={leadOptions}
          initialLeadId={eventModalLeadId}
          onClose={() => setEventModalOpen(false)}
          onRecorded={handleEventRecorded}
        />
      )}
    </div>
  );
}
