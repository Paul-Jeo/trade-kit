import type {
  BotChatSuggestInput,
  BotChatSuggestResult,
} from '../bot-desktop-bridge.ts';
import type {
  ChatSuggestCommitRequest,
  ChatSuggestPrepareResponse,
  ChatSuggestRequest,
  ChatSuggestionRecord,
} from '../chat-types.ts';
import {botDesktopClient} from '../shared/bot-desktop-client.ts';
import {BOTS_SESSION_RESET_EVENTS, generateBotOperationId} from '../shared/bots-request.ts';
import {CURRENT_COMPANY_CHANGED_EVENT} from '../shared/current-company.ts';
import {readableError} from '../shared/ui-errors.ts';
import {
  ChatApiError,
  commitChatSuggestions,
  commitSuggestionWrite,
  isAbortError,
  prepareChatSuggestions,
  type GenerateSuggestionsOptions,
} from './chat-client.ts';
import {
  MAX_SUGGESTION_INTENT_CODE_POINTS,
  cancelSuggestionGeneration,
  cancelSuggestionGenerationForVersion,
  dismissSuggestionSnapshot,
  finishSuggestionGenerationError,
  finishSuggestionGenerationSuccess,
  getSuggestionDraft,
  restoreSuggestionSnapshot,
  startSuggestionGeneration,
  updateSuggestionIntent,
  type SuggestionDraftStore,
  type SuggestionGenerateOptions,
} from './chat-right-panel-state.ts';
import {countCodePoints, type ChatForeignLanguage} from './chat-utils.ts';

export type ChatBotInputMode = 'suggest' | 'chat';

export interface ChatSuggestStoreSnapshot {
  sessionScopeKey: string;
  drafts: SuggestionDraftStore;
  modeByScope: Record<string, ChatBotInputMode>;
}

export interface ChatSuggestStoreDeps {
  hasChatSuggestSupport: () => boolean;
  prepareChatSuggestions: (
    input: ChatSuggestRequest,
    options?: GenerateSuggestionsOptions,
  ) => Promise<ChatSuggestPrepareResponse>;
  runChatSuggest: (input: BotChatSuggestInput) => Promise<BotChatSuggestResult>;
  cancelChatSuggest: (runId: string) => Promise<{ok: boolean; cancelled: boolean}>;
  commitChatSuggestions: (
    input: ChatSuggestCommitRequest,
    options?: GenerateSuggestionsOptions,
  ) => Promise<ChatSuggestionRecord>;
  commitSuggestionWrite: (suggestion: ChatSuggestionRecord, scopeKey?: string) => void;
  generateOperationId: (prefix?: string) => string;
}

export interface StartSuggestGenerationParams {
  sessionScopeKey: string;
  chatWriteScopeKey?: string;
  threadId: string;
  customerId: string | null;
  companyId?: string;
  targetLang?: ChatForeignLanguage;
  options?: SuggestionGenerateOptions;
  onNotify?: (msg: {text: string; kind: 'info' | 'success' | 'error'}) => void;
  onBindingConflict?: (threadId: string) => void;
}

