import type {ChatMessage, ChatThread, ChatTranslateResponse} from '../chat-types.ts';
import {
  normalizeChatLangCode,
  type ChatForeignLanguage,
} from './chat-utils.ts';

export interface DraftTranslationResult {
  translatedText: string;
  backTranslation: string;
  targetLang: ChatForeignLanguage;
  sourceLang: string;
  provider: ChatTranslateResponse['provider'];
  cached: boolean;
}

export interface ThreadDraftState {
  text: string;
  targetLang: ChatForeignLanguage | null;
  version: number;
  translating: boolean;
  activeRequestVersion: number | null;
  activeRequestTargetLang: ChatForeignLanguage | null;
  result: DraftTranslationResult | null;
  error: string;
}

export type DraftStore = Record<string, ThreadDraftState>;

export interface MessageTranslateStatus {
  loading: boolean;
  error: string;
  requestVersion: number;
  targetLang: string;
  force: boolean;
}

export type MessageTranslationMap = Record<string, MessageTranslateStatus>;

export interface CopyActionToken {
  threadId: string;
  draftVersion: number;
  targetLang: ChatForeignLanguage;
  translatedText: string;
  copySeq: number;
}

export const EMPTY_THREAD_DRAFT: Readonly<ThreadDraftState> = Object.freeze({
  text: '',
  targetLang: null,
  version: 0,
  translating: false,
  activeRequestVersion: null,
  activeRequestTargetLang: null,
  result: null,
  error: '',
});

export function getThreadDraft(store: DraftStore, threadId: string | null): ThreadDraftState {
  if (!threadId) return EMPTY_THREAD_DRAFT;
  return store[threadId] ?? EMPTY_THREAD_DRAFT;
}

export function resolveEffectiveThread(
  selectedThreadId: string | null,
  activeThreadDetail: ChatThread | null,
  threads: readonly ChatThread[],
): ChatThread | null {
  if (!selectedThreadId) return null;
  if (activeThreadDetail?.id === selectedThreadId) return activeThreadDetail;
  return threads.find(item => item.id === selectedThreadId) ?? null;
}

export function isPendingBarCollapsed(
  pendingCount: number,
  pendingCollapsed: boolean,
): boolean {
  return pendingCount > 1 && pendingCollapsed;
}

export function effectiveDraftTargetLang(
  draft: Pick<ThreadDraftState, 'targetLang'>,
  defaultTargetLang: ChatForeignLanguage,
): ChatForeignLanguage {
  return draft.targetLang ?? defaultTargetLang;
}

export function visibleDraftResult(
  draft: Pick<ThreadDraftState, 'result'>,
  effectiveTargetLang: ChatForeignLanguage,
): DraftTranslationResult | null {
  if (!draft.result) return null;
  return draft.result.targetLang === effectiveTargetLang ? draft.result : null;
}

export function updateDraftText(
  store: DraftStore,
  threadId: string,
  text: string,
): DraftStore {
  const prev = store[threadId] ?? EMPTY_THREAD_DRAFT;
  if (prev.text === text && !prev.result && !prev.error && !prev.translating) {
    return store;
  }
  return {
    ...store,
    [threadId]: {
      ...prev,
      text,
      version: prev.version + 1,
      translating: false,
      activeRequestVersion: null,
      activeRequestTargetLang: null,
      result: null,
      error: '',
    },
  };
}

export function updateDraftTargetLang(
  store: DraftStore,
  threadId: string,
  targetLang: ChatForeignLanguage,
): DraftStore {
  const prev = store[threadId] ?? EMPTY_THREAD_DRAFT;
  if (prev.targetLang === targetLang && !prev.result && !prev.error && !prev.translating) {
    return store;
  }
  return {
    ...store,
    [threadId]: {
      ...prev,
      targetLang,
      version: prev.version + 1,
      translating: false,
      activeRequestVersion: null,
      activeRequestTargetLang: null,
      result: null,
      error: '',
    },
  };
}

