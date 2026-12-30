import {useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent} from 'react';
import {
  ArrowUp,
  CaretDown,
  CaretUp,
  LinkBreak,
  LinkSimple,
  Plus,
  Stop,
  Trash,
} from '@phosphor-icons/react';
import type {DesktopActiveChat} from '../chat-desktop-bridge';
import type {
  ChatPlatform,
  ChatSuggestionRecord,
  ChatThread,
} from '../chat-types';
import {BotExecutionTraceBar} from '../shared/BotExecutionTraceBar';
import {BotMarkdown} from '../shared/BotMarkdown';
import {BotStarterCards, resolveStarterCards} from '../shared/BotStarterCards';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {useGlobalBot} from '../shared/GlobalBotContext';
import {GLOBAL_BOT_OFFLINE_COPY, resolveEffectiveScopedModel} from '../shared/global-bot-state';
import {
  ProviderModelPicker,
  pickActiveAccount,
} from '../shared/ProviderModelPicker';
import {Btn, isImeComposing} from '../shared/ui';
import {ChatFilingStatusBar} from './ChatFilingStatusBar';
import {ChatSuggestionResultBlock} from './ChatSuggestionResultBlock';
import type {ChatFilingViewModel} from './chat-filing-state';
import {
  MAX_QUICK_REPLIES,
  MAX_QUICK_REPLY_CONTENT_LENGTH,
  MAX_QUICK_REPLY_TITLE_LENGTH,
  type ChatQuickReply,
  type ChatWorkbenchPrefs,
} from './chat-prefs';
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
  copiedKey,
  copiedFieldKey,
  usedLineKeys,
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
  copiedKey: string;
  copiedFieldKey: string;
  usedLineKeys: ReadonlySet<string>;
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
  onCopyOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx?: number) => void;
  onFillOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx?: number) => void;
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
  const qrPopoverRef = useRef<HTMLDivElement | null>(null);
  const qrTriggerRef = useRef<HTMLButtonElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const threadId = thread?.id ?? null;
  const baseScopeKey = threadId ? `chat:${threadId}` : 'page:chat';
  const detached = globalBot.isDetached(baseScopeKey);
  const boundToThread = Boolean(threadId) && !detached;
  const activeScopeKey = boundToThread ? baseScopeKey : null;
  const storageScopeKey = boundToThread ? baseScopeKey : '__chat_detached__';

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

  const chronologicalSuggestions = useMemo(
    () => [...recentSuggestions].reverse(),
    [recentSuggestions],
  );
  const starterCards = useMemo(
    () =>
      resolveStarterCards({
        surface: 'chat',
        bot: globalBot.activeBot,
        threadTitle: thread ? threadDisplayTitle(thread) : undefined,
      }),
    [globalBot.activeBot, thread],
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
  }, [threadId]);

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
    if (
      chronologicalSuggestions.length > 0 ||
      suggestionDraft.generating ||
      activeBotMessages.length > 0 ||
      runningTurn
    ) {
      feedEndRef.current?.scrollIntoView({block: 'end'});
    }
  }, [
    chronologicalSuggestions.length,
    suggestionDraft.generating,
    activeBotMessages.length,
    runningTurn?.streamText,
  ]);

  const intentCodePoints = countCodePoints(suggestionDraft.intent);
  const intentOverLimit = intentCodePoints > MAX_SUGGESTION_INTENT_CODE_POINTS;
  const intentNearLimit = !intentOverLimit && intentCodePoints >= 900;
  const bindingBlocked = refreshingBinding || Boolean(bindingRefreshError);
  const canTriggerCardAction =
    Boolean(threadId) && boundToThread && !suggestionDraft.generating && !bindingBlocked;
  const canGenerate = canTriggerCardAction && !intentOverLimit;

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

  function triggerBotChatSend(overridePrompt?: string) {
    const trimmed = (overridePrompt ?? chatDraft).trim();
    if (!trimmed || runningTurn) return;
    if (overridePrompt !== undefined) {
      globalBot.updateDraft(storageScopeKey, overridePrompt);
    }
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

  function handleStarterSelect(prompt: string) {
    setMode('chat');
    triggerBotChatSend(prompt);
  }

  const isEffectiveChatMode = mode === 'chat' || !boundToThread;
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

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (isEffectiveChatMode) triggerBotChatSend();
      else if (canGenerate) triggerGenerate();
    }
  }

  function handlePrimarySubmit() {
    if (isEffectiveChatMode) triggerBotChatSend();
    else if (canGenerate) triggerGenerate();
  }

  function handleCancelCurrent() {
    if (isEffectiveChatMode) {
      if (runningTurn) void globalBot.cancelScopedTurn(runningTurn.chatId);
    } else if (threadId) {
      onCancelGenerate(threadId);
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
        ? '群聊暂不提供回复建议，可切换「对话」直接向数字员工提问。'
        : '当前对话尚未入库，同步完成后自动启用回复建议。'
      : '请选择左侧会话，或直接切换「对话」向数字员工提问。';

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
    (boundToThread && (chronologicalSuggestions.length > 0 || suggestionDraft.generating)) ||
    activeBotMessages.length > 0 ||
    Boolean(runningTurn);

  return (
    <div className="chat-bot-pane" data-chat-scope-key={storageScopeKey}>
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

          {boundToThread && chronologicalSuggestions.length > 0 && (
            <div className="chat-bot-turns" aria-live="polite">
              {chronologicalSuggestions.map(record => {
                const customIntent = record.userIntent.trim();
                const userLabel =
                  customIntent ||
                  (record.metadata?.metrics?.deepMode ? '深度策略重拟' : '生成双语回复建议');
                return (
                  <div key={record.id} className="chat-bot-turn">
                    <div className={`chat-bot-user-bubble${customIntent ? '' : ' is-trigger'}`}>
                      {userLabel}
                    </div>
                    <ChatSuggestionResultBlock
                      visibleSuggestion={record}
                      canGenerate={canTriggerCardAction}
                      canShowFillAction={canShowFillAction}
                      canFillQuickReplyTarget={canFillQuickReplyTarget}
                      usePrimaryGenerateBtn={usePrimaryGenerateBtn}
                      activeFill={activeFill}
                      copiedKey={copiedKey}
                      copiedFieldKey={copiedFieldKey}
                      usedLineKeys={usedLineKeys}
                      onTriggerGenerate={triggerGenerate}
                      onCopyField={onCopyField}
                      onCopyOption={onCopyOption}
                      onFillOption={onFillOption}
                    />
                  </div>
                );
              })}
            </div>
          )}

          {boundToThread && suggestionDraft.generating && (
            <div className="chat-bot-turn is-generating">
              <div className={`chat-bot-user-bubble${pendingBubbleIsTrigger ? ' is-trigger' : ''}`}>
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
            </div>
          )}

          {(activeBotMessages.length > 0 || runningTurn) && (
            <div className="gbot-feed chat-bot-messages">
              {activeBotMessages.map(msg => (
                <div
                  key={msg.id}
                  className={`gbot-msg is-${msg.role}${msg.status === 'error' ? ' is-error' : ''}`}
                >
                  {msg.role === 'user' ? (
                    <div className="gbot-msg-user pre-wrap">{msg.content}</div>
                  ) : (
                    <div className="gbot-msg-assistant">
                      <div className="gbot-msg-head">
                        <span>{globalBot.activeBot?.name ?? '数字员工'}</span>
                        <time className="bot-tabular">{msg.createdAt.slice(11, 16)}</time>
                      </div>
                      <BotExecutionTraceBar trace={msg.trace}/>
                      <BotMarkdown content={msg.content}/>
                    </div>
                  )}
                </div>
              ))}
              {runningTurn && (
                <div className="gbot-msg is-assistant is-running" role="status">
                  <div className="gbot-msg-head">
                    <span>{globalBot.activeBot?.name ?? '数字员工'}</span>
                    <span>{runningTurn.status}</span>
                  </div>
                  <BotExecutionTraceBar liveSteps={runningTurn.toolCalls} liveStatus={runningTurn.status}/>
                  {runningTurn.streamText && <BotMarkdown content={runningTurn.streamText}/>}
                </div>
              )}
            </div>
          )}

          {!hasAnyStreamItems && (
            contextLoading && !hasEffectiveContext ? (
              <p className="chat-rp-empty-line" role="status">正在读取历史建议…</p>
            ) : (
              <div className="gbot-empty is-starter">
                <p>
                  {!thread
                    ? noThreadHint
                    : detached
                      ? '已脱离当前聊天，直接输入问题即可通用问询。'
                      : '输入回复意图或直接回车，按当前聊天自动匹配语种生成双语方案。'}
                </p>
                <BotStarterCards
                  compact
                  cards={starterCards}
                  disabled={Boolean(runningTurn)}
                  onSelect={handleStarterSelect}
                />
              </div>
            )
          )}
          <div ref={feedEndRef}/>
        </div>
      </div>

      <div className="chat-rp-dock">
        {qrOpen && (
          <div
            ref={qrPopoverRef}
            className="chat-qr-popover"
            role="dialog"
            aria-label="快捷话术"
          >
            <div className="chat-qr-popover-head">
              <strong>快捷话术</strong>
              <span className="chat-rp-subcount">{chatPrefs.quickReplies.length} 条</span>
            </div>
            {quickReplyError && (
              <div className="chat-rp-alert" role="alert">
                <span>{quickReplyError}</span>
              </div>
            )}
            <div className="chat-qr-popover-list">
              {chatPrefs.quickReplies.length === 0 ? (
                <p className="chat-rp-empty-line">暂无快捷话术</p>
              ) : (
                <ul className="chat-rp-qr-list">
                  {chatPrefs.quickReplies.map(reply => {
                    const copied = copiedFieldKey === `qr:${reply.id}`;
                    const filling = activeFill?.kind === 'quickReply' && activeFill.key === reply.id;
                    return (
                      <li key={reply.id} className="chat-rp-qr-item">
                        <div className="chat-rp-qr-top">
                          <strong className="chat-rp-qr-title" title={reply.title}>{reply.title}</strong>
                          <div className="chat-rp-qr-actions">
                            {canShowFillAction && (
                              <button
                                type="button"
                                className="chat-rp-mini-btn"
                                disabled={Boolean(activeFill) || !canFillQuickReplyTarget}
                                title={!canFillQuickReplyTarget ? `请先在左侧选择 ${platformLabel} 对话` : undefined}
                                onClick={() => onFillReply(reply)}
                              >
                                {filling ? '填入中…' : '填入'}
                              </button>
                            )}
                            <button
                              type="button"
                              className="chat-rp-mini-btn"
                              onClick={() => onCopyField(`qr:${reply.id}`, reply.content, '话术')}
                            >
                              {copied ? '已复制' : '复制'}
                            </button>
                            <button
                              type="button"
                              className="icon-btn chat-rp-qr-del"
                              aria-label={`删除话术 ${reply.title}`}
                              title="删除"
                              onClick={() => onDeleteQuickReply(reply.id)}
                            >
                              <Trash size={13} aria-hidden/>
                            </button>
                          </div>
                        </div>
                        <p className="chat-rp-qr-preview">{reply.content}</p>
                      </li>
                    );
                  })}
                </ul>
              )}

              {addingReply ? (
                <form className="chat-rp-qr-form" onSubmit={onAddQuickReplySubmit}>
                  <label className="chat-rp-field">
                    <span>标题</span>
                    <input
                      type="text"
                      required
                      maxLength={MAX_QUICK_REPLY_TITLE_LENGTH}
                      value={newReplyTitle}
                      onChange={e => onSetNewReplyTitle(e.target.value)}
                      placeholder="如：确认付款方式"
                      autoComplete="off"
                    />
                  </label>
                  <label className="chat-rp-field">
                    <span>内容</span>
                    <textarea
                      rows={2}
                      required
                      maxLength={MAX_QUICK_REPLY_CONTENT_LENGTH}
                      value={newReplyContent}
                      onChange={e => onSetNewReplyContent(e.target.value)}
                      placeholder="输入常用回复内容…"
                    />
                  </label>
                  <div className="chat-rp-form-actions">
                    <Btn
                      quiet
                      onClick={() => {
                        onSetAddingReply(false);
                        onSetNewReplyTitle('');
                        onSetNewReplyContent('');
                        onClearQuickReplyError();
                      }}
                    >
                      取消
                    </Btn>
                    <Btn
                      type="submit"
                      className="chat-rp-outline-btn"
                      disabled={!newReplyTitle.trim() || !newReplyContent.trim()}
                    >
                      保存话术
                    </Btn>
                  </div>
                </form>
              ) : (
                chatPrefs.quickReplies.length < MAX_QUICK_REPLIES && (
                  <button
                    type="button"
                    className="chat-rp-add-qr-btn"
                    onClick={() => onSetAddingReply(true)}
                  >
                    <Plus size={13} aria-hidden/>
                    <span>新增话术</span>
                  </button>
                )
              )}
            </div>
          </div>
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
            {qrOpen ? <CaretDown size={11} aria-hidden/> : <CaretUp size={11} aria-hidden/>}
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
                {boundToThread ? <LinkSimple size={13} aria-hidden/> : <LinkBreak size={13} aria-hidden/>}
              </button>
            </div>
          )}
        </div>

        <div className="chat-rp-dock-composer">
          <div className="chat-rp-suggest-composer">
            <textarea
              className="chat-rp-intent-input"
              rows={2}
              value={inputValue}
              onChange={e => handleComposerChange(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={
                isEffectiveChatMode
                  ? (!globalBot.desktopOnline
                      ? GLOBAL_BOT_OFFLINE_COPY.placeholder
                      : '向数字员工提问、查客户历史或下达指令…（Enter 发送）')
                  : '可选：说意图，回车直接发进流里生成建议…'
              }
              aria-label={isEffectiveChatMode ? '向数字员工发送消息' : '回复意图'}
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
                    title={isEffectiveChatMode ? '发送消息（Enter）' : '生成双语回复建议（Enter）'}
                    aria-label={isEffectiveChatMode ? '发送消息' : '生成回复方案'}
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
