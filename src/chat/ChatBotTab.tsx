import {useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent} from 'react';
import {
  ArrowUp,
  CaretDown,
  CaretUp,
  LinkBreak,
  LinkSimple,
  Stop,
} from '@phosphor-icons/react';
import type {DesktopActiveChat} from '../chat-desktop-bridge';
import type {
  ChatPlatform,
  ChatSuggestionRecord,
  ChatSuggestionRevision,
  ChatThread,
} from '../chat-types';
import {BotMarkdown} from '../shared/BotMarkdown';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {useGlobalBot} from '../shared/GlobalBotContext';
import {GLOBAL_BOT_OFFLINE_COPY, resolveEffectiveScopedModel} from '../shared/global-bot-state';
import {
  ProviderModelPicker,
  pickActiveAccount,
} from '../shared/ProviderModelPicker';
import {Btn, isImeComposing} from '../shared/ui';
import {ChatBotTimeline} from './ChatBotTimeline';
import {ChatFilingStatusBar} from './ChatFilingStatusBar';
import {ChatQuickRepliesPopover} from './ChatQuickRepliesPopover';
import type {ChatFilingViewModel} from './chat-filing-state';
import type {ChatQuickReply, ChatWorkbenchPrefs} from './chat-prefs';
import {
  buildBotTimelineItems,
  buildRevisionQuoteFromCard,
  formatTimelineClock,
  lineUsageKey,
  optionGroupKey,
  resolveActiveRevisionQuote,
  resolveLatestSuggestionId,
  resolveRevisionDisplayNumber,
  toApiRevisionTarget,
  type ReplyCardInlineFailure,
  type RevisionQuoteTarget,
  type UsedReplyLinesMap,
} from './chat-reply-cards-state';
import {
  MAX_SUGGESTION_INTENT_CODE_POINTS,
  suggestionGeneratingLabel,
  type SuggestionDraftState,
  type SuggestionGenerateOptions,
} from './chat-right-panel-state';
import {
  countCodePoints,
  threadDisplayTitle,
  type ChatForeignLanguage,
} from './chat-utils';

export type ChatBotInputMode = 'suggest' | 'chat';

