import {useCallback, useEffect, useMemo, useState} from 'react';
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
import {ConvertCrmModal} from './ConvertCrmModal';
import {HitDetailModal} from './HitDetailModal';
import {
  DOSSIER_DIMENSION_META,
  dossierDimensionLabel,
  dossierStatusLabel,
  dossierStatusTone,
} from './dossier-state';
import {
  ProspectAutoFlowDraftStep,
  ProspectAutoFlowMonitorStep,
  ProspectAutoFlowSendStep,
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

type FlowStepIndex = 0 | 1 | 2 | 3 | 4;

export function ProspectAutoFlowSection({
  batches,
  leads,
  drafts,
  followupsQueue,
  analytics,
  mailbox,
  activeBatchId,
  loading,
  biRefreshing,
  leadsError,
  outreachError,
  followupsError,
  analyticsError,
  onSelectBatchId,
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
  loading: boolean;
  biRefreshing: boolean;
  leadsError: string;
  outreachError: string;
  followupsError: string;
  analyticsError: string;
  onSelectBatchId: (batchId: string) => void;
  onRefreshAll: () => void;
  onBatchUpdated: (batch: ProspectBatch) => void;
  onOpenNewTask: () => void;
  onJumpToMaps: () => void;
  onJumpToDossier: (leadId: string) => void;
  onJumpToOutreach: (leadId?: string) => void;
  onJumpToFollowups: (leadId?: string) => void;
}) {
  const {notify} = useStore();
  const [step, setStep] = useState<FlowStepIndex>(0);
  const [batchDetail, setBatchDetail] = useState<ProspectBatch | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [bucketFilter, setBucketFilter] = useState<'all' | ProspectBucket>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedDossier, setExpandedDossier] = useState<LeadDossier | null>(null);
  const [crmLead, setCrmLead] = useState<LeadDossier | null>(null);
  const [detailHit, setDetailHit] = useState<ProspectHit | null>(null);

  const currentBatch = useMemo(
    () => batches.find(b => b.id === activeBatchId) ?? batches[0] ?? null,
    [batches, activeBatchId],
  );

  const batchLeads = useMemo(() => {
    const active = leads.filter(l => l.status === 'active');
    if (!currentBatch) return active;
    const matched = active.filter(l => l.sourceBatchId === currentBatch.id);
    return matched.length > 0 ? matched : active;
  }, [leads, currentBatch]);

  const draftByLeadId = useMemo(() => {
    const map = new Map<string, ProspectOutreachDraft>();
    for (const d of drafts) map.set(d.leadId, d);
    return map;
  }, [drafts]);

  const logs = followupsQueue?.logs ?? [];

  const loadBatchDetail = useCallback(async (id: string) => {
    setBatchLoading(true);
    try {
      const loaded = await prospectingClient.batch(id);
      setBatchDetail(loaded);
      onBatchUpdated(loaded);
    } catch {
      /* keep summary visible */
    } finally {
      setBatchLoading(false);
    }
  }, [onBatchUpdated]);

  useEffect(() => {
    if (!currentBatch) {
      setBatchDetail(null);
      return;
    }
    if (batchDetail?.id === currentBatch.id) return;
    void loadBatchDetail(currentBatch.id);
  }, [currentBatch, batchDetail?.id, loadBatchDetail]);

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

  const repliedLeadIds = useMemo(() => {
    const set = new Set<string>();
    for (const log of logs) {
      if (log.eventKind === 'replied') set.add(log.leadId);
    }
    for (const item of analytics?.repliedLeads ?? []) set.add(item.leadId);
    return set;
  }, [logs, analytics]);

  const stepCounts = useMemo(() => {
    const candidates = batchLeads.length;
    const verified = batchLeads.filter(l => l.outreachEligibility.eligible).length;
    const drafted = batchLeads.filter(l => draftByLeadId.has(l.id)).length;
    const contacted = batchLeads.filter(l => {
      const d = draftByLeadId.get(l.id);
      return (
        Boolean(l.hasContacted) ||
        d?.status === 'sent' ||
        d?.status === 'manually_sent' ||
        logs.some(
          log =>
            log.leadId === l.id &&
            (log.eventKind === 'auto_sent' || log.eventKind === 'manual_first_touch'),
        )
      );
    }).length;
    const replied = batchLeads.filter(
      l => l.hasReplied || repliedLeadIds.has(l.id),
    ).length;
    return [candidates, verified, drafted, contacted, replied] as const;
  }, [batchLeads, draftByLeadId, logs, repliedLeadIds]);

  const completedSteps = useMemo(() => {
    if (stepCounts[3] > 0) return 4;
    if (stepCounts[2] > 0) return 3;
    if (stepCounts[1] > 0) return 2;
    if (stepCounts[0] > 0) return 1;
    return 0;
  }, [stepCounts]);

  const filteredHits = useMemo(() => {
    if (!batchDetail || (currentBatch && batchDetail.id !== currentBatch.id)) return [];
    if (bucketFilter === 'all') return batchDetail.hits;
    return batchDetail.hits.filter(h => h.bucket === bucketFilter);
  }, [batchDetail, currentBatch, bucketFilter]);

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
      setBatchDetail(prev => (!prev || prev.id === updated.id || currentBatch?.id === updated.id ? updated : prev));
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
          <div className="pr-row">
            <h2>{currentBatch ? currentBatch.query : '全部潜客自动流'}</h2>
            {currentBatch && (
              <span className="prospecting-chip is-info">
                {sourceModeLabel(currentBatch.effectiveSource)}
              </span>
            )}
          </div>
          <div className="pr-row">
            {batches.length > 1 && (
              <select
                aria-label="切换自动流批次"
                className="pr-select"
                value={currentBatch?.id ?? ''}
                onChange={e => onSelectBatchId(e.target.value)}
              >
                {batches.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.query}（{sourceModeLabel(b.effectiveSource)}）
                  </option>
                ))}
              </select>
            )}
            <Btn quiet className="prospecting-sm-btn" onClick={onRefreshAll}>
              <LinearSyncIcon size={13}/>
              刷新
            </Btn>
          </div>
        </div>

        <div className="pr-steps" role="tablist" aria-label="自动流五步">
          {FLOW_STEPS.map(item => {
            const isDone = completedSteps > item.index;
            const isCurrent = completedSteps === item.index;
            const isSelected = step === item.index;
            return (
              <button
                key={item.index}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-flow-step={item.index + 1}
                className={`pr-step${isDone ? ' is-done' : ''}${isCurrent ? ' is-current' : ''}`}
                onClick={() => setStep(item.index as FlowStepIndex)}
              >
                <i className="pr-step-rule" aria-hidden="true"/>
                <span className="pr-step-badge">
                  {isDone ? <Check size={13} weight="bold" aria-hidden="true"/> : item.index + 1}
                </span>
                <strong>{item.title}</strong>
                <span className="pr-step-val">
                  <b className="prospecting-num">{stepCounts[item.index]}</b> {item.unit}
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
                onClick={() => setStep((step - 1) as FlowStepIndex)}
              >
                上一步
              </Btn>
            )}
            {step < 4 && (
              <Btn
                primary
                className="prospecting-sm-btn"
                onClick={() => setStep((step + 1) as FlowStepIndex)}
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
                {batchDetail ? `${batchDetail.rawHitCount} 条原始记录` : `${batchLeads.length} 家企业`}
              </span>
            </div>
            <Btn quiet className="prospecting-sm-btn" onClick={onJumpToMaps}>
              <MapPin size={13} aria-hidden="true"/>
              人工地图核对（受控 Maps）
            </Btn>
          </div>

          {batchDetail && (
            <div className="pr-toolbar" role="group" aria-label="七桶筛选">
              <button
                type="button"
                className={`prospecting-bucket-btn${bucketFilter === 'all' ? ' is-active' : ''}`}
                aria-pressed={bucketFilter === 'all'}
                onClick={() => setBucketFilter('all')}
              >
                全部 <strong className="prospecting-num">{batchDetail.rawHitCount}</strong>
              </button>
              {PROSPECT_BUCKET_META.map(meta => (
                <button
                  key={meta.id}
                  type="button"
                  className={`prospecting-bucket-btn${bucketFilter === meta.id ? ' is-active' : ''}`}
                  aria-pressed={bucketFilter === meta.id}
                  onClick={() => setBucketFilter(meta.id)}
                >
                  {meta.label} <strong className="prospecting-num">{batchDetail.counts[meta.id]}</strong>
                </button>
              ))}
            </div>
          )}

          {batchLoading && !batchDetail ? (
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
                              <Btn quiet className="prospecting-sm-btn" onClick={() => setStep(1)}>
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
          batchLeads={batchLeads}
          draftByLeadId={draftByLeadId}
          onRefreshAll={onRefreshAll}
          onJumpToOutreach={onJumpToOutreach}
        />
      )}

      {step === 3 && (
        <ProspectAutoFlowSendStep
          batchLeads={batchLeads}
          draftByLeadId={draftByLeadId}
          mailbox={mailbox}
          bouncedLeadIds={bouncedLeadIds}
          unsubscribedLeadIds={unsubscribedLeadIds}
          biRefreshing={biRefreshing}
          leadsError={leadsError}
          outreachError={outreachError}
          onRefreshAll={onRefreshAll}
          onGoToStep={next => setStep(next)}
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
          contactedCount={stepCounts[3]}
          repliedCount={stepCounts[4]}
          onRefreshAll={onRefreshAll}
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
