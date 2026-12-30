import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Link} from 'react-router-dom';
import {CaretRight, Check, Moon, Plus, Sparkle, Sun, Tag} from '@phosphor-icons/react';
import type {ChatCustomerDetail, ChatPlatform, ChatThread} from '../chat-types';
import {
  CRM_ACTIVE_TIERS,
  CRM_OPPORTUNITY_STAGES,
  type CrmActiveTier,
  type CrmOpportunity,
  type CrmOpportunityStage,
} from '../crm-domain';
import {uid} from '../domain';
import {phase3} from '../features';
import {
  CrmRequestError,
  extractThreadCrm,
  fetchCustomerSuggestions,
  type CrmClientActionRequest,
  type CrmCustomerSuggestions,
} from '../shared/crm-client';
import {
  CRM_CONFLICT_MESSAGE,
  isAbortError,
  isCrmConflictError,
  useCrmSnapshot,
} from '../shared/crm-store';
import {
  CRM_BOARD_COLUMNS,
  confirmedTagsByCustomer,
  primaryOpportunityOf,
  resolveSemanticTagTone,
} from '../shared/crm-view-model';
import {guardCrmNotify} from '../shared/ui-interactions';
import {Btn, Modal} from '../shared/ui';
import {
  ChatAiReviewModal,
  computeProfileHintDiffs,
  hasActionableStageHint,
  isAiDraftSaved,
  markAiDraftSaved,
  type RefreshSuggestionsOutcome,
} from './ChatAiReviewModal';
import {ChatCustomerArchiveModal} from './ChatCustomerArchiveModal';
import {ChatFilingStatusBar} from './ChatFilingStatusBar';
import {ChatFollowupModal, type ChatAiFollowupPrefill} from './ChatFollowupModal';
import {
  countExtractedFilingItems,
  deriveChatFilingViewModel,
  type ThreadFilingRuntime,
} from './chat-filing-state';
import type {CustomerLocalTime} from './chat-phone-tz';
import {avatarInitials, avatarToneIndex} from './chat-prefs';

type StageOptionValue = CrmOpportunityStage | 'won' | 'paused' | 'lost';

function generateOpId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : uid();
}

function resolveStageSelectValue(opp: CrmOpportunity | undefined): StageOptionValue {
  if (!opp) return 'S1';
  if (opp.status === 'won') return 'won';
  if (opp.status === 'paused') return 'paused';
  if (opp.status === 'lost') return 'lost';
  return opp.stage;
}

