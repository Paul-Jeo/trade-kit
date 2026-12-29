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
  ArrowLineLeft,
  ArrowLineRight,
  ArrowSquareOut,
  ArrowUp,
  Play,
  Plus,
  Robot,
  Stop,
  X,
} from '@phosphor-icons/react';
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
    bots,
    activeBot,
    selectBot,
    messagesByChat,
    workspaceLoaded,
    workspaceLoading,
    workspaceError,
    ensureWorkspaceLoaded,
    desktopOnline,
    providers,
    getDraft,
    updateDraft,
    isDetached,
    setDetached,
    getModelOverride,
    updateModelOverride,
    resolveChatForScope,
    loadScopedChat,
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
  const otherRunningCount = Object.values(runningTurnsByChat).filter(t => t.chatId !== activeChat?.id).length;

  const draft = getDraft(storageScopeKey);
  const scopeError = scopeErrorByKey[storageScopeKey] ?? '';
  const isLoadingScope = loadingScopeKey === (activeScopeKey ?? '__home__');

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
  }, [visible, workspaceLoaded, activeBot?.id, activeScopeKey, loadScopedChat]);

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

  const handleSend = () => {
    const trimmed = draft.trim();
    if (!trimmed || runningTurn) return;
    const parsedAutopilot = parseAutopilotChatCommand(trimmed);
    if (parsedAutopilot.matched && activeBot) {
      updateDraft(storageScopeKey, '');
      setAutopilotOpen(true);
      setAutopilotPreset({
        productName: parsedAutopilot.productName,
        region: parsedAutopilot.region,
        autoRun: Boolean(parsedAutopilot.productName),
        nonce: Date.now(),
      });
      return;
    }
    void sendScopedMessage({
      scopeKey: activeScopeKey,
      storageScopeKey,
      chatTitle: effectiveContext?.label ?? '全局对话',
      prompt: trimmed,
      contextSummary: !detached && effectiveContext
        ? [effectiveContext.label, effectiveContext.summary].filter(Boolean).join('；')
        : undefined,
    });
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
        aria-label="全局 Bot 侧栏"
        data-scope-key={storageScopeKey}
        data-dock={dock}
      >
        <div
          className={`gbot-pane-splitter${resizing ? ' is-dragging' : ''}`}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="拖动调整 Bot 侧栏宽度"
          aria-valuemin={GLOBAL_BOT_MIN_WIDTH}
          aria-valuemax={GLOBAL_BOT_MAX_WIDTH}
          aria-valuenow={width}
          title="拖动调整宽度，双击恢复默认（320px）"
          onPointerDown={handleStartResize}
          onDoubleClick={() => onChangeWidth(GLOBAL_BOT_DEFAULT_WIDTH, true)}
          onKeyDown={handleSplitterKeyDown}
        />

        <header className="gbot-head">
          <div className="gbot-head-title">
            <Robot size={15} className="gbot-head-icon" aria-hidden="true"/>
            {bots.length > 1 ? (
              <select
                className="gbot-bot-select"
                aria-label="切换 Bot"
                value={activeBot?.id ?? ''}
                onChange={e => selectBot(e.target.value)}
              >
                {bots.map(b => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            ) : (
              <span className="gbot-bot-name">{activeBot?.name ?? 'Vela Bot'}</span>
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
              {dock === 'right'
                ? <ArrowLineLeft size={15} aria-hidden="true"/>
                : <ArrowLineRight size={15} aria-hidden="true"/>}
            </button>
            <button
              type="button"
              className="icon-btn gbot-head-btn"
              title="展开到 Bots 完整工作台"
              aria-label="展开到 Bots 工作台"
              onClick={handleExpandToBots}
            >
              <ArrowSquareOut size={15} aria-hidden="true"/>
            </button>
            <button
              type="button"
              className="icon-btn gbot-head-btn"
              title="收起 Bot 侧栏"
              aria-label="收起 Bot 侧栏"
              onClick={onClose}
            >
              <X size={15} aria-hidden="true"/>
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
                  <X size={11} aria-hidden="true"/>
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="gbot-ctx-restore"
                onClick={() => setDetached(baseScopeKey, false)}
              >
                <Plus size={12} aria-hidden="true"/>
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

        {otherRunningCount > 0 && (
          <div className="gbot-bg-bar" role="status">
            <span>后台有 {otherRunningCount} 个对话仍在运行中</span>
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
          ) : workspaceLoading && !workspaceLoaded ? (
            <div className="gbot-empty" role="status">正在连接 Bot…</div>
          ) : scopeError ? (
            <div className="gbot-alert" role="alert">
              <span>{scopeError}</span>
              <Btn quiet onClick={() => void loadScopedChat(activeScopeKey)}>重试</Btn>
            </div>
          ) : isLoadingScope && activeMessages.length === 0 ? (
            <div className="gbot-empty" role="status">正在读取对话…</div>
          ) : activeMessages.length === 0 && !runningTurn ? (
            <div className="gbot-empty">
              <p>
                {detached
                  ? '已切换为通用对话，可直接提问或交办任务。'
                  : `已绑定「${effectiveContext?.label ?? '当前页'}」，切到其他对象时对话自动隔离。`}
              </p>
            </div>
          ) : (
            <div className="gbot-feed">
              {activeMessages.map(msg => (
                <div
                  key={msg.id}
                  className={`gbot-msg is-${msg.role}${msg.status === 'error' ? ' is-error' : ''}`}
                >
                  {msg.role === 'user' ? (
                    <div className="gbot-msg-user pre-wrap">{msg.content}</div>
                  ) : (
                    <div className="gbot-msg-assistant">
                      <div className="gbot-msg-head">
                        <span>{activeBot?.name ?? 'Vela Bot'}</span>
                        <time className="bot-tabular">
                          {msg.createdAt.slice(11, 16)}
                        </time>
                      </div>
                      <BotMarkdown content={msg.content}/>
                    </div>
                  )}
                </div>
              ))}
              {runningTurn && (
                <div className="gbot-msg is-assistant is-running" role="status">
                  <div className="gbot-msg-head">
                    <span>{activeBot?.name ?? 'Vela Bot'}</span>
                    <span>{runningTurn.status}</span>
                  </div>
                  {runningTurn.streamText && <BotMarkdown content={runningTurn.streamText}/>}
                </div>
              )}
              <div ref={feedEndRef}/>
            </div>
          )}
        </div>

        <div className="gbot-dock">
          <div className="gbot-composer-box">
            <textarea
              ref={composerRef}
              className="gbot-composer-input"
              rows={2}
              value={draft}
              onChange={e => updateDraft(storageScopeKey, e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={
                !desktopOnline
                  ? GLOBAL_BOT_OFFLINE_COPY.placeholder
                  : '向 Bot 提问、查客户历史或下达指令…（Enter 发送）'
              }
              aria-label="向 Bot 发送消息"
            />
            <div className="gbot-composer-bar">
              <div className="gbot-composer-bar-left">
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
                    disabled={!draft.trim() || !activeBot}
                    title="发送（Enter）"
                    aria-label="发送消息"
                    onClick={handleSend}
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
