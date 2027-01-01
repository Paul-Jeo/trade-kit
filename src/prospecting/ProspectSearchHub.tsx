import {useEffect, useMemo, useState} from 'react';
import {ArrowCounterClockwise, ArrowSquareOut} from '@phosphor-icons/react';
import type {
  FollowupQueue,
  LeadSummary,
  MarketResearchReport,
  ProspectAnalyticsSummary,
  ProspectBatch,
  ProspectBatchSummary,
  ProspectHit,
  ProspectOutreachDraft,
} from '../prospect-types';
import {LinearChevronRightIcon} from '../shared/LinearIcons';
import {prospectingClient} from '../shared/prospecting-client';
import {useStore} from '../shared/store-context';
import {Btn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {LeadsSection} from './LeadsSection';
import {
  buildProspectBiView,
  formatBiPercent,
  summarizeCleaningBuckets,
} from './prospect-bi-view';
import {
  canRestoreExcludedHit,
  canUndoRestoredHit,
  cleanSingleLineSnippet,
  formatShortTimestamp,
  sourceModeLabel,
} from './prospecting-state';

export type SearchSubTab = 'brief' | 'results' | 'cleaning' | 'sources' | 'review';

const SEARCH_SUBTABS: readonly {id: SearchSubTab; label: string}[] = [
  {id: 'brief', label: '客户画像'},
  {id: 'results', label: '候选结果'},
  {id: 'cleaning', label: '清洗记录'},
  {id: 'sources', label: '来源表现'},
  {id: 'review', label: '任务复盘'},
];

export function ProspectSearchHub({
  batches,
  reports,
  leads,
  drafts,
  followupsQueue,
  analytics,
  activeBatchId,
  autoOpenMapsBatchId,
  onClearAutoOpenMaps,
  loadingWorkspace,
  workspaceError,
  initialQuery,
  onClearInitialQuery,
  onReloadWorkspace,
  onBatchSummaryUpsert,
  onSelectBatchId,
  onJumpToDossier,
  onJumpToFlow,
  onOpenNewTask,
  onOpenNewMapsTask,
  onEnsureBiData,
}: {
  batches: ProspectBatchSummary[];
  reports: MarketResearchReport[];
  leads: LeadSummary[];
  drafts: ProspectOutreachDraft[];
  followupsQueue: FollowupQueue | null;
  analytics: ProspectAnalyticsSummary | null;
  activeBatchId: string | null;
  autoOpenMapsBatchId?: string | null;
  onClearAutoOpenMaps?: () => void;
  loadingWorkspace: boolean;
  workspaceError: string;
  initialQuery: string;
  onClearInitialQuery: () => void;
  onReloadWorkspace: () => void;
  onBatchSummaryUpsert: (batch: ProspectBatch) => void;
  onSelectBatchId: (batchId: string | null) => void;
  onJumpToDossier: (leadId: string) => void;
  onJumpToFlow: (batchId: string) => void;
  onOpenNewTask: (prefillQuery?: string) => void;
  onOpenNewMapsTask: () => void;
  onEnsureBiData: () => void;
}) {
  const {notify} = useStore();
  const [subTab, setSubTab] = useState<SearchSubTab>('results');
  const [batchDetail, setBatchDetail] = useState<ProspectBatch | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busyHitId, setBusyHitId] = useState<string | null>(null);

  const currentBatch = useMemo(
    () => batches.find(b => b.id === activeBatchId) ?? batches[0] ?? null,
    [batches, activeBatchId],
  );

  useEffect(() => {
    if (subTab === 'sources' || subTab === 'review') {
      onEnsureBiData();
    }
  }, [subTab, onEnsureBiData]);

  useEffect(() => {
    setBatchDetail(prev => (prev && currentBatch && prev.id === currentBatch.id ? prev : null));
  }, [currentBatch]);

  useEffect(() => {
    if (subTab !== 'cleaning' || !currentBatch) return;
    if (batchDetail?.id === currentBatch.id) return;
    const controller = new AbortController();
    setDetailLoading(true);
    void prospectingClient
      .batch(currentBatch.id, controller.signal)
      .then(loaded => {
        if (!controller.signal.aborted) setBatchDetail(loaded);
      })
      .catch(() => {
        /* keep summary counts visible */
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [subTab, currentBatch, batchDetail?.id]);

  const cleaning = useMemo(
    () => (currentBatch ? summarizeCleaningBuckets(batchDetail?.id === currentBatch.id ? batchDetail : currentBatch) : null),
    [currentBatch, batchDetail],
  );

  const biView = useMemo(
    () =>
      buildProspectBiView({
        batches,
        leads,
        drafts,
        followupsQueue,
        analytics,
        selectedBatchId: currentBatch?.id ?? null,
      }),
    [batches, leads, drafts, followupsQueue, analytics, currentBatch?.id],
  );

  const cleaningHits: ProspectHit[] = useMemo(() => {
    if (!batchDetail || !currentBatch || batchDetail.id !== currentBatch.id) return [];
    return batchDetail.hits.filter(
      h => h.bucket === 'excluded' || h.bucket === 'pending_review' || h.restoredFromExcluded,
    );
  }, [batchDetail, currentBatch]);

  async function handleCleaningAction(batchId: string, hit: ProspectHit, action: 'restore' | 'undo') {
    if (busyHitId) return;
    setBusyHitId(hit.id);
    try {
      const updated = await prospectingClient.changeExclusion(batchId, hit.id, action);
      setBatchDetail(prev => (!prev || prev.id === updated.id || currentBatch?.id === updated.id ? updated : prev));
      onBatchSummaryUpsert(updated);
      notify({
        text:
          action === 'restore'
            ? `已将「${hit.companyName}」移回新增企业`
            : `已撤销，将「${hit.companyName}」退回排除分桶`,
        kind: action === 'restore' ? 'success' : 'info',
        ...(action === 'restore'
          ? {
              actionLabel: '撤销',
              onAction: () => void handleCleaningAction(batchId, hit, 'undo'),
            }
          : {}),
      });
    } catch (err) {
      notify({
        text: readableError(err instanceof Error ? err.message : '', '操作失败，请刷新后重试'),
        kind: 'error',
      });
    } finally {
      setBusyHitId(null);
    }
  }

  return (
    <div className="pr-stack">
      {currentBatch && (
        <section className="pr-box pr-batch-summary-card" aria-label="当前搜客任务摘要">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>{currentBatch.query}</h2>
              <span className="prospecting-chip is-info">
                {sourceModeLabel(currentBatch.effectiveSource)}
              </span>
            </div>
            <div className="pr-row">
              <Btn
                quiet
                className="prospecting-sm-btn"
                onClick={() => onOpenNewTask(currentBatch.query)}
              >
                按此条件新建
              </Btn>
              <Btn
                className="prospecting-sm-btn"
                onClick={() => onJumpToFlow(currentBatch.id)}
              >
                进入自动流
                <LinearChevronRightIcon size={13}/>
              </Btn>
            </div>
          </div>
          <div className="pr-mini-info">
            <span>原始结果 <b className="prospecting-num">{currentBatch.rawHitCount} 条</b></span>
            <span>新增企业 <b className="prospecting-num">{currentBatch.counts.new_company} 家</b></span>
            <span>已知新证据 <b className="prospecting-num">{currentBatch.counts.known_new_evidence} 条</b></span>
            <span>待核 <b className="prospecting-num">{currentBatch.counts.pending_review} 条</b></span>
            <span>排除 <b className="prospecting-num">{currentBatch.counts.excluded} 条</b></span>
          </div>
        </section>
      )}

      <div className="pr-toolbar" role="group" aria-label="搜客子视图">
        <div className="pr-tabset">
          {SEARCH_SUBTABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={subTab === tab.id}
              onClick={() => setSubTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {subTab === 'results' ? (
        <div className="pr-box pr-box-flush">
          <LeadsSection
            embeddedInHub
            batches={batches}
            activeBatchId={currentBatch?.id ?? null}
            autoOpenMapsBatchId={autoOpenMapsBatchId}
            onClearAutoOpenMaps={onClearAutoOpenMaps}
            onSelectBatch={id => onSelectBatchId(id)}
            onOpenNewTask={() => onOpenNewTask(currentBatch?.query)}
            onOpenNewMapsTask={onOpenNewMapsTask}
            loadingWorkspace={loadingWorkspace}
            workspaceError={workspaceError}
            initialQuery={initialQuery}
            onClearInitialQuery={onClearInitialQuery}
            onReloadWorkspace={onReloadWorkspace}
            onBatchSummaryUpsert={batch => {
              setBatchDetail(batch);
              onBatchSummaryUpsert(batch);
            }}
            onJumpToDossier={onJumpToDossier}
          />
        </div>
      ) : subTab === 'brief' ? (
        <section className="pr-box" aria-label="搜索简报与客户画像">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>搜索简报</h2>
            </div>
            <Btn
              className="prospecting-sm-btn"
              onClick={() => onOpenNewTask(currentBatch?.query ?? '')}
            >
              按此条件新建
            </Btn>
          </div>
          {currentBatch ? (
            <dl className="pr-dl">
              <div className="pr-pair">
                <dt>检索条件</dt>
                <dd>{currentBatch.query}</dd>
              </div>
              <div className="pr-pair">
                <dt>请求来源</dt>
                <dd>{sourceModeLabel(currentBatch.sourceMode)}</dd>
              </div>
              <div className="pr-pair">
                <dt>实际生效来源</dt>
                <dd>
                  {sourceModeLabel(currentBatch.effectiveSource)}
                  {currentBatch.fallbackReason ? `（${currentBatch.fallbackReason}）` : ''}
                </dd>
              </div>
              <div className="pr-pair">
                <dt>创建时间</dt>
                <dd className="prospecting-num">{formatShortTimestamp(currentBatch.createdAt)}</dd>
              </div>
              <div className="pr-pair">
                <dt>最近市场调研</dt>
                <dd>
                  {reports[0]
                    ? `${reports[0].productName}${reports[0].region ? ` · ${reports[0].region}` : ''}${reports[0].selectedHsCode ? ` · HS ${reports[0].selectedHsCode}` : ''}`
                    : '尚未关联市场调研报告'}
                </dd>
              </div>
              <div className="pr-pair">
                <dt>定期调度</dt>
                <dd className="pr-dim">暂未接入（Wave 2 后端规划）</dd>
              </div>
            </dl>
          ) : (
            <p className="pr-note">尚无搜客任务，请先新建搜客任务或前往「候选结果」发起检索。</p>
          )}
        </section>
      ) : subTab === 'cleaning' ? (
        <section className="pr-box" aria-label="七类互斥清洗去向">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>清洗去向</h2>
              {cleaning && (
                <span className="pr-count prospecting-num">
                  {cleaning.rawHitCount} 条原始记录
                </span>
              )}
            </div>
            <Btn
              quiet
              className="prospecting-sm-btn"
              onClick={() => setSubTab('results')}
            >
              返回候选结果
            </Btn>
          </div>
          {cleaning ? (
            <>
              {cleaning.rows.map(row => (
                <div key={row.bucket} className="pr-review-row">
                  <span className="pr-key">
                    <span className={`prospecting-dot is-${row.tone}`} aria-hidden="true"/>
                    {row.label}
                  </span>
                  <span className="pr-subline">{row.description}</span>
                  <b className="prospecting-num">{row.count} 条</b>
                </div>
              ))}
              <div className="pr-pagefoot">
                <span className="prospecting-num">
                  7 类互斥对账：{cleaning.sum} / {cleaning.rawHitCount} 条
                  {cleaning.balanced ? '（一致）' : '（不一致）'}
                </span>
              </div>

              {detailLoading ? (
                <p className="pr-dim">正在加载可复核/捞回记录…</p>
              ) : cleaningHits.length > 0 ? (
                <div className="pr-cleaning-ops">
                  <h3>待核与可捞回条目（{cleaningHits.length}）</h3>
                  {cleaningHits.map(hit => {
                    const restorable = canRestoreExcludedHit(hit);
                    const undoable = canUndoRestoredHit(hit);
                    const busy = busyHitId === hit.id;
                    return (
                      <div key={hit.id} className="pr-review-row">
                        <span className="pr-label">
                          <strong className="pr-clamp-2">{hit.companyName || '（未识别企业名）'}</strong>
                          <span className="pr-dim pr-clamp-2">
                            {cleanSingleLineSnippet(hit.exclusionReason || hit.reviewReason) || (hit.restoredFromExcluded ? '已捞回新增' : '待复核')}
                          </span>
                        </span>
                        <div className="pr-row">
                          {restorable && (
                            <Btn
                              quiet
                              className="prospecting-sm-btn"
                              disabled={busy}
                              onClick={() => void handleCleaningAction(currentBatch.id, hit, 'restore')}
                            >
                              {busy ? '处理中…' : '捞回新增'}
                            </Btn>
                          )}
                          {undoable && (
                            <Btn
                              quiet
                              className="prospecting-sm-btn"
                              disabled={busy}
                              onClick={() => void handleCleaningAction(currentBatch.id, hit, 'undo')}
                            >
                              <ArrowCounterClockwise size={12} aria-hidden="true"/>
                              撤销
                            </Btn>
                          )}
                          {hit.bucket === 'excluded' && hit.hardExcluded && (
                            <span className="prospecting-hard-tag">永久禁联不可捞回</span>
                          )}
                          {hit.url && !hit.error && (
                            <a
                              href={hit.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="prospecting-ext-link"
                            >
                              出处
                              <ArrowSquareOut size={12} aria-hidden="true"/>
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="pr-note">本批次暂无待核或可捞回记录。</p>
              )}
            </>
          ) : (
            <p className="pr-note">尚无搜客批次可统计清洗去向。</p>
          )}
        </section>
      ) : subTab === 'sources' ? (
        <section className="pr-box" aria-label="来源表现">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>来源表现</h2>
              <span className="pr-count">按同批去重企业统计</span>
            </div>
          </div>
          {biView.sourceBreakdown.length === 0 ? (
            <p className="pr-note">当前批次尚无已入池去重企业。</p>
          ) : (
            <div>
              {biView.sourceBreakdown.map(row => (
                <div key={row.source} className="pr-metricline-static">
                  <span className="pr-ellipsis">{row.label}</span>
                  <span className="pr-rail" aria-hidden="true">
                    <span
                      className="pr-rail-fill"
                      style={{
                        width: `${(row.count / Math.max(1, biView.sourceBreakdown[0].count)) * 100}%`,
                        background: 'var(--brand)',
                      }}
                    />
                  </span>
                  <b className="prospecting-num">{row.count}</b>
                  <small className="prospecting-num">
                    {formatBiPercent(row.count, biView.counts.candidates)}
                  </small>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="pr-box" aria-label="任务复盘">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>任务复盘</h2>
            </div>
            {currentBatch && (
              <Btn
                className="prospecting-sm-btn"
                onClick={() => onJumpToFlow(currentBatch.id)}
              >
                进入五步工作区
              </Btn>
            )}
          </div>
          <dl className="pr-dl">
            <div className="pr-pair">
              <dt>原始返回记录</dt>
              <dd className="prospecting-num">{currentBatch?.rawHitCount ?? 0} 条</dd>
            </div>
            <div className="pr-pair">
              <dt>去重候选企业</dt>
              <dd className="prospecting-num">{biView.counts.candidates} 家</dd>
            </div>
            <div className="pr-pair">
              <dt>有效线索（已入清单）</dt>
              <dd className="prospecting-num">{biView.counts.listed} 家</dd>
            </div>
            <div className="pr-pair">
              <dt>背调通过</dt>
              <dd className="prospecting-num">{biView.counts.verified} 家</dd>
            </div>
            <div className="pr-pair">
              <dt>已联系</dt>
              <dd className="prospecting-num">{biView.counts.contacted} 家</dd>
            </div>
            <div className="pr-pair">
              <dt>有回复 / 回复率</dt>
              <dd className="prospecting-num">
                {biView.counts.replied} 家 · {biView.replyRateLabel}
              </dd>
            </div>
            <div className="pr-pair">
              <dt>打开 / 点击</dt>
              <dd className="pr-dim">—（未接入）</dd>
            </div>
          </dl>
        </section>
      )}

      {batches.length > 0 && (
        <section className="pr-box" aria-label="历史搜客任务列表">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>全部搜客任务</h2>
              <span className="pr-count prospecting-num">{batches.length} 个</span>
            </div>
          </div>
          <div className="pr-table pr-jobgrid-compact">
            <div className="pr-tr pr-th">
              <span>搜索词 / 来源</span>
              <span className="pr-num">原始命中</span>
              <span className="pr-num">新增</span>
              <span className="pr-num pr-mobile-hide">待核</span>
              <span className="pr-right">操作</span>
            </div>
            {batches.map(b => (
              <div key={b.id} className="pr-tr">
                <span className="pr-label">
                  <button
                    type="button"
                    className="pr-textlink"
                    onClick={() => onSelectBatchId(b.id)}
                  >
                    {b.query}
                  </button>
                  <span className="pr-dim">
                    {sourceModeLabel(b.effectiveSource)} · {formatShortTimestamp(b.createdAt)}
                  </span>
                </span>
                <span className="pr-num prospecting-num">{b.rawHitCount}</span>
                <span className="pr-num prospecting-num">{b.counts.new_company}</span>
                <span className="pr-num pr-mobile-hide prospecting-num">{b.counts.pending_review}</span>
                <button
                  type="button"
                  className="pr-go"
                  onClick={() => onJumpToFlow(b.id)}
                >
                  继续
                  <LinearChevronRightIcon size={13}/>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