export function ChatCrmSection({
  platform,
  thread,
  customerId,
  customerName,
  subtitle,
  localTime,
  linkedCustomer,
  displayPhone,
  linkedPreference,
  contextLoading,
  contextError,
  copiedFieldKey,
  linkingCustomer,
  filingRuntime = null,
  onRetryContext,
  onCopyField,
  onOpenLinkModal,
  onUnlinkCustomer,
  onNotify,
}: {
  platform: ChatPlatform;
  thread: ChatThread;
  customerId: string;
  customerName: string;
  subtitle: string;
  localTime: CustomerLocalTime | null;
  linkedCustomer: ChatCustomerDetail | null;
  displayPhone: string;
  linkedPreference: string;
  contextLoading: boolean;
  contextError: string;
  copiedFieldKey: string;
  linkingCustomer: boolean;
  filingRuntime?: ThreadFilingRuntime | null;
  onRetryContext: () => void;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
  onOpenLinkModal: (thread: ChatThread) => void;
  onUnlinkCustomer: (threadId: string) => void;
  onNotify: (toast: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
}) {
  const crm = useCrmSnapshot();
  const snapshot = crm.snapshot;

  const [suggestionsData, setSuggestionsData] = useState<CrmCustomerSuggestions | null>(null);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState('');
  const [savedDraftTick, setSavedDraftTick] = useState(0);
  const [savingStatus, setSavingStatus] = useState(false);
  const [savingTagId, setSavingTagId] = useState('');
  const [statusError, setStatusError] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [extractNotice, setExtractNotice] = useState('');
  const [extractError, setExtractError] = useState('');

  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [followupOpen, setFollowupOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [lostModalOpen, setLostModalOpen] = useState(false);
  const [lostReasonIds, setLostReasonIds] = useState<string[]>([]);
  const [lostReasonNote, setLostReasonNote] = useState('');
  const [lostError, setLostError] = useState('');

  const mountedRef = useRef(true);
  // Single monotonic write sequence shared by GET /suggestions and POST /extract so
  // delayed GET responses can never overwrite fresher extract results or user edits.
  const suggestionsWriteSeqRef = useRef(0);
  const suggestionsAbortRef = useRef<AbortController | null>(null);
  const extractAbortRef = useRef<AbortController | null>(null);
  const tagMenuRef = useRef<HTMLDivElement | null>(null);

  const safeNotify = guardCrmNotify(
    msg => onNotify(typeof msg === 'string' ? {text: msg, kind: 'success'} : {text: msg.text, kind: msg.kind}),
    () => mountedRef.current,
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      suggestionsWriteSeqRef.current += 1;
      suggestionsAbortRef.current?.abort();
      suggestionsAbortRef.current = null;
      extractAbortRef.current?.abort();
      extractAbortRef.current = null;
    };
  }, []);

  const applySuggestionsData = useCallback((data: CrmCustomerSuggestions) => {
    if (!mountedRef.current || data.customerId !== customerId) return;
    suggestionsAbortRef.current?.abort();
    suggestionsAbortRef.current = null;
    suggestionsWriteSeqRef.current += 1;
    setSuggestionsLoading(false);
    setSuggestionsData(data);
    setSuggestionsError('');
  }, [customerId]);

  const fetchSuggestions = useCallback(async (commit = true): Promise<RefreshSuggestionsOutcome> => {
    suggestionsAbortRef.current?.abort();
    const ctrl = new AbortController();
    suggestionsAbortRef.current = ctrl;
    const seq = ++suggestionsWriteSeqRef.current;

    if (commit) setSuggestionsLoading(true);
    try {
      const data = await crm.trackRequest(signal => {
        const onParentAbort = () => ctrl.abort();
        signal.addEventListener('abort', onParentAbort, {once: true});
        return fetchCustomerSuggestions(customerId, {threadId: thread.id}, ctrl.signal).finally(() => {
          signal.removeEventListener('abort', onParentAbort);
        });
      });
      if (!mountedRef.current || seq !== suggestionsWriteSeqRef.current || ctrl.signal.aborted) {
        return {ok: false, data: null};
      }
      if (data.customerId !== customerId) {
        return {ok: false, data: null};
      }
      if (commit) {
        setSuggestionsData(data);
        setSuggestionsError('');
      }
      return {ok: true, data};
    } catch (err) {
      if (!mountedRef.current || seq !== suggestionsWriteSeqRef.current || isAbortError(err)) {
        return {ok: false, data: null};
      }
      // Preserve existing suggestions/documents on refresh failure instead of clearing them.
      const message = err instanceof Error && err.message
        ? err.message
        : '暂时无法读取往来文档与整理建议，请稍后重试';
      if (commit) setSuggestionsError(message);
      return {ok: false, data: null, error: message};
    } finally {
      if (suggestionsAbortRef.current === ctrl) {
        suggestionsAbortRef.current = null;
      }
      if (mountedRef.current && commit && seq === suggestionsWriteSeqRef.current) {
        setSuggestionsLoading(false);
      }
    }
  }, [crm.trackRequest, customerId, thread.id]);

  const loadSuggestions = useCallback(() => fetchSuggestions(true), [fetchSuggestions]);

  useEffect(() => {
    void loadSuggestions();
    return () => {
      suggestionsWriteSeqRef.current += 1;
      suggestionsAbortRef.current?.abort();
      suggestionsAbortRef.current = null;
      setSuggestionsLoading(false);
    };
  }, [loadSuggestions]);

  // Close tag menu on Escape or outside pointer click.
  useEffect(() => {
    if (!tagMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setTagMenuOpen(false);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (tagMenuRef.current && !tagMenuRef.current.contains(e.target as Node)) {
        setTagMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [tagMenuOpen]);

  const profile = useMemo(
    () => snapshot?.profiles.find(p => p.customerId === customerId),
    [snapshot, customerId],
  );
  const primaryOpp = useMemo(
    () => (snapshot ? primaryOpportunityOf(snapshot.opportunities, customerId) : undefined),
    [snapshot, customerId],
  );
  const signals = snapshot?.signalsByCustomer[customerId];

  const profileVersion = snapshot?.versions.profiles[customerId];
  const oppVersion = primaryOpp ? snapshot?.versions.opportunities[primaryOpp.id] : undefined;
  const hasProfileVersion = Boolean(snapshot && profileVersion !== undefined);
  const hasStageVersion = Boolean(
    snapshot && (primaryOpp ? oppVersion !== undefined : profileVersion !== undefined),
  );

  const confirmedTags = useMemo(() => {
    if (!snapshot) return [];
    return confirmedTagsByCustomer(snapshot).get(customerId) ?? [];
  }, [snapshot, customerId]);
  const confirmedTagIds = useMemo(() => new Set(confirmedTags.map(t => t.id)), [confirmedTags]);

  const catalogTags = useMemo(
    () => (snapshot?.catalog ?? []).filter(t => !t.disabled && t.dimension !== 'loss_reason'),
    [snapshot],
  );
  const lossReasonTags = useMemo(
    () => (snapshot?.catalog ?? []).filter(t => !t.disabled && t.dimension === 'loss_reason'),
    [snapshot],
  );

  const visibleTags = confirmedTags.slice(0, 3);
  const overflowTags = confirmedTags.slice(3);

  const activeSuggestions = useMemo(
    () => (suggestionsData?.suggestions ?? []).filter(s => !confirmedTagIds.has(s.tagId)),
    [suggestionsData, confirmedTagIds],
  );
  const latestJob = suggestionsData?.latestJob ?? null;
  const documents = suggestionsData?.documents ?? [];

  const draftAlreadySaved = useMemo(
    () => isAiDraftSaved(customerId, thread.id, latestJob?.evidenceVersion),
    [customerId, thread.id, latestJob?.evidenceVersion, savedDraftTick],
  );

  const profileDiffs = useMemo(
    () => computeProfileHintDiffs(profile, latestJob?.profileHints),
    [profile, latestJob?.profileHints],
  );
  const stageHintActionable = hasActionableStageHint(primaryOpp, latestJob?.stageHint);
  const followupDraftActionable = Boolean(
    latestJob?.followupDraft?.summary.trim()
    && latestJob.followupDraft.evidenceRefs.length > 0
    && !draftAlreadySaved,
  );
  const hasInvalidOnlyDraft = Boolean(
    latestJob?.followupDraft?.summary.trim()
    && latestJob.followupDraft.evidenceRefs.length === 0
    && !draftAlreadySaved,
  );
  const pendingReviewCount =
    activeSuggestions.length
    + profileDiffs.length
    + (stageHintActionable ? 1 : 0)
    + (followupDraftActionable ? 1 : 0);

  const filingViewModel = useMemo(
    () =>
      deriveChatFilingViewModel({
        thread,
        runtime: filingRuntime,
        extracting,
        latestJob,
        extractedCount: countExtractedFilingItems({
          pendingSuggestionCount: activeSuggestions.length,
          profileHintCount: profileDiffs.length,
          hasStageHint: stageHintActionable,
          hasFollowupDraft: followupDraftActionable,
          lastResult: filingRuntime?.lastResult,
          latestJob,
        }),
      }),
    [
      thread,
      filingRuntime,
      extracting,
      latestJob,
      activeSuggestions.length,
      profileDiffs.length,
      stageHintActionable,
      followupDraftActionable,
    ],
  );

  const aiFollowupPrefill: ChatAiFollowupPrefill | null = useMemo(() => {
    if (!followupDraftActionable || !latestJob?.followupDraft) return null;
    return {
      ...latestJob.followupDraft,
      evidenceVersion: latestJob.evidenceVersion,
    };
  }, [followupDraftActionable, latestJob]);

  const stageValue = resolveStageSelectValue(primaryOpp);
  const tierValue: '' | CrmActiveTier = profile?.tier ?? '';

  const intentPortText = [profile?.needs?.trim(), profile?.cityPort?.trim()].filter(Boolean).join(' · ');
  const nextStepText = [profile?.nextAction?.trim(), profile?.nextFollowup?.trim()].filter(Boolean).join(' · ');
  const cycleText = profile?.cycle?.trim() ?? '';

  async function commitOpportunityStage(
    next: StageOptionValue,
    lossOptions?: {reasonTagIds: string[]; customReason?: string},
  ): Promise<boolean> {
    if (!snapshot || !hasStageVersion || savingStatus) {
      setStatusError('尚未读取到客户最新状态，请先重新读取后再修改阶段');
      return false;
    }
    setSavingStatus(true);
    setStatusError('');
    setLostError('');

    const opId = generateOpId();
    const now = new Date().toISOString();
    const baseOpp: CrmOpportunity = primaryOpp ?? {
      id: uid(),
      customerId,
      title: customerName,
      isPrimary: true,
      stage: 'S1',
      status: 'open',
      historicalWon: false,
      lossReasonTagIds: [],
      linkedOrderIds: [],
      version: 0,
    };

    let nextOpp: CrmOpportunity;
    if (next === 'won') {
      nextOpp = {...baseOpp, status: 'won', wonAt: baseOpp.wonAt ?? now, wonBasis: baseOpp.wonBasis ?? 'manual'};
    } else if (next === 'paused') {
      nextOpp = {...baseOpp, status: 'paused'};
    } else if (next === 'lost') {
      const enteringLost = baseOpp.status !== 'lost';
      nextOpp = {
        ...baseOpp,
        status: 'lost',
        lostAt: enteringLost ? now : (baseOpp.lostAt ?? now),
        lostFromStage: enteringLost ? baseOpp.stage : (baseOpp.lostFromStage ?? baseOpp.stage),
        lossReasonTagIds: lossOptions?.reasonTagIds ?? [],
      };
    } else {
      nextOpp = {...baseOpp, stage: next, status: 'open'};
    }

    const expectedVersions: CrmClientActionRequest['expectedVersions'] = primaryOpp && oppVersion !== undefined
      ? {opportunities: {[primaryOpp.id]: oppVersion}}
      : profileVersion !== undefined
        ? {profiles: {[customerId]: profileVersion}}
        : {};
    if (!expectedVersions.opportunities && !expectedVersions.profiles) {
      setSavingStatus(false);
      setStatusError('尚未读取到客户最新状态，请先重新读取后再试');
      return false;
    }

    const commands: CrmClientActionRequest['commands'] = [
      {kind: 'save_opportunity', opportunity: nextOpp},
    ];
    const customReason = lossOptions?.customReason?.trim();
    if (next === 'lost' && customReason) {
      commands.push({
        kind: 'record_event',
        event: {
          id: opId,
          customerId,
          opportunityId: nextOpp.id,
          kind: 'followup',
          occurredAt: now,
          evidenceRefs: [],
          visibility: 'workspace_shared',
          summary: `标记输单：${customReason}`,
        },
      });
    }

    try {
      await crm.execute({opId, expectedVersions, commands}, customerId);
      if (!mountedRef.current) return true;
      safeNotify(next === 'lost' ? '已标记为输单并记录原因' : '已更新商机阶段');
      return true;
    } catch (err) {
      if (!mountedRef.current || isAbortError(err)) return false;
      if (isCrmConflictError(err)) {
        void crm.refresh();
        const msg = CRM_CONFLICT_MESSAGE;
        setStatusError(msg);
        if (next === 'lost') setLostError(msg);
      } else {
        const msg = err instanceof Error && err.message ? err.message : '更新阶段失败，请稍后重试';
        setStatusError(msg);
        if (next === 'lost') setLostError(msg);
      }
      return false;
    } finally {
      if (mountedRef.current) setSavingStatus(false);
    }
  }

  function handleStageSelectChange(next: StageOptionValue) {
    if (!snapshot || !hasStageVersion || savingStatus) return;
    if (next === stageValue && primaryOpp) return;
    if (next === 'lost') {
      const enabledLossIds = new Set(lossReasonTags.map(t => t.id));
      const existing = primaryOpp?.status === 'lost'
        ? (primaryOpp.lossReasonTagIds ?? []).filter(id => enabledLossIds.has(id))
        : [];
      setLostReasonIds(existing);
      setLostReasonNote('');
      setLostError('');
      setLostModalOpen(true);
      return;
    }
    void commitOpportunityStage(next);
  }

  async function handleConfirmLost() {
    if (savingStatus) return;
    if (lossReasonTags.length > 0 && lostReasonIds.length === 0) {
      setLostError('请至少选择 1 项丢单原因');
      return;
    }
    if (lossReasonTags.length === 0 && !lostReasonNote.trim()) {
      setLostError('请填写丢单原因说明');
      return;
    }
    const ok = await commitOpportunityStage('lost', {
      reasonTagIds: lostReasonIds,
      customReason: lostReasonNote.trim() || undefined,
    });
    if (ok && mountedRef.current) {
      setLostModalOpen(false);
      setLostReasonIds([]);
      setLostReasonNote('');
      setLostError('');
    }
  }

  async function handleTierChange(next: '' | CrmActiveTier) {
    if (!snapshot || !hasProfileVersion || profileVersion === undefined || savingStatus) return;
    if (next === tierValue) return;
    setSavingStatus(true);
    setStatusError('');

    const opId = generateOpId();
    const expectedVersions = {profiles: {[customerId]: profileVersion}};

    try {
      await crm.execute(
        {
          opId,
          expectedVersions,
          commands: [{kind: 'update_profile', customerId, patch: {tier: next || null}}],
        },
        customerId,
      );
      if (!mountedRef.current) return;
      safeNotify(next ? `已调整为 ${next} 档` : '已取消客户档位');
    } catch (err) {
      if (!mountedRef.current || isAbortError(err)) return;
      if (isCrmConflictError(err)) {
        void crm.refresh();
        setStatusError(CRM_CONFLICT_MESSAGE);
      } else {
        setStatusError(err instanceof Error && err.message ? err.message : '更新档位失败，请稍后重试');
      }
    } finally {
      if (mountedRef.current) setSavingStatus(false);
    }
  }

  async function handleToggleTag(tagId: string) {
    if (!snapshot || !hasProfileVersion || profileVersion === undefined || savingTagId) return;
    setSavingTagId(tagId);
    setStatusError('');

    const opId = generateOpId();
    const linked = confirmedTagIds.has(tagId);
    const expectedVersions = {profiles: {[customerId]: profileVersion}};

    try {
      await crm.execute(
        {
          opId,
          expectedVersions,
          commands: [
            linked
              ? {kind: 'unlink_tag', target: {entityType: 'customer', entityId: customerId, tagId}}
              : {
                  kind: 'link_tag',
                  link: {
                    entityType: 'customer',
                    entityId: customerId,
                    tagId,
                    source: 'manual',
                    acceptance: 'confirmed',
                    evidenceVersion: opId,
                  },
                },
          ],
        },
        customerId,
      );
    } catch (err) {
      if (!mountedRef.current || isAbortError(err)) return;
      if (isCrmConflictError(err)) {
        void crm.refresh();
        setStatusError(CRM_CONFLICT_MESSAGE);
      } else {
        setStatusError(err instanceof Error && err.message ? err.message : '更新标签失败，请稍后重试');
      }
    } finally {
      if (mountedRef.current) setSavingTagId('');
    }
  }

  async function handleExtract(force = false) {
    if (extracting) return;
    // Cancel any in-flight GET /suggestions and advance the shared monotonic write sequence
    // so stale GET responses can never overwrite fresher extract results.
    suggestionsAbortRef.current?.abort();
    suggestionsAbortRef.current = null;
    setSuggestionsLoading(false);
    extractAbortRef.current?.abort();
    const ctrl = new AbortController();
    extractAbortRef.current = ctrl;
    const seq = ++suggestionsWriteSeqRef.current;

    setExtracting(true);
    setExtractNotice('');
    setExtractError('');

    try {
      const result = await crm.trackRequest(signal => {
        const onParentAbort = () => ctrl.abort();
        signal.addEventListener('abort', onParentAbort, {once: true});
        return extractThreadCrm(thread.id, force ? {force: true} : {}, ctrl.signal).finally(() => {
          signal.removeEventListener('abort', onParentAbort);
        });
      });
      if (!mountedRef.current || seq !== suggestionsWriteSeqRef.current || ctrl.signal.aborted) return;
      if (result.customerId !== customerId) return;

      setSuggestionsData({
        customerId: result.customerId,
        suggestions: result.suggestions,
        latestJob: result,
        documents: result.documents,
      });
      setSuggestionsError('');

      const nextActiveSuggestions = result.suggestions.filter(s => !confirmedTagIds.has(s.tagId));
      const nextDiffs = computeProfileHintDiffs(profile, result.profileHints);
      const nextStage = hasActionableStageHint(primaryOpp, result.stageHint);
      const alreadySaved = isAiDraftSaved(customerId, thread.id, result.evidenceVersion);
      const nextFollowup = Boolean(
        result.followupDraft?.summary.trim()
        && result.followupDraft.evidenceRefs.length > 0
        && !alreadySaved,
      );
      const nextInvalidDraft = Boolean(
        result.followupDraft?.summary.trim()
        && result.followupDraft.evidenceRefs.length === 0
        && !alreadySaved,
      );
      const hasReviewable =
        nextActiveSuggestions.length > 0 || nextDiffs.length > 0 || nextStage || nextFollowup || nextInvalidDraft;

      if (hasReviewable) {
        setReviewOpen(true);
      } else if (result.upToDate) {
        setExtractNotice('已是最新，暂无新要点');
      } else if (result.uncoveredScope.length > 0) {
        setExtractNotice('未发现新要点（部分附件未自动解析）');
      } else {
        setExtractNotice('已是最新，暂无新要点');
      }
    } catch (err) {
      if (!mountedRef.current || seq !== suggestionsWriteSeqRef.current || isAbortError(err)) return;
      if (err instanceof CrmRequestError) {
        if (err.status === 429) {
          setExtractError(err.message || '今日整理次数已用完，请改用手工记录');
        } else if (err.status === 503) {
          setExtractError(err.message || '聊天要点整理暂未开启，可手工记录');
        } else if (err.status === 403) {
          setExtractError(err.message || '暂时无法整理此会话，请确认该聊天账号已连接并属于当前成员');
        } else {
          setExtractError(err.message || '暂时无法整理聊天要点，请稍后重试');
        }
      } else {
        setExtractError('网络异常，未能整理聊天要点，请稍后重试');
      }
    } finally {
      if (mountedRef.current && seq === suggestionsWriteSeqRef.current) {
        setExtracting(false);
      }
    }
  }

  return (
    <>
      <section className="chat-crm-panel" aria-label="客户信息">
        <ChatFilingStatusBar
          viewModel={filingViewModel}
          disabled={extracting || linkingCustomer}
          onViewEvidence={() => {
            if (pendingReviewCount > 0 || hasInvalidOnlyDraft || latestJob) {
              setReviewOpen(true);
              return true;
            }
            return false;
          }}
          onReanalyze={() => void handleExtract(true)}
          onEdit={() => setArchiveOpen(true)}
        />

        {contextError && (
          <div className="chat-rp-alert" role="alert">
            <span>{contextError}</span>
            <Btn quiet onClick={onRetryContext}>重试</Btn>
          </div>
        )}

        {/* 第 1 块：身份抬头 + 仅 2 个核心内联状态 */}
        <div className="chat-crm-block">
          <div className="chat-rp-profile-top">
            <span
              className={`chat-avatar is-lg is-tone-${avatarToneIndex(customerName)}`}
              aria-hidden
            >
              {avatarInitials(customerName)}
            </span>
            <div className="chat-rp-profile-heading">
              <div className="chat-rp-profile-name-row">
                {phase3.enabled ? (
                  <Link className="chat-rp-customer-name" to="/customers" title={customerName}>
                    {customerName}
                  </Link>
                ) : (
                  <strong className="chat-rp-customer-name" title={customerName}>
                    {customerName}
                  </strong>
                )}
                {signals?.mustReply && (
                  <span className="chat-crm-must-reply" title="客户刚发来消息，等待回复">
                    <span className="chat-crm-must-dot" aria-hidden/>
                    必回
                  </span>
                )}
              </div>
              {subtitle && <span className="chat-rp-profile-sub">{subtitle}</span>}
              {localTime && (
                <div className="chat-tz-pill" title={`当地时区：${localTime.timeZone}`}>
                  {localTime.isDaytime ? <Sun size={13} aria-hidden/> : <Moon size={13} aria-hidden/>}
                  <span>{localTime.fullLabel}</span>
                </div>
              )}
            </div>
          </div>

          {contextLoading && !linkedCustomer && (
            <div className="chat-rp-muted-state" role="status">正在读取客户信息…</div>
          )}

          <div className="chat-crm-inline-selects">
            <select
              className="chat-crm-select"
              aria-label="商机阶段"
              disabled={!hasStageVersion || savingStatus}
              value={stageValue}
              onChange={e => handleStageSelectChange(e.target.value as StageOptionValue)}
            >
              {CRM_OPPORTUNITY_STAGES.map(stage => {
                const col = CRM_BOARD_COLUMNS.find(c => c.key === stage);
                return (
                  <option key={stage} value={stage}>
                    {col?.shortLabel ?? stage}
                  </option>
                );
              })}
              <option value="won">已成交</option>
              <option value="paused">暂缓</option>
              <option value="lost">输单</option>
            </select>

            <select
              className="chat-crm-select"
              aria-label="客户档位"
              disabled={!hasProfileVersion || savingStatus}
              value={tierValue}
              onChange={e => void handleTierChange(e.target.value as '' | CrmActiveTier)}
            >
              <option value="">未分档</option>
              {CRM_ACTIVE_TIERS.map(t => (
                <option key={t} value={t}>{t} 档</option>
              ))}
            </select>
          </div>

          {!snapshot && crm.error && (
            <div className="chat-rp-alert" role="alert">
              <span>{crm.error}</span>
              <Btn quiet disabled={crm.loading} onClick={() => void crm.refresh()}>
                重新读取
              </Btn>
            </div>
          )}

          {statusError && (
            <div className="chat-rp-alert" role="alert">
              <span>{statusError}</span>
            </div>
          )}
        </div>

        {/* 第 2 块：3 秒提词区（≤3 语义柔彩胶囊 + 2–3 行极简提词 + 1 行 AI 轻提示） */}
        <div className="chat-crm-block">
          <div className="chat-crm-tags-wrap" ref={tagMenuRef}>
            <div className="chat-crm-tags-row">
              {visibleTags.map(tag => {
                const tone = resolveSemanticTagTone(tag);
                return (
                  <span
                    key={tag.id}
                    className={`chat-crm-tag-pill crm-pill-sm is-${tone}`}
                    data-tone={tone}
                    title={tag.label}
                  >
                    {tag.label}
                  </span>
                );
              })}
              {overflowTags.length > 0 && (
                <span
                  className="chat-crm-tag-more"
                  title={overflowTags.map(t => t.label).join('、')}
                >
                  +{overflowTags.length}
                </span>
              )}
              <button
                type="button"
                className="chat-crm-add-tag-btn"
                aria-expanded={tagMenuOpen}
                disabled={!hasProfileVersion}
                onClick={() => setTagMenuOpen(v => !v)}
              >
                <Tag size={12} aria-hidden/>
                <span>+ 标签</span>
              </button>
            </div>

            {tagMenuOpen && catalogTags.length > 0 && (
              <div className="chat-crm-tag-menu" role="dialog" aria-label="管理客户标签">
                <div className="chat-crm-tag-menu-list">
                  {catalogTags.map(tag => {
                    const active = confirmedTagIds.has(tag.id);
                    const busy = savingTagId === tag.id;
                    const tone = resolveSemanticTagTone(tag);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        className={`chat-crm-tag-option${active ? ' is-selected' : ''}`}
                        aria-pressed={active}
                        disabled={Boolean(savingTagId)}
                        onClick={() => void handleToggleTag(tag.id)}
                      >
                        <span className={`crm-dot is-${tone}`} aria-hidden/>
                        <span>{tag.label}</span>
                        {active && <Check size={12} aria-hidden/>}
                        {busy && <span className="chat-crm-tag-busy">…</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <dl className="chat-crm-cues">
            <div className="chat-crm-cue-row">
              <dt>意向与港口</dt>
              <dd className={intentPortText ? undefined : 'is-empty'} title={intentPortText || undefined}>
                {intentPortText || '暂未填写'}
              </dd>
            </div>
            <div className="chat-crm-cue-row">
              <dt>下一步</dt>
              <dd
                className={
                  signals?.dueFollowup
                    ? 'is-due'
                    : nextStepText
                      ? undefined
                      : 'is-empty'
                }
                title={nextStepText || undefined}
              >
                {nextStepText || '暂未安排'}
              </dd>
            </div>
            {cycleText && (
              <div className="chat-crm-cue-row">
                <dt>采购周期</dt>
                <dd title={cycleText}>{cycleText}</dd>
              </div>
            )}
          </dl>

          <div className="chat-crm-ai-area">
            {pendingReviewCount > 0 ? (
              <button
                type="button"
                className="chat-crm-ai-hint"
                onClick={() => {
                  setExtractNotice('');
                  setExtractError('');
                  setReviewOpen(true);
                }}
              >
                <Sparkle size={14} className="chat-crm-ai-icon" aria-hidden/>
                <span className="chat-crm-ai-text">
                  刚聊的内容有 {pendingReviewCount} 项新信息 · 核对
                </span>
                <CaretRight size={13} className="chat-crm-ai-caret" aria-hidden/>
              </button>
            ) : hasInvalidOnlyDraft ? (
              <>
                <button
                  type="button"
                  className="chat-crm-ai-hint"
                  onClick={() => {
                    setExtractNotice('');
                    setExtractError('');
                    setReviewOpen(true);
                  }}
                >
                  <Sparkle size={14} className="chat-crm-ai-icon" aria-hidden/>
                  <span className="chat-crm-ai-text">
                    整理草稿依据已失效 · 查看
                  </span>
                  <CaretRight size={13} className="chat-crm-ai-caret" aria-hidden/>
                </button>
                <button
                  type="button"
                  className="chat-crm-ai-trigger"
                  disabled={extracting}
                  onClick={() => void handleExtract()}
                >
                  <Sparkle size={13} aria-hidden/>
                  <span>{extracting ? '整理中…' : '重新整理聊天要点'}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="chat-crm-ai-trigger"
                disabled={extracting}
                onClick={() => void handleExtract()}
              >
                <Sparkle size={13} aria-hidden/>
                <span>{extracting ? '整理中…' : '整理聊天要点'}</span>
              </button>
            )}

            {extractNotice && (
              <p className="chat-crm-ai-notice" role="status">{extractNotice}</p>
            )}
            {extractError && (
              <p className="chat-crm-ai-error" role="alert">{extractError}</p>
            )}
          </div>
        </div>

        {/* 第 3 块：仅 2 个主操作按钮 */}
        <div className="chat-crm-block">
          <div className="chat-crm-main-actions">
            <button
              type="button"
              className="btn chat-crm-action-btn"
              onClick={() => setFollowupOpen(true)}
            >
              <Plus size={13} aria-hidden/>
              <span>记跟进</span>
            </button>
            <Link
              className="btn chat-crm-action-btn"
              to={`/orders/new?customerId=${encodeURIComponent(customerId)}`}
            >
              新建报价
            </Link>
          </div>
        </div>
      </section>

      {/* 底部极简 1 行入口：完整档案 */}
      <div className="chat-accordion">
        <button
          type="button"
          className="chat-accordion-trigger"
          onClick={() => setArchiveOpen(true)}
        >
          <span className="chat-accordion-title">完整档案</span>
          <span className="chat-accordion-summary">跟进时间线 · 往来文档</span>
          <span className="chat-accordion-icon is-muted" aria-hidden>
            <CaretRight size={14}/>
          </span>
        </button>
      </div>

      {lostModalOpen && createPortal(
        <Modal
          title="确认标记输单"
          subtitle={`客户：${customerName} · 保留原退出阶段 ${primaryOpp?.stage ?? 'S1'}`}
          closeDisabled={savingStatus}
          onClose={() => setLostModalOpen(false)}
          className="chat-crm-lost-modal"
        >
          <div className="chat-crm-modal-form">
            {lossReasonTags.length > 0 ? (
              <div className="chat-crm-picker-group">
                <span className="chat-crm-picker-label">请选择丢单原因 *（至少选 1 项）</span>
                <div className="chat-crm-picker-chips">
                  {lossReasonTags.map(tag => {
                    const active = lostReasonIds.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        disabled={savingStatus}
                        className={`chat-crm-chip-btn${active ? ' is-selected' : ''}`}
                        aria-pressed={active}
                        onClick={() =>
                          setLostReasonIds(prev =>
                            prev.includes(tag.id) ? prev.filter(id => id !== tag.id) : [...prev, tag.id],
                          )
                        }
                      >
                        {tag.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <label className="form-field">
                <span>丢单原因说明 *</span>
                <input
                  disabled={savingStatus}
                  maxLength={500}
                  value={lostReasonNote}
                  onChange={e => setLostReasonNote(e.target.value)}
                  placeholder="请简述客户流失原因"
                />
              </label>
            )}

            {lostError && <p className="chat-inline-error" role="alert">{lostError}</p>}

            <div className="modal-actions">
              <Btn disabled={savingStatus} onClick={() => setLostModalOpen(false)}>取消</Btn>
              <Btn
                primary
                danger
                disabled={
                  savingStatus
                  || (lossReasonTags.length > 0 ? lostReasonIds.length === 0 : !lostReasonNote.trim())
                }
                onClick={() => void handleConfirmLost()}
              >
                {savingStatus ? '保存中…' : '确认标记输单'}
              </Btn>
            </div>
          </div>
        </Modal>,
        document.body,
      )}

      {reviewOpen && createPortal(
        <ChatAiReviewModal
          customerId={customerId}
          customerName={customerName}
          threadId={thread.id}
          platform={platform}
          profile={profile}
          primaryOpp={primaryOpp}
          suggestions={activeSuggestions}
          latestJob={latestJob}
          documents={documents}
          draftAlreadySaved={draftAlreadySaved}
          onClose={() => setReviewOpen(false)}
          onCommitted={({evidenceVersion, savedFollowupDraft}) => {
            if (savedFollowupDraft && evidenceVersion) {
              markAiDraftSaved(customerId, thread.id, evidenceVersion);
              setSavedDraftTick(t => t + 1);
            }
            void loadSuggestions();
          }}
          onFetchSuggestions={() => fetchSuggestions(false)}
          onApplySuggestions={applySuggestionsData}
          onNotify={onNotify}
        />,
        document.body,
      )}

      {followupOpen && createPortal(
        <ChatFollowupModal
          customerId={customerId}
          customerName={customerName}
          platform={platform}
          aiDraft={aiFollowupPrefill}
          onClose={() => setFollowupOpen(false)}
          onAiDraftSaved={version => {
            markAiDraftSaved(customerId, thread.id, version);
            setSavedDraftTick(t => t + 1);
          }}
          onNotify={onNotify}
        />,
        document.body,
      )}

      {archiveOpen && createPortal(
        <ChatCustomerArchiveModal
          thread={thread}
          customerId={customerId}
          customerName={customerName}
          linkedCustomer={linkedCustomer}
          displayPhone={displayPhone}
          linkedPreference={linkedPreference}
          documents={documents}
          documentsError={suggestionsError}
          documentsLoading={suggestionsLoading}
          copiedFieldKey={copiedFieldKey}
          linkingCustomer={linkingCustomer}
          onRetryDocuments={async () => {
            await loadSuggestions();
          }}
          onCopyField={onCopyField}
          onOpenLinkModal={onOpenLinkModal}
          onUnlinkCustomer={onUnlinkCustomer}
          onClose={() => setArchiveOpen(false)}
        />,
        document.body,
      )}
    </>
  );
}
