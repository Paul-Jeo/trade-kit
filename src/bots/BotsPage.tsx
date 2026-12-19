import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  ChatCircleText,
  Check,
  Clock,
  DotsThree,
  FileText,
  GearSix,
  House,
  List,
  MagnifyingGlass,
  NotePencil,
  PaperPlaneTilt,
  Play,
  Plus,
  SlidersHorizontal,
  Stop,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  BotAutomation,
  BotAvatarKey,
  BotChatMessage,
  BotChatThread,
  BotMeResponse,
  BotOrderPrefillProposal,
  BotPolicy,
  BotProfile,
  BotReviewItem,
  BotReviewResponse,
  BotSilentFollowupHint,
  BotSilentFollowupsResponse,
} from '../bot-types';
import {CRM_STAGE_LABELS} from '../crm-domain';
import {useSession} from '../shared/Accounts';
import {
  BOT_EFFORT_OPTIONS,
  botDesktopClient,
  resolveBotSurfaceMode,
} from '../shared/bot-desktop-client';
import {
  BOTS_INVALIDATE_EVENT,
  appendBotChatMessage,
  botsSummaryStore,
  createBotAutomation,
  createBotChat,
  createBotProfile,
  createBotRun,
  deleteBotAutomation,
  deleteBotChat,
  deleteBotProfile,
  dispatchBotsInvalidate,
  fetchBotChatMessages,
  fetchBotMe,
  fetchBotPrefills,
  fetchBotReview,
  fetchBotSilentFollowups,
  fetchBotWorkspace,
  generateBotOperationId,
  updateBotAutomation,
  updateBotChat,
  updateBotProfile,
} from '../shared/bots-client';
import {useCrmStore} from '../shared/crm-store';
import {useStore} from '../shared/store-context';
import {Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  extractProfileHintEntries,
  formatRelativeBotTime,
  resolveActiveDrawerForLayout,
  resolveBotsLayoutMode,
  type BotsDrawerSide,
  type BotsLayoutMode,
} from './bots-layout';
import {BOT_AVATAR_OPTIONS, BotAvatarIcon, BotSettingsView} from './BotSettingsView';
import {formatPrefillRemainingTtl, resolveExistingPrefillOrderId} from './order-prefill-builder';

function threadChatUrl(platform: string, threadId: string): string {
  return `/chat?platform=${encodeURIComponent(platform)}&thread=${encodeURIComponent(threadId)}`;
}

function customerDetailUrl(customerId: string): string {
  return `/customers?customer=${encodeURIComponent(customerId)}`;
}

function effortShortLabel(effort: string): string {
  return BOT_EFFORT_OPTIONS.find(o => o.value === effort)?.label ?? '均衡中档';
}

