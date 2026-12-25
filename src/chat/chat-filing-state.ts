import type {ChatCustomer, ChatThread} from '../chat-types.ts';
import type {
  CrmFilingConflictCandidate,
  CrmFilingEvidenceExcerpt,
  CrmFilingEvidenceRef,
  CrmFilingItemResult,
} from '../crm-domain.ts';
import type {CrmExtractionJob} from '../shared/crm-client.ts';

export type ChatFilingBannerState = 'unfiled' | 'processing' | 'filed' | 'conflict';

export interface ThreadFilingRuntime {
  threadId: string;
  phase: 'idle' | 'processing' | 'done' | 'error';
  requestSeq: number;
  lastResult: CrmFilingItemResult | null;
  lastError: string;
}

export type ThreadFilingStore = Record<string, ThreadFilingRuntime>;

export interface ChatFilingViewModel {
  visible: boolean;
  state: ChatFilingBannerState;
  label: string;
  detail: string;
  extractedCount: number;
  conflictCount: number;
  conflictCandidates: CrmFilingConflictCandidate[];
  evidenceRefs: CrmFilingEvidenceRef[];
  evidenceExcerpts: CrmFilingEvidenceExcerpt[];
  updatedFields: string[];
  protectedFields: string[];
  errorMessage: string;
  actions: {
    canOneClickFile: boolean;
    canLinkExisting: boolean;
    canResolveConflict: boolean;
    canViewEvidence: boolean;
    canReanalyze: boolean;
    canEdit: boolean;
  };
}

export const EMPTY_THREAD_FILING_RUNTIME: Readonly<ThreadFilingRuntime> = Object.freeze({
  threadId: '',
  phase: 'idle',
  requestSeq: 0,
  lastResult: null,
  lastError: '',
});

export function getThreadFilingRuntime(
  store: ThreadFilingStore,
  threadId: string | null | undefined,
): ThreadFilingRuntime {
  if (!threadId) return EMPTY_THREAD_FILING_RUNTIME;
  return store[threadId] ?? {...EMPTY_THREAD_FILING_RUNTIME, threadId};
}

export function startThreadFiling(
  store: ThreadFilingStore,
  threadId: string,
): {store: ThreadFilingStore; requestSeq: number} {
  const prev = store[threadId] ?? {...EMPTY_THREAD_FILING_RUNTIME, threadId};
  const requestSeq = prev.requestSeq + 1;
  return {
    requestSeq,
    store: {
      ...store,
      [threadId]: {
        ...prev,
        threadId,
        phase: 'processing',
        requestSeq,
        lastError: '',
      },
    },
  };
}

export function finishThreadFilingSuccess(
  store: ThreadFilingStore,
  params: {threadId: string; requestSeq: number; result: CrmFilingItemResult},
): ThreadFilingStore {
  const {threadId, requestSeq, result} = params;
  const prev = store[threadId];
  if (!prev || prev.requestSeq !== requestSeq) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      phase: 'done',
      lastResult: result,
      lastError: '',
    },
  };
}

export function finishThreadFilingError(
  store: ThreadFilingStore,
  params: {threadId: string; requestSeq: number; error: string},
): ThreadFilingStore {
  const {threadId, requestSeq, error} = params;
  const prev = store[threadId];
  if (!prev || prev.requestSeq !== requestSeq) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      phase: 'error',
      lastError: error,
    },
  };
}

export function clearThreadFilingConflict(
  store: ThreadFilingStore,
  threadId: string,
): ThreadFilingStore {
  const prev = store[threadId];
  if (!prev) return store;
  const nextResult = prev.lastResult?.status === 'needs_review' ? null : prev.lastResult;
  if (nextResult === prev.lastResult && !prev.lastError) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      lastResult: nextResult,
      lastError: '',
    },
  };
}

export function shouldApplyThreadFilingOutcome(params: {
  mounted: boolean;
  threadId: string;
  requestSeq: number;
  store: ThreadFilingStore;
}): boolean {
  if (!params.mounted) return false;
  const current = params.store[params.threadId];
  return Boolean(current && current.requestSeq === params.requestSeq);
}

export function countExtractedFilingItems(input: {
  pendingSuggestionCount?: number;
  profileHintCount?: number;
  hasStageHint?: boolean;
  hasFollowupDraft?: boolean;
  lastResult?: CrmFilingItemResult | null;
  latestJob?: CrmExtractionJob | null;
}): number {
  const fromReview =
    (input.pendingSuggestionCount ?? 0) +
    (input.profileHintCount ?? 0) +
    (input.hasStageHint ? 1 : 0) +
    (input.hasFollowupDraft ? 1 : 0);
  if (fromReview > 0) return fromReview;

  const job = input.latestJob;
  if (job) {
    const profileCount = Object.values(job.profileHints ?? {}).filter(
      v => typeof v === 'string' && v.trim().length > 0,
    ).length;
    const fromJob =
      profileCount +
      (job.stageHint ? 1 : 0) +
      (job.followupDraft?.summary?.trim() ? 1 : 0);
    if (fromJob > 0) return fromJob;
  }

  const res = input.lastResult;
  if (res) {
    return res.updatedFields.length + res.addedTagIds.length;
  }
  return 0;
}

