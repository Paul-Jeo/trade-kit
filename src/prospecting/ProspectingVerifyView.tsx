import {useCallback, useEffect, useMemo, useRef, useState, type CSSProperties} from 'react';
import {
  DOSSIER_DIMENSIONS,
  type EvidenceInput,
  type LeadDossier,
  type LeadSummary,
  type LeadUpdateInput,
  type ProspectAddress,
  type ProspectContactLog,
  type ProspectOutreachDraft,
} from '../prospect-types';
import {prospectingClient} from '../shared/prospecting-client';
import {readableError} from '../shared/ui-errors';
import {
  dossierDimensionLabel,
  dossierStatusLabel,
  evidenceSourceLabel,
} from './dossier-state';
import {
  LinearBoxIcon,
  LinearChevronLeftIcon,
  LinearChevronRightIcon,
  LinearEditIcon,
  LinearExpandOutIcon,
  LinearFilterIcon,
  LinearListIcon,
  LinearPinIcon,
  LinearPlusIcon,
  LinearSearchIcon,
  LinearSyncIcon,
  LinearTrashIcon,
} from './ProspectingIcons';
import {
  ADDRESS_KIND_LABELS,
  MAPS_VERDICT_META,
  buildAddressMapsUrl,
  companyMonogram,
  effectiveLeadAddresses,
  effectiveLeadContacts,
  hasAddressMismatch,
  hasOperatingAddress,
  leadNeedsVerification,
  matchesLeadSearch,
  openProspectMapsUrl,
  verificationReasonMeta,
} from './prospecting-b1-state';
import {formatShortTimestamp, sourceModeLabel} from './prospecting-state';
import {ProspectingVerifyModals, type VerifyModalState} from './ProspectingVerifyModals';

type VerifyFilter = 'any' | 'conflict' | 'contact' | 'later' | 'missing';
type SheetTab = 'base' | 'proof' | 'history';

