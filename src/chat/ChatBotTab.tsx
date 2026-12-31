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
  ChatCustomerDetail,
  ChatMessage,
  ChatPlatform,
  ChatSuggestionRecord,
  ChatThread,
} from '../chat-types';
import {languages} from '../companies';
import type {Language} from '../domain';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {useGlobalBot} from '../shared/GlobalBotContext';
import {GLOBAL_BOT_OFFLINE_COPY, resolveEffectiveScopedModel} from '../shared/global-bot-state';
import {ProviderModelPicker} from '../shared/ProviderModelPicker';
import {Btn, isImeComposing} from '../shared/ui';
import {ChatBotTimeline} from './ChatBotTimeline';
import {ChatFilingStatusBar} from './ChatFilingStatusBar';
import {ChatQuickRepliesPopover} from './ChatQuickRepliesPopover';
import type {ReplyCardActionPayload, ReplyCardQuotePayload} from './ChatSuggestionResultBlock';
import type {ChatFilingViewModel} from './chat-filing-state';
import {
  resolveConfiguredTargetLang,
  type ChatQuickReply,
  type ChatWorkbenchPrefs,
} from './chat-prefs';
import {
  buildUnifiedTimelineItems,
  cardScopeIdForBotBlock,
  cardScopeIdForLegacySuggestion,
  formatTimelineClock,
  lineUsageKey,
  resolveLatestCardsRoundId,
  type ChatReplyCardQuoteTarget,
  type ReplyCardInlineFailure,
  type RevisionSourceLocation,
  type UsedReplyLinesMap,
} from './chat-reply-cards-state';
import {
  ONE_CLICK_DRAFT_DISPLAY_PROMPT,
  ONE_CLICK_DRAFT_MODEL_PROMPT,
  buildChatBotContextSummary,
  buildRevisionModelPrompt,
  formatRevisionDisplayPrompt,
} from './reply-cards-markdown';
import {resolveDefaultTargetLang, threadDisplayTitle} from './chat-utils';

