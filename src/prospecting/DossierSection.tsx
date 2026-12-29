import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowCounterClockwise,
  ArrowSquareOut,
  ArrowsClockwise,
  CheckCircle,
  LinkSimple,
  Plus,
  Prohibit,
  Warning,
  X,
} from '@phosphor-icons/react';
import type {
  DossierDimension,
  LeadDossier,
  LeadSummary,
  ProspectConversion,
  ProspectEvidence,
} from '../prospect-types';
import {isProspectingConflictError, prospectingClient} from '../shared/prospecting-client';
import {useStore} from '../shared/store-context';
import {Btn, Empty, IconBtn, isImeComposing} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {ScreeningTable} from './ScreeningTable';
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
  mergeDossierIntoLeads,
  type GenerationSummary,
  type EvidenceCascadeNotice,
} from './dossier-state';
import {formatShortTimestamp} from './prospecting-state';

export function DossierSection({
  initialLeadId,
  onClearInitialLeadId,
  onJumpToLeads,
  onJumpToOutreach,
  onBatchReady,
  initialFailures,
}: {
  onBatchReady: (summary:GenerationSummary) => void;
  initialFailures: GenerationSummary['failed'];
  initialLeadId: string | null;
  onClearInitialLeadId: () => void;
  onJumpToLeads: () => void;
  onJumpToOutreach?: (leadId: string) => void;
}) {
  const {notify} = useStore();

  const [leads, setLeads] = useState<LeadSummary[]>([]);
  const [leadsLoading, setLeadsLoading] = useState(true);
  const [leadsLoaded, setLeadsLoaded] = useState(false);
  const [leadsError, setLeadsError] = useState('');

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(initialLeadId);
  const [dossier, setDossier] = useState<LeadDossier | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [dossierError, setDossierError] = useState('');

  const [dimensionFilter, setDimensionFilter] = useState<'all' | DossierDimension>('all');
  const [cascadeNotice, setCascadeNotice] = useState<EvidenceCascadeNotice | null>(null);

  const [showRunForm, setShowRunForm] = useState(false);
  const [showAddEvidence, setShowAddEvidence] = useState(false);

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
        readableError(err instanceof Error ? err.message : '', '读取背调队列失败，请重试'),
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
    if (leadsLoaded && selectedLeadId && !leads.some(l => l.id === selectedLeadId)) {
      setSelectedLeadId(null);
      notify({text:'客户不在当前列表，请重新选择',kind:'info'});
    }
  }, [leadsLoaded, leads, selectedLeadId, notify]);

  function closeDossier() {
    setSelectedLeadId(null);
    requestAnimationFrame(() => triggerRef.current?.focus({preventScroll:true}));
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
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setDossierError(
        readableError(err instanceof Error ? err.message : '', '读取企业背调详情失败，请重试'),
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
    drawerRef.current?.focus({preventScroll:true});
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
        正在读取企业背调队列…
      </div>
    );
  }

  if (leads.length === 0) {
    return (
      <div className="prospecting-state-box">
        <Empty title="还没有可背调的潜客">
          <p>在「客户寻找」添加客户后，即可筛选、背调和生成开发信。</p>
          <div className="prospecting-empty-actions">
            <Btn primary onClick={onJumpToLeads}>
              前往客户寻找
            </Btn>
          </div>
        </Empty>
      </div>
    );
  }

  const isLinked = Boolean(dossier?.linkedCrmCustomerId);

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

      <div className={`prospecting-dossier-split${selectedLeadId ? ' has-detail' : ''}`}>
        <ScreeningTable leads={leads} loading={leadsLoading} activeId={selectedLeadId}
          onOpen={id => {
            triggerRef.current = document.activeElement as HTMLElement;
            setSelectedLeadId(id);
          }}
          onReload={() => void loadLeads()} onReady={onBatchReady} initialFailures={initialFailures}/>

        {selectedLeadId && <article
          ref={drawerRef}
          tabIndex={-1}
          key={selectedLeadId}
          onKeyDown={e => {
            if (e.key === 'Escape' && !crmModalOpen && !e.defaultPrevented && !isImeComposing(e)) {
              e.preventDefault();
              closeDossier();
            }
          }}
          className="prospecting-dossier-detail"
          aria-label="企业背调详情"
        >
          <div className="prospecting-drawer-head">
            <span className="prospecting-drawer-title">企业背调</span>
            <IconBtn label="关闭背调" onClick={closeDossier}><X size={16}/></IconBtn>
          </div>
          {dossierError && !dossier ? (
            <div className="prospecting-banner is-danger" role="alert">
              <span>{dossierError}</span>
              {selectedLeadId && (
                <Btn quiet className="prospecting-sm-btn" onClick={() => void loadDossier(selectedLeadId)}>
                  重试
                </Btn>
              )}
            </div>
          ) : dossierLoading && !dossier ? (
            <div className="prospecting-state-box" role="status">
              正在读取企业背调详情…
            </div>
          ) : dossier && dossier.id === selectedLeadId ? (
            <>
              <header className="prospecting-detail-head">
                <div className="prospecting-detail-title">
                  <div className="prospecting-detail-title-row">
                    <h3>{dossier.companyName}</h3>
                    {dossier.dnc && (
                      <span className="prospecting-chip is-danger">
                        <Prohibit size={11} aria-hidden="true"/>
                        永久禁联
                      </span>
                    )}
                    {dossier.outreachEligibility.eligible ? (
                      <span className="prospecting-chip is-ok">
                        <CheckCircle size={12} weight="fill" aria-hidden="true"/>
                        开发信可定稿
                      </span>
                    ) : (
                      <span
                        className={`prospecting-chip ${dossier.dnc ? 'is-danger' : 'is-warn'}`}
                      >
                        开发信定稿受阻
                      </span>
                    )}
                    {dossier.linkedCrm ? (
                      <span className="prospecting-chip is-info">
                        <LinkSimple size={11} aria-hidden="true"/>
                        已关联 CRM：{dossier.linkedCrm.name}
                      </span>
                    ) : dossier.linkedCrmCustomerId ? (
                      <span className="prospecting-chip is-info">已转入 CRM</span>
                    ) : null}
                  </div>

                  <div className="prospecting-detail-meta">
                    <span>国家 / 地区：{dossier.country || '未填写'}</span>
                    <span>官网：{dossier.domain || '未填写'}</span>
                    <span>邮箱：{dossier.email || '未填写'}</span>
                    {dossier.dossierUpdatedAt && (
                      <span className="prospecting-num">
                        背调更新：{formatShortTimestamp(dossier.dossierUpdatedAt)}
                      </span>
                    )}
                    {dossier.convertedAt && (
                      <span className="prospecting-num">
                        转 CRM：{formatShortTimestamp(dossier.convertedAt)}
                      </span>
                    )}
                  </div>

                  {!dossier.outreachEligibility.eligible && dossier.outreachEligibility.reason && (
                    <p className="prospecting-eligibility-note">
                      定稿受阻原因：{dossier.outreachEligibility.reason}
                    </p>
                  )}
                </div>

                <div className="prospecting-detail-actions">
                  <Btn
                    quiet
                    className="prospecting-sm-btn"
                    onClick={() => setShowRunForm(prev => !prev)}
                  >
                    <ArrowsClockwise size={13} aria-hidden="true"/>
                    {showRunForm ? '收起背调重算' : '运行背调'}
                  </Btn>
                  <Btn
                    quiet
                    className="prospecting-sm-btn"
                    onClick={() => setShowAddEvidence(prev => !prev)}
                  >
                    <Plus size={13} aria-hidden="true"/>
                    {showAddEvidence ? '收起补充证据' : '补充证据'}
                  </Btn>
                  {onJumpToOutreach && (
                    <Btn
                      quiet
                      className="prospecting-sm-btn"
                      disabled={dossier.id !== selectedLeadId}
                      onClick={() => onJumpToOutreach(dossier.id)}
                    >
                      首封开发信
                    </Btn>
                  )}
                  <Btn
                    className="prospecting-sm-btn"
                    disabled={isLinked}
                    title={isLinked ? '该潜客已关联 CRM 客户' : '预览差异并转入 CRM'}
                    onClick={() => setCrmModalOpen(true)}
                  >
                    {isLinked ? '已转入 CRM' : '转入 CRM'}
                  </Btn>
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
                <div
                  className={`prospecting-banner is-${cascadeNotice.tone}`}
                  role="status"
                >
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
                    <h4>证据溯源清单</h4>
                    <span className="prospecting-muted-note prospecting-num">
                      有效 {evidenceCounts.active} · 已撤销 {evidenceCounts.revoked}
                    </span>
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
                          ? '暂未收录背调证据'
                          : `「${dossierDimensionLabel(dimensionFilter)}」暂无证据`
                      }
                    >
                      <p>点击上方「运行背调」或「补充证据」添加可追溯公开依据。</p>
                    </Empty>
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
                                {item.sourceType === 'google_maps' ? 'Google Maps 公开摘要' : evidenceSourceLabel(item.sourceKind)}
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
                              {item.lineRef && <span>位置：{item.lineRef}</span>}
                              <span className="prospecting-num">
                                采集：{formatShortTimestamp(item.createdAt)}
                              </span>
                              {isRevoked && item.revokedReason && (
                                <span>撤销原因：{item.revokedReason}</span>
                              )}
                              {isRevoked && item.revokedAt && (
                                <span className="prospecting-num">
                                  撤销于：{formatShortTimestamp(item.revokedAt)}
                                </span>
                              )}
                            </div>

                            {isConfirmingRevoke && !isRevoked && (
                              <div className="prospecting-revoke-inline">
                                <input
                                  type="text"
                                  aria-label="撤销原因（选填）"
                                  value={revokeReason}
                                  onChange={e => setRevokeReason(e.target.value)}
                                  placeholder="可选：填写撤销原因（默认：人工撤销）"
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
        </article>}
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
