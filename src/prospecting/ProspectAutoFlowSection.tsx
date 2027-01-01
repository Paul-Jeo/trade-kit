import {useEffect, useMemo, useRef, useState} from 'react';
import {Check, MapPin, UserPlus} from '@phosphor-icons/react';
import type {
  FollowupQueue,
  LeadDossier,
  LeadSummary,
  ProspectAnalyticsSummary,
  ProspectBatch,
  ProspectBatchSummary,
  ProspectBucket,
  ProspectHit,
  ProspectMailbox,
  ProspectOutreachDraft,
} from '../prospect-types';
import {LinearChevronRightIcon, LinearSyncIcon} from '../shared/LinearIcons';
import {prospectingClient} from '../shared/prospecting-client';
import {useStore} from '../shared/store-context';
import {Btn, Empty} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  deriveAutoFlowStepProgress,
  isSameDraftBuffer,
  resolveAutoFlowBatchScope,
  selectAutoFlowScopedLeads,
  type AutoFlowStepIndex,
} from './autoflow-state';
import {ConvertCrmModal} from './ConvertCrmModal';
import {HitDetailModal} from './HitDetailModal';
import {
  DOSSIER_DIMENSION_META,
  dossierDimensionLabel,
  dossierStatusLabel,
  dossierStatusTone,
} from './dossier-state';
import {buildProspectBiView} from './prospect-bi-view';
import {
  ProspectAutoFlowDraftStep,
  ProspectAutoFlowMonitorStep,
  ProspectAutoFlowSendStep,
  type DraftEditBuffer,
} from './ProspectAutoFlowOutreachSteps';
import {
  PROSPECT_BUCKET_META,
  bucketMetaById,
  canRestoreExcludedHit,
  canUndoRestoredHit,
  cleanSingleLineSnippet,
  sourceModeLabel,
} from './prospecting-state';

const FLOW_STEPS = [
  {index: 0, title: '获客', unit: '候选', hint: '查看当前批次真实命中与 7 桶筛选，可进行排除项捞回或人工地图核对。'},
  {index: 1, title: '背调', unit: '通过', hint: '调用真实官网补全、背调核验与证据撤销/恢复，四维均已核实后解锁定稿。'},
  {index: 2, title: '定制开发信', unit: '草稿', hint: '批量生成或人工润色首封开发信，对照只读模型初稿；缺邮箱仅存内部草稿，绝不计为已联系。'},
  {index: 3, title: '发送', unit: '已联', hint: '逐封核查全部 9 项实时服务端硬门禁，严禁自动外发，必须由你逐封确认定稿、手工登记或绑定邮箱发送。'},
  {index: 4, title: '数据监控', unit: '回复', hint: '汇总真实发送、回复、退信与禁联状态；打开/点击暂未接入显示 —，回复/退信/禁联自动停止 D3/D7 提醒。'},
] as const;

