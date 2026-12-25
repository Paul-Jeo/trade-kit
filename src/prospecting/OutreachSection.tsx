import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowRight,
  CheckCircle,
  Copy,
  EnvelopeSimple,
  GitDiff,
  PaperPlaneTilt,
  Prohibit,
  Warning,
} from '@phosphor-icons/react';
import {activeCompanies} from '../companies';
import type {LeadSummary, OutreachGate, ProspectOutreachDraft} from '../prospect-types';
import {useCompany} from '../shared/current-company';
import {isProspectingConflictError, prospectingClient} from '../shared/prospecting-client';
import {useShellChrome} from '../shared/shell-chrome';
import {useStore} from '../shared/store-context';
import {Btn, Empty, HelpTip, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {OutreachEditorPane} from './OutreachEditorPane';
import {OutreachGateColumn, OutreachGateTopStrip} from './OutreachGatePanel';
import {
  applyLiveCompanyAndContactOverlay,
  buildOutreachCopyText,
  buildOutreachMailtoUrl,
  buildOutreachSidebarItems,
  canFinalizeOutreachDraft,
  canMarkOutreachSent,
  canSaveOutreachDraft,
  computeInlineDiff,
  createOutreachOpId,
  draftToEditorForm,
  extractOutreachErrorGates,
  hasManualDraftEdits,
  isOutreachFormDirty,
  outreachActionBlockHint,
  outreachStatusMeta,
  resolveOutreachGateLayout,
  summarizeOutreachGates,
  type OutreachEditorForm,
} from './outreach-state';
import {formatShortTimestamp} from './prospecting-state';

const NARROW_OUTREACH_QUERY = '(max-width: 1024px)';

function readNarrowViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_OUTREACH_QUERY).matches
    : false;
}