export function reconcileDraftDefaultTargetLang(
  store: DraftStore,
  threadId: string,
  nextDefaultTargetLang: ChatForeignLanguage,
): {store: DraftStore; invalidated: boolean} {
  const prev = store[threadId];
  if (!prev || prev.targetLang !== null) {
    return {store, invalidated: false};
  }
  const staleInFlight =
    prev.translating &&
    prev.activeRequestTargetLang !== null &&
    prev.activeRequestTargetLang !== nextDefaultTargetLang;
  const staleResult =
    prev.result !== null && prev.result.targetLang !== nextDefaultTargetLang;
  if (!staleInFlight && !staleResult) {
    return {store, invalidated: false};
  }
  return {
    invalidated: true,
    store: {
      ...store,
      [threadId]: {
        ...prev,
        version: prev.version + 1,
        translating: false,
        activeRequestVersion: null,
        activeRequestTargetLang: null,
        result: null,
        error: '',
      },
    },
  };
}

export function clearDraftText(store: DraftStore, threadId: string): DraftStore {
  const prev = store[threadId];
  if (!prev) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      text: '',
      version: prev.version + 1,
      translating: false,
      activeRequestVersion: null,
      activeRequestTargetLang: null,
      result: null,
      error: '',
    },
  };
}

export function startDraftTranslation(
  store: DraftStore,
  threadId: string,
  targetLang: ChatForeignLanguage,
): {store: DraftStore; requestVersion: number} {
  const prev = store[threadId] ?? EMPTY_THREAD_DRAFT;
  const requestVersion = prev.version + 1;
  return {
    requestVersion,
    store: {
      ...store,
      [threadId]: {
        ...prev,
        version: requestVersion,
        translating: true,
        activeRequestVersion: requestVersion,
        activeRequestTargetLang: targetLang,
        error: '',
      },
    },
  };
}

export function cancelDraftTranslation(
  store: DraftStore,
  threadId: string | null,
): DraftStore {
  if (!threadId) return store;
  const prev = store[threadId];
  if (!prev || (!prev.translating && prev.activeRequestVersion === null)) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      version: prev.version + 1,
      translating: false,
      activeRequestVersion: null,
      activeRequestTargetLang: null,
    },
  };
}

export function applyDraftTranslationResult(
  store: DraftStore,
  params: {
    threadId: string;
    activeThreadId: string | null;
    requestVersion: number;
    targetLang: ChatForeignLanguage;
    effectiveTargetLang: ChatForeignLanguage;
    response: ChatTranslateResponse;
  },
): DraftStore {
  const {threadId, activeThreadId, requestVersion, targetLang, effectiveTargetLang, response} = params;
  if (threadId !== activeThreadId || targetLang !== effectiveTargetLang) return store;
  const prev = store[threadId];
  if (
    !prev ||
    prev.version !== requestVersion ||
    prev.activeRequestVersion !== requestVersion ||
    prev.activeRequestTargetLang !== targetLang
  ) {
    return store;
  }
  return {
    ...store,
    [threadId]: {
      ...prev,
      translating: false,
      activeRequestVersion: null,
      activeRequestTargetLang: null,
      error: '',
      result: {
        translatedText: response.translatedText,
        backTranslation: response.backTranslation?.trim() ?? '',
        targetLang,
        sourceLang: response.sourceLang,
        provider: response.provider,
        cached: response.cached,
      },
    },
  };
}

export function applyDraftTranslationError(
  store: DraftStore,
  params: {
    threadId: string;
    activeThreadId: string | null;
    requestVersion: number;
    targetLang: ChatForeignLanguage;
    effectiveTargetLang: ChatForeignLanguage;
    error: string;
  },
): DraftStore {
  const {threadId, activeThreadId, requestVersion, targetLang, effectiveTargetLang, error} = params;
  if (threadId !== activeThreadId || targetLang !== effectiveTargetLang) return store;
  const prev = store[threadId];
  if (
    !prev ||
    prev.version !== requestVersion ||
    prev.activeRequestVersion !== requestVersion ||
    prev.activeRequestTargetLang !== targetLang
  ) {
    return store;
  }
  return {
    ...store,
    [threadId]: {
      ...prev,
      translating: false,
      activeRequestVersion: null,
      activeRequestTargetLang: null,
      error,
    },
  };
}

