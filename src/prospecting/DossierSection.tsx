import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowCounterClockwise,
  ArrowSquareOut,
  EyeSlash,
  Prohibit,
  UserPlus,
  Warning,
} from '@phosphor-icons/react';
import type {
  DossierDimension,
  LeadDossier,
  LeadSummary,
  ProspectConversion,
  ProspectEvidence,
  ProspectLeadFilters,
  ProspectLeadStage,
} from '../prospect-types';
import {
  LinearAiNodeIcon,
  LinearCloseIcon,
  LinearEyeIcon,
  LinearMailIcon,
  LinearPlusIcon,
  LinearSyncIcon,
} from '../shared/LinearIcons';
import {isProspectingConflictError, prospectingClient} from '../shared/prospecting-client';
import {useShellChrome} from '../shared/shell-chrome';
import {useStore} from '../shared/store-context';
import {Btn, Empty, IconBtn, isImeComposing} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {ConvertCrmModal} from './ConvertCrmModal';
import {DossierAddEvidenceForm, DossierRunForm} from './DossierEvidenceForms';
import {
  DOSSIER_DIMENSION_META,
  describeDimensionBasis,
  describeEvidenceCascade,
  dossierDimensionLabel,
  dossierStatusLabel,
  dossierStatusTone,
  evidenceSourceLabel,
  evidenceVerdictMeta,
  commitLeadNotesDraft,
  mergeDossierIntoLeads,
  readLeadNotesDraft,
  readLeadNotesDraftMemory,
  type EvidenceCascadeNotice,
  type GenerationSummary,
  type LeadNotesDraftStore,
} from './dossier-state';
import {LeadContactCard} from './LeadContactCard';
import {LeadInboxSidebar} from './LeadInboxSidebar';
import {formatShortTimestamp} from './prospecting-state';
import {ScreeningTable} from './ScreeningTable';

