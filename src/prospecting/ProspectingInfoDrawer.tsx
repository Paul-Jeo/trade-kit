import {useEffect, useRef, useState} from 'react';
import type {
  ContactEvent,
  FollowupAction,
  FollowupQueue,
  LeadDossier,
  LeadSummary,
  ProspectBatch,
  ProspectBatchSummary,
  ProspectContactLog,
} from '../prospect-types';
import {prospectingClient} from '../shared/prospecting-client';
import {readableError} from '../shared/ui-errors';
import {
  CONTACT_EVENT_META,
  PERMANENT_DNC_WARNING,
  canResolveFollowupItem,
  contactLogKindMeta,
  followupStatusMeta,
  followupStepLabel,
  formatShanghaiDateTime,
  isPermanentDncEvent,
} from './followups-state';
import {LinearCloseIcon} from './ProspectingIcons';
import {createOutreachOpId} from './outreach-state';
import {
  formatPct,
  type ProspectingOverviewMetrics,
} from './prospecting-b1-state';
import {
  EQUATION_BUCKET_ORDER,
  bucketMetaById,
  canRestoreExcludedHit,
  canUndoRestoredHit,
  sourceModeLabel,
} from './prospecting-state';

export type InfoDrawerRequest =
  | {kind: 'followup'; lead: LeadSummary}
  | {kind: 'report'; batch: ProspectBatchSummary}
  | {kind: 'method'; scopeLabel: string; metrics: ProspectingOverviewMetrics};

