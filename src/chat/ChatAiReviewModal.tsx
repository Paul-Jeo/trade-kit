import {useEffect, useMemo, useRef, useState} from 'react';
import {CaretDown, CaretUp, Info} from '@phosphor-icons/react';
import type {ChatPlatform} from '../chat-types';
import {
  CRM_STAGE_LABELS,
  isCrmDate,
  type CrmActionCommand,
  type CrmOpportunity,
  type CrmOpportunityStage,
} from '../crm-domain';
import {uid} from '../domain';
import type {
  CrmClientActionRequest,
  CrmCustomerSuggestions,
  CrmDocument,
  CrmExtractionJob,
  CrmExtractionSuggestion,
  CrmProfileHints,
} from '../shared/crm-client';
import {CRM_CONFLICT_MESSAGE, isAbortError, isCrmConflictError, useCrmStore} from '../shared/crm-store';
import {
  CRM_TAG_DIMENSION_LABELS,
  opportunityBadge,
  type CrmProfileRow,
} from '../shared/crm-view-model';
import {guardCrmNotify} from '../shared/presentation-state';
import {Btn, Modal} from '../shared/ui';

type SuggestionDecision = 'accepted' | 'pending' | 'rejected';
type ProfileHintKey = keyof CrmProfileHints;

const SAVED_AI_DRAFTS_KEY = 'trade-kit-crm-saved-ai-drafts';
const savedAiDraftMemory = new Set<string>();

function savedDraftKey(customerId: string, threadId: string, evidenceVersion: string): string {
  return `${customerId}:${threadId}:${evidenceVersion}`;
}

export function isAiDraftSaved(
  customerId: string,
  threadId: string,
  evidenceVersion: string | null | undefined,
): boolean {
  if (!evidenceVersion) return false;
  const key = savedDraftKey(customerId, threadId, evidenceVersion);
  if (savedAiDraftMemory.has(key)) return true;
  try {
    const raw = sessionStorage.getItem(SAVED_AI_DRAFTS_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw);
    if (Array.isArray(list) && list.includes(key)) {
      savedAiDraftMemory.add(key);
      return true;
    }
  } catch {
    // sessionStorage unavailable
  }
  return false;
}

export function markAiDraftSaved(
  customerId: string,
  threadId: string,
  evidenceVersion: string | null | undefined,
): void {
  if (!evidenceVersion) return;
  const key = savedDraftKey(customerId, threadId, evidenceVersion);
  savedAiDraftMemory.add(key);
  try {
    const raw = sessionStorage.getItem(SAVED_AI_DRAFTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const list: string[] = Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string') : [];
    if (!list.includes(key)) {
      const next = [...list.slice(-99), key];
      sessionStorage.setItem(SAVED_AI_DRAFTS_KEY, JSON.stringify(next));
    }
  } catch {
    // sessionStorage unavailable
  }
}

export function clearSavedAiDrafts(): void {
  savedAiDraftMemory.clear();
  try {
    sessionStorage.removeItem(SAVED_AI_DRAFTS_KEY);
  } catch {
    // sessionStorage unavailable
  }
}

const PROFILE_HINT_KEYS: readonly ProfileHintKey[] = [
  'needs',
  'cityPort',
  'cycle',
  'nextAction',
  'nextFollowup',
];

const PROFILE_HINT_LABELS: Record<ProfileHintKey, string> = {
  needs: '意向需求',
  cityPort: '城市 / 港口',
  cycle: '采购周期',
  nextAction: '下一步动作',
  nextFollowup: '下次跟进日期',
};

type FrozenReviewSubmission = {
  customerId: string;
  signature: string;
  includesFollowupDraft: boolean;
  draftEvidenceVersion: string | null;
  request: CrmClientActionRequest;
};

export type RefreshSuggestionsOutcome = {
  ok: boolean;
  data: CrmCustomerSuggestions | null;
  error?: string;
};

function generateOpId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : uid();
}