export function ProspectAutoFlowSection({
  batches,
  leads,
  drafts,
  followupsQueue,
  analytics,
  mailbox,
  activeBatchId,
  requestedBatchId = null,
  workspaceLoadedOnce = true,
  loading,
  workspaceLoading = false,
  workspaceError = '',
  mailboxError = '',
  biRefreshing,
  biLoadedOnce = true,
  leadsError,
  outreachError,
  followupsError,
  analyticsError,
  onRefreshAll,
  onBatchUpdated,
  onOpenNewTask,
  onJumpToMaps,
  onJumpToDossier,
  onJumpToOutreach,
  onJumpToFollowups,
}: {
  batches: readonly ProspectBatchSummary[];
  leads: readonly LeadSummary[];
  drafts: readonly ProspectOutreachDraft[];
  followupsQueue: FollowupQueue | null;
  analytics: ProspectAnalyticsSummary | null;
  mailbox: ProspectMailbox | null;
  activeBatchId: string | null;
  requestedBatchId?: string | null;
  workspaceLoadedOnce?: boolean;
  loading: boolean;
  workspaceLoading?: boolean;
  workspaceError?: string;
  mailboxError?: string;
  biRefreshing: boolean;
  biLoadedOnce?: boolean;
  leadsError: string;
  outreachError: string;
  followupsError: string;
  analyticsError: string;
  onRefreshAll: () => void;
  onBatchUpdated: (batch: ProspectBatch) => void;
  onOpenNewTask: () => void;
  onJumpToMaps: () => void;
  onJumpToDossier: (leadId: string) => void;
  onJumpToOutreach: (leadId?: string) => void;
  onJumpToFollowups: (leadId?: string) => void;
}) {
  const {notify} = useStore();
  const [step, setStep] = useState<AutoFlowStepIndex>(0);
  const [batchDetailMap, setBatchDetailMap] = useState<Record<string, ProspectBatch>>({});
  const [batchLoadingId, setBatchLoadingId] = useState<string | null>(null);
  const [batchDetailErrorById, setBatchDetailErrorById] = useState<Record<string, string>>({});
  const [detailTick, setDetailTick] = useState(0);
  const loadedTickByBatchRef = useRef<Map<string, number>>(new Map());
  const [bucketFilter, setBucketFilter] = useState<'all' | ProspectBucket>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedDossier, setExpandedDossier] = useState<LeadDossier | null>(null);
  const [crmLead, setCrmLead] = useState<LeadDossier | null>(null);
  const [detailHit, setDetailHit] = useState<ProspectHit | null>(null);
  const [unsavedDrafts, setUnsavedDrafts] = useState<Record<string, DraftEditBuffer>>({});
  const stepInitRef = useRef<{batchId: string | null; userPicked: boolean; seededWithData: boolean}>({
    batchId: null,
    userPicked: false,
    seededWithData: false,
  });

  const batchScope = useMemo(
    () =>
      resolveAutoFlowBatchScope({
        requestedBatchId: requestedBatchId ?? activeBatchId,
        batches,
        workspaceLoadedOnce,
        workspaceLoading,
        workspaceError,
        allowAll: false,
      }),
    [requestedBatchId, activeBatchId, batches, workspaceLoadedOnce, workspaceLoading, workspaceError],
  );

  const currentBatch = useMemo(() => {
    if (batchScope.kind !== 'batch') return null;
    return batches.find(b => b.id === batchScope.batchId) ?? null;
  }, [batches, batchScope]);
  const currentBatchId = batchScope.kind === 'batch' ? batchScope.batchId : null;
  const batchDetail = currentBatchId ? (batchDetailMap[currentBatchId] ?? null) : null;
  const batchLoading = Boolean(currentBatchId && batchLoadingId === currentBatchId);
  const batchDetailError = currentBatchId ? (batchDetailErrorById[currentBatchId] ?? '') : '';

  const batchLeads = useMemo(
    () => selectAutoFlowScopedLeads(leads, batchScope),
    [leads, batchScope],
  );

  const draftByLeadId = useMemo(() => {
    const map = new Map<string, ProspectOutreachDraft>();
    for (const d of drafts) map.set(d.leadId, d);
    return map;
  }, [drafts]);

  const logs = useMemo(() => followupsQueue?.logs ?? [], [followupsQueue]);

  useEffect(() => {
    setBucketFilter('all');
    setExpandedDossier(null);
    setDetailHit(null);
  }, [currentBatchId]);

  useEffect(() => {
    if (!currentBatchId) return;
    if (loadedTickByBatchRef.current.get(currentBatchId) === detailTick) return;
    const controller = new AbortController();
    setBatchLoadingId(currentBatchId);
    setBatchDetailErrorById(prev => ({...prev, [currentBatchId]: ''}));
    void prospectingClient
      .batch(currentBatchId, controller.signal)
      .then(loaded => {
        if (controller.signal.aborted) return;
        loadedTickByBatchRef.current.set(loaded.id, detailTick);
        setBatchDetailMap(prev => ({...prev, [loaded.id]: loaded}));
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setBatchDetailErrorById(prev => ({
          ...prev,
          [currentBatchId]: readableError(err instanceof Error ? err.message : '', '读取当前批次命中明细失败，请重试'),
        }));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setBatchLoadingId(prev => (prev === currentBatchId ? null : prev));
        }
      });
    return () => controller.abort();
  }, [currentBatchId, detailTick]);

  const bouncedLeadIds = useMemo(() => {
    const set = new Set<string>();
    for (const log of logs) {
      if (log.eventKind === 'bounced') set.add(log.leadId);
    }
    for (const item of analytics?.bouncedLeads ?? []) set.add(item.leadId);
    return set;
  }, [logs, analytics]);

  const unsubscribedLeadIds = useMemo(() => {
    const set = new Set<string>();
    for (const log of logs) {
      if (log.eventKind === 'unsubscribed' || log.eventKind === 'refused') set.add(log.leadId);
    }
    return set;
  }, [logs]);

  const currentBatchRow = useMemo(() => {
    if (!currentBatch) return null;
    const bi = buildProspectBiView({
      batches: [currentBatch],
      leads,
      drafts,
      followupsQueue,
      analytics,
      selectedBatchId: currentBatch.id,
    });
    return bi.batchRows[0] ?? null;
  }, [currentBatch, leads, drafts, followupsQueue, analytics]);

  const progress = useMemo(
    () =>
      deriveAutoFlowStepProgress({
        batchRow: currentBatchRow,
        batchLeads,
        draftByLeadId,
        logs,
        analytics,
      }),
    [currentBatchRow, batchLeads, draftByLeadId, logs, analytics],
  );

  const dataReady =
    workspaceLoadedOnce &&
    biLoadedOnce &&
    !workspaceLoading &&
    !biRefreshing &&
    batchScope.kind !== 'pending' &&
    batchScope.kind !== 'error';

  useEffect(() => {
    if (batchScope.kind === 'pending' || batchScope.kind === 'error') return;
    const prev = stepInitRef.current;
    const batchChanged = prev.batchId !== currentBatchId;
    if (batchChanged) {
      stepInitRef.current = {
        batchId: currentBatchId,
        userPicked: false,
        seededWithData: dataReady,
      };
      setStep(progress.initialStep);
      return;
    }
    if (!prev.userPicked && !prev.seededWithData && dataReady) {
      stepInitRef.current = {...prev, seededWithData: true};
      setStep(progress.initialStep);
    }
  }, [batchScope.kind, currentBatchId, progress.initialStep, dataReady]);

  function selectStep(next: AutoFlowStepIndex) {
    stepInitRef.current = {...stepInitRef.current, userPicked: true};
    setStep(next);
  }

  function handleFullRefresh() {
    if (currentBatchId) {
      loadedTickByBatchRef.current.delete(currentBatchId);
      setBatchDetailMap(prev => {
        const next = {...prev};
        delete next[currentBatchId];
        return next;
      });
      setDetailTick(prev => prev + 1);
    }
    onRefreshAll();
  }

  const filteredHits = useMemo(() => {
    if (!batchDetail || !currentBatchId || batchDetail.id !== currentBatchId) return [];
    if (bucketFilter === 'all') return batchDetail.hits;
    return batchDetail.hits.filter(h => h.bucket === bucketFilter);
  }, [batchDetail, currentBatchId, bucketFilter]);

  async function handleStep1Exclusion(
    batchId: string,
    hitId: string,
    companyName: string,
    action: 'restore' | 'undo',
  ) {
    if (busyId) return;
    setBusyId(hitId);
    try {
      const updated = await prospectingClient.changeExclusion(batchId, hitId, action);
      setBatchDetailMap(prev => ({...prev, [updated.id]: updated}));
      onBatchUpdated(updated);
      onRefreshAll();
      notify({
        text:
          action === 'restore'
            ? `已将「${companyName}」移回新增企业`
            : `已撤销，将「${companyName}」退回排除分桶`,
        kind: action === 'restore' ? 'success' : 'info',
        ...(action === 'restore'
          ? {
              actionLabel: '撤销',
              onAction: () => {
                void handleStep1Exclusion(batchId, hitId, companyName, 'undo');
              },
            }
          : {}),
      });
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '操作失败'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleEnrich(lead: LeadSummary) {
    if (busyId) return;
    setBusyId(`enrich:${lead.id}`);
    try {
      const updated = await prospectingClient.enrichLead(lead.id);
      setExpandedDossier(updated);
      onRefreshAll();
      notify({text: `已为「${lead.companyName}」执行官网联系方式补全`, kind: 'success'});
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '补全联系方式失败'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunDossier(lead: LeadSummary) {
    if (busyId) return;
    setBusyId(`dossier:${lead.id}`);
    try {
      const updated = await prospectingClient.runDossier(lead.id, {});
      setExpandedDossier(updated);
      onRefreshAll();
      notify({text: `已完成「${lead.companyName}」公开背调刷新`, kind: 'success'});
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '背调运行失败'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleLoadEvidences(lead: LeadSummary) {
    if (expandedDossier?.id === lead.id) {
      setExpandedDossier(null);
      return;
    }
    setBusyId(`load-ev:${lead.id}`);
    try {
      const loaded = await prospectingClient.getDossier(lead.id);
      setExpandedDossier(loaded);
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '读取证据失败'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleEvidence(dossier: LeadDossier, evidenceId: string, revoke: boolean) {
    if (busyId) return;
    setBusyId(`ev:${evidenceId}`);
    try {
      const updated = revoke
        ? await prospectingClient.revokeEvidence(dossier.id, evidenceId, '自动流背调人工撤销')
        : await prospectingClient.restoreEvidence(dossier.id, evidenceId);
      setExpandedDossier(updated);
      onRefreshAll();
      notify({text: revoke ? '已撤销该条证据，已联动更新资格与门禁' : '已恢复该条证据', kind: 'info'});
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '更新证据失败'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  if (batchScope.kind === 'pending') {
    return (
      <div className="pr-box pr-waiting" role="status" data-autoflow-scope="pending">
        正在确认当前搜客任务范围，请稍候…
      </div>
    );
  }

  if (batchScope.kind === 'error') {
    return (
      <section className="pr-box" aria-label="自动流工作区加载失败" data-autoflow-scope="error">
        <div className="prospecting-banner is-danger" role="alert">
          <span>
            无法确认当前搜客任务范围（{batchScope.message}），为防止误操作其他批次企业已暂停自动流，请重试。
          </span>
          <Btn quiet className="prospecting-sm-btn" onClick={onRefreshAll}>重试</Btn>
        </div>
      </section>
    );
  }

  if (loading && batches.length === 0 && leads.length === 0) {
    return (
      <div className="pr-box pr-waiting" role="status">
        正在加载自动流工作区数据…
      </div>
    );
  }

  if (batches.length === 0 && leads.length === 0) {
    return (
      <section className="pr-box pr-zero" aria-label="自动流空状态">
        <Empty title="还没有可推进的搜客任务">
          <p className="pr-subline">先新建搜客任务获取真实候选，再在此按 5 步依次推进。</p>
          <div className="pr-empty-btns">
            <Btn primary onClick={onOpenNewTask}>新建搜客任务</Btn>
          </div>
        </Empty>
      </section>
    );
  }

  return (
    <div className="pr-stack" data-autoflow-workspace="true">
      <section className="pr-box" aria-label="五步自动流推进条">
        <div className="pr-section-head">
          <div className="pr-row pr-heading-wrap">
            <h2 className="pr-clamp-2 pr-wrap-anywhere" title={currentBatch ? currentBatch.query : undefined}>
              {currentBatch ? currentBatch.query : '全部潜客自动流'}
            </h2>
            {currentBatch && (
              <span className="prospecting-chip is-info">
                {sourceModeLabel(currentBatch.effectiveSource)}
              </span>
            )}
          </div>
          <div className="pr-row">
            <Btn quiet className="prospecting-sm-btn" onClick={handleFullRefresh}>
              <LinearSyncIcon size={13}/>
              刷新
            </Btn>
          </div>
        </div>

        <div className="pr-steps" role="group" aria-label="自动流五步">
          {FLOW_STEPS.map(item => {
            const isDone = progress.completedSteps[item.index];
            const isCurrent = !isDone && progress.initialStep === item.index;
            const isSelected = step === item.index;
            return (
              <button
                key={item.index}
                type="button"
                aria-pressed={isSelected}
                data-flow-step={item.index + 1}
                data-flow-step-done={isDone ? 'true' : 'false'}
                className={`pr-step${isDone ? ' is-done' : ''}${isCurrent ? ' is-current' : ''}`}
                onClick={() => selectStep(item.index as AutoFlowStepIndex)}
              >
                <i className="pr-step-rule" aria-hidden="true"/>
                <span className="pr-step-badge">
                  {isDone ? <Check size={13} weight="bold" aria-hidden="true"/> : item.index + 1}
                </span>
                <strong>{item.title}</strong>
                <span className="pr-step-val">
                  <b className="prospecting-num">{progress.stepCounts[item.index]}</b> {item.unit}
                </span>
              </button>
            );
          })}
        </div>

        <div className="pr-action-bar">
          <p className="pr-subline">{FLOW_STEPS[step].hint}</p>
          <div className="pr-row">
            {step > 0 && (
              <Btn
                quiet
                className="prospecting-sm-btn"
                onClick={() => selectStep((step - 1) as AutoFlowStepIndex)}
              >
                上一步
              </Btn>
            )}
            {step < 4 && (
              <Btn
                primary
                className="prospecting-sm-btn"
                onClick={() => selectStep((step + 1) as AutoFlowStepIndex)}
              >
                进入第 {step + 2} 步 · {FLOW_STEPS[step + 1].title}
                <LinearChevronRightIcon size={13}/>
              </Btn>
            )}
          </div>
        </div>
      </section>

      {step === 0 && (
        <section className="pr-box" aria-label="步骤 1 获客命中与七桶筛选">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>1. 获客命中</h2>
              <span className="pr-count prospecting-num">
                {currentBatch ? `${currentBatch.rawHitCount} 条原始记录` : `${batchLeads.length} 家企业`}
              </span>
            </div>
            <Btn quiet className="prospecting-sm-btn" onClick={onJumpToMaps}>
              <MapPin size={13} aria-hidden="true"/>
              人工地图核对（受控 Maps）
            </Btn>
          </div>

          {currentBatch && (
            <div className="pr-toolbar" role="group" aria-label="七桶筛选">
              <button
                type="button"
                className={`prospecting-bucket-btn${bucketFilter === 'all' ? ' is-active' : ''}`}
                aria-pressed={bucketFilter === 'all'}
                onClick={() => setBucketFilter('all')}
              >
                全部 <strong className="prospecting-num">{(batchDetail ?? currentBatch).rawHitCount}</strong>
              </button>
              {PROSPECT_BUCKET_META.map(meta => (
                <button
                  key={meta.id}
                  type="button"
                  className={`prospecting-bucket-btn${bucketFilter === meta.id ? ' is-active' : ''}`}
                  aria-pressed={bucketFilter === meta.id}
                  onClick={() => setBucketFilter(meta.id)}
                >
                  {meta.label} <strong className="prospecting-num">{(batchDetail ?? currentBatch).counts[meta.id]}</strong>
                </button>
              ))}
            </div>
          )}

          {batchDetailError ? (
            <div className="prospecting-banner is-danger" role="alert" data-flow-step1-error="true">
              <span>{batchDetailError}</span>
              <Btn
                quiet
                className="prospecting-sm-btn"
                onClick={() => {
                  if (!currentBatchId) return;
                  loadedTickByBatchRef.current.delete(currentBatchId);
                  setBatchDetailMap(prev => {
                    const next = {...prev};
                    delete next[currentBatchId];
                    return next;
                  });
                  setDetailTick(prev => prev + 1);
                }}
              >
                重试
              </Btn>
            </div>
          ) : batchLoading && !batchDetail ? (
            <div className="pr-waiting" role="status">正在读取批次命中明细…</div>
          ) : filteredHits.length === 0 ? (
            <p className="pr-note">当前分桶暂无命中记录，可切换分桶或进入第 2 步查看已入池企业。</p>
          ) : (
            <div className="prospecting-table-wrap">
              <table className="prospecting-table pr-cand-table">
                <colgroup>
                  <col className="pr-col-company"/>
                  <col className="pr-col-country"/>
                  <col className="pr-col-bucket"/>
                  <col className="pr-col-summary"/>
                  <col className="pr-col-actions"/>
                </colgroup>
                <thead>
                  <tr>
                    <th>企业</th>
                    <th>国家</th>
                    <th>分桶</th>
                    <th>来源摘要</th>
                    <th className="prospecting-col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHits.map(hit => {
                    const meta = bucketMetaById(hit.bucket);
                    const summaryText = cleanSingleLineSnippet(
                      hit.exclusionReason || hit.reviewReason || hit.error || hit.excerpt,
                    );
                    return (
                      <tr key={hit.id}>
                        <td>
                          <button
                            type="button"
                            className="pr-cell-btn"
                            onClick={() => setDetailHit(hit)}
                          >
                            <strong className="pr-clamp-2">{hit.companyName || '（未识别企业名）'}</strong>
                            <span className="pr-dim pr-ellipsis">{hit.domain || hit.email || '—'}</span>
                          </button>
                        </td>
                        <td>{hit.country || '—'}</td>
                        <td>
                          <span className={`prospecting-chip is-${meta.tone}`}>{meta.label}</span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="pr-cell-btn"
                            title={summaryText || undefined}
                            onClick={() => setDetailHit(hit)}
                          >
                            <span className="pr-dim pr-clamp-2">{summaryText || '—'}</span>
                          </button>
                        </td>
                        <td className="prospecting-col-actions">
                          <div className="prospecting-row-ops">
                            {canRestoreExcludedHit(hit) && currentBatch && (
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                disabled={busyId === hit.id}
                                onClick={() => void handleStep1Exclusion(currentBatch.id, hit.id, hit.companyName, 'restore')}
                              >
                                捞回新增
                              </Btn>
                            )}
                            {canUndoRestoredHit(hit) && currentBatch && (
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                disabled={busyId === hit.id}
                                onClick={() => void handleStep1Exclusion(currentBatch.id, hit.id, hit.companyName, 'undo')}
                              >
                                撤销
                              </Btn>
                            )}
                            {hit.leadId && (
                              <Btn quiet className="prospecting-sm-btn" onClick={() => selectStep(1)}>
                                去背调
                              </Btn>
                            )}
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
      )}

      {step === 1 && (
        <section className="pr-box" aria-label="步骤 2 企业背调与证据核验">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>2. 企业背调与四维核验</h2>
              <span className="pr-count prospecting-num">{batchLeads.length} 家企业</span>
            </div>
          </div>
          {batchLeads.length === 0 ? (
            <p className="pr-note">当前批次尚无活跃潜客。</p>
          ) : (
            <div className="pr-flow-list">
              {batchLeads.map(lead => {
                const isExpanded = expandedDossier?.id === lead.id;
                return (
                  <div key={lead.id} className="pr-flow-item">
                    <div className="pr-flow-item-head">
                      <div className="pr-label">
                        <div className="pr-row">
                          <strong>{lead.companyName}</strong>
                          {lead.dnc && <span className="prospecting-chip is-danger">永久禁联</span>}
                          <span className={`prospecting-chip ${lead.outreachEligibility.eligible ? 'is-ok' : 'is-warn'}`}>
                            {lead.outreachEligibility.eligible ? '四维通过' : lead.outreachEligibility.reason || '待核验'}
                          </span>
                        </div>
                        <span className="pr-dim">
                          {[lead.country, lead.domain, lead.email || '缺邮箱'].filter(Boolean).join(' · ')}
                        </span>
                      </div>

                      <div className="pr-row pr-wrap">
                        <Btn
                          quiet
                          className="prospecting-sm-btn"
                          disabled={Boolean(busyId) || (!lead.domain && !lead.sourceUrl)}
                          onClick={() => void handleEnrich(lead)}
                        >
                          {busyId === `enrich:${lead.id}` ? '补全中…' : '补全联系方式'}
                        </Btn>
                        <Btn
                          quiet
                          className="prospecting-sm-btn"
                          disabled={Boolean(busyId)}
                          onClick={() => void handleRunDossier(lead)}
                        >
                          {busyId === `dossier:${lead.id}` ? '背调中…' : '运行背调'}
                        </Btn>
                        <Btn
                          quiet
                          className="prospecting-sm-btn"
                          disabled={Boolean(busyId)}
                          onClick={() => void handleLoadEvidences(lead)}
                        >
                          {isExpanded ? '收起证据' : '核验证据'}
                        </Btn>
                        <Btn quiet className="prospecting-sm-btn" onClick={() => onJumpToDossier(lead.id)}>
                          完整档案
                        </Btn>
                      </div>
                    </div>

                    <div className="pr-dim-inline">
                      {DOSSIER_DIMENSION_META.map(dim => (
                        <span
                          key={dim.key}
                          className={`prospecting-chip is-${dossierStatusTone(lead.dimensions[dim.key])}`}
                        >
                          {dim.label}：{dossierStatusLabel(lead.dimensions[dim.key])}
                        </span>
                      ))}
                    </div>

                    {isExpanded && expandedDossier && (
                      <div className="pr-ev-inline-box">
                        <div className="pr-between">
                          <span className="pr-dim">
                            有效证据 {expandedDossier.evidences.filter(e => e.status === 'active').length} 条 · 已撤销 {expandedDossier.evidences.filter(e => e.status === 'revoked').length} 条
                          </span>
                          <Btn
                            quiet
                            className="prospecting-sm-btn"
                            disabled={Boolean(expandedDossier.linkedCrmCustomerId)}
                            onClick={() => setCrmLead(expandedDossier)}
                          >
                            <UserPlus size={13} aria-hidden="true"/>
                            {expandedDossier.linkedCrmCustomerId ? '已转入 CRM' : '转入 CRM 预览'}
                          </Btn>
                        </div>
                        {expandedDossier.evidences.length === 0 ? (
                          <p className="pr-dim">暂无证据记录，点击「运行背调」或「完整档案」补充证据。</p>
                        ) : (
                          expandedDossier.evidences.map(ev => (
                            <div key={ev.id} className="pr-review-row">
                              <span className="pr-label">
                                <span>
                                  {dossierDimensionLabel(ev.dimensionKey)} · {ev.status === 'revoked' ? '已撤销' : '有效'}
                                </span>
                                <span className="pr-dim pr-clamp-2">{cleanSingleLineSnippet(ev.excerpt) || '—'}</span>
                              </span>
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                disabled={busyId === `ev:${ev.id}`}
                                onClick={() => void handleToggleEvidence(expandedDossier, ev.id, ev.status === 'active')}
                              >
                                {ev.status === 'active' ? '撤销' : '恢复'}
                              </Btn>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {step === 2 && (
        <ProspectAutoFlowDraftStep
          batchId={currentBatchId}
          batchLeads={batchLeads}
          draftByLeadId={draftByLeadId}
          outreachLoaded={biLoadedOnce}
          outreachError={outreachError}
          biRefreshing={biRefreshing}
          bouncedLeadIds={bouncedLeadIds}
          unsubscribedLeadIds={unsubscribedLeadIds}
          unsavedDrafts={unsavedDrafts}
          onChangeUnsavedDraft={(leadId, buf) =>
            setUnsavedDrafts(prev => ({...prev, [leadId]: buf}))
          }
          onClearUnsavedDraft={(leadId, expectedSnapshot) =>
            setUnsavedDrafts(prev => {
              if (!(leadId in prev)) return prev;
              if (expectedSnapshot && !isSameDraftBuffer(prev[leadId], expectedSnapshot)) {
                return prev;
              }
              const next = {...prev};
              delete next[leadId];
              return next;
            })
          }
          onRefreshAll={handleFullRefresh}
          onJumpToOutreach={onJumpToOutreach}
        />
      )}

      {step === 3 && (
        <ProspectAutoFlowSendStep
          batchId={currentBatchId}
          batchLeads={batchLeads}
          draftByLeadId={draftByLeadId}
          mailbox={mailbox}
          bouncedLeadIds={bouncedLeadIds}
          unsubscribedLeadIds={unsubscribedLeadIds}
          workspaceLoading={workspaceLoading}
          workspaceError={workspaceError}
          mailboxError={mailboxError}
          biRefreshing={biRefreshing}
          leadsError={leadsError}
          outreachError={outreachError}
          onRefreshAll={handleFullRefresh}
          onGoToStep={next => selectStep(next)}
          onJumpToOutreach={onJumpToOutreach}
        />
      )}

      {step === 4 && (
        <ProspectAutoFlowMonitorStep
          batchLeads={batchLeads}
          followupsQueue={followupsQueue}
          analytics={analytics}
          followupsError={followupsError}
          analyticsError={analyticsError}
          mailbox={mailbox}
          contactedCount={progress.stepCounts[3]}
          repliedCount={progress.stepCounts[4]}
          onRefreshAll={handleFullRefresh}
          onJumpToFollowups={onJumpToFollowups}
        />
      )}

      {detailHit && (
        <HitDetailModal
          hit={detailHit}
          reason={cleanSingleLineSnippet(detailHit.exclusionReason || detailHit.reviewReason || detailHit.error) || '公开命中记录'}
          busy={busyId === detailHit.id}
          onClose={() => setDetailHit(null)}
          onRestore={
            currentBatch && canRestoreExcludedHit(detailHit)
              ? () => {
                  const target = detailHit;
                  setDetailHit(null);
                  void handleStep1Exclusion(currentBatch.id, target.id, target.companyName, 'restore');
                }
              : undefined
          }
          onUndo={
            currentBatch && canUndoRestoredHit(detailHit)
              ? () => {
                  const target = detailHit;
                  setDetailHit(null);
                  void handleStep1Exclusion(currentBatch.id, target.id, target.companyName, 'undo');
                }
              : undefined
          }
          onJumpToDossier={onJumpToDossier}
        />
      )}

      {crmLead && (
        <ConvertCrmModal
          lead={crmLead}
          onClose={() => setCrmLead(null)}
          onConverted={() => {
            setCrmLead(null);
            onRefreshAll();
            notify({text: '已转入 CRM 客户库', kind: 'success'});
          }}
        />
      )}
    </div>
  );
}