export function ProspectingVerifyView({
  leads,
  drafts,
  logs,
  initialLeadId,
  initialFilter,
  onClearInitialLeadId,
  onLeadUpdated,
  onOpenDraft,
  onOpenCrmConvert,
  onNotify,
  onEditingChange,
}: {
  leads: readonly LeadSummary[];
  drafts: readonly ProspectOutreachDraft[];
  logs: readonly ProspectContactLog[];
  initialLeadId: string | null;
  initialFilter?: VerifyFilter;
  onClearInitialLeadId: () => void;
  onLeadUpdated: (dossier: LeadDossier) => void;
  onOpenDraft: (leadId: string) => void;
  onOpenCrmConvert: (dossier: LeadDossier) => void;
  onNotify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  onEditingChange?: (editing: boolean) => void;
}) {
  const [filter, setFilter] = useState<VerifyFilter>(initialFilter ?? 'any');
  const [searchInput, setSearchInput] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');
  const [showMoreFilter, setShowMoreFilter] = useState(false);
  const [countryFilter, setCountryFilter] = useState('');
  const [sortByName, setSortByName] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(initialLeadId);
  const [sheetTab, setSheetTab] = useState<SheetTab>('base');

  const [dossier, setDossier] = useState<LeadDossier | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [dossierError, setDossierError] = useState('');
  const [saving, setSaving] = useState(false);
  const [runningDossier, setRunningDossier] = useState(false);
  const [modal, setModal] = useState<VerifyModalState>(null);
  const [modalError, setModalError] = useState('');
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  const composingRef = useRef(false);
  const dossierSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onEditingChange?.(Boolean(modal) || saving);
    return () => onEditingChange?.(false);
  }, [modal, saving, onEditingChange]);

  useEffect(() => {
    if (initialFilter) setFilter(initialFilter);
  }, [initialFilter]);

  useEffect(() => {
    if (initialLeadId) {
      setSelectedId(initialLeadId);
      setSheetTab('base');
      onClearInitialLeadId();
    }
  }, [initialLeadId, onClearInitialLeadId]);

  const draftByLead = useMemo(() => {
    const map = new Map<string, ProspectOutreachDraft>();
    for (const d of drafts) map.set(d.leadId, d);
    return map;
  }, [drafts]);

  const logsByLead = useMemo(() => {
    const map = new Map<string, ProspectContactLog[]>();
    for (const l of logs) {
      const list = map.get(l.leadId) ?? [];
      list.push(l);
      map.set(l.leadId, list);
    }
    return map;
  }, [logs]);

  const queueBase = useMemo(() => {
    const list = leads.filter(lead => {
      if (lead.id === selectedId && lead.status === 'active') return true;
      return leadNeedsVerification(lead, draftByLead.get(lead.id), logsByLead);
    });
    return list
      .filter(lead => (!countryFilter || (lead.country ?? '') === countryFilter) && matchesLeadSearch(lead, committedQuery))
      .sort((a, b) => (sortByName ? a.companyName.localeCompare(b.companyName) : 0));
  }, [leads, selectedId, draftByLead, logsByLead, countryFilter, committedQuery, sortByName]);

  const matchFilter = useCallback((lead: LeadSummary, f: VerifyFilter): boolean => {
    if (f === 'any') return true;
    if (f === 'conflict') return hasAddressMismatch(lead);
    if (f === 'missing') return !hasOperatingAddress(lead);
    if (f === 'contact') return !lead.email?.trim() || !lead.phone?.trim() || !lead.contactPerson?.trim();
    if (f === 'later') return Boolean(lead.verificationHold);
    return true;
  }, []);

  const rows = useMemo(() => queueBase.filter(lead => matchFilter(lead, filter)), [queueBase, filter, matchFilter]);
  const activeLead = useMemo(() => rows.find(item => item.id === selectedId) ?? rows[0] ?? null, [rows, selectedId]);
  const activeLeadId = activeLead?.id ?? null;

  useEffect(() => {
    if (activeLeadId !== selectedId) setSelectedId(activeLeadId);
  }, [activeLeadId, selectedId]);

  const loadDossier = useCallback(async (leadId: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++dossierSeqRef.current;
    setDossierLoading(true);
    setDossierError('');
    try {
      const data = await prospectingClient.getDossier(leadId, controller.signal);
      if (controller.signal.aborted || seq !== dossierSeqRef.current) return;
      setDossier(data);
    } catch (err) {
      if (controller.signal.aborted || seq !== dossierSeqRef.current) return;
      setDossierError(readableError(err instanceof Error ? err.message : '', '读取企业背调详情失败，请重试'));
    } finally {
      if (!controller.signal.aborted && seq === dossierSeqRef.current) setDossierLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!activeLeadId) {
      setDossier(null);
      setDossierError('');
      return;
    }
    void loadDossier(activeLeadId);
    return () => abortRef.current?.abort();
  }, [activeLeadId, loadDossier]);

  const currentDossier: LeadDossier | null = dossier && activeLead && dossier.id === activeLead.id ? dossier : null;
  const displayLead: LeadSummary | null = currentDossier ?? activeLead;
  const countries = useMemo(
    () => [...new Set(leads.map(l => l.country?.trim()).filter(Boolean) as string[])].sort(),
    [leads],
  );

  async function commitLeadPatch(leadId: string, patch: LeadUpdateInput, successMsg: string): Promise<boolean> {
    if (saving) return false;
    setSaving(true);
    setModalError('');
    try {
      const updated = await prospectingClient.updateLead(leadId, patch);
      setDossier(updated);
      onLeadUpdated(updated);
      if (successMsg) onNotify(successMsg, 'success');
      return true;
    } catch (err) {
      const msg = readableError(err instanceof Error ? err.message : '', '保存失败，请检查输入后重试');
      setModalError(msg);
      onNotify(msg, 'error');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleAddEvidence(leadId: string, input: EvidenceInput): Promise<boolean> {
    if (saving) return false;
    setSaving(true);
    setModalError('');
    try {
      const updated = await prospectingClient.addEvidence(leadId, input);
      setDossier(updated);
      onLeadUpdated(updated);
      onNotify(`已添加「${dossierDimensionLabel(input.dimensionKey)}」证据`, 'success');
      return true;
    } catch (err) {
      const msg = readableError(err instanceof Error ? err.message : '', '保存证据失败，请重试');
      setModalError(msg);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleOpenMaps(lead: LeadSummary, addr: ProspectAddress) {
    const url = buildAddressMapsUrl(lead, addr);
    setModalError('');
    const result = await openProspectMapsUrl(url);
    setModal({
      kind: 'maps',
      addressId: addr.id,
      mapsUrl: url,
      openError: result.ok ? '' : (result.error ?? '未能打开 Google Maps'),
    });
  }

  async function handleRevokeEvidence(evidenceId: string) {
    if (!displayLead || saving) return;
    setSaving(true);
    try {
      const updated = await prospectingClient.revokeEvidence(displayLead.id, evidenceId, revokeReason.trim() || undefined);
      setDossier(updated);
      onLeadUpdated(updated);
      setRevokeId(null);
      setRevokeReason('');
      onNotify('已撤销证据并重新评估发信资格', 'info');
    } catch (err) {
      onNotify(readableError(err instanceof Error ? err.message : '', '撤销证据失败'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleRestoreEvidence(evidenceId: string) {
    if (!displayLead || saving) return;
    setSaving(true);
    try {
      const updated = await prospectingClient.restoreEvidence(displayLead.id, evidenceId);
      setDossier(updated);
      onLeadUpdated(updated);
      onNotify('已恢复证据', 'success');
    } catch (err) {
      onNotify(readableError(err instanceof Error ? err.message : '', '恢复证据失败'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleRunDossier() {
    if (!displayLead || runningDossier) return;
    setRunningDossier(true);
    try {
      const updated = await prospectingClient.runDossier(displayLead.id, {});
      setDossier(updated);
      onLeadUpdated(updated);
      onNotify('已完成四维背调补查', 'success');
    } catch (err) {
      onNotify(readableError(err instanceof Error ? err.message : '', '背调补查失败，请稍后重试'), 'error');
    } finally {
      setRunningDossier(false);
    }
  }

  function advanceQueue(delta: number) {
    if (!activeLead || rows.length < 2) return;
    const idx = rows.findIndex(item => item.id === activeLead.id);
    if (idx < 0) return;
    const next = rows[(idx + rows.length + delta) % rows.length];
    if (next) {
      setSelectedId(next.id);
      setSheetTab('base');
      scrollRef.current?.scrollTo({top: 0});
    }
  }

  async function handleQueueDecision(defer: boolean) {
    if (!displayLead || saving) return;
    const idx = rows.findIndex(item => item.id === displayLead.id);
    const nextLead = rows.length > 1 ? rows[(idx + 1) % rows.length] : null;
    if (!defer) {
      const missing: string[] = [];
      if (hasAddressMismatch(displayLead)) missing.push('地址核对不相符');
      for (const dim of DOSSIER_DIMENSIONS) {
        if (displayLead.dimensions[dim] !== 'verified') {
          missing.push(`${dossierDimensionLabel(dim)}（${dossierStatusLabel(displayLead.dimensions[dim])}）`);
        }
      }
      if (!displayLead.email?.trim()) missing.push('缺少联系邮箱');
      if (missing.length > 0) {
        setModal({kind: 'incomplete', missing});
        return;
      }
    }
    const ok = await commitLeadPatch(
      displayLead.id,
      {verificationHold: defer},
      defer ? '已标记为待补资料' : '核验状态已保存',
    );
    if (ok && nextLead && nextLead.id !== displayLead.id) {
      setSelectedId(nextLead.id);
      setSheetTab('base');
      scrollRef.current?.scrollTo({top: 0});
    }
  }

  const filterChips: {id: VerifyFilter; label: string}[] = [
    {id: 'any', label: '待核验'},
    {id: 'conflict', label: '地址不符'},
    {id: 'contact', label: '缺联系方式'},
    {id: 'later', label: '待补资料'},
    ...(filter === 'missing' ? [{id: 'missing' as const, label: '缺地址'}] : []),
  ];

  const verifiedCount = displayLead
    ? DOSSIER_DIMENSIONS.filter(dim => displayLead.dimensions[dim] === 'verified').length
    : 0;
  const addresses = displayLead ? effectiveLeadAddresses(displayLead) : [];
  const contacts = displayLead ? effectiveLeadContacts(displayLead) : [];
  const leadLogs = displayLead ? (logsByLead.get(displayLead.id) ?? []) : [];
  const activeIdx = activeLead ? rows.findIndex(item => item.id === activeLead.id) : -1;

  return (
    <section className="p-verify-page" data-prospecting-verify="true">
      <div className="p-toolbar-x">
        <div className="p-chips" role="group" aria-label="核验筛选">
          {filterChips.map(chip => (
            <button
              key={chip.id}
              type="button"
              aria-pressed={filter === chip.id}
              onClick={() => setFilter(chip.id)}
            >
              {chip.label} {queueBase.filter(item => matchFilter(item, chip.id)).length}
            </button>
          ))}
        </div>

        <div className="p-query-tools">
          <label className="p-qsearch">
            <LinearSearchIcon size={14}/>
            <input
              type="search"
              value={searchInput}
              placeholder="企业、地址、姓名、电话…"
              aria-label="检索待核验企业"
              autoComplete="off"
              spellCheck={false}
              data-verify-search="true"
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={e => {
                composingRef.current = false;
                setCommittedQuery(e.currentTarget.value);
              }}
              onChange={e => {
                const next = e.target.value;
                setSearchInput(next);
                const nativeComposing = Boolean((e.nativeEvent as {isComposing?: boolean}).isComposing);
                if (!composingRef.current && !nativeComposing) setCommittedQuery(next);
              }}
            />
          </label>
          <button
            type="button"
            className="p-ico"
            title="更多筛选条件"
            aria-label="更多筛选条件"
            aria-pressed={showMoreFilter}
            onClick={() => setShowMoreFilter(prev => !prev)}
          >
            <LinearFilterIcon size={15}/>
          </button>
          <button
            type="button"
            className="p-ico"
            title="按企业名称排序"
            aria-label="按企业名称排序"
            aria-pressed={sortByName}
            onClick={() => setSortByName(prev => !prev)}
          >
            <LinearListIcon size={15}/>
          </button>
        </div>
      </div>

      {showMoreFilter && (
        <div className="p-advanced">
          <select aria-label="目标市场" value={countryFilter} onChange={e => setCountryFilter(e.target.value)}>
            <option value="">全部市场</option>
            {countries.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <button
            type="button"
            className="p-link"
            onClick={() => {
              setFilter('any');
              setCountryFilter('');
              setSearchInput('');
              setCommittedQuery('');
              setSortByName(false);
            }}
          >
            重置条件
          </button>
        </div>
      )}

      {!displayLead ? (
        <div className="p-zerobox">
          <LinearBoxIcon size={28}/>
          <span>此筛选下没有待核验企业</span>
          <button
            type="button"
            className="p-btn"
            onClick={() => {
              setFilter('any');
              setCountryFilter('');
              setSearchInput('');
              setCommittedQuery('');
            }}
          >
            查看全部待核验
          </button>
        </div>
      ) : (
        <div className="p-verify-inner">
          <div className="p-org-list" data-b1-queue="true">
            <div className="p-list-title">
              <span>核验队列</span>
              <small className="p-minor p-tabular">{rows.length} 家</small>
            </div>
            <div className="p-org-scroll">
              {rows.map(item => {
                const reason = verificationReasonMeta(item);
                const selected = item.id === displayLead.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="p-org-item"
                    aria-pressed={selected}
                    data-queue-lead-id={item.id}
                    onClick={() => {
                      setSelectedId(item.id);
                      setSheetTab('base');
                      scrollRef.current?.scrollTo({top: 0});
                    }}
                  >
                    <b>{item.companyName}</b>
                    <small>{[item.country, item.domain].filter(Boolean).join(' · ') || '待补市场信息'}</small>
                    <span className={`p-pill ${reason.tone}`}>{reason.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-narrow-queue">
            <select
              aria-label="切换当前企业"
              value={displayLead.id}
              onChange={e => {
                setSelectedId(e.target.value);
                setSheetTab('base');
              }}
            >
              {rows.map(item => (
                <option key={item.id} value={item.id}>
                  {item.companyName} · {verificationReasonMeta(item).label}
                </option>
              ))}
            </select>
          </div>

          <article className="p-detail-sheet" data-verify-sheet="true">
            <div className="p-co-head">
              <div className="p-co-line">
                <span className="p-mono-co">{companyMonogram(displayLead.companyName)}</span>
                <div>
                  <h2>{displayLead.companyName}</h2>
                  <small>{[displayLead.country, displayLead.domain].filter(Boolean).join(' · ') || '公开线索'}</small>
                </div>
              </div>
              <div className="p-qc-badge">
                <span className={`p-pill ${hasAddressMismatch(displayLead) ? 'rose' : verifiedCount === 4 && !displayLead.verificationHold ? 'emerald' : 'amber'}`}>
                  {hasAddressMismatch(displayLead)
                    ? '地址有冲突'
                    : displayLead.verificationHold
                      ? '待补资料'
                      : `${verifiedCount} / 4 项已核实`}
                </span>
                <small>
                  {sourceModeLabel(displayLead.sourceTypes?.[0] ?? 'public_web')}
                  {displayLead.dossierUpdatedAt ? ` · ${formatShortTimestamp(displayLead.dossierUpdatedAt)}` : ''}
                </small>
              </div>
            </div>

            <div className="p-tabs" role="tablist" aria-label="企业核验分区">
              <button type="button" role="tab" aria-selected={sheetTab === 'base'} aria-pressed={sheetTab === 'base'} onClick={() => setSheetTab('base')}>
                企业与联系人
              </button>
              <button type="button" role="tab" aria-selected={sheetTab === 'proof'} aria-pressed={sheetTab === 'proof'} onClick={() => setSheetTab('proof')}>
                核验证据 {verifiedCount}/4
              </button>
              <button type="button" role="tab" aria-selected={sheetTab === 'history'} aria-pressed={sheetTab === 'history'} onClick={() => setSheetTab('history')}>
                动态记录
              </button>
            </div>

            <div className="p-co-scroll" ref={scrollRef}>
              {dossierError && (
                <div className="p-banner is-hold" role="alert">
                  <span>{dossierError}</span>
                  <button type="button" className="p-btn" onClick={() => void loadDossier(displayLead.id)}>重试</button>
                </div>
              )}

              {sheetTab === 'base' && (
                <>
                  <div className="p-sheet-section">
                    <div className="p-minor-title">
                      <h3>企业资料</h3>
                      <div className="p-flex">
                        {currentDossier && !displayLead.linkedCrmCustomerId && (
                          <button type="button" className="p-link" onClick={() => onOpenCrmConvert(currentDossier)}>
                            转入 CRM
                          </button>
                        )}
                        <button type="button" className="p-link" onClick={() => onOpenDraft(displayLead.id)}>
                          查看草稿
                        </button>
                      </div>
                    </div>
                    <div className="p-data-grid">
                      <div className="p-dfield"><small>企业名称</small><div>{displayLead.companyName}</div></div>
                      <div className="p-dfield"><small>国家 / 地区</small><div>{displayLead.country || '未标注'}</div></div>
                      <div className="p-dfield"><small>公司总机</small><div>{displayLead.phone || '未登记'}</div></div>
                      <div className="p-dfield">
                        <small>官网域名</small>
                        <div className="p-cell-trunc" title={displayLead.domain || ''}>{displayLead.domain || '未登记'}</div>
                      </div>
                      <div className="p-dfield">
                        <small>主联系邮箱</small>
                        <div className="p-cell-trunc" title={displayLead.email || ''}>{displayLead.email || '缺邮箱'}</div>
                      </div>
                      <div className="p-dfield">
                        <small>背调资格</small>
                        <div>
                          {displayLead.outreachEligibility.eligible
                            ? '可审批草稿'
                            : (displayLead.outreachEligibility.reason || '待补齐四维证据')}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="p-sheet-section" data-verify-addresses="true">
                    <div className="p-minor-title">
                      <h3>地址核对 · {addresses.length}</h3>
                      <button
                        type="button"
                        className="p-link"
                        disabled={saving || addresses.length >= 10}
                        onClick={() => { setModalError(''); setModal({kind: 'address', addressId: 'new'}); }}
                      >
                        <LinearPlusIcon size={14}/>
                        <span>新增地址</span>
                      </button>
                    </div>
                    {addresses.length === 0 ? (
                      <div className="p-place-empty">
                        <span className="p-minor">暂无地址记录，补录经营或注册地址后可用 Google Maps 核实。</span>
                        <button
                          type="button"
                          className="p-btn"
                          onClick={() => { setModalError(''); setModal({kind: 'address', addressId: 'new'}); }}
                        >
                          <LinearPlusIcon size={14}/>
                          <span>补地址</span>
                        </button>
                      </div>
                    ) : (
                      addresses.map(addr => {
                        const verdictMeta = MAPS_VERDICT_META[addr.mapsVerdict] ?? MAPS_VERDICT_META.unverified;
                        const isMismatch = addr.mapsVerdict === 'mismatch';
                        return (
                          <div
                            key={addr.id}
                            className={`p-place-row${isMismatch ? ' is-place-bad' : ''}`}
                            data-address-id={addr.id}
                            data-maps-verdict={addr.mapsVerdict}
                          >
                            <span className="p-picon"><LinearPinIcon size={15}/></span>
                            <div className="p-place-text">
                              <div className="p-flexwrap">
                                <b>{ADDRESS_KIND_LABELS[addr.kind]}</b>
                                <span className={`p-pill ${verdictMeta.tone}`}>{verdictMeta.label}</span>
                                {addr.country && <small className="p-minor">{addr.country}</small>}
                              </div>
                              <div className="p-addr-line">{addr.address}</div>
                              {addr.mapsNote && (
                                <small className={isMismatch ? 'p-danger-text' : 'p-minor'}>{addr.mapsNote}</small>
                              )}
                            </div>
                            <div className="p-map-actions">
                              <button
                                type="button"
                                className="p-btn p-map-go"
                                title={`用 Google Maps 核对${ADDRESS_KIND_LABELS[addr.kind]}`}
                                onClick={() => void handleOpenMaps(displayLead, addr)}
                              >
                                <LinearExpandOutIcon size={13}/>
                                <span>Google Maps</span>
                              </button>
                              <button
                                type="button"
                                className="p-link"
                                onClick={() => {
                                  setModalError('');
                                  setModal({
                                    kind: 'maps',
                                    addressId: addr.id,
                                    mapsUrl: buildAddressMapsUrl(displayLead, addr),
                                    openError: '',
                                  });
                                }}
                              >
                                填写结果
                              </button>
                              <button
                                type="button"
                                className="p-ico"
                                title="编辑地址"
                                aria-label="编辑地址"
                                onClick={() => { setModalError(''); setModal({kind: 'address', addressId: addr.id}); }}
                              >
                                <LinearEditIcon size={14}/>
                              </button>
                              <button
                                type="button"
                                className="p-ico"
                                title="删除地址"
                                aria-label="删除地址"
                                disabled={saving}
                                onClick={() => void commitLeadPatch(
                                  displayLead.id,
                                  {addresses: effectiveLeadAddresses(displayLead).filter(item => item.id !== addr.id)},
                                  '已删除该条地址',
                                )}
                              >
                                <LinearTrashIcon size={14}/>
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <div className="p-sheet-section" data-verify-contacts="true">
                    <div className="p-minor-title">
                      <h3>联系人 · {contacts.length}</h3>
                      <button
                        type="button"
                        className="p-link"
                        disabled={saving || contacts.length >= 10}
                        onClick={() => { setModalError(''); setModal({kind: 'contact', contactId: 'new'}); }}
                      >
                        <LinearPlusIcon size={14}/>
                        <span>添加联系人</span>
                      </button>
                    </div>
                    {contacts.length === 0 ? (
                      <p className="p-minor">尚未登记联系人，点击右上角添加采购或业务对接人。</p>
                    ) : (
                      contacts.map(person => (
                        <div key={person.id} className="p-contact-line" data-contact-id={person.id}>
                          <div>
                            <strong>{person.name || '姓名待补'}</strong>
                            {person.isPrimary && <span className="p-main-who">主要</span>}
                            <small>{person.title || '职务待补'}</small>
                          </div>
                          <div>
                            <span>{person.phone || '暂无直线'}</span>
                            <small>{person.whatsapp ? `WhatsApp ${person.whatsapp}` : '未登记 WhatsApp'}</small>
                          </div>
                          <div>
                            <span className="p-cell-trunc" title={person.email || '暂无邮箱'}>
                              {person.email || '暂无邮箱'}
                            </span>
                            <small>{person.note || '联系资料'}</small>
                          </div>
                          <div className="p-contact-ops">
                            <button
                              type="button"
                              className="p-ico"
                              title="编辑联系人"
                              aria-label={`编辑联系人 ${person.name}`}
                              onClick={() => { setModalError(''); setModal({kind: 'contact', contactId: person.id}); }}
                            >
                              <LinearEditIcon size={14}/>
                            </button>
                            {Array.isArray(displayLead.contacts) && displayLead.contacts.length > 0 && (
                              <button
                                type="button"
                                className="p-ico"
                                title="删除联系人"
                                aria-label={`删除联系人 ${person.name}`}
                                disabled={saving}
                                onClick={() => void commitLeadPatch(
                                  displayLead.id,
                                  {contacts: effectiveLeadContacts(displayLead).filter(item => item.id !== person.id)},
                                  '已删除联系人',
                                )}
                              >
                                <LinearTrashIcon size={14}/>
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="p-sheet-section">
                    <div className="p-minor-title">
                      <h3>核验备注</h3>
                      <button type="button" className="p-link" onClick={() => { setModalError(''); setModal({kind: 'notes'}); }}>
                        写备注
                      </button>
                    </div>
                    <p className="p-minor">{displayLead.notes || '还没有备注'}</p>
                  </div>
                </>
              )}

              {sheetTab === 'proof' && (
                <div>
                  <div className="p-sheet-section">
                    <div className="p-minor-title">
                      <h3>四维背调证据</h3>
                      <div className="p-flex">
                        <button type="button" className="p-btn" disabled={runningDossier} onClick={() => void handleRunDossier()}>
                          <LinearSyncIcon size={14}/>
                          <span>{runningDossier ? '补查中…' : '自动补查公开网页'}</span>
                        </button>
                        <button
                          type="button"
                          className="p-link"
                          onClick={() => { setModalError(''); setModal({kind: 'evidence', dimensionKey: 'company_identity'}); }}
                        >
                          <LinearPlusIcon size={14}/>
                          <span>补充证据</span>
                        </button>
                      </div>
                    </div>
                    <div className="p-note">
                      Google Maps 仅用于人工核址，不能单独作为直接进口信号；撤销任一有效证据会重新计算发信门禁。
                    </div>
                  </div>

                  {dossierLoading && !currentDossier ? (
                    <div className="p-zerobox" role="status">正在加载四维证据…</div>
                  ) : (
                    DOSSIER_DIMENSIONS.map(dim => {
                      const status = displayLead.dimensions[dim];
                      const dimEvidences = (currentDossier?.evidences ?? []).filter(e => e.dimensionKey === dim);
                      const pillTone = status === 'verified' ? 'emerald' : status === 'conflict' ? 'rose' : 'amber';
                      return (
                        <section key={dim} className="p-sheet-section" data-dimension={dim}>
                          <div className="p-minor-title">
                            <h3>{dossierDimensionLabel(dim)}</h3>
                            <div className="p-flex">
                              <span className={`p-pill ${pillTone}`}>{dossierStatusLabel(status)}</span>
                              <button
                                type="button"
                                className="p-link"
                                onClick={() => { setModalError(''); setModal({kind: 'evidence', dimensionKey: dim}); }}
                              >
                                添加依据
                              </button>
                            </div>
                          </div>
                          {dimEvidences.length === 0 ? (
                            <p className="p-minor">暂未收录该维度的公开核验依据。</p>
                          ) : (
                            dimEvidences.map(ev => (
                              <div key={ev.id} className={`p-ev-item${ev.status === 'revoked' ? ' is-revoked' : ''}`}>
                                <div className="p-ev-text">{ev.excerpt}</div>
                                <div className="p-between p-ev-meta">
                                  <small className="p-minor">
                                    {evidenceSourceLabel(ev.sourceKind)} · {ev.lineRef || '公开来源'} · {formatShortTimestamp(ev.createdAt)}
                                  </small>
                                  <div className="p-flex">
                                    <a href={ev.url} target="_blank" rel="noopener noreferrer" className="p-link">来源链接</a>
                                    {ev.status === 'active' ? (
                                      <button type="button" className="p-link" disabled={saving} onClick={() => { setRevokeId(ev.id); setRevokeReason(''); }}>
                                        撤销
                                      </button>
                                    ) : (
                                      <button type="button" className="p-link is-accent" disabled={saving} onClick={() => void handleRestoreEvidence(ev.id)}>
                                        恢复
                                      </button>
                                    )}
                                  </div>
                                </div>
                                {revokeId === ev.id && (
                                  <div className="p-revoke-box">
                                    <input value={revokeReason} onChange={e => setRevokeReason(e.target.value)} placeholder="撤销原因（选填）…" autoComplete="off"/>
                                    <button type="button" className="p-btn" disabled={saving} onClick={() => void handleRevokeEvidence(ev.id)}>确认撤销</button>
                                    <button type="button" className="p-link" onClick={() => setRevokeId(null)}>取消</button>
                                  </div>
                                )}
                              </div>
                            ))
                          )}
                        </section>
                      );
                    })
                  )}
                </div>
              )}

              {sheetTab === 'history' && (
                <div className="p-sheet-section">
                  <div className="p-minor-title"><h3>企业动态</h3></div>
                  {leadLogs.length === 0 ? (
                    <div className="p-act-line">
                      <i className="p-dot" style={{'--p-c': 'var(--brand)'} as CSSProperties}/>
                      <div>
                        <span>已加入获客企业库，等待完成核验与首封开发信审批</span>
                        <small>{displayLead.companyName}</small>
                      </div>
                    </div>
                  ) : (
                    leadLogs.map((entry, idx) => (
                      <div key={entry.id} className="p-act-line">
                        <i className="p-dot" style={{'--p-c': idx === 0 ? 'var(--brand)' : 'var(--sep-strong)'} as CSSProperties}/>
                        <div>
                          <span>
                            {entry.eventKind} · {entry.contactEmail || displayLead.email || '未记录邮箱'}
                            {entry.note ? ` · ${entry.note}` : ''}
                          </span>
                          <small>{formatShortTimestamp(entry.occurredAt)}</small>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            <div className="p-qfoot">
              <div className="p-flex">
                <button type="button" className="p-ico" title="上一家" aria-label="上一家" disabled={activeIdx <= 0} onClick={() => advanceQueue(-1)}>
                  <LinearChevronLeftIcon size={15}/>
                </button>
                <small className="p-minor p-tabular">{activeIdx + 1} / {rows.length}</small>
                <button type="button" className="p-link" disabled={rows.length < 2} onClick={() => advanceQueue(1)}>
                  <span>跳过</span>
                  <LinearChevronRightIcon size={14}/>
                </button>
              </div>
              <div className="p-flex">
                <button type="button" className="p-btn" disabled={saving} onClick={() => void handleQueueDecision(true)}>
                  待补资料
                </button>
                <button type="button" className="p-btn-primary" disabled={saving} onClick={() => void handleQueueDecision(false)}>
                  {saving ? '保存中…' : '保存并下一家'}
                </button>
              </div>
            </div>
          </article>
        </div>
      )}

      <ProspectingVerifyModals
        modal={modal}
        lead={displayLead}
        saving={saving}
        externalError={modalError}
        onClose={() => setModal(null)}
        onSaveLeadPatch={commitLeadPatch}
        onAddEvidence={handleAddEvidence}
        onShowProofTab={() => setSheetTab('proof')}
        onDeferLead={() => handleQueueDecision(true)}
        onNotify={onNotify}
      />
    </section>
  );
}
