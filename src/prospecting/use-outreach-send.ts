import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {
  OutreachGate,
  ProspectMailbox,
  ProspectOutreachDraft,
} from '../prospect-types.ts';
import {prospectingClient} from '../shared/prospecting-client.ts';
import {readableError} from '../shared/ui-errors.ts';
import {
  createOutreachOpId,
  extractOutreachErrorGates,
  summarizeOutreachGates,
  type OutreachEditorForm,
} from './outreach-state.ts';
import {
  buildBatchSendPayload,
  canOneClickSendDraft,
  canRecoverPendingSend,
  canReleasePendingSend,
  isDraftBatchSendable,
  isMailboxCompanyAligned,
  summarizeBatchSendResult,
  type BatchSendSummary,
} from './outreach-send-state.ts';

export function useOutreachSend({
  mailbox,
  currentCompanyId,
  selectedLeadId,
  matchedDraft,
  drafts,
  form,
  effectiveGates,
  dirty,
  hasActiveConflict,
  refreshing,
  isLeadReady,
  workspaceBusy,
  saveDraftForSend,
  applySentDraft,
  reloadActiveLead,
  reloadList,
  setServerGatesOverride,
  setActionError,
  notify,
}: {
  mailbox: ProspectMailbox | null;
  currentCompanyId: string;
  selectedLeadId: string | null;
  matchedDraft: ProspectOutreachDraft | null;
  drafts: readonly ProspectOutreachDraft[];
  form: OutreachEditorForm;
  effectiveGates: readonly OutreachGate[];
  dirty: boolean;
  hasActiveConflict: boolean;
  refreshing: boolean;
  isLeadReady: boolean;
  workspaceBusy: boolean;
  saveDraftForSend: () => Promise<ProspectOutreachDraft | null>;
  applySentDraft: (draft: ProspectOutreachDraft) => void;
  reloadActiveLead: (leadId: string) => Promise<void>;
  reloadList: () => Promise<void>;
  setServerGatesOverride: (gates: OutreachGate[] | null) => void;
  setActionError: (msg: string) => void;
  notify: (notice: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
}) {
  const [sending, setSending] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [batchSending, setBatchSending] = useState(false);
  const [selectedBatchDraftIds, setSelectedBatchDraftIds] = useState<string[]>([]);
  const [batchSummary, setBatchSummary] = useState<BatchSendSummary | null>(null);

  const mountedRef = useRef(true);
  const sendOpRef = useRef<{key: string; opId: string} | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const sendableDraftIds = useMemo(
    () =>
      drafts
        .filter(item => isDraftBatchSendable(item, mailbox, currentCompanyId))
        .map(item => item.id),
    [drafts, mailbox, currentCompanyId],
  );

  useEffect(() => {
    const allowed = new Set(sendableDraftIds);
    setSelectedBatchDraftIds(prev => {
      const next = prev.filter(id => allowed.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [sendableDraftIds]);

  const sendBusy = sending || recovering || batchSending;
  const totalBusy = workspaceBusy || sendBusy;

  const mailboxCompanyMismatch = Boolean(
    mailbox && !isMailboxCompanyAligned(mailbox, currentCompanyId),
  );

  const oneClickSendEnabled = canOneClickSendDraft({
    draft: matchedDraft,
    mailbox,
    currentCompanyId,
    form,
    gates: effectiveGates,
    busy: totalBusy,
    refreshing,
    hasConflict: hasActiveConflict,
    ready: isLeadReady,
    selectedLeadId,
  });

  const recoverPendingEnabled = canRecoverPendingSend({
    draft: matchedDraft,
    mailbox,
    currentCompanyId,
    busy: totalBusy,
    ready: isLeadReady,
    selectedLeadId,
  });

  const releasePendingEnabled = canReleasePendingSend({
    draft: matchedDraft,
    mailbox,
    currentCompanyId,
    busy: totalBusy,
    ready: isLeadReady,
    selectedLeadId,
  });

  const toggleBatchDraft = useCallback((draftId: string) => {
    setSelectedBatchDraftIds(prev =>
      prev.includes(draftId) ? prev.filter(id => id !== draftId) : [...prev, draftId],
    );
  }, []);

  const toggleSelectAllSendable = useCallback(() => {
    setSelectedBatchDraftIds(prev =>
      prev.length === sendableDraftIds.length ? [] : [...sendableDraftIds],
    );
  }, [sendableDraftIds]);

  const handleOneClickSend = useCallback(async () => {
    if (!mailbox || !matchedDraft || !selectedLeadId || !oneClickSendEnabled) return;
    setSending(true);
    setActionError('');
    try {
      let targetDraft = matchedDraft;
      if (dirty) {
        const saved = await saveDraftForSend();
        if (!mountedRef.current || !saved) return;
        targetDraft = saved;
        if (!summarizeOutreachGates(saved.gates).allPassed) {
          setServerGatesOverride(saved.gates);
          setActionError('草稿保存后存在门禁阻断，请逐项修复后再发送');
          return;
        }
      }
      const key = `${targetDraft.id}:${targetDraft.version}`;
      const opId =
        sendOpRef.current?.key === key
          ? sendOpRef.current.opId
          : createOutreachOpId('one-click-send');
      sendOpRef.current = {key, opId};

      const result = await prospectingClient.sendOutreachDraft({
        draftId: targetDraft.id,
        opId,
        finalizeAndSend: true,
        version: targetDraft.version,
        currentCompanyId,
        senderEmail: mailbox.senderEmail,
        mailChannel: mailbox.mailChannel,
      });
      if (!mountedRef.current) return;
      sendOpRef.current = null;
      applySentDraft(result.draft);
      notify({
        text: `已通过 ${mailbox.senderEmail} 发出开发信，并自动排定 +3 / +7 工作日跟进`,
        kind: 'success',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(
        readableError(err instanceof Error ? err.message : '', '一键发送未完成，请核对发送状态'),
      );
      await reloadActiveLead(selectedLeadId);
    } finally {
      if (mountedRef.current) setSending(false);
    }
  }, [
    mailbox,
    matchedDraft,
    selectedLeadId,
    oneClickSendEnabled,
    dirty,
    saveDraftForSend,
    currentCompanyId,
    applySentDraft,
    notify,
    setServerGatesOverride,
    setActionError,
    reloadActiveLead,
  ]);

  const handleRecoverPendingSend = useCallback(async () => {
    if (!mailbox || !matchedDraft?.pendingSendOpId || !selectedLeadId || !recoverPendingEnabled) {
      return;
    }
    setRecovering(true);
    setActionError('');
    try {
      const result = await prospectingClient.sendOutreachDraft({
        draftId: matchedDraft.id,
        opId: matchedDraft.pendingSendOpId,
        lookupOnly: true,
        currentCompanyId,
        senderEmail: mailbox.senderEmail,
        mailChannel: mailbox.mailChannel,
      });
      if (!mountedRef.current) return;
      sendOpRef.current = null;
      applySentDraft(result.draft);
      notify({
        text: '已核实原发送回执，状态已更新为已发送（未重复发信）',
        kind: 'success',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(
        readableError(
          err instanceof Error ? err.message : '',
          '暂未查到原发送回执，请稍后重试或核对发件箱',
        ),
      );
      await reloadActiveLead(selectedLeadId);
    } finally {
      if (mountedRef.current) setRecovering(false);
    }
  }, [
    mailbox,
    matchedDraft,
    selectedLeadId,
    recoverPendingEnabled,
    currentCompanyId,
    applySentDraft,
    notify,
    setActionError,
    reloadActiveLead,
  ]);

  const handleReleasePendingSend = useCallback(async () => {
    if (!mailbox || !matchedDraft?.pendingSendOpId || !selectedLeadId || !releasePendingEnabled) {
      return;
    }
    const checked = window.confirm(
      '请先在发件箱里确认这封邮件确实没有发出。解锁后可以重新编辑发送；如果它其实已经发出，对方会收到两封。',
    );
    if (!checked) return;
    setRecovering(true);
    setActionError('');
    try {
      await prospectingClient.sendOutreachDraft({
        draftId: matchedDraft.id,
        opId: matchedDraft.pendingSendOpId,
        lookupOnly: true,
        releaseIfMissing: true,
        currentCompanyId,
        senderEmail: mailbox.senderEmail,
        mailChannel: mailbox.mailChannel,
      });
      if (!mountedRef.current) return;
      sendOpRef.current = null;
      notify({
        text: '已确认原邮件没有发出，这封开发信已解锁，可以重新编辑发送',
        kind: 'info',
      });
      await reloadActiveLead(selectedLeadId);
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(
        readableError(
          err instanceof Error ? err.message : '',
          '暂时不能解锁这封开发信，请稍后再核实',
        ),
      );
      await reloadActiveLead(selectedLeadId);
    } finally {
      if (mountedRef.current) setRecovering(false);
    }
  }, [
    mailbox,
    matchedDraft,
    selectedLeadId,
    releasePendingEnabled,
    currentCompanyId,
    notify,
    setActionError,
    reloadActiveLead,
  ]);

  const handleBatchSend = useCallback(async () => {
    if (!mailbox || totalBusy || selectedBatchDraftIds.length === 0) return;
    const payload = buildBatchSendPayload({
      selectedDraftIds: selectedBatchDraftIds,
      drafts,
      mailbox,
      currentCompanyId,
      opId: createOutreachOpId('batch-send'),
    });
    if (!payload) return;
    setBatchSending(true);
    setActionError('');
    try {
      const result = await prospectingClient.batchSendOutreachDrafts(payload);
      if (!mountedRef.current) return;
      const summary = summarizeBatchSendResult(result, drafts);
      setBatchSummary(summary);
      for (const item of result.items) {
        if (item.ok && item.draft && item.draft.leadId === selectedLeadId) {
          applySentDraft(item.draft);
        }
      }
      await reloadList();
      if (selectedLeadId) await reloadActiveLead(selectedLeadId);
      setSelectedBatchDraftIds([]);
      notify({
        text:
          summary.failed === 0
            ? `批量发送完成：已发出 ${summary.succeeded} 封开发信`
            : `批量发送完成：成功 ${summary.succeeded} 封，失败或拦截 ${summary.failed} 封`,
        kind: summary.failed === 0 ? 'success' : 'info',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(
        readableError(err instanceof Error ? err.message : '', '批量发送未完成，请刷新核对各草稿状态'),
      );
      await reloadList();
    } finally {
      if (mountedRef.current) setBatchSending(false);
    }
  }, [
    mailbox,
    totalBusy,
    selectedBatchDraftIds,
    drafts,
    currentCompanyId,
    selectedLeadId,
    applySentDraft,
    reloadList,
    reloadActiveLead,
    notify,
    setActionError,
  ]);

  return {
    sending,
    recovering,
    batchSending,
    sendBusy,
    mailboxCompanyMismatch,
    oneClickSendEnabled,
    recoverPendingEnabled,
    releasePendingEnabled,
    sendableDraftIds,
    selectedBatchDraftIds,
    batchSummary,
    dismissBatchSummary: () => setBatchSummary(null),
    toggleBatchDraft,
    toggleSelectAllSendable,
    handleOneClickSend,
    handleRecoverPendingSend,
    handleReleasePendingSend,
    handleBatchSend,
  };
}
