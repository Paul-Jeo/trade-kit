import {useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent} from 'react';
import {Link, useNavigate, useSearchParams} from 'react-router-dom';
import {ArrowLeft, ArrowRight, DownloadSimple, FileText, LinkSimple, Moon, Sun} from '@phosphor-icons/react';
import {
  LinearChatsIcon, LinearCloseIcon, LinearDockLeftIcon, LinearMetaIcon, LinearSearchIcon,
  LinearSyncIcon, LinearTranslateIcon, LinearUsersIcon, LinearWhatsAppIcon, LinearZaloIcon,
} from '../shared/LinearIcons';
import type {
  DesktopActiveChat,
  DesktopFillComposerResult,
  DesktopSyncStatus,
} from '../chat-desktop-bridge';
import {
  CHAT_PLATFORMS,
  isMetaKey,
  isZaloKey,
  normalizeChatPlatform,
  type ChatCustomerContextResponse,
  type ChatMediaItem,
  type ChatMessage,
  type ChatReminder,
  type ChatPlatform,
  type ChatThread,
  type WaAccount,
} from '../chat-types';
import type {Customer} from '../domain';
import {useSession} from '../shared/Accounts';
import {useCompany} from '../shared/current-company';
import {useStore} from '../shared/store-context';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {dispatchBotsInvalidate, fetchBotPrefill, generateBotOperationId} from '../shared/bots-client';
import {runCrmFiling} from '../shared/crm-client';
import {useRegisterShellRightPanel} from '../shared/shell-chrome';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {Btn, Empty, IconBtn, Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {ChatLeftRail} from './ChatLeftRail';
import {ChatZaloRecoveryControls} from './ChatZaloRecoveryControls';
import {slotCompositeKey} from './chat-orbit-rail';
import {useOrbitRailState} from './useOrbitRailState';
import {ChatMessageItem} from './ChatMessageItem';
import {ChatRightPanel} from './ChatRightPanel';
import {ChatTranslateBar} from './ChatTranslateBar';
import {CustomerLinkModal} from './CustomerLinkModal';
import {
  clearThreadFilingConflict,
  finishThreadFilingError,
  finishThreadFilingSuccess,
  getThreadFilingRuntime,
  shouldApplyThreadFilingOutcome,
  startThreadFiling,
  type ThreadFilingStore,
} from './chat-filing-state';
import {
  ChatApiError,
  MAX_CHAT_SEARCH_LENGTH,
  adoptChatSuggestion,
  commitChatSuggestions,
  commitSuggestionWrite,
  fetchChatAccounts,
  fetchReminders,
  reminderAction,
  reportChatActivity,
  setReminderPolicy,
  handoverReminderDraft,
  fetchChatThreads,
  fetchThreadCustomerContext,
  fetchThreadMessages,
  getAccountWriteRecords,
  getAccountWriteVersion,
  getSuggestionWriteRecords,
  getSuggestionWriteVersion,
  getThreadWriteRecords,
  getThreadWriteVersion,
  isAbortError,
  linkThreadCustomer,
  prepareChatSuggestions,
  quickCreateThreadCustomer,
  subscribeChatWrites,
  syncChatSessionScope,
  translateChatDraft,
  translateChatMessage,
  updateWaAccountStatus,
} from './chat-client';
import {
  acceptsDesktopChat,
  acceptsDesktopStatus,
  canApplyLiveFillTarget,
  computeWhatsAppLayoutPayload,
  describeDesktopStatus,
  getDesktopBridge,
  hasBlockingOverlay,
  isSameDesktopActiveChat,
  isSameWhatsAppLayout,
  liveDraftKeyForChat,
  matchActiveChatThread,
  migrateLiveDraftToThread,
  resolveDesktopActiveThreadId,
  resolveLiveFillTarget,
  reminderFillInput,
  type ChatViewMode,
  type WhatsAppLayoutPayload,
} from './chat-desktop-state';
import {resolveCustomerLocalTimeForChat} from './chat-phone-tz';
import {
  runAddDesktopSlot,
  runRefreshDesktopSync,
  runReloadDesktopSlot,
  runRemoveDesktopSlot,
  runResetDesktopSlot,
  runSwitchDesktopSlot,
  type DesktopSlotBusyAction,
} from './chat-slot-actions';
import {
  applyDesktopSendTranslateConfig,
  applyDesktopWhatsAppZoom,
  avatarInitials,
  avatarToneIndex,
  loadChatPrefs,
  resolveConfiguredTargetLang,
  saveChatPrefs,
  type ChatWorkbenchPrefs,
} from './chat-prefs';
import {
  MAX_SUGGESTION_INTENT_CODE_POINTS,
  applyAdoptedSuggestion,
  canSubmitQuickCustomer,
  cancelSuggestionGeneration,
  cancelSuggestionGenerationForVersion,
  clearQuickCustomerDraft,
  closeQuickCustomerForm,
  dismissSuggestionSnapshot,
  finishQuickCustomerSubmitError,
  finishSuggestionGenerationError,
  finishSuggestionGenerationSuccess,
  getQuickCustomerDraft,
  getSuggestionDraft,
  isDuplicateCustomerNameConflict,
  openQuickCustomerForm,
  reconcileContextWithThreadLink,
  reconcileCustomerContextSnapshot,
  resolveLinkedCustomerForThread,
  restoreSuggestionSnapshot,
  shouldApplyCustomerContextResponse,
  shouldApplySuggestResponse,
  startQuickCustomerSubmit,
  startSuggestionGeneration,
  updateQuickCustomerFields,
  updateSuggestionIntent, updateSuggestionRevisionQuote,
  upsertRecentSuggestion,
  type QuickCustomerDraftStore,
  type QuickCustomerFieldPatch,
  type SuggestionDraftStore,
  type SuggestionGenerateOptions,
} from './chat-right-panel-state';
import {
  accountStatusToast,
  canLoadMoreThreads,
  canSubmitLinkModal,
  customerLinkToast,
  reconcileAccountsSnapshot,
  reconcileLinkModalTarget,
  reconcileThreadListSnapshot,
  reconcileThreadSnapshot,
  shouldApplyMessagesResponse,
  shouldApplyThreadPage,
  shouldScrollMessagesToBottom,
  type CommittedThreadFilter,
  type CommittedThreadPage,
} from './chat-state';
import {
  applyDetectedLangToThread,
  applyDetectedLangToThreads,
  applyDraftTranslationError,
  applyDraftTranslationResult,
  applyMessageTranslationToList,
  cancelDraftTranslation,
  clearDraftText,
  effectiveDraftTargetLang,
  finishMessageTranslationError,
  finishMessageTranslationSuccess,
  getThreadDraft,
  isPendingBarCollapsed,
  reconcileDraftDefaultTargetLang,
  resolveEffectiveThread,
  shouldApplyMessageTranslation,
  startDraftTranslation,
  startMessageTranslation,
  updateDraftTargetLang,
  updateDraftText,
  type DraftStore,
  type MessageTranslationMap,
} from './chat-translate-state';
import {
  MAX_DRAFT_CODE_POINTS,
  accountSelfReportedInfo,
  accountStatusLabel,
  accountsForMember,
  chatLanguageLabel,
  countCodePoints,
  formatAccountIdentifier,
  formatAccountOptionLabel,
  formatFileSize,
  formatThreadTime,
  mediaDownloadUrl,
  memberOptionsFromAccounts,
  mergeMoreThreads,
  mergeOlderMessages,
  messagePreviewText,
  pendingAccounts,
  resolveDefaultTargetLang,
  stripJid,
  threadDisplayTitle,
  threadSecondaryInfo,
  type ChatForeignLanguage,
} from './chat-utils';

const THREAD_PAGE_SIZE = 50;
const MESSAGE_PAGE_SIZE = 50;

function ReminderBar({hasEnabledAccount, platform, refresh, nowMs, focusedReminderId, onOpen, onFill}: {
  hasEnabledAccount: boolean;
  platform: ChatPlatform;
  refresh: number;
  nowMs: number;
  focusedReminderId?: string | null;
  onOpen: (item: ChatReminder) => void;
  onFill: (item: ChatReminder) => Promise<void>;
}) {
  const [items, setItems] = useState<ChatReminder[]>([]);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  useEffect(() => {
    if (!hasEnabledAccount) {
      setItems([]);
      setLoadError('');
      return;
    }
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const rows = await fetchReminders(controller.signal);
        if (controller.signal.aborted) return;
        setItems(rows.filter(item => item.platform === platform));
        setLoadError('');
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        setLoadError('未能读取提醒');
      }
      timer = setTimeout(load, 15000);
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [platform, busy, retry, refresh, hasEnabledAccount]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setActionError('');
    try {
      await work();
    } catch (error) {
      if (!isAbortError(error)) setActionError(readableError(error instanceof Error ? error.message : '', '操作失败，请重试。'));
    } finally {
      setBusy(false);
    }
  }

  if (!loadError && !actionError && items.length === 0) return null;

  return (
    <>
      {(loadError || actionError) && (
        <div className="chat-strip-alert" role="alert">
          <span>{actionError || loadError}</span>
          <Btn quiet onClick={() => {setActionError(''); setRetry(n => n + 1);}}>刷新提醒</Btn>
        </div>
      )}
      {items.length > 0 && (
        <section className="chat-pending-bar" style={{maxHeight: 'min(220px, 30dvh)'}} aria-label="可能待回复的会话" aria-live="polite" aria-busy={busy}>
          {[...items].sort((a, b) => (b.id === focusedReminderId ? 1 : 0) - (a.id === focusedReminderId ? 1 : 0)).map(item => (
            <div
              className="chat-pending-item"
              key={item.id}
              style={item.id === focusedReminderId ? {borderLeft: '3px solid var(--accent)', paddingLeft: '9px'} : undefined}
            >
              <strong className="chat-thread-title"><span>{item.peerName || '未命名客户'}</span></strong>
              {item.draftSource === 'bot' && <span className="chat-tag">Bot 草稿</span>}
              <span className="chat-pending-summary-text">
                可能待回复，已等待 {Math.max(0, Math.floor((nowMs - Date.parse(item.firstInboundAt)) / 60000))} 分钟
              </span>
              <Btn quiet disabled={busy} onClick={() => onOpen(item)}>查看会话</Btn>
              {item.status === 'draft_ready' ? (
                <>
                  <span dir="auto" lang={item.draftLang}>{item.draftText}</span>
                  {item.draftZhReference && (
                    <span className="chat-reminder-zh-ref">
                      {item.draftSource === 'bot' ? (
                        <>中文对照（Bot 附注）：{item.draftZhReference}</>
                      ) : (
                        <>中文对照（模板原文）：{item.draftZhReference}</>
                      )}
                    </span>
                  )}
                  <span>仅填入输入框，需本人核对后发送</span>
                  <Btn quiet disabled={busy} onClick={() => void run(() => onFill(item))}>填入草稿</Btn>
                </>
              ) : (
                <Btn quiet disabled={busy} onClick={() => void run(async () => {
                  const draft = await reminderAction(item.id, 'draft');
                  setItems(prev => prev.map(r => r.id === draft.id ? {...r, ...draft, status: 'draft_ready'} : r));
                })}>生成确认草稿</Btn>
              )}
              <Btn quiet disabled={busy} onClick={() => void run(async () => {
                await reminderAction(item.id, 'dismiss');
                setItems(prev => prev.filter(r => r.id !== item.id));
              })}>暂不提醒</Btn>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function ChatOrderAction({companyId, threadId}: {companyId: string; threadId: string}) {
  const navigate = useNavigate();
  const {syncAppliedOrder} = useStore();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [runId, setRunId] = useState('');
  const request = useRef<AbortController | null>(null);
  const desktop = botDesktopClient.isDesktopAvailable() && botDesktopClient.hasSchedulerSupport();
  useEffect(() => () => request.current?.abort(), []);

  async function generate() {
    if (!companyId) return setMessage('请先选择卖方公司。');
    if (!desktop) return setMessage('请在电脑桌面端生成单证。');
    if (busy) return;
    setBusy(true);
    setMessage('');
    const controller = new AbortController();
    request.current = controller;
    const {signal} = controller;
    let timer: number;
    const deadline = window.setTimeout(() => {
      controller.abort();
      setBusy(false);
      setMessage('等待时间较长，请重试查看生成进度。');
    }, 5 * 60_000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      clearTimeout(deadline);
    }, {once: true});
    let id = runId;
    async function poll() {
      try {
        const task = await fetchBotPrefill(id, signal);
        if (signal.aborted) return;
        if (task.state === 'completed' && task.appliedQuoteId) {
          const outcome = await syncAppliedOrder(task.appliedQuoteId);
          if (signal.aborted) return;
          if (outcome === 'failed') {
            setMessage('订单已生成，暂时读不到最新内容，请重试查看订单。');
          } else if (outcome === 'dirty_blocked') {
            setMessage('订单已生成，请保存当前修改后重试打开。');
          } else {
            navigate(`/orders/${encodeURIComponent(task.appliedQuoteId)}/preview`, {state: {aiOrderNotice: {
              action: task.payload?.appliedAction, orderNumber: task.payload?.appliedOrderNumber,
              updateSummary: task.payload?.updateSummary,
            }}});
          }
        } else if (['queued', 'leased', 'waiting_device', 'retry_wait'].includes(task.state)) {
          timer = window.setTimeout(() => void poll(), 2000);
          return;
        } else {
          setRunId('');
          setMessage(task.state === 'cancelled' ? '生成已取消，可以重新生成。' :
            task.state === 'expired' ? '生成任务已过期，请重新生成。' :
            '单证未生成，请检查桌面端连接和聊天内容后重试。');
        }
      } catch {
        if (signal.aborted) return;
        setMessage('暂时读不到生成进度，请检查网络后重试。');
      }
      clearTimeout(deadline);
      setBusy(false);
    }
    if (!id) {
      try {
        const res = await botDesktopClient.triggerOwnRun({
          operationId: generateBotOperationId('prefill'), kind: 'order_prefill', threadId, companyId,
        });
        if (signal.aborted) return;
        if (!res.ok || !res.runId) throw new Error(res.error || '未能启动生成，请重试。');
        id = res.runId;
        setRunId(id);
        dispatchBotsInvalidate('chat-order-prefill');
      } catch (err) {
        if (signal.aborted) return;
        clearTimeout(deadline);
        setBusy(false);
        setMessage(readableError(err instanceof Error ? err.message : '', '未能生成单证，请稍后重试。'));
        return;
      }
    }
    await poll();
  }

  return <div className="chat-prefill-bar" aria-label="生成单证">
    <Btn className="chat-prefill-btn" disabled={busy} onClick={() => void generate()}>
      <FileText size={14} weight="regular" aria-hidden="true"/>
      <span aria-live="polite">{busy ? '正在生成单证…' : runId ? '重试查看订单' : '生成单证'}</span>
    </Btn>
    {message && <div className={`chat-prefill-feedback is-${desktop ? 'error' : 'info'}`} role={desktop ? 'alert' : 'status'}>
      <span>{message}</span>
      {!desktop && <Link className="bots-text-link" to="/bots">前往 Bots 查看</Link>}
    </div>}
  </div>;
}

export function ChatPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const platform: ChatPlatform = normalizeChatPlatform(searchParams.get('platform'));
  const targetSlotParam = searchParams.get('slot')?.trim() || null;
  const targetThreadParam = searchParams.get('thread')?.trim() || null;
  const targetReminderParam = searchParams.get('reminder')?.trim() || null;
  const platformLabel = CHAT_PLATFORMS[platform];
  const {user, openAccess} = useSession();
  const companyContext = useCompany();
  const companyId = companyContext?.company?.id ?? '';
  const {getCustomers, syncExternalCustomer, notify} = useStore();
  const isAdmin = user.role === 'admin';
  const blocked = openAccess;
  const sessionScopeKey = openAccess ? '' : `${user.id}:${user.role}`;
  const desktopBridge = getDesktopBridge();
  const hasDesktopBridge = Boolean(desktopBridge);
  const orbitRail = useOrbitRailState(desktopBridge);
  const pendingTargetSlotRef = useRef<{platform: ChatPlatform; slot: string} | null>(null);

  const [chatPrefs, setChatPrefs] = useState<ChatWorkbenchPrefs>(() => loadChatPrefs());
  const [narrowRailOpen, setNarrowRailOpen] = useState(false);
  const [translateLatencyByKey, setTranslateLatencyByKey] = useState<Record<string, number>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [chatMode, setChatMode] = useState<ChatViewMode>(() =>
    getDesktopBridge() ? 'live' : 'archive',
  );
  const isLiveMode = hasDesktopBridge && chatMode === 'live';
  const platformUnsupportedInLive =
    isLiveMode && platform !== 'whatsapp' && typeof desktopBridge?.switchPlatform !== 'function';
  const unsupportedPlatformNotice = platformUnsupportedInLive
    ? `当前桌面客户端暂不支持 ${platformLabel}，请升级客户端`
    : '';
  const [latestStatus, setDesktopStatus] = useState<DesktopSyncStatus | null>(null);
  const desktopStatusRef = useRef<DesktopSyncStatus | null>(null);
  const desktopStatus = (latestStatus?.platform ?? 'whatsapp') === platform ? latestStatus : null;
  const lastSlotByPlatform = useRef<Partial<Record<ChatPlatform, string>>>({});
  const residentViews = latestStatus?.liveViews?.filter(view => view.platform === platform);
  const targetView = residentViews?.find(view => view.slot === lastSlotByPlatform.current[platform])
    ?? residentViews?.find(view => view.slot === 'primary') ?? residentViews?.[0];
  const warmPlatform = Boolean(targetView?.warm && targetView.waState !== 'error');
  const [desktopActiveChat, setDesktopActiveChat] = useState<DesktopActiveChat | null>(null);
  const [desktopBusyAction, setDesktopBusyAction] = useState<DesktopSlotBusyAction>(null);
  const [livePlatformReady, setLivePlatformReady] = useState<ChatPlatform | null>(() =>
    desktopBridge && typeof desktopBridge.switchPlatform !== 'function' ? 'whatsapp' : null,
  );
  const [platformSwitchError, setPlatformSwitchError] = useState('');
  const [platformSwitchRetryTick, setPlatformSwitchRetryTick] = useState(0);
  const livePlatformPending =
    isLiveMode && !platformUnsupportedInLive && !warmPlatform && livePlatformReady !== platform;
  const liveActionsDisabled =
    platformUnsupportedInLive || livePlatformPending || Boolean(platformSwitchError);
  const [liveMatchedThread, setLiveMatchedThread] = useState<ChatThread | null>(null);
  const [liveLookupRetryTick, setLiveLookupRetryTick] = useState(0);

  const [accounts, setAccounts] = useState<WaAccount[]>([]);
  const [accountsError, setAccountsError] = useState('');
  const [busyAccountIds, setBusyAccountIds] = useState<Record<string, boolean>>({});
  const [accountActionError, setAccountActionError] = useState<{
    id: string;
    status: 'active' | 'disabled';
    message: string;
  } | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [needsReplyOnly, setNeedsReplyOnly] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);
  const [reminderTick, setReminderTick] = useState(0);
  const [reminderPolicyBusy, setReminderPolicyBusy] = useState(false);
  const reminderSelection = useRef<string | null>(null);
  const lastActivity = useRef({id: '', at: 0});
  const [messagesRetryTick, setMessagesRetryTick] = useState(0);

  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [threadsHasMore, setThreadsHasMore] = useState(false);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [loadingMoreThreads, setLoadingMoreThreads] = useState(false);
  const [threadsError, setThreadsError] = useState('');

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const [activeThreadDetail, setActiveThreadDetail] = useState<ChatThread | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [messagesHasMore, setMessagesHasMore] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [messagesError, setMessagesError] = useState('');

  const [linkModalTarget, setLinkModalTarget] = useState<ChatThread | null>(null);
  const [linkingCustomer, setLinkingCustomer] = useState(false);
  const [linkError, setLinkError] = useState('');
  const [previewImage, setPreviewImage] = useState<ChatMediaItem | null>(null);
  const [showTranslations, setShowTranslations] = useState(true);
  const [pendingCollapsed, setPendingCollapsed] = useState(false);
  const [messageTranslateMap, setMessageTranslateMap] = useState<MessageTranslationMap>({});
  const [draftStore, setDraftStore] = useState<DraftStore>({});

  const [desktopRightOpen, setDesktopRightOpen] = useState(true);
  const [rightPaneWidth, setRightPaneWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('vela-chat-right-width-v1'));
      if (Number.isFinite(saved) && saved >= 260 && saved <= 520) return saved;
    } catch {}
    return 312;
  });
  const [resizingRightPane, setResizingRightPane] = useState(false);
  const [narrowPanelActive, setNarrowPanelActive] = useState(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 1100px)').matches
      : false,
  );

  useRegisterShellRightPanel(
    !blocked,
    isNarrowViewport ? narrowPanelActive : desktopRightOpen,
    (isNarrowViewport ? narrowPanelActive : desktopRightOpen) ? '收起右侧面板' : '展开右侧面板',
    () => {
      if (isNarrowViewport) switchNarrowPanel(!narrowPanelActive);
      else setDesktopRightOpen(prev => !prev);
    },
  );

  const handleStartResizeRightPane = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = rightPaneWidth;
    setResizingRightPane(true);
    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.max(260, Math.min(520, Math.round(startWidth + (startX - moveEvent.clientX))));
      setRightPaneWidth(next);
    };
    const onUp = () => {
      setResizingRightPane(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      try {
        window.localStorage.setItem('vela-chat-right-width-v1', String(rightPaneWidthRef.current));
      } catch {}
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };
  const rightPaneWidthRef = useRef(rightPaneWidth);
  rightPaneWidthRef.current = rightPaneWidth;
  const [customerContext, setCustomerContext] = useState<ChatCustomerContextResponse | null>(null);
  const [customerContextLoading, setCustomerContextLoading] = useState(false);
  const [customerContextError, setCustomerContextError] = useState('');
  const [customerContextTick, setCustomerContextTick] = useState(0);
  const [quickCreatedCustomers, setQuickCreatedCustomers] = useState<Customer[]>([]);
  const [suggestionDraftStore, setSuggestionDraftStore] = useState<SuggestionDraftStore>({});
  const [quickCustomerDraftStore, setQuickCustomerDraftStore] = useState<QuickCustomerDraftStore>({});
  const [threadFilingStore, setThreadFilingStore] = useState<ThreadFilingStore>({});
  const threadFilingStoreRef = useRef<ThreadFilingStore>({});
  threadFilingStoreRef.current = threadFilingStore;
  const [bindingRefresh, setBindingRefresh] = useState<{
    threadId: string;
    status: 'loading' | 'failed';
    error: string;
  } | null>(null);

  const threadsEpochRef = useRef(0);
  const messagesEpochRef = useRef(0);
  const contextEpochRef = useRef(0);
  const lastStaleContextRetryVersionRef = useRef(0);
  const bindingRefreshTrackerRef = useRef<{
    threadId: string;
    messagesSettled: boolean;
    messagesOk: boolean;
    contextSettled: boolean;
  } | null>(null);
  const activeSuggestMetaRef = useRef<{
    threadId: string;
    customerId: string | null;
    requestVersion: number;
  } | null>(null);
  const committedThreadPageRef = useRef<CommittedThreadPage | null>(null);
  const loadMoreThreadsAbortRef = useRef<AbortController | null>(null);
  const loadOlderMessagesAbortRef = useRef<AbortController | null>(null);
  const messageTranslateMapRef = useRef<MessageTranslationMap>({});
  const messageTranslateAbortRef = useRef<Map<string, AbortController>>(new Map());
  const draftStoreRef = useRef<DraftStore>({});
  const draftAbortRef = useRef<AbortController | null>(null);
  const suggestionDraftStoreRef = useRef<SuggestionDraftStore>({});
  const quickCustomerDraftStoreRef = useRef<QuickCustomerDraftStore>({});
  const suggestAbortRef = useRef<AbortController | null>(null);
  const adoptSeqBySuggestionRef = useRef<Map<string, number>>(new Map());
  const quickCreatedCustomersRef = useRef<Customer[]>([]);
  const activeTargetLangRef = useRef<ChatForeignLanguage>('en');
  const activeThreadRef = useRef<ChatThread | null>(null);
  const activeThreadDetailRef = useRef<ChatThread | null>(null);
  const prevThreadIdForDraftRef = useRef<string | null>(null);
  const prevDraftKeyRef = useRef<string | null>(null);
  const activeDraftKeyRef = useRef<string | null>(null);
  const chatPrefsRef = useRef<ChatWorkbenchPrefs>(chatPrefs);
  chatPrefsRef.current = chatPrefs;
  const defaultSendLangPrefRef = useRef(chatPrefs.defaultSendLang);
  defaultSendLangPrefRef.current = chatPrefs.defaultSendLang;
  const isLiveModeRef = useRef(isLiveMode);
  isLiveModeRef.current = isLiveMode;
  const platformRef = useRef<ChatPlatform>(platform);
  platformRef.current = platform;
  const companyIdRef = useRef(companyId);
  companyIdRef.current = companyId;
  const prevCompanyIdRef = useRef(companyId);
  const prevPlatformRef = useRef<ChatPlatform>(platform);
  const platformSwitchSeqRef = useRef(0);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const isNarrowViewportRef = useRef(isNarrowViewport);
  isNarrowViewportRef.current = isNarrowViewport;
  const narrowPanelActiveRef = useRef(narrowPanelActive);
  narrowPanelActiveRef.current = narrowPanelActive;
  const accountsRef = useRef<WaAccount[]>(accounts);
  accountsRef.current = accounts;
  const desktopActiveChatRef = useRef<DesktopActiveChat | null>(desktopActiveChat);
  desktopActiveChatRef.current = desktopActiveChat;
  const waHostRef = useRef<HTMLDivElement | null>(null);
  const lastSentLayoutRef = useRef<WhatsAppLayoutPayload | null>(null);
  const lastCommittedLayoutRef = useRef<WhatsAppLayoutPayload | null>(null);
  const layoutCommitEpochRef = useRef(0);
  const layoutCommitWaitersRef = useRef<
    Set<(event: {epoch: number; visible: boolean; ok: boolean}) => void>
  >(new Set());
  const liveLookupRef = useRef<{
    inFlightToken: string | null;
    completedToken: string | null;
    completedWithoutAccount: boolean;
  }>({
    inFlightToken: null,
    completedToken: null,
    completedWithoutAccount: false,
  });
  const handledDraftConflictsRef = useRef<Set<string>>(new Set());
  const translateRateLimitedUntilRef = useRef(0);
  const lastTranslate429NoticeUntilRef = useRef(0);
  const mountedRef = useRef(true);

  const selectedThreadIdRef = useRef<string | null>(null);
  const linkModalTargetRef = useRef<ChatThread | null>(null);
  const messageStreamRef = useRef<HTMLDivElement>(null);
  const pendingScrollRestoreRef = useRef<{prevHeight: number; prevTop: number} | null>(null);
  const savedConvoScrollTopRef = useRef<number | null>(null);
  const scrollToBottomRef = useRef(false);

  function updateChatPrefs(
    patch: Partial<ChatWorkbenchPrefs>,
    options?: {requirePersistence?: boolean},
  ): boolean {
    const next = {...chatPrefsRef.current, ...patch};
    const saved = saveChatPrefs(next);
    if (!saved && options?.requirePersistence) {
      return false;
    }
    chatPrefsRef.current = next;
    setChatPrefs(next);
    return saved;
  }

  function toggleLeftRail() {
    if (isNarrowViewport) {
      setNarrowRailOpen(prev => !prev);
      return;
    }
    updateChatPrefs({leftRailCollapsed: !chatPrefsRef.current.leftRailCollapsed});
  }

  function resolvePreferredDefaultTargetLang(
    thread: Pick<ChatThread, 'detectedLang'> | null | undefined,
    customer?: Pick<Customer, 'language'> | null,
  ): ChatForeignLanguage {
    return resolveConfiguredTargetLang(
      defaultSendLangPrefRef.current,
      resolveDefaultTargetLang(thread, customer),
    );
  }

  function commitMessageTranslateMap(
    updater: (prev: MessageTranslationMap) => MessageTranslationMap,
  ) {
    const next = updater(messageTranslateMapRef.current);
    messageTranslateMapRef.current = next;
    setMessageTranslateMap(next);
  }

  function commitDraftStore(updater: (prev: DraftStore) => DraftStore) {
    const next = updater(draftStoreRef.current);
    draftStoreRef.current = next;
    setDraftStore(next);
  }

  function commitSuggestionDraftStore(
    updater: (prev: SuggestionDraftStore) => SuggestionDraftStore,
  ) {
    const next = updater(suggestionDraftStoreRef.current);
    suggestionDraftStoreRef.current = next;
    setSuggestionDraftStore(next);
  }

  function commitQuickCustomerDraftStore(
    updater: (prev: QuickCustomerDraftStore) => QuickCustomerDraftStore,
  ) {
    const next = updater(quickCustomerDraftStoreRef.current);
    quickCustomerDraftStoreRef.current = next;
    setQuickCustomerDraftStore(next);
  }

  function abortAllMessageTranslations() {
    for (const controller of messageTranslateAbortRef.current.values()) {
      controller.abort();
    }
    messageTranslateAbortRef.current.clear();
  }

  function abortActiveDraftRequest() {
    draftAbortRef.current?.abort();
    draftAbortRef.current = null;
  }

  function abortActiveSuggestRequest() {
    suggestAbortRef.current?.abort();
    suggestAbortRef.current = null;
    activeSuggestMetaRef.current = null;
  }

  function startBindingRefreshForThread(threadId: string) {
    bindingRefreshTrackerRef.current = {
      threadId,
      messagesSettled: false,
      messagesOk: false,
      contextSettled: false,
    };
    setBindingRefresh({threadId, status: 'loading', error: ''});
    setRefreshTick(tick => tick + 1);
  }

  function settleBindingRefreshPart(
    threadId: string,
    part: 'messages' | 'context',
    ok: boolean,
  ) {
    const tracker = bindingRefreshTrackerRef.current;
    if (!tracker || tracker.threadId !== threadId) return;
    if (part === 'messages') {
      tracker.messagesSettled = true;
      tracker.messagesOk = ok;
    } else {
      tracker.contextSettled = true;
    }
    if (!tracker.messagesSettled || !tracker.contextSettled) return;
    bindingRefreshTrackerRef.current = null;
    if (tracker.messagesOk) {
      setBindingRefresh(prev => (prev?.threadId === threadId ? null : prev));
    } else {
      setBindingRefresh({
        threadId,
        status: 'failed',
        error: '刷新客户关联失败，请重新读取。',
      });
    }
  }

  function syncDraftDefaultLanguageForThread(
    thread: Pick<ChatThread, 'id' | 'detectedLang' | 'customerId'>,
  ) {
    const matchedCustomer = thread.customerId
      ? getCustomers().find(customer => customer.id === thread.customerId) ??
        quickCreatedCustomersRef.current.find(customer => customer.id === thread.customerId) ??
        null
      : null;
    const nextDefault = resolvePreferredDefaultTargetLang(thread, matchedCustomer);
    let invalidated = false;
    commitDraftStore(prev => {
      const reconciled = reconcileDraftDefaultTargetLang(prev, thread.id, nextDefault);
      invalidated = reconciled.invalidated;
      return reconciled.store;
    });
    if (selectedThreadIdRef.current === thread.id) {
      if (invalidated) abortActiveDraftRequest();
      activeTargetLangRef.current = effectiveDraftTargetLang(
        getThreadDraft(draftStoreRef.current, thread.id),
        nextDefault,
      );
    }
  }

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width: 1100px)');
    const sync = () => {
      setIsNarrowViewport(media.matches);
      if (!media.matches) setNarrowRailOpen(false);
    };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!hasDesktopBridge || !isLiveMode || blocked || platformUnsupportedInLive) return;
    applyDesktopWhatsAppZoom(chatPrefs.waZoom);
  }, [hasDesktopBridge, isLiveMode, blocked, platformUnsupportedInLive, platform, chatPrefs.waZoom]);

  useEffect(() => {
    if (!hasDesktopBridge || blocked) return;
    applyDesktopSendTranslateConfig({
      enabled: chatPrefs.sendRealtimeTranslate,
      targetLang: chatPrefs.defaultSendLang,
      tone: chatPrefs.translateTone,
    });
  }, [hasDesktopBridge, blocked, isLiveMode, chatPrefs.sendRealtimeTranslate, chatPrefs.defaultSendLang, chatPrefs.translateTone]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortAllMessageTranslations();
      abortActiveDraftRequest();
      abortActiveSuggestRequest();
    };
  }, []);

  useEffect(() => {
    syncChatSessionScope(sessionScopeKey);
    abortAllMessageTranslations();
    abortActiveDraftRequest();
    abortActiveSuggestRequest();
    messageTranslateMapRef.current = {};
    setMessageTranslateMap({});
    draftStoreRef.current = {};
    setDraftStore({});
    suggestionDraftStoreRef.current = {};
    setSuggestionDraftStore({});
    quickCustomerDraftStoreRef.current = {};
    setQuickCustomerDraftStore({});
    quickCreatedCustomersRef.current = [];
    setQuickCreatedCustomers([]);
    adoptSeqBySuggestionRef.current.clear();
    bindingRefreshTrackerRef.current = null;
    setBindingRefresh(null);
    setCustomerContext(null);
    setCustomerContextError('');
    setCustomerContextLoading(false);
    setLiveMatchedThread(null);
    setTranslateLatencyByKey({});
    liveLookupRef.current = {
      inFlightToken: null,
      completedToken: null,
      completedWithoutAccount: false,
    };
    handledDraftConflictsRef.current.clear();
    translateRateLimitedUntilRef.current = 0;
    lastTranslate429NoticeUntilRef.current = 0;
    lastStaleContextRetryVersionRef.current = 0;
  }, [sessionScopeKey]);

  function notifyLayoutCommitWaiters(event: {epoch: number; visible: boolean; ok: boolean}) {
    for (const waiter of [...layoutCommitWaitersRef.current]) {
      waiter(event);
    }
  }

  function waitForVisibleWhatsAppLayout(timeoutMs = 2000): Promise<boolean> {
    if (lastCommittedLayoutRef.current?.visible === true) {
      return Promise.resolve(true);
    }
    const startEpoch = layoutCommitEpochRef.current;
    return new Promise<boolean>(resolve => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        layoutCommitWaitersRef.current.delete(onCommit);
        resolve(ok);
      };
      const onCommit = (event: {epoch: number; visible: boolean; ok: boolean}) => {
        if (event.ok && event.visible) {
          finish(true);
        } else if (event.epoch > startEpoch && (!event.ok || !event.visible)) {
          finish(false);
        }
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      layoutCommitWaitersRef.current.add(onCommit);
    });
  }

  useLayoutEffect(() => {
    if (prevPlatformRef.current === platform) return;
    prevPlatformRef.current = platform;
    platformSwitchSeqRef.current += 1;
    threadsEpochRef.current += 1;
    messagesEpochRef.current += 1;
    contextEpochRef.current += 1;
    loadMoreThreadsAbortRef.current?.abort();
    loadMoreThreadsAbortRef.current = null;
    loadOlderMessagesAbortRef.current?.abort();
    loadOlderMessagesAbortRef.current = null;
    abortAllMessageTranslations();
    abortActiveDraftRequest();
    abortActiveSuggestRequest();
    committedThreadPageRef.current = null;
    if (!warmPlatform) {
      lastSentLayoutRef.current = null;
      lastCommittedLayoutRef.current = null;
    }
    bindingRefreshTrackerRef.current = null;
    setBindingRefresh(null);
    setPlatformSwitchError('');
    const legacyWhatsApp = desktopBridge && typeof desktopBridge.switchPlatform !== 'function' && platform === 'whatsapp';
    setLivePlatformReady(warmPlatform || legacyWhatsApp ? platform : null);
    desktopActiveChatRef.current = null;
    setDesktopActiveChat(null);
    setLiveMatchedThread(null);
    liveLookupRef.current = {
      inFlightToken: null,
      completedToken: null,
      completedWithoutAccount: false,
    };
    accountsRef.current = [];
    setAccounts([]);
    setSelectedAccountId('');
    setThreads([]);
    setThreadsHasMore(false);
    selectedThreadIdRef.current = null;
    setSelectedThreadId(null);
    activeThreadDetailRef.current = null;
    setActiveThreadDetail(null);
    setMessages([]);
    setMessagesHasMore(false);
    setMessagesError('');
    setCustomerContext(null);
    setCustomerContextError('');
    linkModalTargetRef.current = null;
    setLinkModalTarget(null);
    setLinkError('');
    setPreviewImage(null);
    setAccountsError('');
    setThreadsError('');
    setAccountActionError(null);
    setMobileThreadOpen(false);
    setNarrowPanelActive(false);
  }, [platform]);

  function syncDesktopChat(chat: DesktopActiveChat | null) {
    if (isSameDesktopActiveChat(desktopActiveChatRef.current, chat)) return;
    desktopActiveChatRef.current = chat;
    setDesktopActiveChat(chat);
  }

  function syncDesktopStatus(status: DesktopSyncStatus) {
    if (!acceptsDesktopStatus(desktopStatusRef.current, status, platformRef.current)) return false;
    const previous = desktopStatusRef.current;
    if (previous?.generation !== status.generation || status.waState === 'idle') {
      lastSlotByPlatform.current = {};
    }
    if (status.waState !== 'idle') lastSlotByPlatform.current[status.platform ?? 'whatsapp'] = status.slot;
    if (previous && (previous.slot !== status.slot || previous.generation !== status.generation)) {
      contextEpochRef.current++;
      setCustomerContext(null);
      setCustomerContextError('');
      setLiveMatchedThread(null);
      syncDesktopChat(null);
      liveLookupRef.current = {inFlightToken: null, completedToken: null, completedWithoutAccount: false};
    }
    desktopStatusRef.current = status;
    setDesktopStatus(status);
    if (status.activeChat !== undefined) syncDesktopChat(status.activeChat);
    return true;
  }

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge || blocked) return;
    let active = true;
    const offStatus = bridge.onStatus(status => {
      if (active) syncDesktopStatus(status);
    });
    const offActiveChat = bridge.onActiveChat(chat => {
      if (active && acceptsDesktopChat(desktopStatusRef.current, chat, platformRef.current)) {
        syncDesktopChat(chat);
      }
    });
    const offNotice =
      typeof bridge.onSyncNotice === 'function'
        ? bridge.onSyncNotice(message => {
            const cleaned = typeof message === 'string' ? message.trim() : '';
            if (active && cleaned) {
              notify({text: readableError(cleaned, cleaned), kind: 'info'});
            }
          })
        : null;
    return () => {
      active = false;
      offStatus();
      offActiveChat();
      offNotice?.();
    };
  }, [hasDesktopBridge, blocked]);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge || blocked) return;
    const seq = ++platformSwitchSeqRef.current;
    const targetPlatform = platform;
    let active = true;
    const supportsSwitch = typeof bridge.switchPlatform === 'function';
    if (!supportsSwitch) {
      setPlatformSwitchError('');
      if (targetPlatform !== 'whatsapp') {
        setDesktopStatus(null);
        setLivePlatformReady(null);
        return () => {
          active = false;
        };
      }
      setLivePlatformReady('whatsapp');
      void bridge
        .getStatus()
        .then(status => {
          if (
            active &&
            mountedRef.current &&
            platformSwitchSeqRef.current === seq &&
            platformRef.current === 'whatsapp' &&
            status
          ) {
            syncDesktopStatus(status);
          }
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }
    if (!isLiveMode) {
      void bridge
        .getStatus()
        .then(status => {
          if (
            active &&
            mountedRef.current &&
            platformSwitchSeqRef.current === seq &&
            platformRef.current === targetPlatform &&
            status &&
            (!status.platform || status.platform === targetPlatform)
          ) {
            syncDesktopStatus(status);
          }
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }
    setPlatformSwitchError('');
    void bridge
      .switchPlatform!(targetPlatform)
      .then(status => {
        if (
          !active ||
          !mountedRef.current ||
          platformSwitchSeqRef.current !== seq ||
          platformRef.current !== targetPlatform
        ) {
          return;
        }
        if (!status || !syncDesktopStatus(status)) {
          const latest = desktopStatusRef.current;
          if (latest?.platform !== targetPlatform || latest.waState === 'idle') {
            throw new Error('聊天状态已变更，请重新切换。');
          }
        }
        if (!warmPlatform) lastSentLayoutRef.current = null;
        setPlatformSwitchError('');
        setLivePlatformReady(targetPlatform);
        if (!warmPlatform) applyDesktopWhatsAppZoom(chatPrefsRef.current.waZoom);
      })
      .catch(error => {
        if (
          !active ||
          !mountedRef.current ||
          platformSwitchSeqRef.current !== seq ||
          platformRef.current !== targetPlatform
        ) {
          return;
        }
        const message = readableError(
          error instanceof Error ? error.message : '',
          `切换至 ${CHAT_PLATFORMS[targetPlatform]} 失败，请稍后重试。`,
        );
        setLivePlatformReady(null);
        setPlatformSwitchError(message);
        notify({
          text: message,
          kind: 'error',
        });
      });
    return () => {
      active = false;
    };
  }, [hasDesktopBridge, blocked, isLiveMode, platform, platformSwitchRetryTick]);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge || blocked || typeof bridge.setAutoTranslate !== 'function') return;
    void bridge.setAutoTranslate(showTranslations).catch(() => {});
  }, [hasDesktopBridge, blocked, showTranslations]);

  useEffect(() => {
    return () => {
      const bridge = getDesktopBridge();
      if (!bridge) return;
      const epoch = ++layoutCommitEpochRef.current;
      const hidden = {visible: false, bounds: null};
      lastSentLayoutRef.current = hidden;
      lastCommittedLayoutRef.current = hidden;
      notifyLayoutCommitWaiters({epoch, visible: false, ok: false});
      void bridge.setWhatsAppLayout(hidden).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (blocked || !sessionScopeKey) return;
    syncChatSessionScope(sessionScopeKey);
    return subscribeChatWrites(sessionScopeKey, event => {
      if (event.kind === 'account') {
        setAccounts(prev => prev.map(item => (item.id === event.account.id ? event.account : item)));
      } else if (event.kind === 'thread') {
        setThreads(prev => prev.map(item => (item.id === event.thread.id ? event.thread : item)));
        setLiveMatchedThread(prev => (prev?.id === event.thread.id ? event.thread : prev));
        if (selectedThreadIdRef.current === event.thread.id) {
          activeThreadDetailRef.current = event.thread;
          setActiveThreadDetail(event.thread);
          setCustomerContext(prev => reconcileContextWithThreadLink(prev, event.thread));
          syncDraftDefaultLanguageForThread(event.thread);
          abortActiveSuggestRequest();
          commitSuggestionDraftStore(prev => cancelSuggestionGeneration(prev, event.thread.id));
          setCustomerContextTick(tick => tick + 1);
        }
        setLinkModalTarget(prev => {
          if (prev?.id !== event.thread.id) return prev;
          linkModalTargetRef.current = event.thread;
          return event.thread;
        });
      } else if (event.kind === 'suggestion') {
        if (selectedThreadIdRef.current === event.suggestion.threadId) {
          setCustomerContext(prev =>
            prev && prev.threadId === event.suggestion.threadId
              ? {
                  ...prev,
                  recentSuggestions: applyAdoptedSuggestion(
                    prev.recentSuggestions,
                    event.suggestion,
                  ),
                }
              : prev,
          );
        }
      }
    });
  }, [blocked, sessionScopeKey]);

  const liveCandidateThreads = useMemo(
    () => (liveMatchedThread ? [liveMatchedThread, ...threads] : threads),
    [liveMatchedThread, threads],
  );
  const liveResolvedThreadId = useMemo(
    () =>
      isLiveMode
        ? resolveDesktopActiveThreadId(
            desktopActiveChat,
            liveCandidateThreads,
            accounts,
            activeThreadDetail,
          )
        : null,
    [isLiveMode, desktopActiveChat, liveCandidateThreads, accounts, activeThreadDetail],
  );
  const effectiveThreadId = isLiveMode ? liveResolvedThreadId : selectedThreadId;

  useEffect(() => {
    selectedThreadIdRef.current = effectiveThreadId;
    const prevId = prevThreadIdForDraftRef.current;
    if (prevId && prevId !== effectiveThreadId) {
      abortActiveDraftRequest();
      commitDraftStore(prev => cancelDraftTranslation(prev, prevId));
      abortActiveSuggestRequest();
      commitSuggestionDraftStore(prev => cancelSuggestionGeneration(prev, prevId));
      if (bindingRefreshTrackerRef.current?.threadId === prevId) {
        bindingRefreshTrackerRef.current = null;
      }
      setBindingRefresh(prev => (prev?.threadId === effectiveThreadId ? prev : null));
    }
    prevThreadIdForDraftRef.current = effectiveThreadId;
  }, [effectiveThreadId]);

  useEffect(() => {
    linkModalTargetRef.current = linkModalTarget;
  }, [linkModalTarget]);

  function openLinkModal(thread: ChatThread) {
    linkModalTargetRef.current = thread;
    setLinkError('');
    setLinkModalTarget(thread);
  }

  function closeLinkModal() {
    linkModalTargetRef.current = null;
    setLinkModalTarget(null);
    setLinkError('');
  }

  useEffect(() => {
    setLinkModalTarget(current => {
      const next = reconcileLinkModalTarget(current, effectiveThreadId);
      if (current && !next) {
        linkModalTargetRef.current = null;
        setLinkError('');
      }
      return next;
    });
  }, [effectiveThreadId]);

  const liveWaJid = desktopActiveChat?.waJid.trim() ?? '';
  const livePeerJid = desktopActiveChat?.peerJid.trim() ?? '';
  const liveIsGroup = Boolean(desktopActiveChat?.isGroup);
  const liveExplicitThreadId = desktopActiveChat?.threadId?.trim() ?? '';
  const liveSyncKey = `${desktopStatus?.accountStatus ?? ''}|${desktopStatus?.lastSyncAt ?? ''}`;
  const liveHasKnownAccount = Boolean(
    liveWaJid && accounts.some(account => account.waJid.trim() === liveWaJid),
  );

  useEffect(() => {
    if (
      liveHasKnownAccount &&
      !liveResolvedThreadId &&
      liveLookupRef.current.completedWithoutAccount &&
      !liveLookupRef.current.inFlightToken
    ) {
      liveLookupRef.current.completedToken = null;
      liveLookupRef.current.completedWithoutAccount = false;
      setLiveLookupRetryTick(tick => tick + 1);
    }
  }, [liveHasKnownAccount, liveResolvedThreadId]);

  useEffect(() => {
    const activeKey = liveWaJid && livePeerJid ? `${liveWaJid}::${livePeerJid}` : '';
    const lookupToken = activeKey ? `${platform}|${activeKey}|${liveSyncKey}` : '';
    if (
      liveLookupRef.current.completedToken &&
      liveLookupRef.current.completedToken !== lookupToken
    ) {
      liveLookupRef.current.completedToken = null;
      liveLookupRef.current.completedWithoutAccount = false;
    }
    if (
      !isLiveMode ||
      blocked ||
      !sessionScopeKey ||
      !activeKey ||
      liveIsGroup ||
      Boolean(liveExplicitThreadId) ||
      Boolean(liveResolvedThreadId) ||
      !lookupToken ||
      liveLookupRef.current.inFlightToken === lookupToken ||
      liveLookupRef.current.completedToken === lookupToken
    ) {
      return;
    }

    liveLookupRef.current.inFlightToken = lookupToken;
    const controller = new AbortController();
    const accountReadVersion = getAccountWriteVersion(sessionScopeKey);
    const threadReadVersion = getThreadWriteVersion(sessionScopeKey);
    const snapshotChat = desktopActiveChatRef.current;
    const currentAccounts = accountsRef.current;
    const knownAccount = currentAccounts.find(account => account.waJid.trim() === liveWaJid);
    const lookupQuery = isMetaKey(livePeerJid) || isZaloKey(livePeerJid)
      ? snapshotChat?.peerName.trim() || undefined
      : snapshotChat?.peerPhone.trim() || stripJid(livePeerJid) || undefined;

    void (async () => {
      let hadMatchedAccount = Boolean(knownAccount);
      try {
        let freshAccounts = currentAccounts;
        if (!knownAccount && liveWaJid) {
          const fetchedAccounts = await fetchChatAccounts(controller.signal, platform);
          if (controller.signal.aborted || !mountedRef.current || platformRef.current !== platform) return;
          freshAccounts = reconcileAccountsSnapshot(
            fetchedAccounts,
            accountReadVersion,
            getAccountWriteRecords(sessionScopeKey),
          );
          const currentHasWa = accountsRef.current.some(
            account => account.waJid.trim() === liveWaJid,
          );
          const fetchedHasWa = freshAccounts.some(account => account.waJid.trim() === liveWaJid);
          if (!currentHasWa || fetchedHasWa) {
            accountsRef.current = freshAccounts;
            setAccounts(freshAccounts);
          }
        }
        const accountsForRequest = accountsRef.current.length ? accountsRef.current : freshAccounts;
        const matchedAccount = accountsForRequest.find(
          account => account.waJid.trim() === liveWaJid,
        );
        hadMatchedAccount = Boolean(matchedAccount);
        const result = await fetchChatThreads(
          {
            limit: 30,
            offset: 0,
            platform,
            accountId: matchedAccount?.id,
            q: lookupQuery,
          },
          controller.signal,
        );
        if (controller.signal.aborted || !mountedRef.current || platformRef.current !== platform) return;
        const reconciled = reconcileThreadListSnapshot(
          result.threads,
          threadReadVersion,
          getThreadWriteRecords(sessionScopeKey),
        );
        const latestAccounts = accountsRef.current.length ? accountsRef.current : freshAccounts;
        const latestMatchedAccount = latestAccounts.find(
          account => account.waJid.trim() === liveWaJid,
        );
        const targetChat =
          desktopActiveChatRef.current &&
          desktopActiveChatRef.current.waJid.trim() === liveWaJid &&
          desktopActiveChatRef.current.peerJid.trim() === livePeerJid
            ? desktopActiveChatRef.current
            : snapshotChat;
        const matched = targetChat
          ? matchActiveChatThread(targetChat, reconciled, latestAccounts)
          : null;
        if (matched) {
          setLiveMatchedThread(matched);
          liveLookupRef.current.completedToken = lookupToken;
          liveLookupRef.current.completedWithoutAccount = false;
        } else if (!hadMatchedAccount && latestMatchedAccount) {
          if (liveLookupRef.current.inFlightToken === lookupToken) {
            liveLookupRef.current.inFlightToken = null;
          }
          liveLookupRef.current.completedToken = null;
          liveLookupRef.current.completedWithoutAccount = false;
          setLiveLookupRetryTick(tick => tick + 1);
        } else {
          liveLookupRef.current.completedToken = lookupToken;
          liveLookupRef.current.completedWithoutAccount = !latestMatchedAccount;
        }
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
      } finally {
        if (liveLookupRef.current.inFlightToken === lookupToken) {
          liveLookupRef.current.inFlightToken = null;
        }
      }
    })();

    return () => {
      controller.abort();
      if (liveLookupRef.current.inFlightToken === lookupToken) {
        liveLookupRef.current.inFlightToken = null;
      }
    };
  }, [
    platform,
    isLiveMode,
    blocked,
    sessionScopeKey,
    platform,
    liveWaJid,
    livePeerJid,
    liveIsGroup,
    liveExplicitThreadId,
    liveResolvedThreadId,
    liveSyncKey,
    liveLookupRetryTick,
  ]);

  useEffect(() => {
    const timer = setTimeout(
      () => setDebouncedQuery(searchInput.trim().slice(0, MAX_CHAT_SEARCH_LENGTH)),
      240,
    );
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (blocked || !sessionScopeKey) return;
    const readVersion = getAccountWriteVersion(sessionScopeKey);
    const controller = new AbortController();
    setAccountsError('');
    setAccountActionError(null);
    fetchChatAccounts(controller.signal, platform)
      .then(list => {
        if (controller.signal.aborted || platformRef.current !== platform) return;
        const reconciled = reconcileAccountsSnapshot(
          list,
          readVersion,
          getAccountWriteRecords(sessionScopeKey),
        );
        accountsRef.current = reconciled;
        setAccounts(reconciled);
      })
      .catch(error => {
        if (controller.signal.aborted || isAbortError(error) || platformRef.current !== platform) return;
        setAccountsError(
          readableError(error instanceof Error ? error.message : '', '读取账号列表失败，请稍后重试。'),
        );
      });
    return () => controller.abort();
  }, [blocked, sessionScopeKey, platform, refreshTick]);

  const memberOptions = useMemo(() => memberOptionsFromAccounts(accounts), [accounts]);
  const visibleAccountOptions = useMemo(
    () => (isAdmin ? accountsForMember(accounts, selectedMemberId) : accounts),
    [accounts, isAdmin, selectedMemberId],
  );
  const pendingAccountList = useMemo(
    () => (isAdmin ? pendingAccounts(accounts) : []),
    [accounts, isAdmin],
  );
  const isPendingCollapsed = isPendingBarCollapsed(pendingAccountList.length, pendingCollapsed);

  useEffect(() => {
    if (pendingAccountList.length <= 1) {
      setPendingCollapsed(false);
    }
  }, [pendingAccountList.length]);
  const accountById = useMemo(
    () => new Map(accounts.map(account => [account.id, account])),
    [accounts],
  );

  useEffect(() => {
    if (selectedAccountId && !visibleAccountOptions.some(account => account.id === selectedAccountId)) {
      setSelectedAccountId('');
    }
  }, [selectedAccountId, visibleAccountOptions]);

  useEffect(() => {
    if (blocked || !sessionScopeKey || isLiveMode) return;
    const epoch = ++threadsEpochRef.current;
    const readVersion = getThreadWriteVersion(sessionScopeKey);
    loadMoreThreadsAbortRef.current?.abort();
    loadMoreThreadsAbortRef.current = null;
    committedThreadPageRef.current = null;

    const reminderThreadId = reminderSelection.current;
    reminderSelection.current = null;
    const launchedFilter: CommittedThreadFilter = {
      platform,
      memberId: isAdmin ? selectedMemberId || undefined : undefined,
      accountId: selectedAccountId || undefined,
      q: debouncedQuery || undefined,
      needsReply: needsReplyOnly,
    };

    const controller = new AbortController();
    setThreadsLoading(true);
    setThreadsHasMore(false);
    setLoadingMoreThreads(false);
    setThreadsError('');
    fetchChatThreads(
      {
        limit: THREAD_PAGE_SIZE,
        offset: 0,
        ...launchedFilter,
      },
      controller.signal,
    )
      .then(result => {
        if (!shouldApplyThreadPage(epoch, threadsEpochRef.current, controller.signal.aborted)) return;
        const reconciled = reconcileThreadListSnapshot(
          result.threads,
          readVersion,
          getThreadWriteRecords(sessionScopeKey),
        );
        committedThreadPageRef.current = {
          epoch,
          filter: launchedFilter,
          offset: reconciled.length,
          hasMore: result.hasMore,
        };
        setThreads(reconciled);
        setThreadsHasMore(result.hasMore);
        setSelectedThreadId(prevSelected => {
          const desired = reminderThreadId || targetThreadParam || prevSelected;
          const nextSelected =
            desired && (reminderThreadId === desired || targetThreadParam === desired || reconciled.some(item => item.id === desired))
              ? desired
              : reconciled[0]?.id ?? null;
          if (!isLiveModeRef.current && nextSelected !== selectedThreadIdRef.current) {
            selectedThreadIdRef.current = nextSelected;
            setLinkModalTarget(prev => {
              const kept = reconcileLinkModalTarget(prev, nextSelected);
              if (prev && !kept) {
                linkModalTargetRef.current = null;
                setLinkError('');
              }
              return kept;
            });
          }
          if (!isLiveModeRef.current) {
            const effectiveThread = resolveEffectiveThread(
              nextSelected,
              activeThreadDetailRef.current,
              reconciled,
            );
            if (effectiveThread) {
              setCustomerContext(prev => reconcileContextWithThreadLink(prev, effectiveThread));
              syncDraftDefaultLanguageForThread(effectiveThread);
            }
          }
          return nextSelected;
        });
      })
      .catch(error => {
        if (
          !shouldApplyThreadPage(epoch, threadsEpochRef.current, controller.signal.aborted) ||
          isAbortError(error)
        ) {
          return;
        }
        setThreadsError(
          readableError(error instanceof Error ? error.message : '', '读取会话列表失败，请稍后重试。'),
        );
      })
      .finally(() => {
        if (shouldApplyThreadPage(epoch, threadsEpochRef.current, controller.signal.aborted)) {
          setThreadsLoading(false);
        }
      });
    return () => {
      controller.abort();
      loadMoreThreadsAbortRef.current?.abort();
      loadMoreThreadsAbortRef.current = null;
    };
  }, [
    blocked,
    sessionScopeKey,
    isLiveMode,
    platform,
    isAdmin,
    selectedMemberId,
    selectedAccountId,
    debouncedQuery,
    needsReplyOnly,
    refreshTick,
  ]);

  useEffect(() => {
    const epoch = ++messagesEpochRef.current;
    loadOlderMessagesAbortRef.current?.abort();
    loadOlderMessagesAbortRef.current = null;
    abortAllMessageTranslations();
    messageTranslateMapRef.current = {};
    setMessageTranslateMap({});
    pendingScrollRestoreRef.current = null;

    if (blocked || !sessionScopeKey || !effectiveThreadId) {
      activeThreadDetailRef.current = null;
      setActiveThreadDetail(null);
      setMessages([]);
      setMessagesHasMore(false);
      setMessagesError('');
      setMessagesLoading(false);
      setLoadingOlderMessages(false);
      return;
    }

    const threadId = effectiveThreadId;
    const readVersion = getThreadWriteVersion(sessionScopeKey);
    const controller = new AbortController();
    setMessagesLoading(true);
    setLoadingOlderMessages(false);
    setMessagesError('');
    setMessages([]);
    setMessagesHasMore(false);
    savedConvoScrollTopRef.current = null;
    scrollToBottomRef.current = true;
    fetchThreadMessages(threadId, {limit: MESSAGE_PAGE_SIZE, offset: 0}, controller.signal)
      .then(result => {
        if (
          !shouldApplyMessagesResponse({
            requestEpoch: epoch,
            currentEpoch: messagesEpochRef.current,
            requestThreadId: threadId,
            currentThreadId: selectedThreadIdRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        const reconciledThread = reconcileThreadSnapshot(
          result.thread,
          readVersion,
          getThreadWriteRecords(sessionScopeKey),
        );
        activeThreadDetailRef.current = reconciledThread;
        setActiveThreadDetail(reconciledThread);
        setMessages(result.messages);
        setMessagesHasMore(result.hasMore);
        setThreads(prev => prev.map(item => (item.id === reconciledThread.id ? reconciledThread : item)));
        setLiveMatchedThread(prev => (prev?.id === reconciledThread.id ? reconciledThread : prev));
        setCustomerContext(prev => reconcileContextWithThreadLink(prev, reconciledThread));
        syncDraftDefaultLanguageForThread(reconciledThread);
        settleBindingRefreshPart(threadId, 'messages', true);
      })
      .catch(error => {
        if (
          !shouldApplyMessagesResponse({
            requestEpoch: epoch,
            currentEpoch: messagesEpochRef.current,
            requestThreadId: threadId,
            currentThreadId: selectedThreadIdRef.current,
            aborted: controller.signal.aborted,
          }) ||
          isAbortError(error)
        ) {
          return;
        }
        setMessagesError(
          readableError(error instanceof Error ? error.message : '', '读取聊天记录失败，请稍后重试。'),
        );
        settleBindingRefreshPart(threadId, 'messages', false);
      })
      .finally(() => {
        if (
          shouldApplyMessagesResponse({
            requestEpoch: epoch,
            currentEpoch: messagesEpochRef.current,
            requestThreadId: threadId,
            currentThreadId: selectedThreadIdRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          setMessagesLoading(false);
        }
      });
    return () => {
      controller.abort();
      loadOlderMessagesAbortRef.current?.abort();
      loadOlderMessagesAbortRef.current = null;
      abortAllMessageTranslations();
    };
  }, [blocked, sessionScopeKey, effectiveThreadId, refreshTick, messagesRetryTick]);

  useEffect(() => {
    const epoch = ++contextEpochRef.current;
    abortActiveSuggestRequest();
    if (effectiveThreadId) {
      commitSuggestionDraftStore(prev => cancelSuggestionGeneration(prev, effectiveThreadId));
    }
    if (blocked || !sessionScopeKey || !effectiveThreadId) {
      setCustomerContext(null);
      setCustomerContextError('');
      setCustomerContextLoading(false);
      return;
    }

    const threadId = effectiveThreadId;
    const threadReadVersion = getThreadWriteVersion(sessionScopeKey);
    const suggestionReadVersion = getSuggestionWriteVersion(sessionScopeKey);
    const controller = new AbortController();

    setCustomerContext(prev => (prev?.threadId === threadId ? prev : null));
    setCustomerContextLoading(true);
    setCustomerContextError('');

    fetchThreadCustomerContext(threadId, controller.signal)
      .then(result => {
        if (
          !shouldApplyCustomerContextResponse({
            requestEpoch: epoch,
            currentEpoch: contextEpochRef.current,
            requestThreadId: threadId,
            currentThreadId: selectedThreadIdRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        const reconciled = reconcileCustomerContextSnapshot(result, {
          threadReadVersion,
          threadWrites: getThreadWriteRecords(sessionScopeKey),
          suggestionReadVersion,
          suggestionWrites: getSuggestionWriteRecords(sessionScopeKey),
        });
        if (reconciled.customerStale) {
          setCustomerContext(prev =>
            prev && prev.threadId === threadId
              ? {...prev, recentSuggestions: reconciled.context.recentSuggestions}
              : prev,
          );
          const currentThreadVersion = getThreadWriteVersion(sessionScopeKey);
          if (lastStaleContextRetryVersionRef.current < currentThreadVersion) {
            lastStaleContextRetryVersionRef.current = currentThreadVersion;
            setCustomerContextTick(tick => tick + 1);
          }
          return;
        }
        setCustomerContext(reconciled.context);
        settleBindingRefreshPart(threadId, 'context', true);
      })
      .catch(error => {
        if (
          !shouldApplyCustomerContextResponse({
            requestEpoch: epoch,
            currentEpoch: contextEpochRef.current,
            requestThreadId: threadId,
            currentThreadId: selectedThreadIdRef.current,
            aborted: controller.signal.aborted,
          }) ||
          isAbortError(error)
        ) {
          return;
        }
        setCustomerContextError(
          readableError(error instanceof Error ? error.message : '', '读取客户信息失败，请稍后重试。'),
        );
        settleBindingRefreshPart(threadId, 'context', false);
      })
      .finally(() => {
        if (
          shouldApplyCustomerContextResponse({
            requestEpoch: epoch,
            currentEpoch: contextEpochRef.current,
            requestThreadId: threadId,
            currentThreadId: selectedThreadIdRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          setCustomerContextLoading(false);
        }
      });

    return () => controller.abort();
  }, [blocked, sessionScopeKey, effectiveThreadId, refreshTick, customerContextTick]);

  useLayoutEffect(() => {
    const container = messageStreamRef.current;
    if (!container) return;
    if (pendingScrollRestoreRef.current) {
      if (container.clientHeight > 0) {
        const {prevHeight, prevTop} = pendingScrollRestoreRef.current;
        pendingScrollRestoreRef.current = null;
        container.scrollTop = container.scrollHeight - prevHeight + prevTop;
      }
      return;
    }
    if (
      shouldScrollMessagesToBottom({
        pendingBottomScroll: scrollToBottomRef.current,
        messagesLoading,
        containerClientHeight: container.clientHeight,
      })
    ) {
      scrollToBottomRef.current = false;
      savedConvoScrollTopRef.current = null;
      container.scrollTop = container.scrollHeight;
      return;
    }
    if (
      savedConvoScrollTopRef.current !== null &&
      !messagesLoading &&
      container.clientHeight > 0
    ) {
      container.scrollTop = savedConvoScrollTopRef.current;
      savedConvoScrollTopRef.current = null;
    }
  }, [messages, messagesLoading, mobileThreadOpen, narrowPanelActive, isNarrowViewport]);

  const activeThread = useMemo(
    () => resolveEffectiveThread(effectiveThreadId, activeThreadDetail, liveCandidateThreads),
    [activeThreadDetail, effectiveThreadId, liveCandidateThreads],
  );
  activeThreadDetailRef.current = activeThreadDetail;

  const activeAccount = activeThread ? accountById.get(activeThread.waAccountId) : undefined;
  const selectedAccount = selectedAccountId ? accountById.get(selectedAccountId) : undefined;
  const hasActiveFilters = Boolean(
    debouncedQuery || needsReplyOnly || selectedMemberId || selectedAccountId,
  );
  const storeCustomers = getCustomers();
  const customers = useMemo(() => {
    if (!quickCreatedCustomers.length) return storeCustomers;
    const seen = new Set(storeCustomers.map(customer => customer.id));
    const extras = quickCreatedCustomers.filter(customer => !seen.has(customer.id));
    return extras.length ? [...storeCustomers, ...extras] : storeCustomers;
  }, [storeCustomers, quickCreatedCustomers]);
  const activeCustomer = activeThread?.customerId
    ? customers.find(customer => customer.id === activeThread.customerId) ?? null
    : null;
  const liveTempDraftKey =
    isLiveMode && liveWaJid && livePeerJid ? liveDraftKeyForChat(liveWaJid, livePeerJid) : '';
  const activeDraftKey =
    activeThread?.id ??
    liveResolvedThreadId ??
    (isLiveMode ? liveTempDraftKey || `live:standby:${platform}` : null);
  const activeDraft = getThreadDraft(draftStore, activeDraftKey);
  const activeDefaultTargetLang = resolvePreferredDefaultTargetLang(activeThread, activeCustomer);
  const activeTargetLang = effectiveDraftTargetLang(activeDraft, activeDefaultTargetLang);
  const activeCustomerContext =
    activeThread && customerContext?.threadId === activeThread.id ? customerContext : null;
  const activeLinkedCustomer = resolveLinkedCustomerForThread(activeCustomerContext, activeThread);
  const activeSuggestionDraft = getSuggestionDraft(suggestionDraftStore, activeThread?.id ?? null);
  const activeQuickCustomerDraft = getQuickCustomerDraft(
    quickCustomerDraftStore,
    activeThread?.id ?? null,
    activeThread?.peerPhone ?? '',
  );
  const activeBindingRefresh =
    activeThread && bindingRefresh?.threadId === activeThread.id ? bindingRefresh : null;
  activeThreadRef.current = activeThread;
  activeTargetLangRef.current = activeTargetLang;
  activeDraftKeyRef.current = activeDraftKey;

  useLayoutEffect(() => {
    if (!isLiveMode || !liveWaJid || !livePeerJid || !liveResolvedThreadId) return;
    const matchedThread =
      activeThread?.id === liveResolvedThreadId
        ? activeThread
        : liveCandidateThreads.find(item => item.id === liveResolvedThreadId) ?? null;
    const matchedAccount = matchedThread ? accountById.get(matchedThread.waAccountId) : undefined;
    const targetThreadWaJid =
      matchedAccount?.waJid ?? (liveExplicitThreadId === liveResolvedThreadId ? liveWaJid : '');
    const targetThreadPeerJid =
      matchedThread?.peerJid ?? (liveExplicitThreadId === liveResolvedThreadId ? livePeerJid : '');

    const migrated = migrateLiveDraftToThread(draftStoreRef.current, {
      waJid: liveWaJid,
      peerJid: livePeerJid,
      targetThreadId: liveResolvedThreadId,
      targetThreadWaJid,
      targetThreadPeerJid,
      handledConflicts: handledDraftConflictsRef.current,
    });
    if (migrated.conflictKey) {
      handledDraftConflictsRef.current.add(migrated.conflictKey);
    }
    if (!migrated.migrated) return;
    if (migrated.cancelledOldKey) {
      abortActiveDraftRequest();
    }
    const sourceKey = liveDraftKeyForChat(liveWaJid, livePeerJid);
    setTranslateLatencyByKey(prev => {
      if (!sourceKey || prev[sourceKey] === undefined) return prev;
      const next = {...prev};
      if (next[liveResolvedThreadId] === undefined) {
        next[liveResolvedThreadId] = next[sourceKey];
      }
      delete next[sourceKey];
      return next;
    });
    draftStoreRef.current = migrated.store;
    setDraftStore(migrated.store);
  }, [
    isLiveMode,
    liveWaJid,
    livePeerJid,
    liveExplicitThreadId,
    liveResolvedThreadId,
    activeThread?.id,
    activeThread?.waAccountId,
    activeThread?.peerJid,
    liveCandidateThreads,
    accountById,
  ]);

  useEffect(() => {
    const prevKey = prevDraftKeyRef.current;
    if (prevKey && prevKey !== activeDraftKey) {
      abortActiveDraftRequest();
      commitDraftStore(prev => cancelDraftTranslation(prev, prevKey));
    }
    prevDraftKeyRef.current = activeDraftKey;
  }, [activeDraftKey]);

  const desktopStatusView = useMemo(
    () =>
      hasDesktopBridge
        ? platformUnsupportedInLive
          ? {
              waLabel: `当前桌面客户端暂不支持 ${platformLabel}`,
              waTone: 'warn' as const,
              accountLabel: '',
              accountTone: null,
              queueLabel: '',
              errorLabel: '',
              translateHint: '',
              slot: 'primary',
              slots: ['primary'],
            }
          : describeDesktopStatus(desktopStatus, platform, livePlatformPending, platformSwitchError)
        : null,
    [hasDesktopBridge, platformUnsupportedInLive, platformLabel, desktopStatus, platform, livePlatformPending, platformSwitchError],
  );

  const leftRailVisible = isNarrowViewport
    ? narrowRailOpen
    : isLiveMode
      ? true
      : !chatPrefs.leftRailCollapsed;

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;

    const sendLayout = (next: WhatsAppLayoutPayload) => {
      const previous = lastSentLayoutRef.current;
      if (isSameWhatsAppLayout(previous, next)) return;
      // The main process carries the visible bounds over when activating a resident view.
      if (warmPlatform && previous?.visible && next.visible &&
          isSameWhatsAppLayout({...previous, platform: next.platform}, next)) return;
      lastSentLayoutRef.current = next;
      const commitEpoch = ++layoutCommitEpochRef.current;
      if (!next.visible) {
        lastCommittedLayoutRef.current = next;
      }
      void bridge
        .setWhatsAppLayout(next)
        .then(() => {
          if (layoutCommitEpochRef.current !== commitEpoch) return;
          lastCommittedLayoutRef.current = next;
          notifyLayoutCommitWaiters({epoch: commitEpoch, visible: next.visible, ok: true});
        })
        .catch(() => {
          if (layoutCommitEpochRef.current !== commitEpoch) return;
          if (lastSentLayoutRef.current === next) {
            lastSentLayoutRef.current = null;
          }
          lastCommittedLayoutRef.current = {visible: false, bounds: null, platform};
          notifyLayoutCommitWaiters({epoch: commitEpoch, visible: false, ok: false});
        });
    };

    if (
      blocked ||
      !isLiveMode ||
      platformUnsupportedInLive ||
      livePlatformPending ||
      Boolean(platformSwitchError) ||
      (isNarrowViewport && narrowPanelActive)
    ) {
      sendLayout({visible: false, bounds: null});
      return;
    }

    let rafId: number | null = null;

    const syncBoundsNow = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      const host = waHostRef.current;
      const rect = host ? host.getBoundingClientRect() : null;
      const payload = computeWhatsAppLayoutPayload({
        hasBridge: true,
        blocked,
        mode: chatMode,
        hasModalOpen: hasBlockingOverlay(document, host),
        pageVisible: document.visibilityState === 'visible',
        narrowPanelActive: isNarrowViewport && narrowPanelActive,
        platform,
        rect,
        viewport: {width: window.innerWidth, height: window.innerHeight},
      });
      sendLayout(payload);
    };

    const scheduleSync = () => {
      if (hasBlockingOverlay(document, waHostRef.current) || document.visibilityState !== 'visible') {
        syncBoundsNow();
        return;
      }
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        syncBoundsNow();
      });
    };

    syncBoundsNow();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && waHostRef.current
        ? new ResizeObserver(scheduleSync)
        : null;
    if (resizeObserver && waHostRef.current) {
      resizeObserver.observe(waHostRef.current);
    }

    const mainShell = waHostRef.current?.closest('.main-shell') ?? null;
    const onShellTransitionEnd = (event: Event) => {
      if (event.target === mainShell) scheduleSync();
    };
    mainShell?.addEventListener('transitionend', onShellTransitionEnd);

    const mutationObserver =
      typeof MutationObserver !== 'undefined' && document.body
        ? new MutationObserver(scheduleSync)
        : null;
    if (mutationObserver && document.body) {
      mutationObserver.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['aria-modal', 'inert'],
      });
    }

    window.addEventListener('resize', scheduleSync);
    document.addEventListener('visibilitychange', syncBoundsNow);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      mainShell?.removeEventListener('transitionend', onShellTransitionEnd);
      mutationObserver?.disconnect();
      window.removeEventListener('resize', scheduleSync);
      document.removeEventListener('visibilitychange', syncBoundsNow);
    };
  }, [
    hasDesktopBridge,
    blocked,
    isLiveMode,
    platform,
    platformUnsupportedInLive,
    livePlatformPending,
    platformSwitchError,
    chatMode,
    isNarrowViewport,
    narrowPanelActive,
    desktopRightOpen,
    leftRailVisible,
    orbitRail.orbitPrefs.compact,
    pendingAccountList.length,
    isPendingCollapsed,
    accountsError,
    desktopStatusView?.errorLabel,
    desktopStatusView?.queueLabel,
  ]);

  useEffect(() => {
    if (prevCompanyIdRef.current === companyId) return;
    prevCompanyIdRef.current = companyId;
    const meta = activeSuggestMetaRef.current;
    if (meta) {
      const staleThreadId = meta.threadId;
      const staleVersion = meta.requestVersion;
      abortActiveSuggestRequest();
      commitSuggestionDraftStore(prev =>
        cancelSuggestionGenerationForVersion(prev, staleThreadId, staleVersion),
      );
    }
  }, [companyId]);

  useEffect(() => {
    const meta = activeSuggestMetaRef.current;
    if (!activeThread || !meta || meta.threadId !== activeThread.id) return;
    if (meta.customerId !== activeThread.customerId) {
      const staleVersion = meta.requestVersion;
      abortActiveSuggestRequest();
      commitSuggestionDraftStore(prev =>
        cancelSuggestionGenerationForVersion(prev, activeThread.id, staleVersion),
      );
    }
  }, [activeThread?.id, activeThread?.customerId]);

  useEffect(() => {
    if (!activeDraftKey) return;
    let invalidated = false;
    commitDraftStore(prev => {
      const reconciled = reconcileDraftDefaultTargetLang(
        prev,
        activeDraftKey,
        activeDefaultTargetLang,
      );
      invalidated = reconciled.invalidated;
      return reconciled.store;
    });
    if (invalidated) abortActiveDraftRequest();
  }, [activeDraftKey, activeDefaultTargetLang]);

  async function handleAccountStatus(accountId: string, status: 'active' | 'disabled') {
    if (!sessionScopeKey || busyAccountIds[accountId]) return;
    setBusyAccountIds(prev => ({...prev, [accountId]: true}));
    setAccountActionError(null);
    try {
      const updated = await updateWaAccountStatus(accountId, status, undefined, sessionScopeKey);
      notify(accountStatusToast(updated));
      if (!mountedRef.current) return;
      setAccounts(prev => prev.map(item => (item.id === updated.id ? updated : item)));
      if (updated.status === 'active') setRefreshTick(tick => tick + 1);
    } catch (error) {
      const message = readableError(
        error instanceof Error ? error.message : '',
        status === 'active' ? '启用账号失败，请重试。' : '停用账号失败，请重试。',
      );
      if (mountedRef.current) setAccountActionError({id: accountId, status, message});
      notify({text: message, kind: 'error'});
    } finally {
      if (mountedRef.current) {
        setBusyAccountIds(prev => {
          const next = {...prev};
          delete next[accountId];
          return next;
        });
      }
    }
  }

  async function handleLoadMoreThreads() {
    const committed = committedThreadPageRef.current;
    if (
      !sessionScopeKey ||
      !canLoadMoreThreads({
        threadsLoading,
        loadingMoreThreads,
        committedPage: committed,
        currentEpoch: threadsEpochRef.current,
      }) ||
      !committed
    ) {
      return;
    }
    const epoch = committed.epoch;
    const readVersion = getThreadWriteVersion(sessionScopeKey);
    const controller = new AbortController();
    loadMoreThreadsAbortRef.current?.abort();
    loadMoreThreadsAbortRef.current = controller;
    setLoadingMoreThreads(true);
    try {
      const result = await fetchChatThreads(
        {
          limit: THREAD_PAGE_SIZE,
          offset: committed.offset,
          ...committed.filter,
        },
        controller.signal,
      );
      if (!shouldApplyThreadPage(epoch, threadsEpochRef.current, controller.signal.aborted)) return;
      const reconciled = reconcileThreadListSnapshot(
        result.threads,
        readVersion,
        getThreadWriteRecords(sessionScopeKey),
      );
      committedThreadPageRef.current = {
        ...committed,
        offset: committed.offset + reconciled.length,
        hasMore: result.hasMore,
      };
      setThreads(prev => mergeMoreThreads(prev, reconciled));
      setThreadsHasMore(result.hasMore);
    } catch (error) {
      if (
        !shouldApplyThreadPage(epoch, threadsEpochRef.current, controller.signal.aborted) ||
        isAbortError(error)
      ) {
        return;
      }
      notify({
        text: readableError(error instanceof Error ? error.message : '', '加载更多会话失败，请重试。'),
        kind: 'error',
      });
    } finally {
      if (loadMoreThreadsAbortRef.current === controller) {
        loadMoreThreadsAbortRef.current = null;
      }
      if (shouldApplyThreadPage(epoch, threadsEpochRef.current, controller.signal.aborted)) {
        setLoadingMoreThreads(false);
      }
    }
  }

  async function handleLoadOlderMessages() {
    const threadId = selectedThreadIdRef.current;
    if (!sessionScopeKey || !threadId || messagesLoading || loadingOlderMessages || !messagesHasMore) return;
    const epoch = messagesEpochRef.current;
    const readVersion = getThreadWriteVersion(sessionScopeKey);
    const offset = messages.length;
    const controller = new AbortController();
    loadOlderMessagesAbortRef.current?.abort();
    loadOlderMessagesAbortRef.current = controller;
    setLoadingOlderMessages(true);
    const container = messageStreamRef.current;
    const snapshot = container
      ? {prevHeight: container.scrollHeight, prevTop: container.scrollTop}
      : null;
    try {
      const result = await fetchThreadMessages(
        threadId,
        {limit: MESSAGE_PAGE_SIZE, offset},
        controller.signal,
      );
      if (
        !shouldApplyMessagesResponse({
          requestEpoch: epoch,
          currentEpoch: messagesEpochRef.current,
          requestThreadId: threadId,
          currentThreadId: selectedThreadIdRef.current,
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }
      const reconciledThread = reconcileThreadSnapshot(
        result.thread,
        readVersion,
        getThreadWriteRecords(sessionScopeKey),
      );
      pendingScrollRestoreRef.current = snapshot;
      activeThreadDetailRef.current = reconciledThread;
      setActiveThreadDetail(reconciledThread);
      setThreads(prev => prev.map(item => (item.id === reconciledThread.id ? reconciledThread : item)));
      setMessages(prev => mergeOlderMessages(result.messages, prev));
      setMessagesHasMore(result.hasMore);
    } catch (error) {
      if (
        !shouldApplyMessagesResponse({
          requestEpoch: epoch,
          currentEpoch: messagesEpochRef.current,
          requestThreadId: threadId,
          currentThreadId: selectedThreadIdRef.current,
          aborted: controller.signal.aborted,
        }) ||
        isAbortError(error)
      ) {
        return;
      }
      notify({
        text: readableError(error instanceof Error ? error.message : '', '加载更早消息失败，请重试。'),
        kind: 'error',
      });
    } finally {
      if (loadOlderMessagesAbortRef.current === controller) {
        loadOlderMessagesAbortRef.current = null;
      }
      if (
        shouldApplyMessagesResponse({
          requestEpoch: epoch,
          currentEpoch: messagesEpochRef.current,
          requestThreadId: threadId,
          currentThreadId: selectedThreadIdRef.current,
          aborted: controller.signal.aborted,
        })
      ) {
        setLoadingOlderMessages(false);
      }
    }
  }

  async function handleLinkCustomer(
    targetThreadId: string,
    customerId: string | null,
    fromModal: boolean,
  ) {
    if (!sessionScopeKey || linkingCustomer) return;
    if (
      fromModal &&
      !canSubmitLinkModal(linkModalTargetRef.current, targetThreadId, selectedThreadIdRef.current)
    ) {
      closeLinkModal();
      return;
    }
    setLinkingCustomer(true);
    setLinkError('');
    try {
      const updated = await linkThreadCustomer(targetThreadId, customerId, sessionScopeKey);
      notify(customerLinkToast(updated));
      if (!mountedRef.current) return;
      setThreadFilingStore(prev => {
        const next = clearThreadFilingConflict(prev, updated.id);
        threadFilingStoreRef.current = next;
        return next;
      });
      setThreads(prev => prev.map(item => (item.id === updated.id ? updated : item)));
      setLiveMatchedThread(prev => (prev?.id === updated.id ? updated : prev));
      if (selectedThreadIdRef.current === updated.id) {
        activeThreadDetailRef.current = updated;
        setActiveThreadDetail(updated);
        setCustomerContext(prev => reconcileContextWithThreadLink(prev, updated));
      }
      setLinkModalTarget(current => {
        if (current?.id === updated.id) {
          linkModalTargetRef.current = null;
          return null;
        }
        return current;
      });
    } catch (error) {
      const message = readableError(
        error instanceof Error ? error.message : '',
        customerId ? '关联客户失败，请重试。' : '解除关联失败，请重试。',
      );
      if (mountedRef.current) setLinkError(message);
      notify({text: message, kind: 'error'});
    } finally {
      if (mountedRef.current) setLinkingCustomer(false);
    }
  }

  function clearFilters() {
    setSearchInput('');
    setDebouncedQuery('');
    setNeedsReplyOnly(false);
    setSelectedMemberId('');
    setSelectedAccountId('');
  }

  function notifyTranslateRateLimitOnce(retryAfterSec: number | null) {
    const now = Date.now();
    const waitSec =
      typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.ceil(retryAfterSec)
        : 60;
    const until = now + waitSec * 1000;
    translateRateLimitedUntilRef.current = Math.max(translateRateLimitedUntilRef.current, until);
    if (now < lastTranslate429NoticeUntilRef.current) return;
    lastTranslate429NoticeUntilRef.current = until;
    notify({
      text: waitSec < 60 ? `翻译请求较多，请约 ${waitSec} 秒后再试。` : '翻译请求较多，请一分钟后再试。',
      kind: 'info',
    });
  }

  async function handleTranslateMessage(
    msg: ChatMessage,
    force: boolean,
    trigger: 'auto' | 'manual' = 'manual',
  ) {
    const threadId = selectedThreadIdRef.current;
    if (!sessionScopeKey || !threadId || msg.threadId !== threadId) return;
    if (messageTranslateAbortRef.current.has(msg.id)) return;
    if (trigger === 'auto' && Date.now() < translateRateLimitedUntilRef.current) return;
    // Enable translation visibility synchronously on manual click; never override later user toggle-off on async return.
    if (trigger === 'manual') {
      setShowTranslations(true);
    }
    const epoch = messagesEpochRef.current;
    const controller = new AbortController();
    messageTranslateAbortRef.current.set(msg.id, controller);
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

    let requestVersion = 0;
    commitMessageTranslateMap(prev => {
      const started = startMessageTranslation(prev, msg.id, {targetLang: 'zh', force});
      requestVersion = started.requestVersion;
      return started.map;
    });

    try {
      const result = await translateChatMessage(msg.id, {
        targetLang: 'zh',
        force,
        trigger,
        signal: controller.signal,
      });
      if (
        !mountedRef.current ||
        !shouldApplyMessageTranslation({
          requestEpoch: epoch,
          currentEpoch: messagesEpochRef.current,
          requestThreadId: threadId,
          currentThreadId: selectedThreadIdRef.current,
          requestVersion,
          currentVersion: messageTranslateMapRef.current[msg.id]?.requestVersion,
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }
      const elapsed =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
      const latencyMs = typeof result.latencyMs === 'number' && Number.isFinite(result.latencyMs) ? result.latencyMs : elapsed;
      setTranslateLatencyByKey(prev => ({...prev, [threadId]: Math.max(0, latencyMs)}));
      setMessages(prev => applyMessageTranslationToList(prev, msg.id, result));
      if (result.sourceLang) {
        const baseThread = activeThreadRef.current?.id === threadId ? activeThreadRef.current : null;
        const nextThread = baseThread ? applyDetectedLangToThread(baseThread, result.sourceLang) : null;
        if (nextThread && activeThreadDetailRef.current?.id === threadId) {
          activeThreadDetailRef.current = nextThread;
        }
        setActiveThreadDetail(prev =>
          prev && prev.id === threadId ? applyDetectedLangToThread(prev, result.sourceLang) : prev,
        );
        setThreads(prev => applyDetectedLangToThreads(prev, threadId, result.sourceLang));
        if (nextThread) {
          syncDraftDefaultLanguageForThread(nextThread);
        }
      }
      commitMessageTranslateMap(prev =>
        finishMessageTranslationSuccess(prev, msg.id, requestVersion),
      );
    } catch (error) {
      if (
        !mountedRef.current ||
        isAbortError(error) ||
        !shouldApplyMessageTranslation({
          requestEpoch: epoch,
          currentEpoch: messagesEpochRef.current,
          requestThreadId: threadId,
          currentThreadId: selectedThreadIdRef.current,
          requestVersion,
          currentVersion: messageTranslateMapRef.current[msg.id]?.requestVersion,
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }
      if (error instanceof ChatApiError && error.status === 429) {
        notifyTranslateRateLimitOnce(error.retryAfterSec);
        if (trigger === 'auto') {
          commitMessageTranslateMap(prev =>
            finishMessageTranslationSuccess(prev, msg.id, requestVersion),
          );
          return;
        }
      }
      const message = readableError(
        error instanceof Error ? error.message : '',
        '翻译消息失败，请稍后重试。',
      );
      commitMessageTranslateMap(prev =>
        finishMessageTranslationError(prev, msg.id, requestVersion, message),
      );
    } finally {
      if (messageTranslateAbortRef.current.get(msg.id) === controller) {
        messageTranslateAbortRef.current.delete(msg.id);
      }
    }
  }

  function reportActivity(id: string, kind: 'opened' | 'typing', force = false) {
    if (!force && !accountsRef.current.some(a => a.status === 'active' && Boolean(a.reminderEnabledAt))) return;
    const at = Date.now();
    if (lastActivity.current.id === id && at - lastActivity.current.at < 1000) return;
    lastActivity.current = {id, at};
    void reportChatActivity(id, kind).then(() => setReminderTick(n => n + 1)).catch(error => {
      if (!isAbortError(error)) notify({kind: 'error', text: '未能暂停会话提醒，请重新打开会话。'});
    });
  }

  useEffect(() => {
    if (!blocked && isLiveMode && liveResolvedThreadId && !liveIsGroup) {
      reportActivity(liveResolvedThreadId, 'opened');
    }
  }, [blocked, isLiveMode, liveResolvedThreadId, liveIsGroup]);

  useEffect(() => {
    if (!targetThreadParam) return;
    reminderSelection.current = targetThreadParam;
    setSelectedThreadId(targetThreadParam);
    selectedThreadIdRef.current = targetThreadParam;
    setMobileThreadOpen(true);
    setNarrowPanelActive(false);
    setReminderTick(n => n + 1);
  }, [targetThreadParam, targetReminderParam, platform]);

  function openReminder(item: ChatReminder) {
    reminderSelection.current = isLiveMode ? item.threadId : null;
    handleSwitchChatMode('archive');
    setSelectedThreadId(item.threadId);
    setMobileThreadOpen(true);
    setNarrowPanelActive(false);
    reportActivity(item.threadId, 'opened', true);
  }

  async function fillReminder(item: ChatReminder) {
    const account = accountById.get(item.waAccountId);
    const input = reminderFillInput(item, account, desktopStatus, desktopActiveChat);
    if (hasDesktopBridge && (!input || !isLiveMode)) throw new Error('请先在实时聊天中打开对应账号和会话。');
    const draft = item.draftSource === 'bot'
      ? await handoverReminderDraft(item.id, {
          expectedDraftVersion: item.draftVersion ?? 1,
          expectedActivityEpoch: item.activityEpoch,
        })
      : await reminderAction(item.id, 'draft');
    if (!mountedRef.current || blockedRef.current || platformRef.current !== item.platform) return;
    if (
      draft.id !== item.id ||
      draft.activityEpoch !== item.activityEpoch ||
      draft.draftText !== item.draftText ||
      (item.draftSource === 'bot' && item.draftVersion !== undefined && draft.draftVersion !== item.draftVersion)
    ) {
      throw new Error('草稿已变化，请重新核对。');
    }
    if (desktopBridge) {
      const current = reminderFillInput(item, accountsRef.current.find(a => a.id === item.waAccountId),
        desktopStatusRef.current, desktopActiveChatRef.current);
      if (!input || !current || !isLiveModeRef.current || input.slot !== current.slot ||
        desktopStatusRef.current?.generation !== desktopStatus?.generation ||
        desktopStatusRef.current?.switchSeq !== desktopStatus?.switchSeq ||
        lastCommittedLayoutRef.current?.visible !== true || hasBlockingOverlay(document, waHostRef.current)) {
        throw new Error('当前会话已切换，请重新核对。');
      }
      const result = await desktopBridge.fillComposer(input);
      if (!result?.ok) throw new Error(result?.reason || '未能填入，请核对当前会话。');
      reportActivity(item.threadId, 'typing', true);
      return;
    }
    if (getThreadDraft(draftStoreRef.current, item.threadId).text) throw new Error('已有草稿，请先处理后再填入。');
    commitDraftStore(prev => updateDraftText(prev, item.threadId, draft.draftText));
    openReminder(item);
  }

  function handleDraftTextChange(threadId: string, text: string) {
    if (effectiveThreadId && threadId === effectiveThreadId) reportActivity(threadId, 'typing');
    abortActiveDraftRequest();
    commitDraftStore(prev => updateDraftText(prev, threadId, text));
  }

  function handleDraftTargetLangChange(threadId: string, targetLang: ChatForeignLanguage) {
    abortActiveDraftRequest();
    commitDraftStore(prev => updateDraftTargetLang(prev, threadId, targetLang));
  }

  function handleClearDraft(threadId: string) {
    abortActiveDraftRequest();
    commitDraftStore(prev => clearDraftText(prev, threadId));
  }

  function switchNarrowPanel(openPanel: boolean) {
    if (openPanel && !narrowPanelActive) {
      const container = messageStreamRef.current;
      if (container && container.clientHeight > 0 && !scrollToBottomRef.current) {
        savedConvoScrollTopRef.current = container.scrollTop;
      }
    }
    setNarrowPanelActive(openPanel);
  }

  async function handleOneClickFileThread(targetThreadId: string) {
    if (!sessionScopeKey) return;
    const currentRuntime = getThreadFilingRuntime(threadFilingStoreRef.current, targetThreadId);
    if (currentRuntime.phase === 'processing') return;
    const started = startThreadFiling(threadFilingStoreRef.current, targetThreadId);
    threadFilingStoreRef.current = started.store;
    setThreadFilingStore(started.store);
    try {
      const response = await runCrmFiling({
        scopeMode: 'single_thread',
        threadId: targetThreadId,
      });
      const item = response.results[0];
      if (!item || !shouldApplyThreadFilingOutcome({
        mounted: mountedRef.current,
        threadId: targetThreadId,
        requestSeq: started.requestSeq,
        store: threadFilingStoreRef.current,
      })) return;
      const nextStore = finishThreadFilingSuccess(threadFilingStoreRef.current, {
        threadId: targetThreadId,
        requestSeq: started.requestSeq,
        result: item,
      });
      threadFilingStoreRef.current = nextStore;
      setThreadFilingStore(nextStore);
      if (item.status === 'needs_review') {
        notify({text: `匹配到 ${item.conflictCandidates.length} 位已有客户，请人工核对后关联。`, kind: 'info'});
        return;
      }
      if (item.customerId) {
        void syncExternalCustomer?.();
        setRefreshTick(t => t + 1);
        setCustomerContextTick(t => t + 1);
        notify({text: `建档完成：${item.statusLabel}`, kind: 'success'});
        return;
      }
      notify({text: item.reason || '当前会话缺少可识别信息，可手动建档或关联已有客户。', kind: 'info'});
      const active = activeThreadRef.current;
      if (active && active.id === targetThreadId) {
        handleOpenQuickCustomer(targetThreadId, active.peerPhone);
      }
    } catch (error) {
      if (!shouldApplyThreadFilingOutcome({
        mounted: mountedRef.current,
        threadId: targetThreadId,
        requestSeq: started.requestSeq,
        store: threadFilingStoreRef.current,
      })) return;
      const message = readableError(
        error instanceof Error ? error.message : '',
        '单聊建档失败，请稍后重试。',
      );
      const nextStore = finishThreadFilingError(threadFilingStoreRef.current, {
        threadId: targetThreadId,
        requestSeq: started.requestSeq,
        error: message,
      });
      threadFilingStoreRef.current = nextStore;
      setThreadFilingStore(nextStore);
      notify({text: message, kind: 'error'});
    }
  }

  function handleOpenQuickCustomer(threadId: string, defaultPhone: string) {
    commitQuickCustomerDraftStore(prev => openQuickCustomerForm(prev, threadId, defaultPhone));
  }

  function handleCloseQuickCustomer(threadId: string) {
    commitQuickCustomerDraftStore(prev => closeQuickCustomerForm(prev, threadId));
  }

  function handleQuickCustomerChange(
    threadId: string,
    patch: QuickCustomerFieldPatch,
    defaultPhone: string,
  ) {
    commitQuickCustomerDraftStore(prev =>
      updateQuickCustomerFields(prev, threadId, patch, defaultPhone),
    );
  }

  async function handleSubmitQuickCustomer(threadId: string) {
    if (!sessionScopeKey || linkingCustomer) return;
    const thread = activeThreadRef.current?.id === threadId ? activeThreadRef.current : null;
    const defaultPhone = thread?.peerPhone ?? '';
    const draft = getQuickCustomerDraft(quickCustomerDraftStoreRef.current, threadId, defaultPhone);
    if (!canSubmitQuickCustomer(draft)) return;

    commitQuickCustomerDraftStore(prev => startQuickCustomerSubmit(prev, threadId, defaultPhone));
    try {
      const result = await quickCreateThreadCustomer(
        threadId,
        {
          name: draft.name.trim(),
          contact: draft.contact.trim() || undefined,
          phone: draft.phone.trim() || undefined,
          language: draft.language || undefined,
          currency: draft.currency || undefined,
          note: draft.note.trim() || undefined,
        },
        sessionScopeKey,
      );
      void syncExternalCustomer?.();
      notify({text: '已新建并关联客户', kind: 'success'});
      if (!mountedRef.current) return;

      const createdCustomer: Customer = {
        id: result.customer.id,
        name: result.customer.name,
        contact: result.customer.contact ?? '',
        phone: result.customer.phone ?? '',
        email: result.customer.email ?? '',
        address: result.customer.address ?? '',
        registration: result.customer.registration ?? '',
        note: result.customer.note ?? '',
        language: result.customer.language,
        currency: result.customer.currency,
        disabled: Boolean(result.customer.disabled),
        version: result.customer.version ?? 1,
        updated: result.customer.updated ?? new Date().toISOString(),
      };
      quickCreatedCustomersRef.current = [
        ...quickCreatedCustomersRef.current.filter(item => item.id !== createdCustomer.id),
        createdCustomer,
      ];
      setQuickCreatedCustomers(quickCreatedCustomersRef.current);
      commitQuickCustomerDraftStore(prev => clearQuickCustomerDraft(prev, threadId));
      setThreads(prev => prev.map(item => (item.id === result.thread.id ? result.thread : item)));
      setLiveMatchedThread(prev => (prev?.id === result.thread.id ? result.thread : prev));
      if (selectedThreadIdRef.current === result.thread.id) {
        activeThreadDetailRef.current = result.thread;
        setActiveThreadDetail(result.thread);
        setCustomerContext(prev => reconcileContextWithThreadLink(prev, result.thread));
        syncDraftDefaultLanguageForThread(result.thread);
      }
    } catch (error) {
      const status = error instanceof ChatApiError ? error.status : null;
      const message = readableError(
        error instanceof Error ? error.message : '',
        '新建并关联客户失败，请重试。',
      );
      const duplicateConflict = isDuplicateCustomerNameConflict(status, message);
      if (mountedRef.current) {
        commitQuickCustomerDraftStore(prev =>
          finishQuickCustomerSubmitError(prev, threadId, message, duplicateConflict),
        );
      }
      notify({text: message, kind: 'error'});
    }
  }

  function handleSuggestionIntentChange(threadId: string, intent: string) {
    commitSuggestionDraftStore(prev => updateSuggestionIntent(prev, threadId, intent));
  }

  function handleRestoreSuggestionSnapshot(threadId: string) {
    commitSuggestionDraftStore(prev => restoreSuggestionSnapshot(prev, threadId));
  }

  function handleDismissSuggestionSnapshot(threadId: string) {
    commitSuggestionDraftStore(prev => dismissSuggestionSnapshot(prev, threadId));
  }

  function handleCancelGenerateSuggestions(threadId: string) {
    abortActiveSuggestRequest();
    commitSuggestionDraftStore(prev => cancelSuggestionGeneration(prev, threadId));
  }

  async function handleGenerateSuggestions(
    threadId: string,
    targetLang?: ChatForeignLanguage,
    options: SuggestionGenerateOptions = {},
  ) {
    if (!sessionScopeKey || selectedThreadIdRef.current !== threadId) return;
    if (
      bindingRefreshTrackerRef.current?.threadId === threadId ||
      bindingRefresh?.threadId === threadId
    ) {
      return;
    }
    const currentDraft = getSuggestionDraft(suggestionDraftStoreRef.current, threadId);
    if (currentDraft.generating) return;
    const hasIntentOverride = options.intentOverride !== undefined;
    const submittedIntent = hasIntentOverride ? options.intentOverride! : currentDraft.intent;
    const revisionQuote = hasIntentOverride ? (options.revisionQuote ?? null) : (options.revisionQuote ?? currentDraft.revisionQuote);
    const revisionTarget = options.revisionTarget ?? (revisionQuote ? {suggestionId: revisionQuote.suggestionId, optionIndex: revisionQuote.optionIndex, lineIndex: revisionQuote.lineIndex} : undefined);
    if (revisionTarget && !submittedIntent.trim()) return;
    if (countCodePoints(submittedIntent) > MAX_SUGGESTION_INTENT_CODE_POINTS) return;

    const epoch = contextEpochRef.current;
    const requestCustomerId = activeThreadRef.current?.customerId ?? null;
    const requestCompanyId = companyIdRef.current;
    const deepMode = Boolean(options.deepMode);
    const forceTakeover = Boolean(options.forceTakeover);

    abortActiveSuggestRequest();
    const controller = new AbortController();
    suggestAbortRef.current = controller;

    let requestVersion = 0;
    commitSuggestionDraftStore(prev => {
      const started = startSuggestionGeneration(prev, threadId, {
        deepMode,
        forceTakeover,
        ...(revisionQuote ? {revisionQuote} : {}), ...(revisionTarget ? {revisionTarget} : {}),
        ...(hasIntentOverride ? {intentOverride: submittedIntent} : {}),
      });
      requestVersion = started.requestVersion;
      return started.store;
    });
    activeSuggestMetaRef.current = {threadId, customerId: requestCustomerId, requestVersion};

    try {
      if (!botDesktopClient.hasChatSuggestSupport()) {
        throw new Error('请在 Vela 桌面端配置并使用 Codex / Antigravity / Claude 等智能体模型生成回复建议。');
      }
      const prep = await prepareChatSuggestions(
        {
          threadId,
          ...(revisionTarget ? {revisionTarget} : {}),
          userIntent: submittedIntent,
          ...(targetLang ? {targetLang} : {}),
          ...(requestCompanyId ? {companyId: requestCompanyId} : {}),
          ...(deepMode ? {deepMode: true} : {}),
          ...(forceTakeover ? {forceTakeover: true} : {}),
        },
        {signal: controller.signal, scopeKey: sessionScopeKey},
      );
      let suggestion: import('../chat-types').ChatSuggestionRecord;
      if (prep.blocked) {
        suggestion = prep.suggestion;
      } else {
        const runId = generateBotOperationId('copilot');
        const onAbort = () => {
          void botDesktopClient.cancelChatSuggest(runId);
        };
        controller.signal.addEventListener('abort', onAbort, {once: true});
        let runResult;
        try {
          runResult = await botDesktopClient.runChatSuggest({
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
          throw new DOMException('Aborted', 'AbortError');
        }
        if (!runResult.ok) {
          throw new Error(runResult.error || '回复建议生成失败，请检查模型和账号配置后重试。');
        }
        if (runResult.switchedAccountNotice && mountedRef.current) {
          notify({text: runResult.switchedAccountNotice, kind: 'info'});
        }
        suggestion = await commitChatSuggestions(
          {
            threadId: prep.prepared.threadId,
            ...(prep.prepared.revisionTarget ? {revisionTarget: prep.prepared.revisionTarget} : {}),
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
          {signal: controller.signal, scopeKey: sessionScopeKey},
        );
      }
      if (
        !mountedRef.current ||
        !shouldApplySuggestResponse({
          requestEpoch: epoch,
          currentEpoch: contextEpochRef.current,
          requestThreadId: threadId,
          currentThreadId: selectedThreadIdRef.current,
          requestCustomerId,
          currentCustomerId: activeThreadRef.current?.customerId ?? null,
          requestCompanyId,
          currentCompanyId: companyIdRef.current,
          requestVersion,
          currentVersion: suggestionDraftStoreRef.current[threadId]?.activeRequestVersion,
          aborted: controller.signal.aborted,
        })
      ) {
        if (mountedRef.current) {
          commitSuggestionDraftStore(prev =>
            cancelSuggestionGenerationForVersion(prev, threadId, requestVersion),
          );
        }
        return;
      }
      commitSuggestionWrite(suggestion, sessionScopeKey);
      setCustomerContext(prev => {
        if (prev && prev.threadId === threadId) {
          return {
            ...prev,
            recentSuggestions: upsertRecentSuggestion(prev.recentSuggestions, suggestion),
          };
        }
        return {
          threadId,
          linkedCustomer: null,
          candidates: activeThreadRef.current?.customerCandidates ?? [],
          recentSuggestions: [suggestion],
        };
      });
      commitSuggestionDraftStore(prev =>
        finishSuggestionGenerationSuccess(prev, {
          threadId,
          activeThreadId: selectedThreadIdRef.current,
          requestVersion,
          suggestion,
        }),
      );
    } catch (error) {
      if (
        !mountedRef.current ||
        isAbortError(error) ||
        !shouldApplySuggestResponse({
          requestEpoch: epoch,
          currentEpoch: contextEpochRef.current,
          requestThreadId: threadId,
          currentThreadId: selectedThreadIdRef.current,
          requestCustomerId,
          currentCustomerId: activeThreadRef.current?.customerId ?? null,
          requestCompanyId,
          currentCompanyId: companyIdRef.current,
          requestVersion,
          currentVersion: suggestionDraftStoreRef.current[threadId]?.activeRequestVersion,
          aborted: controller.signal.aborted,
        })
      ) {
        if (mountedRef.current) {
          commitSuggestionDraftStore(prev =>
            cancelSuggestionGenerationForVersion(prev, threadId, requestVersion),
          );
        }
        return;
      }
      const status = error instanceof ChatApiError ? error.status : null;
      const message = readableError(
        error instanceof Error ? error.message : '',
        '生成回复建议失败，请稍后重试。',
      );
      commitSuggestionDraftStore(prev =>
        finishSuggestionGenerationError(prev, {
          threadId,
          activeThreadId: selectedThreadIdRef.current,
          requestVersion,
          error: message,
          errorStatus: status,
        }),
      );
      if (status === 409) {
        startBindingRefreshForThread(threadId);
      }
    } finally {
      if (suggestAbortRef.current === controller) {
        suggestAbortRef.current = null;
      }
      if (
        activeSuggestMetaRef.current?.threadId === threadId &&
        activeSuggestMetaRef.current.requestVersion === requestVersion
      ) {
        activeSuggestMetaRef.current = null;
      }
    }
  }

  async function handleAdoptSuggestion(
    suggestionId: string,
    index: number,
    isStillCurrent: () => boolean,
  ) {
    if (!sessionScopeKey) return;
    const seq = (adoptSeqBySuggestionRef.current.get(suggestionId) ?? 0) + 1;
    adoptSeqBySuggestionRef.current.set(suggestionId, seq);
    try {
      const updated = await adoptChatSuggestion(suggestionId, index, {
        scopeKey: sessionScopeKey,
      });
      if (!mountedRef.current || adoptSeqBySuggestionRef.current.get(suggestionId) !== seq) {
        return;
      }
      if (selectedThreadIdRef.current === updated.threadId) {
        setCustomerContext(prev =>
          prev && prev.threadId === updated.threadId
            ? {
                ...prev,
                recentSuggestions: applyAdoptedSuggestion(prev.recentSuggestions, updated),
              }
            : prev,
        );
      }
    } catch (error) {
      if (
        !mountedRef.current ||
        adoptSeqBySuggestionRef.current.get(suggestionId) !== seq ||
        !isStillCurrent() ||
        isAbortError(error)
      ) {
        return;
      }
      const message = readableError(
        error instanceof Error ? error.message : '',
        '记录采用状态失败，请稍后重试。',
      );
      notify({text: message, kind: 'error'});
    }
  }

  async function handleTranslateDraft(draftKey: string, targetLang: ChatForeignLanguage) {
    if (!sessionScopeKey || activeDraftKeyRef.current !== draftKey) return;
    const currentDraft = getThreadDraft(draftStoreRef.current, draftKey);
    const text = currentDraft.text;
    if (!text.trim() || countCodePoints(text) > MAX_DRAFT_CODE_POINTS) return;

    abortActiveDraftRequest();
    const controller = new AbortController();
    draftAbortRef.current = controller;
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

    let requestVersion = 0;
    commitDraftStore(prev => {
      const started = startDraftTranslation(prev, draftKey, targetLang);
      requestVersion = started.requestVersion;
      return started.store;
    });

    const realThreadId =
      activeThreadRef.current?.id === draftKey || selectedThreadIdRef.current === draftKey
        ? draftKey
        : undefined;

    try {
      const response = await translateChatDraft({
        text,
        targetLang,
        ...(realThreadId ? {threadId: realThreadId} : {}),
        tone: chatPrefsRef.current.translateTone,
        includeBackTranslation: true,
        trigger: 'manual',
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      const elapsed =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
      let applied = false;
      commitDraftStore(prev => {
        const next = applyDraftTranslationResult(prev, {
          threadId: draftKey,
          activeThreadId: activeDraftKeyRef.current,
          requestVersion,
          targetLang,
          effectiveTargetLang: activeTargetLangRef.current,
          response,
        });
        applied = next !== prev;
        return next;
      });
      if (applied) {
        const latencyMs = typeof response.latencyMs === 'number' && Number.isFinite(response.latencyMs) ? response.latencyMs : elapsed;
        setTranslateLatencyByKey(prev => ({...prev, [draftKey]: Math.max(0, latencyMs)}));
      }
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted || isAbortError(error)) return;
      if (error instanceof ChatApiError && error.status === 429) {
        notifyTranslateRateLimitOnce(error.retryAfterSec);
      }
      const message = readableError(
        error instanceof Error ? error.message : '',
        '翻译草稿失败，请稍后重试。',
      );
      commitDraftStore(prev =>
        applyDraftTranslationError(prev, {
          threadId: draftKey,
          activeThreadId: activeDraftKeyRef.current,
          requestVersion,
          targetLang,
          effectiveTargetLang: activeTargetLangRef.current,
          error: message,
        }),
      );
    } finally {
      if (draftAbortRef.current === controller) {
        draftAbortRef.current = null;
      }
    }
  }

  async function handleFillSuggestionComposer({
    threadId,
    peerJid,
    text,
    targetLang,
    isStillCurrent,
  }: {
    threadId: string;
    peerJid: string;
    text: string;
    targetLang: string;
    isStillCurrent: () => boolean;
  }): Promise<DesktopFillComposerResult | null> {
    const bridge = getDesktopBridge();
    const currentLabel = CHAT_PLATFORMS[platformRef.current];
    if (!bridge || typeof bridge.fillComposer !== 'function' || !isLiveModeRef.current || blockedRef.current) {
      return {ok: false, reason: `请确认当前 ${currentLabel} 会话`};
    }
    const expectedTarget = resolveLiveFillTarget(desktopActiveChatRef.current);
    const trimmedPeer = peerJid.trim();
    if (!expectedTarget || !trimmedPeer || expectedTarget.peerJid !== trimmedPeer) {
      return {ok: false, reason: `请确认当前 ${currentLabel} 会话`};
    }

    if (
      (isNarrowViewportRef.current && narrowPanelActiveRef.current) ||
      lastCommittedLayoutRef.current?.visible !== true
    ) {
      const visibleReady = waitForVisibleWhatsAppLayout();
      if (narrowPanelActiveRef.current) {
        switchNarrowPanel(false);
      }
      const becameVisible = await visibleReady;
      await Promise.resolve();
      if (!mountedRef.current) return null;
      if (
        !canApplyLiveFillTarget(expectedTarget, desktopActiveChatRef.current) ||
        selectedThreadIdRef.current !== threadId
      ) {
        return {ok: false, reason: '当前会话已切换，已取消填入'};
      }
      if (!isStillCurrent()) return null;
      if (
        !becameVisible ||
        !isLiveModeRef.current ||
        blockedRef.current ||
        hasBlockingOverlay(document, waHostRef.current) ||
        lastCommittedLayoutRef.current?.visible !== true
      ) {
        return {ok: false, reason: `请确认当前 ${CHAT_PLATFORMS[platformRef.current]} 会话`};
      }
    } else if (hasBlockingOverlay(document, waHostRef.current)) {
      return {ok: false, reason: `请确认当前 ${currentLabel} 会话`};
    }

    return bridge.fillComposer({
      peerJid: expectedTarget.peerJid,
      platform: platformRef.current,
      waJid: expectedTarget.waJid,
      slot: desktopStatusRef.current?.slot,
      pageId: desktopStatusRef.current?.pageId,
      text,
      targetLang,
    });
  }

  async function handleFillQuickReplyComposer({
    peerJid,
    text,
    targetLang,
  }: {
    peerJid: string;
    text: string;
    targetLang?: string;
  }): Promise<DesktopFillComposerResult | null> {
    const bridge = getDesktopBridge();
    const currentLabel = CHAT_PLATFORMS[platformRef.current];
    if (!bridge || typeof bridge.fillComposer !== 'function' || !isLiveModeRef.current || blockedRef.current) {
      return {ok: false, reason: `请确认当前 ${currentLabel} 会话`};
    }
    const expectedTarget = resolveLiveFillTarget(desktopActiveChatRef.current);
    const trimmedPeer = peerJid.trim();
    if (!expectedTarget || !trimmedPeer || expectedTarget.peerJid !== trimmedPeer) {
      return {ok: false, reason: `请先选择 ${currentLabel} 会话`};
    }
    if (
      (isNarrowViewportRef.current && narrowPanelActiveRef.current) ||
      lastCommittedLayoutRef.current?.visible !== true
    ) {
      const visibleReady = waitForVisibleWhatsAppLayout();
      if (narrowPanelActiveRef.current) {
        switchNarrowPanel(false);
      }
      const becameVisible = await visibleReady;
      await Promise.resolve();
      if (!mountedRef.current) return null;
      if (!canApplyLiveFillTarget(expectedTarget, desktopActiveChatRef.current)) {
        return {ok: false, reason: '当前会话已切换，已取消填入'};
      }
      if (
        !becameVisible ||
        !isLiveModeRef.current ||
        blockedRef.current ||
        hasBlockingOverlay(document, waHostRef.current) ||
        lastCommittedLayoutRef.current?.visible !== true
      ) {
        return {ok: false, reason: `请确认当前 ${CHAT_PLATFORMS[platformRef.current]} 会话`};
      }
    } else if (hasBlockingOverlay(document, waHostRef.current)) {
      return {ok: false, reason: `请确认当前 ${currentLabel} 会话`};
    }

    return bridge.fillComposer({
      peerJid: expectedTarget.peerJid,
      platform: platformRef.current,
      waJid: expectedTarget.waJid,
      slot: desktopStatusRef.current?.slot,
      pageId: desktopStatusRef.current?.pageId,
      text,
      ...(targetLang ? {targetLang} : {}),
    });
  }

  async function handleNavigateDesktopHistory(direction: 'back' | 'forward') {
    const bridge = getDesktopBridge();
    if (!bridge || typeof bridge.navigateHistory !== 'function') return;
    try {
      await bridge.navigateHistory(direction);
    } catch (error) {
      notify({
        text: readableError(
          error instanceof Error ? error.message : '',
          direction === 'back' ? '返回上一页失败，请重试。' : '前进下一页失败，请重试。',
        ),
        kind: 'error',
      });
    }
  }

  function handleSwitchChatMode(nextMode: ChatViewMode) {
    if (!hasDesktopBridge || nextMode === chatMode) return;
    setChatMode(nextMode);
    setNarrowPanelActive(false);
    setNarrowRailOpen(false);
    if (nextMode === 'live') {
      setMobileThreadOpen(false);
    }
  }

  const slotActionEnv = () => ({
    bridge: getDesktopBridge(),
    busyAction: desktopBusyAction,
    liveActionsDisabled,
    targetPlatform: platformRef.current,
    reqSeq: platformSwitchSeqRef.current,
    isCurrent: (targetPlatform: ChatPlatform, reqSeq: number) =>
      mountedRef.current && platformRef.current === targetPlatform && platformSwitchSeqRef.current === reqSeq,
    setBusy: (action: DesktopSlotBusyAction) => {
      if (mountedRef.current) setDesktopBusyAction(action);
    },
    syncStatus: syncDesktopStatus,
    onSlotResetOrAdded: () => {
      setLiveMatchedThread(null);
      liveLookupRef.current.completedToken = null;
      liveLookupRef.current.completedWithoutAccount = false;
      setLiveLookupRetryTick(tick => tick + 1);
    },
    onRefresh: () => setRefreshTick(tick => tick + 1),
    onNotify: notify,
  });

  const handleRefreshDesktopSync = () => runRefreshDesktopSync(slotActionEnv());
  const handleSwitchDesktopSlot = (nextSlot: string) =>
    runSwitchDesktopSlot(
      slotActionEnv(),
      nextSlot,
      desktopStatus?.slot,
      Boolean(residentViews?.some(view => view.slot === nextSlot && view.warm && view.waState !== 'error')),
      () => setNarrowRailOpen(false),
    );
  const handleAddDesktopSlot = () => runAddDesktopSlot(slotActionEnv());
  const handleSelectOrbitSlot = (targetPlatform: ChatPlatform, targetSlot: string) => {
    if (targetPlatform === platform) {
      void handleSwitchDesktopSlot(targetSlot);
      return;
    }
    lastSlotByPlatform.current[targetPlatform] = targetSlot;
    pendingTargetSlotRef.current = {platform: targetPlatform, slot: targetSlot};
    setSearchParams({platform: targetPlatform, slot: targetSlot});
  };
  useEffect(() => {
    if (!targetSlotParam || !hasDesktopBridge) return;
    pendingTargetSlotRef.current = {platform, slot: targetSlotParam};
    setChatMode('live');
    const next = new URLSearchParams(searchParams);
    next.delete('slot');
    setSearchParams(next, {replace: true});
  }, [targetSlotParam, platform, hasDesktopBridge, searchParams, setSearchParams]);
  useEffect(() => {
    const target = pendingTargetSlotRef.current;
    if (!target || target.platform !== platform || !isLiveMode || liveActionsDisabled) return;
    pendingTargetSlotRef.current = null;
    if (desktopStatusRef.current?.slot !== target.slot) {
      void handleSwitchDesktopSlot(target.slot);
    }
  }, [platform, isLiveMode, liveActionsDisabled, latestStatus]);

  if (openAccess) {
    return (
      <div className="page chat-gate-page">
        <div className="page-heading">
          <h1>聊天</h1>
        </div>
        <section className="panel chat-gate-panel">
          <LinearChatsIcon size={32} className="chat-gate-icon"/>
          <h2>聊天留存需开启账号登录后使用</h2>
        </section>
      </div>
    );
  }

  const activeDetectedLangLabel = chatLanguageLabel(activeThread?.detectedLang);
  const canFillDesktopComposer = isLiveMode;
  const liveFillTarget = isLiveMode && !blocked ? resolveLiveFillTarget(desktopActiveChat) : null;
  const showNarrowPanelSwitch = isLiveMode || Boolean(activeThread);
  const threadsCountBadge = `${threads.length}${threadsHasMore ? '+' : ''}`;
  const threadsCountText = `${threadsCountBadge} 个会话`;
  const needsReplyCount = needsReplyOnly
    ? threads.length
    : threads.filter(item => item.needsReply).length;
  const activeConvoLocalTime = activeThread
    ? resolveCustomerLocalTimeForChat(
        {
          isGroup: activeThread.isGroup,
          peerPhone: activeThread.peerPhone,
          peerJid: activeThread.peerJid,
          customerPhone: activeLinkedCustomer?.phone,
        },
        new Date(nowMs),
      )
    : null;
  const activeTitle = activeThread ? threadDisplayTitle(activeThread) : '';
  const activeTranslateMs = activeDraftKey ? (translateLatencyByKey[activeDraftKey] ?? null) : null;
  const canRequestOrderPrefill = Boolean(
    !openAccess &&
    activeThread &&
    !activeThread.isGroup &&
    activeLinkedCustomer,
  );

  return (
    <section
      className={`chat-workbench${isLiveMode ? ' is-live-mode' : ''}${leftRailVisible ? ' has-left-rail' : ''}${!isLiveMode && mobileThreadOpen && selectedThreadId ? ' is-mobile-convo' : ''}${narrowPanelActive && showNarrowPanelSwitch ? ' is-narrow-panel' : ''}`}
      aria-label={isLiveMode ? '实时聊天工作台' : '聊天记录'}
    >
      {leftRailVisible && (
        <ChatLeftRail
          platform={platform}
          hasDesktopBridge={hasDesktopBridge}
          isLiveMode={isLiveMode}
          onSwitchChatMode={handleSwitchChatMode}
          onCollapseRail={toggleLeftRail}
          desktopStatus={desktopStatus}
          latestStatus={latestStatus}
          desktopStatusView={desktopStatusView}
          desktopBusyAction={desktopBusyAction}
          liveActionsDisabled={liveActionsDisabled}
          orbitPrefs={orbitRail.orbitPrefs}
          onToggleOrbitCompact={orbitRail.toggleCompact}
          onToggleUnreadOnly={orbitRail.toggleUnreadOnly}
          onReorderSlots={orbitRail.reorderSlots}
          onRenameSlot={orbitRail.renameSlot}
          onSelectOrbitSlot={handleSelectOrbitSlot}
          onAddSlot={() => void handleAddDesktopSlot()}
          onRemoveSlot={(slot, slotPlatform) => {
            const targetPlatform = slotPlatform ?? platform;
            void runRemoveDesktopSlot(slotActionEnv(), slot, targetPlatform).then(ok => {
              if (ok) orbitRail.cleanupSlot(slotCompositeKey(targetPlatform, slot));
            });
          }}
          onResetSlot={(slot, slotPlatform) =>
            void runResetDesktopSlot(slotActionEnv(), slot, slotPlatform ?? platform)
          }
          onRefreshLiveSync={() => void handleRefreshDesktopSync()}
          searchInput={searchInput}
          onSearchChange={setSearchInput}
          onClearSearch={() => {
            setSearchInput('');
            setDebouncedQuery('');
          }}
          needsReplyOnly={needsReplyOnly}
          onChangeNeedsReply={setNeedsReplyOnly}
          allCountLabel={threadsCountBadge}
          needsReplyCount={needsReplyCount}
          isAdmin={isAdmin}
          memberOptions={memberOptions}
          selectedMemberId={selectedMemberId}
          onSelectMember={setSelectedMemberId}
          visibleAccountOptions={visibleAccountOptions}
          selectedAccountId={selectedAccountId}
          selectedAccount={selectedAccount}
          onSelectAccount={setSelectedAccountId}
          threadsLoading={threadsLoading}
          threadsCountText={threadsCountText}
          onRefreshArchive={() => setRefreshTick(tick => tick + 1)}
        />
      )}

      <div className="chat-main-area">
        {isLiveMode && desktopStatusView && (
          <header className="chat-live-topbar" aria-label="实时聊天工具栏">
            <div className="chat-live-topbar-left">
              {!leftRailVisible && (
                <button
                  type="button"
                  className="icon-btn chat-rail-toggle-btn"
                  aria-label="展开左侧栏"
                  title="展开左侧栏"
                  onClick={toggleLeftRail}
                >
                  <LinearDockLeftIcon size={16}/>
                </button>
              )}

              {isLiveMode &&
                platform === 'meta' &&
                !platformUnsupportedInLive &&
                typeof desktopBridge?.navigateHistory === 'function' && (
                  <div className="chat-page-nav-group" role="group" aria-label="页面导航">
                    <button
                      type="button"
                      className="icon-btn chat-page-nav-btn"
                      aria-label="上一页"
                      title="上一页"
                      disabled={!desktopStatus?.canGoBack}
                      onClick={() => void handleNavigateDesktopHistory('back')}
                    >
                      <ArrowLeft size={15} aria-hidden/>
                    </button>
                    <button
                      type="button"
                      className="icon-btn chat-page-nav-btn"
                      aria-label="下一页"
                      title="下一页"
                      disabled={!desktopStatus?.canGoForward}
                      onClick={() => void handleNavigateDesktopHistory('forward')}
                    >
                      <ArrowRight size={15} aria-hidden/>
                    </button>
                  </div>
                )}

              <span className={`chat-desktop-wa-state is-${desktopStatusView.waTone}`}>
                <span className="chat-desktop-dot" aria-hidden/>
                <span role="status">{desktopBusyAction === 'slot' ? '正在加载账号…' : desktopBusyAction === 'reload' ? '正在刷新页面…' : desktopBusyAction === 'reset' ? '正在重置登录态…' : desktopStatusView.waLabel}</span>
              </span>

              {desktopStatusView.accountLabel && desktopStatusView.accountTone && (
                <span className={`chat-tag is-${desktopStatusView.accountTone}`}>
                  {desktopStatusView.accountLabel}
                </span>
              )}

              {showTranslations && desktopStatusView.translateHint && (
                <span className="chat-tag is-neutral" role="status" title={desktopStatusView.translateHint}>{desktopStatusView.translateHint}</span>
              )}
              {desktopStatusView.queueLabel && (
                <span className="chat-desktop-queue" title={desktopStatusView.queueLabel}>
                  {desktopStatusView.queueLabel}
                </span>
              )}

              {desktopStatusView.errorLabel && (
                <span className="chat-desktop-error" role="status" title={desktopStatusView.errorLabel}>
                  {desktopStatusView.errorLabel}
                </span>
              )}
            </div>

            {(isNarrowViewport || (platform === 'zalo' && !platformUnsupportedInLive)) && (
              <div className="chat-live-topbar-right">
                {platform === 'zalo' && !platformUnsupportedInLive && <ChatZaloRecoveryControls bridge={desktopBridge} busyAction={desktopBusyAction} onReload={() => void runReloadDesktopSlot(slotActionEnv(), desktopStatusView.slot, 'zalo')} onReset={() => void runResetDesktopSlot(slotActionEnv(), desktopStatusView.slot, 'zalo')}/>}
                {isNarrowViewport && (
                  <div className="chat-narrow-segmented" role="tablist" aria-label="视图切换">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!narrowPanelActive}
                      className={`chat-narrow-tab${!narrowPanelActive ? ' is-active' : ''}`}
                      onClick={() => switchNarrowPanel(false)}
                    >
                      实时聊天
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={narrowPanelActive}
                      className={`chat-narrow-tab${narrowPanelActive ? ' is-active' : ''}`}
                      onClick={() => switchNarrowPanel(true)}
                    >
                      客户与助手
                    </button>
                  </div>
                )}
              </div>
            )}
          </header>
        )}

        {accountsError && (
          <div className="chat-strip-alert" role="alert">
            <span>{accountsError}</span>
            <Btn quiet onClick={() => setRefreshTick(tick => tick + 1)}>
              重试
            </Btn>
          </div>
        )}

        <ReminderBar
          key={`${sessionScopeKey}:${platform}`}
          hasEnabledAccount={accounts.some(a => a.status === 'active' && Boolean(a.reminderEnabledAt))}
          platform={platform}
          nowMs={nowMs}
          refresh={reminderTick + refreshTick}
          focusedReminderId={targetReminderParam}
          onOpen={openReminder}
          onFill={fillReminder}
        />

        {pendingAccountList.length > 0 && (
          <div
            className={`chat-pending-bar${isPendingCollapsed ? ' is-collapsed' : ''}`}
            role="region"
            aria-label="待审批账号"
          >
            {pendingAccountList.length > 1 && (
              <div className="chat-pending-summary">
                <span className="chat-pending-dot" aria-hidden/>
                <span className="chat-tag is-warn">待审批</span>
                <span className="chat-pending-summary-text">
                  {pendingAccountList.length} 个账号待审批
                </span>
                <Btn
                  quiet
                  className="chat-pending-toggle"
                  onClick={() => setPendingCollapsed(prev => !prev)}
                >
                  {isPendingCollapsed ? '展开' : '收起'}
                </Btn>
              </div>
            )}
            {!isPendingCollapsed && (
              <div className="chat-pending-list">
                {pendingAccountList.map(account => {
                  const busy = !!busyAccountIds[account.id];
                  const selfInfo = accountSelfReportedInfo(account);
                  return (
                    <div key={account.id} className="chat-pending-item">
                      <span className="chat-pending-dot" aria-hidden/>
                      <span className="chat-tag is-warn">{accountStatusLabel(account.status)}</span>
                      <strong className="chat-pending-member">{account.memberName}</strong>
                      <code className="chat-pending-jid" title={formatAccountIdentifier(account.waJid)}>
                        {formatAccountIdentifier(account.waJid)}
                      </code>
                      {selfInfo && (
                        <span className="chat-pending-note" title={selfInfo}>
                          {selfInfo}
                        </span>
                      )}
                      <div className="chat-pending-actions">
                        <Btn
                          className="chat-pending-approve"
                          disabled={busy}
                          onClick={() => void handleAccountStatus(account.id, 'active')}
                        >
                          启用
                        </Btn>
                        <Btn
                          quiet
                          disabled={busy}
                          onClick={() => void handleAccountStatus(account.id, 'disabled')}
                        >
                          停用
                        </Btn>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {accountActionError && (
              <div className="chat-pending-error" role="alert">
                <span>{accountActionError.message}</span>
                <Btn
                  quiet
                  onClick={() => void handleAccountStatus(accountActionError.id, accountActionError.status)}
                >
                  重试
                </Btn>
              </div>
            )}
          </div>
        )}

        <div
          className={`chat-body${isLiveMode ? ' is-live-mode' : ''}${desktopRightOpen ? ' has-right-panel' : ''}${resizingRightPane ? ' is-resizing' : ''}`}
          style={{'--chat-right-w': `${rightPaneWidth}px`} as CSSProperties}
        >
          {isLiveMode ? (
            <section className="chat-live-pane" aria-label={`${platformLabel} 实时对话`}>
              {platformUnsupportedInLive ? (
                <div className="chat-pane-state" role="status">
                  <Empty variant="tray" title={unsupportedPlatformNotice}/>
                </div>
              ) : platformSwitchError ? (
                <div className="chat-pane-state" role="alert">
                  <Empty variant="error" title={platformSwitchError}>
                    <Btn onClick={() => setPlatformSwitchRetryTick(tick => tick + 1)}>重试切换</Btn>
                  </Empty>
                </div>
              ) : desktopStatus?.slotRecovery ? (
                <div className="chat-pane-state" role="alert">
                  <Empty variant="error" title={desktopStatus.slotRecovery.message}>
                    <Btn
                      disabled={desktopBusyAction !== null}
                      onClick={() => void runResetDesktopSlot(slotActionEnv(), desktopStatus.slotRecovery!.slot, desktopStatus.slotRecovery!.platform)}
                    >
                      {desktopBusyAction === 'reset' ? '正在解除绑定…' : '解除绑定并重新登录'}
                    </Btn>
                  </Empty>
                </div>
              ) : (
                <div ref={waHostRef} className="chat-wa-host" aria-label={`${platformLabel} 原生视图区域`}/>
              )}
            </section>
          ) : (
            <>
              <aside className="chat-thread-pane" aria-label="会话列表">
                <header className="chat-thread-head">
                  <div className="chat-thread-head-left">
                    {!leftRailVisible && (
                      <button
                        type="button"
                        className="icon-btn chat-rail-toggle-btn"
                        aria-label="展开左侧栏"
                        title="展开左侧栏"
                        onClick={toggleLeftRail}
                      >
                        <LinearDockLeftIcon size={15}/>
                      </button>
                    )}
                    <h2 className="chat-thread-heading">会话</h2>
                    <span className="chat-thread-total-badge" aria-live="polite">
                      {threadsLoading ? '…' : threadsCountBadge}
                    </span>
                  </div>
                  <div className="chat-thread-head-right">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="刷新会话列表"
                      title="刷新"
                      onClick={() => setRefreshTick(tick => tick + 1)}
                    >
                      <LinearSyncIcon size={15}/>
                    </button>
                    {!activeThread && !isNarrowViewport && (
                      <ShellRightPanelToggle placement="header"/>
                    )}
                  </div>
                </header>

                <div className="chat-thread-tabs" role="tablist" aria-label="会话状态筛选">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!needsReplyOnly}
                    className={`chat-thread-tab${!needsReplyOnly ? ' is-active' : ''}`}
                    onClick={() => setNeedsReplyOnly(false)}
                  >
                    <span>全部</span>
                    {!needsReplyOnly && !threadsLoading && (
                      <span className="chat-thread-tab-count">{threadsCountBadge}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={needsReplyOnly}
                    className={`chat-thread-tab${needsReplyOnly ? ' is-active' : ''}`}
                    onClick={() => setNeedsReplyOnly(true)}
                  >
                    <span>待回复</span>
                    {needsReplyCount > 0 && (
                      <span className="chat-thread-tab-count is-warn">{needsReplyCount}</span>
                    )}
                  </button>
                </div>

                {!leftRailVisible && (
                  <div className="chat-thread-inline-filters">
                    <div className="chat-search">
                      <LinearSearchIcon size={14}/>
                      <input
                        type="search"
                        maxLength={MAX_CHAT_SEARCH_LENGTH}
                        value={searchInput}
                        onChange={e => setSearchInput(e.target.value.slice(0, MAX_CHAT_SEARCH_LENGTH))}
                        placeholder="搜索客户、号码或消息"
                        aria-label="搜索会话"
                        autoComplete="off"
                      />
                      {searchInput && (
                        <button
                          type="button"
                          className="icon-btn chat-search-clear"
                          aria-label="清空搜索"
                          onClick={() => {
                            setSearchInput('');
                            setDebouncedQuery('');
                          }}
                        >
                          <LinearCloseIcon size={13}/>
                        </button>
                      )}
                    </div>

                    {((isAdmin && memberOptions.length > 0) ||
                      (isAdmin ? visibleAccountOptions.length > 0 : visibleAccountOptions.length > 1)) && (
                      <div className="chat-thread-inline-selects">
                        {isAdmin && memberOptions.length > 0 && (
                          <select
                            className="chat-filter-select"
                            aria-label="按业务员筛选"
                            value={selectedMemberId}
                            onChange={e => setSelectedMemberId(e.target.value)}
                          >
                            <option value="">全部业务员</option>
                            {memberOptions.map(member => (
                              <option key={member.id} value={member.id}>
                                {member.name}
                              </option>
                            ))}
                          </select>
                        )}
                        {(isAdmin ? visibleAccountOptions.length > 0 : visibleAccountOptions.length > 1) && (
                          <select
                            className={platform === 'meta' ? 'chat-filter-select' : 'chat-filter-select chat-account-select'}
                            aria-label="按账号筛选"
                            value={selectedAccountId}
                            onChange={e => setSelectedAccountId(e.target.value)}
                          >
                            <option value="">全部账号</option>
                            {visibleAccountOptions.map(account => (
                              <option key={account.id} value={account.id}>
                                {formatAccountOptionLabel(account, {
                                  includeMemberName: isAdmin && !selectedMemberId,
                                })}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}

                    {selectedAccount && (!isMetaKey(selectedAccount.waJid) || !selectedAccount.label.trim()) && (() => {
                      const accountIdent = formatAccountIdentifier(selectedAccount.waJid);
                      return accountIdent ? (
                        <code className="chat-selected-jid" title={accountIdent}>
                          {accountIdent}
                        </code>
                      ) : null;
                    })()}
                  </div>
                )}

                {threadsError ? (
                  <div className="chat-pane-state" role="alert">
                    <p>{threadsError}</p>
                    <Btn onClick={() => setRefreshTick(tick => tick + 1)}>重试</Btn>
                  </div>
                ) : threadsLoading && threads.length === 0 ? (
                  <div className="chat-pane-state" role="status">
                    <p>正在读取会话…</p>
                  </div>
                ) : threads.length === 0 ? (
                  <div className="chat-pane-state">
                    <Empty variant="tray" title={hasActiveFilters ? '没有符合条件的会话' : '暂无留存会话'}>
                      {hasActiveFilters && <Btn onClick={clearFilters}>清除筛选</Btn>}
                    </Empty>
                  </div>
                ) : (
                  <div className="chat-thread-scroll">
                    <ul className="chat-thread-list">
                      {threads.map(thread => {
                        const selected = thread.id === selectedThreadId;
                        const title = threadDisplayTitle(thread);
                        const timeText = formatThreadTime(thread.lastMessageAt);
                        const chanIcon = platform === 'zalo' ? <LinearZaloIcon size={14}/> : platform === 'meta' ? <LinearMetaIcon size={14}/> : <LinearWhatsAppIcon size={14}/>;
                        return (
                          <li key={thread.id}>
                            <button
                              type="button"
                              className={`chat-thread-item${selected ? ' is-selected' : ''}`}
                              aria-current={selected ? 'true' : undefined}
                              onClick={() => {
                                reminderSelection.current = null;
                                setSelectedThreadId(thread.id);
                                if (!thread.isGroup && accountById.get(thread.waAccountId)?.status === 'active') {
                                  reportActivity(thread.id, 'opened');
                                }
                                setMobileThreadOpen(true);
                                setNarrowPanelActive(false);
                              }}
                            >
                              <span className="chat-thread-left" aria-hidden>
                                <span className={`chat-thread-dot${thread.needsReply ? ' is-on' : ''}`}/>
                                <span className={`chat-avatar is-tone-${avatarToneIndex(title)}`}>
                                  {thread.isGroup ? <LinearUsersIcon size={14}/> : avatarInitials(title)}
                                </span>
                              </span>

                              <span className="chat-thread-content">
                                <span className="chat-thread-title" title={title}>
                                  <span>{title}</span>
                                </span>
                                <span className="chat-thread-preview">
                                  {messagePreviewText(thread)}
                                </span>
                                <span className="chat-thread-row-meta">
                                  {thread.needsReply && <span className="chat-tag is-warn">待回复</span>}
                                  {!thread.customer && thread.customerCandidates.length > 0 && (
                                    <span className="chat-tag is-info">可关联</span>
                                  )}
                                  {isAdmin && (
                                    <span className="chat-thread-owner">{thread.memberName}</span>
                                  )}
                                  {!isAdmin && thread.customer && thread.peerPhone && (
                                    <span className="chat-thread-owner mono">{thread.peerPhone}</span>
                                  )}
                                </span>
                              </span>

                              <span className="chat-thread-right">
                                {timeText && <time className="chat-thread-time">{timeText}</time>}
                                <span className="chat-thread-chan" aria-hidden>{chanIcon}</span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    {threadsHasMore && !threadsLoading && (
                      <div className="chat-load-more">
                        <Btn
                          quiet
                          disabled={loadingMoreThreads || threadsLoading}
                          onClick={() => void handleLoadMoreThreads()}
                        >
                          {loadingMoreThreads ? '正在加载…' : '加载更多会话'}
                        </Btn>
                      </div>
                    )}
                  </div>
                )}
              </aside>

              <section className="chat-convo-pane" aria-label="对话内容">
                {!activeThread ? (
                  <div className="chat-pane-state">
                    <Empty variant="tray" title={threadsLoading ? '正在读取会话…' : threads.length === 0 ? '暂无会话' : '未选择会话'}/>
                  </div>
                ) : (
                  <>
                    <header className="chat-convo-head">
                      <div className="chat-convo-peer">
                        <button
                          type="button"
                          className="icon-btn chat-mobile-back"
                          aria-label="返回会话列表"
                          onClick={() => {
                            setMobileThreadOpen(false);
                            setNarrowPanelActive(false);
                          }}
                        >
                          <ArrowLeft size={16} aria-hidden/>
                        </button>
                        <span
                          className={`chat-avatar is-tone-${avatarToneIndex(activeTitle)}`}
                          aria-hidden
                        >
                          {activeThread.isGroup ? <LinearUsersIcon size={14}/> : avatarInitials(activeTitle)}
                        </span>
                        <div className="chat-convo-peer-text">
                          <div className="chat-convo-title-row">
                            <h1 title={activeTitle}>{activeTitle}</h1>
                            <span className="chat-convo-chan" aria-hidden>
                              {platform === 'zalo' ? <LinearZaloIcon size={14}/> : platform === 'meta' ? <LinearMetaIcon size={14}/> : <LinearWhatsAppIcon size={14}/>}
                            </span>
                            {activeThread.needsReply && <span className="chat-tag is-warn">待回复</span>}
                          </div>
                          <div className="chat-convo-sub">
                            {(() => {
                              const summary = [
                                threadSecondaryInfo(activeThread),
                                activeDetectedLangLabel,
                                activeThread.memberName,
                              ]
                                .filter(Boolean)
                                .join(' · ');
                              return summary ? (
                                <span className="chat-convo-sub-item" title={summary}>
                                  {summary}
                                </span>
                              ) : null;
                            })()}
                            {activeConvoLocalTime && (
                              <span
                                className="chat-tz-pill is-compact"
                                title={`客户当地时间：${activeConvoLocalTime.fullLabel}`}
                              >
                                {activeConvoLocalTime.isDaytime ? (
                                  <Sun size={12} aria-hidden/>
                                ) : (
                                  <Moon size={12} aria-hidden/>
                                )}
                                <span>{activeConvoLocalTime.compactLabel}</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="chat-convo-actions">
                        {!activeThread.customer && (
                          <Btn
                            quiet
                            disabled={linkingCustomer}
                            onClick={() => openLinkModal(activeThread)}
                          >
                            <LinkSimple size={14} aria-hidden/>
                            关联客户
                          </Btn>
                        )}
                        <IconBtn
                          compact
                          active={showTranslations}
                          label={showTranslations ? '隐藏双语译文' : '显示双语译文'}
                          onClick={() => setShowTranslations(prev => !prev)}
                        >
                          <LinearTranslateIcon size={16}/>
                        </IconBtn>

                        {isNarrowViewport ? (
                          <div className="chat-narrow-segmented" role="tablist" aria-label="视图切换">
                            <button
                              type="button"
                              role="tab"
                              aria-selected={!narrowPanelActive}
                              className={`chat-narrow-tab${!narrowPanelActive ? ' is-active' : ''}`}
                              onClick={() => switchNarrowPanel(false)}
                            >
                              对话
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={narrowPanelActive}
                              className={`chat-narrow-tab${narrowPanelActive ? ' is-active' : ''}`}
                              onClick={() => switchNarrowPanel(true)}
                            >
                              客户与助手
                            </button>
                          </div>
                        ) : (
                          <ShellRightPanelToggle placement="header"/>
                        )}
                      </div>
                    </header>

                    <div className="chat-messages-scroll" ref={messageStreamRef}>
                      {messagesHasMore && !messagesLoading && (
                        <div className="chat-load-older">
                          <Btn
                            quiet
                            disabled={loadingOlderMessages || messagesLoading}
                            onClick={() => void handleLoadOlderMessages()}
                          >
                            {loadingOlderMessages ? '正在加载…' : '加载更早消息'}
                          </Btn>
                        </div>
                      )}

                      {messagesError ? (
                        <div className="chat-pane-state" role="alert">
                          <p>{messagesError}</p>
                          <Btn onClick={() => setMessagesRetryTick(tick => tick + 1)}>重试</Btn>
                        </div>
                      ) : messagesLoading ? (
                        <div className="chat-pane-state" role="status">
                          <p>正在读取聊天记录…</p>
                        </div>
                      ) : messages.length === 0 ? (
                        <div className="chat-pane-state">
                          <Empty variant="tray" title="暂无留存消息"/>
                        </div>
                      ) : (
                        <ol className="chat-msg-list">
                          {messages.map(msg => {
                            const status = messageTranslateMap[msg.id];
                            return (
                              <ChatMessageItem
                                key={msg.id}
                                message={msg}
                                showTranslations={showTranslations}
                                translating={Boolean(status?.loading)}
                                translateError={status?.error ?? ''}
                                onTranslate={(target, force) => void handleTranslateMessage(target, force, 'manual')}
                                onPreviewImage={item => setPreviewImage(item)}
                              />
                            );
                          })}
                        </ol>
                      )}
                    </div>

                    <ChatTranslateBar
                      platform={platform}
                      threadId={activeThread.id}
                      peerJid={activeThread.peerJid}
                      draft={activeDraft}
                      targetLang={activeTargetLang}
                      canFillDesktopComposer={canFillDesktopComposer}
                      onTextChange={text => handleDraftTextChange(activeThread.id, text)}
                      onTargetLangChange={lang => handleDraftTargetLangChange(activeThread.id, lang)}
                      onClear={() => handleClearDraft(activeThread.id)}
                      onTranslate={() => void handleTranslateDraft(activeThread.id, activeTargetLang)}
                      onNotify={notify}
                    />
                  </>
                )}
              </section>
            </>
          )}

          {desktopRightOpen && !isNarrowViewport && (
            <div
              className={`chat-pane-splitter${resizingRightPane ? ' is-dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整右侧面板宽度"
              title="拖动调整宽度，双击恢复默认"
              onPointerDown={handleStartResizeRightPane}
              onDoubleClick={() => {
                setRightPaneWidth(312);
                try {
                  window.localStorage.removeItem('vela-chat-right-width-v1');
                } catch {}
              }}
            />
          )}

          <div className="chat-right-col">
            <ChatRightPanel
              platform={platform}
              thread={activeThread}
              accountWaJid={activeAccount?.waJid ?? desktopStatus?.waJid ?? ''}
              accountLabel={activeAccount?.label ?? ''}
              context={activeCustomerContext}
              contextLoading={customerContextLoading}
              contextError={customerContextError}
              linkingCustomer={linkingCustomer}
              filingRuntime={getThreadFilingRuntime(threadFilingStore, activeThread?.id)}
              canFillDesktopComposer={canFillDesktopComposer}
              hasDesktopFillTarget={Boolean(liveFillTarget)}
              usePrimaryGenerateBtn={isLiveMode}
              quickCustomerDraft={activeQuickCustomerDraft}
              suggestionDraft={activeSuggestionDraft}
              showTranslations={showTranslations}
              chatPrefs={chatPrefs}
              lastTranslateMs={activeTranslateMs}
              nowMs={nowMs}
              refreshingBinding={activeBindingRefresh?.status === 'loading'}
              bindingRefreshError={
                activeBindingRefresh?.status === 'failed' ? activeBindingRefresh.error : ''
              }
              isLiveMode={isLiveMode}
              liveActiveChat={desktopActiveChat}
              liveSyncStatus={desktopStatus}
              refreshingLiveSync={desktopBusyAction === 'refresh'}
              onToggleShowTranslations={() => setShowTranslations(prev => !prev)}
              onUpdateChatPrefs={updateChatPrefs}
              reminderSetting={(() => {
                const target = isLiveMode
                  ? accounts.find(a => a.waJid === desktopStatus?.waJid)
                  : selectedAccount ?? activeAccount ?? (accounts.length === 1 ? accounts[0] : undefined);
                if (!target || target.status !== 'active') return null;
                const seconds = target.reminderDelaySeconds ?? 600;
                const delayLabel = seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`;
                const enabled = Boolean(target.reminderEnabledAt);
                return {
                  enabled,
                  delayLabel,
                  accountTitle: target.label || formatAccountIdentifier(target.waJid),
                  busy: reminderPolicyBusy,
                  onToggle: () => {
                    if (reminderPolicyBusy) return;
                    setReminderPolicyBusy(true);
                    void setReminderPolicy(target, !enabled, sessionScopeKey)
                      .then(() => {
                        setReminderTick(t => t + 1);
                        setRefreshTick(t => t + 1);
                      })
                      .catch(err => {
                        if (!isAbortError(err)) {
                          notify({
                            text: readableError(err instanceof Error ? err.message : '', '更新未回复提醒失败，请重试。'),
                            kind: 'error',
                          });
                        }
                      })
                      .finally(() => setReminderPolicyBusy(false));
                  },
                };
              })()}
              onRefreshLiveSync={hasDesktopBridge ? () => void handleRefreshDesktopSync() : undefined}
              onFillDesktopComposer={isLiveMode ? handleFillSuggestionComposer : undefined}
              onFillQuickReply={isLiveMode ? handleFillQuickReplyComposer : undefined}
              onRetryContext={() => setCustomerContextTick(tick => tick + 1)}
              onRetryBindingRefresh={() => {
                if (activeThread) startBindingRefreshForThread(activeThread.id);
              }}
              onOpenLinkModal={openLinkModal}
              onQuickLinkCandidate={(targetThreadId, customerId) =>
                void handleLinkCustomer(targetThreadId, customerId, false)
              }
              onOneClickFileThread={targetThreadId => void handleOneClickFileThread(targetThreadId)}
              onUnlinkCustomer={targetThreadId => void handleLinkCustomer(targetThreadId, null, false)}
              onOpenQuickCustomer={handleOpenQuickCustomer}
              onCloseQuickCustomer={handleCloseQuickCustomer}
              onQuickCustomerChange={handleQuickCustomerChange}
              onSubmitQuickCustomer={targetThreadId => void handleSubmitQuickCustomer(targetThreadId)}
              onIntentChange={handleSuggestionIntentChange}
              onRevisionQuoteChange={(tid, quote) => commitSuggestionDraftStore(prev => updateSuggestionRevisionQuote(prev, tid, quote))}
              onRestoreSuggestionSnapshot={handleRestoreSuggestionSnapshot}
              onDismissSuggestionSnapshot={handleDismissSuggestionSnapshot}
              onGenerateSuggestions={(targetThreadId, lang, options) =>
                void handleGenerateSuggestions(targetThreadId, lang, options)
              }
              onCancelGenerate={handleCancelGenerateSuggestions}
              onAdoptSuggestion={(suggestionId, index, isStillCurrent) =>
                void handleAdoptSuggestion(suggestionId, index, isStillCurrent)
              }
              onBackToConvo={() => switchNarrowPanel(false)}
              onNotify={notify}
            />
            {canRequestOrderPrefill && activeThread && (
              <ChatOrderAction key={`${sessionScopeKey}:${companyId}:${activeThread.id}:${activeThread.customerId}`}
                companyId={companyId} threadId={activeThread.id}/>
            )}
          </div>
        </div>
      </div>

      {linkModalTarget && (
        <CustomerLinkModal
          key={linkModalTarget.id}
          thread={linkModalTarget}
          customers={customers}
          busy={linkingCustomer}
          error={linkError}
          onSelect={(targetThreadId, customerId) =>
            void handleLinkCustomer(targetThreadId, customerId, true)
          }
          onClose={() => {
            if (!linkingCustomer) closeLinkModal();
          }}
        />
      )}

      {previewImage && (
        <Modal
          title={previewImage.filename || '图片预览'}
          subtitle={previewImage.sizeBytes > 0 ? formatFileSize(previewImage.sizeBytes) : undefined}
          onClose={() => setPreviewImage(null)}
          className="image-lightbox chat-image-modal"
        >
          <img
            src={mediaDownloadUrl(previewImage.id)}
            alt={previewImage.filename || '图片预览'}
          />
          <div className="modal-actions">
            <a
              className="btn"
              href={mediaDownloadUrl(previewImage.id)}
              download={previewImage.filename || 'image'}
              target="_blank"
              rel="noopener noreferrer"
            >
              <DownloadSimple size={14} aria-hidden/>
              下载原图
            </a>
            <Btn onClick={() => setPreviewImage(null)}>关闭</Btn>
          </div>
        </Modal>
      )}
    </section>
  );
}
