import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import type {
  FollowupQueue,
  LeadDossier,
  LeadSummary,
  MarketResearchReport,
  ProspectAnalyticsSummary,
  ProspectBatchSummary,
  ProspectMailbox,
  ProspectOutreachDraft,
  ProspectSource,
} from '../prospect-types';
import {useSession} from '../shared/Accounts';
import {useGlobalBot} from '../shared/GlobalBotContext';
import {subscribeWorkspaceMutations} from '../shared/mutation-events';
import {prospectingClient} from '../shared/prospecting-client';
import {useRegisterBotContext, useShellChrome} from '../shared/shell-chrome';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useStore} from '../shared/store-context';
import {readableError} from '../shared/ui-errors';
import {ConvertCrmModal} from './ConvertCrmModal';
import {mergeDossierIntoLeads} from './dossier-state';
import {formatSyncRepliesFeedback} from './followups-state';
import {createOutreachOpId} from './outreach-state';
import {
  LinearEditIcon,
  LinearMenuIcon,
  ProspectingViewIcon,
} from './ProspectingIcons';
import {
  PROSPECTING_VIEW_LABELS,
  buildProspectingUrl,
  computeProspectingOverviewMetrics,
  leadNeedsVerification,
  readProspectingQuery,
  resolveProspectingView,
  type ProspectingViewId,
} from './prospecting-b1-state';
import {ProspectingDirectoryView, type DirectoryViewId} from './ProspectingDirectoryView';
import {ProspectingDraftDrawer} from './ProspectingDraftDrawer';
import {ProspectingInfoDrawer, type InfoDrawerRequest} from './ProspectingInfoDrawer';
import {ProspectingOverview, type ProspectingFailedScopes} from './ProspectingOverview';
import {ProspectingSidebar} from './ProspectingSidebar';
import {ProspectingVerifyView} from './ProspectingVerifyView';
import {PROSPECTING_TABS, resolveProspectingTab, type ProspectingTabId} from './prospecting-state';

export {PROSPECTING_TABS, resolveProspectingTab, type ProspectingTabId};

function readViewportWidth(): number {
  return typeof window !== 'undefined' ? window.innerWidth : 1440;
}

