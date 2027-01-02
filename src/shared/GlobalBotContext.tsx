import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  DEFAULT_BOT_PERMISSION_MODE,
  type BotChatMessage,
  type BotChatThread,
  type BotProfile,
} from '../bot-types.ts';
import type {BotChatAttachmentInput, BotProviderSummary} from '../bot-desktop-bridge.ts';
import {PROVIDER_META} from '../bot-models.ts';
import {botDesktopClient} from './bot-desktop-client.ts';
import {
  BOTS_INVALIDATE_EVENT,
  BOTS_SESSION_RESET_EVENTS,
  appendBotChatMessage,
  createBotChat,
  dispatchBotsInvalidate,
  fetchBotChatByScope,
  fetchBotChatMessages,
  fetchBotWorkspace,
  unbindProviderChats,
} from './bots-client.ts';
import {
  GLOBAL_BOT_OFFLINE_COPY,
  appendScopedChatMessage,
  applySessionModelOverrideChange,
  createScopedBotSessionStore,
  mergeScopedChatMessages,
  resetScopedStoreIfSessionChanged,
  resolveEffectiveScopedModel,
  setScopedAttachments,
  setScopedDetached,
  setScopedDraft,
  shouldApplyScopedChatFetch,
  shouldPersistScopedTurnReply,
  type BotSessionModelOverride,
  type ScopedBotSessionStore,
} from './global-bot-state.ts';
import {
  createBotProfileQueue,
  createSerialQueue,
  type ProviderModelPickerChange,
} from './provider-model-picker-state.ts';
import {readableError} from './ui-errors.ts';
import {botTurns, type ScopedRunningTurn} from './bot-turns.ts';

export interface ScopedTurnUserSavedInfo {
  chatId: string;
  userMessageId: string;
  turnGen: number;
}

export interface ScopedTurnSettledInfo {
  outcome: 'completed' | 'offline' | 'busy' | 'cancelled' | 'error';
  chatId: string;
  userMessageId: string;
  assistantMessageId?: string;
  turnGen: number;
  restoredDraft: boolean;
}

export interface GlobalBotContextValue {
  enabled: boolean;
  sessionKey: string;
  profileQueue: ReturnType<typeof createBotProfileQueue<BotProfile>>;
  bots: BotProfile[];
  activeBot: BotProfile | null;
  selectedBotId: string | null;
  selectBot: (botId: string) => void;
  chats: BotChatThread[];
  messagesByChat: Record<string, BotChatMessage[]>;
  workspaceLoaded: boolean;
  workspaceLoading: boolean;
  workspaceError: string;
  ensureWorkspaceLoaded: () => Promise<void>;
  desktopOnline: boolean;
  providers: readonly BotProviderSummary[];
  scopedStore: ScopedBotSessionStore;
  composerFocusNonce: number;
  requestComposerFocus: () => void;
  getDraft: (scopeKey: string) => string;
  updateDraft: (scopeKey: string, text: string) => void;
  getAttachments: (scopeKey: string) => BotChatAttachmentInput[];
  updateAttachments: (scopeKey: string, attachments: BotChatAttachmentInput[]) => void;
  isDetached: (scopeKey: string) => boolean;
  setDetached: (scopeKey: string, detached: boolean) => void;
  getModelOverride: (scopeKey: string) => BotSessionModelOverride | null;
  updateModelOverride: (scopeKey: string, change: ProviderModelPickerChange) => void;
  resolveChatForScope: (scopeKey: string | null) => BotChatThread | null;
  loadScopedChat: (scopeKey: string | null) => Promise<void>;
  loadingScopeKey: string | null;
  scopeErrorByKey: Record<string, string>;
  runningTurnsByChat: Record<string, ScopedRunningTurn>;
  sendScopedMessage: (params: {
    scopeKey: string | null;
    storageScopeKey: string;
    attachmentKey?: string;
    chatTitle: string;
    prompt: string;
    displayPrompt?: string;
    sourceDraftText?: string;
    contextSummary?: string;
    onUserMessageSaved?: (info: ScopedTurnUserSavedInfo) => void;
    onTurnSettled?: (info: ScopedTurnSettledInfo) => void;
  }) => Promise<BotChatThread | null>;
  cancelScopedTurn: (chatId: string) => Promise<void>;
}

