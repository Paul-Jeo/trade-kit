import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {activeCompanies} from '../companies.ts';
import type {LeadSummary, OutreachGate, ProspectOutreachDraft} from '../prospect-types.ts';
import {useCompany} from '../shared/current-company.ts';
import {isProspectingConflictError, prospectingClient} from '../shared/prospecting-client.ts';
import {useShellChrome} from '../shared/shell-chrome.tsx';
import {useStore} from '../shared/store-context.ts';
import {readableError} from '../shared/ui-errors.ts';
import {
  applyLeadDncToDraft,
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
  isCurrentOutreachWriteResponse,
  isOutreachEditorFormDirty,
  isOutreachFormDirty,
  isOutreachLeadReady,
  mergeMonotonicLeadSummaries,
  mergeMonotonicOutreachDraft,
  mergeMonotonicOutreachDraftList,
  outreachActionBlockHint,
  outreachStatusMeta,
  resolveOutreachDetailRetryOptions,
  resolveOutreachGateLayout,
  resolveOutreachSaveVersion,
  resolveOutreachSelectedLeadId,
  shouldProjectRemoteDraftUpdate,
  summarizeOutreachGates,
  type OutreachConflictState,
  type OutreachEditorForm,
} from './outreach-state.ts';
import {isOutreachDraftReadOnly} from './outreach-send-state.ts';

const NARROW_OUTREACH_QUERY = '(max-width: 1024px)';

function readNarrowViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_OUTREACH_QUERY).matches
    : false;
}