export function ProspectingPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const {openAccess} = useSession();
  const {notify} = useStore();
  const {globalBotOpen, rightPanel} = useShellChrome();
  const {updateDraft, setDetached, requestComposerFocus} = useGlobalBot();
  const blocked = openAccess;

  const activeView = resolveProspectingView(location.pathname, location.search);
  const queryParams = useMemo(() => readProspectingQuery(location.search), [location.search]);
  const selectedBatchId = queryParams.batchId;

  const [reports, setReports] = useState<MarketResearchReport[]>([]);
  const [batches, setBatches] = useState<ProspectBatchSummary[]>([]);
  const [mailbox, setMailbox] = useState<ProspectMailbox | null>(null);
  const [mailboxError, setMailboxError] = useState<string | null>(null);
  const [leads, setLeads] = useState<LeadSummary[]>([]);
  const [drafts, setDrafts] = useState<ProspectOutreachDraft[]>([]);
  const [followupQueue, setFollowupQueue] = useState<FollowupQueue>({followups: [], logs: []});
  const [analytics, setAnalytics] = useState<ProspectAnalyticsSummary | null>(null);

  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<string[]>([]);
  const [failedScopes, setFailedScopes] = useState<ProspectingFailedScopes>({});
  const [reloadTick, setReloadTick] = useState(0);

  const [treeOpen, setTreeOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [foldedGroups, setFoldedGroups] = useState<string[]>([]);
  const [showBotForm, setShowBotForm] = useState(false);
  const [viewFilter, setViewFilter] = useState<string | undefined>(undefined);
  const [sourceFilter, setSourceFilter] = useState<ProspectSource | null>(null);
  const [pendingVerifyLeadId, setPendingVerifyLeadId] = useState<string | null>(queryParams.leadId);

  const [draftDrawerLeadId, setDraftDrawerLeadId] = useState<string | null>(
    activeView === 'draft' ? queryParams.leadId : null,
  );
  const [infoDrawer, setInfoDrawer] = useState<InfoDrawerRequest | null>(null);
  const [crmModalLead, setCrmModalLead] = useState<LeadDossier | null>(null);
  const [syncingReplies, setSyncingReplies] = useState(false);

  const [viewportWidth, setViewportWidth] = useState(readViewportWidth);
  const verifyEditingRef = useRef(false);
  const deferredRefreshRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!queryParams.leadId) return;
    if (activeView === 'verify') {
      setPendingVerifyLeadId(queryParams.leadId);
    } else if (activeView === 'draft') {
      setDraftDrawerLeadId(queryParams.leadId);
    }
  }, [activeView, queryParams.leadId]);

  const triggerRefresh = useCallback(() => {
    if (verifyEditingRef.current) {
      deferredRefreshRef.current = true;
      return;
    }
    setReloadTick(prev => prev + 1);
  }, []);

  // Subscribe to real-time 'prospecting' workspace mutations emitted by vela-core MCP tools
  useEffect(() => {
    if (blocked) return;
    return subscribeWorkspaceMutations(
      () => {
        triggerRefresh();
      },
      {scopes: ['prospecting']},
    );
  }, [blocked, triggerRefresh]);

  useEffect(() => {
    if (blocked) {
      setReports([]);
      setBatches([]);
      setLeads([]);
      setDrafts([]);
      setFollowupQueue({followups: [], logs: []});
      setAnalytics(null);
      setErrors([]);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    const nextErrors: string[] = [];
    const nextFailed: ProspectingFailedScopes = {};

    void Promise.allSettled([
      prospectingClient.workspace(controller.signal),
      prospectingClient.listLeads(controller.signal),
      prospectingClient.listOutreachDrafts(controller.signal),
      prospectingClient.listFollowups(controller.signal),
      prospectingClient.getProspectAnalytics(controller.signal),
    ]).then(([wsRes, leadsRes, draftsRes, fuRes, analyticsRes]) => {
      if (!mountedRef.current || controller.signal.aborted) return;

      if (wsRes.status === 'fulfilled') {
        setReports(wsRes.value.reports);
        setBatches(wsRes.value.batches);
        setMailbox(wsRes.value.mailbox ?? null);
        setMailboxError(wsRes.value.mailboxError ?? null);
      } else {
        nextFailed.workspace = true;
        nextErrors.push(readableError(wsRes.reason instanceof Error ? wsRes.reason.message : '', '工作台任务读取失败'));
      }

      if (leadsRes.status === 'fulfilled') {
        setLeads(leadsRes.value);
      } else {
        nextFailed.leads = true;
        nextErrors.push(readableError(leadsRes.reason instanceof Error ? leadsRes.reason.message : '', '企业库读取失败'));
      }

      if (draftsRes.status === 'fulfilled') {
        setDrafts(draftsRes.value);
      } else {
        nextFailed.drafts = true;
        nextErrors.push(readableError(draftsRes.reason instanceof Error ? draftsRes.reason.message : '', '草稿列表读取失败'));
      }

      if (fuRes.status === 'fulfilled') {
        setFollowupQueue(fuRes.value);
      } else {
        nextFailed.followups = true;
        nextErrors.push(readableError(fuRes.reason instanceof Error ? fuRes.reason.message : '', '跟进与联系记录读取失败'));
      }

      if (analyticsRes.status === 'fulfilled') {
        setAnalytics(analyticsRes.value);
      } else {
        nextFailed.analytics = true;
        nextErrors.push(readableError(analyticsRes.reason instanceof Error ? analyticsRes.reason.message : '', '触达统计读取失败'));
      }

      setErrors(nextErrors);
      setFailedScopes(nextFailed);
      setLoading(false);
    });

    return () => controller.abort();
  }, [blocked, reloadTick]);

  // Close drawers on Escape key when no modal is open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('[aria-modal="true"]')) return;
      if (e.key === 'Escape') {
        if (mobileMenuOpen) setMobileMenuOpen(false);
        else if (draftDrawerLeadId) setDraftDrawerLeadId(null);
        else if (infoDrawer) setInfoDrawer(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen, draftDrawerLeadId, infoDrawer]);

  const botScopeKey = `prospecting:${activeView}`;
  useRegisterBotContext(
    blocked
      ? null
      : {
          scopeKey: botScopeKey,
          label: `主动获客 · ${PROSPECTING_VIEW_LABELS[activeView]}`,
          kindLabel: '主动获客',
          summary: `当前位于「${PROSPECTING_VIEW_LABELS[activeView]}」，共 ${batches.length} 个搜客任务、${leads.length} 家企业、${drafts.length} 封草稿。`,
        },
  );

  // Scope all records consistently by selectedBatchId so BI cards/funnel/subviews never leak across batches
  const scopedLeads = useMemo(
    () => (selectedBatchId ? leads.filter(l => l.sourceBatchId === selectedBatchId) : leads),
    [leads, selectedBatchId],
  );
  const scopedLeadIds = useMemo(() => new Set(scopedLeads.map(l => l.id)), [scopedLeads]);
  const scopedDrafts = useMemo(
    () => (selectedBatchId ? drafts.filter(d => scopedLeadIds.has(d.leadId)) : drafts),
    [drafts, selectedBatchId, scopedLeadIds],
  );
  const scopedFollowups = useMemo(
    () => (selectedBatchId ? followupQueue.followups.filter(f => scopedLeadIds.has(f.leadId)) : followupQueue.followups),
    [followupQueue.followups, selectedBatchId, scopedLeadIds],
  );
  const scopedLogs = useMemo(() => {
    const merged = followupQueue.logs.length > 0 ? followupQueue.logs : (analytics?.recentLogs ?? []);
    return selectedBatchId ? merged.filter(l => scopedLeadIds.has(l.leadId)) : merged;
  }, [followupQueue.logs, analytics?.recentLogs, selectedBatchId, scopedLeadIds]);

  const metrics = useMemo(
    () =>
      computeProspectingOverviewMetrics({
        leads: scopedLeads,
        drafts: scopedDrafts,
        followups: scopedFollowups,
        logs: scopedLogs,
        batches,
      }),
    [scopedLeads, scopedDrafts, scopedFollowups, scopedLogs, batches],
  );

  const sidebarBadges = useMemo<Partial<Record<ProspectingViewId, number>>>(
    () => ({
      verify: metrics.toVerifyCount,
      draft: metrics.pendingDraftCount,
      due: metrics.dueTotal,
    }),
    [metrics.toVerifyCount, metrics.pendingDraftCount, metrics.dueTotal],
  );

  const pushNotify = useCallback(
    (text: string, kind: 'info' | 'success' | 'error' = 'info') => {
      notify({text, kind});
    },
    [notify],
  );

  const navigateView = useCallback(
    (
      nextView: ProspectingViewId,
      opts?: {batchId?: string | null; leadId?: string | null; filter?: string},
    ) => {
      const nextBatchId = opts && 'batchId' in opts ? opts.batchId : selectedBatchId;
      const nextLeadId = opts?.leadId ?? null;
      setViewFilter(opts?.filter);
      if (nextView !== 'all') setSourceFilter(null);
      setMobileMenuOpen(false);
      setDraftDrawerLeadId(nextView === 'draft' ? nextLeadId : null);
      setInfoDrawer(null);
      if (nextView === 'verify' && nextLeadId) {
        setPendingVerifyLeadId(nextLeadId);
      }
      navigate(buildProspectingUrl(nextView, {batchId: nextBatchId, leadId: nextLeadId}));
    },
    [navigate, selectedBatchId],
  );

  const dispatchToGlobalBot = useCallback(
    (prompt?: string) => {
      setDetached(botScopeKey, false);
      if (prompt) {
        updateDraft(botScopeKey, prompt);
      }
      if (!globalBotOpen && rightPanel) {
        rightPanel.toggle();
      }
      requestComposerFocus();
    },
    [botScopeKey, setDetached, updateDraft, globalBotOpen, rightPanel, requestComposerFocus],
  );

  const handleSyncReplies = useCallback(async () => {
    if (syncingReplies) return;
    setSyncingReplies(true);
    try {
      const result = await prospectingClient.syncProspectReplies({
        opId: createOutreachOpId('sync-replies'),
        mailChannel: mailbox?.mailChannel,
      });
      pushNotify(formatSyncRepliesFeedback(result), 'success');
      triggerRefresh();
    } catch (err) {
      pushNotify(readableError(err instanceof Error ? err.message : '', '同步回信与退信失败，请重试'), 'error');
    } finally {
      setSyncingReplies(false);
    }
  }, [syncingReplies, mailbox?.mailChannel, pushNotify, triggerRefresh]);

  const handleInspectLead = useCallback(
    (leadId: string) => {
      const target = scopedLeads.find(l => l.id === leadId) ?? leads.find(l => l.id === leadId);
      if (!target) return;
      const draft = scopedDrafts.find(d => d.leadId === leadId) ?? drafts.find(d => d.leadId === leadId);
      const logsByLead = new Map([[leadId, scopedLogs.filter(l => l.leadId === leadId)]]);
      if (leadNeedsVerification(target, draft, logsByLead)) {
        navigateView('verify', {leadId});
        return;
      }
      setInfoDrawer({kind: 'followup', lead: target});
    },
    [scopedLeads, leads, scopedDrafts, drafts, scopedLogs, navigateView],
  );

  const handleSelectHs = useCallback(
    async (reportId: string, code: string, hsVersion: number) => {
      try {
        const updated = await prospectingClient.selectHs(reportId, code, hsVersion);
        setReports(prev => prev.map(r => (r.id === updated.id ? updated : r)));
        pushNotify(`已切换至 HS ${code}`, 'success');
      } catch (err) {
        pushNotify(readableError(err instanceof Error ? err.message : '', '切换 HS 编码失败'), 'error');
      }
    },
    [pushNotify],
  );

  const handleLeadUpdated = useCallback((updated: LeadDossier) => {
    setLeads(prev => mergeDossierIntoLeads(prev, updated));
  }, []);

  const handleVerifyEditingChange = useCallback((editing: boolean) => {
    verifyEditingRef.current = editing;
    if (!editing && deferredRefreshRef.current) {
      deferredRefreshRef.current = false;
      setReloadTick(prev => prev + 1);
    }
  }, []);

  if (blocked) return null;

  // Responsive branch sidebar visibility (retreats cleanly into overlay drawer at <=1160px with Bot open or <=860px without Bot)
  const canShowInlineBranch = viewportWidth >= (globalBotOpen ? 1240 : 880);
  const showInlineBranch = treeOpen && canShowInlineBranch;

  const isDeskMode = !['home', 'jobs'].includes(activeView) && (leads.length > 0 || batches.length > 0);
  const draftDrawerLead = draftDrawerLeadId
    ? (scopedLeads.find(l => l.id === draftDrawerLeadId) ?? leads.find(l => l.id === draftDrawerLeadId) ?? null)
    : null;

  const activeBatchName = selectedBatchId
    ? (batches.find(b => b.id === selectedBatchId)?.query ?? '选定任务')
    : '个人 · 全部任务';

  return (
    <div className="p-shell" data-prospecting-shell="b1">
      {showInlineBranch && (
        <ProspectingSidebar
          activeView={activeView}
          badges={sidebarBadges}
          foldedGroups={foldedGroups}
          popped={false}
          onSelectView={view => navigateView(view)}
          onToggleGroup={groupId =>
            setFoldedGroups(prev =>
              prev.includes(groupId) ? prev.filter(id => id !== groupId) : [...prev, groupId],
            )
          }
          onClose={() => setTreeOpen(false)}
        />
      )}

      {mobileMenuOpen && (
        <>
          <button
            type="button"
            className="p-shade"
            aria-label="关闭获客菜单"
            onClick={() => setMobileMenuOpen(false)}
          />
          <ProspectingSidebar
            activeView={activeView}
            badges={sidebarBadges}
            foldedGroups={foldedGroups}
            popped
            onSelectView={view => navigateView(view)}
            onToggleGroup={groupId =>
              setFoldedGroups(prev =>
                prev.includes(groupId) ? prev.filter(id => id !== groupId) : [...prev, groupId],
              )
            }
            onClose={() => setMobileMenuOpen(false)}
          />
        </>
      )}

      <div className="p-carea">
        <header className="p-topbar">
          <div className="p-title">
            {!showInlineBranch && (
              <button
                type="button"
                className="p-ico"
                title="获客菜单"
                aria-label="获客菜单"
                onClick={() => {
                  if (canShowInlineBranch) setTreeOpen(true);
                  else setMobileMenuOpen(true);
                }}
              >
                <LinearMenuIcon size={16}/>
              </button>
            )}
            <ProspectingViewIcon view={activeView} size={16}/>
            <h1>{PROSPECTING_VIEW_LABELS[activeView]}</h1>
          </div>

          <div className="p-hd">
            <select
              aria-label="任务范围"
              value={selectedBatchId ?? ''}
              data-task-filter="true"
              onChange={e => {
                const nextBatch = e.target.value || null;
                navigateView(activeView, {batchId: nextBatch});
              }}
            >
              <option value="">全部任务</option>
              {batches.map(batch => (
                <option key={batch.id} value={batch.id}>
                  {batch.query}
                </option>
              ))}
            </select>

            {(activeView === 'home' || activeView === 'jobs') && (
              <button
                type="button"
                className="p-ghost-btn"
                aria-pressed={showBotForm}
                title="手动填写四项找客条件"
                onClick={() => setShowBotForm(prev => !prev)}
              >
                <LinearEditIcon size={15}/>
                <span className="p-smallhide">{showBotForm ? '收起表单' : '手动填写'}</span>
              </button>
            )}

            <ShellRightPanelToggle placement="header"/>
          </div>
        </header>

        <div className={`p-page${isDeskMode ? ' is-desk-mode' : ''}`}>
          {errors.length > 0 && (
            <div className="p-banner is-hold" role="alert" data-prospecting-error="true">
              <span>{errors[0]}{errors.length > 1 ? `（另有 ${errors.length - 1} 项读取失败）` : ''}</span>
              <button type="button" className="p-btn" onClick={() => triggerRefresh()}>
                重试
              </button>
            </div>
          )}

          {loading && leads.length === 0 && batches.length === 0 && errors.length === 0 ? (
            <div className="p-zerobox" role="status">正在读取主动获客数据…</div>
          ) : activeView === 'home' || activeView === 'jobs' ? (
            <ProspectingOverview
              mode={activeView}
              leads={scopedLeads}
              drafts={scopedDrafts}
              followups={scopedFollowups}
              logs={scopedLogs}
              batches={batches}
              reports={reports}
              selectedBatchId={selectedBatchId}
              failedScopes={failedScopes}
              showForm={showBotForm}
              onToggleForm={setShowBotForm}
              onSubmitBotSearch={prompt => {
                setShowBotForm(false);
                dispatchToGlobalBot(prompt);
              }}
              onAskBot={() => dispatchToGlobalBot()}
              onDrilldown={(view, filter) => navigateView(view, {filter})}
              onSelectSource={src => {
                setSourceFilter(src);
                navigateView('all');
              }}
              onOpenBatchReport={batchId => {
                const found = batches.find(b => b.id === batchId);
                if (found) setInfoDrawer({kind: 'report', batch: found});
              }}
              onOpenMethod={() =>
                setInfoDrawer({kind: 'method', scopeLabel: activeBatchName, metrics})
              }
              onSelectHs={handleSelectHs}
            />
          ) : activeView === 'verify' ? (
            <div className="p-xfill">
              <ProspectingVerifyView
                leads={scopedLeads}
                drafts={scopedDrafts}
                logs={scopedLogs}
                initialLeadId={pendingVerifyLeadId}
                initialFilter={
                  viewFilter === 'conflict' || viewFilter === 'contact' || viewFilter === 'later' || viewFilter === 'missing'
                    ? viewFilter
                    : 'any'
                }
                onClearInitialLeadId={() => setPendingVerifyLeadId(null)}
                onLeadUpdated={handleLeadUpdated}
                onOpenDraft={leadId => setDraftDrawerLeadId(leadId)}
                onOpenCrmConvert={dossier => setCrmModalLead(dossier)}
                onNotify={pushNotify}
                onEditingChange={handleVerifyEditingChange}
              />
            </div>
          ) : (
            <div className="p-xfill">
              <ProspectingDirectoryView
                view={activeView as DirectoryViewId}
                leads={scopedLeads}
                drafts={scopedDrafts}
                followups={scopedFollowups}
                logs={scopedLogs}
                initialFilter={viewFilter}
                sourceFilter={sourceFilter}
                syncingReplies={syncingReplies}
                onClearSourceFilter={() => setSourceFilter(null)}
                onInspectLead={handleInspectLead}
                onOpenDraftDrawer={leadId => setDraftDrawerLeadId(leadId)}
                onOpenFollowupDrawer={leadId => {
                  const found = scopedLeads.find(l => l.id === leadId) ?? leads.find(l => l.id === leadId);
                  if (found) setInfoDrawer({kind: 'followup', lead: found});
                }}
                onSyncReplies={() => void handleSyncReplies()}
                onNotify={pushNotify}
              />
            </div>
          )}
        </div>

        {draftDrawerLead && (
          <ProspectingDraftDrawer
            lead={draftDrawerLead}
            mailbox={mailbox}
            mailboxError={mailboxError}
            listError={errors[0] ?? ''}
            onClose={() => setDraftDrawerLeadId(null)}
            onDraftChanged={triggerRefresh}
            onNotify={pushNotify}
          />
        )}

        {infoDrawer && (
          <ProspectingInfoDrawer
            request={infoDrawer}
            followups={scopedFollowups}
            logs={scopedLogs}
            onClose={() => setInfoDrawer(null)}
            onDataChanged={triggerRefresh}
            onOpenCrmConvert={dossier => setCrmModalLead(dossier)}
            onDrillToBatch={batchId => navigateView('all', {batchId})}
            onNotify={pushNotify}
          />
        )}
      </div>

      {crmModalLead && (
        <ConvertCrmModal
          lead={crmModalLead}
          onClose={() => setCrmModalLead(null)}
          onConverted={async () => {
            setCrmModalLead(null);
            setInfoDrawer(null);
            pushNotify('已按确认差异转入 CRM 客户主档', 'success');
            triggerRefresh();
          }}
          onRequireDossierRefresh={triggerRefresh}
        />
      )}
    </div>
  );
}