export function DossierSection({
  initialLeadId,
  onClearInitialLeadId,
  initialStage,
  onClearInitialStage,
  onJumpToLeads,
  onJumpToOutreach,
  onBatchReady,
  initialFailures,
}: {
  onBatchReady: (summary: GenerationSummary) => void;
  initialFailures: GenerationSummary['failed'];
  initialLeadId: string | null;
  onClearInitialLeadId: () => void;
  initialStage?: ProspectLeadStage | null;
  onClearInitialStage?: () => void;
  onJumpToLeads: () => void;
  onJumpToOutreach?: (leadId: string) => void;
}) {
  const {notify} = useStore();
  const {rightPanel} = useShellChrome();

  const [leads, setLeads] = useState<LeadSummary[]>([]);
  const [leadsLoading, setLeadsLoading] = useState(true);
  const [leadsLoaded, setLeadsLoaded] = useState(false);
  const [leadsError, setLeadsError] = useState('');
  const [filters, setFilters] = useState<ProspectLeadFilters>(() =>
    initialStage ? {stage: initialStage} : {},
  );

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(initialLeadId);
  const [dossier, setDossier] = useState<LeadDossier | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [dossierError, setDossierError] = useState('');

  const [dimensionFilter, setDimensionFilter] = useState<'all' | DossierDimension>('all');
  const [cascadeNotice, setCascadeNotice] = useState<EvidenceCascadeNotice | null>(null);

  const [showRunForm, setShowRunForm] = useState(false);
  const [showAddEvidence, setShowAddEvidence] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesDrafts, setNotesDrafts] = useState<LeadNotesDraftStore>(readLeadNotesDraftMemory);
  const [togglingIgnore, setTogglingIgnore] = useState(false);

  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [busyEvidenceId, setBusyEvidenceId] = useState<string | null>(null);
  const [evidenceActionError, setEvidenceActionError] = useState('');

  const [crmModalOpen, setCrmModalOpen] = useState(false);

  const mountedRef = useRef(true);
  const drawerRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const currentLead = useRef(selectedLeadId);
  const dossierAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dossierAbortRef.current?.abort();
    };
  }, []);

  const loadLeads = useCallback(async (signal?: AbortSignal) => {
    setLeadsLoading(true);
    setLeadsError('');
    try {
      const list = await prospectingClient.listLeads(signal);
      if (!mountedRef.current || signal?.aborted) return;
      setLeads(list);
      setLeadsLoaded(true);
    } catch (err) {
      if (!mountedRef.current || signal?.aborted) return;
      setLeadsError(
        readableError(err instanceof Error ? err.message : '', '读取线索列表失败，请重试'),
      );
    } finally {
      if (mountedRef.current && !signal?.aborted) setLeadsLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadLeads(controller.signal);
    return () => controller.abort();
  }, [loadLeads]);

  useEffect(() => {
    if (!initialLeadId) return;
    setSelectedLeadId(initialLeadId);
    onClearInitialLeadId();
  }, [initialLeadId, onClearInitialLeadId]);

  useEffect(() => {
    if (!initialStage) return;
    setFilters(prev => ({...prev, stage: initialStage}));
    onClearInitialStage?.();
  }, [initialStage, onClearInitialStage]);

  useEffect(() => {
    if (leadsLoaded && selectedLeadId && !leads.some(l => l.id === selectedLeadId)) {
      setSelectedLeadId(null);
      notify({text: '客户不在当前列表，请重新选择', kind: 'info'});
    }
  }, [leadsLoaded, leads, selectedLeadId, notify]);

  const countries = useMemo(
    () => [...new Set(leads.map(l => l.country ?? '').filter(Boolean))].sort(),
    [leads],
  );

  function closeDossier() {
    setSelectedLeadId(null);
    requestAnimationFrame(() => triggerRef.current?.focus({preventScroll: true}));
  }

  const loadDossier = useCallback(async (leadId: string) => {
    dossierAbortRef.current?.abort();
    const controller = new AbortController();
    dossierAbortRef.current = controller;
    setDossierLoading(true);
    setDossierError('');
    try {
      const loaded = await prospectingClient.getDossier(leadId, controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      setDossier(loaded);
      setLeads(prev => mergeDossierIntoLeads(prev, loaded));
      setNotesDrafts(prev => commitLeadNotesDraft(prev, loaded, prev[loaded.id] ?? ''));
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setDossierError(
        readableError(err instanceof Error ? err.message : '', '读取企业详情失败，请重试'),
      );
    } finally {
      if (mountedRef.current && !controller.signal.aborted) {
        setDossierLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    currentLead.current = selectedLeadId;
    setDossier(null);
    dossierAbortRef.current?.abort();
    if (!selectedLeadId) return;
    drawerRef.current?.focus({preventScroll: true});
    setDimensionFilter('all');
    setCascadeNotice(null);
    setRevokingId(null);
    setRevokeReason('');
    setEvidenceActionError('');
    setShowRunForm(false);
    setShowAddEvidence(false);
    setCrmModalOpen(false);
    void loadDossier(selectedLeadId);
  }, [selectedLeadId, loadDossier]);

  function syncDossierResult(next: LeadDossier) {
    if (currentLead.current === next.id) setDossier(next);
    setLeads(prev => mergeDossierIntoLeads(prev, next));
    void loadLeads();
  }

  async function handleEnrichLead() {
    if (!dossier || enriching) return;
    setEnriching(true);
    setDossierError('');
    try {
      const updated = await prospectingClient.enrichLead(dossier.id);
      if (!mountedRef.current || currentLead.current !== updated.id) return;
      syncDossierResult(updated);
      notify({
        text: updated.email || updated.phone || updated.whatsapp
          ? '已从官网与联系页补全联系方式'
          : '已读取官网，暂未发现公开邮箱或电话',
        kind: updated.email || updated.phone || updated.whatsapp ? 'success' : 'info',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setDossierError(readableError(err instanceof Error ? err.message : '', '自动补全联系方式失败，请稍后重试'));
    } finally {
      if (mountedRef.current) setEnriching(false);
    }
  }

  function handleNotesDraftChange(value: string) {
    if (!dossier) return;
    setNotesDrafts(prev => commitLeadNotesDraft(prev, dossier, value));
  }

  async function handleSaveNotes(notes: string) {
    if (!dossier || savingNotes) return;
    setSavingNotes(true);
    try {
      const updated = await prospectingClient.updateLead(dossier.id, {notes});
      if (!mountedRef.current || currentLead.current !== updated.id) return;
      syncDossierResult(updated);
      setNotesDrafts(prev => commitLeadNotesDraft(prev, updated, updated.notes ?? ''));
      notify({text: '备注已保存', kind: 'success'});
    } catch (err) {
      if (!mountedRef.current) return;
      notify({text: readableError(err instanceof Error ? err.message : '', '保存备注失败，请重试'), kind: 'error'});
    } finally {
      if (mountedRef.current) setSavingNotes(false);
    }
  }

  async function handleToggleIgnore() {
    if (!dossier || togglingIgnore) return;
    setTogglingIgnore(true);
    try {
      const nextIgnored = !dossier.ignored;
      const updated = await prospectingClient.updateLead(dossier.id, {ignored: nextIgnored});
      if (!mountedRef.current || currentLead.current !== updated.id) return;
      syncDossierResult(updated);
      notify({text: nextIgnored ? '已移入忽略分组' : '已恢复至正常线索', kind: 'info'});
    } catch (err) {
      if (!mountedRef.current) return;
      notify({text: readableError(err instanceof Error ? err.message : '', '更新状态失败，请重试'), kind: 'error'});
    } finally {
      if (mountedRef.current) setTogglingIgnore(false);
    }
  }

  function handleOpenBot() {
    if (rightPanel && !rightPanel.open) {
      rightPanel.toggle();
    }
  }

  async function handleConfirmRevoke(item: ProspectEvidence) {
    if (!dossier || busyEvidenceId) return;
    const before = dossier;
    const reason = revokeReason.trim() || '人工撤销';
    setBusyEvidenceId(item.id);
    setEvidenceActionError('');
    try {
      const updated = await prospectingClient.revokeEvidence(dossier.id, item.id, reason);
      if (!mountedRef.current || currentLead.current !== updated.id) return;
      syncDossierResult(updated);
      const notice = describeEvidenceCascade(before, updated, 'revoke', item.id, item.dimensionKey);
      setCascadeNotice(notice);
      setRevokingId(null);
      setRevokeReason('');
      notify({text: notice.message, kind: 'info'});
    } catch (err) {
      if (!mountedRef.current || currentLead.current !== dossier.id) return;
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '撤销证据失败，请刷新后重试',
      );
      setEvidenceActionError(msg);
      if (isProspectingConflictError(err)) {
        void loadDossier(dossier.id);
      }
    } finally {
      if (mountedRef.current) setBusyEvidenceId(null);
    }
  }

  async function handleRestoreEvidence(item: ProspectEvidence) {
    if (!dossier || busyEvidenceId) return;
    const before = dossier;
    setBusyEvidenceId(item.id);
    setEvidenceActionError('');
    try {
      const updated = await prospectingClient.restoreEvidence(dossier.id, item.id);
      if (!mountedRef.current || currentLead.current !== updated.id) return;
      syncDossierResult(updated);
      const notice = describeEvidenceCascade(before, updated, 'restore', item.id, item.dimensionKey);
      setCascadeNotice(notice);
      notify({text: notice.message, kind: 'success'});
    } catch (err) {
      if (!mountedRef.current || currentLead.current !== dossier.id) return;
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '恢复证据失败，请刷新后重试',
      );
      setEvidenceActionError(msg);
      if (isProspectingConflictError(err)) {
        void loadDossier(dossier.id);
      }
    } finally {
      if (mountedRef.current) setBusyEvidenceId(null);
    }
  }

  async function handleCrmConverted(receipt: ProspectConversion) {
    setCrmModalOpen(false);
    const activeId = dossier?.id ?? receipt.leadId;
    await Promise.all([loadDossier(activeId), loadLeads()]);
    notify({
      text:
        receipt.mode === 'create_new'
          ? '已新建 CRM 客户并完成关联'
          : '已关联至现有 CRM 客户并按确认结果更新',
      kind: 'success',
    });
  }

  const evidenceCounts = useMemo(() => {
    const list = dossier?.evidences ?? [];
    let active = 0;
    let revoked = 0;
    for (const item of list) {
      if (item.status === 'active') active++;
      else revoked++;
    }
    return {total: list.length, active, revoked};
  }, [dossier]);

  const visibleEvidences = useMemo(() => {
    if (!dossier) return [];
    if (dimensionFilter === 'all') return dossier.evidences;
    return dossier.evidences.filter(item => item.dimensionKey === dimensionFilter);
  }, [dossier, dimensionFilter]);

  const cascadeEvidence = useMemo(() => {
    if (!cascadeNotice || !dossier) return null;
    return dossier.evidences.find(item => item.id === cascadeNotice.evidenceId) ?? null;
  }, [cascadeNotice, dossier]);

  if (leadsError && leads.length === 0) {
    return (
      <div className="prospecting-dossier-shell">
        <div className="prospecting-banner is-danger" role="alert">
          <span>{leadsError}</span>
          <Btn quiet onClick={() => void loadLeads()}>
            重试
          </Btn>
        </div>
      </div>
    );
  }

  if (leadsLoading && leads.length === 0) {
    return (
      <div className="prospecting-state-box" role="status">
        正在读取线索列表…
      </div>
    );
  }

  if (leads.length === 0) {
    return (
      <div className="prospecting-state-box">
        <Empty title="暂无潜客线索">
          <div className="prospecting-empty-actions">
            <Btn primary onClick={onJumpToLeads}>
              发现新客户
            </Btn>
          </div>
        </Empty>
      </div>
    );
  }

  const isLinked = Boolean(dossier?.linkedCrmCustomerId);
  const canEnrich = Boolean(dossier?.domain || dossier?.sourceUrl);

  return (
    <div className="prospecting-dossier-shell">
      {leadsError && (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{leadsError}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={() => void loadLeads()}>
            重试
          </Btn>
        </div>
      )}

      <div className={`prospecting-cw-3pane${selectedLeadId ? ' has-detail' : ''}`}>
        <LeadInboxSidebar
          leads={leads}
          filters={filters}
          countries={countries}
          disabled={leadsLoading && !leadsLoaded}
          onChangeFilters={setFilters}
          onDiscover={onJumpToLeads}
        />

        <ScreeningTable
          leads={leads}
          filters={filters}
          loading={leadsLoading}
          activeId={selectedLeadId}
          onChangeFilters={setFilters}
          onOpen={id => {
            triggerRef.current = document.activeElement as HTMLElement;
            setSelectedLeadId(id);
          }}
          onReload={() => void loadLeads()}
          onReady={onBatchReady}
          initialFailures={initialFailures}
        />

        <article
          ref={drawerRef}
          tabIndex={-1}
          key={selectedLeadId ?? 'empty'}
          onKeyDown={e => {
            if (selectedLeadId && e.key === 'Escape' && !crmModalOpen && !e.defaultPrevented && !isImeComposing(e)) {
              e.preventDefault();
              closeDossier();
            }
          }}
          className="prospecting-dossier-detail"
          aria-label="企业背调详情"
        >
          {!selectedLeadId ? (
            <div className="prospecting-cw-detail-empty">
              <Empty title="选择一条线索查看详情"/>
            </div>
          ) : dossierError && !dossier ? (
            <div className="prospecting-banner is-danger" role="alert">
              <span>{dossierError}</span>
              <Btn quiet className="prospecting-sm-btn" onClick={() => void loadDossier(selectedLeadId)}>
                重试
              </Btn>
            </div>
          ) : dossierLoading && !dossier ? (
            <div className="prospecting-state-box" role="status">
              正在读取企业档案…
            </div>
          ) : dossier && dossier.id === selectedLeadId ? (
            <>
              <header className="prospecting-cw-detail-head">
                <div className="prospecting-cw-detail-title">
                  <div className="prospecting-detail-title-row">
                    <h3>{dossier.companyName}</h3>
                    {dossier.dnc && (
                      <span className="prospecting-chip is-danger">永久禁联</span>
                    )}
                    {dossier.outreachEligibility.eligible ? (
                      <span className="prospecting-chip is-ok">开发信可定稿</span>
                    ) : (
                      <span className={`prospecting-chip ${dossier.dnc ? 'is-danger' : 'is-warn'}`}>
                        开发信定稿受阻
                      </span>
                    )}
                    {dossier.linkedCrm ? (
                      <span className="prospecting-chip is-info">
                        已关联 CRM：{dossier.linkedCrm.name}
                      </span>
                    ) : dossier.linkedCrmCustomerId ? (
                      <span className="prospecting-chip is-info">已转入 CRM</span>
                    ) : null}
                  </div>
                  {!dossier.outreachEligibility.eligible && dossier.outreachEligibility.reason && (
                    <p className="prospecting-eligibility-note">
                      待补齐：{dossier.outreachEligibility.reason}
                    </p>
                  )}
                </div>

                <div className="prospecting-cw-head-ops">
                  {onJumpToOutreach && (
                    <Btn
                      primary
                      className="prospecting-sm-btn"
                      disabled={dossier.id !== selectedLeadId || dossier.dnc}
                      onClick={() => onJumpToOutreach(dossier.id)}
                    >
                      <LinearMailIcon size={14}/>
                      写开发信
                    </Btn>
                  )}
                  <IconBtn
                    compact
                    label={isLinked ? '已转入 CRM' : '转入 CRM'}
                    disabled={isLinked}
                    onClick={() => setCrmModalOpen(true)}
                  >
                    <UserPlus size={15} aria-hidden="true"/>
                  </IconBtn>
                  {canEnrich && (
                    <IconBtn
                      compact
                      label={enriching ? '正在补全联系方式' : '补全联系方式'}
                      disabled={enriching}
                      onClick={() => void handleEnrichLead()}
                    >
                      <LinearSyncIcon size={15}/>
                    </IconBtn>
                  )}
                  {rightPanel && (
                    <IconBtn compact label="打开 Bot" onClick={handleOpenBot}>
                      <LinearAiNodeIcon size={15}/>
                    </IconBtn>
                  )}
                  <IconBtn
                    compact
                    label={dossier.ignored ? '恢复线索' : '忽略'}
                    disabled={togglingIgnore}
                    onClick={() => void handleToggleIgnore()}
                  >
                    {dossier.ignored ? <LinearEyeIcon size={15}/> : <EyeSlash size={15} aria-hidden="true"/>}
                  </IconBtn>
                  <IconBtn compact label="关闭背调" onClick={closeDossier}>
                    <LinearCloseIcon size={15}/>
                  </IconBtn>
                </div>
              </header>

              {dossierError && (
                <div className="prospecting-banner is-danger" role="alert">
                  <span>{dossierError}</span>
                  <Btn quiet className="prospecting-sm-btn" onClick={() => void loadDossier(dossier.id)}>
                    刷新
                  </Btn>
                </div>
              )}

              {dossier.dnc && (
                <div className="prospecting-banner is-danger" role="status">
                  <div className="prospecting-banner-lead">
                    <Prohibit size={15} weight="fill" aria-hidden="true"/>
                    <span>
                      <strong>永久禁联：</strong>
                      该企业已登记退订或拒联，开发信定稿资格永久关闭；如转入 CRM 将同步写入禁联状态。
                    </span>
                  </div>
                </div>
              )}

              <LeadContactCard
                lead={dossier}
                notesDraft={readLeadNotesDraft(notesDrafts, dossier)}
                savingNotes={savingNotes}
                onNotesDraftChange={handleNotesDraftChange}
                onSaveNotes={handleSaveNotes}
              />

              <div
                className="prospecting-dim-matrix"
                role="region"
                aria-label="四维独立背调状态矩阵"
              >
                {DOSSIER_DIMENSION_META.map(dim => {
                  const status = dossier.dimensions[dim.key];
                  const focused = dimensionFilter === dim.key;
                  const basis = describeDimensionBasis(dim.key, status, dossier.evidences);
                  return (
                    <button
                      key={dim.key}
                      type="button"
                      className={`prospecting-dim-cell${focused ? ' is-focus' : ''}`}
                      data-dimension={dim.key}
                      data-status={status}
                      aria-pressed={focused}
                      onClick={() =>
                        setDimensionFilter(prev => (prev === dim.key ? 'all' : dim.key))
                      }
                    >
                      <div className="prospecting-dim-top">
                        <span className="prospecting-dim-k">{dim.label}</span>
                        <span className={`prospecting-chip is-${dossierStatusTone(status)}`}>
                          {dossierStatusLabel(status)}
                        </span>
                      </div>
                      <span className="prospecting-dim-basis">{basis}</span>
                    </button>
                  );
                })}
              </div>

              {cascadeNotice && (
                <div className={`prospecting-banner is-${cascadeNotice.tone}`} role="status">
                  <div className="prospecting-banner-lead">
                    <Warning size={15} weight="fill" aria-hidden="true"/>
                    <span>
                      <strong>级联生效：</strong>
                      {cascadeNotice.message}
                    </span>
                  </div>
                  {cascadeNotice.action === 'revoke' &&
                    cascadeEvidence?.status === 'revoked' && (
                      <Btn
                        quiet
                        className="prospecting-sm-btn"
                        disabled={Boolean(busyEvidenceId)}
                        onClick={() => void handleRestoreEvidence(cascadeEvidence)}
                      >
                        恢复该证据
                      </Btn>
                    )}
                </div>
              )}

              {showRunForm && (
                <DossierRunForm
                  key={`run-${dossier.id}`}
                  leadId={dossier.id}
                  onClose={() => setShowRunForm(false)}
                  onSuccess={(updated, message) => {
                    syncDossierResult(updated);
                    setShowRunForm(false);
                    notify({text: message, kind: 'success'});
                  }}
                />
              )}

              {showAddEvidence && (
                <DossierAddEvidenceForm
                  key={`add-${dossier.id}`}
                  leadId={dossier.id}
                  onClose={() => setShowAddEvidence(false)}
                  onSuccess={(updated, message) => {
                    syncDossierResult(updated);
                    setShowAddEvidence(false);
                    notify({text: message, kind: 'success'});
                  }}
                />
              )}

              <section className="prospecting-detail-block" aria-label="证据溯源清单">
                <div className="prospecting-block-head">
                  <div className="prospecting-ev-head-left">
                    <h4>证据与溯源</h4>
                    <span className="prospecting-muted-note prospecting-num">
                      有效 {evidenceCounts.active} · 已撤销 {evidenceCounts.revoked}
                    </span>
                  </div>

                  <div className="prospecting-detail-actions">
                    <Btn
                      quiet
                      className="prospecting-sm-btn"
                      onClick={() => setShowRunForm(prev => !prev)}
                    >
                      <LinearSyncIcon size={13}/>
                      {showRunForm ? '收起' : '运行背调'}
                    </Btn>
                    <Btn
                      quiet
                      className="prospecting-sm-btn"
                      onClick={() => setShowAddEvidence(prev => !prev)}
                    >
                      <LinearPlusIcon size={13}/>
                      {showAddEvidence ? '收起' : '补充证据'}
                    </Btn>
                  </div>
                </div>

                <div className="prospecting-ev-filters" role="group" aria-label="按维度筛选证据">
                  <button
                    type="button"
                    className={`prospecting-ev-filter-btn${dimensionFilter === 'all' ? ' is-active' : ''}`}
                    onClick={() => setDimensionFilter('all')}
                  >
                    全部（{evidenceCounts.total}）
                  </button>
                  {DOSSIER_DIMENSION_META.map(dim => (
                    <button
                      key={dim.key}
                      type="button"
                      className={`prospecting-ev-filter-btn${dimensionFilter === dim.key ? ' is-active' : ''}`}
                      onClick={() => setDimensionFilter(dim.key)}
                    >
                      {dim.label}
                    </button>
                  ))}
                </div>

                {evidenceActionError && (
                  <p className="prospecting-inline-error" role="alert">
                    {evidenceActionError}
                  </p>
                )}

                {visibleEvidences.length === 0 ? (
                  <div className="prospecting-state-box">
                    <Empty
                      title={
                        dimensionFilter === 'all'
                          ? '暂无核验记录'
                          : `「${dossierDimensionLabel(dimensionFilter)}」暂无记录`
                      }
                    />
                  </div>
                ) : (
                  <ul className="prospecting-ev-list">
                    {visibleEvidences.map(item => {
                      const isRevoked = item.status === 'revoked';
                      const isBusy = busyEvidenceId === item.id;
                      const isConfirmingRevoke = revokingId === item.id;
                      const verdict = evidenceVerdictMeta(item.verdict);

                      return (
                        <li
                          key={item.id}
                          className={`prospecting-ev-row${isRevoked ? ' is-revoked' : ''}`}
                          data-evidence-id={item.id}
                          data-evidence-status={item.status}
                        >
                          <div className="prospecting-ev-main">
                            <div className="prospecting-ev-tags">
                              <span className="prospecting-chip is-info">
                                {dossierDimensionLabel(item.dimensionKey)}
                              </span>
                              <span className="prospecting-chip is-muted">
                                {item.sourceType === 'google_maps' ? 'Google Maps' : evidenceSourceLabel(item.sourceKind)}
                              </span>
                              {isRevoked ? (
                                <span className="prospecting-chip is-muted">已撤销（可恢复）</span>
                              ) : (
                                <span className={`prospecting-chip is-${verdict.tone}`}>
                                  {verdict.label}
                                </span>
                              )}
                            </div>

                            <p className="prospecting-ev-excerpt">{item.excerpt}</p>

                            <div className="prospecting-ev-meta">
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="prospecting-ext-link"
                              >
                                {item.url}
                                <ArrowSquareOut size={12} aria-hidden="true"/>
                              </a>
                              {item.lineRef && <span>{item.lineRef}</span>}
                              <span className="prospecting-num">
                                {formatShortTimestamp(item.createdAt)}
                              </span>
                              {isRevoked && item.revokedReason && (
                                <span>撤销原因：{item.revokedReason}</span>
                              )}
                            </div>

                            {isConfirmingRevoke && !isRevoked && (
                              <div className="prospecting-revoke-inline">
                                <input
                                  type="text"
                                  aria-label="撤销原因（选填）"
                                  value={revokeReason}
                                  onChange={e => setRevokeReason(e.target.value)}
                                  placeholder="填写撤销原因（默认：人工撤销）"
                                />
                                <Btn
                                  danger
                                  className="prospecting-sm-btn"
                                  disabled={isBusy}
                                  onClick={() => void handleConfirmRevoke(item)}
                                >
                                  {isBusy ? '撤销中…' : '确认撤销'}
                                </Btn>
                                <Btn
                                  quiet
                                  className="prospecting-sm-btn"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setRevokingId(null);
                                    setRevokeReason('');
                                  }}
                                >
                                  取消
                                </Btn>
                              </div>
                            )}
                          </div>

                          <div className="prospecting-ev-ops">
                            {isRevoked ? (
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                disabled={Boolean(busyEvidenceId)}
                                onClick={() => void handleRestoreEvidence(item)}
                              >
                                <ArrowCounterClockwise size={13} aria-hidden="true"/>
                                {isBusy ? '恢复中…' : '恢复证据'}
                              </Btn>
                            ) : !isConfirmingRevoke ? (
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                disabled={Boolean(busyEvidenceId)}
                                onClick={() => {
                                  setRevokingId(item.id);
                                  setRevokeReason('');
                                  setEvidenceActionError('');
                                }}
                              >
                                撤销证据
                              </Btn>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          ) : null}
        </article>
      </div>

      {crmModalOpen && dossier && selectedLeadId === dossier.id && (
        <ConvertCrmModal
          lead={dossier}
          onClose={() => setCrmModalOpen(false)}
          onConverted={handleCrmConverted}
          onRequireDossierRefresh={() => {
            if (dossier) void loadDossier(dossier.id);
          }}
        />
      )}
    </div>
  );
}