export function useOutreachWorkspace({
  initialLeadId,
  onClearInitialLeadId,
}: {
  initialLeadId: string | null;
  onClearInitialLeadId: () => void;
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
  const [editBaseVersion, setEditBaseVersion] = useState<number | null>(null);
  const [editBaseForm, setEditBaseForm] = useState<OutreachEditorForm | null>(null);
  const [draftLoading, setDraftLoading] = useState(Boolean(initialLeadId));
  const [detailRefreshing, setDetailRefreshing] = useState(false);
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
  const loadedLeadIdRef = useRef<string | null>(null);
  const detailSeqRef = useRef(0);
  const writeSeqRef = useRef(0);
  const listSeqRef = useRef(0);
  const draftRef = useRef<ProspectOutreachDraft | null>(null);
  const formRef = useRef<OutreachEditorForm>(form);
  const editBaseVersionRef = useRef<number | null>(null);
  const editBaseFormRef = useRef<OutreachEditorForm | null>(null);
  const conflictStateRef = useRef<OutreachConflictState | null>(null);
  const knownDraftsByLeadRef = useRef<Map<string, ProspectOutreachDraft>>(new Map());
  const knownLeadsByIdRef = useRef<Map<string, LeadSummary>>(new Map());
  const busyRef = useRef(false);
  const draftAbortRef = useRef<AbortController | null>(null);
  const markSentOpRef = useRef<{key: string; opId: string} | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  draftRef.current = draft;
  formRef.current = form;
  loadedLeadIdRef.current = loadedLeadId;
  editBaseVersionRef.current = editBaseVersion;
  editBaseFormRef.current = editBaseForm;
  conflictStateRef.current = conflictState;
  busyRef.current = saving || finalizing || markingSent;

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

  const isCurrentReadResponse = useCallback(
    (leadId: string, readSeq: number) =>
      mountedRef.current &&
      isCurrentOutreachResponse({
        leadId,
        activeLeadId: activeLeadIdRef.current,
        seq: readSeq,
        latestSeq: detailSeqRef.current,
      }),
    [],
  );

  const isCurrentWriteResponse = useCallback(
    (leadId: string, writeSeq: number) =>
      mountedRef.current &&
      isCurrentOutreachWriteResponse({
        leadId,
        activeLeadId: activeLeadIdRef.current,
        writeSeq,
        latestWriteSeq: writeSeqRef.current,
      }),
    [],
  );

  const upsertDraftInList = useCallback((loaded: ProspectOutreachDraft) => {
    const merged =
      mergeMonotonicOutreachDraft(knownDraftsByLeadRef.current.get(loaded.leadId), loaded) ??
      loaded;
    const normalized = applyLeadDncToDraft(merged, knownLeadsByIdRef.current.get(merged.leadId));
    knownDraftsByLeadRef.current.set(normalized.leadId, normalized);
    setDrafts(prev => {
      const exists = prev.some(
        item => item.id === normalized.id || item.leadId === normalized.leadId,
      );
      return exists
        ? prev.map(item =>
            item.leadId === normalized.leadId
              ? (mergeMonotonicOutreachDraft(item, normalized) ?? normalized)
              : item,
          )
        : [normalized, ...prev];
    });
  }, []);

  const commitDraftAndForm = useCallback(
    (leadId: string, loaded: ProspectOutreachDraft | null, options?: {preserveAlert?: boolean}) => {
      const merged = loaded
        ? (mergeMonotonicOutreachDraft(knownDraftsByLeadRef.current.get(leadId), loaded) ?? loaded)
        : null;
      const normalized = merged
        ? applyLeadDncToDraft(merged, knownLeadsByIdRef.current.get(leadId))
        : null;
      if (normalized) {
        knownDraftsByLeadRef.current.set(leadId, normalized);
      }
      setLoadedLeadId(leadId);
      loadedLeadIdRef.current = leadId;
      setDraft(normalized);
      draftRef.current = normalized;
      const nextForm = normalized
        ? draftToEditorForm(normalized, currentCompanyId)
        : emptyOutreachEditorForm(currentCompanyId);
      setForm(nextForm);
      formRef.current = nextForm;
      const nextBaseVersion = normalized ? normalized.version : null;
      const nextBaseForm = normalized ? nextForm : null;
      setEditBaseVersion(nextBaseVersion);
      editBaseVersionRef.current = nextBaseVersion;
      setEditBaseForm(nextBaseForm);
      editBaseFormRef.current = nextBaseForm;
      setServerGatesOverride(null);
      if (!options?.preserveAlert) {
        setActionError('');
        setConflictState(null);
        conflictStateRef.current = null;
        setCreateConflictNotice('');
      }
      setCopyFeedback('');
      if (normalized) upsertDraftInList(normalized);
    },
    [currentCompanyId, upsertDraftInList],
  );

  const applyMergedRemoteToMainPanel = useCallback(
    (
      leadId: string,
      remoteDraft: ProspectOutreachDraft | null,
      options: {preserveForm: boolean; preserveAlert: boolean},
    ) => {
      const known = knownDraftsByLeadRef.current.get(leadId);
      const mergedInput = remoteDraft
        ? (mergeMonotonicOutreachDraft(known, remoteDraft) ?? remoteDraft)
        : (known ?? null);
      const normalizedRemote = mergedInput
        ? applyLeadDncToDraft(mergedInput, knownLeadsByIdRef.current.get(leadId))
        : null;
      if (normalizedRemote) {
        knownDraftsByLeadRef.current.set(leadId, normalizedRemote);
        upsertDraftInList(normalizedRemote);
      }

      if (!options.preserveForm) {
        commitDraftAndForm(leadId, normalizedRemote, {preserveAlert: options.preserveAlert});
        return;
      }

      const existingConflict =
        conflictStateRef.current && conflictStateRef.current.leadId === leadId
          ? conflictStateRef.current
          : null;
      const currentDraftForLead =
        draftRef.current && draftRef.current.leadId === leadId ? draftRef.current : null;

      const merged = applyRemoteOutreachRefresh({
        currentDraft: currentDraftForLead,
        currentForm: formRef.current,
        remoteDraft: normalizedRemote,
        fallbackCompanyId: currentCompanyId,
        editBaseVersion: editBaseVersionRef.current,
        editBaseForm: editBaseFormRef.current,
        hasExistingConflict: Boolean(existingConflict),
      });

      setLoadedLeadId(leadId);
      loadedLeadIdRef.current = leadId;
      setDraft(merged.draft);
      draftRef.current = merged.draft;
      setForm(merged.form);
      formRef.current = merged.form;
      setEditBaseVersion(merged.editBaseVersion);
      editBaseVersionRef.current = merged.editBaseVersion;
      setEditBaseForm(merged.editBaseForm);
      editBaseFormRef.current = merged.editBaseForm;

      if (merged.draft && merged.versionConflict) {
        const nextConflict = buildOutreachConflictState(merged.draft, merged.editBaseVersion);
        setConflictState(nextConflict);
        conflictStateRef.current = nextConflict;
      } else if (!merged.preservedLocalEdits && !options.preserveAlert) {
        setConflictState(null);
        conflictStateRef.current = null;
      }
    },
    [commitDraftAndForm, currentCompanyId, upsertDraftInList],
  );

  const selectLead = useCallback(
    (nextLeadId: string | null, options?: {keepRequested?: boolean}) => {
      if (!options?.keepRequested) setRequestedLeadId(null);
      if (activeLeadIdRef.current === nextLeadId) return;
      activeLeadIdRef.current = nextLeadId;
      loadedLeadIdRef.current = null;
      detailSeqRef.current += 1;
      writeSeqRef.current += 1;
      draftAbortRef.current?.abort();
      markSentOpRef.current = null;
      setSelectedLeadId(nextLeadId);
      setLoadedLeadId(null);
      setDraft(null);
      draftRef.current = null;
      setEditBaseVersion(null);
      editBaseVersionRef.current = null;
      setEditBaseForm(null);
      editBaseFormRef.current = null;
      const blank = emptyOutreachEditorForm(currentCompanyId);
      setForm(blank);
      formRef.current = blank;
      setDraftLoading(Boolean(nextLeadId));
      setDetailRefreshing(false);
      setDraftError('');
      setActionError('');
      setConflictState(null);
      conflictStateRef.current = null;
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

  const loadList = useCallback(
    async (signal?: AbortSignal) => {
      const listSeq = ++listSeqRef.current;
      setListLoading(true);
      setListError('');
      try {
        const [loadedDrafts, loadedLeads] = await Promise.all([
          prospectingClient.listOutreachDrafts(signal),
          prospectingClient.listLeads(signal),
        ]);
        if (!mountedRef.current || signal?.aborted || listSeq !== listSeqRef.current) return;

        const mergedLeads = mergeMonotonicLeadSummaries(knownLeadsByIdRef.current, loadedLeads);
        const nextKnownLeads = new Map(knownLeadsByIdRef.current);
        for (const item of mergedLeads) nextKnownLeads.set(item.id, item);
        knownLeadsByIdRef.current = nextKnownLeads;

        const mergedDrafts = mergeMonotonicOutreachDraftList(
          knownDraftsByLeadRef.current,
          loadedDrafts,
          mergedLeads,
        );
        const nextKnownDrafts = new Map(knownDraftsByLeadRef.current);
        for (const item of mergedDrafts) nextKnownDrafts.set(item.leadId, item);
        knownDraftsByLeadRef.current = nextKnownDrafts;

        setDrafts(mergedDrafts);
        setLeads(mergedLeads);
        setListLoaded(true);

        const activeId = activeLeadIdRef.current;
        if (activeId && loadedLeadIdRef.current === activeId) {
          const incomingForActive =
            nextKnownDrafts.get(activeId) ??
            (draftRef.current && draftRef.current.leadId === activeId
              ? applyLeadDncToDraft(draftRef.current, nextKnownLeads.get(activeId))
              : null);
          if (
            incomingForActive &&
            shouldProjectRemoteDraftUpdate(draftRef.current, incomingForActive)
          ) {
            applyMergedRemoteToMainPanel(activeId, incomingForActive, {
              preserveForm: true,
              preserveAlert: Boolean(
                conflictStateRef.current && conflictStateRef.current.leadId === activeId,
              ),
            });
          }
        }
      } catch (err) {
        if (!mountedRef.current || signal?.aborted || listSeq !== listSeqRef.current) return;
        setListError(
          readableError(err instanceof Error ? err.message : '', '读取开发信草稿列表失败，请重试'),
        );
      } finally {
        if (mountedRef.current && !signal?.aborted && listSeq === listSeqRef.current) {
          setListLoading(false);
        }
      }
    },
    [applyMergedRemoteToMainPanel],
  );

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
      const readSeq = ++detailSeqRef.current;
      const preserveForm = Boolean(options?.preserveForm);
      const preserveAlert = Boolean(options?.preserveAlert);

      if (preserveForm) {
        setDetailRefreshing(true);
      } else {
        setDraftLoading(true);
        setDetailRefreshing(false);
        setSentDoneLeadId(null);
      }
      setDraftError('');
      if (!preserveAlert) {
        setActionError('');
        setConflictState(null);
        conflictStateRef.current = null;
        setCreateConflictNotice('');
      }
      setServerGatesOverride(null);

      try {
        const loaded = await prospectingClient.getLeadOutreach(leadId, controller.signal);
        if (controller.signal.aborted || !isCurrentReadResponse(leadId, readSeq)) return;
        applyMergedRemoteToMainPanel(leadId, loaded, {preserveForm, preserveAlert});
      } catch (err) {
        if (controller.signal.aborted || !isCurrentReadResponse(leadId, readSeq)) return;
        setDraftError(
          readableError(err instanceof Error ? err.message : '', '读取首封开发信失败，请重试'),
        );
      } finally {
        if (!controller.signal.aborted && isCurrentReadResponse(leadId, readSeq)) {
          setDraftLoading(false);
          setDetailRefreshing(false);
        }
      }
    },
    [applyMergedRemoteToMainPanel, isCurrentReadResponse],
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
    if (busyRef.current) return;
    const targetLeadId = activeLeadIdRef.current;
    const sameLoadedLead = Boolean(targetLeadId) && loadedLeadIdRef.current === targetLeadId;
    const preserveAlert = Boolean(
      sameLoadedLead && conflictStateRef.current && conflictStateRef.current.leadId === targetLeadId,
    );
    await Promise.all([
      loadList(),
      targetLeadId
        ? loadLeadDraft(targetLeadId, {
            preserveForm: sameLoadedLead,
            preserveAlert,
          })
        : Promise.resolve(),
    ]);
  }, [loadList, loadLeadDraft]);

  const isLeadReady = isOutreachLeadReady({
    selectedLeadId,
    loadedLeadId,
    draft,
    draftLoading,
    draftError,
  });
  const matchedDraft = isLeadReady && draft && draft.leadId === selectedLeadId ? draft : null;
  const loadedDraftForLead =
    loadedLeadId === selectedLeadId && draft && draft.leadId === selectedLeadId ? draft : null;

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
  const hasLocalUnsavedEdits = useMemo(
    () =>
      Boolean(loadedDraftForLead) &&
      (isOutreachEditorFormDirty(editBaseForm, form) ||
        isOutreachFormDirty(loadedDraftForLead, form)),
    [loadedDraftForLead, editBaseForm, form],
  );
  const hasVersionMismatch = Boolean(
    loadedDraftForLead && editBaseVersion !== null && loadedDraftForLead.version > editBaseVersion,
  );
  const dirty = hasLocalUnsavedEdits || hasVersionMismatch;
  const busy = saving || finalizing || markingSent;
  const refreshing = listLoading || draftLoading || detailRefreshing;
  const hasActiveConflict = Boolean(
    conflictState && selectedLeadId && conflictState.leadId === selectedLeadId,
  );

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
    busy: busy || hasActiveConflict,
    refreshing,
    ready: isLeadReady,
    selectedLeadId,
  });
  const markSentEnabled = canMarkOutreachSent({
    draft: matchedDraft,
    form,
    gates: effectiveGates,
    dirty,
    busy: busy || hasActiveConflict,
    refreshing,
    ready: isLeadReady,
    selectedLeadId,
  });
  const copyEnabled =
    isLeadReady &&
    Boolean(matchedDraft) &&
    (Boolean(form.editedBody.trim()) || Boolean(form.editedSubject.trim()));
  const blockHint = outreachActionBlockHint({
    draft: matchedDraft,
    gates: effectiveGates,
    dirty,
    hasConflict: hasActiveConflict,
    refreshing,
  });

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
  const draftMeta = matchedDraft ? outreachStatusMeta(matchedDraft.status, effectiveGates) : null;
  const isReadOnly = isOutreachDraftReadOnly(matchedDraft, isLeadReady);
  const hasEdits = matchedDraft ? hasManualDraftEdits(matchedDraft, form) : false;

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

  function handleRetryLoadLeadDraft() {
    if (!selectedLeadId) return;
    const retryOpts = resolveOutreachDetailRetryOptions({
      selectedLeadId,
      loadedLeadId: loadedLeadIdRef.current,
      dirty,
      conflictState: conflictStateRef.current,
    });
    void loadLeadDraft(selectedLeadId, retryOpts);
  }

  async function syncRemoteAfterWriteConflict(
    targetLeadId: string,
    writeSeq: number,
    options: {keepLocalForm: boolean},
  ): Promise<ProspectOutreachDraft | null> {
    try {
      const remote = await prospectingClient.getLeadOutreach(targetLeadId);
      if (!isCurrentWriteResponse(targetLeadId, writeSeq) || !remote) return null;
      const merged =
        mergeMonotonicOutreachDraft(knownDraftsByLeadRef.current.get(targetLeadId), remote) ??
        remote;
      const normalized = applyLeadDncToDraft(merged, knownLeadsByIdRef.current.get(targetLeadId));
      knownDraftsByLeadRef.current.set(targetLeadId, normalized);
      if (options.keepLocalForm) {
        setLoadedLeadId(targetLeadId);
        loadedLeadIdRef.current = targetLeadId;
        setDraft(normalized);
        draftRef.current = normalized;
        setServerGatesOverride(null);
        upsertDraftInList(normalized);
      } else {
        commitDraftAndForm(targetLeadId, normalized, {preserveAlert: true});
      }
      return normalized;
    } catch {
      return null;
    }
  }

  async function handleGenerateInitialDraft() {
    if (!selectedLeadId || !isLeadReady || matchedDraft || busy || activeLead?.dnc) return;
    const targetLeadId = selectedLeadId;
    const writeSeq = ++writeSeqRef.current;
    setSaving(true);
    setActionError('');
    setCreateConflictNotice('');
    try {
      const created = await prospectingClient.saveOutreachDraft(
        targetLeadId,
        buildCreateInitialDraftInput(currentCompanyId),
      );
      if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return;
      commitDraftAndForm(targetLeadId, created);
      notify({text: '已生成首封开发信双稿（模型初稿只读保留，请核对门禁）', kind: 'success'});
    } catch (err) {
      if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return;
      if (isProspectingConflictError(err)) {
        const existing = await syncRemoteAfterWriteConflict(targetLeadId, writeSeq, {
          keepLocalForm: false,
        });
        if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return;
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
      if (mountedRef.current && writeSeq === writeSeqRef.current) setSaving(false);
    }
  }

  async function handleSaveInternalDraft(options?: {
    useRemoteVersion?: boolean;
  }): Promise<ProspectOutreachDraft | null> {
    if (!matchedDraft || !selectedLeadId || !saveEnabled || matchedDraft.leadId !== selectedLeadId) {
      return null;
    }
    const targetLeadId = matchedDraft.leadId;
    const writeSeq = ++writeSeqRef.current;
    const versionToSend = resolveOutreachSaveVersion({
      editBaseVersion: editBaseVersionRef.current,
      remoteDraftVersion: matchedDraft.version,
      useRemoteVersion: Boolean(options?.useRemoteVersion),
    });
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
        version: versionToSend,
        currentCompanyId,
      });
      if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return null;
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
      return updated;
    } catch (err) {
      if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return null;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '保存内部草稿失败，草稿内容已保留，请重试',
      );
      if (isProspectingConflictError(err)) {
        const remote = await syncRemoteAfterWriteConflict(targetLeadId, writeSeq, {
          keepLocalForm: true,
        });
        if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return null;
        if (remote) {
          const nextConflict = buildOutreachConflictState(remote, editBaseVersionRef.current);
          setConflictState(nextConflict);
          conflictStateRef.current = nextConflict;
          setActionError('');
        } else {
          setActionError(msg);
        }
      } else {
        setActionError(msg);
      }
      return null;
    } finally {
      if (mountedRef.current && writeSeq === writeSeqRef.current) setSaving(false);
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
    const writeSeq = ++writeSeqRef.current;
    setFinalizing(true);
    setActionError('');
    setCreateConflictNotice('');
    try {
      const finalized = await prospectingClient.finalizeOutreachDraft(matchedDraft.id, {
        version: matchedDraft.version,
        currentCompanyId,
      });
      if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return;
      commitDraftAndForm(targetLeadId, finalized);
      notify({
        text: '门禁全部通过，已锁定定稿。请在外部邮箱手工发出后再登记已联系',
        kind: 'success',
      });
    } catch (err) {
      if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(
        readableError(
          err instanceof Error ? err.message : '',
          '定稿未通过门禁检查，请按右侧清单逐项修复',
        ),
      );
      if (isProspectingConflictError(err)) {
        await syncRemoteAfterWriteConflict(targetLeadId, writeSeq, {keepLocalForm: dirty});
      }
    } finally {
      if (mountedRef.current && writeSeq === writeSeqRef.current) setFinalizing(false);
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
    const writeSeq = ++writeSeqRef.current;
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
      if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return;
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
      if (!isCurrentWriteResponse(targetLeadId, writeSeq)) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(
        readableError(err instanceof Error ? err.message : '', '登记手工联系失败，请重试'),
      );
      if (isProspectingConflictError(err)) {
        markSentOpRef.current = null;
        await syncRemoteAfterWriteConflict(targetLeadId, writeSeq, {keepLocalForm: dirty});
      }
    } finally {
      if (mountedRef.current && writeSeq === writeSeqRef.current) setMarkingSent(false);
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

  const applySentDraft = useCallback(
    (sentDraft: ProspectOutreachDraft) => {
      commitDraftAndForm(sentDraft.leadId, sentDraft);
      setSentDoneLeadId(sentDraft.leadId);
    },
    [commitDraftAndForm],
  );

  return {
    company,
    companies,
    currentCompanyId,
    drafts,
    sidebarItems,
    selectedLeadId,
    activeLead,
    matchedDraft,
    draftMeta,
    isLeadReady,
    isReadOnly,
    hasEdits,
    dirty,
    hasActiveConflict,
    refreshing,
    listLoading,
    listLoaded,
    listError,
    draftLoading,
    detailRefreshing,
    draftError,
    form,
    effectiveGates,
    gateSummary,
    actionError,
    setActionError,
    setServerGatesOverride,
    conflictState,
    createConflictNotice,
    copyFeedback,
    setCopyFeedback,
    showDiff,
    setShowDiff,
    topGatesExpanded,
    setTopGatesExpanded,
    saving,
    finalizing,
    markingSent,
    busy,
    sentDoneLeadId,
    layout,
    saveEnabled,
    finalizeEnabled,
    markSentEnabled,
    copyEnabled,
    blockHint,
    subjectDiff,
    bodyDiff,
    mailtoUrl,
    senderCompanyName,
    companyMismatch,
    notify,
    loadList,
    loadLeadDraft,
    applySentDraft,
    selectLead,
    updateForm,
    handleRefreshList,
    handleRetryLoadLeadDraft,
    handleAcceptRemoteDraft,
    handleGenerateInitialDraft,
    handleSaveInternalDraft,
    handleFinalizeDraft,
    handleMarkManuallySent,
    handleCopyDraft,
  };
}