export function BotsPage() {
  const {user} = useSession();
  const {data: workspaceData, notify} = useStore();
  const crm = useCrmStore();
  const desktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const leftDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
  const rightDrawerBtnRef = useRef<HTMLButtonElement | null>(null);

  const [layoutMode, setLayoutMode] = useState<BotsLayoutMode>(() =>
    typeof window !== 'undefined' ? resolveBotsLayoutMode(window.innerWidth - 224) : 'three-pane',
  );
  const [drawer, setDrawer] = useState<BotsDrawerSide>('none');
  const [rightTab, setRightTab] = useState<'home' | 'settings'>('home');

  // Workspace bots, chats & automations
  const [bots, setBots] = useState<BotProfile[]>([]);
  const [chats, setChats] = useState<BotChatThread[]>([]);
  const [automations, setAutomations] = useState<BotAutomation[]>([]);
  const [activeBotId, setActiveBotId] = useState<string | null>(null);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messagesByChat, setMessagesByChat] = useState<Record<string, BotChatMessage[]>>({});
  const [loadingMessages, setLoadingMessages] = useState(false);

  // Business items (shown in right pane "事项" when Bot has CRM/Prefill enabled)
  const [me, setMe] = useState<BotMeResponse | null>(null);
  const [review, setReview] = useState<BotReviewResponse | null>(null);
  const [prefills, setPrefills] = useState<BotOrderPrefillProposal[]>([]);
  const [silentFollowups, setSilentFollowups] = useState<BotSilentFollowupsResponse | null>(null);
  const [decidingIds, setDecidingIds] = useState<Record<string, boolean>>({});

  // Loading & error states
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');

  // Left pane search & inline rename
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingBotId, setRenamingBotId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [rightMenuOpen, setRightMenuOpen] = useState(false);

  // Chat composer & streaming turn state
  const [draft, setDraft] = useState('');
  const [runningChatId, setRunningChatId] = useState<string | null>(null);
  const [runningRunId, setRunningRunId] = useState<string | null>(null);
  const [runningStatus, setRunningStatus] = useState('');

  // Modals: New Bot & Automation editor
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [newBotName, setNewBotName] = useState('');
  const [newBotDesc, setNewBotDesc] = useState('');
  const [newBotAvatar, setNewBotAvatar] = useState<BotAvatarKey>('robot');
  const [newBotSoul, setNewBotSoul] = useState('');
  const [creatingBot, setCreatingBot] = useState(false);

  const [autoModalOpen, setAutoModalOpen] = useState(false);
  const [editingAuto, setEditingAuto] = useState<BotAutomation | null>(null);
  const [autoName, setAutoName] = useState('');
  const [autoPrompt, setAutoPrompt] = useState('');
  const [autoSchedule, setAutoSchedule] = useState<'daily' | 'manual'>('daily');
  const [autoTime, setAutoTime] = useState('12:00');
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [savingAuto, setSavingAuto] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now());

  const surfaceMode = resolveBotSurfaceMode(desktopState);
  const desktopReady = surfaceMode === 'desktop_ready';
  const codex = desktopState.codexAccounts;
  const activeCodexAccount = useMemo(
    () => codex.accounts.find(a => a.active && a.loggedIn) ?? codex.accounts.find(a => a.loggedIn) ?? null,
    [codex.accounts],
  );

  // Measure workspace width for responsive 3-pane / 2-pane / single-column
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncWidth = (width: number) => {
      if (!Number.isFinite(width) || width <= 0) return;
      const nextMode = resolveBotsLayoutMode(width);
      setLayoutMode(prev => (prev === nextMode ? prev : nextMode));
      setDrawer(prev => resolveActiveDrawerForLayout(nextMode, prev));
    };
    syncWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => syncWidth(el.clientWidth);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) syncWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const closeDrawer = useCallback((restoreFocus = true) => {
    setDrawer(prev => {
      if (prev === 'none') return prev;
      const side = prev;
      if (restoreFocus) {
        requestAnimationFrame(() => {
          if (side === 'left') leftDrawerBtnRef.current?.focus({preventScroll: true});
          else if (side === 'right') rightDrawerBtnRef.current?.focus({preventScroll: true});
        });
      }
      return 'none';
    });
  }, []);

  useEffect(() => {
    if (drawer === 'none') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      closeDrawer(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawer, closeDrawer]);

  const loadWorkspace = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    try {
      const [wsRes, meRes, reviewRes, prefillsRes, silentRes] = await Promise.all([
        fetchBotWorkspace(signal),
        fetchBotMe(signal).catch(() => null),
        fetchBotReview({}, signal).catch(() => null),
        fetchBotPrefills(signal).catch(() => null),
        fetchBotSilentFollowups(signal).catch(() => null),
      ]);
      if (signal?.aborted) return;
      setBots(wsRes.bots);
      setChats(wsRes.chats);
      setAutomations(wsRes.automations);
      if (meRes) {
        setMe(meRes);
        botsSummaryStore.applyFromMe(meRes);
      }
      if (reviewRes) {
        setReview(reviewRes);
        botsSummaryStore.setPendingReviewCount(reviewRes.pendingCount);
      }
      if (prefillsRes) setPrefills(prefillsRes.proposals ?? []);
      if (silentRes) setSilentFollowups(silentRes);

      setActiveBotId(prev => {
        if (prev && wsRes.bots.some(b => b.id === prev)) return prev;
        return wsRes.bots[0]?.id ?? null;
      });
    } catch (err) {
      if (signal?.aborted) return;
      setLoadError(readableError(err instanceof Error ? err.message : '', '暂时无法加载 Bots 工作台，请重试。'));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadWorkspace(controller.signal);
    if (desktopState.bridgePresent) {
      void botDesktopClient.refreshStatus();
      void botDesktopClient.getCodexAccounts();
      void botDesktopClient.listMcpServers();
      void botDesktopClient.getSchedulerStatus();
    }
    return () => controller.abort();
  }, [loadWorkspace, user.id, desktopState.bridgePresent]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onInvalidate = () => {
      void loadWorkspace();
    };
    window.addEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    return () => window.removeEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
  }, [loadWorkspace]);

  // Subscribe to live Codex chat turn status events
  useEffect(() => {
    return botDesktopClient.subscribeBotChatEvents(event => {
      if (event.kind === 'started' || event.kind === 'status') {
        setRunningRunId(event.runId);
        setRunningStatus(event.text || '正在思考…');
      }
    });
  }, []);

  const activeBot = useMemo(
    () => bots.find(b => b.id === activeBotId) ?? bots[0] ?? null,
    [bots, activeBotId],
  );

  const activeBotChats = useMemo(
    () => (activeBot ? chats.filter(c => c.botId === activeBot.id) : []),
    [chats, activeBot],
  );

  // Ensure activeChatId always belongs to activeBot
  useEffect(() => {
    if (!activeBot) {
      setActiveChatId(null);
      return;
    }
    if (activeChatId && activeBotChats.some(c => c.id === activeChatId)) return;
    const home = activeBotChats.find(c => c.isHome) ?? activeBotChats[0] ?? null;
    setActiveChatId(home?.id ?? null);
  }, [activeBot?.id, activeBotChats, activeChatId]);

  const activeChat = useMemo(
    () => activeBotChats.find(c => c.id === activeChatId) ?? activeBotChats[0] ?? null,
    [activeBotChats, activeChatId],
  );

  // Load messages when switching chat threads
  useEffect(() => {
    if (!activeChat) return;
    const chatId = activeChat.id;
    const controller = new AbortController();
    setLoadingMessages(true);
    fetchBotChatMessages(chatId, controller.signal)
      .then(res => {
        if (controller.signal.aborted) return;
        setMessagesByChat(prev => ({...prev, [chatId]: res.messages}));
      })
      .catch(() => {
        /* ignore transient load errors; user can retry */
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMessages(false);
      });
    return () => controller.abort();
  }, [activeChat?.id]);

  const activeMessages = activeChat ? (messagesByChat[activeChat.id] ?? []) : [];

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({behavior: 'smooth', block: 'end'});
  }, [activeMessages.length, runningChatId]);

  const activeBotAutomations = useMemo(
    () => (activeBot ? automations.filter(a => a.botId === activeBot.id) : []),
    [automations, activeBot],
  );

  const filteredBots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return bots;
    return bots.filter(b =>
      b.name.toLowerCase().includes(q) ||
      b.description.toLowerCase().includes(q) ||
      chats.some(c => c.botId === b.id && c.title.toLowerCase().includes(q)),
    );
  }, [bots, chats, searchQuery]);

  // Pending business items for Bots with CRM / Order Prefill enabled
  const activePendingPrefills = useMemo(() => {
    if (!activeBot?.capabilities.orderPrefill) return [];
    return prefills.filter(p => {
      const existing = resolveExistingPrefillOrderId(workspaceData, p);
      if (existing) return false;
      const ttl = formatPrefillRemainingTtl(p.expiresAt, p.expired, nowMs);
      return !ttl.isExpired && (p.state === 'completed' || p.state === 'needs_review');
    });
  }, [activeBot?.capabilities.orderPrefill, prefills, workspaceData, nowMs]);

  const activePendingReviewItems = useMemo(() => {
    if (!activeBot?.capabilities.crmSync || !review) return [];
    return review.items.slice(0, 8);
  }, [activeBot?.capabilities.crmSync, review]);

  const activeSilentHints = useMemo(() => {
    if (!activeBot?.capabilities.crmSync || !silentFollowups) return [];
    return silentFollowups.hints.slice(0, 5);
  }, [activeBot?.capabilities.crmSync, silentFollowups]);

  const totalItemsCount =
    activePendingPrefills.length + activePendingReviewItems.length + activeSilentHints.length;

  // ===== Actions =====

  const startRenameBot = (bot: BotProfile) => {
    setRenamingBotId(bot.id);
    setRenameDraft(bot.name);
    setRightMenuOpen(false);
  };

  const commitRenameBot = async (bot: BotProfile) => {
    const trimmed = renameDraft.trim();
    setRenamingBotId(null);
    if (!trimmed || trimmed === bot.name) return;
    try {
      const updated = await updateBotProfile(bot.id, {name: trimmed});
      setBots(prev => prev.map(b => (b.id === updated.id ? updated : b)));
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '重命名失败，请重试。'));
    }
  };

  const handleCreateBot = async () => {
    const name = newBotName.trim();
    if (!name || creatingBot) return;
    setCreatingBot(true);
    setActionError('');
    try {
      const res = await createBotProfile({
        name,
        description: newBotDesc.trim(),
        avatar: newBotAvatar,
        soul: newBotSoul.trim(),
        presetKind: 'custom',
      });
      setBots(prev => [...prev, res.bot]);
      setChats(prev => [...prev, res.homeChat]);
      setMessagesByChat(prev => ({...prev, [res.homeChat.id]: []}));
      setActiveBotId(res.bot.id);
      setActiveChatId(res.homeChat.id);
      setRightTab('home');
      setNewBotOpen(false);
      setNewBotName('');
      setNewBotDesc('');
      setNewBotAvatar('robot');
      setNewBotSoul('');
      if (layoutMode === 'single-column') closeDrawer(false);
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '创建 Bot 失败，请重试。'));
    } finally {
      setCreatingBot(false);
    }
  };

  const handleUpdateActiveBot = async (
    patch: Partial<
      Pick<
        BotProfile,
        'name' | 'description' | 'avatar' | 'model' | 'reasoningEffort' | 'paused' | 'soul' | 'memory' | 'enabledMcpIds' | 'capabilities'
      >
    >,
  ) => {
    if (!activeBot) return;
    const updated = await updateBotProfile(activeBot.id, patch);
    setBots(prev => prev.map(b => (b.id === updated.id ? updated : b)));
  };

  const handleDeleteActiveBot = async () => {
    if (!activeBot) return;
    const removedId = activeBot.id;
    await deleteBotProfile(removedId);
    setBots(prev => {
      const next = prev.filter(b => b.id !== removedId);
      setActiveBotId(next[0]?.id ?? null);
      return next;
    });
    setChats(prev => prev.filter(c => c.botId !== removedId));
    setAutomations(prev => prev.filter(a => a.botId !== removedId));
    setRightTab('home');
    setRightMenuOpen(false);
  };

  const handleCreateChat = async (bot: BotProfile) => {
    setActionError('');
    try {
      const existingCount = chats.filter(c => c.botId === bot.id && !c.isHome).length;
      const created = await createBotChat(bot.id, `会话 ${existingCount + 1}`);
      setChats(prev => [...prev, created]);
      setMessagesByChat(prev => ({...prev, [created.id]: []}));
      setActiveBotId(bot.id);
      setActiveChatId(created.id);
      setRightMenuOpen(false);
      requestAnimationFrame(() => composerRef.current?.focus());
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '新建会话失败，请重试。'));
    }
  };

  const handleDeleteOrClearChat = async (chat: BotChatThread) => {
    setActionError('');
    try {
      await deleteBotChat(chat.id);
      if (chat.isHome) {
        setMessagesByChat(prev => ({...prev, [chat.id]: []}));
        setChats(prev =>
          prev.map(c =>
            c.id === chat.id
              ? {...c, codexThreadId: null, lastMessagePreview: '', lastMessageAt: null}
              : c,
          ),
        );
      } else {
        setChats(prev => prev.filter(c => c.id !== chat.id));
        setMessagesByChat(prev => {
          const next = {...prev};
          delete next[chat.id];
          return next;
        });
        if (activeChatId === chat.id) {
          const fallback = chats.find(c => c.botId === chat.botId && c.id !== chat.id);
          setActiveChatId(fallback?.id ?? null);
        }
      }
      setRightMenuOpen(false);
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '删除会话失败，请重试。'));
    }
  };

  const runTurnInChat = async (bot: BotProfile, chat: BotChatThread, promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || runningChatId) return;
    if (bot.paused) {
      setActionError(`「${bot.name}」当前已暂停，请在右侧设置中开启后再发消息。`);
      return;
    }
    setActionError('');

    // 1. Persist user message immediately
    let currentChat = chat;
    try {
      const savedUser = await appendBotChatMessage(chat.id, {
        role: 'user',
        content: trimmed,
        status: 'done',
      });
      currentChat = savedUser.chat;
      setChats(prev => prev.map(c => (c.id === currentChat.id ? currentChat : c)));
      setMessagesByChat(prev => ({
        ...prev,
        [chat.id]: [...(prev[chat.id] ?? []), savedUser.message],
      }));
      // Auto-title generic non-home chat on first message
      if (!chat.isHome && /^会话\s+\d+$|^新会话$/.test(chat.title)) {
        const autoTitle = trimmed.replace(/\s+/g, ' ').slice(0, 24);
        if (autoTitle) {
          void updateBotChat(chat.id, {title: autoTitle})
            .then(renamed => setChats(prev => prev.map(c => (c.id === renamed.id ? renamed : c))))
            .catch(() => {});
        }
      }
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '发送消息失败，请重试。'));
      return;
    }

    // 2. Check desktop Codex availability
    if (!desktopState.bridgePresent || !desktopState.botChatSupported) {
      const fallbackText = '当前在浏览器打开，无法直接调用本机 Codex。请在电脑桌面端打开此会话继续。';
      const savedNotice = await appendBotChatMessage(chat.id, {
        role: 'assistant',
        content: fallbackText,
        status: 'error',
      }).catch(() => null);
      if (savedNotice) {
        setChats(prev => prev.map(c => (c.id === savedNotice.chat.id ? savedNotice.chat : c)));
        setMessagesByChat(prev => ({
          ...prev,
          [chat.id]: [...(prev[chat.id] ?? []), savedNotice.message],
        }));
      }
      return;
    }

    // 3. Execute real Codex CLI turn on desktop
    setRunningChatId(chat.id);
    setRunningRunId(null);
    setRunningStatus('正在启动本机 Codex…');
    try {
      const result = await botDesktopClient.startBotChatTurn({
        chatId: chat.id,
        botName: bot.name,
        soul: bot.soul,
        memory: bot.memory,
        prompt: trimmed,
        codexThreadId: currentChat.codexThreadId,
        model: bot.model || null,
        effort: bot.reasoningEffort,
        enabledMcpIds: bot.enabledMcpIds,
      });

      const assistantContent = result.ok
        ? (result.text || '（已完成，无文本回复）')
        : (result.error || '未能获得回复，请检查「AI 提供商账号」中的 Codex 登录状态后重试。');
      const status = result.ok ? 'done' : /已取消/.test(assistantContent) ? 'cancelled' : 'error';

      const savedReply = await appendBotChatMessage(chat.id, {
        role: 'assistant',
        content: assistantContent,
        status,
        ...(result.codexThreadId ? {codexThreadId: result.codexThreadId} : {}),
      });
      setChats(prev => prev.map(c => (c.id === savedReply.chat.id ? savedReply.chat : c)));
      setMessagesByChat(prev => ({
        ...prev,
        [chat.id]: [...(prev[chat.id] ?? []), savedReply.message],
      }));
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '本机 Codex 对话执行失败，请重试。'));
    } finally {
      setRunningChatId(null);
      setRunningRunId(null);
      setRunningStatus('');
    }
  };

  const handleSendComposer = () => {
    if (!activeBot || !activeChat || !draft.trim() || runningChatId) return;
    const text = draft;
    setDraft('');
    void runTurnInChat(activeBot, activeChat, text);
  };

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSendComposer();
    }
  };

  const handleCancelTurn = () => {
    void botDesktopClient.cancelBotChatTurn(runningRunId ?? undefined);
  };

  // Automation modal & actions
  const openNewAutomationModal = () => {
    setEditingAuto(null);
    setAutoName('');
    setAutoPrompt('');
    setAutoSchedule('daily');
    setAutoTime('12:00');
    setAutoEnabled(true);
    setAutoModalOpen(true);
  };

  const openEditAutomationModal = (auto: BotAutomation) => {
    setEditingAuto(auto);
    setAutoName(auto.name);
    setAutoPrompt(auto.prompt);
    setAutoSchedule(auto.scheduleKind);
    setAutoTime(auto.localTime || '12:00');
    setAutoEnabled(auto.enabled);
    setAutoModalOpen(true);
  };

  const handleSaveAutomation = async () => {
    if (!activeBot || !autoName.trim() || savingAuto) return;
    setSavingAuto(true);
    setActionError('');
    try {
      if (editingAuto) {
        const updated = await updateBotAutomation(editingAuto.id, {
          name: autoName.trim(),
          prompt: autoPrompt.trim(),
          scheduleKind: autoSchedule,
          localTime: autoTime,
          enabled: autoEnabled,
        });
        setAutomations(prev => prev.map(a => (a.id === updated.id ? updated : a)));
      } else {
        const created = await createBotAutomation(activeBot.id, {
          name: autoName.trim(),
          prompt: autoPrompt.trim(),
          kind: 'custom_prompt',
          scheduleKind: autoSchedule,
          localTime: autoTime,
          enabled: autoEnabled,
        });
        setAutomations(prev => [...prev, created]);
      }
      setAutoModalOpen(false);
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '保存自动化任务失败，请重试。'));
    } finally {
      setSavingAuto(false);
    }
  };

  const handleDeleteAutomation = async (auto: BotAutomation) => {
    setSavingAuto(true);
    try {
      await deleteBotAutomation(auto.id);
      setAutomations(prev => prev.filter(a => a.id !== auto.id));
      setAutoModalOpen(false);
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '删除自动化失败，请重试。'));
    } finally {
      setSavingAuto(false);
    }
  };

  const handleRunAutomationNow = async (auto: BotAutomation) => {
    if (!activeBot) return;
    setActionError('');
    if (auto.kind === 'crm_daily') {
      if (!me || me.policy.approvedAccounts.length === 0) {
        setRightTab('settings');
        setActionError('请先在右侧「设置 → CRM 授权账号与定时」勾选至少一个聊天账号后再运行。');
        return;
      }
      const opId = generateBotOperationId('crm-auto');
      try {
        if (desktopReady && desktopState.schedulerSupported) {
          const res = await botDesktopClient.triggerOwnRun({operationId: opId, kind: 'crm_daily'});
          if (!res.ok) {
            setActionError(res.error || '未能启动 CRM 整理任务，请重试。');
            return;
          }
        } else {
          await createBotRun({operationId: opId, kind: 'crm_daily'});
        }
        const updated = await updateBotAutomation(auto.id, {markRun: true, lastStatus: '已发起整理'});
        setAutomations(prev => prev.map(a => (a.id === updated.id ? updated : a)));
        notify({text: `已发起「${auto.name}」，结果将汇总在右侧事项中`, kind: 'info'});
        dispatchBotsInvalidate('bots-automation-run');
      } catch (err) {
        setActionError(readableError(err instanceof Error ? err.message : '', '未能启动 CRM 整理，请重试。'));
      }
      return;
    }

    // Custom prompt automation: run directly in the Bot's Home Chat
    const homeChat = activeBotChats.find(c => c.isHome) ?? activeBotChats[0];
    if (!homeChat) return;
    setActiveChatId(homeChat.id);
    const prompt = auto.prompt.trim() || `请执行自动化任务：${auto.name}`;
    void updateBotAutomation(auto.id, {markRun: true, lastStatus: '已在主聊天运行'})
      .then(updated => setAutomations(prev => prev.map(a => (a.id === updated.id ? updated : a))))
      .catch(() => {});
    void runTurnInChat(activeBot, homeChat, prompt);
  };

  // CRM suggestion accept/ignore inside right-pane Items
  const handleDecideSuggestion = async (item: BotReviewItem, status: 'accepted' | 'rejected') => {
    const suggestion = item.tagSuggestion;
    if (!suggestion || decidingIds[suggestion.id]) return;
    setDecidingIds(prev => ({...prev, [suggestion.id]: true}));
    try {
      const profileVersion = crm.snapshot?.versions.profiles[item.customerId];
      const expectedVersions = profileVersion !== undefined ? {profiles: {[item.customerId]: profileVersion}} : {};
      await crm.execute(
        {
          opId: generateBotOperationId('tag'),
          expectedVersions,
          commands: [
            {
              kind: 'decide_suggestion',
              id: suggestion.id,
              evidenceVersion: suggestion.evidenceVersion,
              status,
            },
          ],
        },
        item.customerId,
      );
      dispatchBotsInvalidate('bots-item-decide');
      notify({
        text: status === 'accepted'
          ? `已采纳标签「${suggestion.payload.tagLabel}」`
          : `已忽略标签「${suggestion.payload.tagLabel}」`,
        kind: 'success',
      });
      await loadWorkspace();
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '未能保存处理结果，请重试。'));
    } finally {
      setDecidingIds(prev => {
        const next = {...prev};
        delete next[suggestion.id];
        return next;
      });
    }
  };

  const handlePolicySaved = (policy: BotPolicy) => {
    setMe(prev => (prev ? {...prev, policy} : prev));
  };

  // ===== Render Left Pane =====
  const leftPaneContent = (
    <div className="bots-orca-left">
      <div className="bots-orca-left-head">
        <span className="bots-orca-left-title">Bots</span>
        <div className="bots-orca-left-actions">
          <button
            type="button"
            className={`icon-btn${searchOpen ? ' is-active' : ''}`}
            aria-label="搜索 Bots"
            title="搜索"
            onClick={() => {
              setSearchOpen(prev => {
                if (prev) setSearchQuery('');
                return !prev;
              });
            }}
          >
            <MagnifyingGlass size={15} aria-hidden="true"/>
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="新建 Bot"
            title="新建 Bot"
            onClick={() => setNewBotOpen(true)}
          >
            <Plus size={15} aria-hidden="true"/>
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="bots-orca-search">
          <input
            type="search"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="搜索 Bot 或会话…"
            autoFocus
          />
        </div>
      )}

      <div className="bots-orca-list">
        {loading && bots.length === 0 ? (
          <p className="bots-orca-muted">正在加载…</p>
        ) : filteredBots.length === 0 ? (
          <div className="bots-orca-empty-left">
            <p>{searchQuery ? '没有匹配的 Bot' : '还没有 Bot'}</p>
            {!searchQuery && (
              <button type="button" className="btn primary" onClick={() => setNewBotOpen(true)}>
                <Plus size={14} aria-hidden="true"/>
                <span>新建 Bot</span>
              </button>
            )}
          </div>
        ) : (
          filteredBots.map(bot => {
            const isSelectedBot = activeBot?.id === bot.id;
            const botChats = chats.filter(c => c.botId === bot.id);
            const latestChat = [...botChats].sort(
              (a, b) => Date.parse(b.lastMessageAt || b.updatedAt) - Date.parse(a.lastMessageAt || a.updatedAt),
            )[0];
            const preview = latestChat?.lastMessagePreview || bot.description || '点击开始对话';
            const timeLabel = formatRelativeBotTime(latestChat?.lastMessageAt || bot.updatedAt, nowMs);
            const isRenaming = renamingBotId === bot.id;

            return (
              <div key={bot.id} className={`bots-orca-bot-group${isSelectedBot ? ' is-selected' : ''}`}>
                <div
                  className={`bots-orca-bot-card${isSelectedBot ? ' is-active' : ''}`}
                  onClick={() => {
                    setActiveBotId(bot.id);
                    const home = botChats.find(c => c.isHome) ?? botChats[0];
                    if (home) setActiveChatId(home.id);
                    if (layoutMode === 'single-column') closeDrawer(false);
                  }}
                >
                  <span className="bots-orca-avatar" aria-hidden="true">
                    <BotAvatarIcon avatar={bot.avatar} size={18}/>
                  </span>
                  <div className="bots-orca-bot-body">
                    <div className="bots-orca-bot-top">
                      {isRenaming ? (
                        <input
                          type="text"
                          className="bots-inline-rename-input"
                          value={renameDraft}
                          maxLength={60}
                          autoFocus
                          onClick={e => e.stopPropagation()}
                          onChange={e => setRenameDraft(e.target.value)}
                          onBlur={() => void commitRenameBot(bot)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitRenameBot(bot);
                            } else if (e.key === 'Escape') {
                              setRenamingBotId(null);
                            }
                          }}
                        />
                      ) : (
                        <strong
                          className="bots-orca-bot-name"
                          title="双击重命名"
                          onDoubleClick={e => {
                            e.stopPropagation();
                            startRenameBot(bot);
                          }}
                        >
                          {bot.name}
                        </strong>
                      )}
                      {!isRenaming && (
                        <span className="bots-orca-time bot-tabular">{timeLabel}</span>
                      )}
                    </div>
                    <p className="bots-orca-preview">{preview}</p>
                  </div>
                </div>

                {isSelectedBot && (
                  <ul className="bots-orca-thread-list" aria-label={`${bot.name} 的会话`}>
                    {botChats.map(chat => {
                      const activeThread = activeChat?.id === chat.id;
                      return (
                        <li key={chat.id} className="bots-orca-thread-item">
                          <button
                            type="button"
                            className={`bots-orca-thread-btn${activeThread ? ' is-active' : ''}`}
                            onClick={() => {
                              setActiveBotId(bot.id);
                              setActiveChatId(chat.id);
                              if (layoutMode === 'single-column') closeDrawer(false);
                            }}
                          >
                            {chat.isHome ? (
                              <House size={13} aria-hidden="true"/>
                            ) : (
                              <ChatCircleText size={13} aria-hidden="true"/>
                            )}
                            <span className="bots-orca-thread-title">{chat.title}</span>
                            <span className="bots-orca-time bot-tabular">
                              {formatRelativeBotTime(chat.lastMessageAt || chat.createdAt, nowMs)}
                            </span>
                          </button>
                          {!chat.isHome && (
                            <button
                              type="button"
                              className="bots-orca-thread-del"
                              aria-label={`删除 ${chat.title}`}
                              title="删除会话"
                              onClick={e => {
                                e.stopPropagation();
                                void handleDeleteOrClearChat(chat);
                              }}
                            >
                              <X size={12} aria-hidden="true"/>
                            </button>
                          )}
                        </li>
                      );
                    })}
                    <li className="bots-orca-thread-item">
                      <button
                        type="button"
                        className="bots-orca-thread-add"
                        onClick={() => void handleCreateChat(bot)}
                      >
                        <Plus size={12} aria-hidden="true"/>
                        <span>新会话</span>
                      </button>
                    </li>
                  </ul>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  // ===== Render Right Pane =====
  const rightPaneContent = activeBot ? (
    <div className="bots-orca-right">
      <div className="bots-orca-right-tabs" role="tablist" aria-label="Bot 面板">
        <button
          type="button"
          role="tab"
          aria-selected={rightTab === 'home'}
          className={`bots-right-tab${rightTab === 'home' ? ' is-active' : ''}`}
          onClick={() => setRightTab('home')}
        >
          <House size={14} aria-hidden="true"/>
          <span>主页</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={rightTab === 'settings'}
          className={`bots-right-tab${rightTab === 'settings' ? ' is-active' : ''}`}
          onClick={() => setRightTab('settings')}
        >
          <GearSix size={14} aria-hidden="true"/>
          <span>设置</span>
        </button>
      </div>

      <div className="bots-orca-right-body">
        {rightTab === 'settings' ? (
          <BotSettingsView
            bot={activeBot}
            me={me}
            desktopState={desktopState}
            onUpdateBot={handleUpdateActiveBot}
            onDeleteBot={handleDeleteActiveBot}
            onPolicySaved={handlePolicySaved}
            onReloadMe={async () => {
              await loadWorkspace();
            }}
          />
        ) : (
          <div className="bots-orca-home">
            {/* Bot identity header */}
            <div className="bots-orca-profile-head">
              <span className="bots-orca-avatar is-lg" aria-hidden="true">
                <BotAvatarIcon avatar={activeBot.avatar} size={22}/>
              </span>
              <div className="bots-orca-profile-copy">
                {renamingBotId === activeBot.id ? (
                  <input
                    type="text"
                    className="bots-inline-rename-input"
                    value={renameDraft}
                    maxLength={60}
                    autoFocus
                    onChange={e => setRenameDraft(e.target.value)}
                    onBlur={() => void commitRenameBot(activeBot)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void commitRenameBot(activeBot);
                      } else if (e.key === 'Escape') {
                        setRenamingBotId(null);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="bots-orca-profile-name-btn"
                    title="点击重命名"
                    onClick={() => startRenameBot(activeBot)}
                  >
                    <strong>{activeBot.name}</strong>
                    <NotePencil size={12} className="bots-edit-pencil" aria-hidden="true"/>
                  </button>
                )}
                <p className="bots-orca-profile-desc">
                  {activeBot.description || '点击右上角设置编辑简介与人设'}
                </p>
              </div>
              <div className="bots-orca-profile-actions">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Bot 设置"
                  title="Bot 设置"
                  onClick={() => setRightTab('settings')}
                >
                  <GearSix size={15} aria-hidden="true"/>
                </button>
                <div className="bots-menu-anchor">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="更多操作"
                    aria-expanded={rightMenuOpen}
                    onClick={() => setRightMenuOpen(prev => !prev)}
                  >
                    <DotsThree size={16} aria-hidden="true"/>
                  </button>
                  {rightMenuOpen && (
                    <div className="bots-dropdown-menu" role="menu">
                      <button type="button" role="menuitem" onClick={() => startRenameBot(activeBot)}>
                        <NotePencil size={13} aria-hidden="true"/>
                        <span>重命名</span>
                      </button>
                      <button type="button" role="menuitem" onClick={() => void handleCreateChat(activeBot)}>
                        <Plus size={13} aria-hidden="true"/>
                        <span>新建会话</span>
                      </button>
                      {activeChat && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void handleDeleteOrClearChat(activeChat)}
                        >
                          <Trash size={13} aria-hidden="true"/>
                          <span>{activeChat.isHome ? '清空主聊天' : '删除当前会话'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        className="is-danger"
                        onClick={() => {
                          setRightMenuOpen(false);
                          setRightTab('settings');
                        }}
                      >
                        <GearSix size={13} aria-hidden="true"/>
                        <span>管理 / 删除 Bot</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Section 1: Items (事项) */}
            <section className="bots-home-section">
              <div className="bots-home-section-head">
                <h3>事项</h3>
                {totalItemsCount > 0 && (
                  <span className="bots-home-count bot-tabular">{totalItemsCount}</span>
                )}
              </div>

              {totalItemsCount === 0 ? (
                <div className="bots-items-empty">
                  <strong className="bots-items-empty-title">还没有事项</strong>
                  <p>当 {activeBot.name} 为你接手任务时，会在这里显示它正在做什么，以及需要你做什么</p>
                </div>
              ) : (
                <div className="bots-items-list">
                  {activePendingPrefills.map(proposal => (
                    <div key={proposal.runId} className="bots-item-card">
                      <div className="bots-item-top">
                        <span className="bots-item-badge">
                          <FileText size={12} aria-hidden="true"/>
                          <span>单证预填</span>
                        </span>
                        <Link
                          className="bots-item-link"
                          to={`/bots/prefill/${encodeURIComponent(proposal.runId)}`}
                        >
                          <span>去核对</span>
                          <ArrowSquareOut size={12} aria-hidden="true"/>
                        </Link>
                      </div>
                      <strong className="bots-item-title">{proposal.customerName || proposal.peerName}</strong>
                      <p className="bots-item-desc">
                        {proposal.payload?.items?.length
                          ? `提取到 ${proposal.payload.items.length} 行产品，确认后新建报价单`
                          : '点击查看预填详情'}
                      </p>
                    </div>
                  ))}

                  {activePendingReviewItems.map(item => {
                    const hints = extractProfileHintEntries(item.profileHints);
                    const tag = item.tagSuggestion;
                    const busy = tag ? Boolean(decidingIds[tag.id]) : false;
                    return (
                      <div key={item.id} className="bots-item-card">
                        <div className="bots-item-top">
                          <span className="bots-item-badge">
                            <span>
                              {item.kind === 'tag_suggestion'
                                ? '客户标签'
                                : item.kind === 'stage_hint'
                                  ? '商机阶段'
                                  : item.kind === 'followup_draft'
                                    ? '跟进草稿'
                                    : '客户画像'}
                            </span>
                          </span>
                          <Link className="bots-item-link" to={customerDetailUrl(item.customerId)}>
                            <span>查看客户</span>
                          </Link>
                        </div>
                        <strong className="bots-item-title">{item.customerName || item.peerName}</strong>
                        {tag ? (
                          <>
                            <p className="bots-item-desc">
                              建议打标「{tag.payload.tagLabel}」：{tag.payload.reason}
                            </p>
                            <div className="bots-item-actions">
                              <button
                                type="button"
                                className="btn primary"
                                disabled={busy}
                                onClick={() => void handleDecideSuggestion(item, 'accepted')}
                              >
                                <Check size={12} aria-hidden="true"/>
                                <span>采纳</span>
                              </button>
                              <button
                                type="button"
                                className="btn quiet"
                                disabled={busy}
                                onClick={() => void handleDecideSuggestion(item, 'rejected')}
                              >
                                <span>忽略</span>
                              </button>
                            </div>
                          </>
                        ) : item.stageHint ? (
                          <p className="bots-item-desc">
                            建议推进至：{CRM_STAGE_LABELS[item.stageHint] ?? item.stageHint}
                          </p>
                        ) : item.followupDraft ? (
                          <p className="bots-item-desc">{item.followupDraft.summary}</p>
                        ) : (
                          <p className="bots-item-desc">
                            {hints.map(h => `${h.label}：${h.value}`).join(' · ') || '有可补充的客户信息'}
                          </p>
                        )}
                      </div>
                    );
                  })}

                  {activeSilentHints.map((hint: BotSilentFollowupHint) => (
                    <div key={hint.id} className="bots-item-card">
                      <div className="bots-item-top">
                        <span className="bots-item-badge">沉默跟进</span>
                        {hint.platform && hint.threadId ? (
                          <Link className="bots-item-link" to={threadChatUrl(hint.platform, hint.threadId)}>
                            <span>去聊天</span>
                          </Link>
                        ) : (
                          <Link className="bots-item-link" to={customerDetailUrl(hint.customerId)}>
                            <span>查看</span>
                          </Link>
                        )}
                      </div>
                      <strong className="bots-item-title">{hint.customerName}</strong>
                      <p className="bots-item-desc">{hint.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Section 2: Automations (自动化) */}
            <section className="bots-home-section">
              <div className="bots-home-section-head">
                <h3>自动化</h3>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="新建自动化"
                  title="新建自动化"
                  onClick={openNewAutomationModal}
                >
                  <Plus size={14} aria-hidden="true"/>
                </button>
              </div>

              {activeBotAutomations.length === 0 ? (
                <div className="bots-items-empty">
                  <p>在聊天中让 {activeBot.name} 按计划运行任务，或点击右上角 + 添加自动化</p>
                </div>
              ) : (
                <div className="bots-auto-list">
                  {activeBotAutomations.map(auto => (
                    <div key={auto.id} className="bots-auto-row">
                      <button
                        type="button"
                        className="bots-auto-main"
                        onClick={() => openEditAutomationModal(auto)}
                      >
                        <Clock size={14} className="bots-auto-icon" aria-hidden="true"/>
                        <div className="bots-auto-copy">
                          <strong>{auto.name}</strong>
                          <span>
                            {auto.scheduleKind === 'daily' ? `每天 ${auto.localTime}` : '手动运行'}
                            {auto.lastStatus ? ` · ${auto.lastStatus}` : ''}
                          </span>
                        </div>
                      </button>
                      <div className="bots-auto-controls">
                        <button
                          type="button"
                          className="icon-btn"
                          title="立即运行"
                          aria-label={`立即运行 ${auto.name}`}
                          onClick={() => void handleRunAutomationNow(auto)}
                        >
                          <Play size={13} aria-hidden="true"/>
                        </button>
                        <label className="bot-switch is-sm" title={auto.enabled ? '已开启' : '未开启'}>
                          <input
                            type="checkbox"
                            checked={auto.enabled}
                            aria-label={`启用 ${auto.name}`}
                            onChange={async e => {
                              const nextEnabled = e.target.checked;
                              try {
                                const updated = await updateBotAutomation(auto.id, {enabled: nextEnabled});
                                setAutomations(prev => prev.map(a => (a.id === updated.id ? updated : a)));
                              } catch (err) {
                                setActionError(readableError(err instanceof Error ? err.message : '', '更新失败'));
                              }
                            }}
                          />
                          <span className="bot-switch-track" aria-hidden="true"/>
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  ) : (
    <div className="bots-orca-right">
      <div className="bots-orca-right-body">
        <p className="bots-orca-muted">请选择或新建一个 Bot</p>
      </div>
    </div>
  );

  // ===== Main 3-Pane Render =====
  return (
    <div
      ref={containerRef}
      className={`bots-orca-shell is-${layoutMode}`}
      data-layout-mode={layoutMode}
    >
      {/* Left Pane (inline in three-pane & two-pane-drawer) */}
      {layoutMode !== 'single-column' && (
        <aside className="bots-pane bots-pane-left" aria-label="Bots 列表">
          {leftPaneContent}
        </aside>
      )}

      {/* Center Pane: Orca-style Bot Chat Window */}
      <section className="bots-pane bots-pane-center" aria-label="Bot 对话">
        {/* Top Thread Tabs Bar */}
        <header className="bots-chat-topbar">
          <div className="bots-chat-tabs-row">
            {layoutMode === 'single-column' && (
              <button
                ref={leftDrawerBtnRef}
                type="button"
                className="icon-btn"
                aria-label="展开 Bots 列表"
                onClick={() => setDrawer(prev => (prev === 'left' ? 'none' : 'left'))}
              >
                <List size={16} aria-hidden="true"/>
              </button>
            )}

            <div className="bots-chat-tabs" role="tablist" aria-label="会话标签页">
              {activeBotChats.map(chat => {
                const selected = activeChat?.id === chat.id;
                return (
                  <div
                    key={chat.id}
                    className={`bots-chat-tab${selected ? ' is-active' : ''}`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      className="bots-chat-tab-btn"
                      onClick={() => setActiveChatId(chat.id)}
                    >
                      {chat.isHome ? (
                        <House size={13} aria-hidden="true"/>
                      ) : (
                        <ChatCircleText size={13} aria-hidden="true"/>
                      )}
                      <span>{chat.title}</span>
                    </button>
                    {!chat.isHome && (
                      <button
                        type="button"
                        className="bots-chat-tab-close"
                        aria-label={`关闭 ${chat.title}`}
                        onClick={() => void handleDeleteOrClearChat(chat)}
                      >
                        <X size={11} aria-hidden="true"/>
                      </button>
                    )}
                  </div>
                );
              })}

              {activeBot && (
                <button
                  type="button"
                  className="bots-chat-tab-add"
                  aria-label="新建会话"
                  title="新建会话"
                  onClick={() => void handleCreateChat(activeBot)}
                >
                  <Plus size={14} aria-hidden="true"/>
                </button>
              )}
            </div>
          </div>

          <div className="bots-chat-topbar-right">
            {activeBot && (
              <button
                type="button"
                className={`icon-btn${rightTab === 'settings' ? ' is-active' : ''}`}
                aria-label="Bot 设置"
                title="Bot 设置"
                onClick={() => {
                  setRightTab(prev => (prev === 'settings' ? 'home' : 'settings'));
                  if (layoutMode !== 'three-pane') setDrawer('right');
                }}
              >
                <GearSix size={16} aria-hidden="true"/>
              </button>
            )}
            {layoutMode !== 'three-pane' && (
              <button
                ref={rightDrawerBtnRef}
                type="button"
                className="icon-btn"
                aria-label="展开右侧面板"
                onClick={() => setDrawer(prev => (prev === 'right' ? 'none' : 'right'))}
              >
                <SlidersHorizontal size={16} aria-hidden="true"/>
              </button>
            )}
          </div>
        </header>

        {loadError && (
          <div className="bots-center-banner is-danger" role="alert">
            <WarningCircle size={15} aria-hidden="true"/>
            <span>{loadError}</span>
            <button type="button" className="btn quiet" onClick={() => void loadWorkspace()}>
              <ArrowsClockwise size={13} aria-hidden="true"/>
              <span>重试</span>
            </button>
          </div>
        )}

        {actionError && (
          <div className="bots-center-banner is-danger" role="alert">
            <WarningCircle size={15} aria-hidden="true"/>
            <span>{actionError}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭提示"
              onClick={() => setActionError('')}
            >
              <X size={13} aria-hidden="true"/>
            </button>
          </div>
        )}

        {/* Chat Stream / Orca Empty State */}
        <div className="bots-chat-scroll">
          {!activeBot ? (
            <div className="bots-chat-empty">
              <div className="bots-chat-empty-icon">
                <BotAvatarIcon avatar="robot" size={28}/>
              </div>
              <h2>还没有 Bot</h2>
              <p>新建一个 Bot，自定义人设、定时自动化与 MCP 工具，直接在聊天中交办任务。</p>
              <button type="button" className="btn primary" onClick={() => setNewBotOpen(true)}>
                <Plus size={15} aria-hidden="true"/>
                <span>新建 Bot</span>
              </button>
            </div>
          ) : loadingMessages && activeMessages.length === 0 ? (
            <div className="bots-chat-empty">
              <p>正在读取聊天记录…</p>
            </div>
          ) : activeMessages.length === 0 && runningChatId !== activeChat?.id ? (
            <div className="bots-chat-empty">
              <div className="bots-chat-empty-icon">
                <BotAvatarIcon avatar={activeBot.avatar} size={30}/>
              </div>
              <h2>开始与 {activeBot.name} 聊天</h2>
              <p>{activeBot.description || '发送消息开始对话，或使用右侧自动化按计划执行任务'}</p>
            </div>
          ) : (
            <div className="bots-messages">
              {activeMessages.map(msg => (
                <article
                  key={msg.id}
                  className={`bots-msg is-${msg.role}${msg.status === 'error' ? ' is-error' : ''}`}
                >
                  {msg.role !== 'user' && (
                    <span className="bots-msg-avatar" aria-hidden="true">
                      <BotAvatarIcon avatar={activeBot.avatar} size={15}/>
                    </span>
                  )}
                  <div className="bots-msg-bubble">
                    <div className="bots-msg-content">{msg.content}</div>
                    <div className="bots-msg-meta">
                      <span>{formatRelativeBotTime(msg.createdAt, nowMs)}</span>
                      {msg.status === 'error' && <span>· 未完成</span>}
                      {msg.status === 'cancelled' && <span>· 已停止</span>}
                    </div>
                  </div>
                </article>
              ))}

              {runningChatId === activeChat?.id && (
                <article className="bots-msg is-assistant is-pending" role="status">
                  <span className="bots-msg-avatar" aria-hidden="true">
                    <BotAvatarIcon avatar={activeBot.avatar} size={15}/>
                  </span>
                  <div className="bots-msg-bubble">
                    <div className="bots-msg-content">{runningStatus || '正在思考…'}</div>
                  </div>
                </article>
              )}
              <div ref={messagesEndRef}/>
            </div>
          )}
        </div>

        {/* Bottom Orca-style Rounded Composer */}
        {activeBot && activeChat && (
          <div className="bots-composer-area">
            <div className="bots-composer-box">
              <textarea
                ref={composerRef}
                className="bots-composer-input"
                rows={2}
                value={draft}
                disabled={Boolean(runningChatId)}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={handleComposerKeyDown}
                placeholder="有问题尽管问…"
                aria-label={`向 ${activeBot.name} 发送消息`}
              />
              <div className="bots-composer-bar">
                <div className="bots-composer-left">
                  <button
                    type="button"
                    className="icon-btn"
                    title="新建会话"
                    aria-label="新建会话"
                    onClick={() => void handleCreateChat(activeBot)}
                  >
                    <Plus size={15} aria-hidden="true"/>
                  </button>
                  <button
                    type="button"
                    className="bots-composer-chip"
                    title="在右侧修改模型与推理深度"
                    onClick={() => {
                      setRightTab('settings');
                      if (layoutMode !== 'three-pane') setDrawer('right');
                    }}
                  >
                    <span>{activeBot.model || 'Codex'} · {effortShortLabel(activeBot.reasoningEffort)}</span>
                  </button>
                  {activeBot.enabledMcpIds.length > 0 && (
                    <span className="bots-composer-chip is-muted">
                      MCP × {activeBot.enabledMcpIds.length}
                    </span>
                  )}
                </div>

                <div className="bots-composer-right">
                  {runningChatId === activeChat.id ? (
                    <button
                      type="button"
                      className="bots-send-btn is-stop"
                      aria-label="停止生成"
                      title="停止生成"
                      onClick={handleCancelTurn}
                    >
                      <Stop size={14} weight="fill" aria-hidden="true"/>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="bots-send-btn"
                      aria-label="发送消息"
                      title="发送（Enter）"
                      disabled={!draft.trim() || Boolean(runningChatId)}
                      onClick={handleSendComposer}
                    >
                      <PaperPlaneTilt size={15} aria-hidden="true"/>
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="bots-composer-footer">
              <span className="bots-composer-foot-left">
                {activeBot.name}
                {activeBot.paused ? ' · 已暂停' : ''}
              </span>
              <span className="bots-composer-foot-right">
                {!desktopState.bridgePresent ? (
                  <span>浏览器预览模式（对话需在桌面端运行）</span>
                ) : activeCodexAccount ? (
                  <Link className="bots-foot-link" to="/settings?section=ai-accounts">
                    Codex · {activeCodexAccount.email || activeCodexAccount.label}
                  </Link>
                ) : (
                  <Link className="bots-foot-link is-warn" to="/settings?section=ai-accounts">
                    未登录 Codex · 前往登录
                  </Link>
                )}
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Right Pane (inline in three-pane) */}
      {layoutMode === 'three-pane' && (
        <aside className="bots-pane bots-pane-right" aria-label="Bot 主页与设置">
          {rightPaneContent}
        </aside>
      )}

      {/* Drawers on narrower viewports */}
      {layoutMode !== 'three-pane' && drawer !== 'none' && (
        <>
          <div className="bots-drawer-scrim" aria-hidden="true" onClick={() => closeDrawer(true)}/>
          <aside
            className={`bots-drawer is-${drawer}`}
            role="dialog"
            aria-label={drawer === 'left' ? 'Bots 列表' : 'Bot 主页与设置'}
          >
            <div className="bots-drawer-head">
              <strong>{drawer === 'left' ? 'Bots' : activeBot?.name || '设置'}</strong>
              <button type="button" className="icon-btn" aria-label="关闭抽屉" onClick={() => closeDrawer(true)}>
                <X size={15} aria-hidden="true"/>
              </button>
            </div>
            <div className="bots-drawer-body">
              {drawer === 'left' ? leftPaneContent : rightPaneContent}
            </div>
          </aside>
        </>
      )}

      {/* Modal: Create New Bot */}
      {newBotOpen && (
        <Modal title="新建 Bot" onClose={() => setNewBotOpen(false)}>
          <div className="bot-api-form">
            <div className="bots-avatar-picker" role="radiogroup" aria-label="选择图标">
              {BOT_AVATAR_OPTIONS.map(opt => (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={newBotAvatar === opt.key}
                  aria-label={opt.label}
                  title={opt.label}
                  className={`bots-avatar-opt${newBotAvatar === opt.key ? ' is-active' : ''}`}
                  onClick={() => setNewBotAvatar(opt.key)}
                >
                  <BotAvatarIcon avatar={opt.key} size={16}/>
                </button>
              ))}
            </div>

            <label className="form-field">
              <span>名称</span>
              <input
                type="text"
                maxLength={60}
                value={newBotName}
                onChange={e => setNewBotName(e.target.value)}
                placeholder="例如：跟单助手 / 英语报价顾问"
                autoFocus
              />
            </label>

            <label className="form-field">
              <span>简介（可选）</span>
              <input
                type="text"
                maxLength={240}
                value={newBotDesc}
                onChange={e => setNewBotDesc(e.target.value)}
                placeholder="一句话描述这个 Bot 擅长做什么"
              />
            </label>

            <label className="form-field">
              <span>人设提示词（可选）</span>
              <textarea
                rows={4}
                value={newBotSoul}
                onChange={e => setNewBotSoul(e.target.value)}
                placeholder="例如：你是一位资深外贸跟单专家，回答简洁实用，遇到价格与交期会提醒核对成本…"
              />
            </label>

            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setNewBotOpen(false)}>取消</button>
              <button
                type="button"
                className="btn primary"
                disabled={creatingBot || !newBotName.trim()}
                onClick={() => void handleCreateBot()}
              >
                {creatingBot ? '创建中…' : '创建 Bot'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Create / Edit Automation */}
      {autoModalOpen && (
        <Modal
          title={editingAuto ? '编辑自动化' : '新建自动化'}
          onClose={() => setAutoModalOpen(false)}
        >
          <div className="bot-api-form">
            <label className="form-field">
              <span>任务名称</span>
              <input
                type="text"
                maxLength={80}
                value={autoName}
                onChange={e => setAutoName(e.target.value)}
                placeholder="例如：每日跟进总结 / 整理记忆"
                autoFocus
              />
            </label>

            <div className="form-grid two">
              <label className="form-field">
                <span>触发方式</span>
                <select
                  value={autoSchedule}
                  onChange={e => setAutoSchedule(e.target.value === 'manual' ? 'manual' : 'daily')}
                >
                  <option value="daily">每天定时</option>
                  <option value="manual">仅手动运行</option>
                </select>
              </label>

              {autoSchedule === 'daily' && (
                <label className="form-field">
                  <span>执行时间</span>
                  <input
                    type="time"
                    value={autoTime}
                    onChange={e => setAutoTime(e.target.value)}
                  />
                </label>
              )}
            </div>

            <label className="form-field">
              <span>执行指令</span>
              <textarea
                rows={4}
                value={autoPrompt}
                onChange={e => setAutoPrompt(e.target.value)}
                placeholder="告诉 Bot 每次触发时要完成什么任务…"
              />
            </label>

            <label className="bot-check-row">
              <input
                type="checkbox"
                checked={autoEnabled}
                onChange={e => setAutoEnabled(e.target.checked)}
              />
              <span>启用该自动化</span>
            </label>

            <div className="modal-actions">
              {editingAuto && (
                <button
                  type="button"
                  className="btn quiet is-danger-text"
                  disabled={savingAuto}
                  onClick={() => void handleDeleteAutomation(editingAuto)}
                >
                  <Trash size={14} aria-hidden="true"/>
                  <span>删除</span>
                </button>
              )}
              <button type="button" className="btn" onClick={() => setAutoModalOpen(false)}>取消</button>
              <button
                type="button"
                className="btn primary"
                disabled={savingAuto || !autoName.trim()}
                onClick={() => void handleSaveAutomation()}
              >
                {savingAuto ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
