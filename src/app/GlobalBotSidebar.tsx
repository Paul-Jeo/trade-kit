import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import {
  ArrowUp,
  Paperclip,
  Play,
  Stop,
} from '@phosphor-icons/react';
import {
  LinearAiNodeIcon,
  LinearCloseIcon,
  LinearDockSwapIcon,
  LinearExpandOutIcon,
  LinearGrip6Icon,
  LinearPlusIcon,
} from '../shared/LinearIcons';
import {BotAttachments, clipboardFiles, readBrowserFileAttachment} from '../shared/BotAttachments';
import {BotExecutionTraceBar} from '../shared/BotExecutionTraceBar';
import {BotStarterCards, resolveStarterCards} from '../shared/BotStarterCards';
import {readableError} from '../shared/ui-errors';
import {BotMarkdown} from '../shared/BotMarkdown';
import {BotOrchestrationPanel} from '../shared/BotOrchestrationPanel';
import {useCompany} from '../shared/current-company';
import {useGlobalBot} from '../shared/GlobalBotContext';
import {
  GLOBAL_BOT_DEFAULT_WIDTH,
  GLOBAL_BOT_MAX_WIDTH,
  GLOBAL_BOT_MIN_WIDTH,
  computeResizedGlobalBotWidth,
  type GlobalBotDock,
} from '../shared/global-bot-layout';
import {
  GLOBAL_BOT_OFFLINE_COPY,
  buildExpandToBotsUrl,
  deriveRouteBotContext,
  resolveEffectiveScopedModel,
} from '../shared/global-bot-state';
import {parseAutopilotChatCommand} from '../shared/prospect-autopilot-client';
import {
  ProspectAutopilotCard,
  type AutopilotLaunchPreset,
} from '../shared/ProspectAutopilotCard';
import {ProviderModelPicker} from '../shared/ProviderModelPicker';
import {useShellChrome} from '../shared/shell-chrome';
import {Btn, isImeComposing} from '../shared/ui';

const MOBILE_QUERY = '(max-width: 760px)';