export function OutreachSection({
  initialLeadId,
  onClearInitialLeadId,
  onJumpToDossier,
  onJumpToFollowups,
  onJumpToLeads,
}: {
  initialLeadId: string | null;
  onClearInitialLeadId: () => void;
  onJumpToDossier: (leadId: string) => void;
  onJumpToFollowups: (leadId?: string) => void;
  onJumpToLeads: () => void;
}) {
  const {data, notify} = useStore();
  const {company} = useCompany();
  const {globalBotOpen, isCompactConcurrentViewport} = useShellChrome();

  const companies = useMemo(() => activeCompanies(data), [data]);
  const currentCompanyId = company.id;

  const [leads, setLeads] = useState<LeadSummary[]>([]);
  const [drafts, setDrafts] = useState<ProspectOutreachDraft[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(initialLeadId);
  const [draft, setDraft] = useState<ProspectOutreachDraft | null>(null);
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState('');

  const [form, setForm] = useState<OutreachEditorForm>({
    senderCompanyId: currentCompanyId,
    recipientName: '',
    recipientEmail: '',
    editedSubject: '',
    editedBody: '',
  });
  const [serverGatesOverride, setServerGatesOverride] = useState<OutreachGate[] | null>(null);
  const [actionError, setActionError] = useState('');
  const [copyFeedback, setCopyFeedback] = useState('');
  const [showDiff, setShowDiff] = useState(false);
  const [topGatesExpanded, setTopGatesExpanded] = useState(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState(readNarrowViewport);

  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [markingSent, setMarkingSent] = useState(false);
  const [sentDoneLeadId, setSentDoneLeadId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const draftAbortRef = useRef<AbortController | null>(null);
  const markSentOpRef = useRef<{key: string; opId: string} | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      draftAbortRef.current?.abort();
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(NARROW_OUTREACH_QUERY);
    const sync = () => setIsNarrowViewport(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  const loadList = useCallback(async (signal?: AbortSignal) => {
    setListLoading(true);
    setListError('');
    try {
      const [loadedDrafts, loadedLeads] = await Promise.all([
        prospectingClient.listOutreachDrafts(signal),
        prospectingClient.listLeads(signal),
      ]);
      if (!mountedRef.current || signal?.aborted) return;
      setDrafts(loadedDrafts);
      setLeads(loadedLeads);
    } catch (err) {
      if (!mountedRef.current || signal?.aborted) return;
      setListError(
        readableError(err instanceof Error ? err.message : '', '读取开发信草稿列表失败，请重试'),
      );
    } finally {
      if (mountedRef.current && !signal?.aborted) setListLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => controller.abort();
  }, [loadList]);

  useEffect(() => {
    if (!initialLeadId) return;
    setSelectedLeadId(initialLeadId);
    onClearInitialLeadId();
  }, [initialLeadId, onClearInitialLeadId]);

  const sidebarItems = useMemo(() => buildOutreachSidebarItems(leads, drafts), [leads, drafts]);

  useEffect(() => {
    if (!sidebarItems.length) {
      setSelectedLeadId(null);
      setDraft(null);
      return;
    }
    if (!selectedLeadId || !sidebarItems.some(item => item.lead.id === selectedLeadId)) {
      setSelectedLeadId(sidebarItems[0].lead.id);
    }
  }, [sidebarItems, selectedLeadId]);

  const applyLoadedDraft = useCallback(
    (loaded: ProspectOutreachDraft | null) => {
      setDraft(loaded);
      setServerGatesOverride(null);
      setActionError('');
      setCopyFeedback('');
      if (loaded) {
        setForm(draftToEditorForm(loaded, currentCompanyId));
        setDrafts(prev => {
          const exists = prev.some(item => item.id === loaded.id || item.leadId === loaded.leadId);
          return exists
            ? prev.map(item => (item.leadId === loaded.leadId ? loaded : item))
            : [loaded, ...prev];
        });
      }
    },
    [currentCompanyId],
  );

  const loadLeadDraft = useCallback(
    async (leadId: string) => {
      draftAbortRef.current?.abort();
      const controller = new AbortController();
      draftAbortRef.current = controller;
      setDraftLoading(true);
      setDraftError('');
      setActionError('');
      setServerGatesOverride(null);
      setSentDoneLeadId(null);
      try {
        const loaded = await prospectingClient.getLeadOutreach(leadId, controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        applyLoadedDraft(loaded);
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) return;
        setDraftError(
          readableError(err instanceof Error ? err.message : '', '读取首封开发信失败，请重试'),
        );
      } finally {
        if (mountedRef.current && !controller.signal.aborted) setDraftLoading(false);
      }
    },
    [applyLoadedDraft],
  );

  useEffect(() => {
    if (!selectedLeadId) return;
    setShowDiff(false);
    setTopGatesExpanded(false);
    markSentOpRef.current = null;
    void loadLeadDraft(selectedLeadId);
  }, [selectedLeadId, loadLeadDraft]);

  const activeLead = useMemo(
    () => sidebarItems.find(item => item.lead.id === selectedLeadId)?.lead ?? draft?.lead ?? null,
    [sidebarItems, selectedLeadId, draft],
  );

  const rawGates = serverGatesOverride ?? draft?.gates ?? [];
  const effectiveGates = useMemo(
    () => (draft ? applyLiveCompanyAndContactOverlay(rawGates, form, currentCompanyId) : []),
    [draft, rawGates, form, currentCompanyId],
  );
  const gateSummary = useMemo(() => summarizeOutreachGates(effectiveGates), [effectiveGates]);
  const dirty = useMemo(() => isOutreachFormDirty(draft, form), [draft, form]);
  const busy = saving || finalizing || markingSent;

  const layout = resolveOutreachGateLayout({
    globalBotOpen,
    isCompactConcurrentViewport,
    isNarrowViewport,
    showDiff,
  });

  const saveEnabled = canSaveOutreachDraft({draft, busy});
  const finalizeEnabled = canFinalizeOutreachDraft({
    draft,
    form,
    gates: effectiveGates,
    dirty,
    busy,
  });
  const markSentEnabled = canMarkOutreachSent({
    draft,
    form,
    gates: effectiveGates,
    dirty,
    busy,
  });
  const blockHint = outreachActionBlockHint({draft, gates: effectiveGates, dirty});

  const subjectDiff = useMemo(
    () => (draft && showDiff ? computeInlineDiff(draft.modelSubject, form.editedSubject) : []),
    [draft, showDiff, form.editedSubject],
  );
  const bodyDiff = useMemo(
    () => (draft && showDiff ? computeInlineDiff(draft.modelBody, form.editedBody) : []),
    [draft, showDiff, form.editedBody],
  );

  const mailtoUrl = useMemo(
    () => buildOutreachMailtoUrl(form.recipientEmail, form.editedSubject, form.editedBody),
    [form.recipientEmail, form.editedSubject, form.editedBody],
  );

  const senderCompanyName = useMemo(() => {
    const found = companies.find(c => c.id === form.senderCompanyId);
    if (found) return found.name;
    if (!form.senderCompanyId) return '未指定';
    return '已停用或未知公司';
  }, [companies, form.senderCompanyId]);

  const companyMismatch = Boolean(draft) && form.senderCompanyId !== currentCompanyId;

  function getStableMarkSentOpId(targetDraft: ProspectOutreachDraft): string {
    const key = `${targetDraft.id}:${targetDraft.version}`;
    if (markSentOpRef.current?.key === key) return markSentOpRef.current.opId;
    const opId = createOutreachOpId('manual-send');
    markSentOpRef.current = {key, opId};
    return opId;
  }

  async function handleGenerateInitialDraft() {
    if (!selectedLeadId || saving) return;
    setSaving(true);
    setActionError('');
    try {
      const created = await prospectingClient.saveOutreachDraft(selectedLeadId, {
        senderCompanyId: currentCompanyId,
        currentCompanyId,
      });
      if (!mountedRef.current) return;
      applyLoadedDraft(created);
      notify({text: '已生成首封开发信双稿（模型初稿只读保留，请核对门禁）', kind: 'success'});
    } catch (err) {
      if (!mountedRef.current) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(
        readableError(err instanceof Error ? err.message : '', '生成开发信双稿失败，请重试'),
      );
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function handleSaveInternalDraft() {
    if (!draft || !saveEnabled) return;
    setSaving(true);
    setActionError('');
    try {
      const updated = await prospectingClient.saveOutreachDraft(draft.leadId, {
        senderCompanyId: form.senderCompanyId,
        recipientName: form.recipientName.trim(),
        recipientEmail: form.recipientEmail.trim().toLowerCase(),
        editedSubject: form.editedSubject,
        editedBody: form.editedBody,
        version: draft.version,
        currentCompanyId,
      });
      if (!mountedRef.current) return;
      applyLoadedDraft(updated);
      const nextSummary = summarizeOutreachGates(updated.gates);
      notify({
        text: nextSummary.allPassed
          ? '内部草稿已保存，全部 8 项门禁已通过'
          : nextSummary.onlyMissingContactBlocked
            ? '已保存为内部草稿（缺收件人或已核实邮箱，暂不可对外定稿）'
            : `内部草稿已保存（仍有 ${nextSummary.blocked} 项门禁待处理）`,
        kind: nextSummary.allPassed ? 'success' : 'info',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '保存内部草稿失败，草稿内容已保留，请重试',
      );
      setActionError(msg);
      if (isProspectingConflictError(err)) {
        void loadLeadDraft(draft.leadId);
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function handleFinalizeDraft() {
    if (!draft || !finalizeEnabled) return;
    setFinalizing(true);
    setActionError('');
    try {
      const finalized = await prospectingClient.finalizeOutreachDraft(draft.id, {
        version: draft.version,
        currentCompanyId,
      });
      if (!mountedRef.current) return;
      applyLoadedDraft(finalized);
      notify({
        text: '门禁全部通过，已锁定定稿。请在外部邮箱手工发出后再登记已联系',
        kind: 'success',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '定稿未通过门禁检查，请按右侧清单逐项修复',
      );
      setActionError(msg);
      if (isProspectingConflictError(err)) {
        void loadLeadDraft(draft.leadId);
      }
    } finally {
      if (mountedRef.current) setFinalizing(false);
    }
  }

  async function handleMarkManuallySent() {
    if (!draft || !markSentEnabled) return;
    setMarkingSent(true);
    setActionError('');
    const opId = getStableMarkSentOpId(draft);
    try {
      await prospectingClient.markOutreachSent(draft.id, {
        opId,
        version: draft.version,
        currentCompanyId,
      });
      if (!mountedRef.current) return;
      markSentOpRef.current = null;
      const refreshed: ProspectOutreachDraft = {
        ...draft,
        status: 'manually_sent',
        version: draft.version + 1,
        updatedAt: new Date().toISOString(),
      };
      applyLoadedDraft(refreshed);
      setSentDoneLeadId(draft.leadId);
      notify({
        text: '已登记为已手工联系，系统已按上海工作日排定 +3 / +7 跟进提醒',
        kind: 'success',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '登记手工联系失败，请重试',
      );
      setActionError(msg);
      if (isProspectingConflictError(err)) {
        markSentOpRef.current = null;
        void loadLeadDraft(draft.leadId);
      }
    } finally {
      if (mountedRef.current) setMarkingSent(false);
    }
  }

  async function handleCopyDraft() {
    const text = buildOutreachCopyText(form.editedSubject, form.editedBody);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (!mountedRef.current) return;
      setCopyFeedback('已复制主题与正文（不会更改联系状态）');
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopyFeedback('');
      }, 3600);
    } catch {
      if (!mountedRef.current) return;
      setCopyFeedback('未能写入剪贴板，请手工全选复制（不会更改联系状态）');
    }
  }

  if (listError && sidebarItems.length === 0) {
    return (
      <div className="prospecting-outreach-shell">
        <div className="prospecting-banner is-danger" role="alert">
          <span>{listError}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={() => void loadList()}>
            重试
          </Btn>
        </div>
      </div>
    );
  }

  if (listLoading && sidebarItems.length === 0) {
    return (
      <div className="prospecting-state-box" role="status">
        正在读取首封开发信列表…
      </div>
    );
  }

  if (sidebarItems.length === 0) {
    return (
      <div className="prospecting-state-box">
        <Empty title="还没有可起草开发信的潜客">
          <p>请先在「找潜客」生成潜客并完成「线索背调」，再进入此页起草双稿与核查 8 项发前门禁；系统仅保存草稿，不会自动外发邮件。</p>
          <div className="prospecting-empty-actions">
            <Btn primary onClick={onJumpToLeads}>
              前往找潜客
            </Btn>
          </div>
        </Empty>
      </div>
    );
  }

  const draftMeta = draft ? outreachStatusMeta(draft.status, effectiveGates) : null;
  const isReadOnly = draft?.status === 'manually_sent' || Boolean(draft?.lead.dnc);
  const hasEdits = draft ? hasManualDraftEdits(draft, form) : false;

  return (
    <div className="prospecting-outreach-shell">
      {listError && (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{listError}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={() => void loadList()}>
            重试
          </Btn>
        </div>
      )}

      <div className="prospecting-outreach-layout">
        <aside className="prospecting-outreach-queue" aria-label="开发信潜客列表">
          <div className="prospecting-list-head">
            <span>潜客与草稿</span>
            <div className="prospecting-queue-head-ops">
              <span className="prospecting-num">{sidebarItems.length} 家</span>
              <Btn
                quiet
                className="prospecting-sm-btn"
                disabled={listLoading}
                onClick={() => void loadList()}
              >
                刷新
              </Btn>
            </div>
          </div>

          <div className="prospecting-list-scroll">
            {sidebarItems.map(item => {
              const selected = selectedLeadId === item.lead.id;
              const itemStatus = item.draft
                ? outreachStatusMeta(item.draft.status, item.draft.gates)
                : {label: '未建草稿', tone: 'muted' as const};
              return (
                <button
                  key={item.lead.id}
                  type="button"
                  className={`prospecting-report-item${selected ? ' is-active' : ''}`}
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => setSelectedLeadId(item.lead.id)}
                >
                  <div className="prospecting-report-item-top">
                    <strong>{item.lead.companyName}</strong>
                    {item.lead.dnc ? (
                      <span className="prospecting-chip is-danger">禁联</span>
                    ) : (
                      <span className={`prospecting-chip is-${itemStatus.tone}`}>
                        {itemStatus.label}
                      </span>
                    )}
                  </div>
                  <div className="prospecting-report-item-meta">
                    <span>{item.draft?.recipientEmail || item.lead.email || '未填邮箱'}</span>
                    {item.draft && (
                      <span className="prospecting-num">v{item.draft.version}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        <div className="prospecting-outreach-workspace">
          <div className="prospecting-outreach-main">
            <header className="prospecting-outreach-bar">
              <div className="prospecting-outreach-bar-left">
                <h2>{activeLead?.companyName ?? '首封开发信'}</h2>
                {draftMeta && (
                  <span className={`prospecting-chip is-${draftMeta.tone}`}>
                    {draftMeta.label}
                  </span>
                )}
                {draft && (
                  <span className="prospecting-muted-note prospecting-num">
                    版本 v{draft.version} · 更新于 {formatShortTimestamp(draft.updatedAt)}
                  </span>
                )}
              </div>

              <div className="prospecting-outreach-bar-right">
                <span className="prospecting-muted-note">
                  当前发件公司：<strong>{company.name}</strong>
                </span>
                {activeLead && (
                  <Btn
                    quiet
                    className="prospecting-sm-btn"
                    onClick={() => onJumpToDossier(activeLead.id)}
                  >
                    查看背调
                  </Btn>
                )}
                {draft && (
                  <button
                    type="button"
                    aria-pressed={showDiff}
                    className={`btn ${showDiff ? '' : 'quiet'} prospecting-sm-btn${showDiff ? ' is-active' : ''}`}
                    onClick={() => setShowDiff(prev => !prev)}
                  >
                    <GitDiff size={13} aria-hidden="true"/>
                    {showDiff ? '关闭初稿对照' : '对照初稿 Diff'}
                  </button>
                )}
              </div>
            </header>

            {draftError && (
              <div className="prospecting-banner is-danger" role="alert">
                <span>{draftError}</span>
                {selectedLeadId && (
                  <Btn
                    quiet
                    className="prospecting-sm-btn"
                    onClick={() => void loadLeadDraft(selectedLeadId)}
                  >
                    重试
                  </Btn>
                )}
              </div>
            )}

            {draftLoading && !draft ? (
              <div className="prospecting-state-box" role="status">
                正在读取开发信草稿与 8 项发前门禁…
              </div>
            ) : !draft ? (
              <div className="prospecting-state-box">
                <Empty title={`尚未为「${activeLead?.companyName ?? '该潜客'}」生成首封开发信`}>
                  <p>
                    系统将生成只读模型初稿与独立人工编辑稿，并逐项运行 8 类发前硬门禁。缺邮箱仍可存内部草稿，系统绝不自动外发邮件。
                  </p>
                  {actionError && (
                    <p className="prospecting-inline-error" role="alert">
                      {actionError}
                    </p>
                  )}
                  <div className="prospecting-empty-actions">
                    <Btn
                      primary
                      disabled={saving || Boolean(activeLead?.dnc)}
                      onClick={() => void handleGenerateInitialDraft()}
                    >
                      {saving ? '正在生成双稿…' : '生成并保存初始双稿'}
                    </Btn>
                    {activeLead && (
                      <Btn quiet onClick={() => onJumpToDossier(activeLead.id)}>
                        先查看企业背调
                      </Btn>
                    )}
                  </div>
                </Empty>
              </div>
            ) : (
              <>
                {draft.status === 'invalidated' && (
                  <div className="prospecting-banner is-danger" role="alert">
                    <div className="prospecting-banner-lead">
                      <Prohibit size={16} weight="fill" aria-hidden="true"/>
                      <span>
                        <strong>草稿已失效：</strong>
                        {draft.invalidatedReason || '关联背调证据已撤销或命中永久禁联，当前禁止定稿与登记已手工联系。'}
                      </span>
                    </div>
                    {!draft.lead.dnc && (
                      <Btn
                        quiet
                        className="prospecting-sm-btn"
                        onClick={() => onJumpToDossier(draft.leadId)}
                      >
                        前往背调修复
                      </Btn>
                    )}
                  </div>
                )}

                {sentDoneLeadId === draft.leadId && (
                  <div className="prospecting-banner is-info" role="status">
                    <div className="prospecting-banner-lead">
                      <CheckCircle size={16} weight="fill" aria-hidden="true"/>
                      <span>
                        已登记为已手工联系，系统已生成 D+3 / D+7 工作日跟进排期。
                      </span>
                    </div>
                    <Btn
                      quiet
                      className="prospecting-sm-btn"
                      onClick={() => onJumpToFollowups(draft.leadId)}
                    >
                      前往 +3/+7 队列
                      <ArrowRight size={13} aria-hidden="true"/>
                    </Btn>
                  </div>
                )}

                {actionError && (
                  <div className="prospecting-banner is-danger" role="alert">
                    <div className="prospecting-banner-lead">
                      <Warning size={16} weight="fill" aria-hidden="true"/>
                      <span>{actionError}</span>
                    </div>
                  </div>
                )}

                {companyMismatch && draft.status !== 'manually_sent' && (
                  <div className="prospecting-banner is-warn" role="status">
                    <div className="prospecting-banner-lead">
                      <Warning size={15} weight="fill" aria-hidden="true"/>
                      <span>
                        草稿发件公司（{senderCompanyName}）与当前登录公司（{company.name}）不一致，定稿将被门禁拦截。
                      </span>
                    </div>
                    <Btn
                      quiet
                      className="prospecting-sm-btn"
                      disabled={isReadOnly}
                      onClick={() =>
                        setForm(prev => ({...prev, senderCompanyId: currentCompanyId}))
                      }
                    >
                      改用当前公司
                    </Btn>
                  </div>
                )}

                {layout.gatePlacement === 'top_strip' && (
                  <OutreachGateTopStrip
                    gates={effectiveGates}
                    summary={gateSummary}
                    expanded={topGatesExpanded}
                    onToggle={() => setTopGatesExpanded(prev => !prev)}
                  />
                )}

                <div
                  className="prospecting-outreach-fields"
                  onKeyDown={preventImeSubmit}
                >
                  <label className="form-field">
                    <span>收件人姓名</span>
                    <input
                      type="text"
                      name="recipientName"
                      autoComplete="off"
                      disabled={isReadOnly}
                      value={form.recipientName}
                      onChange={e =>
                        setForm(prev => ({...prev, recipientName: e.target.value}))
                      }
                      placeholder="如：Mr. Minh…"
                    />
                  </label>
                  <label className="form-field">
                    <span>收件邮箱</span>
                    <input
                      type="email"
                      name="recipientEmail"
                      inputMode="email"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={isReadOnly}
                      value={form.recipientEmail}
                      onChange={e =>
                        setForm(prev => ({...prev, recipientEmail: e.target.value}))
                      }
                      placeholder="如：purchasing@company.com…"
                    />
                  </label>
                  <label className="form-field">
                    <span>发件公司</span>
                    <select
                      name="senderCompanyId"
                      aria-label="发件公司"
                      disabled={isReadOnly}
                      value={form.senderCompanyId}
                      onChange={e =>
                        setForm(prev => ({...prev, senderCompanyId: e.target.value}))
                      }
                    >
                      {!companies.some(c => c.id === form.senderCompanyId) && (
                        <option value={form.senderCompanyId}>
                          {senderCompanyName}
                        </option>
                      )}
                      {companies.map(item => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                          {item.id === currentCompanyId ? '（当前公司）' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <OutreachEditorPane
                  diffLayout={layout.diffLayout}
                  subjectDiff={subjectDiff}
                  bodyDiff={bodyDiff}
                  form={form}
                  hasEdits={hasEdits}
                  isReadOnly={isReadOnly}
                  onRestoreModel={() =>
                    setForm(prev => ({
                      ...prev,
                      editedSubject: draft.modelSubject,
                      editedBody: draft.modelBody,
                    }))
                  }
                  onChangeSubject={value => {
                    setForm(prev => ({...prev, editedSubject: value}));
                    if (copyFeedback) setCopyFeedback('');
                  }}
                  onChangeBody={value => {
                    setForm(prev => ({...prev, editedBody: value}));
                    if (copyFeedback) setCopyFeedback('');
                  }}
                />

                <footer className="prospecting-outreach-foot">
                  <div className="prospecting-outreach-foot-secondary">
                    <Btn
                      className="prospecting-sm-btn"
                      disabled={!saveEnabled}
                      onClick={() => void handleSaveInternalDraft()}
                    >
                      {saving ? '正在保存…' : '保存内部草稿'}
                    </Btn>

                    <Btn
                      quiet
                      className="prospecting-sm-btn"
                      disabled={!form.editedBody.trim() && !form.editedSubject.trim()}
                      title="复制主题与正文到剪贴板，不会更改联系状态"
                      onClick={() => void handleCopyDraft()}
                    >
                      <Copy size={13} aria-hidden="true"/>
                      复制正文
                    </Btn>

                    {mailtoUrl ? (
                      <a
                        href={mailtoUrl}
                        className="btn quiet prospecting-sm-btn"
                        aria-label="用本地邮箱打开（不改联系状态）"
                        title="仅唤起本机邮件客户端填入草稿，不会更改联系状态"
                      >
                        <EnvelopeSimple size={13} aria-hidden="true"/>
                        用本地邮箱打开
                      </a>
                    ) : (
                      <Btn
                        quiet
                        className="prospecting-sm-btn"
                        disabled
                        title="请先填写有效收件邮箱后再唤起本地邮件客户端"
                      >
                        <EnvelopeSimple size={13} aria-hidden="true"/>
                        用本地邮箱打开
                      </Btn>
                    )}

                    <HelpTip
                      label="手工发信说明"
                      text="系统绝不自动外发邮件。复制正文或用本地邮箱打开均不会更改联系状态；请在外部邮箱手工发送完成后，再点击右侧「登记为已手工联系」。"
                    />

                    {copyFeedback && (
                      <span className="prospecting-copy-status" role="status" aria-live="polite">
                        {copyFeedback}
                      </span>
                    )}
                  </div>

                  <div className="prospecting-outreach-foot-primary">
                    {blockHint && (
                      <span className="prospecting-muted-note">{blockHint}</span>
                    )}

                    {draft.status !== 'manually_sent' && draft.status !== 'ready_for_manual_send' && (
                      <Btn
                        className="prospecting-sm-btn"
                        disabled={!finalizeEnabled}
                        onClick={() => void handleFinalizeDraft()}
                      >
                        {finalizing ? '正在定稿…' : '通过门禁并定稿'}
                      </Btn>
                    )}

                    {draft.status === 'manually_sent' ? (
                      <Btn
                        primary
                        className="prospecting-sm-btn"
                        onClick={() => onJumpToFollowups(draft.leadId)}
                      >
                        查看 +3/+7 跟进队列
                        <ArrowRight size={13} aria-hidden="true"/>
                      </Btn>
                    ) : (
                      <Btn
                        primary
                        className="prospecting-sm-btn"
                        disabled={!markSentEnabled}
                        onClick={() => void handleMarkManuallySent()}
                      >
                        <PaperPlaneTilt size={13} aria-hidden="true"/>
                        {markingSent ? '正在登记…' : '登记为已手工联系'}
                      </Btn>
                    )}
                  </div>
                </footer>
              </>
            )}
          </div>

          {draft && layout.gatePlacement === 'right_column' && (
            <OutreachGateColumn gates={effectiveGates} summary={gateSummary}/>
          )}
        </div>
      </div>
    </div>
  );
}
