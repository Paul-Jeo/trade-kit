import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import type {
  MarketResearchReport,
  ProspectBatch,
  ProspectBatchSummary,
  ProspectMailbox,
} from '../prospect-types';
import {useSession} from '../shared/Accounts';
import {prospectingClient} from '../shared/prospecting-client';
import {useRegisterBotContext} from '../shared/shell-chrome';
import {LinearRadarIcon} from '../shared/LinearIcons';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {readableError} from '../shared/ui-errors';
import {Btn} from '../shared/ui';
import type {GenerationSummary} from './dossier-state';
import {DossierSection} from './DossierSection';
import {FollowupsSection} from './FollowupsSection';
import {LeadsSection} from './LeadsSection';
import {OutreachSection} from './OutreachSection';
import {ResearchSection} from './ResearchSection';
import {
  PROSPECTING_TABS,
  prospectingTabPath,
  resolveProspectingRouteTab,
  resolveProspectingTab,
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
  const [error, setError] = useState('');
  const [leadPrefillQuery, setLeadPrefillQuery] = useState('');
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
  const [generation,setGeneration] = useState<GenerationSummary | null>(null);
  const [retryFailures,setRetryFailures] = useState<GenerationSummary['failed']>([]);
  const [reloadTick, setReloadTick] = useState(0);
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
      setError('');
      setLoading(false);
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
  }, []);

  const handleJumpToLeads = useCallback(
    (prefillQuery: string) => {
      setLeadPrefillQuery(prefillQuery);
      navigate(prospectingTabPath('leads'));
    },
    [navigate],
  );

  const handleClearPrefill = useCallback(() => {
    setLeadPrefillQuery('');
  }, []);

  const handleJumpToDossier = useCallback(
    (leadId: string) => {
      setSelectedDossierLeadId(leadId);
      navigate(prospectingTabPath('dossier'));
    },
    [navigate],
  );

  const handleClearDossierLeadId = useCallback(() => {
    setSelectedDossierLeadId(null);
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
    const queryLead = new URLSearchParams(location.search).get('lead');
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

  if (blocked) return null;

  function selectTab(next: ProspectingTabId) {
    navigate(prospectingTabPath(next), {replace: true});
  }

  return (
    <div className="page prospecting-page">
      <header className="page-heading prospecting-heading">
        <div className="prospecting-head-left">
          <h1 className="prospecting-head-title">
            <LinearRadarIcon size={16}/>
            <span>主动获客</span>
          </h1>
          <div className="prospecting-subtabs" role="tablist" aria-label="主动获客阶段">
            {PROSPECTING_TABS.map(tab => {
              const selected = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`prospecting-subtab${selected ? ' is-active' : ''}`}
                  onClick={() => selectTab(tab.id)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="prospecting-head-actions">
          <ShellRightPanelToggle placement="header"/>
        </div>
      </header>

      <section
        className="prospecting-panel is-workspace"
        role="tabpanel"
        aria-label={currentMeta.label}
      >
        {activeTab === 'outreach' && generation && (
          <div role="status" className={`prospecting-banner ${generation.failed.length ? 'is-warn' : 'is-info'}`}>
            <span>{generation.summary}</span>
            <div className="prospecting-banner-actions">
              {!!generation.failed.length && <Btn quiet onClick={() => {
                setRetryFailures(generation.failed);
                setGeneration(null);
                selectTab('dossier');
              }}>查看失败客户</Btn>}
              <Btn quiet onClick={() => setGeneration(null)}>关闭</Btn>
            </div>
          </div>
        )}
        {activeTab === 'research' ? (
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
          <LeadsSection
            batches={batches}
            loadingWorkspace={loading}
            workspaceError={error}
            initialQuery={leadPrefillQuery}
            onClearInitialQuery={handleClearPrefill}
            onReloadWorkspace={handleReload}
            onBatchSummaryUpsert={handleBatchSummaryUpsert}
            onJumpToDossier={handleJumpToDossier}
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
  );
}