export function GlobalBotSidebar({
  open,
  width,
  dock,
  resizing,
  onChangeWidth,
  onResizingChange,
  onToggleDock,
  onClose,
  mobileTriggerRef,
}: {
  open: boolean;
  width: number;
  dock: GlobalBotDock;
  resizing: boolean;
  onChangeWidth: (width: number, persist?: boolean) => void;
  onResizingChange: (resizing: boolean) => void;
  onToggleDock: () => void;
  onClose: () => void;
  mobileTriggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const {company} = useCompany();
  const {botContext, hasPageRightPanel} = useShellChrome();
  const [autopilotOpen, setAutopilotOpen] = useState(false);
  const [autopilotPreset, setAutopilotPreset] = useState<AutopilotLaunchPreset | null>(null);
  const {
    enabled,
    sessionKey,
    bots,
    activeBot,
    selectBot,
    chats,
    messagesByChat,
    workspaceLoaded,
    workspaceLoading,
    workspaceError,
    ensureWorkspaceLoaded,
    desktopOnline,
    providers,
    getDraft,
    getAttachments,
    updateAttachments,
    updateDraft,
    isDetached,
    setDetached,
    getModelOverride,
    updateModelOverride,
    resolveChatForScope,
    loadScopedChat,
    isScopeLoaded,
    loadingScopeKey,
    scopeErrorByKey,
    runningTurnsByChat,
    sendScopedMessage,
    cancelScopedTurn,
  } = useGlobalBot();

  const panelRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const widthRef = useRef(width);
  widthRef.current = width;

  const visible = enabled && open && !hasPageRightPanel;

  const fallbackContext = useMemo(
    () => deriveRouteBotContext(location.pathname, location.search),
    [location.pathname, location.search],
  );
  const effectiveContext = botContext ?? fallbackContext;
  const baseScopeKey = effectiveContext?.scopeKey ?? 'page:overview';
  const detached = isDetached(baseScopeKey);
  const activeScopeKey = detached ? null : baseScopeKey;
  const storageScopeKey = detached ? '__detached__' : baseScopeKey;

  const activeChat = resolveChatForScope(activeScopeKey);
  const activeMessages = activeChat ? (messagesByChat[activeChat.id] ?? []) : [];
  const runningTurn = activeChat ? (runningTurnsByChat[activeChat.id] ?? null) : null;
  const otherRunningTurns = Object.values(runningTurnsByChat).filter(t => t.chatId !== activeChat?.id);
  const otherRunningCount = otherRunningTurns.length;
  const primaryOtherRunning = otherRunningTurns[0] ?? null;
  const starterCards = useMemo(
    () =>
      resolveStarterCards({
        surface: 'sidebar',
        bot: activeBot,
        scopeKey: activeScopeKey,
        pathname: location.pathname,
      }),
    [activeBot, activeScopeKey, location.pathname],
  );

  const draft = getDraft(storageScopeKey);
  const attachmentKey = JSON.stringify([sessionKey, activeBot?.id, storageScopeKey]);
  const attachments = getAttachments(attachmentKey);
  const picker = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => { setNotice(''); }, [attachmentKey, runningTurn?.turnGen, otherRunningCount]);
  const addImages = async (files: File[]) => {
    if (!files.length || reading) return;
    setNotice('');
    setReading(true);
    try {
      if (files.length + attachments.length > 6) throw new Error('每条消息最多添加 6 张图片。');
      if (files.some(file => !/^image\/(png|jpeg|webp)$/.test(file.type))) throw new Error('请选择 PNG、JPG 或 WebP 图片。');
      const incoming = await Promise.all(files.map(readBrowserFileAttachment));
      updateAttachments(attachmentKey, [...attachments, ...incoming]);
    } catch (err) {
      setNotice(readableError(err instanceof Error ? err.message : '', '读取图片失败，请重试。'));
    } finally {
      setReading(false);
    }
  };
  const normalizedScopeKey = activeScopeKey ?? '__home__';
  const scopeError = scopeErrorByKey[normalizedScopeKey] ?? scopeErrorByKey[storageScopeKey] ?? '';
  const isLoadingScope =
    loadingScopeKey === normalizedScopeKey ||
    (workspaceLoaded && Boolean(activeBot) && !isScopeLoaded(activeScopeKey) && !scopeError);

  const modelOverride = getModelOverride(storageScopeKey);
  const effectiveModel = useMemo(
    () => resolveEffectiveScopedModel(activeBot, providers, modelOverride),
    [activeBot, providers, modelOverride],
  );

  useEffect(() => {
    if (!visible) return;
    if (!workspaceLoaded && !workspaceLoading) {
      void ensureWorkspaceLoaded();
    }
  }, [visible, workspaceLoaded, workspaceLoading, ensureWorkspaceLoaded]);

  useEffect(() => {
    if (!visible || !workspaceLoaded || !activeBot) return;
    void loadScopedChat(activeScopeKey);
  }, [visible, workspaceLoaded, activeBot?.id, activeScopeKey, loadScopedChat, runningTurn?.turnGen]);

  useEffect(() => {
    if (!visible) return;
    feedEndRef.current?.scrollIntoView({block: 'end'});
  }, [visible, activeMessages.length, runningTurn?.streamText]);

  // Mobile overlay Escape key & focus restoration on close.
  useEffect(() => {
    if (!visible) return;
    const isMobile = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(MOBILE_QUERY).matches
      : false;
    if (!isMobile) return;
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const rafId = requestAnimationFrame(() => composerRef.current?.focus({preventScroll: true}));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown);
      if (mobileTriggerRef.current) {
        mobileTriggerRef.current.focus({preventScroll: true});
      } else if (prevFocused && document.contains(prevFocused)) {
        prevFocused.focus({preventScroll: true});
      }
    };
  }, [visible, mobileTriggerRef]);

  if (!visible) return null;

  const isProspectingRoute = location.pathname.startsWith('/prospecting');

  const handleStartResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = widthRef.current;
    onResizingChange(true);
    const onMove = (moveEvent: PointerEvent) => {
      const next = computeResizedGlobalBotWidth({
        dock,
        startWidth,
        startX,
        currentX: moveEvent.clientX,
      });
      widthRef.current = next;
      onChangeWidth(next, false);
    };
    const onUp = () => {
      onResizingChange(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      onChangeWidth(widthRef.current, true);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleSplitterKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 16;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onChangeWidth(width + (dock === 'right' ? step : -step), true);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onChangeWidth(width + (dock === 'right' ? -step : step), true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      onChangeWidth(GLOBAL_BOT_DEFAULT_WIDTH, true);
    }
  };

  const handleSend = (overridePrompt?: string) => {
    const rawText = overridePrompt ?? draft;
    const trimmed = rawText.trim();
    if ((!trimmed && !attachments.length) || reading) return;
    if (runningTurn || otherRunningCount) {
      setNotice('上一条还在处理，消息已保留。');
      return;
    }
    setNotice('');
    if (overridePrompt !== undefined) {
      updateDraft(storageScopeKey, overridePrompt);
    }
    const parsedAutopilot = parseAutopilotChatCommand(trimmed);
    if (!attachments.length && parsedAutopilot.matched && (activeBot || !workspaceLoaded)) {
      updateDraft(storageScopeKey, '');
      setAutopilotOpen(true);
      setAutopilotPreset({
        productName: parsedAutopilot.productName,
        region: parsedAutopilot.region,
        autoRun: Boolean(parsedAutopilot.productName),
        nonce: Date.now(),
      });
      if (!workspaceLoaded) void ensureWorkspaceLoaded();
      return;
    }
    void sendScopedMessage({
      scopeKey: activeScopeKey,
      storageScopeKey,
      attachmentKey,
      chatTitle: effectiveContext?.label ?? '全局对话',
      prompt: trimmed,
      contextSummary: !detached && effectiveContext
        ? [effectiveContext.label, effectiveContext.summary].filter(Boolean).join('；')
        : undefined,
    });
  };

  const handleJumpRunningTurn = () => {
    if (!primaryOtherRunning) return;
    const targetChat = chats.find(c => c.id === primaryOtherRunning.chatId);
    navigate(buildExpandToBotsUrl(targetChat?.botId ?? activeBot?.id, primaryOtherRunning.chatId));
  };

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      handleSend();
    }
  };

  const handleExpandToBots = () => {
    navigate(buildExpandToBotsUrl(activeBot?.id, activeChat?.id));
  };

  const dockToggleLabel = dock === 'right' ? '停靠到左侧' : '停靠到右侧';

  return (
    <>
      <div className="global-bot-scrim" aria-hidden="true" onClick={onClose}/>
      <aside
        ref={panelRef}
        className={`global-bot-sidebar is-dock-${dock}${resizing ? ' is-resizing' : ''}`}
        aria-label="全局数字员工侧栏"
        data-scope-key={storageScopeKey}
        data-dock={dock}
      >
        <div
          className={`gbot-pane-splitter${resizing ? ' is-dragging' : ''}`}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="拖动调整数字员工侧栏宽度"
          aria-valuemin={GLOBAL_BOT_MIN_WIDTH}
          aria-valuemax={GLOBAL_BOT_MAX_WIDTH}
          aria-valuenow={width}
          title="拖动调整宽度，双击恢复默认（312px）"
          onPointerDown={handleStartResize}
          onDoubleClick={() => onChangeWidth(GLOBAL_BOT_DEFAULT_WIDTH, true)}
          onKeyDown={handleSplitterKeyDown}
        >
          <span className="gbot-grip-dots" aria-hidden="true">
            <LinearGrip6Icon/>
          </span>
        </div>

        <header className="gbot-head">
          <div className="gbot-head-title">
            <LinearAiNodeIcon size={16} className="gbot-head-icon"/>
            {bots.length > 1 ? (
              <select
                className="gbot-bot-select"
                aria-label="切换数字员工"
                value={activeBot?.id ?? ''}
                onChange={e => selectBot(e.target.value)}
              >
                {bots.map(b => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            ) : (
              <span className="gbot-bot-name">{activeBot?.name ?? '数字员工'}</span>
            )}
          </div>

          <div className="gbot-head-actions">
            <button
              type="button"
              className="icon-btn gbot-head-btn gbot-dock-toggle"
              title={dockToggleLabel}
              aria-label={dockToggleLabel}
              onClick={onToggleDock}
            >
              <LinearDockSwapIcon size={15}/>
            </button>
            <button
              type="button"
              className="icon-btn gbot-head-btn"
              title="展开到数字员工完整工作台"
              aria-label="展开到数字员工工作台"
              onClick={handleExpandToBots}
            >
              <LinearExpandOutIcon size={15}/>
            </button>
            <button
              type="button"
              className="icon-btn gbot-head-btn"
              title="收起数字员工侧栏"
              aria-label="收起数字员工侧栏"
              onClick={onClose}
            >
              <LinearCloseIcon size={15}/>
            </button>
          </div>
        </header>

        {effectiveContext && (
          <div className="gbot-ctx-bar">
            {!detached ? (
              <span className="gbot-ctx-tag">
                <span className="gbot-ctx-tag-text" title={effectiveContext.label}>
                  {effectiveContext.label}
                </span>
                <button
                  type="button"
                  className="gbot-ctx-remove"
                  aria-label="移除当前对象上下文"
                  title="移除当前对象上下文（切换为通用对话）"
                  onClick={() => setDetached(baseScopeKey, true)}
                >
                  <LinearCloseIcon size={11}/>
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="gbot-ctx-restore"
                onClick={() => setDetached(baseScopeKey, false)}
              >
                <LinearPlusIcon size={12}/>
                <span>带入当前对象</span>
              </button>
            )}
            {isProspectingRoute && activeBot && (
              <button
                type="button"
                className={`gbot-autopilot-trigger${autopilotOpen ? ' is-active' : ''}`}
                aria-expanded={autopilotOpen}
                onClick={() => setAutopilotOpen(prev => !prev)}
              >
                <Play size={11} weight="fill" aria-hidden="true"/>
                <span>一键开发客户</span>
              </button>
            )}
          </div>
        )}

        {autopilotOpen && activeBot && (
          <ProspectAutopilotCard
            botId={activeBot.id}
            chatId={activeChat?.id ?? null}
            companyId={company.id}
            preset={autopilotPreset}
            onClose={() => setAutopilotOpen(false)}
            onCompleted={() => {
              if (activeChat) void loadScopedChat(activeScopeKey);
            }}
            onNavigate={path => navigate(path)}
          />
        )}

        {!desktopOnline && (
          <div className="gbot-offline-bar" role="status">
            <span>{GLOBAL_BOT_OFFLINE_COPY.banner}</span>
            <strong>{GLOBAL_BOT_OFFLINE_COPY.badge}</strong>
          </div>
        )}

        {otherRunningCount > 0 && primaryOtherRunning && (
          <div className="gbot-bg-bar bot-bg-capsule" role="status" data-bg-running-capsule="true">
            <button
              type="button"
              className="bot-bg-capsule-jump"
              onClick={handleJumpRunningTurn}
            >
              <span className="bot-bg-capsule-dot" aria-hidden="true"/>
              <span>后台有 {otherRunningCount} 个对话仍在运行 · 查看</span>
            </button>
            <button
              type="button"
              className="bot-bg-capsule-stop"
              aria-label="停止后台运行"
              onClick={() => void cancelScopedTurn(primaryOtherRunning.chatId)}
            >
              停止
            </button>
          </div>
        )}

        {activeChat && activeBot && (
          <BotOrchestrationPanel
            compact
            chatId={activeChat.id}
            managerBotId={activeBot.id}
            contextScopeKey={activeChat.contextScopeKey ?? activeScopeKey}
            bots={bots}
          />
        )}

        <div className="gbot-scroll">
          {workspaceError ? (
            <div className="gbot-alert" role="alert">
              <span>{workspaceError}</span>
              <Btn quiet onClick={() => void ensureWorkspaceLoaded()}>重试</Btn>
            </div>
          ) : !workspaceLoaded ? (
            <div className="gbot-empty" role="status">正在连接数字员工…</div>
          ) : scopeError ? (
            <div className="gbot-alert" role="alert">
              <span>{scopeError}</span>
              <Btn quiet onClick={() => void loadScopedChat(activeScopeKey)}>重试</Btn>
            </div>
          ) : isLoadingScope && activeMessages.length === 0 ? (
            <div className="gbot-empty" role="status">正在读取对话…</div>
          ) : activeMessages.length === 0 && !runningTurn ? (
            <div className="gbot-empty is-starter">
              <p>{detached ? '通用对话' : (effectiveContext?.label ?? '当前页')}</p>
              <BotStarterCards
                compact
                cards={starterCards}
                disabled={reading || !activeBot}
                onSelect={prompt => handleSend(prompt)}
              />
            </div>
          ) : (
            <div className="gbot-feed">
              {activeMessages.map(msg => (
                <div
                  key={msg.id}
                  className={`gbot-msg is-${msg.role}${msg.status === 'error' ? ' is-error' : ''}`}
                >
                  {msg.role === 'user' ? (
                    <div className="gbot-msg-user pre-wrap">
                      {msg.attachments?.map((item, index) => <div key={index}>{item.name}</div>)}
                      {msg.content}
                    </div>
                  ) : (
                    <div className="gbot-msg-assistant">
                      <div className="gbot-msg-head">
                        <span>{activeBot?.name ?? '数字员工'}</span>
                        <time className="bot-tabular">
                          {msg.createdAt.slice(11, 16)}
                        </time>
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
                    <span>{activeBot?.name ?? '数字员工'}</span>
                    <span>{runningTurn.status}</span>
                  </div>
                  <BotExecutionTraceBar liveSteps={runningTurn.toolCalls} liveStatus={runningTurn.status}/>
                  {runningTurn.streamText && <BotMarkdown content={runningTurn.streamText}/>}
                </div>
              )}
              <div ref={feedEndRef}/>
            </div>
          )}
        </div>

        <div className="gbot-dock">
          {notice && <div className="gbot-alert" role="status">{notice}</div>}
          <div className="gbot-composer-box">
            <input type="file" hidden multiple aria-label="选择图片" accept="image/png,image/jpeg,image/webp" ref={picker}
              onChange={e => {
                void addImages(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}/>
            <BotAttachments items={attachments} onChange={items => updateAttachments(attachmentKey, items)}/>
            <textarea
              ref={composerRef}
              className="gbot-composer-input"
              rows={2}
              value={draft}
              onChange={e => updateDraft(storageScopeKey, e.target.value)}
              onKeyDown={handleComposerKeyDown}
              onPaste={e => {
                const files = clipboardFiles(e.clipboardData);
                if (!files.length) return;
                e.preventDefault();
                void addImages(files);
              }}
              placeholder={
                !desktopOnline
                  ? GLOBAL_BOT_OFFLINE_COPY.placeholder
                  : '问进展、草拟邮件或核对单证'
              }
              aria-label="向数字员工发送消息"
            />
            <div className="gbot-composer-bar">
              <div className="gbot-composer-bar-left">
                <button type="button" className="icon-btn" aria-label="添加图片" title="添加图片"
                  disabled={reading} onClick={() => picker.current?.click()}>
                  <Paperclip size={14} aria-hidden="true"/>
                </button>
                <span className="gbot-scope-hint">
                  {detached ? '通用会话' : '上下文已隔离'}
                </span>
              </div>
              <div className="gbot-composer-bar-right">
                <ProviderModelPicker
                  providers={providers}
                  provider={effectiveModel.provider}
                  modelCap={effectiveModel.modelCap}
                  effort={effectiveModel.effort}
                  storedEffort={effectiveModel.storedEffort}
                  thinkingEnabled={effectiveModel.thinkingEnabled}
                  storedThinkingEnabled={effectiveModel.storedThinkingEnabled}
                  disabled={Boolean(runningTurn)}
                  placement="up"
                  align={dock === 'left' ? 'left' : 'right'}
                  onChange={(_pref, change) => updateModelOverride(storageScopeKey, change)}
                />
                {runningTurn ? (
                  <button
                    type="button"
                    className="gbot-send-btn is-stop"
                    title="停止生成"
                    aria-label="停止生成"
                    onClick={() => void cancelScopedTurn(runningTurn.chatId)}
                  >
                    <Stop size={12} weight="fill" aria-hidden="true"/>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="gbot-send-btn"
                    disabled={reading || (!draft.trim() && !attachments.length) || !activeBot}
                    title="发送（Enter）"
                    aria-label="发送消息"
                    onClick={() => handleSend()}
                  >
                    <ArrowUp size={14} weight="bold" aria-hidden="true"/>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
