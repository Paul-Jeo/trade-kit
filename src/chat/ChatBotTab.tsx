import {useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent} from 'react';
import {Link} from 'react-router-dom';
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
import {BotMarkdown} from '../shared/BotMarkdown';
import {BotQuickActionModal} from '../shared/BotQuickActionModal';
import {useSession} from '../shared/Accounts';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {isBotInternalSurfaceAllowed} from '../shared/bot-orchestration-state';
import {useGlobalBot} from '../shared/GlobalBotContext';
import {GLOBAL_BOT_OFFLINE_COPY, resolveEffectiveScopedModel} from '../shared/global-bot-state';
import {usePresentationMode} from '../shared/presentation-mode';
import {
  ProviderAccountBadge,
  ProviderModelPicker,
  pickActiveAccount,
} from '../shared/ProviderModelPicker';
import {useStore} from '../shared/store-context';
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
  resolveSuggestionBlocked,
  suggestionGeneratingLabel,
  type SuggestionDraftState,
  type SuggestionGenerateOptions,
} from './chat-right-panel-state';
import {
  CHAT_FOREIGN_LANGUAGE_OPTIONS,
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
  visibleSuggestion,
  suggestionDraft,
  targetLang,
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
  onTargetLangChange,
  onSelectSuggestion,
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
  visibleSuggestion: ChatSuggestionRecord | null;
  suggestionDraft: SuggestionDraftState;
  targetLang: ChatForeignLanguage;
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
  onTargetLangChange: (threadId: string, lang: ChatForeignLanguage) => void;
  onSelectSuggestion: (threadId: string, suggestionId: string) => void;
  onGenerateSuggestions: (
    threadId: string,
    lang: ChatForeignLanguage,
    options?: SuggestionGenerateOptions,
  ) => void;
  onCancelGenerate: (threadId: string) => void;
  onRetryBindingRefresh?: () => void;
}) {
  const globalBot = useGlobalBot();
  const {data, notify} = useStore();
  const {clientMode} = usePresentationMode();
  const {openAccess} = useSession();
  const [mode, setMode] = useState<ChatBotInputMode>('suggest');
  const [qrOpen, setQrOpen] = useState(false);
  const [quickActionOpen, setQuickActionOpen] = useState(false);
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
    if (activeBotMessages.length > 0 || runningTurn) {
      feedEndRef.current?.scrollIntoView({block: 'end'});
    }
  }, [activeBotMessages.length, runningTurn?.streamText]);

  const intentCodePoints = countCodePoints(suggestionDraft.intent);
  const intentOverLimit = intentCodePoints > MAX_SUGGESTION_INTENT_CODE_POINTS;
  const intentNearLimit = !intentOverLimit && intentCodePoints >= 900;
  const bindingBlocked = refreshingBinding || Boolean(bindingRefreshError);
  const canGenerate =
    Boolean(threadId) && boundToThread && !suggestionDraft.generating && !intentOverLimit && !bindingBlocked;

  function triggerGenerate(extra: SuggestionGenerateOptions = {}) {
    if (!threadId) return;
    onGenerateSuggestions(threadId, targetLang, {
      provider: effectiveModel.provider,
      model: effectiveModel.modelCap.id,
      accountId: activeProviderAccount?.id ?? null,
      effort: effectiveModel.effort,
      thinkingEnabled: effectiveModel.thinkingEnabled,
      ...extra,
    });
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

  const isEffectiveChatMode = mode === 'chat' || !boundToThread;
  const isGeneratingCurrent = isEffectiveChatMode ? Boolean(runningTurn) : suggestionDraft.generating;
  const inputValue = isEffectiveChatMode ? chatDraft : suggestionDraft.intent;
  const blockedInfo = resolveSuggestionBlocked(visibleSuggestion);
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
    if (isEffectiveChatMode && runningTurn) {
      void globalBot.cancelScopedTurn(runningTurn.chatId);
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
        ? '群聊暂不提供回复建议，可切换「对话」直接向 Bot 提问。'
        : '当前对话尚未入库，同步完成后自动启用回复建议。'
      : '请选择左侧会话，或直接切换「对话」向 Bot 提问。';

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
              <span>{suggestionDraft.error}</span>
              <Btn
                quiet
                disabled={!canGenerate}
                onClick={() =>
                  triggerGenerate({
                    deepMode: suggestionDraft.lastDeepMode || undefined,
                    forceTakeover: suggestionDraft.lastForceTakeover || undefined,
                  })
                }
              >
                {refreshingBinding ? '同步中…' : '重试'}
              </Btn>
            </div>
          )}

          {scopeError && (
            <div className="chat-rp-alert" role="alert">
              <span>{scopeError}</span>
              <Btn quiet onClick={() => void globalBot.loadScopedChat(activeScopeKey)}>重试</Btn>
            </div>
          )}

          {boundToThread && visibleSuggestion && (
            <ChatSuggestionResultBlock
              threadId={threadId}
              recentSuggestions={recentSuggestions}
              visibleSuggestion={visibleSuggestion}
              canGenerate={canGenerate}
              canShowFillAction={canShowFillAction}
              canFillQuickReplyTarget={canFillQuickReplyTarget}
              usePrimaryGenerateBtn={usePrimaryGenerateBtn}
              activeFill={activeFill}
              copiedKey={copiedKey}
              copiedFieldKey={copiedFieldKey}
              usedLineKeys={usedLineKeys}
              onSelectSuggestion={onSelectSuggestion}
              onTriggerGenerate={triggerGenerate}
              onCopyField={onCopyField}
              onCopyOption={onCopyOption}
              onFillOption={onFillOption}
            />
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
                        <span>{globalBot.activeBot?.name ?? 'Vela Bot'}</span>
                        <time className="bot-tabular">{msg.createdAt.slice(11, 16)}</time>
                      </div>
                      <BotMarkdown content={msg.content}/>
                    </div>
                  )}
                </div>
              ))}
              {runningTurn && (
                <div className="gbot-msg is-assistant is-running" role="status">
                  <div className="gbot-msg-head">
                    <span>{globalBot.activeBot?.name ?? 'Vela Bot'}</span>
                    <span>{runningTurn.status}</span>
                  </div>
                  {runningTurn.streamText && <BotMarkdown content={runningTurn.streamText}/>}
                </div>
              )}
              <div ref={feedEndRef}/>
            </div>
          )}

          {!visibleSuggestion && activeBotMessages.length === 0 && !runningTurn && (
            contextLoading && !hasEffectiveContext ? (
              <p className="chat-rp-empty-line" role="status">正在读取历史建议…</p>
            ) : !suggestionDraft.generating ? (
              <div className="gbot-empty">
                <p>
                  {!thread
                    ? noThreadHint
                    : detached
                      ? '已脱离当前聊天，直接输入问题即可通用问询。'
                      : '输入回复意图按回车生成双语方案，或切换「对话」向 Bot 查客户历史与下单协助。'}
                </p>
              </div>
            ) : null
          )}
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
          <div className="row-actions">
            <button
              ref={qrTriggerRef}
              type="button"
              className="chat-qr-trigger-btn"
              aria-expanded={qrOpen}
              onClick={() => setQrOpen(prev => !prev)}
            >
              <span>快捷话术 ({chatPrefs.quickReplies.length})</span>
              {qrOpen ? <CaretDown size={11} aria-hidden/> : <CaretUp size={11} aria-hidden/>}
            </button>
            {thread && !thread.isGroup && globalBot.enabled && isBotInternalSurfaceAllowed({clientMode, openAccess}) && (
              <button
                type="button"
                className="chat-qa-trigger-btn"
                onClick={() => setQuickActionOpen(true)}
              >
                快捷绑定
              </button>
            )}
          </div>

          {threadId && (
            <select
              className="chat-rp-lang-select"
              aria-label="建议目标语种"
              value={targetLang}
              disabled={suggestionDraft.generating}
              onChange={e => onTargetLangChange(threadId, e.target.value as ChatForeignLanguage)}
            >
              {CHAT_FOREIGN_LANGUAGE_OPTIONS.map(option => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </select>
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
                      : '向 Bot 提问、查客户历史或下达指令…（Enter 发送）')
                  : '可选：补充回复意图，回车生成双语方案…'
              }
              aria-label={isEffectiveChatMode ? '向 Bot 发送消息' : '回复意图'}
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

                {threadId && (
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
                )}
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
                    title={isEffectiveChatMode ? '发送消息（Enter）' : (visibleSuggestion ? '重新生成回复方案（Enter）' : '生成回复方案（Enter）')}
                    aria-label={isEffectiveChatMode ? '发送消息' : (visibleSuggestion ? '重新生成回复方案' : '生成回复方案')}
                    onClick={handlePrimarySubmit}
                  >
                    <ArrowUp size={14} weight="bold" aria-hidden="true"/>
                  </button>
                )}
              </div>
            </div>

            <div className="chat-rp-copilot-footer">
              <div className="chat-rp-copilot-footer-left">
                {suggestionDraft.generating ? (
                  <span className="chat-rp-generating-label" role="status">
                    {generatingLabel}
                  </span>
                ) : !isEffectiveChatMode && visibleSuggestion && !blockedInfo ? (
                  <button
                    type="button"
                    className="chat-rp-deep-link"
                    disabled={!canGenerate}
                    onClick={() => triggerGenerate({deepMode: true})}
                    title="结合全部策略卡与资料库检索重新起草"
                  >
                    深度策略重拟
                  </button>
                ) : (
                  <Link className="chat-rp-deep-link" to="/settings?section=ai-accounts">
                    管理模型账号
                  </Link>
                )}
              </div>

              <ProviderAccountBadge
                provider={effectiveModel.provider}
                summary={providerSummary}
                activeAccount={activeProviderAccount}
                desktopAvailable={globalBot.desktopOnline}
                disabled={isGeneratingCurrent}
                placement="up"
                manageHref="/settings?section=ai-accounts"
                onSelectAccount={accountId => {
                  void botDesktopClient.selectProviderAccount({
                    provider: effectiveModel.provider,
                    accountId,
                  });
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {quickActionOpen && thread && !thread.isGroup && (
        <BotQuickActionModal
          targetModule="chat"
          objectId={thread.id}
          objectLabel={threadDisplayTitle(thread)}
          currentValues={{customerId: thread.customer?.name ?? ''}}
          customerOptions={(data.customers ?? [])
            .filter(c => !c.disabled)
            .map(c => ({id: c.id, name: c.name}))}
          onClose={() => setQuickActionOpen(false)}
          onApplied={() => {
            notify({text: '已通过快捷动作绑定客户', kind: 'success'});
            onRetryBindingRefresh?.();
          }}
        />
      )}
    </div>
  );
}