interface ActiveSuggestRun {
  threadId: string;
  customerId: string | null;
  companyId: string;
  requestVersion: number;
  controller: AbortController;
  runId: string | null;
  sessionScopeKey: string;
  sessionEpoch: number;
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

const DEFAULT_DEPS: ChatSuggestStoreDeps = {
  hasChatSuggestSupport: () => botDesktopClient.hasChatSuggestSupport(),
  prepareChatSuggestions,
  runChatSuggest: input => botDesktopClient.runChatSuggest(input),
  cancelChatSuggest: runId => botDesktopClient.cancelChatSuggest(runId),
  commitChatSuggestions,
  commitSuggestionWrite,
  generateOperationId: prefix => generateBotOperationId(prefix),
};

export function createChatSuggestStore(overrides: Partial<ChatSuggestStoreDeps> = {}) {
  const deps: ChatSuggestStoreDeps = {...DEFAULT_DEPS, ...overrides};
  const listeners = new Set<() => void>();
  const activeRuns = new Map<string, ActiveSuggestRun>();
  let sessionEpoch = 0;
  let snapshot: ChatSuggestStoreSnapshot = {
    sessionScopeKey: '',
    drafts: {},
    modeByScope: {},
  };

  function publish(next: ChatSuggestStoreSnapshot) {
    if (next === snapshot) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function updateDrafts(updater: (prev: SuggestionDraftStore) => SuggestionDraftStore) {
    const nextDrafts = updater(snapshot.drafts);
    if (nextDrafts === snapshot.drafts) return;
    publish({...snapshot, drafts: nextDrafts});
  }

  function abortRunEntry(entry: ActiveSuggestRun) {
    if (activeRuns.get(entry.threadId) === entry) {
      activeRuns.delete(entry.threadId);
    }
    if (!entry.controller.signal.aborted) {
      entry.controller.abort();
    }
  }

  function abortAllRuns() {
    const runs = [...activeRuns.values()];
    activeRuns.clear();
    for (const entry of runs) {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
    }
  }

  function reset(nextSessionScopeKey = '') {
    sessionEpoch += 1;
    abortAllRuns();
    if (
      snapshot.sessionScopeKey === nextSessionScopeKey &&
      Object.keys(snapshot.drafts).length === 0 &&
      Object.keys(snapshot.modeByScope).length === 0
    ) {
      return;
    }
    publish({
      sessionScopeKey: nextSessionScopeKey,
      drafts: {},
      modeByScope: {},
    });
  }

  function syncSession(nextSessionScopeKey: string) {
    if (!nextSessionScopeKey) {
      reset('');
      return;
    }
    if (snapshot.sessionScopeKey === nextSessionScopeKey) return;
    reset(nextSessionScopeKey);
  }

  function updateIntent(threadId: string, intent: string) {
    updateDrafts(prev => updateSuggestionIntent(prev, threadId, intent));
  }

  function restoreSnapshot(threadId: string) {
    updateDrafts(prev => restoreSuggestionSnapshot(prev, threadId));
  }

  function dismissSnapshot(threadId: string) {
    updateDrafts(prev => dismissSuggestionSnapshot(prev, threadId));
  }

  function getMode(storageScopeKey: string, expectedSessionScopeKey?: string): ChatBotInputMode {
    if (
      expectedSessionScopeKey !== undefined &&
      snapshot.sessionScopeKey !== expectedSessionScopeKey
    ) {
      return 'suggest';
    }
    return snapshot.modeByScope[storageScopeKey] ?? 'suggest';
  }

  function setMode(
    storageScopeKey: string,
    mode: ChatBotInputMode,
    sessionScopeKey?: string,
  ) {
    if (sessionScopeKey !== undefined) {
      syncSession(sessionScopeKey);
    }
    if ((snapshot.modeByScope[storageScopeKey] ?? 'suggest') === mode) return;
    publish({
      ...snapshot,
      modeByScope: {
        ...snapshot.modeByScope,
        [storageScopeKey]: mode,
      },
    });
  }

  function cancelThread(threadId: string) {
    const existing = activeRuns.get(threadId);
    if (existing) {
      abortRunEntry(existing);
    }
    updateDrafts(prev => cancelSuggestionGeneration(prev, threadId));
  }

  function invalidateThreadIfBindingChanged(
    threadId: string,
    currentCustomerId: string | null,
    currentCompanyId?: string,
  ) {
    const existing = activeRuns.get(threadId);
    if (!existing) return;
    const customerChanged = existing.customerId !== currentCustomerId;
    const companyChanged =
      currentCompanyId !== undefined && existing.companyId !== currentCompanyId;
    if (!customerChanged && !companyChanged) return;
    abortRunEntry(existing);
    updateDrafts(prev =>
      cancelSuggestionGenerationForVersion(prev, threadId, existing.requestVersion),
    );
  }

  async function startGeneration(
    params: StartSuggestGenerationParams,
  ): Promise<ChatSuggestionRecord | null> {
    const {
      sessionScopeKey,
      chatWriteScopeKey = sessionScopeKey,
      threadId,
      customerId,
      companyId = '',
      targetLang,
      options = {},
      onNotify,
      onBindingConflict,
    } = params;
    if (!sessionScopeKey || !threadId) return null;
    syncSession(sessionScopeKey);

    const currentDraft = getSuggestionDraft(snapshot.drafts, threadId);
    if (currentDraft.generating) return null;

    const hasIntentOverride = options.intentOverride !== undefined;
    const submittedIntent = hasIntentOverride ? options.intentOverride! : currentDraft.intent;
    if (countCodePoints(submittedIntent) > MAX_SUGGESTION_INTENT_CODE_POINTS) return null;

    const deepMode = Boolean(options.deepMode);
    const forceTakeover = Boolean(options.forceTakeover);
    const prevRun = activeRuns.get(threadId);
    if (prevRun) abortRunEntry(prevRun);

    const controller = new AbortController();
    let requestVersion = 0;
    updateDrafts(prev => {
      const started = startSuggestionGeneration(prev, threadId, {
        deepMode,
        forceTakeover,
        ...(hasIntentOverride ? {intentOverride: submittedIntent} : {}),
      });
      requestVersion = started.requestVersion;
      return started.store;
    });

    const runSessionEpoch = sessionEpoch;
    const activeRun: ActiveSuggestRun = {
      threadId,
      customerId,
      companyId,
      requestVersion,
      controller,
      runId: null,
      sessionScopeKey,
      sessionEpoch: runSessionEpoch,
    };
    activeRuns.set(threadId, activeRun);

    const isSameSession = () =>
      runSessionEpoch === sessionEpoch && snapshot.sessionScopeKey === sessionScopeKey;
    const isStillCurrent = () =>
      !controller.signal.aborted &&
      isSameSession() &&
      snapshot.drafts[threadId]?.activeRequestVersion === requestVersion;

    try {
      if (!deps.hasChatSuggestSupport()) {
        throw new Error('请在 Vela 桌面端配置并使用 Codex / Antigravity / Claude 等智能体模型生成回复建议。');
      }
      const prep = await deps.prepareChatSuggestions(
        {
          threadId,
          userIntent: submittedIntent,
          ...(targetLang ? {targetLang} : {}),
          ...(companyId ? {companyId} : {}),
          ...(deepMode ? {deepMode: true} : {}),
          ...(forceTakeover ? {forceTakeover: true} : {}),
        },
        {signal: controller.signal, scopeKey: chatWriteScopeKey},
      );
      if (!isStillCurrent()) {
        if (isSameSession()) {
          updateDrafts(prev => cancelSuggestionGenerationForVersion(prev, threadId, requestVersion));
        }
        return null;
      }

      let suggestion: ChatSuggestionRecord;
      if (prep.blocked) {
        suggestion = prep.suggestion;
      } else {
        const runId = deps.generateOperationId('copilot');
        activeRun.runId = runId;
        const onAbort = () => {
          void deps.cancelChatSuggest(runId).catch(() => {});
        };
        controller.signal.addEventListener('abort', onAbort, {once: true});
        let runResult: BotChatSuggestResult;
        try {
          runResult = await deps.runChatSuggest({
            runId,
            provider: options.provider,
            model: options.model,
            accountId: options.accountId,
            effort: options.effort,
            thinkingEnabled: options.thinkingEnabled,
            systemPrompt: prep.prepared.systemPrompt,
            userPayload: prep.prepared.userPayload,
            schema: prep.prepared.schema,
            timeoutMs: deepMode ? 120_000 : 90_000,
          });
        } finally {
          controller.signal.removeEventListener('abort', onAbort);
        }
        if (controller.signal.aborted || runResult.cancelled) {
          throw createAbortError();
        }
        if (!runResult.ok) {
          throw new Error(runResult.error || '回复建议生成失败，请检查模型和账号配置后重试。');
        }
        if (runResult.switchedAccountNotice && isSameSession()) {
          onNotify?.({text: runResult.switchedAccountNotice, kind: 'info'});
        }
        suggestion = await deps.commitChatSuggestions(
          {
            threadId: prep.prepared.threadId,
            waAccountId: prep.prepared.waAccountId,
            customerId: prep.prepared.customerId,
            targetLang: prep.prepared.targetLang,
            userIntent: prep.prepared.userIntent,
            companyId: prep.prepared.companyId,
            kbRevision: prep.prepared.kbRevision,
            deepMode: prep.prepared.deepMode,
            forceTakeover: prep.prepared.forceTakeover,
            triggerMessage: prep.prepared.triggerMessage,
            provider: runResult.provider,
            model: runResult.model || undefined,
            latencyMs: runResult.latencyMs,
            usage: runResult.usage,
            prefixMode: prep.prepared.prefixMode,
            rulesTruncated: prep.prepared.rulesTruncated,
            shortened: prep.prepared.shortened,
            defaultCardId: prep.prepared.defaultCardId,
            defaultCardTitle: prep.prepared.defaultCardTitle,
            rawReply: runResult.rawReply,
          },
          {signal: controller.signal, scopeKey: chatWriteScopeKey},
        );
      }

      if (!isStillCurrent()) {
        if (isSameSession()) {
          updateDrafts(prev => cancelSuggestionGenerationForVersion(prev, threadId, requestVersion));
        }
        return null;
      }

      deps.commitSuggestionWrite(suggestion, chatWriteScopeKey);
      updateDrafts(prev =>
        finishSuggestionGenerationSuccess(prev, {
          threadId,
          requestVersion,
          suggestion,
        }),
      );
      return suggestion;
    } catch (error) {
      if (!isSameSession()) return null;
      if (controller.signal.aborted || isAbortError(error) || !isStillCurrent()) {
        updateDrafts(prev => cancelSuggestionGenerationForVersion(prev, threadId, requestVersion));
        return null;
      }
      const status = error instanceof ChatApiError ? error.status : null;
      const message = readableError(
        error instanceof Error ? error.message : '',
        '生成回复建议失败，请稍后重试。',
      );
      updateDrafts(prev =>
        finishSuggestionGenerationError(prev, {
          threadId,
          requestVersion,
          error: message,
          errorStatus: status,
        }),
      );
      if (status === 409) {
        onBindingConflict?.(threadId);
      }
      return null;
    } finally {
      if (activeRuns.get(threadId) === activeRun) {
        activeRuns.delete(threadId);
      }
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    hasActiveRun: (threadId: string) => activeRuns.has(threadId),
    activeRunCount: () => activeRuns.size,
    syncSession,
    reset,
    updateIntent,
    restoreSnapshot,
    dismissSnapshot,
    getMode,
    setMode,
    startGeneration,
    cancelThread,
    invalidateThreadIfBindingChanged,
  };
}

export const CHAT_SUGGEST_RESET_EVENTS = [
  ...BOTS_SESSION_RESET_EVENTS,
  CURRENT_COMPANY_CHANGED_EVENT,
] as const;

export const chatSuggestStore = createChatSuggestStore();

export function bindChatSuggestResetEvents(
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  store: Pick<ReturnType<typeof createChatSuggestStore>, 'reset'> = chatSuggestStore,
): () => void {
  const onReset = () => store.reset();
  for (const eventName of CHAT_SUGGEST_RESET_EVENTS) {
    target.addEventListener(eventName, onReset);
  }
  return () => {
    for (const eventName of CHAT_SUGGEST_RESET_EVENTS) {
      target.removeEventListener(eventName, onReset);
    }
  };
}

if (typeof window !== 'undefined') {
  bindChatSuggestResetEvents(window, chatSuggestStore);
}