export function shouldApplyCopyOutcome(
  token: CopyActionToken,
  current: {
    mounted: boolean;
    threadId: string;
    draftVersion: number;
    targetLang: ChatForeignLanguage;
    translatedText: string;
    latestCopySeq: number;
  },
): boolean {
  return (
    current.mounted &&
    token.copySeq === current.latestCopySeq &&
    token.threadId === current.threadId &&
    token.draftVersion === current.draftVersion &&
    token.targetLang === current.targetLang &&
    token.translatedText === current.translatedText
  );
}

export function startMessageTranslation(
  map: MessageTranslationMap,
  messageId: string,
  options: {targetLang: string; force: boolean},
): {map: MessageTranslationMap; requestVersion: number} {
  const prev = map[messageId];
  const requestVersion = (prev?.requestVersion ?? 0) + 1;
  return {
    requestVersion,
    map: {
      ...map,
      [messageId]: {
        loading: true,
        error: '',
        requestVersion,
        targetLang: options.targetLang,
        force: options.force,
      },
    },
  };
}

export function finishMessageTranslationSuccess(
  map: MessageTranslationMap,
  messageId: string,
  requestVersion: number,
): MessageTranslationMap {
  const prev = map[messageId];
  if (!prev || prev.requestVersion !== requestVersion) return map;
  const next = {...map};
  delete next[messageId];
  return next;
}

export function finishMessageTranslationError(
  map: MessageTranslationMap,
  messageId: string,
  requestVersion: number,
  error: string,
): MessageTranslationMap {
  const prev = map[messageId];
  if (!prev || prev.requestVersion !== requestVersion) return map;
  return {
    ...map,
    [messageId]: {
      ...prev,
      loading: false,
      error,
    },
  };
}

export function shouldApplyMessageTranslation({
  requestEpoch,
  currentEpoch,
  requestThreadId,
  currentThreadId,
  requestVersion,
  currentVersion,
  aborted,
}: {
  requestEpoch: number;
  currentEpoch: number;
  requestThreadId: string;
  currentThreadId: string | null;
  requestVersion: number;
  currentVersion: number | undefined;
  aborted: boolean;
}): boolean {
  return (
    !aborted &&
    requestEpoch === currentEpoch &&
    requestThreadId === currentThreadId &&
    currentVersion === requestVersion
  );
}

export function applyMessageTranslationToList(
  messages: readonly ChatMessage[],
  messageId: string,
  response: Pick<ChatTranslateResponse, 'translatedText' | 'targetLang'>,
): ChatMessage[] {
  let changed = false;
  const next = messages.map(msg => {
    if (msg.id !== messageId) return msg;
    changed = true;
    return {
      ...msg,
      translatedText: response.translatedText,
      translatedLang: response.targetLang,
    };
  });
  return changed ? next : [...messages];
}

function isDetectedForeignLang(sourceLang: string | null | undefined): string {
  const code = normalizeChatLangCode(sourceLang);
  if (!code || code === 'zh' || code === 'auto' || code === 'und') return '';
  return code;
}

export function applyDetectedLangToThread(
  thread: ChatThread,
  sourceLang: string | null | undefined,
): ChatThread {
  if (thread.detectedLang.trim()) return thread;
  const detected = isDetectedForeignLang(sourceLang);
  if (!detected) return thread;
  return {...thread, detectedLang: detected};
}

export function applyDetectedLangToThreads(
  threads: readonly ChatThread[],
  threadId: string,
  sourceLang: string | null | undefined,
): ChatThread[] {
  const detected = isDetectedForeignLang(sourceLang);
  if (!detected) return [...threads];
  let changed = false;
  const next = threads.map(thread => {
    if (thread.id !== threadId) return thread;
    const updated = applyDetectedLangToThread(thread, detected);
    if (updated !== thread) changed = true;
    return updated;
  });
  return changed ? next : [...threads];
}
