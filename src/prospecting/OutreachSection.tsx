import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {GitDiff} from '@phosphor-icons/react';
import {activeCompanies} from '../companies';
import type {LeadSummary, OutreachGate, ProspectOutreachDraft} from '../prospect-types';
import {useCompany} from '../shared/current-company';
import {isProspectingConflictError, prospectingClient} from '../shared/prospecting-client';
import {useShellChrome} from '../shared/shell-chrome';
import {useStore} from '../shared/store-context';
import {Btn, Empty, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {OutreachEditorPane} from './OutreachEditorPane';
import {OutreachGateColumn, OutreachGateTopStrip} from './OutreachGatePanel';
import {
  OutreachActionFooter,
  OutreachDraftBanners,
  OutreachLeadQueue,
} from './OutreachWorkspaceChrome';
import {
  applyLiveCompanyAndContactOverlay,
  applyRemoteOutreachRefresh,
  buildCreateInitialDraftInput,
  buildOutreachConflictState,
  buildOutreachCopyText,
  buildOutreachMailtoUrl,
  buildOutreachSidebarItems,
  canFinalizeOutreachDraft,
  canMarkOutreachSent,
  canSaveOutreachDraft,
  computeInlineDiff,
  createOutreachOpId,
  draftToEditorForm,
  emptyOutreachEditorForm,
  extractOutreachErrorGates,
  hasManualDraftEdits,
  isCurrentOutreachResponse,
  isOutreachFormDirty,
  isOutreachLeadReady,
  outreachActionBlockHint,
  outreachStatusMeta,
  resolveOutreachGateLayout,
  resolveOutreachSelectedLeadId,
  summarizeOutreachGates,
  type OutreachConflictState,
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
  const [listLoaded, setListLoaded] = useState(false);
  const [listError, setListError] = useState('');

  const [requestedLeadId, setRequestedLeadId] = useState<string | null>(initialLeadId);
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(initialLeadId);
  const [loadedLeadId, setLoadedLeadId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ProspectOutreachDraft | null>(null);
  const [draftLoading, setDraftLoading] = useState(Boolean(initialLeadId));
  const [draftError, setDraftError] = useState('');

  const [form, setForm] = useState<OutreachEditorForm>(() =>
    emptyOutreachEditorForm(currentCompanyId),
  );
  const [serverGatesOverride, setServerGatesOverride] = useState<OutreachGate[] | null>(null);
  const [actionError, setActionError] = useState('');
  const [conflictState, setConflictState] = useState<OutreachConflictState | null>(null);
  const [createConflictNotice, setCreateConflictNotice] = useState('');
  const [copyFeedback, setCopyFeedback] = useState('');
  const [showDiff, setShowDiff] = useState(false);
  const [topGatesExpanded, setTopGatesExpanded] = useState(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState(readNarrowViewport);

  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [markingSent, setMarkingSent] = useState(false);
  const [sentDoneLeadId, setSentDoneLeadId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeLeadIdRef = useRef<string | null>(initialLeadId);
  const detailSeqRef = useRef(0);
  const draftRef = useRef<ProspectOutreachDraft | null>(null);
  const formRef = useRef<OutreachEditorForm>(form);
  const draftAbortRef = useRef<AbortController | null>(null);
  const markSentOpRef = useRef<{key: string; opId: string} | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  draftRef.current = draft;
  formRef.current = form;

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

  const isCurrentResponse = useCallback(
    (leadId: string, seq: number) =>
      mountedRef.current &&
      isCurrentOutreachResponse({
        leadId,
        activeLeadId: activeLeadIdRef.current,
        seq,
        latestSeq: detailSeqRef.current,
      }),
    [],
  );

  const upsertDraftInList = useCallback((loaded: ProspectOutreachDraft) => {
    setDrafts(prev => {
      const exists = prev.some(item => item.id === loaded.id || item.leadId === loaded.leadId);
      return exists
        ? prev.map(item => (item.leadId === loaded.leadId ? loaded : item))
        : [loaded, ...prev];
    });
  }, []);

  const commitDraftAndForm = useCallback(
    (leadId: string, loaded: ProspectOutreachDraft | null, options?: {preserveAlert?: boolean}) => {
      setLoadedLeadId(leadId);
      setDraft(loaded);
      draftRef.current = loaded;
      const nextForm = loaded
        ? draftToEditorForm(loaded, currentCompanyId)
        : emptyOutreachEditorForm(currentCompanyId);
      setForm(nextForm);
      formRef.current = nextForm;
      setServerGatesOverride(null);
      if (!options?.preserveAlert) {
        setActionError('');
        setConflictState(null);
        setCreateConflictNotice('');
      }
      setCopyFeedback('');
      if (loaded) upsertDraftInList(loaded);
    },
    [currentCompanyId, upsertDraftInList],
  );

  const selectLead = useCallback(
    (nextLeadId: string | null, options?: {keepRequested?: boolean}) => {
      if (!options?.keepRequested) setRequestedLeadId(null);
      if (activeLeadIdRef.current === nextLeadId) return;
      activeLeadIdRef.current = nextLeadId;
      detailSeqRef.current += 1;
      draftAbortRef.current?.abort();
      markSentOpRef.current = null;
      setSelectedLeadId(nextLeadId);
      setLoadedLeadId(null);
      setDraft(null);
      draftRef.current = null;
      const blank = emptyOutreachEditorForm(currentCompanyId);
      setForm(blank);
      formRef.current = blank;
      setDraftLoading(Boolean(nextLeadId));
      setDraftError('');
      setActionError('');
      setConflictState(null);
      setCreateConflictNotice('');
      setServerGatesOverride(null);
      setCopyFeedback('');
      setSentDoneLeadId(null);
      setShowDiff(false);
      setTopGatesExpanded(false);
      setSaving(false);
      setFinalizing(false);
      setMarkingSent(false);
    },
    [currentCompanyId],
  );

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
      setListLoaded(true);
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
    setRequestedLeadId(initialLeadId);
    selectLead(initialLeadId, {keepRequested: true});
    onClearInitialLeadId();
  }, [initialLeadId, selectLead, onClearInitialLeadId]);

  const sidebarItems = useMemo(() => buildOutreachSidebarItems(leads, drafts), [leads, drafts]);

  useEffect(() => {
    if (!listLoaded) return;
    const nextId = resolveOutreachSelectedLeadId({
      listLoaded,
      sidebarItems,
      selectedLeadId,
      requestedLeadId,
    });
    if (requestedLeadId) setRequestedLeadId(null);
    if (nextId !== selectedLeadId) selectLead(nextId);
  }, [listLoaded, sidebarItems, selectedLeadId, requestedLeadId, selectLead]);

  const loadLeadDraft = useCallback(
    async (leadId: string, options?: {preserveForm?: boolean; preserveAlert?: boolean}) => {
      draftAbortRef.current?.abort();
      const controller = new AbortController();
      draftAbortRef.current = controller;
      const seq = ++detailSeqRef.current;
      const preserveForm = Boolean(options?.preserveForm);
      const preserveAlert = Boolean(options?.preserveAlert);

      if (!preserveForm) {
        setDraftLoading(true);
        setSentDoneLeadId(null);
      }
      setDraftError('');
      if (!preserveAlert) {
        setActionError('');
        setConflictState(null);
        setCreateConflictNotice('');
      }
      setServerGatesOverride(null);

      try {
        const loaded = await prospectingClient.getLeadOutreach(leadId, controller.signal);
        if (controller.signal.aborted || !isCurrentResponse(leadId, seq)) return;
        if (preserveForm) {
          const merged = applyRemoteOutreachRefresh({
            currentDraft: draftRef.current,
            currentForm: formRef.current,
            remoteDraft: loaded,
            fallbackCompanyId: currentCompanyId,
          });
          setLoadedLeadId(leadId);
          setDraft(merged.draft);
          draftRef.current = merged.draft;
          setForm(merged.form);
          formRef.current = merged.form;
          if (loaded) upsertDraftInList(loaded);
          if (!merged.preservedLocalEdits && !preserveAlert) setConflictState(null);
        } else {
          commitDraftAndForm(leadId, loaded, {preserveAlert});
        }
      } catch (err) {
        if (controller.signal.aborted || !isCurrentResponse(leadId, seq)) return;
        setDraftError(
          readableError(err instanceof Error ? err.message : '', '读取首封开发信失败，请重试'),
        );
      } finally {
        if (!controller.signal.aborted && isCurrentResponse(leadId, seq)) {
          setDraftLoading(false);
        }
      }
    },
    [currentCompanyId, commitDraftAndForm, isCurrentResponse, upsertDraftInList],
  );

  const selectedLeadExists = useMemo(
    () => Boolean(selectedLeadId) && sidebarItems.some(item => item.lead.id === selectedLeadId),
    [sidebarItems, selectedLeadId],
  );

  useEffect(() => {
    if (!listLoaded || !selectedLeadId || !selectedLeadExists) return;
    void loadLeadDraft(selectedLeadId);
  }, [listLoaded, selectedLeadId, selectedLeadExists, loadLeadDraft]);

  const handleRefreshList = useCallback(async () => {
    const targetLeadId = activeLeadIdRef.current;
    await Promise.all([
      loadList(),
      targetLeadId
        ? loadLeadDraft(targetLeadId, {
            preserveForm: true,
            preserveAlert: Boolean(conflictState),
          })
        : Promise.resolve(),
    ]);
  }, [loadList, loadLeadDraft, conflictState]);

  const isLeadReady = isOutreachLeadReady({
    selectedLeadId,
    loadedLeadId,
    draft,
    draftLoading,
    draftError,
  });
  const matchedDraft = isLeadReady && draft && draft.leadId === selectedLeadId ? draft : null;

  const activeLead = useMemo(() => {
    const fromSidebar = sidebarItems.find(item => item.lead.id === selectedLeadId)?.lead;
    return fromSidebar ?? matchedDraft?.lead ?? null;
  }, [sidebarItems, selectedLeadId, matchedDraft]);

  const rawGates = serverGatesOverride ?? matchedDraft?.gates ?? [];
  const effectiveGates = useMemo(
    () =>
      matchedDraft
        ? applyLiveCompanyAndContactOverlay(
            rawGates,
            form,
            currentCompanyId,
            matchedDraft.lead.dnc,
          )
        : [],
    [matchedDraft, rawGates, form, currentCompanyId],
  );
  const gateSummary = useMemo(() => summarizeOutreachGates(effectiveGates), [effectiveGates]);
  const dirty = useMemo(() => isOutreachFormDirty(matchedDraft, form), [matchedDraft, form]);
  const busy = saving || finalizing || markingSent;

  const layout = resolveOutreachGateLayout({
    globalBotOpen,
    isCompactConcurrentViewport,
    isNarrowViewport,
    showDiff,
  });

  const saveEnabled = canSaveOutreachDraft({
    draft: matchedDraft,
    busy,
    ready: isLeadReady,
    selectedLeadId,
  });
  const finalizeEnabled = canFinalizeOutreachDraft({
    draft: matchedDraft,
    form,
    gates: effectiveGates,
    dirty,
    busy: busy || Boolean(conflictState),
    ready: isLeadReady,
    selectedLeadId,
  });
  const markSentEnabled = canMarkOutreachSent({
    draft: matchedDraft,
    form,
    gates: effectiveGates,
    dirty,
    busy: busy || Boolean(conflictState),
    ready: isLeadReady,
    selectedLeadId,
  });
  const copyEnabled =
    isLeadReady &&
    Boolean(matchedDraft) &&
    (Boolean(form.editedBody.trim()) || Boolean(form.editedSubject.trim()));
  const blockHint = outreachActionBlockHint({draft: matchedDraft, gates: effectiveGates, dirty});

  const subjectDiff = useMemo(
    () =>
      matchedDraft && showDiff
        ? computeInlineDiff(matchedDraft.modelSubject, form.editedSubject)
        : [],
    [matchedDraft, showDiff, form.editedSubject],
  );
  const bodyDiff = useMemo(
    () =>
      matchedDraft && showDiff ? computeInlineDiff(matchedDraft.modelBody, form.editedBody) : [],
    [matchedDraft, showDiff, form.editedBody],
  );
  const mailtoUrl = useMemo(
    () =>
      isLeadReady && matchedDraft
        ? buildOutreachMailtoUrl(form.recipientEmail, form.editedSubject, form.editedBody)
        : null,
    [isLeadReady, matchedDraft, form.recipientEmail, form.editedSubject, form.editedBody],
  );

  const senderCompanyName = useMemo(() => {
    const found = companies.find(c => c.id === form.senderCompanyId);
    if (found) return found.name;
    return form.senderCompanyId ? '已停用或未知公司' : '未指定';
  }, [companies, form.senderCompanyId]);

  const companyMismatch = Boolean(matchedDraft) && form.senderCompanyId !== currentCompanyId;

  function getStableMarkSentOpId(targetDraft: ProspectOutreachDraft): string {
    const key = `${targetDraft.id}:${targetDraft.version}`;
    if (markSentOpRef.current?.key === key) return markSentOpRef.current.opId;
    const opId = createOutreachOpId('manual-send');
    markSentOpRef.current = {key, opId};
    return opId;
  }

  function updateForm(updater: (prev: OutreachEditorForm) => OutreachEditorForm) {
    setForm(prev => {
      const next = updater(prev);
      formRef.current = next;
      return next;
    });
  }

  function handleAcceptRemoteDraft() {
    if (!matchedDraft || !isLeadReady || busy) return;
    commitDraftAndForm(matchedDraft.leadId, matchedDraft);
  }

  async function syncRemoteAfterWriteConflict(
    targetLeadId: string,
    seq: number,
    options: {keepLocalForm: boolean},
  ): Promise<ProspectOutreachDraft | null> {
    try {
      const remote = await prospectingClient.getLeadOutreach(targetLeadId);
      if (!isCurrentResponse(targetLeadId, seq) || !remote) return null;
      if (options.keepLocalForm) {
        setLoadedLeadId(targetLeadId);
        setDraft(remote);
        draftRef.current = remote;
        setServerGatesOverride(null);
        upsertDraftInList(remote);
      } else {
        commitDraftAndForm(targetLeadId, remote, {preserveAlert: true});
      }
      return remote;
    } catch {
      return null;
    }
  }

  async function handleGenerateInitialDraft() {
    if (!selectedLeadId || !isLeadReady || matchedDraft || busy || activeLead?.dnc) return;
    const targetLeadId = selectedLeadId;
    const seq = ++detailSeqRef.current;
    setSaving(true);
    setActionError('');
    setCreateConflictNotice('');
    try {
      const created = await prospectingClient.saveOutreachDraft(
        targetLeadId,
        buildCreateInitialDraftInput(currentCompanyId),
      );
      if (!isCurrentResponse(targetLeadId, seq)) return;
      commitDraftAndForm(targetLeadId, created);
      notify({text: '已生成首封开发信双稿（模型初稿只读保留，请核对门禁）', kind: 'success'});
    } catch (err) {
      if (!isCurrentResponse(targetLeadId, seq)) return;
      if (isProspectingConflictError(err)) {
        const existing = await syncRemoteAfterWriteConflict(targetLeadId, seq, {
          keepLocalForm: false,
        });
        if (existing) {
          const noticeText = '该企业已有最新草稿，已为你载入当前版本';
          setActionError('');
          setCreateConflictNotice(noticeText);
          notify({text: noticeText, kind: 'info'});
          return;
        }
      }
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(
        readableError(err instanceof Error ? err.message : '', '生成开发信双稿失败，请重试'),
      );
    } finally {
      if (isCurrentResponse(targetLeadId, seq)) setSaving(false);
    }
  }

  async function handleSaveInternalDraft() {
    if (!matchedDraft || !selectedLeadId || !saveEnabled || matchedDraft.leadId !== selectedLeadId) {
      return;
    }
    const targetLeadId = matchedDraft.leadId;
    const seq = ++detailSeqRef.current;
    setSaving(true);
    setActionError('');
    setCreateConflictNotice('');
    try {
      const updated = await prospectingClient.saveOutreachDraft(targetLeadId, {
        senderCompanyId: form.senderCompanyId,
        recipientName: form.recipientName.trim(),
        recipientEmail: form.recipientEmail.trim().toLowerCase(),
        editedSubject: form.editedSubject,
        editedBody: form.editedBody,
        version: matchedDraft.version,
        currentCompanyId,
      });
      if (!isCurrentResponse(targetLeadId, seq)) return;
      commitDraftAndForm(targetLeadId, updated);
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
      if (!isCurrentResponse(targetLeadId, seq)) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '保存内部草稿失败，草稿内容已保留，请重试',
      );
      if (isProspectingConflictError(err)) {
        const remote = await syncRemoteAfterWriteConflict(targetLeadId, seq, {
          keepLocalForm: true,
        });
        if (!isCurrentResponse(targetLeadId, seq)) return;
        if (remote) {
          setConflictState(buildOutreachConflictState(remote));
          setActionError('');
        } else {
          setActionError(msg);
        }
      } else {
        setActionError(msg);
      }
    } finally {
      if (isCurrentResponse(targetLeadId, seq)) setSaving(false);
    }
  }

  async function handleFinalizeDraft() {
    if (
      !matchedDraft ||
      !selectedLeadId ||
      !finalizeEnabled ||
      matchedDraft.leadId !== selectedLeadId
    ) {
      return;
    }
    const targetLeadId = matchedDraft.leadId;
    const seq = ++detailSeqRef.current;
    setFinalizing(true);
    setActionError('');
    setCreateConflictNotice('');
    try {
      const finalized = await prospectingClient.finalizeOutreachDraft(matchedDraft.id, {
        version: matchedDraft.version,
        currentCompanyId,
      });
      if (!isCurrentResponse(targetLeadId, seq)) return;
      commitDraftAndForm(targetLeadId, finalized);
      notify({
        text: '门禁全部通过，已锁定定稿。请在外部邮箱手工发出后再登记已联系',
        kind: 'success',
      });
    } catch (err) {
      if (!isCurrentResponse(targetLeadId, seq)) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(
        readableError(
          err instanceof Error ? err.message : '',
          '定稿未通过门禁检查，请按右侧清单逐项修复',
        ),
      );
      if (isProspectingConflictError(err)) {
        await syncRemoteAfterWriteConflict(targetLeadId, seq, {keepLocalForm: dirty});
      }
    } finally {
      if (isCurrentResponse(targetLeadId, seq)) setFinalizing(false);
    }
  }

  async function handleMarkManuallySent() {
    if (
      !matchedDraft ||
      !selectedLeadId ||
      !markSentEnabled ||
      matchedDraft.leadId !== selectedLeadId
    ) {
      return;
    }
    const targetLeadId = matchedDraft.leadId;
    const seq = ++detailSeqRef.current;
    setMarkingSent(true);
    setActionError('');
    setCreateConflictNotice('');
    const opId = getStableMarkSentOpId(matchedDraft);
    try {
      await prospectingClient.markOutreachSent(matchedDraft.id, {
        opId,
        version: matchedDraft.version,
        currentCompanyId,
      });
      if (!isCurrentResponse(targetLeadId, seq)) return;
      markSentOpRef.current = null;
      const refreshed: ProspectOutreachDraft = {
        ...matchedDraft,
        status: 'manually_sent',
        version: matchedDraft.version + 1,
        updatedAt: new Date().toISOString(),
      };
      commitDraftAndForm(targetLeadId, refreshed);
      setSentDoneLeadId(targetLeadId);
      notify({
        text: '已登记为已手工联系，系统已按上海工作日排定 +3 / +7 跟进提醒',
        kind: 'success',
      });
    } catch (err) {
      if (!isCurrentResponse(targetLeadId, seq)) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(
        readableError(err instanceof Error ? err.message : '', '登记手工联系失败，请重试'),
      );
      if (isProspectingConflictError(err)) {
        markSentOpRef.current = null;
        await syncRemoteAfterWriteConflict(targetLeadId, seq, {keepLocalForm: dirty});
      }
    } finally {
      if (isCurrentResponse(targetLeadId, seq)) setMarkingSent(false);
    }
  }

  async function handleCopyDraft() {
    if (!copyEnabled) return;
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

  if ((listLoading || !listLoaded) && sidebarItems.length === 0) {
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

  const draftMeta = matchedDraft ? outreachStatusMeta(matchedDraft.status, effectiveGates) : null;
  const isReadOnly =
    !isLeadReady ||
    !matchedDraft ||
    matchedDraft.status === 'manually_sent' ||
    Boolean(matchedDraft.lead.dnc);
  const hasEdits = matchedDraft ? hasManualDraftEdits(matchedDraft, form) : false;

  return (
    <div className="prospecting-outreach-shell">
      {listError && (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{listError}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={() => void handleRefreshList()}>
            重试
          </Btn>
        </div>
      )}

      <div className="prospecting-outreach-layout">
        <OutreachLeadQueue
          items={sidebarItems}
          selectedLeadId={selectedLeadId}
          listLoading={listLoading}
          onRefresh={() => void handleRefreshList()}
          onSelectLead={leadId => selectLead(leadId)}
        />

        <div className="prospecting-outreach-workspace">
          <div className="prospecting-outreach-main">
            <header className="prospecting-outreach-bar">
              <div className="prospecting-outreach-bar-left">
                <h2>{activeLead?.companyName ?? '首封开发信'}</h2>
                {matchedDraft?.lead.dnc && (
                  <span className="prospecting-chip is-danger">永久禁联</span>
                )}
                {draftMeta && (
                  <span className={`prospecting-chip is-${draftMeta.tone}`}>
                    {draftMeta.label}
                  </span>
                )}
                {matchedDraft && (
                  <span className="prospecting-muted-note prospecting-num">
                    版本 v{matchedDraft.version} · 更新于 {formatShortTimestamp(matchedDraft.updatedAt)}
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
                {matchedDraft && (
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

            {draftLoading || (!isLeadReady && !draftError) ? (
              <div className="prospecting-state-box" role="status">
                正在读取开发信草稿与 8 项发前门禁…
              </div>
            ) : !isLeadReady ? (
              <div className="prospecting-state-box" role="status">
                读取该企业草稿失败，当前操作已锁定。请点击上方「重试」后继续。
              </div>
            ) : !matchedDraft ? (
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
                      disabled={!isLeadReady || saving || Boolean(activeLead?.dnc)}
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
                <OutreachDraftBanners
                  draft={matchedDraft}
                  createConflictNotice={createConflictNotice}
                  conflictState={conflictState}
                  sentDoneLeadId={sentDoneLeadId}
                  actionError={actionError}
                  companyMismatch={companyMismatch}
                  senderCompanyName={senderCompanyName}
                  currentCompanyName={company.name}
                  isReadOnly={isReadOnly}
                  saving={saving}
                  busy={busy}
                  saveEnabled={saveEnabled}
                  onJumpToDossier={onJumpToDossier}
                  onJumpToFollowups={onJumpToFollowups}
                  onRetrySaveWithLocalEdits={() => void handleSaveInternalDraft()}
                  onAcceptRemoteDraft={handleAcceptRemoteDraft}
                  onUseCurrentCompany={() =>
                    updateForm(prev => ({...prev, senderCompanyId: currentCompanyId}))
                  }
                />

                {layout.gatePlacement === 'top_strip' && (
                  <OutreachGateTopStrip
                    gates={effectiveGates}
                    summary={gateSummary}
                    expanded={topGatesExpanded}
                    onToggle={() => setTopGatesExpanded(prev => !prev)}
                  />
                )}

                <div className="prospecting-outreach-fields" onKeyDown={preventImeSubmit}>
                  <label className="form-field">
                    <span>收件人姓名</span>
                    <input
                      type="text"
                      name="recipientName"
                      autoComplete="off"
                      disabled={isReadOnly}
                      value={form.recipientName}
                      onChange={e =>
                        updateForm(prev => ({...prev, recipientName: e.target.value}))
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
                        updateForm(prev => ({...prev, recipientEmail: e.target.value}))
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
                        updateForm(prev => ({...prev, senderCompanyId: e.target.value}))
                      }
                    >
                      {!companies.some(c => c.id === form.senderCompanyId) && (
                        <option value={form.senderCompanyId}>{senderCompanyName}</option>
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
                    updateForm(prev => ({
                      ...prev,
                      editedSubject: matchedDraft.modelSubject,
                      editedBody: matchedDraft.modelBody,
                    }))
                  }
                  onChangeSubject={value => {
                    updateForm(prev => ({...prev, editedSubject: value}));
                    if (copyFeedback) setCopyFeedback('');
                  }}
                  onChangeBody={value => {
                    updateForm(prev => ({...prev, editedBody: value}));
                    if (copyFeedback) setCopyFeedback('');
                  }}
                />

                <OutreachActionFooter
                  draft={matchedDraft}
                  saveEnabled={saveEnabled}
                  copyEnabled={copyEnabled}
                  finalizeEnabled={finalizeEnabled}
                  markSentEnabled={markSentEnabled}
                  saving={saving}
                  finalizing={finalizing}
                  markingSent={markingSent}
                  mailtoUrl={mailtoUrl}
                  copyFeedback={copyFeedback}
                  blockHint={blockHint}
                  onSave={() => void handleSaveInternalDraft()}
                  onCopy={() => void handleCopyDraft()}
                  onFinalize={() => void handleFinalizeDraft()}
                  onMarkSent={() => void handleMarkManuallySent()}
                  onJumpToFollowups={onJumpToFollowups}
                />
              </>
            )}
          </div>

          {matchedDraft && layout.gatePlacement === 'right_column' && (
            <OutreachGateColumn gates={effectiveGates} summary={gateSummary}/>
          )}
        </div>
      </div>
    </div>
  );
}