function defaultChannelForPlatform(platform: ChatPlatform): string {
  if (platform === 'zalo') return 'Zalo';
  if (platform === 'meta') return 'Meta Messenger';
  return 'WhatsApp';
}

export function computeProfileHintDiffs(
  profile: Pick<CrmProfileRow, ProfileHintKey> | undefined,
  hints: CrmProfileHints | undefined,
): {key: ProfileHintKey; label: string; current: string; suggested: string}[] {
  if (!hints) return [];
  const diffs: {key: ProfileHintKey; label: string; current: string; suggested: string}[] = [];
  for (const key of PROFILE_HINT_KEYS) {
    const suggested = (hints[key] ?? '').trim();
    if (!suggested) continue;
    if (key === 'nextFollowup' && !isCrmDate(suggested)) continue;
    const current = (profile?.[key] ?? '').trim();
    if (current === suggested) continue;
    diffs.push({key, label: PROFILE_HINT_LABELS[key], current, suggested});
  }
  return diffs;
}

export function hasActionableStageHint(
  primaryOpp: Pick<CrmOpportunity, 'stage' | 'status'> | undefined,
  stageHint: CrmOpportunityStage | null | undefined,
): boolean {
  if (!stageHint || !primaryOpp) return false;
  return primaryOpp.status !== 'open' || primaryOpp.stage !== stageHint;
}