const GlobalBotContext = createContext<GlobalBotContextValue | null>(null);

export function useGlobalBot(): GlobalBotContextValue {
  const ctx = useContext(GlobalBotContext);
  if (!ctx) throw new Error('useGlobalBot must be used within GlobalBotProvider');
  return ctx;
}

export function GlobalBotProvider({
  enabled,
  sessionKey,
  children,
}: {
  enabled: boolean;
  sessionKey: string;
  children: ReactNode;
}) {
  const desktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );
  const providers = desktopState.providerAccounts.providers;
  const desktopOnline = Boolean(desktopState.bridgePresent && desktopState.botChatSupported);

  const profileQueue = useMemo(
    () => createBotProfileQueue<BotProfile>(() => dispatchBotsInvalidate('bot-profile')),
    [sessionKey, enabled],
  );
  const [bots, setBots] = useState<BotProfile[]>([]);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [chats, setChats] = useState<BotChatThread[]>([]);
  const [messagesByChat, setMessagesByChat] = useState<Record<string, BotChatMessage[]>>({});
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState('');
  const [scopedStore, setScopedStore] = useState<ScopedBotSessionStore>(() =>
    createScopedBotSessionStore(sessionKey),
  );
  const [loadingScopeKey, setLoadingScopeKey] = useState<string | null>(null);
  const [scopeErrorByKey, setScopeErrorByKey] = useState<Record<string, string>>({});
  const [composerFocusNonce, setComposerFocusNonce] = useState(0);
  const requestComposerFocus = useCallback(() => {
    setComposerFocusNonce(prev => prev + 1);
  }, []);
  const runningTurnsByChat = useSyncExternalStore(botTurns.subscribe, botTurns.snapshot);

  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const botsRef = useRef(bots);
  botsRef.current = bots;
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const messagesByChatRef = useRef(messagesByChat);
  messagesByChatRef.current = messagesByChat;
  const scopedStoreRef = useRef(scopedStore);
  scopedStoreRef.current = scopedStore;
  const providersRef = useRef(providers);
  providersRef.current = providers;
  const workspaceReqSeqRef = useRef(0);
  const scopeFetchSeqRef = useRef(0);
  const activeScopeKeyRef = useRef<string>('');
  const scopeQueuesRef = useRef<Map<string, ReturnType<typeof createSerialQueue>>>(new Map());
  const workspaceInFlightRef = useRef<Promise<void> | null>(null);

  const resetAllState = useCallback((nextSessionKey: string) => {
    workspaceReqSeqRef.current += 1;
    scopeFetchSeqRef.current += 1;
    workspaceInFlightRef.current = null;
    scopeQueuesRef.current.clear();
    setBots([]);
    setSelectedBotId(null);
    setChats([]);
    setMessagesByChat({});
    setWorkspaceLoaded(false);
    setWorkspaceLoading(false);
    setWorkspaceError('');
    setLoadingScopeKey(null);
    setScopeErrorByKey({});
    botTurns.reset();
    setScopedStore(prev => resetScopedStoreIfSessionChanged(prev, nextSessionKey));
  }, []);

  useEffect(() => {
    resetAllState(sessionKey);
  }, [sessionKey, enabled, resetAllState]);

  useEffect(() => {
    if (enabled) return botDesktopClient.subscribeBotChatEvents(botTurns.receive);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    return botDesktopClient.onProviderChanged(async (provider, signal) => {
      await unbindProviderChats(provider, signal);
      if (!signal.aborted) dispatchBotsInvalidate('provider-changed');
    });
  }, [enabled]);

  const activeBot = useMemo(
    () => bots.find(b => b.id === selectedBotId) ?? bots[0] ?? null,
    [bots, selectedBotId],
  );
  const activeBotRef = useRef(activeBot);
  activeBotRef.current = activeBot;

  const ensureWorkspaceLoaded = useCallback(async (refresh = false) => {
    if (!enabledRef.current) return;
    if (!refresh && workspaceInFlightRef.current) return workspaceInFlightRef.current;
    const reqSession = sessionKeyRef.current;
    const reqSeq = ++workspaceReqSeqRef.current;
    if (!refresh) setWorkspaceLoading(true);
    setWorkspaceError('');
    const task = (async () => {
      try {
        if (
          desktopState.bridgePresent &&
          desktopState.providerAccountsSupported &&
          providersRef.current.length === 0
        ) {
          void botDesktopClient.getProviderAccounts();
        }
        const applyProfiles = profileQueue.captureRead();
        const res = await fetchBotWorkspace();
        if (!enabledRef.current || reqSession !== sessionKeyRef.current || reqSeq !== workspaceReqSeqRef.current) {
          return;
        }
        setBots(current => applyProfiles(current, res.bots));
        setChats(res.chats);
        setSelectedBotId(prev => (prev && res.bots.some(b => b.id === prev) ? prev : (res.bots[0]?.id ?? null)));
        setWorkspaceLoaded(true);
      } catch (err) {
        if (reqSession !== sessionKeyRef.current || reqSeq !== workspaceReqSeqRef.current) return;
        if (!refresh) setWorkspaceError(readableError(err instanceof Error ? err.message : '', '暂时无法读取 Bot 列表，请重试。'));
      } finally {
        if (reqSession === sessionKeyRef.current && reqSeq === workspaceReqSeqRef.current) {
          setWorkspaceLoading(false);
          workspaceInFlightRef.current = null;
        }
      }
    })();
    workspaceInFlightRef.current = task;
    return task;
  }, [desktopState.bridgePresent, desktopState.providerAccountsSupported, profileQueue]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onReset = () => resetAllState(sessionKeyRef.current);
    const onInvalidate = () => {
      if (workspaceLoaded || workspaceInFlightRef.current) void ensureWorkspaceLoaded(true);
    };
    for (const ev of BOTS_SESSION_RESET_EVENTS) window.addEventListener(ev, onReset);
    window.addEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    return () => {
      for (const ev of BOTS_SESSION_RESET_EVENTS) window.removeEventListener(ev, onReset);
      window.removeEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    };
  }, [resetAllState, workspaceLoaded, ensureWorkspaceLoaded]);

  const resolveChatForScope = useCallback(
    (scopeKey: string | null): BotChatThread | null => {
      const bot = activeBot;
      if (!bot) return null;
      if (!scopeKey) {
        return chats.find(c => c.botId === bot.id && c.isHome) ?? null;
      }
      return chats.find(c => c.botId === bot.id && c.contextScopeKey === scopeKey) ?? null;
    },
    [activeBot, chats],
  );

  const loadScopedChat = useCallback(
    async (scopeKey: string | null) => {
      if (!enabledRef.current) return;
      const bot = activeBotRef.current;
      if (!bot) return;
      const normalizedKey = scopeKey ?? '__home__';
      activeScopeKeyRef.current = normalizedKey;
      const requestSessionKey = sessionKeyRef.current;
      const requestSeq = ++scopeFetchSeqRef.current;

      const existing = scopeKey
        ? chatsRef.current.find(c => c.botId === bot.id && c.contextScopeKey === scopeKey) ?? null
        : chatsRef.current.find(c => c.botId === bot.id && c.isHome) ?? null;

      setLoadingScopeKey(normalizedKey);
      setScopeErrorByKey(prev => (prev[normalizedKey] ? {...prev, [normalizedKey]: ''} : prev));

      try {
        if (existing) {
          const res = await fetchBotChatMessages(existing.id);
          if (
            !shouldApplyScopedChatFetch({
              requestSessionKey,
              currentSessionKey: sessionKeyRef.current,
              requestScopeKey: normalizedKey,
              currentScopeKey: activeScopeKeyRef.current,
              requestSeq,
              latestSeq: scopeFetchSeqRef.current,
              aborted: !enabledRef.current,
            })
          ) {
            return;
          }
          setMessagesByChat(prev => ({
            ...prev,
            [existing.id]: mergeScopedChatMessages(prev[existing.id], res.messages),
          }));
        } else if (scopeKey) {
          const res = await fetchBotChatByScope(bot.id, scopeKey);
          if (
            !shouldApplyScopedChatFetch({
              requestSessionKey,
              currentSessionKey: sessionKeyRef.current,
              requestScopeKey: normalizedKey,
              currentScopeKey: activeScopeKeyRef.current,
              requestSeq,
              latestSeq: scopeFetchSeqRef.current,
              aborted: !enabledRef.current,
            })
          ) {
            return;
          }
          if (res.chat) {
            const loadedChat = res.chat;
            setChats(prev => (prev.some(c => c.id === loadedChat.id) ? prev : [...prev, loadedChat]));
            setMessagesByChat(prev => ({
              ...prev,
              [loadedChat.id]: mergeScopedChatMessages(prev[loadedChat.id], res.messages),
            }));
          }
        }
      } catch (err) {
        if (
          shouldApplyScopedChatFetch({
            requestSessionKey,
            currentSessionKey: sessionKeyRef.current,
            requestScopeKey: normalizedKey,
            currentScopeKey: activeScopeKeyRef.current,
            requestSeq,
            latestSeq: scopeFetchSeqRef.current,
            aborted: !enabledRef.current,
          })
        ) {
          setScopeErrorByKey(prev => ({
            ...prev,
            [normalizedKey]: readableError(err instanceof Error ? err.message : '', '读取对话记录失败，请重试。'),
          }));
        }
      } finally {
        if (
          requestSessionKey === sessionKeyRef.current &&
          requestSeq === scopeFetchSeqRef.current
        ) {
          setLoadingScopeKey(null);
        }
      }
    },
    [],
  );

  const getQueueForScope = (key: string) => {
    let q = scopeQueuesRef.current.get(key);
    if (!q) {
      q = createSerialQueue();
      scopeQueuesRef.current.set(key, q);
    }
    return q;
  };

  const sendScopedMessage = useCallback(
    async ({
      scopeKey,
      storageScopeKey,
      attachmentKey = storageScopeKey,
      chatTitle,
      prompt,
      displayPrompt,
      sourceDraftText,
      contextSummary,
      onUserMessageSaved,
      onTurnSettled,
    }: {
      scopeKey: string | null;
      storageScopeKey: string;
      attachmentKey?: string;
      chatTitle: string;
      prompt: string;
      displayPrompt?: string;
      sourceDraftText?: string;
      contextSummary?: string;
      onUserMessageSaved?: (info: ScopedTurnUserSavedInfo) => void;
      onTurnSettled?: (info: ScopedTurnSettledInfo) => void;
    }): Promise<BotChatThread | null> => {
      const attachments = scopedStoreRef.current.attachmentsByScope[attachmentKey] ?? [];
      const trimmed = prompt.trim() || (attachments.length ? '请查看附件。' : '');
      const savedUserContent = displayPrompt?.trim() || trimmed;
      if (!trimmed || !enabledRef.current) return null;
      const bot = activeBotRef.current;
      if (!bot) {
        setScopeErrorByKey(prev => ({...prev, [storageScopeKey]: '未找到可用 Bot，请先前往 Bots 页面确认。'}));
        return null;
      }
      if (bot.paused) {
        setScopeErrorByKey(prev => ({...prev, [storageScopeKey]: `「${bot.name}」当前已暂停，请先在 Bots 设置中启用。`}));
        return null;
      }

      const turnSessionKey = sessionKeyRef.current;
      const queue = getQueueForScope(storageScopeKey);

      return queue(async () => {
        if (!shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
          return null;
        }
        setScopeErrorByKey(prev => ({...prev, [storageScopeKey]: ''}));

        let targetChat = scopeKey
          ? chatsRef.current.find(c => c.botId === bot.id && c.contextScopeKey === scopeKey) ?? null
          : chatsRef.current.find(c => c.botId === bot.id && c.isHome) ?? null;

        if (!targetChat) {
          try {
            targetChat = await createBotChat(bot.id, {
              title: chatTitle.slice(0, 60) || '新会话',
              ...(scopeKey ? {contextScopeKey: scopeKey} : {}),
            });
            if (!shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
              return null;
            }
            setChats(prev => (prev.some(c => c.id === targetChat!.id) ? prev : [...prev, targetChat!]));
          } catch (err) {
            if (shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
              setScopeErrorByKey(prev => ({
                ...prev,
                [storageScopeKey]: readableError(err instanceof Error ? err.message : '', '创建会话失败，草稿已保留，请重试。'),
              }));
            }
            return null;
          }
        }

        if (Object.keys(botTurns.snapshot()).length) {
          setScopeErrorByKey(prev => ({...prev, [storageScopeKey]: '上一条还在处理中，请稍候或先停止当前生成。'}));
          return targetChat;
        }

        const override = scopedStoreRef.current.modelOverrideByScope[storageScopeKey] ?? null;
        const effective = resolveEffectiveScopedModel(bot, providersRef.current, override);
        const turn = botTurns.begin(targetChat.id, storageScopeKey, `正在调用 ${PROVIDER_META[effective.provider].name}…`);
        let currentChat = targetChat;
        let savedUserMessageId = '';
        try {
          const savedUser = await appendBotChatMessage(targetChat.id, {
            role: 'user',
            content: savedUserContent,
            status: 'done',
            ...(attachments.length > 0 && {attachments: attachments.map(({name, size, mimeType}) => ({name, size, mimeType}))}),
          });
          if (!shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
            botTurns.finish(turn);
            return null;
          }
          currentChat = savedUser.chat;
          savedUserMessageId = savedUser.message.id;
          setChats(prev => prev.map(c => (c.id === currentChat.id ? currentChat : c)));
          setMessagesByChat(prev => ({
            ...prev,
            [currentChat.id]: appendScopedChatMessage(prev[currentChat.id], savedUser.message),
          }));
          setScopedStore(prev => {
            const currentDraft = prev.draftByScope[storageScopeKey]?.trim() ?? '';
            const matchesSubmitted =
              currentDraft === prompt.trim() ||
              (displayPrompt !== undefined && currentDraft === displayPrompt.trim()) ||
              (sourceDraftText !== undefined && currentDraft === sourceDraftText.trim());
            const next = matchesSubmitted ? setScopedDraft(prev, storageScopeKey, '') : prev;
            return prev.attachmentsByScope[attachmentKey] === attachments ? setScopedAttachments(next, attachmentKey, []) : next;
          });
          onUserMessageSaved?.({
            chatId: currentChat.id,
            userMessageId: savedUserMessageId,
            turnGen: turn.turnGen,
          });
        } catch (err) {
          botTurns.finish(turn);
          if (shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
            setScopeErrorByKey(prev => ({
              ...prev,
              [storageScopeKey]: readableError(err instanceof Error ? err.message : '', '发送失败，草稿已保留，请重试。'),
            }));
          }
          return null;
        }

        // Offline desktop handling: keep message saved clearly and explain continuing on desktop.
        if (!botDesktopClient.getSnapshot().bridgePresent || !botDesktopClient.getSnapshot().botChatSupported) {
          const savedOffline = await appendBotChatMessage(currentChat.id, {
            role: 'assistant',
            content: GLOBAL_BOT_OFFLINE_COPY.replyNotice,
            status: 'error',
          }).catch(() => null);
          if (savedOffline && shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
            setChats(prev => prev.map(c => (c.id === savedOffline.chat.id ? savedOffline.chat : c)));
            setMessagesByChat(prev => ({
              ...prev,
              [currentChat.id]: appendScopedChatMessage(prev[currentChat.id], savedOffline.message),
            }));
          }
          onTurnSettled?.({
            outcome: 'offline',
            chatId: currentChat.id,
            userMessageId: savedUserMessageId,
            assistantMessageId: savedOffline?.message.id,
            turnGen: turn.turnGen,
            restoredDraft: false,
          });
          botTurns.finish(turn);
          return currentChat;
        }

        const provSummary = providersRef.current.find(p => p.id === effective.provider) ?? null;
        const prior = (messagesByChatRef.current[currentChat.id] ?? [])
          .filter(m => (m.role === 'user' || m.role === 'assistant') && m.status === 'done')
          .slice(-14)
          .map(m => ({role: m.role as 'user' | 'assistant', content: m.content}));
        const effectivePrompt = contextSummary
          ? `[当前对象上下文：${contextSummary}]\n\n${trimmed}`
          : trimmed;

        try {
          const result = await botDesktopClient.startBotChatTurn({
            botId: bot.id,
            chatId: currentChat.id,
            botName: bot.name,
            soul: bot.soul,
            memory: bot.memory,
            prompt: effectivePrompt,
            attachments,
            codexThreadId: currentChat.codexThreadId,
            provider: effective.provider,
            accountId: provSummary?.activeAccountId ?? null,
            model: effective.modelCap.id || bot.model || null,
            effort: effective.effort,
            thinkingEnabled: effective.modelCap.thinkingMode === 'boolean' ? effective.thinkingEnabled : null,
            permissionMode: bot.permissionMode ?? DEFAULT_BOT_PERMISSION_MODE,
            ...(prior.length > 0 ? {priorMessages: prior} : {}),
            enabledMcpIds: bot.enabledMcpIds,
            enabledSkillIds: bot.enabledSkillIds ?? [],
            workspacePath: bot.workspacePath ?? null,
            useCoreMcp: Boolean(bot.coreGrants?.enabled),
            allowBrowserTools: bot.capabilities.browserAutomation !== false,
            ...(typeof bot.docRevision === 'number' ? {expectedDocRevision: bot.docRevision} : {}),
            ...(typeof bot.scopeVersion === 'number' ? {expectedScopeVersion: bot.scopeVersion} : {}),
            ...(typeof bot.profileVersion === 'number' ? {expectedProfileVersion: bot.profileVersion} : {}),
          });

          if (!shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
            return null;
          }
          if (!result.ok && result.code === 'busy') {
            const canRestoreDraft = !(scopedStoreRef.current.draftByScope[storageScopeKey] ?? '').trim();
            setScopedStore(prev => {
              const next = (prev.draftByScope[storageScopeKey] ?? '').trim()
                ? prev
                : setScopedDraft(prev, storageScopeKey, sourceDraftText ?? displayPrompt ?? prompt);
              return next.attachmentsByScope[attachmentKey]?.length ? next : setScopedAttachments(next, attachmentKey, attachments);
            });
            setScopeErrorByKey(prev => ({...prev, [storageScopeKey]: '上一条还在处理，消息已保留。'}));
            onTurnSettled?.({
              outcome: 'busy',
              chatId: currentChat.id,
              userMessageId: savedUserMessageId,
              turnGen: turn.turnGen,
              restoredDraft: canRestoreDraft,
            });
            return currentChat;
          }
          if (!result.ok && (result.code === 'cancelled' || /已取消|已停止/.test(result.error || ''))) {
            const canRestoreDraft = !(scopedStoreRef.current.draftByScope[storageScopeKey] ?? '').trim();
            setScopedStore(prev => {
              const next = (prev.draftByScope[storageScopeKey] ?? '').trim()
                ? prev
                : setScopedDraft(prev, storageScopeKey, sourceDraftText ?? displayPrompt ?? prompt);
              return next.attachmentsByScope[attachmentKey]?.length ? next : setScopedAttachments(next, attachmentKey, attachments);
            });
            onTurnSettled?.({
              outcome: 'cancelled',
              chatId: currentChat.id,
              userMessageId: savedUserMessageId,
              turnGen: turn.turnGen,
              restoredDraft: canRestoreDraft,
            });
            return currentChat;
          }
          const replyText = result.ok
            ? (result.text || '（已完成，无文本回复）')
            : readableError(result.error, `未能获得回复，请检查 ${PROVIDER_META[effective.provider].name} 账号状态后重试。`);
          const savedReply = await appendBotChatMessage(currentChat.id, {
            role: 'assistant',
            content: replyText,
            status: result.ok ? 'done' : 'error',
            codexThreadId: result.codexThreadId,
            expectedProfileVersion: bot.profileVersion,
          });
          if (shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
            setChats(prev => prev.map(c => (c.id === savedReply.chat.id ? savedReply.chat : c)));
            setMessagesByChat(prev => ({
              ...prev,
              [currentChat.id]: appendScopedChatMessage(prev[currentChat.id], savedReply.message),
            }));
            if (result.ok && bot.coreGrants?.enabled) {
              dispatchBotsInvalidate('global-bot-reply');
            }
            let restoredDraft = false;
            if (!result.ok) {
              const canRestoreDraft = !(scopedStoreRef.current.draftByScope[storageScopeKey] ?? '').trim();
              restoredDraft = canRestoreDraft;
              if (canRestoreDraft) {
                setScopedStore(prev =>
                  (prev.draftByScope[storageScopeKey] ?? '').trim()
                    ? prev
                    : setScopedDraft(prev, storageScopeKey, sourceDraftText ?? displayPrompt ?? prompt),
                );
              }
            }
            onTurnSettled?.({
              outcome: result.ok ? 'completed' : 'error',
              chatId: currentChat.id,
              userMessageId: savedUserMessageId,
              assistantMessageId: savedReply.message.id,
              turnGen: turn.turnGen,
              restoredDraft,
            });
          }
        } catch (err) {
          if (shouldPersistScopedTurnReply({turnSessionKey, currentSessionKey: sessionKeyRef.current})) {
            const canRestoreDraft = !(scopedStoreRef.current.draftByScope[storageScopeKey] ?? '').trim();
            setScopedStore(prev =>
              (prev.draftByScope[storageScopeKey] ?? '').trim()
                ? prev
                : setScopedDraft(prev, storageScopeKey, sourceDraftText ?? displayPrompt ?? prompt),
            );
            setScopeErrorByKey(prev => ({
              ...prev,
              [storageScopeKey]: readableError(err instanceof Error ? err.message : '', '对话执行失败，请重试。'),
            }));
            onTurnSettled?.({
              outcome: 'error',
              chatId: currentChat.id,
              userMessageId: savedUserMessageId,
              turnGen: turn.turnGen,
              restoredDraft: canRestoreDraft,
            });
          }
        } finally {
          botTurns.finish(turn);
        }
        return currentChat;
      });
    },
    [],
  );

  const cancelScopedTurn = useCallback(async (chatId: string) => {
    const turn = botTurns.snapshot()[chatId];
    if (!turn) return;
    await botDesktopClient.cancelBotChatTurn(turn.runId ?? undefined).catch(() => {});
  }, []);

  const getDraft = useCallback(
    (scopeKey: string) => scopedStore.draftByScope[scopeKey] ?? '',
    [scopedStore.draftByScope],
  );
  const updateDraft = useCallback((scopeKey: string, text: string) => {
    setScopedStore(prev => setScopedDraft(prev, scopeKey, text));
  }, []);
  const getAttachments = useCallback(
    (scopeKey: string) => scopedStore.attachmentsByScope[scopeKey] ?? [],
    [scopedStore.attachmentsByScope],
  );
  const updateAttachments = useCallback((scopeKey: string, attachments: BotChatAttachmentInput[]) => {
    setScopedStore(prev => setScopedAttachments(prev, scopeKey, attachments));
  }, []);
  const isDetached = useCallback(
    (scopeKey: string) => Boolean(scopedStore.detachedByScope[scopeKey]),
    [scopedStore.detachedByScope],
  );
  const setDetached = useCallback((scopeKey: string, detached: boolean) => {
    setScopedStore(prev => setScopedDetached(prev, scopeKey, detached));
  }, []);
  const getModelOverride = useCallback(
    (scopeKey: string) => scopedStore.modelOverrideByScope[scopeKey] ?? null,
    [scopedStore.modelOverrideByScope],
  );
  const updateModelOverride = useCallback((scopeKey: string, change: ProviderModelPickerChange) => {
    setScopedStore(prev =>
      applySessionModelOverrideChange(prev, scopeKey, activeBotRef.current, providersRef.current, change),
    );
  }, []);

  const value = useMemo<GlobalBotContextValue>(
    () => ({
      enabled,
      sessionKey,
      profileQueue,
      bots,
      activeBot,
      selectedBotId,
      selectBot: setSelectedBotId,
      chats,
      messagesByChat,
      workspaceLoaded,
      workspaceLoading,
      workspaceError,
      ensureWorkspaceLoaded,
      desktopOnline,
      providers,
      scopedStore,
      composerFocusNonce,
      requestComposerFocus,
      getDraft,
      updateDraft,
      getAttachments,
      updateAttachments,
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
    }),
    [
      enabled,
      sessionKey,
      profileQueue,
      bots,
      activeBot,
      selectedBotId,
      chats,
      messagesByChat,
      workspaceLoaded,
      workspaceLoading,
      workspaceError,
      ensureWorkspaceLoaded,
      desktopOnline,
      providers,
      scopedStore,
      composerFocusNonce,
      requestComposerFocus,
      getDraft,
      updateDraft,
      getAttachments,
      updateAttachments,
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
    ],
  );

  return <GlobalBotContext.Provider value={value}>{children}</GlobalBotContext.Provider>;
}
