import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import {Info, MapPin} from '@phosphor-icons/react';
import type {
  FollowupQueue,
  LeadSummary,
  MarketResearchReport,
  ProspectAnalyticsSummary,
  ProspectBatch,
  ProspectBatchSummary,
  ProspectLeadStage,
  ProspectMailbox,
  ProspectOutreachDraft,
  ProspectSource,
} from '../prospect-types';
import {useSession} from '../shared/Accounts';
import {LinearPlusIcon, LinearRadarIcon} from '../shared/LinearIcons';
import {prospectingClient} from '../shared/prospecting-client';
import {useRegisterBotContext} from '../shared/shell-chrome';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {Btn, IconBtn, Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {resolveBatchIdWithFallback} from './autoflow-state';
import type {GenerationSummary} from './dossier-state';
import {DossierSection} from './DossierSection';
import {FollowupsSection} from './FollowupsSection';
import {NewSearchTaskModal} from './NewSearchTaskModal';
import {OutreachSection} from './OutreachSection';
import {ProspectAutoFlowSection} from './ProspectAutoFlowSection';
import {ProspectBiOverview} from './ProspectBiOverview';
import {ProspectSearchHub} from './ProspectSearchHub';
import {ResearchSection} from './ResearchSection';
import {
  PROSPECTING_TABS,
  prospectingTabPath,
  resolveProspectingRouteTab,
  resolveProspectingTab,
  sourceModeLabel,
  type ProspectingTabId,
} from './prospecting-state';

export {PROSPECTING_TABS, resolveProspectingTab, type ProspectingTabId};

function toBatchSummary(batch: ProspectBatch): ProspectBatchSummary {
  const {hits: _hits, ...summary} = batch;
  return summary;
}

export function ProspectingPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const {openAccess} = useSession();
  const blocked = openAccess;

  const activeTab = resolveProspectingRouteTab(location.pathname, location.search);
  const currentMeta = useMemo(
    () => PROSPECTING_TABS.find(t => t.id === activeTab) ?? PROSPECTING_TABS[0],
    [activeTab],
  );

  const [reports, setReports] = useState<MarketResearchReport[]>([]);
  const [batches, setBatches] = useState<ProspectBatchSummary[]>([]);
  const [mailbox, setMailbox] = useState<ProspectMailbox | null>(null);
  const [mailboxError, setMailboxError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [workspaceLoadedOnce, setWorkspaceLoadedOnce] = useState(false);
  const [error, setError] = useState('');

  // Shared BI & AutoFlow real data (loaded only when overview/flow/search-analytics needs it).
  const [biLeads, setBiLeads] = useState<LeadSummary[]>([]);
  const [biDrafts, setBiDrafts] = useState<ProspectOutreachDraft[]>([]);
  const [biFollowups, setBiFollowups] = useState<FollowupQueue | null>(null);
  const [biAnalytics, setBiAnalytics] = useState<ProspectAnalyticsSummary | null>(null);
  const [biLoading, setBiLoading] = useState(false);
  const [biError, setBiError] = useState('');
  const [leadsError, setLeadsError] = useState('');
  const [outreachError, setOutreachError] = useState('');
  const [followupsError, setFollowupsError] = useState('');
  const [analyticsError, setAnalyticsError] = useState('');
  const [biLoadedOnce, setBiLoadedOnce] = useState(false);

  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(() =>
    new URLSearchParams(location.search).get('batch'),
  );
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTaskPrefill, setNewTaskPrefill] = useState('');
  const [newTaskSourceMode, setNewTaskSourceMode] = useState<ProspectSource | undefined>(undefined);
  const [newTaskPreserveQuery, setNewTaskPreserveQuery] = useState(false);
  const [autoOpenMapsBatchId, setAutoOpenMapsBatchId] = useState<string | null>(null);
  const [basisOpen, setBasisOpen] = useState(false);

  const [leadPrefillQuery, setLeadPrefillQuery] = useState('');
  const [dossierStageFilter, setDossierStageFilter] = useState<ProspectLeadStage | null>(null);
  const [selectedDossierLeadId, setSelectedDossierLeadId] = useState<string | null>(() =>
    resolveProspectingRouteTab(location.pathname, location.search) === 'dossier'
      ? new URLSearchParams(location.search).get('lead')
      : null,
  );
  const [selectedOutreachLeadId, setSelectedOutreachLeadId] = useState<string | null>(() =>
    resolveProspectingRouteTab(location.pathname, location.search) === 'outreach'
      ? new URLSearchParams(location.search).get('lead')
      : null,
  );
  const [selectedFollowupLeadId, setSelectedFollowupLeadId] = useState<string | null>(() =>
    resolveProspectingRouteTab(location.pathname, location.search) === 'followups'
      ? new URLSearchParams(location.search).get('lead')
      : null,
  );
  const [generation, setGeneration] = useState<GenerationSummary | null>(null);
  const [retryFailures, setRetryFailures] = useState<GenerationSummary['failed']>([]);
  const [reloadTick, setReloadTick] = useState(0);
  const [biTick, setBiTick] = useState(0);

  const mountedRef = useRef(true);
  const lastQueryLeadKeyRef = useRef<string>(
    (() => {
      const lead = new URLSearchParams(location.search).get('lead');
      return lead ? `${activeTab}:${lead}` : '';
    })(),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (blocked) {
      setReports([]);
      setBatches([]);
      setMailbox(null);
      setMailboxError(null);
      setBiLeads([]);
      setBiDrafts([]);
      setBiFollowups(null);
      setBiAnalytics(null);
      setError('');
      setBiError('');
      setLeadsError('');
      setOutreachError('');
      setFollowupsError('');
      setAnalyticsError('');
      setLoading(false);
      setBiLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void prospectingClient
      .workspace(controller.signal)
      .then(data => {
        if (!mountedRef.current || controller.signal.aborted) return;
        setReports(data.reports);
        setBatches(data.batches);
        setMailbox(data.mailbox ?? null);
        setMailboxError(data.mailboxError ?? null);
        setWorkspaceLoadedOnce(true);
      })
      .catch(err => {
        if (!mountedRef.current || controller.signal.aborted) return;
        setError(readableError(err instanceof Error ? err.message : '', '读取主动获客数据失败，请重试'));
      })
      .finally(() => {
        if (mountedRef.current && !controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [blocked, reloadTick]);

  const needsBiData = !blocked && (activeTab === 'overview' || activeTab === 'flow' || biTick > 0);

  useEffect(() => {
    if (!needsBiData) return;
    if (activeTab !== 'overview' && activeTab !== 'flow' && biLoadedOnce && biTick === 0) return;
    const controller = new AbortController();
    setBiLoading(true);
    setBiError('');
    setLeadsError('');
    setOutreachError('');
    setFollowupsError('');
    setAnalyticsError('');
    void Promise.allSettled([
      prospectingClient.listLeads(controller.signal),
      prospectingClient.listOutreachDrafts(controller.signal),
      prospectingClient.listFollowups(controller.signal),
      prospectingClient.getProspectAnalytics(controller.signal),
    ])
      .then(([leadsRes, draftsRes, followupsRes, analyticsRes]) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        const errorsList: string[] = [];
        if (leadsRes.status === 'fulfilled') {
          setBiLeads(leadsRes.value);
          setLeadsError('');
        } else {
          setLeadsError(readableError(leadsRes.reason instanceof Error ? leadsRes.reason.message : '', '线索列表加载失败'));
          errorsList.push('线索列表');
        }
        if (draftsRes.status === 'fulfilled') {
          setBiDrafts(draftsRes.value);
          setOutreachError('');
        } else {
          setOutreachError(readableError(draftsRes.reason instanceof Error ? draftsRes.reason.message : '', '开发信草稿加载失败'));
          errorsList.push('开发信草稿');
        }
        if (followupsRes.status === 'fulfilled') {
          setBiFollowups(followupsRes.value);
          setFollowupsError('');
        } else {
          setBiFollowups(null);
          setFollowupsError(readableError(followupsRes.reason instanceof Error ? followupsRes.reason.message : '', '跟进数据加载失败'));
          errorsList.push('跟进日志');
        }
        if (analyticsRes.status === 'fulfilled') {
          setBiAnalytics(analyticsRes.value);
          setAnalyticsError('');
        } else {
          setAnalyticsError(readableError(analyticsRes.reason instanceof Error ? analyticsRes.reason.message : '', '触达统计加载失败'));
          errorsList.push('触达统计');
        }

        if (errorsList.length > 0) {
          setBiError(`部分实时数据加载失败（${errorsList.join('、')}），已保留其余结果，请重试。`);
        }
        setBiLoadedOnce(true);
      })
      .finally(() => {
        if (mountedRef.current && !controller.signal.aborted) setBiLoading(false);
      });
    return () => controller.abort();
  }, [needsBiData, activeTab, reloadTick, biTick]);

  useRegisterBotContext(
    blocked
      ? null
      : {
          scopeKey: `prospecting:${activeTab}`,
          label: `主动获客 · ${currentMeta.label}`,
          kindLabel: '主动获客',
          summary: `当前位于主动获客「${currentMeta.label}」分栏，已有 ${reports.length} 份研究、${batches.length} 个找客批次。`,
        },
  );

  const handleReload = useCallback(() => {
    setReloadTick(prev => prev + 1);
  }, []);

  const handleReloadBi = useCallback(() => {
    setBiTick(prev => prev + 1);
  }, []);

  const handleEnsureBiData = useCallback(() => {
    setBiTick(prev => (prev === 0 ? 1 : prev));
  }, []);

  const handleSelectBatchId = useCallback(
    (nextId: string | null, opts?: {replace?: boolean}) => {
      setSelectedBatchId(nextId);
      const params = new URLSearchParams(location.search);
      if (nextId) params.set('batch', nextId);
      else params.delete('batch');
      const nextSearch = params.toString();
      const targetSearch = nextSearch ? `?${nextSearch}` : '';
      if (targetSearch !== location.search) {
        navigate({pathname: location.pathname, search: targetSearch}, {replace: opts?.replace ?? true});
      }
    },
    [location.pathname, location.search, navigate],
  );

  const handleReportCreated = useCallback((report: MarketResearchReport) => {
    setReports(prev => [report, ...prev.filter(item => item.id !== report.id)]);
  }, []);

  const handleReportUpdated = useCallback((report: MarketResearchReport) => {
    setReports(prev => prev.map(item => (item.id === report.id ? report : item)));
  }, []);

  const handleBatchSummaryUpsert = useCallback((batch: ProspectBatch) => {
    const summary = toBatchSummary(batch);
    setBatches(prev => {
      const exists = prev.some(item => item.id === summary.id);
      return exists
        ? prev.map(item => (item.id === summary.id ? summary : item))
        : [summary, ...prev];
    });
    if (biLoadedOnce) setBiTick(prev => prev + 1);
  }, [biLoadedOnce]);

  const handleJumpToLeads = useCallback(
    (prefillQuery: string) => {
      setLeadPrefillQuery(prefillQuery);
      navigate(prospectingTabPath('leads'));
      if (prefillQuery.trim()) {
        setNewTaskPrefill(prefillQuery.trim());
        setNewTaskSourceMode(undefined);
        setNewTaskOpen(true);
      }
    },
    [navigate],
  );

  const handleClearPrefill = useCallback(() => {
    setLeadPrefillQuery('');
  }, []);

  const handleJumpToFlow = useCallback(
    (batchId: string) => {
      setSelectedBatchId(batchId);
      navigate(`${prospectingTabPath('flow')}?batch=${encodeURIComponent(batchId)}`);
    },
    [navigate],
  );

  const handleJumpToDossier = useCallback(
    (leadId: string) => {
      setSelectedDossierLeadId(leadId);
      navigate(prospectingTabPath('dossier'));
    },
    [navigate],
  );

  const handleJumpToListStage = useCallback(
    (stage?: ProspectLeadStage) => {
      setDossierStageFilter(stage ?? null);
      navigate(prospectingTabPath('dossier'));
    },
    [navigate],
  );

  const handleClearDossierLeadId = useCallback(() => {
    setSelectedDossierLeadId(null);
  }, []);

  const handleClearDossierStage = useCallback(() => {
    setDossierStageFilter(null);
  }, []);

  const handleJumpToOutreach = useCallback(
    (leadId?: string) => {
      setGeneration(null);
      if (leadId) setSelectedOutreachLeadId(leadId);
      navigate(prospectingTabPath('outreach') + (leadId ? '?lead=' + encodeURIComponent(leadId) : ''));
    },
    [navigate],
  );

  const handleClearOutreachLeadId = useCallback(() => {
    setSelectedOutreachLeadId(null);
  }, []);

  const handleJumpToFollowups = useCallback(
    (leadId?: string) => {
      if (leadId) setSelectedFollowupLeadId(leadId);
      navigate(prospectingTabPath('followups'));
    },
    [navigate],
  );

  const handleClearFollowupLeadId = useCallback(() => {
    setSelectedFollowupLeadId(null);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const queryBatch = params.get('batch');
    if (queryBatch !== null) {
      setSelectedBatchId(queryBatch || null);
    } else if (activeTab === 'overview') {
      setSelectedBatchId(null);
    }

    const queryLead = params.get('lead');
    if (!queryLead) {
      lastQueryLeadKeyRef.current = '';
      return;
    }
    const key = `${activeTab}:${queryLead}`;
    if (lastQueryLeadKeyRef.current === key) return;
    lastQueryLeadKeyRef.current = key;
    if (activeTab === 'dossier') {
      setSelectedDossierLeadId(queryLead);
    } else if (activeTab === 'outreach') {
      setSelectedOutreachLeadId(queryLead);
    } else if (activeTab === 'followups') {
      setSelectedFollowupLeadId(queryLead);
    }
  }, [activeTab, location.search]);

  const batchResolution = useMemo(
    () => resolveBatchIdWithFallback(selectedBatchId, batches, activeTab === 'overview'),
    [selectedBatchId, batches, activeTab],
  );
  const effectiveActiveBatchId = batchResolution.effectiveId;

  useEffect(() => {
    if (blocked || loading || !workspaceLoadedOnce || error) return;
    if (!batchResolution.staleRequestedId) return;
    handleSelectBatchId(batchResolution.effectiveId, {replace: true});
  }, [blocked, loading, workspaceLoadedOnce, error, batchResolution, handleSelectBatchId]);

  if (blocked) return null;

  function selectTab(next: ProspectingTabId) {
    navigate(prospectingTabPath(next), {replace: true});
  }

  const isBiFramedTab = activeTab === 'overview' || activeTab === 'leads' || activeTab === 'flow';
  const showBatchSelect = activeTab === 'overview' || activeTab === 'leads' || activeTab === 'flow';

  return (
    <div className="page prospecting-page">
      <div className="pr-app">
        <header className="pr-bar">
          <div className="pr-row pr-title-row">
            <div className="pr-row pr-identity">
              <span className="pr-radar" aria-hidden="true">
                <LinearRadarIcon size={20}/>
              </span>
              <h1>主动获客</h1>
              {activeTab !== 'overview' && (
                <span className="pr-dim pr-page-sub" aria-current="page">
                  · {currentMeta.label}
                </span>
              )}
            </div>
          </div>

          <div className="pr-row pr-head-filters">
            <div className="pr-row pr-nav-extra" role="group" aria-label="辅助获客入口">
              <button
                type="button"
                className={`pr-aux-link${activeTab === 'research' ? ' is-active' : ''}`}
                aria-current={activeTab === 'research' ? 'page' : undefined}
                onClick={() => selectTab('research')}
              >
                市场调研
              </button>
              <span className="pr-divide" aria-hidden="true"/>
              <button
                type="button"
                className="pr-aux-link"
                onClick={() => {
                  setNewTaskPrefill('');
                  setNewTaskSourceMode('controlled_maps');
                  setNewTaskOpen(true);
                }}
              >
                <MapPin size={13} aria-hidden="true"/>
                人工地图核对
              </button>
              <span className="pr-divide" aria-hidden="true"/>
              <button
                type="button"
                className={`pr-aux-link${activeTab === 'outreach' ? ' is-active' : ''}`}
                aria-current={activeTab === 'outreach' ? 'page' : undefined}
                onClick={() => selectTab('outreach')}
              >
                开发信
              </button>
            </div>
            <span className="pr-divide pr-aux-sep" aria-hidden="true"/>
            {showBatchSelect && batches.length > 0 && (
              <select
                aria-label={activeTab === 'overview' ? '筛选任务' : '当前任务'}
                className="pr-select"
                value={effectiveActiveBatchId ?? ''}
                onChange={e => handleSelectBatchId(e.target.value || null, {replace: false})}
              >
                {activeTab === 'overview' && <option value="">全部任务</option>}
                {batches.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.query} · {sourceModeLabel(b.effectiveSource)}
                  </option>
                ))}
              </select>
            )}
            <IconBtn compact label="统计口径" onClick={() => setBasisOpen(true)}>
              <Info size={15} aria-hidden="true"/>
            </IconBtn>
            <Btn
              primary={activeTab !== 'flow'}
              className="prospecting-sm-btn"
              onClick={() => {
                setNewTaskPrefill('');
                setNewTaskSourceMode(undefined);
                setNewTaskPreserveQuery(false);
                setNewTaskOpen(true);
              }}
            >
              <LinearPlusIcon size={14}/>
              新建搜客任务
            </Btn>
            <ShellRightPanelToggle placement="header"/>
          </div>
        </header>

        <section
          className={`prospecting-panel is-workspace${isBiFramedTab ? ' is-bi-stage' : ' is-surface-card'}`}
          aria-label={currentMeta.label}
        >
          {activeTab === 'outreach' && generation && (
            <div role="status" className={`prospecting-banner ${generation.failed.length ? 'is-warn' : 'is-info'}`}>
              <span>{generation.summary}</span>
              <div className="prospecting-banner-actions">
                {!!generation.failed.length && (
                  <Btn
                    quiet
                    onClick={() => {
                      setRetryFailures(generation.failed);
                      setGeneration(null);
                      selectTab('dossier');
                    }}
                  >
                    查看失败客户
                  </Btn>
                )}
                <Btn quiet onClick={() => setGeneration(null)}>关闭</Btn>
              </div>
            </div>
          )}

          {activeTab === 'overview' ? (
            <ProspectBiOverview
              batches={batches}
              leads={biLeads}
              drafts={biDrafts}
              followupsQueue={biFollowups}
              analytics={biAnalytics}
              selectedBatchId={effectiveActiveBatchId}
              loading={loading || biLoading}
              biLoading={biLoading}
              error={error || biError}
              followupsError={followupsError}
              onReload={handleReload}
              onOpenNewTask={() => {
                setNewTaskPrefill('');
                setNewTaskSourceMode(undefined);
                setNewTaskPreserveQuery(false);
                setNewTaskOpen(true);
              }}
              onOpenBasis={() => setBasisOpen(true)}
              onJumpToResearch={() => selectTab('research')}
              onJumpToFlow={handleJumpToFlow}
              onJumpToList={stage => handleJumpToListStage(stage)}
              onJumpToOutreach={handleJumpToOutreach}
              onJumpToFollowups={handleJumpToFollowups}
              onJumpToDossierLead={handleJumpToDossier}
            />
          ) : activeTab === 'research' ? (
            <ResearchSection
              reports={reports}
              loading={loading}
              error={error}
              onReload={handleReload}
              onReportCreated={handleReportCreated}
              onReportUpdated={handleReportUpdated}
              onJumpToLeads={handleJumpToLeads}
            />
          ) : activeTab === 'leads' ? (
            <ProspectSearchHub
              batches={batches}
              reports={reports}
              leads={biLeads}
              drafts={biDrafts}
              followupsQueue={biFollowups}
              analytics={biAnalytics}
              activeBatchId={effectiveActiveBatchId}
              autoOpenMapsBatchId={autoOpenMapsBatchId}
              onClearAutoOpenMaps={() => setAutoOpenMapsBatchId(null)}
              loadingWorkspace={loading}
              workspaceError={error}
              leadsError={leadsError}
              biLoading={biLoading}
              onReloadBi={handleReloadBi}
              initialQuery={leadPrefillQuery}
              onClearInitialQuery={handleClearPrefill}
              onReloadWorkspace={handleReload}
              onBatchSummaryUpsert={handleBatchSummaryUpsert}
              onSelectBatchId={id => handleSelectBatchId(id, {replace: false})}
              onJumpToDossier={handleJumpToDossier}
              onJumpToFlow={handleJumpToFlow}
              onOpenNewTask={(prefill, sourceMode) => {
                setNewTaskPrefill(prefill ?? '');
                setNewTaskSourceMode(sourceMode);
                setNewTaskPreserveQuery(Boolean(prefill));
                setNewTaskOpen(true);
              }}
              onOpenNewMapsTask={() => {
                setNewTaskPrefill('');
                setNewTaskSourceMode('controlled_maps');
                setNewTaskPreserveQuery(false);
                setNewTaskOpen(true);
              }}
              onEnsureBiData={handleEnsureBiData}
            />
          ) : activeTab === 'flow' ? (
            <ProspectAutoFlowSection
              batches={batches}
              leads={biLeads}
              drafts={biDrafts}
              followupsQueue={biFollowups}
              analytics={biAnalytics}
              mailbox={mailbox}
              activeBatchId={effectiveActiveBatchId}
              loading={loading || biLoading}
              workspaceLoading={loading}
              workspaceError={error}
              mailboxError={mailboxError ?? ''}
              biRefreshing={biLoading}
              biLoadedOnce={biLoadedOnce}
              leadsError={leadsError}
              outreachError={outreachError}
              followupsError={followupsError}
              analyticsError={analyticsError}
              onRefreshAll={handleReload}
              onBatchUpdated={handleBatchSummaryUpsert}
              onOpenNewTask={() => {
                setNewTaskPrefill('');
                setNewTaskSourceMode(undefined);
                setNewTaskPreserveQuery(false);
                setNewTaskOpen(true);
              }}
              onJumpToMaps={() => selectTab('leads')}
              onJumpToDossier={handleJumpToDossier}
              onJumpToOutreach={handleJumpToOutreach}
              onJumpToFollowups={handleJumpToFollowups}
            />
          ) : activeTab === 'dossier' ? (
            <DossierSection
              initialFailures={retryFailures}
              onBatchReady={summary => {
                handleJumpToOutreach(summary.firstLeadId);
                setGeneration(summary);
                setRetryFailures([]);
              }}
              initialLeadId={selectedDossierLeadId}
              onClearInitialLeadId={handleClearDossierLeadId}
              initialStage={dossierStageFilter}
              onClearInitialStage={handleClearDossierStage}
              onJumpToLeads={() => selectTab('leads')}
              onJumpToOutreach={handleJumpToOutreach}
            />
          ) : activeTab === 'outreach' ? (
            <OutreachSection
              mailbox={mailbox}
              mailboxError={mailboxError}
              initialLeadId={selectedOutreachLeadId}
              onClearInitialLeadId={handleClearOutreachLeadId}
              onJumpToDossier={handleJumpToDossier}
              onJumpToFollowups={handleJumpToFollowups}
              onJumpToLeads={() => selectTab('leads')}
            />
          ) : (
            <FollowupsSection
              mailbox={mailbox}
              mailboxError={mailboxError}
              initialLeadId={selectedFollowupLeadId}
              onClearInitialLeadId={handleClearFollowupLeadId}
              onJumpToOutreach={handleJumpToOutreach}
            />
          )}
        </section>
      </div>

      {newTaskOpen && (
        <NewSearchTaskModal
          initialQuery={newTaskPrefill}
          initialSourceMode={newTaskSourceMode}
          initialPreserveQuery={newTaskPreserveQuery}
          onClose={() => {
            setNewTaskOpen(false);
            setNewTaskSourceMode(undefined);
            setNewTaskPreserveQuery(false);
          }}
          onCreated={(batch, openMaps, allCreated) => {
            for (const item of allCreated ?? [batch]) handleBatchSummaryUpsert(item);
            setSelectedBatchId(batch.id);
            setNewTaskOpen(false);
            setNewTaskSourceMode(undefined);
            setNewTaskPreserveQuery(false);
            if (openMaps) {
              setAutoOpenMapsBatchId(batch.id);
              navigate(`${prospectingTabPath('leads')}?batch=${encodeURIComponent(batch.id)}`, {replace: true});
            } else if (activeTab === 'leads') {
              navigate(`${prospectingTabPath('leads')}?batch=${encodeURIComponent(batch.id)}`, {replace: true});
            } else {
              handleReload();
              handleJumpToFlow(batch.id);
            }
          }}
        />
      )}

      {basisOpen && (
        <Modal
          title="统计口径与数据边界"
          subtitle="全部指标均基于当前登录账号的真实接口聚合，零虚构数据。"
          onClose={() => setBasisOpen(false)}
        >
          <dl className="pr-dl">
            <div className="pr-pair">
              <dt>数据范围</dt>
              <dd>当前仅统计登录账号本人的获客批次与潜客，按企业身份（lead.id）同批去重；跨成员团队视角待后续后端权限就绪后开放。</dd>
            </div>
            <div className="pr-pair">
              <dt>已入清单</dt>
              <dd>当前活跃且未被忽略的企业，以及已有联系记录的企业。</dd>
            </div>
            <div className="pr-pair">
              <dt>通过背调</dt>
              <dd>四维证据（企业主体、产品匹配、直接进口、联系方式）均核实通过，按历史口径包含已联系企业；实际发信前仍实时校验全部 9 项服务端硬门禁与最新背调资格。</dd>
            </div>
            <div className="pr-pair">
              <dt>已联系</dt>
              <dd>仅计入实际发出或已登记手工联系的企业，内部草稿、待定稿与发送失败草稿绝不计入。</dd>
            </div>
            <div className="pr-pair">
              <dt>企业回复率</dt>
              <dd>同批收到回复的企业数 ÷ 已联系企业数；已联系为 0 时显示 —。</dd>
            </div>
            <div className="pr-pair">
              <dt>待跟进</dt>
              <dd>已排定且未停发的 D+3 / D+7 工作日提醒，自动剔除已回复、硬退信与永久禁联企业。</dd>
            </div>
            <div className="pr-pair">
              <dt>打开 / 点击</dt>
              <dd>后端尚未接入邮件打开与点击追踪像素，统一显示 —（未接入）。</dd>
            </div>
          </dl>
        </Modal>
      )}
    </div>
  );
}