export function ChatAiReviewModal({
  customerId,
  customerName,
  threadId,
  platform,
  profile,
  primaryOpp,
  suggestions,
  latestJob,
  documents,
  draftAlreadySaved,
  onClose,
  onCommitted,
  onFetchSuggestions,
  onApplySuggestions,
  onNotify,
}: {
  customerId: string;
  customerName: string;
  threadId: string;
  platform: ChatPlatform;
  profile: CrmProfileRow | undefined;
  primaryOpp: CrmOpportunity | undefined;
  suggestions: CrmExtractionSuggestion[];
  latestJob: CrmExtractionJob | null;
  documents: CrmDocument[];
  draftAlreadySaved: boolean;
  onClose: () => void;
  onCommitted: (result: {evidenceVersion: string | null; savedFollowupDraft: boolean}) => void;
  onFetchSuggestions: () => Promise<RefreshSuggestionsOutcome>;
  onApplySuggestions: (data: CrmCustomerSuggestions) => void;
  onNotify: (toast: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
}) {
  const crm = useCrmStore();
  const snapshot = crm.snapshot;

  const profileDiffs = useMemo(
    () => computeProfileHintDiffs(profile, latestJob?.profileHints),
    [profile, latestJob?.profileHints],
  );
  const showStageHint = hasActionableStageHint(primaryOpp, latestJob?.stageHint);
  const followupDraft = latestJob?.followupDraft ?? null;
  const hasRawFollowupDraft = Boolean(followupDraft?.summary.trim());
  const draftEvidenceRefs = followupDraft?.evidenceRefs ?? [];
  const draftEvidenceExcerpts = followupDraft?.evidenceExcerpts ?? [];
  const draftEvidenceValid = draftEvidenceRefs.length > 0;
  const showFollowupDraft = hasRawFollowupDraft && !draftAlreadySaved;

  const [tagDecisions, setTagDecisions] = useState<Record<string, SuggestionDecision>>(() =>
    Object.fromEntries(suggestions.map(s => [s.id, 'accepted'])),
  );
  const [checkedHints, setCheckedHints] = useState<Record<ProfileHintKey, boolean>>(() => ({
    needs: true,
    cityPort: true,
    cycle: true,
    nextAction: true,
    nextFollowup: true,
  }));
  const [applyStage, setApplyStage] = useState(false);
  const [includeFollowup, setIncludeFollowup] = useState(showFollowupDraft && draftEvidenceValid);
  const [followupSummary, setFollowupSummary] = useState(followupDraft?.summary ?? '');
  const [followupDetail, setFollowupDetail] = useState(followupDraft?.detail ?? '');
  const [draftBoundVersion, setDraftBoundVersion] = useState(latestJob?.evidenceVersion ?? '');
  const [draftVersionMismatch, setDraftVersionMismatch] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [missingSnapshot, setMissingSnapshot] = useState(false);
  const [versionConflict, setVersionConflict] = useState(false);
  const [opCollision, setOpCollision] = useState(false);

  const initialDraftTextRef = useRef({
    summary: followupDraft?.summary ?? '',
    detail: followupDraft?.detail ?? '',
  });
  const frozenRef = useRef<FrozenReviewSubmission | null>(null);
  const savingRef = useRef(false);
  const refreshingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reconcile suggestion decisions when suggestions refresh, preserving user choices for remaining items.
  useEffect(() => {
    setTagDecisions(prev => {
      const next: Record<string, SuggestionDecision> = {};
      for (const s of suggestions) {
        next[s.id] = prev[s.id] ?? 'accepted';
      }
      return next;
    });
  }, [suggestions]);

  // Guard synchronously during render against binding a user-edited draft from an older extraction
  // job onto a newer job's evidenceRefs (eliminates any 1-frame race before effects flush).
  const latestEvidenceVersion = latestJob?.evidenceVersion ?? '';
  const hasEditedOldDraft = Boolean(
    draftBoundVersion
    && latestEvidenceVersion
    && latestEvidenceVersion !== draftBoundVersion
    && (
      followupSummary.trim() !== initialDraftTextRef.current.summary.trim()
      || followupDetail.trim() !== initialDraftTextRef.current.detail.trim()
    ),
  );
  const effectiveDraftMismatch = draftVersionMismatch || hasEditedOldDraft;

  useEffect(() => {
    if (!latestEvidenceVersion || latestEvidenceVersion === draftBoundVersion) return;
    if (hasEditedOldDraft) {
      // Preserve the user's edited text for inspection, uncheck submission, and require an
      // explicit opt-in to adopt the newly extracted draft before binding new evidenceRefs.
      setIncludeFollowup(false);
      setDraftVersionMismatch(true);
    } else {
      const nextSummary = followupDraft?.summary ?? '';
      const nextDetail = followupDraft?.detail ?? '';
      initialDraftTextRef.current = {summary: nextSummary, detail: nextDetail};
      setFollowupSummary(nextSummary);
      setFollowupDetail(nextDetail);
      setDraftBoundVersion(latestEvidenceVersion);
      setDraftVersionMismatch(false);
      setIncludeFollowup(showFollowupDraft && draftEvidenceValid);
    }
  }, [
    latestEvidenceVersion,
    draftBoundVersion,
    hasEditedOldDraft,
    followupDraft?.summary,
    followupDraft?.detail,
    showFollowupDraft,
    draftEvidenceValid,
  ]);

  function adoptLatestFollowupDraft() {
    const nextSummary = followupDraft?.summary ?? '';
    const nextDetail = followupDraft?.detail ?? '';
    initialDraftTextRef.current = {summary: nextSummary, detail: nextDetail};
    setFollowupSummary(nextSummary);
    setFollowupDetail(nextDetail);
    setDraftBoundVersion(latestEvidenceVersion);
    setDraftVersionMismatch(false);
    setIncludeFollowup(showFollowupDraft && draftEvidenceValid);
  }

  // If the draft becomes unavailable/saved/invalid after refresh, ensure includeFollowup is unchecked.
  useEffect(() => {
    if (!showFollowupDraft || !draftEvidenceValid || effectiveDraftMismatch) {
      setIncludeFollowup(false);
    }
  }, [showFollowupDraft, draftEvidenceValid, effectiveDraftMismatch]);

  const safeNotify = guardCrmNotify(
    msg => onNotify(typeof msg === 'string' ? {text: msg, kind: 'success'} : {text: msg.text, kind: msg.kind}),
    () => mountedRef.current,
  );

  const selectedProfileDiffs = profileDiffs.filter(item => checkedHints[item.key]);
  const decidedSuggestions = suggestions.filter(s => {
    const decision = tagDecisions[s.id] ?? 'accepted';
    return decision === 'accepted' || decision === 'rejected';
  });
  const canApplyStage = Boolean(showStageHint && applyStage && primaryOpp && latestJob?.stageHint);
  const canRecordFollowup = Boolean(
    showFollowupDraft
    && draftEvidenceValid
    && !effectiveDraftMismatch
    && includeFollowup
    && followupSummary.trim(),
  );
  const totalSelectedCount =
    decidedSuggestions.length
    + selectedProfileDiffs.length
    + (canApplyStage ? 1 : 0)
    + (canRecordFollowup ? 1 : 0);

  const evidenceItems = useMemo(() => {
    return suggestions.map(s => ({
      id: s.id,
      title: s.payload.tagLabel,
      location: s.payload.location || '聊天消息',
      quote: s.payload.quote || '',
    }));
  }, [suggestions]);

  const parsedDocs = useMemo(
    () => documents.filter(d => d.threadId === threadId && d.status === 'parsed'),
    [documents, threadId],
  );

  const hasAnyEvidence = evidenceItems.length > 0 || draftEvidenceExcerpts.length > 0;
  const uncoveredScope = latestJob?.uncoveredScope ?? [];
  const busy = saving || refreshing;

  // Pure user-input signature: never mixes snapshot-derived diffs or late-arriving defaults so
  // retrying after a 500 replays the exact frozen opId, expectedVersions, and commands verbatim.
  function computeUserSignature(): string {
    const sortedTagDecisions = Object.keys(tagDecisions)
      .sort()
      .map(id => [id, tagDecisions[id]]);
    return JSON.stringify({
      customerId,
      threadId,
      evidenceVersion: latestJob?.evidenceVersion ?? '',
      tagDecisions: sortedTagDecisions,
      checkedHints,
      applyStage,
      includeFollowup,
      followupSummary: followupSummary.trim(),
      followupDetail: followupDetail.trim(),
    });
  }

  function buildNewSubmission(signature: string): FrozenReviewSubmission | null {
    const profileVersion = snapshot?.versions.profiles[customerId];
    if (!snapshot || profileVersion === undefined) {
      return null;
    }

    const oppVersion = canApplyStage && primaryOpp
      ? snapshot.versions.opportunities[primaryOpp.id]
      : undefined;
    if (canApplyStage && (!primaryOpp || oppVersion === undefined)) {
      return null;
    }

    const opId = generateOpId();
    const occurredAt = new Date().toISOString();
    const commands: CrmClientActionRequest['commands'] = [];
    const expectedVersions: CrmClientActionRequest['expectedVersions'] = {
      profiles: {[customerId]: profileVersion},
    };

    for (const s of suggestions) {
      const decision = tagDecisions[s.id] ?? 'accepted';
      if (decision === 'accepted' || decision === 'rejected') {
        commands.push({
          kind: 'decide_suggestion',
          id: s.id,
          evidenceVersion: s.evidenceVersion,
          status: decision,
        });
      }
    }

    const profilePatch: Extract<CrmActionCommand, {kind: 'update_profile'}>['patch'] = {};
    for (const diff of selectedProfileDiffs) {
      profilePatch[diff.key] = diff.suggested;
    }
    if (Object.keys(profilePatch).length > 0) {
      commands.push({
        kind: 'update_profile',
        customerId,
        patch: profilePatch,
      });
    }

    if (canApplyStage && primaryOpp && latestJob?.stageHint && oppVersion !== undefined) {
      expectedVersions.opportunities = {[primaryOpp.id]: oppVersion};
      commands.push({
        kind: 'save_opportunity',
        opportunity: {
          ...primaryOpp,
          stage: latestJob.stageHint,
          status: 'open',
        },
      });
    }

    if (canRecordFollowup) {
      // Strictly record AI chat summary as account_scoped with verified backend evidenceRefs.
      // Never downgrade to workspace_shared or copy restricted summary into shared profile.latestSummary.
      commands.push({
        kind: 'record_event',
        event: {
          id: opId,
          customerId,
          opportunityId: primaryOpp?.id,
          kind: 'chat_summary',
          occurredAt,
          evidenceRefs: draftEvidenceRefs,
          visibility: 'account_scoped',
          summary: followupSummary.trim(),
          detail: followupDetail.trim() || undefined,
          channel: defaultChannelForPlatform(platform),
        },
      });
    }

    if (commands.length === 0) return null;

    const submission: FrozenReviewSubmission = {
      customerId,
      signature,
      includesFollowupDraft: canRecordFollowup,
      draftEvidenceVersion: canRecordFollowup ? (draftBoundVersion || latestEvidenceVersion || null) : null,
      request: {opId, expectedVersions, commands},
    };
    frozenRef.current = submission;
    return submission;
  }

  async function reloadCustomerState() {
    if (refreshingRef.current || savingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setError('');
    try {
      const refreshedSnap = await crm.refresh();
      if (!mountedRef.current) return;
      if (!refreshedSnap || refreshedSnap.versions.profiles[customerId] === undefined) {
        setMissingSnapshot(true);
        setError('重新读取客户状态失败，当前勾选与草稿已保留，请重试。');
        return;
      }
      setMissingSnapshot(false);
      safeNotify({text: '已读取客户最新状态，可继续提交', kind: 'info'});
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  async function refreshAfterConflict() {
    if (refreshingRef.current || savingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setError('');
    try {
      // Stage both results before applying suggestions so a half-failed refresh (e.g. snapshot 500
      // + suggestions 200) never wipes the current modal items, selections, or frozen retry state.
      const [refreshedSnap, refreshedSug] = await Promise.all([
        crm.refresh(),
        onFetchSuggestions(),
      ]);
      if (!mountedRef.current) return;
      if (!refreshedSnap || !refreshedSug.ok || !refreshedSug.data) {
        setVersionConflict(true);
        setError('刷新最新状态失败，当前勾选与草稿已保留，请重试。');
        return;
      }
      onApplySuggestions(refreshedSug.data);
      setVersionConflict(false);
      setOpCollision(false);
      setMissingSnapshot(false);
      frozenRef.current = null;
      safeNotify({text: '已刷新客户最新状态，请核对后重新提交', kind: 'info'});
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  async function refreshAfterCollision() {
    if (refreshingRef.current || savingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setError('');
    try {
      const [refreshedSnap, refreshedSug] = await Promise.all([
        crm.refresh(),
        onFetchSuggestions(),
      ]);
      if (!mountedRef.current) return;
      if (!refreshedSnap || !refreshedSug.ok || !refreshedSug.data) {
        setOpCollision(true);
        setError('刷新最新状态失败，当前勾选与草稿已保留，请重试。');
        return;
      }
      onApplySuggestions(refreshedSug.data);
      setOpCollision(false);
      onClose();
      safeNotify({text: '已刷新客户最新记录，请在完整档案核对结果', kind: 'info'});
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  async function handleCommit() {
    if (savingRef.current || refreshingRef.current) return;

    const signature = computeUserSignature();
    const frozenMatch =
      frozenRef.current
      && frozenRef.current.customerId === customerId
      && frozenRef.current.signature === signature
        ? frozenRef.current
        : null;

    if (!frozenMatch && totalSelectedCount === 0) return;

    const submission = frozenMatch ?? buildNewSubmission(signature);
    if (!submission) {
      setMissingSnapshot(true);
      setError('尚未读取到客户最新状态，当前勾选与草稿已保留。请先重新读取客户状态后再提交。');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError('');
    setMissingSnapshot(false);
    setVersionConflict(false);
    setOpCollision(false);

    try {
      await crm.execute(submission.request, submission.customerId);
      if (!mountedRef.current) return;
      onCommitted({
        evidenceVersion: submission.draftEvidenceVersion,
        savedFollowupDraft: submission.includesFollowupDraft,
      });
      onClose();
      safeNotify(`已采纳并更新「${customerName}」的客户信息`);
    } catch (err) {
      if (!mountedRef.current || isAbortError(err)) return;
      if (isCrmConflictError(err)) {
        if (err.versions !== undefined || err.message.includes('建议已处理') || err.message.includes('证据已更新')) {
          setVersionConflict(true);
          setError(err.message || CRM_CONFLICT_MESSAGE);
        } else {
          setOpCollision(true);
          setError('这笔提交编号已存在记录，请刷新并核对客户档案，避免重复入库。');
        }
      } else {
        setError(
          err instanceof Error && err.message
            ? `${err.message}（勾选与草稿已保留，可安全重试）`
            : '提交暂未确认，当前勾选与草稿已保留，可安全重试（不会重复入库）。',
        );
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }

  const currentOppBadge = primaryOpp ? opportunityBadge(primaryOpp) : null;
  const hasFrozenMatch = Boolean(
    frozenRef.current
    && frozenRef.current.customerId === customerId
    && frozenRef.current.signature === computeUserSignature(),
  );

  return (
    <Modal
      wide
      title="核对聊天提炼要点"
      subtitle={`客户：${customerName} · 仅更新勾选项，不触碰开票主档信息`}
      closeDisabled={busy}
      onClose={onClose}
      className="chat-ai-review-modal"
    >
      <div className="chat-ai-review-body">
        {suggestions.length === 0 && profileDiffs.length === 0 && !showStageHint && !showFollowupDraft ? (
          <p className="chat-rp-empty-line">
            {draftAlreadySaved && hasRawFollowupDraft
              ? '本次聊天的提炼要点已处理完成。'
              : '当前没有待核对的新增要点。'}
          </p>
        ) : (
          <>
            {/* 1. 标签建议 */}
            {suggestions.length > 0 && (
              <section className="chat-ai-section" aria-label="标签建议">
                <h3 className="chat-ai-section-title">标签建议</h3>
                <ul className="chat-ai-list">
                  {suggestions.map(s => {
                    const decision = tagDecisions[s.id] ?? 'accepted';
                    const isAccepted = decision === 'accepted';
                    const isRejected = decision === 'rejected';
                    return (
                      <li
                        key={s.id}
                        className={`chat-ai-item${isRejected ? ' is-rejected' : ''}`}
                      >
                        <label className="chat-ai-check-row">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={isAccepted}
                            onChange={() =>
                              setTagDecisions(prev => ({
                                ...prev,
                                [s.id]: prev[s.id] === 'accepted' ? 'pending' : 'accepted',
                              }))
                            }
                          />
                          <span className="chat-ai-item-main">
                            <span className="chat-ai-item-head">
                              <strong className="chat-ai-tag-name">{s.payload.tagLabel}</strong>
                              <span className="chat-ai-dim-tag">
                                {CRM_TAG_DIMENSION_LABELS[s.payload.dimension] ?? s.payload.dimension}
                              </span>
                              {isRejected && <span className="chat-ai-status-tag">将忽略</span>}
                            </span>
                            {s.payload.reason && (
                              <span className="chat-ai-item-reason">{s.payload.reason}</span>
                            )}
                          </span>
                        </label>
                        <button
                          type="button"
                          className="chat-ai-reject-btn"
                          disabled={busy}
                          onClick={() =>
                            setTagDecisions(prev => ({
                              ...prev,
                              [s.id]: prev[s.id] === 'rejected' ? 'pending' : 'rejected',
                            }))
                          }
                        >
                          {isRejected ? '撤销忽略' : '忽略'}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {/* 2. CRM 档案补充建议 */}
            {profileDiffs.length > 0 && (
              <section className="chat-ai-section" aria-label="档案补充建议">
                <h3 className="chat-ai-section-title">档案补充建议</h3>
                <ul className="chat-ai-list">
                  {profileDiffs.map(item => (
                    <li key={item.key} className="chat-ai-item">
                      <label className="chat-ai-check-row">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={checkedHints[item.key]}
                          onChange={() =>
                            setCheckedHints(prev => ({...prev, [item.key]: !prev[item.key]}))
                          }
                        />
                        <span className="chat-ai-item-main">
                          <span className="chat-ai-item-head">
                            <strong>{item.label}</strong>
                          </span>
                          <span className="chat-ai-diff-line">
                            {item.current ? (
                              <>
                                <span className="chat-ai-diff-old">{item.current}</span>
                                <span className="chat-ai-diff-arrow" aria-hidden>→</span>
                              </>
                            ) : null}
                            <span className="chat-ai-diff-new">{item.suggested}</span>
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* 3. 可选商机阶段建议（默认不勾选） */}
            {showStageHint && latestJob?.stageHint && primaryOpp && (
              <section className="chat-ai-section" aria-label="商机阶段建议">
                <h3 className="chat-ai-section-title">商机阶段建议（可选）</h3>
                <div className="chat-ai-item">
                  <label className="chat-ai-check-row">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={applyStage}
                      onChange={() => setApplyStage(v => !v)}
                    />
                    <span className="chat-ai-item-main">
                      <span className="chat-ai-item-head">
                        <strong>推进主商机阶段</strong>
                      </span>
                      <span className="chat-ai-diff-line">
                        {currentOppBadge && (
                          <>
                            <span className="chat-ai-diff-old">{currentOppBadge.label}</span>
                            <span className="chat-ai-diff-arrow" aria-hidden>→</span>
                          </>
                        )}
                        <span className="chat-ai-diff-new">
                          {latestJob.stageHint} {CRM_STAGE_LABELS[latestJob.stageHint]}
                        </span>
                      </span>
                    </span>
                  </label>
                </div>
              </section>
            )}

            {/* 4. 可编辑跟进草稿（强制 account_scoped + 核验依据） */}
            {showFollowupDraft && (
              <section className="chat-ai-section" aria-label="跟进日志草稿">
                <label className="chat-ai-section-toggle">
                  <input
                    type="checkbox"
                    disabled={busy || !draftEvidenceValid || effectiveDraftMismatch}
                    checked={draftEvidenceValid && !effectiveDraftMismatch && includeFollowup}
                    onChange={() => setIncludeFollowup(v => !v)}
                  />
                  <span className="chat-ai-section-title">同步保存跟进记录（仅当前聊天账号可见）</span>
                </label>

                {!draftEvidenceValid && (
                  <p className="chat-ai-evidence-invalid" role="note">
                    对应聊天依据已失效，暂不可自动入库，可手工核对记录。
                  </p>
                )}

                {effectiveDraftMismatch && draftEvidenceValid && (
                  <div className="chat-ai-evidence-invalid" role="note">
                    <span>聊天已更新到新版本草稿，已保留你之前的编辑且未勾选提交；请先核对并采用最新草稿。</span>
                    <button
                      type="button"
                      className="btn quiet"
                      disabled={busy}
                      onClick={adoptLatestFollowupDraft}
                    >
                      采用最新草稿
                    </button>
                  </div>
                )}

                {(includeFollowup || !draftEvidenceValid || effectiveDraftMismatch) && (
                  <div className="chat-ai-draft-fields">
                    <label className="form-field">
                      <span>跟进摘要</span>
                      <input
                        disabled={busy || !draftEvidenceValid || effectiveDraftMismatch}
                        maxLength={500}
                        value={followupSummary}
                        onChange={e => setFollowupSummary(e.target.value)}
                      />
                    </label>
                    <label className="form-field">
                      <span>详细记录</span>
                      <textarea
                        disabled={busy || !draftEvidenceValid || effectiveDraftMismatch}
                        rows={3}
                        maxLength={4000}
                        value={followupDetail}
                        onChange={e => setFollowupDetail(e.target.value)}
                      />
                    </label>
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* 依据出处：默认收起（覆盖标签建议与纯文字聊天摘要） */}
        {hasAnyEvidence && (
          <div className="chat-ai-evidence-box">
            <button
              type="button"
              className="chat-ai-evidence-toggle"
              aria-expanded={evidenceOpen}
              onClick={() => setEvidenceOpen(v => !v)}
            >
              <span>查看依据来源</span>
              {evidenceOpen ? <CaretUp size={13} aria-hidden/> : <CaretDown size={13} aria-hidden/>}
            </button>
            {evidenceOpen && (
              <div className="chat-ai-evidence-panel">
                <ul className="chat-ai-evidence-list">
                  {evidenceItems.map(item => (
                    <li key={item.id} className="chat-ai-evidence-item">
                      <div className="chat-ai-evidence-meta">
                        <strong>{item.title}</strong>
                        <span className="chat-ai-evidence-loc">{item.location}</span>
                      </div>
                      {item.quote && (
                        <blockquote className="chat-ai-evidence-quote">{item.quote}</blockquote>
                      )}
                    </li>
                  ))}
                  {draftEvidenceExcerpts.map((item, idx) => (
                    <li key={`draft-ev-${idx}`} className="chat-ai-evidence-item">
                      <div className="chat-ai-evidence-meta">
                        <strong>聊天要点依据</strong>
                        <span className="chat-ai-evidence-loc">{item.location || '聊天消息'}</span>
                      </div>
                      {item.quote && (
                        <blockquote className="chat-ai-evidence-quote">{item.quote}</blockquote>
                      )}
                    </li>
                  ))}
                </ul>
                {parsedDocs.length > 0 && (
                  <div className="chat-ai-evidence-docs">
                    <span className="chat-ai-evidence-docs-label">已解析文档：</span>
                    {parsedDocs.map(doc => doc.filename || '未命名附件').join('、')}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 未覆盖范围柔和提示 */}
        {uncoveredScope.length > 0 && (
          <div className="chat-ai-uncovered" role="note">
            <Info size={14} className="chat-ai-uncovered-icon" aria-hidden/>
            <div className="chat-ai-uncovered-text">
              <strong>未自动覆盖的范围</strong>
              <ul>
                {uncoveredScope.map((item, idx) => (
                  <li key={`${idx}-${item}`}>{item}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {error && <p className="chat-inline-error" role="alert">{error}</p>}

        <div className="modal-actions">
          <Btn disabled={busy} onClick={onClose}>稍后处理</Btn>
          {missingSnapshot && !versionConflict && !opCollision && (
            <Btn disabled={busy} onClick={() => void reloadCustomerState()}>
              {refreshing ? '读取中…' : '重新读取客户状态'}
            </Btn>
          )}
          {versionConflict && (
            <Btn disabled={busy} onClick={() => void refreshAfterConflict()}>
              {refreshing ? '刷新中…' : '刷新最新状态'}
            </Btn>
          )}
          {opCollision && (
            <Btn disabled={busy} onClick={() => void refreshAfterCollision()}>
              {refreshing ? '刷新中…' : '刷新并核对'}
            </Btn>
          )}
          {!opCollision && (
            <Btn
              primary
              disabled={busy || (!hasFrozenMatch && totalSelectedCount === 0)}
              onClick={() => void handleCommit()}
            >
              {saving ? '提交中…' : `确认采纳所选（${totalSelectedCount}）`}
            </Btn>
          )}
        </div>
      </div>
    </Modal>
  );
}