export function ProspectingInfoDrawer({
  request,
  followups,
  logs,
  onClose,
  onDataChanged,
  onOpenCrmConvert,
  onDrillToBatch,
  onNotify,
}: {
  request: InfoDrawerRequest;
  followups: readonly FollowupQueue['followups'][number][];
  logs: readonly ProspectContactLog[];
  onClose: () => void;
  onDataChanged: () => void;
  onOpenCrmConvert: (dossier: LeadDossier) => void;
  onDrillToBatch: (batchId: string) => void;
  onNotify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingDncKind, setPendingDncKind] = useState<ContactEvent | null>(null);
  const [dncChecked, setDncChecked] = useState(false);
  const [eventNote, setEventNote] = useState('');
  const [batchDetail, setBatchDetail] = useState<ProspectBatch | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const titleRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    titleRef.current?.focus({preventScroll: true});
    setError('');
    setPendingDncKind(null);
    setDncChecked(false);
    setEventNote('');
  }, [request]);

  const reportBatchId = request.kind === 'report' ? request.batch.id : null;
  useEffect(() => {
    if (!reportBatchId) {
      setBatchDetail(null);
      return;
    }
    const controller = new AbortController();
    setBatchLoading(true);
    void prospectingClient
      .batch(reportBatchId, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setBatchDetail(data);
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setError(readableError(err instanceof Error ? err.message : '', '读取任务明细失败'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBatchLoading(false);
      });
    return () => controller.abort();
  }, [reportBatchId]);

  async function handleResolveFollowup(id: string, action: FollowupAction) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await prospectingClient.resolveFollowup(id, action);
      onDataChanged();
      onNotify(action === 'complete' ? '已标记该步跟进完成' : '已跳过该条提醒', 'success');
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '更新跟进状态失败，请重试'));
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordEvent(leadId: string, eventKind: ContactEvent) {
    if (busy) return;
    if (isPermanentDncEvent(eventKind) && (!dncChecked || pendingDncKind !== eventKind)) {
      setPendingDncKind(eventKind);
      setDncChecked(false);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await prospectingClient.recordContactEvent(leadId, {
        opId: createOutreachOpId('contact-event'),
        eventKind,
        note: eventNote.trim() || undefined,
      });
      setPendingDncKind(null);
      setDncChecked(false);
      setEventNote('');
      onDataChanged();
      onNotify('已登记联系事件，关联 D+3 / D+7 跟进已按规则自动停止', 'success');
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '登记联系事件失败，请重试'));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenConvert(leadId: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const dossier = await prospectingClient.getDossier(leadId);
      onOpenCrmConvert(dossier);
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '读取企业详情失败，请重试'));
    } finally {
      setBusy(false);
    }
  }

  async function handleExclusionAction(batchId: string, hitId: string, action: 'restore' | 'undo') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const updated = await prospectingClient.changeExclusion(batchId, hitId, action);
      setBatchDetail(updated);
      onDataChanged();
      onNotify(action === 'restore' ? '已将排除条目移回新增企业' : '已撤销移回操作', 'info');
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '更新分桶状态失败'));
    } finally {
      setBusy(false);
    }
  }

  const title =
    request.kind === 'followup'
      ? '联系与跟进'
      : request.kind === 'report'
        ? '本轮搜客结果'
        : '获客数据口径';

  return (
    <>
      <button
        type="button"
        className="p-shade is-local"
        aria-label="关闭抽屉"
        onClick={onClose}
      />
      <section className="p-drawer" role="region" aria-labelledby="p-info-drawer-title">
        <div className="p-revhead">
          <b id="p-info-drawer-title" ref={titleRef} tabIndex={-1}>{title}</b>
          <button type="button" className="p-ico" title="关闭" aria-label="关闭" onClick={onClose}>
            <LinearCloseIcon size={15}/>
          </button>
        </div>

        <div className="p-reviewbody">
          {error && <div className="p-note is-warn" role="alert">{error}</div>}

          {request.kind === 'method' && (
            <>
              <div className="p-kv"><small>统计范围</small><span>{request.scopeLabel}（当前成员作用域）</span></div>
              <div className="p-kv">
                <small>企业回复率</small>
                <span className="p-tabular">
                  {request.metrics.repliedCount} 家已回复 ÷ {request.metrics.contactedCount} 家已联系 = {formatPct(request.metrics.repliedCount, request.metrics.contactedCount)}
                </span>
              </div>
              <div className="p-kv"><small>打开 / 点击</small><span>— / —（未接入）</span></div>
              <div className="p-note">
                按企业身份去重统计。草稿仅计入待审，绝不计入「已联系」；只有经人工确认发出或手工登记首触才计入已联系。收到回复、硬退信、退订或明确拒联后，系统自动停止 D+3 / D+7 跟进提醒。
              </div>
            </>
          )}

          {request.kind === 'report' && (
            <>
              <div className="p-between">
                <h3>{request.batch.query}</h3>
                <span className="p-pill sky">{sourceModeLabel(request.batch.effectiveSource)}</span>
              </div>
              {request.batch.fallbackReason && (
                <div className="p-note is-warn">{request.batch.fallbackReason}</div>
              )}
              <div className="p-kv"><small>原始命中</small><span className="p-tabular">{request.batch.rawHitCount} 条</span></div>
              <h3>7 桶去重结果</h3>
              {EQUATION_BUCKET_ORDER.map(bucket => {
                const counts = batchDetail?.counts ?? request.batch.counts;
                return (
                  <div key={bucket} className="p-kv">
                    <small>{bucketMetaById(bucket).label}</small>
                    <span className="p-tabular">{counts[bucket] ?? 0}</span>
                  </div>
                );
              })}

              {batchLoading ? (
                <div className="p-zerobox" role="status">正在加载命中明细…</div>
              ) : batchDetail && batchDetail.hits.some(h => canRestoreExcludedHit(h) || canUndoRestoredHit(h)) ? (
                <>
                  <h3>可复核排除项</h3>
                  {batchDetail.hits
                    .filter(h => canRestoreExcludedHit(h) || canUndoRestoredHit(h))
                    .map(hit => (
                      <div key={hit.id} className="p-rowline">
                        <div>
                          <strong>{hit.companyName}</strong>
                          <small>{hit.exclusionReason || '已人工移回新增'}</small>
                        </div>
                        {canRestoreExcludedHit(hit) ? (
                          <button
                            type="button"
                            className="p-link"
                            disabled={busy}
                            onClick={() => void handleExclusionAction(batchDetail.id, hit.id, 'restore')}
                          >
                            移回新增
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="p-link"
                            disabled={busy}
                            onClick={() => void handleExclusionAction(batchDetail.id, hit.id, 'undo')}
                          >
                            撤销移回
                          </button>
                        )}
                      </div>
                    ))}
                </>
              ) : null}
            </>
          )}

          {request.kind === 'followup' && (() => {
            const lead = request.lead;
            const leadFollowups = followups.filter(f => f.leadId === lead.id);
            const leadLogs = logs
              .filter(l => l.leadId === lead.id)
              .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

            return (
              <>
                <div className="p-between">
                  <h3>{lead.companyName}</h3>
                  <span className={`p-pill ${lead.dnc ? 'rose' : lead.linkedCrmCustomerId ? 'emerald' : 'sky'}`}>
                    {lead.dnc ? '已禁联' : lead.linkedCrmCustomerId ? '已转客户' : '跟进中'}
                  </span>
                </div>
                <div className="p-kv"><small>联系人</small><span>{[lead.contactPerson, lead.email].filter(Boolean).join(' · ') || '—'}</span></div>
                <div className="p-kv"><small>打开 / 点击</small><span>— / —（未接入）</span></div>

                <h3>D+3 / D+7 跟进排期</h3>
                {leadFollowups.length === 0 ? (
                  <p className="p-minor">暂无跟进提醒记录。</p>
                ) : (
                  leadFollowups.map(fu => {
                    const meta = followupStatusMeta(fu.status, {stopped: fu.stopped, dnc: lead.dnc});
                    const tone =
                      meta.tone === 'ok' ? 'emerald' : meta.tone === 'danger' ? 'rose' : meta.tone === 'warn' ? 'amber' : 'sky';
                    return (
                      <div key={fu.id} className="p-rowline">
                        <div>
                          <strong>{followupStepLabel(fu.stepKind)}</strong>
                          <small>
                            到期：{formatShanghaiDateTime(fu.dueAt)}
                            {fu.cancelReason ? ` · ${fu.cancelReason}` : ''}
                          </small>
                        </div>
                        <div className="p-flex">
                          <span className={`p-pill ${tone}`}>{meta.label}</span>
                          {canResolveFollowupItem(fu) && (
                            <>
                              <button
                                type="button"
                                className="p-btn"
                                disabled={busy}
                                onClick={() => void handleResolveFollowup(fu.id, 'complete')}
                              >
                                完成
                              </button>
                              <button
                                type="button"
                                className="p-link"
                                disabled={busy}
                                onClick={() => void handleResolveFollowup(fu.id, 'dismiss')}
                              >
                                跳过
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}

                <h3>登记联系事件</h3>
                <label className="p-block-label">
                  <span>事件备注（选填）</span>
                  <input
                    value={eventNote}
                    onChange={e => setEventNote(e.target.value)}
                    placeholder="记录客户回复要点或退信说明…"
                    autoComplete="off"
                  />
                </label>
                <div className="p-flexwrap p-event-btns">
                  {CONTACT_EVENT_META.map(meta => (
                    <button
                      key={meta.kind}
                      type="button"
                      className="p-btn"
                      disabled={busy}
                      onClick={() => void handleRecordEvent(lead.id, meta.kind)}
                    >
                      {meta.label}
                    </button>
                  ))}
                </div>

                {pendingDncKind && (
                  <div className="p-note is-warn" role="alert">
                    <p>{PERMANENT_DNC_WARNING}</p>
                    <label className="p-check">
                      <input
                        type="checkbox"
                        checked={dncChecked}
                        onChange={e => setDncChecked(e.target.checked)}
                      />
                      <span>我确认将该企业写入永久禁联名单</span>
                    </label>
                    <div className="p-flexwrap">
                      <button
                        type="button"
                        className="p-btn"
                        disabled={!dncChecked || busy}
                        onClick={() => void handleRecordEvent(lead.id, pendingDncKind)}
                      >
                        确认写入永久禁联
                      </button>
                      <button
                        type="button"
                        className="p-link"
                        onClick={() => {
                          setPendingDncKind(null);
                          setDncChecked(false);
                        }}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}

                <h3>联系记录</h3>
                {leadLogs.length === 0 ? (
                  <p className="p-minor">尚无联系记录。</p>
                ) : (
                  leadLogs.map(entry => {
                    const meta = contactLogKindMeta(entry.eventKind);
                    return (
                      <div key={entry.id} className="p-rowline">
                        <div>
                          <strong>{meta.label}</strong>
                          <small>
                            {formatShanghaiDateTime(entry.occurredAt)}
                            {entry.note ? ` · ${entry.note}` : ''}
                          </small>
                        </div>
                        <small className="p-minor">{entry.contactEmail}</small>
                      </div>
                    );
                  })
                )}

                {lead.linkedCrmCustomerId && (
                  <div className="p-note">已转入 CRM 客户主档，不会重复创建。</div>
                )}
              </>
            );
          })()}
        </div>

        <footer className="p-reviewfoot">
          <button type="button" className="p-btn" onClick={onClose}>
            {request.kind === 'method' ? '知道了' : '返回'}
          </button>
          {request.kind === 'report' && (
            <button
              type="button"
              className="p-btn-primary"
              onClick={() => {
                onClose();
                onDrillToBatch(request.batch.id);
              }}
            >
              筛选本轮企业
            </button>
          )}
          {request.kind === 'followup' && !request.lead.linkedCrmCustomerId && (
            <button
              type="button"
              className="p-btn-primary"
              disabled={busy}
              onClick={() => void handleOpenConvert(request.lead.id)}
            >
              预览转 CRM
            </button>
          )}
        </footer>
      </section>
    </>
  );
}