export function deriveChatFilingViewModel(params: {
  thread: Pick<ChatThread, 'id' | 'isGroup' | 'customerId' | 'customerCandidates'> | null;
  clientMode: boolean;
  readOnlyShare?: boolean;
  runtime?: ThreadFilingRuntime | null;
  extracting?: boolean;
  candidates?: readonly ChatCustomer[];
  extractedCount?: number;
  latestJob?: CrmExtractionJob | null;
}): ChatFilingViewModel {
  const {
    thread,
    clientMode,
    readOnlyShare = false,
    runtime = null,
    extracting = false,
    candidates,
    extractedCount = 0,
    latestJob = null,
  } = params;

  const hidden: ChatFilingViewModel = {
    visible: false,
    state: 'unfiled',
    label: '',
    detail: '',
    extractedCount: 0,
    conflictCount: 0,
    conflictCandidates: [],
    evidenceRefs: [],
    evidenceExcerpts: [],
    updatedFields: [],
    protectedFields: [],
    errorMessage: '',
    actions: {
      canOneClickFile: false,
      canLinkExisting: false,
      canResolveConflict: false,
      canViewEvidence: false,
      canReanalyze: false,
      canEdit: false,
    },
  };

  if (!thread || thread.isGroup || clientMode || readOnlyShare) {
    return hidden;
  }

  const scopedRuntime = runtime && runtime.threadId === thread.id ? runtime : null;
  const lastResult = scopedRuntime?.lastResult ?? null;
  const errorMessage = scopedRuntime?.phase === 'error' ? scopedRuntime.lastError : '';

  const evidenceRefs: CrmFilingEvidenceRef[] =
    latestJob?.followupDraft?.evidenceRefs?.length
      ? latestJob.followupDraft.evidenceRefs
      : lastResult?.evidenceRefs ?? [];
  const evidenceExcerpts: CrmFilingEvidenceExcerpt[] =
    latestJob?.followupDraft?.evidenceExcerpts?.length
      ? latestJob.followupDraft.evidenceExcerpts
      : lastResult?.evidenceExcerpts ?? [];

  if (scopedRuntime?.phase === 'processing' || extracting) {
    return {
      visible: true,
      state: 'processing',
      label: '自动处理中',
      detail: '正在整理当前单聊，切换会话不丢失',
      extractedCount,
      conflictCount: 0,
      conflictCandidates: [],
      evidenceRefs,
      evidenceExcerpts,
      updatedFields: lastResult?.updatedFields ?? [],
      protectedFields: lastResult?.protectedFields ?? [],
      errorMessage: '',
      actions: {
        canOneClickFile: false,
        canLinkExisting: false,
        canResolveConflict: false,
        canViewEvidence: false,
        canReanalyze: false,
        canEdit: false,
      },
    };
  }

  if (thread.customerId) {
    const count = Math.max(0, extractedCount);
    const statusSuffix =
      lastResult && lastResult.customerId === thread.customerId && lastResult.statusLabel
        ? lastResult.statusLabel
        : '';
    const label = count > 0 ? `已建档 · ${count} 项` : '已建档';
    const detail =
      count > 0
        ? `已提取 ${count} 项客户信息`
        : statusSuffix
          ? `最新结果：${statusSuffix}`
          : '已关联当前单聊';
    return {
      visible: true,
      state: 'filed',
      label,
      detail,
      extractedCount: count,
      conflictCount: 0,
      conflictCandidates: [],
      evidenceRefs,
      evidenceExcerpts,
      updatedFields: lastResult?.updatedFields ?? [],
      protectedFields: lastResult?.protectedFields ?? [],
      errorMessage,
      actions: {
        canOneClickFile: false,
        canLinkExisting: false,
        canResolveConflict: false,
        canViewEvidence: true,
        canReanalyze: true,
        canEdit: true,
      },
    };
  }

  const effectiveCandidates = candidates ?? thread.customerCandidates ?? [];
  const conflictFromResult =
    lastResult?.status === 'needs_review' && lastResult.conflictCandidates.length > 0
      ? lastResult.conflictCandidates
      : [];
  const conflictCandidates: CrmFilingConflictCandidate[] =
    conflictFromResult.length > 0
      ? conflictFromResult
      : effectiveCandidates.length > 1
        ? effectiveCandidates.map(c => ({
            id: c.id,
            name: c.name,
            phone: c.phone,
            contact: c.contact,
            matchReason: 'phone',
          }))
        : [];

  if (conflictCandidates.length > 0) {
    return {
      visible: true,
      state: 'conflict',
      label: `存在身份冲突（${conflictCandidates.length} 位）`,
      detail: '匹配到多位已有客户，已停止自动合并',
      extractedCount: 0,
      conflictCount: conflictCandidates.length,
      conflictCandidates,
      evidenceRefs,
      evidenceExcerpts,
      updatedFields: [],
      protectedFields: [],
      errorMessage,
      actions: {
        canOneClickFile: false,
        canLinkExisting: false,
        canResolveConflict: true,
        canViewEvidence: evidenceExcerpts.length > 0,
        canReanalyze: false,
        canEdit: false,
      },
    };
  }

  return {
    visible: true,
    state: 'unfiled',
    label: '未建档',
    detail: lastResult?.reason || '仅针对当前单聊建档或关联',
    extractedCount: 0,
    conflictCount: 0,
    conflictCandidates: [],
    evidenceRefs,
    evidenceExcerpts,
    updatedFields: [],
    protectedFields: [],
    errorMessage,
    actions: {
      canOneClickFile: true,
      canLinkExisting: true,
      canResolveConflict: false,
      canViewEvidence: false,
      canReanalyze: false,
      canEdit: false,
    },
  };
}