export function ChatBotTab({
  platformLabel,
  thread,
  isLiveMode,
  liveActiveChat,
  filingViewModel,
  filingDisabled,
  onOneClickFile,
  onLinkExisting,
  onResolveConflict,
  recentSuggestions,
  suggestionDraft,
  contextLoading,
  hasEffectiveContext,
  refreshingBinding,
  bindingRefreshError,
  canShowFillAction,
  canFillQuickReplyTarget,
  usePrimaryGenerateBtn,
  activeFill,
  copiedFieldKey,
  usedLinesByKey,
  justUsedKey,
  inlineActionFailure,
  liveAnnouncement,
  chatPrefs,
  quickReplyError,
  addingReply,
  newReplyTitle,
  newReplyContent,
  onSetAddingReply,
  onSetNewReplyTitle,
  onSetNewReplyContent,
  onClearQuickReplyError,
  onAddQuickReplySubmit,
  onDeleteQuickReply,
  onFillReply,
  onCopyField,
  onCopyOption,
  onFillOption,
  onRetryInlineAction,
  onIntentChange,
  onRestoreSuggestionSnapshot,
  onDismissSuggestionSnapshot,
  onGenerateSuggestions,
  onCancelGenerate,
  onRetryBindingRefresh,
}: {
  platform: ChatPlatform;
  platformLabel: string;
  thread: ChatThread | null;
  isLiveMode: boolean;
  liveActiveChat: DesktopActiveChat | null;
  filingViewModel: ChatFilingViewModel | null;
  filingDisabled: boolean;
  onOneClickFile?: () => void;
  onLinkExisting?: () => void;
  onResolveConflict?: () => void;
  recentSuggestions: readonly ChatSuggestionRecord[];
  suggestionDraft: SuggestionDraftState;
  contextLoading: boolean;
  hasEffectiveContext: boolean;
  refreshingBinding: boolean;
  bindingRefreshError: string;
  canShowFillAction: boolean;
  canFillQuickReplyTarget: boolean;
  usePrimaryGenerateBtn: boolean;
  activeFill: {kind: 'suggestion' | 'quickReply'; key: string} | null;
  copiedFieldKey: string;
  usedLinesByKey: UsedReplyLinesMap;
  justUsedKey: string;
  inlineActionFailure: ReplyCardInlineFailure | null;
  liveAnnouncement: string;
  chatPrefs: ChatWorkbenchPrefs;
  quickReplyError: string;
  addingReply: boolean;
  newReplyTitle: string;
  newReplyContent: string;
  onSetAddingReply: (open: boolean) => void;
  onSetNewReplyTitle: (val: string) => void;
  onSetNewReplyContent: (val: string) => void;
  onClearQuickReplyError: () => void;
  onAddQuickReplySubmit: (e: FormEvent<HTMLFormElement>) => void;
  onDeleteQuickReply: (id: string) => void;
  onFillReply: (reply: ChatQuickReply) => void;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
  onCopyOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx: number | 'all') => void;
  onFillOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx: number | 'all') => void;
  onRetryInlineAction: (failure: ReplyCardInlineFailure) => void;
  onIntentChange: (threadId: string, intent: string) => void;
  onRestoreSuggestionSnapshot: (threadId: string) => void;
  onDismissSuggestionSnapshot: (threadId: string) => void;
  onGenerateSuggestions: (
    threadId: string,
    lang?: ChatForeignLanguage,
    options?: SuggestionGenerateOptions,
  ) => void;
  onCancelGenerate: (threadId: string) => void;
  onRetryBindingRefresh?: () => void;
}) {
  const globalBot = useGlobalBot();
  const [mode, setMode] = useState<ChatBotInputMode>('suggest');
  const [qrOpen, setQrOpen] = useState(false);
  const [expandedRoundsById, setExpandedRoundsById] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [activeDeckByGroup, setActiveDeckByGroup] = useState<Record<string, number>>({});
  const [openMoreGroupKey, setOpenMoreGroupKey] = useState('');
  const [revisionQuoteByScope, setRevisionQuoteByScope] = useState<Record<string, RevisionQuoteTarget | null>>({});
  const [localLiveStatus, setLocalLiveStatus] = useState('');

  const paneRef = useRef<HTMLDivElement | null>(null);
  const qrPopoverRef = useRef<HTMLDivElement | null>(null);
  const qrTriggerRef = useRef<HTMLButtonElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef<{selector: string; scroll: boolean} | null>(null);
  const prevLatestSugIdRef = useRef<string | null>(null);

  const threadId = thread?.id ?? null;
  const threadAccountId = thread?.waAccountId ?? '';
  const baseScopeKey = threadId ? `chat:${threadId}` : 'page:chat';
  const detached = globalBot.isDetached(baseScopeKey);
  const boundToThread = Boolean(threadId) && !detached;
  const activeScopeKey = boundToThread ? baseScopeKey : null;
  const storageScopeKey = boundToThread ? baseScopeKey : '__chat_detached__';
  const isolatedQuoteScopeKey =
    boundToThread && threadId ? `${globalBot.sessionKey}:${threadAccountId}:${threadId}` : null;

  const activeChat = globalBot.resolveChatForScope(activeScopeKey);
  const activeBotMessages = activeChat ? (globalBot.messagesByChat[activeChat.id] ?? []) : [];
  const runningTurn = activeChat ? (globalBot.runningTurnsByChat[activeChat.id] ?? null) : null;
  const scopeError = globalBot.scopeErrorByKey[storageScopeKey] ?? '';
  const chatDraft = globalBot.getDraft(storageScopeKey);

  const modelOverride = globalBot.getModelOverride(storageScopeKey);
  const effectiveModel = useMemo(
    () => resolveEffectiveScopedModel(globalBot.activeBot, globalBot.providers, modelOverride),
    [globalBot.activeBot, globalBot.providers, modelOverride],
  );
  const providerSummary = useMemo(
    () => globalBot.providers.find(p => p.id === effectiveModel.provider) ?? null,
    [globalBot.providers, effectiveModel.provider],
  );
  const activeProviderAccount = useMemo(
    () => pickActiveAccount(providerSummary),
    [providerSummary],
  );

  const suggestionsById = useMemo(() => {
    const map = new Map<string, ChatSuggestionRecord>();
    for (const item of recentSuggestions) map.set(item.id, item);
    return map;
  }, [recentSuggestions]);

  const timelineItems = useMemo(
    () => buildBotTimelineItems(boundToThread ? recentSuggestions : [], activeBotMessages),
    [boundToThread, recentSuggestions, activeBotMessages],
  );
  const latestSuggestionId = useMemo(
    () => resolveLatestSuggestionId(timelineItems),
    [timelineItems],
  );

  const activeRevisionQuote = useMemo(
    () => resolveActiveRevisionQuote(revisionQuoteByScope, isolatedQuoteScopeKey, threadId),
    [revisionQuoteByScope, isolatedQuoteScopeKey, threadId],
  );

  useEffect(() => {
    if (!globalBot.enabled) return;
    if (!globalBot.workspaceLoaded && !globalBot.workspaceLoading) {
      void globalBot.ensureWorkspaceLoaded();
    }
  }, [globalBot.enabled, globalBot.workspaceLoaded, globalBot.workspaceLoading, globalBot.ensureWorkspaceLoaded]);

  useEffect(() => {
    if (!globalBot.enabled || !globalBot.workspaceLoaded || !globalBot.activeBot) return;
    void globalBot.loadScopedChat(activeScopeKey);
  }, [globalBot.enabled, globalBot.workspaceLoaded, globalBot.activeBot?.id, activeScopeKey, globalBot.loadScopedChat]);

  useEffect(() => {
    setQrOpen(false);
    setExpandedRoundsById({});
    setCollapsedGroups({});
    setActiveDeckByGroup({});
    setOpenMoreGroupKey('');
    setLocalLiveStatus('');
    prevLatestSugIdRef.current = null;
  }, [threadId, threadAccountId, globalBot.sessionKey]);

  useEffect(() => {
    setRevisionQuoteByScope({});
  }, [globalBot.sessionKey]);

  useEffect(() => {
    if (!latestSuggestionId) {
      prevLatestSugIdRef.current = null;
      return;
    }
    const prevLatest = prevLatestSugIdRef.current;
    prevLatestSugIdRef.current = latestSuggestionId;
    if (prevLatest && prevLatest !== latestSuggestionId) {
      const latestRecord = suggestionsById.get(latestSuggestionId);
      if (latestRecord?.metadata?.revisionOf && isolatedQuoteScopeKey) {
        const revOf = latestRecord.metadata.revisionOf;
        setRevisionQuoteByScope(prev => {
          const cur = prev[isolatedQuoteScopeKey];
          if (
            cur &&
            cur.suggestionId === revOf.suggestionId &&
            cur.optionIndex === revOf.optionIndex &&
            cur.lineIndex === (revOf.lineIndex ?? 0)
          ) {
            return {...prev, [isolatedQuoteScopeKey]: null};
          }
          return prev;
        });
        const displayNum = resolveRevisionDisplayNumber(latestRecord, suggestionsById);
        setLocalLiveStatus(`已改写第 ${displayNum} 句，原句保留。`);
        pendingFocusRef.current = {
          selector: `[data-card-key="${lineUsageKey(latestRecord.id, 0, 0)}"]`,
          scroll: true,
        };
      }
      setExpandedRoundsById(prev => {
        if (!Object.hasOwn(prev, prevLatest)) return prev;
        const next = {...prev};
        delete next[prevLatest];
        return next;
      });
    }
  }, [latestSuggestionId, suggestionsById, isolatedQuoteScopeKey]);

  useEffect(() => {
    const task = pendingFocusRef.current;
    if (!task) return;
    pendingFocusRef.current = null;
    const root = paneRef.current;
    if (!root) return;
    const el = root.querySelector<HTMLElement>(task.selector);
    if (!el) return;
    if (task.scroll) {
      el.scrollIntoView({block: 'nearest'});
    }
    el.focus({preventScroll: true});
  });

  useEffect(() => {
    if (!qrOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (qrPopoverRef.current?.contains(target) || qrTriggerRef.current?.contains(target)) return;
      setQrOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setQrOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [qrOpen]);

  useEffect(() => {
    if (!openMoreGroupKey) return;
    const onClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(`[data-more-menu="${openMoreGroupKey}"]`)) return;
      setOpenMoreGroupKey('');
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(`[data-more-menu="${openMoreGroupKey}"]`)) return;
      setOpenMoreGroupKey('');
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        const triggerKey = openMoreGroupKey;
        setOpenMoreGroupKey('');
        pendingFocusRef.current = {selector: `[data-more-trigger="${triggerKey}"]`, scroll: false};
      }
    };
    document.addEventListener('click', onClickOutside, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onClickOutside, true);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMoreGroupKey]);

  useEffect(() => {
    if (timelineItems.length > 0 || suggestionDraft.generating || runningTurn) {
      feedEndRef.current?.scrollIntoView({block: 'end'});
    }
  }, [timelineItems.length, suggestionDraft.generating, runningTurn?.streamText]);

  const intentCodePoints = countCodePoints(suggestionDraft.intent);
  const intentOverLimit = intentCodePoints > MAX_SUGGESTION_INTENT_CODE_POINTS;
  const intentNearLimit = !intentOverLimit && intentCodePoints >= 900;
  const bindingBlocked = refreshingBinding || Boolean(bindingRefreshError);
  const canTriggerCardAction =
    Boolean(threadId) && boundToThread && !suggestionDraft.generating && !bindingBlocked;
  const isEffectiveChatMode = mode === 'chat' || !boundToThread;
  const isRevisionMode = !isEffectiveChatMode && Boolean(activeRevisionQuote);
  const canGenerate =
    canTriggerCardAction &&
    !intentOverLimit &&
    (!isRevisionMode || Boolean(suggestionDraft.intent.trim()));

  function triggerGenerate(extra: SuggestionGenerateOptions = {}) {
    if (!threadId) return;
    onGenerateSuggestions(threadId, undefined, {
      provider: effectiveModel.provider,
      model: effectiveModel.modelCap.id,
      accountId: activeProviderAccount?.id ?? null,
      effort: effectiveModel.effort,
      thinkingEnabled: effectiveModel.thinkingEnabled,
      ...extra,
    });
  }

  function triggerSuggestOrRevisionSubmit() {
    if (!canGenerate) return;
    if (activeRevisionQuote) {
      triggerGenerate({revisionTarget: toApiRevisionTarget(activeRevisionQuote)});
    } else {
      triggerGenerate();
    }
  }

  function triggerBotChatSend() {
    const trimmed = chatDraft.trim();
    if (!trimmed || runningTurn) return;
    const title = boundToThread && thread ? `聊天 · ${threadDisplayTitle(thread)}` : '聊天通用问询';
    const summary = boundToThread && thread
      ? `当前聊天对象：${threadDisplayTitle(thread)}（${platformLabel}${thread.peerPhone ? ` · ${thread.peerPhone}` : ''}）`
      : undefined;
    void globalBot.sendScopedMessage({
      scopeKey: activeScopeKey,
      storageScopeKey,
      chatTitle: title,
      prompt: trimmed,
      contextSummary: summary,
    });
  }

  const isGeneratingCurrent = isEffectiveChatMode ? Boolean(runningTurn) : suggestionDraft.generating;
  const inputValue = isEffectiveChatMode ? chatDraft : suggestionDraft.intent;
  const generatingLabel = suggestionGeneratingLabel(suggestionDraft.generatingKind);

  function handleComposerChange(val: string) {
    if (isEffectiveChatMode) {
      globalBot.updateDraft(storageScopeKey, val);
    } else if (threadId) {
      onIntentChange(threadId, val);
    }
  }

  function cancelActiveRevisionQuote(restoreFocus = false) {
    if (!isolatedQuoteScopeKey || !activeRevisionQuote) return;
    const targetCardKey = lineUsageKey(
      activeRevisionQuote.suggestionId,
      activeRevisionQuote.optionIndex,
      activeRevisionQuote.lineIndex,
    );
    setRevisionQuoteByScope(prev => ({...prev, [isolatedQuoteScopeKey]: null}));
    if (restoreFocus) {
      pendingFocusRef.current = {selector: `[data-quote-trigger="${targetCardKey}"]`, scroll: false};
    }
  }

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(e)) return;
    if (e.key === 'Escape' && isRevisionMode && !suggestionDraft.generating) {
      e.preventDefault();
      cancelActiveRevisionQuote(true);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (isEffectiveChatMode) triggerBotChatSend();
      else triggerSuggestOrRevisionSubmit();
    }
  }

  function handlePrimarySubmit() {
    if (isEffectiveChatMode) triggerBotChatSend();
    else triggerSuggestOrRevisionSubmit();
  }

  function handleCancelCurrent() {
    if (isEffectiveChatMode) {
      if (runningTurn) void globalBot.cancelScopedTurn(runningTurn.chatId);
    } else if (threadId) {
      onCancelGenerate(threadId);
    }
  }

  function handleQuoteLine(record: ChatSuggestionRecord, optionIndex: number, lineIndex: number) {
    if (!threadId || !isolatedQuoteScopeKey || suggestionDraft.generating) return;
    const quote = buildRevisionQuoteFromCard({
      threadId,
      record,
      optionIndex,
      lineIndex,
      byId: suggestionsById,
    });
    if (!quote) return;
    setOpenMoreGroupKey('');
    setMode('suggest');
    setRevisionQuoteByScope(prev => ({...prev, [isolatedQuoteScopeKey]: quote}));
    requestAnimationFrame(() => {
      composerRef.current?.focus();
    });
  }

  function handleJumpToRevisionSource(revisionOf: ChatSuggestionRevision) {
    const sourceRecord = suggestionsById.get(revisionOf.suggestionId);
    if (!sourceRecord) return;
    const optIdx = revisionOf.optionIndex;
    const lnIdx = revisionOf.lineIndex ?? 0;
    const gKey = optionGroupKey(sourceRecord.id, optIdx);
    const cardKey = lineUsageKey(sourceRecord.id, optIdx, lnIdx);
    setOpenMoreGroupKey('');
    setExpandedRoundsById(prev => ({...prev, [sourceRecord.id]: true}));
    setCollapsedGroups(prev => ({...prev, [gKey]: false}));
    setActiveDeckByGroup(prev => ({...prev, [gKey]: lnIdx}));
    pendingFocusRef.current = {selector: `[data-card-key="${cardKey}"]`, scroll: true};
  }

  function handleToggleGroup(groupKey: string) {
    setOpenMoreGroupKey('');
    setCollapsedGroups(prev => ({...prev, [groupKey]: !prev[groupKey]}));
  }

  function handleSelectDeckIndex(groupKey: string, nextIndex: number, focusSelector?: string) {
    setOpenMoreGroupKey('');
    setActiveDeckByGroup(prev => ({...prev, [groupKey]: nextIndex}));
    if (focusSelector) {
      pendingFocusRef.current = {selector: focusSelector, scroll: true};
    }
  }

  function handleToggleMoreMenu(groupKey: string) {
    const next = openMoreGroupKey === groupKey ? '' : groupKey;
    setOpenMoreGroupKey(next);
    if (next) {
      pendingFocusRef.current = {selector: `[data-more-menu="${next}"] .chat-rc-menu-list button`, scroll: false};
    }
  }

  const showBotFilingStrip = Boolean(
    filingViewModel &&
    filingViewModel.visible &&
    (filingViewModel.state === 'conflict' || filingViewModel.state === 'processing'),
  );

  const noThreadHint =
    isLiveMode && liveActiveChat
      ? liveActiveChat.isGroup
        ? '群聊暂不提供回复建议，可切换「对话」直接向 Bot 提问。'
        : '当前对话尚未入库，同步完成后自动启用回复建议。'
      : '请选择左侧会话，或直接切换「对话」向 Bot 提问。';

  const pendingBubbleText =
    suggestionDraft.pendingIntent.trim() ||
    (suggestionDraft.generatingKind === 'deep'
      ? '深度策略重拟：结合全部策略卡重新起草'
      : '生成双语回复建议');
  const pendingBubbleIsTrigger = !suggestionDraft.pendingIntent.trim();

  const hasFailedSnapshot = Boolean(
    suggestionDraft.failedIntent !== null &&
    suggestionDraft.failedIntent.trim() &&
    suggestionDraft.intent !== suggestionDraft.failedIntent,
  );
  const hasCancelledSnapshot = Boolean(
    !suggestionDraft.generating &&
    !suggestionDraft.error &&
    suggestionDraft.cancelledIntent &&
    suggestionDraft.cancelledIntent.trim(),
  );

  const hasAnyStreamItems =
    timelineItems.length > 0 ||
    (boundToThread && suggestionDraft.generating) ||
    Boolean(runningTurn);

  const botDisplayName = globalBot.activeBot?.name ?? 'Bot';

  function formatQuoteBarSummary(quote: RevisionQuoteTarget): string {
    const sourceTime = formatTimelineClock(quote.sourceCreatedAt);
    const prefix = sourceTime
      ? `引用 ${sourceTime} 的第 ${quote.displayNumber} 句`
      : `引用原第 ${quote.displayNumber} 句`;
    return `${prefix} · ${quote.foreignText}`;
  }

  return (
    <div ref={paneRef} className="chat-bot-pane" data-chat-scope-key={storageScopeKey}>
      <output className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement || localLiveStatus}
      </output>

      {showBotFilingStrip && filingViewModel && (
        <div className="chat-bot-filing-wrap">
          <ChatFilingStatusBar
            viewModel={filingViewModel}
            disabled={filingDisabled}
            onOneClickFile={onOneClickFile}
            onLinkExisting={onLinkExisting}
            onResolveConflict={onResolveConflict}
          />
        </div>
      )}

      {threadId && detached && (
        <div className="chat-bot-detached-bar" role="status">
          <span>已脱离当前聊天（通用问询）</span>
          <button
            type="button"
            className="chat-bot-restore-btn"
            onClick={() => globalBot.setDetached(baseScopeKey, false)}
          >
            恢复绑定
          </button>
        </div>
      )}

      {isEffectiveChatMode && !globalBot.desktopOnline && (
        <div className="gbot-offline-bar" role="status">
          <span>{GLOBAL_BOT_OFFLINE_COPY.banner}</span>
          <strong>{GLOBAL_BOT_OFFLINE_COPY.badge}</strong>
        </div>
      )}

      <div className="chat-rp-scroll chat-bot-stream">
        <div className="chat-rp-copilot">
          {bindingRefreshError && boundToThread && (
            <div className="chat-rp-alert" role="alert">
              <span>{bindingRefreshError}</span>
              {onRetryBindingRefresh && (
                <Btn quiet onClick={onRetryBindingRefresh}>重新读取</Btn>
              )}
            </div>
          )}

          {!bindingRefreshError && boundToThread && suggestionDraft.error && (
            <div className="chat-rp-alert" role="alert">
              <div className="chat-rp-alert-copy">
                <span>{suggestionDraft.error}</span>
                {hasFailedSnapshot && (
                  <span className="chat-rp-alert-quote">原意图：{suggestionDraft.failedIntent}</span>
                )}
              </div>
              <div className="chat-rp-alert-actions">
                {hasFailedSnapshot && threadId && (
                  <Btn quiet onClick={() => onRestoreSuggestionSnapshot(threadId)}>恢复原稿</Btn>
                )}
                <Btn
                  quiet
                  disabled={!canTriggerCardAction}
                  onClick={() =>
                    triggerGenerate({
                      ...(suggestionDraft.failedIntent !== null
                        ? {intentOverride: suggestionDraft.failedIntent}
                        : {}),
                      ...(suggestionDraft.failedRevisionTarget
                        ? {revisionTarget: suggestionDraft.failedRevisionTarget}
                        : {}),
                      deepMode: suggestionDraft.lastDeepMode || undefined,
                      forceTakeover: suggestionDraft.lastForceTakeover || undefined,
                    })
                  }
                >
                  {refreshingBinding ? '同步中…' : '重试'}
                </Btn>
              </div>
            </div>
          )}

          {!bindingRefreshError && boundToThread && hasCancelledSnapshot && threadId && (
            <div className="chat-rp-notice" role="status">
              <div className="chat-rp-alert-copy">
                <span>已停止生成，底部新草稿已保留</span>
                <span className="chat-rp-alert-quote">原意图：{suggestionDraft.cancelledIntent}</span>
              </div>
              <div className="chat-rp-alert-actions">
                <Btn quiet onClick={() => onRestoreSuggestionSnapshot(threadId)}>恢复原稿</Btn>
                <Btn
                  quiet
                  disabled={!canTriggerCardAction}
                  onClick={() =>
                    triggerGenerate({
                      intentOverride: suggestionDraft.cancelledIntent ?? '',
                      ...(suggestionDraft.cancelledRevisionTarget
                        ? {revisionTarget: suggestionDraft.cancelledRevisionTarget}
                        : {}),
                      deepMode: suggestionDraft.lastDeepMode || undefined,
                      forceTakeover: suggestionDraft.lastForceTakeover || undefined,
                    })
                  }
                >
                  重试
                </Btn>
                <Btn quiet onClick={() => onDismissSuggestionSnapshot(threadId)}>忽略</Btn>
              </div>
            </div>
          )}

          {scopeError && (
            <div className="chat-rp-alert" role="alert">
              <span>{scopeError}</span>
              <Btn quiet onClick={() => void globalBot.loadScopedChat(activeScopeKey)}>重试</Btn>
            </div>
          )}

          {timelineItems.length > 0 && (
            <ChatBotTimeline
              timelineItems={timelineItems}
              latestSuggestionId={latestSuggestionId}
              suggestionsById={suggestionsById}
              botDisplayName={botDisplayName}
              expandedRoundsById={expandedRoundsById}
              collapsedGroups={collapsedGroups}
              activeDeckByGroup={activeDeckByGroup}
              openMoreGroupKey={openMoreGroupKey}
              canTriggerCardAction={canTriggerCardAction}
              isGenerating={suggestionDraft.generating}
              canShowFillAction={canShowFillAction}
              canFillQuickReplyTarget={canFillQuickReplyTarget}
              usePrimaryGenerateBtn={usePrimaryGenerateBtn}
              activeFill={activeFill}
              copiedFieldKey={copiedFieldKey}
              usedLinesByKey={usedLinesByKey}
              justUsedKey={justUsedKey}
              inlineActionFailure={inlineActionFailure}
              onToggleRound={(sid, next) => setExpandedRoundsById(prev => ({...prev, [sid]: next}))}
              onToggleGroup={handleToggleGroup}
              onSelectDeckIndex={handleSelectDeckIndex}
              onToggleMoreMenu={handleToggleMoreMenu}
              onQuoteLine={handleQuoteLine}
              onJumpToRevisionSource={handleJumpToRevisionSource}
              onTriggerGenerate={triggerGenerate}
              onCopyField={onCopyField}
              onCopyOption={onCopyOption}
              onFillOption={onFillOption}
              onRetryInlineAction={onRetryInlineAction}
            />
          )}

          {boundToThread && suggestionDraft.generating && (
            <section className="chat-rc-exchange chat-bot-turn is-generating">
              <div className={`chat-rc-bubble${pendingBubbleIsTrigger ? ' is-trigger' : ''}`}>
                {pendingBubbleText}
              </div>
              <div className="chat-bot-gen-block" role="status" aria-live="polite">
                <span className="chat-bot-gen-status">
                  <span className="chat-bot-spinner" aria-hidden="true"/>
                  <span>{generatingLabel}</span>
                </span>
                <button
                  type="button"
                  className="chat-rp-mini-btn"
                  onClick={() => {
                    if (threadId) onCancelGenerate(threadId);
                  }}
                >
                  停止
                </button>
              </div>
            </section>
          )}

          {runningTurn && (
            <section className="chat-rc-exchange">
              <div className="gbot-msg is-assistant is-running" role="status">
                <div className="chat-rc-who">
                  <strong>{botDisplayName}</strong>
                  <span>{runningTurn.status}</span>
                </div>
                {runningTurn.streamText && (
                  <div className="chat-rc-bot-text">
                    <BotMarkdown content={runningTurn.streamText}/>
                  </div>
                )}
              </div>
            </section>
          )}

          {!hasAnyStreamItems && (
            contextLoading && !hasEffectiveContext ? (
              <p className="chat-rp-empty-line" role="status">正在读取历史建议…</p>
            ) : (
              <div className="gbot-empty">
                <p>
                  {!thread
                    ? noThreadHint
                    : detached
                      ? '已脱离当前聊天，直接输入问题即可通用问询。'
                      : '输入回复意图或直接回车，按当前聊天自动匹配语种生成双语方案。'}
                </p>
              </div>
            )
          )}
          <div ref={feedEndRef}/>
        </div>
      </div>

      <div className="chat-rp-dock">
        {qrOpen && (
          <ChatQuickRepliesPopover
            popoverRef={qrPopoverRef}
            platformLabel={platformLabel}
            quickReplies={chatPrefs.quickReplies}
            quickReplyError={quickReplyError}
            canShowFillAction={canShowFillAction}
            canFillQuickReplyTarget={canFillQuickReplyTarget}
            activeFill={activeFill}
            copiedFieldKey={copiedFieldKey}
            addingReply={addingReply}
            newReplyTitle={newReplyTitle}
            newReplyContent={newReplyContent}
            onSetAddingReply={onSetAddingReply}
            onSetNewReplyTitle={onSetNewReplyTitle}
            onSetNewReplyContent={onSetNewReplyContent}
            onClearQuickReplyError={onClearQuickReplyError}
            onAddQuickReplySubmit={onAddQuickReplySubmit}
            onDeleteQuickReply={onDeleteQuickReply}
            onFillReply={onFillReply}
            onCopyField={onCopyField}
          />
        )}

        <div className="chat-qr-trigger-row">
          <button
            ref={qrTriggerRef}
            type="button"
            className="chat-qr-trigger-btn"
            aria-expanded={qrOpen}
            onClick={() => setQrOpen(prev => !prev)}
          >
            <span>快捷话术 (<span className="bot-tabular">{chatPrefs.quickReplies.length}</span>)</span>
            {qrOpen ? <CaretDown size={11} aria-hidden="true"/> : <CaretUp size={11} aria-hidden="true"/>}
          </button>

          {threadId && (
            <div className="chat-qr-bind-group">
              <span className="chat-qr-bind-label">{boundToThread ? '本会话' : '通用'}</span>
              <button
                type="button"
                className={`chat-bot-bind-btn${boundToThread ? ' is-active' : ''}`}
                aria-pressed={boundToThread}
                aria-label={boundToThread ? '已绑定本会话，点击脱离' : '已脱离当前聊天，点击恢复绑定'}
                title={boundToThread ? '已绑定本会话（点击脱离为通用问询）' : '已脱离当前聊天（点击恢复绑定）'}
                data-chat-bind-toggle="true"
                onClick={() => globalBot.setDetached(baseScopeKey, boundToThread)}
              >
                {boundToThread ? <LinkSimple size={13} aria-hidden="true"/> : <LinkBreak size={13} aria-hidden="true"/>}
              </button>
            </div>
          )}
        </div>

        <div className="chat-rp-dock-composer">
          {isRevisionMode && activeRevisionQuote && (
            <div className="chat-rc-quote-bar" role="region" aria-label="引用改写目标">
              <div className="chat-rc-quote-ref" id="chat-rc-quote-ref">
                {formatQuoteBarSummary(activeRevisionQuote)}
              </div>
              <button
                type="button"
                className="chat-rc-btn chat-rc-quote-cancel"
                disabled={suggestionDraft.generating}
                aria-label="取消引用改写"
                onClick={() => cancelActiveRevisionQuote(true)}
              >
                取消
              </button>
            </div>
          )}

          <div className="chat-rp-suggest-composer">
            <textarea
              ref={composerRef}
              className="chat-rp-intent-input"
              name={isEffectiveChatMode ? 'botPrompt' : isRevisionMode ? 'revisionInstruction' : 'replyIntent'}
              autoComplete="off"
              rows={2}
              value={inputValue}
              aria-describedby={isRevisionMode ? 'chat-rc-quote-ref' : undefined}
              onChange={e => handleComposerChange(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={
                isEffectiveChatMode
                  ? (!globalBot.desktopOnline
                      ? GLOBAL_BOT_OFFLINE_COPY.placeholder
                      : '向 Bot 提问、查客户历史或下达指令…（Enter 发送）')
                  : isRevisionMode
                    ? '输入改写要求，例如：再短一点…（Enter 提交）'
                    : '可选：说意图，回车直接发进流里生成建议…'
              }
              aria-label={
                isEffectiveChatMode
                  ? '向 Bot 发送消息'
                  : isRevisionMode
                    ? '改写要求'
                    : '回复意图'
              }
            />

            {!isEffectiveChatMode && intentCodePoints > 0 && (
              <div
                className={`chat-rp-intent-count${intentOverLimit ? ' is-over' : intentNearLimit ? ' is-near' : ''}`}
                aria-live={intentOverLimit ? 'polite' : undefined}
              >
                {intentOverLimit
                  ? `${intentCodePoints} / ${MAX_SUGGESTION_INTENT_CODE_POINTS}，已超出上限`
                  : `${intentCodePoints} / ${MAX_SUGGESTION_INTENT_CODE_POINTS}`}
              </div>
            )}

            <div className="chat-rp-copilot-bar">
              <div className="chat-rp-copilot-bar-left">
                <div className="chat-bot-mode-seg" role="group" aria-label="输入模式">
                  <button
                    type="button"
                    className={`chat-bot-mode-btn${!isEffectiveChatMode ? ' is-active' : ''}`}
                    disabled={!boundToThread}
                    onClick={() => setMode('suggest')}
                  >
                    回复建议
                  </button>
                  <button
                    type="button"
                    className={`chat-bot-mode-btn${isEffectiveChatMode ? ' is-active' : ''}`}
                    onClick={() => setMode('chat')}
                  >
                    对话
                  </button>
                </div>
              </div>

              <div className="chat-rp-copilot-bar-right">
                <ProviderModelPicker
                  providers={globalBot.providers}
                  provider={effectiveModel.provider}
                  modelCap={effectiveModel.modelCap}
                  effort={effectiveModel.effort}
                  storedEffort={effectiveModel.storedEffort}
                  thinkingEnabled={effectiveModel.thinkingEnabled}
                  storedThinkingEnabled={effectiveModel.storedThinkingEnabled}
                  disabled={isGeneratingCurrent}
                  placement="up"
                  showEffortInTrigger={false}
                  accountSection={{
                    desktopAvailable: globalBot.desktopOnline,
                    manageHref: '/settings?section=ai-accounts',
                    onSelectAccount: (prov, accountId) => {
                      void botDesktopClient.selectProviderAccount({
                        provider: prov,
                        accountId,
                      });
                    },
                  }}
                  onChange={(_pref, change) => globalBot.updateModelOverride(storageScopeKey, change)}
                />

                {isGeneratingCurrent ? (
                  <button
                    type="button"
                    className="chat-rp-send-btn is-stop"
                    title="停止生成"
                    aria-label="停止生成"
                    onClick={handleCancelCurrent}
                  >
                    <Stop size={12} weight="fill" aria-hidden="true"/>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="chat-rp-send-btn"
                    disabled={isEffectiveChatMode ? (!chatDraft.trim() || !globalBot.activeBot) : !canGenerate}
                    title={
                      isEffectiveChatMode
                        ? '发送消息（Enter）'
                        : isRevisionMode
                          ? '提交改写（Enter）'
                          : '生成双语回复建议（Enter）'
                    }
                    aria-label={
                      isEffectiveChatMode
                        ? '发送消息'
                        : isRevisionMode
                          ? '提交改写'
                          : '生成回复方案'
                    }
                    onClick={handlePrimarySubmit}
                  >
                    <ArrowUp size={14} weight="bold" aria-hidden="true"/>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