export function ChatBotTab({
  sessionKey,
  platformLabel,
  thread,
  linkedCustomer,
  threadMessages,
  isLiveMode,
  liveActiveChat,
  filingViewModel,
  filingDisabled,
  onOneClickFile,
  onLinkExisting,
  onResolveConflict,
  recentSuggestions,
  contextLoading,
  hasEffectiveContext,
  refreshingBinding,
  bindingRefreshError,
  canShowFillAction,
  canFillQuickReplyTarget,
  activeFill,
  copiedFieldKey,
  usedLinesByKey,
  justUsedKey,
  inlineActionFailure,
  liveAnnouncement,
  replyCardQuote,
  revisionOriginByUserMsgId,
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
  onCopyCard,
  onFillCard,
  onRetryInlineAction,
  onReplyCardQuoteChange,
  onRevisionUserMessageSaved,
  onRevisionTurnRestored,
  onStreamingTurnCompleted,
  onRetryBindingRefresh,
}: {
  sessionKey: string;
  platform: ChatPlatform;
  platformLabel: string;
  thread: ChatThread | null;
  linkedCustomer: ChatCustomerDetail | null;
  threadMessages: readonly ChatMessage[];
  isLiveMode: boolean;
  liveActiveChat: DesktopActiveChat | null;
  filingViewModel: ChatFilingViewModel | null;
  filingDisabled: boolean;
  onOneClickFile?: () => void;
  onLinkExisting?: () => void;
  onResolveConflict?: () => void;
  recentSuggestions: readonly ChatSuggestionRecord[];
  contextLoading: boolean;
  hasEffectiveContext: boolean;
  refreshingBinding: boolean;
  bindingRefreshError: string;
  canShowFillAction: boolean;
  canFillQuickReplyTarget: boolean;
  activeFill: {kind: 'suggestion' | 'quickReply'; key: string} | null;
  copiedFieldKey: string;
  usedLinesByKey: UsedReplyLinesMap;
  justUsedKey: string;
  inlineActionFailure: ReplyCardInlineFailure | null;
  liveAnnouncement: string;
  replyCardQuote: ChatReplyCardQuoteTarget | null;
  revisionOriginByUserMsgId: Readonly<Record<string, ChatReplyCardQuoteTarget>>;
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
  onCopyCard: (payload: ReplyCardActionPayload) => void;
  onFillCard: (payload: ReplyCardActionPayload) => void;
  onRetryInlineAction: (failure: ReplyCardInlineFailure) => void;
  onReplyCardQuoteChange: (quote: ChatReplyCardQuoteTarget | null) => void;
  onRevisionUserMessageSaved: (userMessageId: string, quote: ChatReplyCardQuoteTarget) => void;
  onRevisionTurnRestored: (quote: ChatReplyCardQuoteTarget) => void;
  onStreamingTurnCompleted: (params: {
    scopeKey: string;
    chatId: string;
    turnGen: number;
    finalMessageId: string;
  }) => void;
  onRetryBindingRefresh?: () => void;
}) {
  const globalBot = useGlobalBot();
  const [qrOpen, setQrOpen] = useState(false);
  const [expandedRoundsById, setExpandedRoundsById] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [activeDeckByGroup, setActiveDeckByGroup] = useState<Record<string, number>>({});
  const [openMoreGroupKey, setOpenMoreGroupKey] = useState('');

  const paneRef = useRef<HTMLDivElement | null>(null);
  const qrPopoverRef = useRef<HTMLDivElement | null>(null);
  const qrTriggerRef = useRef<HTMLButtonElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const threadId = thread?.id ?? null;
  const waAccountId = thread?.waAccountId ?? '';
  const baseScopeKey = threadId ? `chat:${threadId}` : 'page:chat';
  const detached = globalBot.isDetached(baseScopeKey);
  const boundToThread = Boolean(threadId) && !detached;
  const activeScopeKey = boundToThread ? baseScopeKey : null;
  const storageScopeKey = boundToThread
    ? `chat:${waAccountId}:${threadId}`
    : '__chat_detached__';

  const activeChat = globalBot.resolveChatForScope(activeScopeKey);
  const activeBotMessages = activeChat ? (globalBot.messagesByChat[activeChat.id] ?? []) : [];
  const runningTurn = activeChat ? (globalBot.runningTurnsByChat[activeChat.id] ?? null) : null;
  const otherRunningTurn = useMemo(() => {
    if (runningTurn) return null;
    const all = Object.values(globalBot.runningTurnsByChat);
    return all.find(t => !activeChat || t.chatId !== activeChat.id) ?? null;
  }, [runningTurn, globalBot.runningTurnsByChat, activeChat]);

  const scopeError = globalBot.scopeErrorByKey[storageScopeKey] ?? '';
  const chatDraft = globalBot.getDraft(storageScopeKey);

  const activeQuote = useMemo(() => {
    if (!boundToThread || !threadId || !replyCardQuote) return null;
    if (
      replyCardQuote.sessionKey !== sessionKey ||
      replyCardQuote.waAccountId !== waAccountId ||
      replyCardQuote.threadId !== threadId
    ) {
      return null;
    }
    return replyCardQuote;
  }, [boundToThread, threadId, waAccountId, sessionKey, replyCardQuote]);

  const preferredTargetLang = useMemo(() => {
    const rawLang = linkedCustomer?.language?.trim();
    const validCustomerLang =
      rawLang && (languages as readonly string[]).includes(rawLang)
        ? ({language: rawLang as Language})
        : null;
    return resolveConfiguredTargetLang(
      chatPrefs.defaultSendLang,
      resolveDefaultTargetLang(thread, validCustomerLang),
    );
  }, [chatPrefs.defaultSendLang, thread, linkedCustomer]);

  const modelOverride = globalBot.getModelOverride(storageScopeKey);
  const effectiveModel = useMemo(
    () => resolveEffectiveScopedModel(globalBot.activeBot, globalBot.providers, modelOverride),
    [globalBot.activeBot, globalBot.providers, modelOverride],
  );

  const timelineItems = useMemo(
    () => buildUnifiedTimelineItems(boundToThread ? recentSuggestions : [], activeBotMessages),
    [boundToThread, recentSuggestions, activeBotMessages],
  );
  const latestCardsRoundId = useMemo(
    () => resolveLatestCardsRoundId(timelineItems),
    [timelineItems],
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
    setOpenMoreGroupKey('');
  }, [threadId, detached]);

  useEffect(() => {
    if (!qrOpen && !openMoreGroupKey) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        qrOpen &&
        target &&
        !qrPopoverRef.current?.contains(target) &&
        !qrTriggerRef.current?.contains(target)
      ) {
        setQrOpen(false);
      }
      if (openMoreGroupKey && (!target || !target.closest('[data-more-menu]'))) {
        setOpenMoreGroupKey('');
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (openMoreGroupKey) {
        const triggerSelector = `[data-more-trigger="${openMoreGroupKey}"]`;
        setOpenMoreGroupKey('');
        requestAnimationFrame(() => {
          paneRef.current?.querySelector<HTMLElement>(triggerSelector)?.focus({preventScroll: true});
        });
        return;
      }
      if (qrOpen) setQrOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [qrOpen, openMoreGroupKey]);

  useEffect(() => {
    if (timelineItems.length > 0 || runningTurn) {
      feedEndRef.current?.scrollIntoView({block: 'end'});
    }
  }, [timelineItems.length, runningTurn?.streamText]);

  function buildContextSummary(): string | undefined {
    if (!boundToThread || !thread) return undefined;
    return buildChatBotContextSummary({
      platformLabel,
      thread,
      linkedCustomer,
      preferredLang: preferredTargetLang,
      messages: threadMessages,
    });
  }

  function currentChatTitle(): string {
    if (boundToThread && thread) {
      return `聊天 · ${linkedCustomer?.name || threadDisplayTitle(thread)}`;
    }
    return '聊天通用问询';
  }

  function sendUnifiedMessage(params: {
    prompt: string;
    displayPrompt?: string;
    sourceDraftText?: string;
    submittedQuote?: ChatReplyCardQuoteTarget | null;
  }) {
    if (runningTurn || !globalBot.activeBot) return;
    const submittedQuote = params.submittedQuote ?? null;
    const usageScopeKey = threadId ? `${sessionKey}::${waAccountId}::${threadId}` : '__none__';
    void globalBot.sendScopedMessage({
      scopeKey: activeScopeKey,
      storageScopeKey,
      chatTitle: currentChatTitle(),
      prompt: params.prompt,
      displayPrompt: params.displayPrompt,
      sourceDraftText: params.sourceDraftText,
      contextSummary: buildContextSummary(),
      onUserMessageSaved: submittedQuote
        ? ({userMessageId}) => {
            onRevisionUserMessageSaved(userMessageId, submittedQuote);
          }
        : undefined,
      onTurnSettled: ({outcome, chatId, assistantMessageId, turnGen, restoredDraft}) => {
        if (outcome === 'completed' && assistantMessageId) {
          onStreamingTurnCompleted({
            scopeKey: usageScopeKey,
            chatId,
            turnGen,
            finalMessageId: assistantMessageId,
          });
        } else if (
          submittedQuote &&
          restoredDraft &&
          (outcome === 'busy' || outcome === 'cancelled' || outcome === 'error')
        ) {
          onRevisionTurnRestored(submittedQuote);
        }
      },
    });
  }

  function handlePrimarySubmit() {
    const trimmed = chatDraft.trim();
    if (!trimmed || runningTurn || !globalBot.activeBot) return;

    if (activeQuote) {
      const sourceTime = formatTimelineClock(activeQuote.sourceCreatedAt);
      const displayPrompt = formatRevisionDisplayPrompt(
        {
          sourceTime,
          displayNumber: activeQuote.displayNumber,
          foreignText: activeQuote.foreignText,
        },
        trimmed,
      );
      const modelPrompt = buildRevisionModelPrompt(activeQuote, trimmed);
      sendUnifiedMessage({
        prompt: modelPrompt,
        displayPrompt,
        sourceDraftText: chatDraft,
        submittedQuote: activeQuote,
      });
      return;
    }

    sendUnifiedMessage({
      prompt: trimmed,
      displayPrompt: trimmed,
      sourceDraftText: chatDraft,
    });
  }

  function handleOneClickDraft() {
    if (!boundToThread || runningTurn || !globalBot.activeBot) return;
    sendUnifiedMessage({
      prompt: ONE_CLICK_DRAFT_MODEL_PROMPT,
      displayPrompt: ONE_CLICK_DRAFT_DISPLAY_PROMPT,
    });
  }

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(e)) return;
    if (e.key === 'Escape' && activeQuote && !openMoreGroupKey) {
      e.preventDefault();
      handleDismissQuote();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      handlePrimarySubmit();
    }
  }

  function handleCancelCurrent() {
    if (runningTurn) {
      void globalBot.cancelScopedTurn(runningTurn.chatId);
    }
  }

  function handleQuoteBotCard(params: {
    messageId: string;
    blockIndex: number;
    createdAt: string;
    payload: ReplyCardQuotePayload;
  }) {
    if (!boundToThread || !threadId || runningTurn) return;
    onReplyCardQuoteChange({
      sessionKey,
      waAccountId,
      threadId,
      sourceKind: 'bot',
      messageId: params.messageId,
      blockIndex: params.blockIndex,
      optionIndex: params.payload.optionIndex,
      lineIndex: params.payload.lineIndex,
      displayNumber: params.payload.displayNumber,
      strategy: params.payload.strategy,
      foreignText: params.payload.foreignText,
      chineseMeaning: params.payload.chineseMeaning,
      sourceCreatedAt: params.createdAt,
    });
    requestAnimationFrame(() => {
      composerRef.current?.focus({preventScroll: true});
    });
  }

  function handleQuoteLegacyCard(params: {
    suggestionId: string;
    createdAt: string;
    payload: ReplyCardQuotePayload;
  }) {
    if (!boundToThread || !threadId || runningTurn) return;
    onReplyCardQuoteChange({
      sessionKey,
      waAccountId,
      threadId,
      sourceKind: 'legacy',
      messageId: params.suggestionId,
      blockIndex: 0,
      optionIndex: params.payload.optionIndex,
      lineIndex: params.payload.lineIndex,
      displayNumber: params.payload.displayNumber,
      strategy: params.payload.strategy,
      foreignText: params.payload.foreignText,
      chineseMeaning: params.payload.chineseMeaning,
      sourceCreatedAt: params.createdAt,
    });
    requestAnimationFrame(() => {
      composerRef.current?.focus({preventScroll: true});
    });
  }

  function handleDismissQuote() {
    if (!activeQuote) return;
    const scopeId =
      activeQuote.sourceKind === 'bot'
        ? cardScopeIdForBotBlock(activeQuote.messageId, activeQuote.blockIndex)
        : cardScopeIdForLegacySuggestion(activeQuote.messageId);
    const triggerKey = lineUsageKey(scopeId, activeQuote.optionIndex, activeQuote.lineIndex);
    onReplyCardQuoteChange(null);
    requestAnimationFrame(() => {
      paneRef.current
        ?.querySelector<HTMLElement>(`[data-quote-trigger="${triggerKey}"]`)
        ?.focus({preventScroll: true});
    });
  }

  function handleJumpToRevisionSource(location: RevisionSourceLocation) {
    setExpandedRoundsById(prev => ({...prev, [location.roundId]: true}));
    setCollapsedGroups(prev => ({...prev, [location.groupKey]: false}));
    setActiveDeckByGroup(prev => ({...prev, [location.groupKey]: location.lineIndex}));
    requestAnimationFrame(() => {
      const target = paneRef.current?.querySelector<HTMLElement>(
        `[data-card-key="${location.lineKey}"]`,
      );
      if (target) {
        target.scrollIntoView({behavior: 'smooth', block: 'nearest'});
        target.focus({preventScroll: true});
      }
    });
  }

  function handleSelectDeckIndex(groupKey: string, nextIndex: number, focusSelector?: string) {
    setActiveDeckByGroup(prev => ({...prev, [groupKey]: nextIndex}));
    if (focusSelector) {
      requestAnimationFrame(() => {
        const el = paneRef.current?.querySelector<HTMLElement>(focusSelector);
        el?.scrollIntoView({block: 'nearest'});
        el?.focus({preventScroll: true});
      });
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
        ? '群聊可直接向 Bot 提问、查资料或起草回复。'
        : '当前对话同步中，可直接向 Bot 提问或下达操作指令。'
      : '请选择左侧会话，或直接向 Bot 提问、查单与起草回复。';

  const hasAnyStreamItems = timelineItems.length > 0 || Boolean(runningTurn);
  const botDisplayName = globalBot.activeBot?.name ?? 'Vela Bot';
  const quoteSourceTime = activeQuote ? formatTimelineClock(activeQuote.sourceCreatedAt) : '';

  return (
    <div ref={paneRef} className="chat-bot-pane" data-chat-scope-key={storageScopeKey}>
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

      {!globalBot.desktopOnline && (
        <div className="gbot-offline-bar" role="status">
          <span>{GLOBAL_BOT_OFFLINE_COPY.banner}</span>
          <strong>{GLOBAL_BOT_OFFLINE_COPY.badge}</strong>
        </div>
      )}

      {otherRunningTurn && (
        <div className="gbot-bg-bar" role="status">
          <span>另一客户会话仍在后台生成中，可继续浏览或切回查看进度。</span>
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

          {scopeError && (
            <div className="chat-rp-alert" role="alert">
              <span>{scopeError}</span>
              <Btn quiet onClick={() => void globalBot.loadScopedChat(activeScopeKey)}>重试</Btn>
            </div>
          )}

          {hasAnyStreamItems ? (
            <ChatBotTimeline
              timelineItems={timelineItems}
              latestCardsRoundId={latestCardsRoundId}
              runningTurn={runningTurn}
              botDisplayName={botDisplayName}
              preferredTargetLang={preferredTargetLang}
              expandedRoundsById={expandedRoundsById}
              collapsedGroups={collapsedGroups}
              activeDeckByGroup={activeDeckByGroup}
              openMoreGroupKey={openMoreGroupKey}
              canQuote={boundToThread && !refreshingBinding && !bindingRefreshError}
              isGenerating={Boolean(runningTurn)}
              canShowFillAction={canShowFillAction}
              canFillQuickReplyTarget={canFillQuickReplyTarget}
              activeFill={activeFill}
              copiedFieldKey={copiedFieldKey}
              usedLinesByKey={usedLinesByKey}
              justUsedKey={justUsedKey}
              inlineActionFailure={inlineActionFailure}
              revisionOriginByUserMsgId={revisionOriginByUserMsgId}
              onToggleRound={(roundId, nextExpanded) =>
                setExpandedRoundsById(prev => ({...prev, [roundId]: nextExpanded}))
              }
              onToggleGroup={groupKey =>
                setCollapsedGroups(prev => ({...prev, [groupKey]: !prev[groupKey]}))
              }
              onSelectDeckIndex={handleSelectDeckIndex}
              onToggleMoreMenu={groupKey =>
                setOpenMoreGroupKey(prev => (prev === groupKey ? '' : groupKey))
              }
              onQuoteBotCard={handleQuoteBotCard}
              onQuoteLegacyCard={handleQuoteLegacyCard}
              onJumpToRevisionSource={handleJumpToRevisionSource}
              onCopyField={onCopyField}
              onCopyCard={onCopyCard}
              onFillCard={onFillCard}
              onRetryInlineAction={onRetryInlineAction}
              onCancelRunningTurn={chatId => void globalBot.cancelScopedTurn(chatId)}
            />
          ) : contextLoading && !hasEffectiveContext ? (
            <p className="chat-rp-empty-line" role="status">正在读取会话记录…</p>
          ) : (
            <div className="gbot-empty">
              <p>
                {!thread
                  ? noThreadHint
                  : detached
                    ? '已脱离当前聊天，直接输入问题即可通用问询。'
                    : '输入问题、查单改档，或点上方「起草回复」直接生成可逐句填入的双语卡片。'}
              </p>
            </div>
          )}
          <div ref={feedEndRef}/>
        </div>
      </div>

      <output className="chat-rc-sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </output>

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
          <div className="chat-qr-left-actions">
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

            {boundToThread && (
              <button
                type="button"
                className="chat-qr-draft-btn"
                disabled={Boolean(runningTurn) || !globalBot.activeBot || refreshingBinding}
                onClick={handleOneClickDraft}
                title="结合最近聊天与客户资料，一键起草双语回复方案"
              >
                起草回复
              </button>
            )}
          </div>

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
          {activeQuote && (
            <div className="chat-rc-quote-bar" role="region" aria-label="引用待改写原句">
              <div id="chat-bot-quote-ref" className="chat-rc-quote-ref">
                {quoteSourceTime
                  ? `引用 ${quoteSourceTime} 的第 ${activeQuote.displayNumber} 句`
                  : `引用原第 ${activeQuote.displayNumber} 句`}
                {' · '}
                {activeQuote.foreignText}
              </div>
              <button
                type="button"
                className="chat-rc-btn chat-rc-quote-cancel"
                aria-label="取消引用改写"
                onClick={handleDismissQuote}
              >
                取消
              </button>
            </div>
          )}

          <div className="chat-rp-suggest-composer">
            <textarea
              ref={composerRef}
              name="chatBotPrompt"
              autoComplete="off"
              className="chat-rp-intent-input"
              rows={2}
              value={chatDraft}
              onChange={e => globalBot.updateDraft(storageScopeKey, e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={
                !globalBot.desktopOnline
                  ? GLOBAL_BOT_OFFLINE_COPY.placeholder
                  : activeQuote
                    ? '输入改写要求，例如：再短一点…'
                    : '输入问题、吩咐操作，或直接要求起草双语回复…'
              }
              aria-label={activeQuote ? '改写要求' : '向 Bot 发送消息'}
              aria-describedby={activeQuote ? 'chat-bot-quote-ref' : undefined}
            />

            <div className="chat-rp-copilot-bar">
              <div className="chat-rp-copilot-bar-left"/>

              <div className="chat-rp-copilot-bar-right">
                <ProviderModelPicker
                  providers={globalBot.providers}
                  provider={effectiveModel.provider}
                  modelCap={effectiveModel.modelCap}
                  effort={effectiveModel.effort}
                  storedEffort={effectiveModel.storedEffort}
                  thinkingEnabled={effectiveModel.thinkingEnabled}
                  storedThinkingEnabled={effectiveModel.storedThinkingEnabled}
                  disabled={Boolean(runningTurn)}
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

                {runningTurn ? (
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
                    disabled={!chatDraft.trim() || !globalBot.activeBot}
                    title={activeQuote ? '提交改写（Enter）' : '发送消息（Enter）'}
                    aria-label={activeQuote ? '提交改写' : '发送消息'}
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
