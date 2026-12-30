import {
  idleBotDesktopStatus,
  idleBotSchedulerStatus,
  idleCodexAccountsState,
  idleMcpServersState,
  idleProviderAccountsState,
  normalizeBotEffort,
  type BotAutoSendRuntimeStatus,
  type BotChatAttachmentInput,
  type BotChatSuggestInput,
  type BotChatSuggestResult,
  type BotChatTurnEvent,
  type BotChatTurnInput,
  type BotChatTurnResult,
  type BotCodexAccountMode,
  type BotCodexAccountsState,
  type BotDesktopBridge,
  type BotDesktopSchedulerStatus,
  type BotDesktopStatus,
  type BotEffectiveCapabilities,
  type BotHomeInfo,
  type BotPermissionMode,
  type BotProgressEvent,
  type BotProviderAccountsState,
  type BotProviderId,
  type BotReasoningEffort,
  type BotSaveProviderApiAccountInput,
  type BotSendReplyDraftInput,
  type BotSendReplyDraftResult,
  type BotSkillsState,
  type BotSmokeTestInput,
  type BotSmokeTestResult,
  type BotWorkspaceMutatedEvent,
  type McpServerInput,
  type McpServersState,
} from '../bot-desktop-bridge.ts';
import type {BotCliInstallProgressEvent, BotCliInstallResult} from '../bot-models.ts';
import {
  BOT_EFFORT_OPTIONS,
  LEGACY_SHELL_UNAVAILABLE_MESSAGE,
  WEB_UNAVAILABLE_MESSAGE,
  describeBotCliState,
  describeBotContainment,
  describeBotRunPhase,
  describeBotSchedulerState,
  formatBotDuration,
  formatMcpPayloadLimit,
  isBotRunActive,
  resolveBuiltinMcp,
  type BotCliStateMeta,
  type BotEffortOption,
  type BotStatusTone,
} from './bot-desktop-copy.ts';
import {isBotBusyMessage, readableError} from './ui-errors.ts';
import {
  createLocalHttpBotBridge,
  isLoopbackBrowserWindow,
  probeLocalBotBridge,
} from './local-bot-bridge-adapter.ts';

export {
  BOT_EFFORT_OPTIONS,
  LEGACY_SHELL_UNAVAILABLE_MESSAGE,
  WEB_UNAVAILABLE_MESSAGE,
  describeBotCliState,
  describeBotContainment,
  describeBotRunPhase,
  describeBotSchedulerState,
  formatBotDuration,
  formatMcpPayloadLimit,
  isBotRunActive,
  resolveBuiltinMcp,
  type BotCliStateMeta,
  type BotEffortOption,
  type BotStatusTone,
};

export const BOT_SESSION_RESET_EVENTS = [
  'trade-kit-session-expired',
  'trade-kit-session-changed',
] as const;

export interface BotWindowLike {
  tradeKitDesktop?: {bot?: unknown};
  location?: {hostname?: string};
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function hasWave2SchedulerBridge(bridge: BotDesktopBridge | null): boolean {
  if (!bridge) return false;
  return (
    typeof bridge.bindServerDevice === 'function' &&
    typeof bridge.savePolicyWithDevice === 'function' &&
    typeof bridge.triggerOwnRun === 'function' &&
    typeof bridge.getSchedulerStatus === 'function' &&
    typeof bridge.setSchedulerPaused === 'function'
  );
}

function hasCodexAccountsBridge(bridge: BotDesktopBridge | null): boolean {
  if (!bridge) return false;
  return (
    typeof bridge.getCodexAccounts === 'function' &&
    typeof bridge.refreshCodexAccounts === 'function' &&
    typeof bridge.startCodexLogin === 'function' &&
    typeof bridge.cancelCodexLogin === 'function' &&
    typeof bridge.logoutCodexAccount === 'function' &&
    typeof bridge.selectCodexAccountMode === 'function'
  );
}

function hasProviderAccountsBridge(bridge: BotDesktopBridge | null): boolean {
  if (!bridge) return false;
  return (
    typeof bridge.getProviderAccounts === 'function' &&
    typeof bridge.refreshProviderAccounts === 'function' &&
    typeof bridge.selectProviderAccount === 'function'
  );
}

function hasMcpBridge(bridge: BotDesktopBridge | null): boolean {
  if (!bridge) return false;
  return (
    typeof bridge.listMcpServers === 'function' &&
    typeof bridge.scanHostMcpServers === 'function' &&
    typeof bridge.saveMcpServer === 'function' &&
    typeof bridge.deleteMcpServer === 'function' &&
    typeof bridge.toggleMcpServer === 'function' &&
    typeof bridge.importHostMcpServer === 'function'
  );
}

function hasBotChatBridge(bridge: BotDesktopBridge | null): boolean {
  if (!bridge) return false;
  return (
    typeof bridge.startBotChatTurn === 'function' &&
    typeof bridge.cancelBotChatTurn === 'function'
  );
}

function hasBotSkillsBridge(bridge: BotDesktopBridge | null): boolean {
  if (!bridge) return false;
  return typeof bridge.listBotSkills === 'function';
}

function hasBotHomeBridge(bridge: BotDesktopBridge | null): boolean {
  if (!bridge) return false;
  return typeof bridge.getBotHome === 'function';
}

export function idleBotSkillsState(): BotSkillsState {
  return {
    available: false,
    skills: [],
    lastScannedAt: null,
    error: '',
  };
}

export interface BotNotificationClickPayload {
  botId?: string | null;
  itemKey?: string | null;
  sourceKind?: string | null;
}

function isBotDesktopBridge(raw: unknown): raw is BotDesktopBridge {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  return (
    typeof candidate.getStatus === 'function' &&
    typeof candidate.checkCli === 'function' &&
    typeof candidate.setDefaultEffort === 'function' &&
    typeof candidate.startSmokeTest === 'function' &&
    typeof candidate.cancelRun === 'function' &&
    typeof candidate.revokeDevice === 'function' &&
    typeof candidate.onStatus === 'function' &&
    typeof candidate.onProgress === 'function'
  );
}

export function probeBotDesktopBridge(win?: BotWindowLike | null): BotDesktopBridge | null {
  try {
    const target = win === undefined
      ? (typeof window !== 'undefined' ? (window as unknown as BotWindowLike) : null)
      : win;
    const raw = target?.tradeKitDesktop?.bot;
    return isBotDesktopBridge(raw) ? raw : null;
  } catch {
    return null;
  }
}

export type BotBusyAction =
  | 'none'
  | 'refresh'
  | 'check'
  | 'effort'
  | 'smoke'
  | 'cancel'
  | 'revoke'
  | 'bind'
  | 'policy'
  | 'trigger'
  | 'pause'
  | 'codex_accounts'
  | 'provider_accounts'
  | 'mcp'
  | 'skills'
  | 'home'
  | 'tidy';

export type BotSettingsSurfaceMode = 'loading' | 'web_degraded' | 'desktop_error' | 'desktop_ready';

export interface BotDesktopClientState {
  bridgePresent: boolean;
  schedulerSupported: boolean;
  codexAccountsSupported: boolean;
  providerAccountsSupported: boolean;
  mcpSupported: boolean;
  botChatSupported: boolean;
  skillsSupported: boolean;
  homeSupported: boolean;
  initialized: boolean;
  busyAction: BotBusyAction;
  status: BotDesktopStatus;
  scheduler: BotDesktopSchedulerStatus;
  codexAccounts: BotCodexAccountsState;
  providerAccounts: BotProviderAccountsState;
  mcpServers: McpServersState;
  skills: BotSkillsState;
  cliInstallByProvider: Partial<Record<BotProviderId, BotCliInstallProgressEvent & {guideUrl?: string}>>;
  progress: BotProgressEvent | null;
  lastSmokeResult: BotSmokeTestResult | null;
  error: string;
}

export function resolveBotSurfaceMode(
  state: Pick<BotDesktopClientState, 'bridgePresent' | 'initialized' | 'status'>,
): BotSettingsSurfaceMode {
  if (!state.bridgePresent) return 'web_degraded';
  if (!state.initialized) return 'loading';
  if (!state.status.available) return 'desktop_error';
  return 'desktop_ready';
}

function statusIdentityChanged(prev: BotDesktopStatus, next: BotDesktopStatus): boolean {
  if (prev.generation > 0 && next.generation !== prev.generation) return true;
  if (prev.deviceBound !== next.deviceBound) return true;
  if (prev.deviceFingerprintShort !== next.deviceFingerprintShort) return true;
  return false;
}

export type BotPriorMessage = {
  role: 'user' | 'assistant';
  content: string;
};

export type BotChatTurnRequest = BotChatTurnInput & {
  priorMessages?: BotPriorMessage[];
};

export interface BotDesktopClient {
  isDesktopAvailable(): boolean;
  hasSchedulerSupport(): boolean;
  getSnapshot(): BotDesktopClientState;
  subscribe(listener: () => void): () => void;
  refreshStatus(): Promise<BotDesktopStatus>;
  checkCli(): Promise<BotDesktopStatus>;
  setDefaultEffort(effort: BotReasoningEffort): Promise<BotDesktopStatus>;
  startSmokeTest(input?: BotSmokeTestInput): Promise<BotSmokeTestResult>;
  cancelRun(runId?: string): Promise<{ok: boolean; cancelled: boolean}>;
  revokeDevice(): Promise<BotDesktopStatus>;
  bindServerDevice(): Promise<{ok: boolean; deviceId?: string; fingerprintShort?: string; error?: string}>;
  savePolicyWithDevice(patch: Record<string, unknown>): Promise<{ok: boolean; policy?: unknown; status?: number; error?: string}>;
  saveGrantsWithDevice(input: {
    botId: string;
    expectedScopeVersion: number;
    coreGrants: unknown;
  }): Promise<{ok: boolean; bot?: unknown; scopeVersion?: number; status?: number; error?: string}>;
  saveTakeoverWithDevice(input: {
    accountId: string;
    expectedVersion: number;
    takeoverMode: string;
    takeoverBotId?: string | null;
    takeoverPolicy?: unknown;
  }): Promise<{ok: boolean; account?: unknown; status?: number; error?: string}>;
  triggerOwnRun(input: {
    operationId: string;
    kind: 'crm_daily' | 'order_prefill';
    threadId?: string;
    companyId?: string;
    autoSyncUnbound?: boolean;
    automationId?: string;
  }): Promise<{ok: boolean; runId?: string; deduplicated?: boolean; error?: string}>;
  getSchedulerStatus(): Promise<BotDesktopSchedulerStatus>;
  setSchedulerPaused(paused: boolean): Promise<BotDesktopSchedulerStatus>;
  // Orca-aligned Multi-Provider Accounts (7 providers)
  getProviderAccounts(): Promise<BotProviderAccountsState>;
  refreshProviderAccounts(input?: {provider?: BotProviderId}): Promise<BotProviderAccountsState>;
  setAutoSwitchEnabled(enabled: boolean): Promise<BotProviderAccountsState>;
  selectProviderAccount(input: {provider: BotProviderId; accountId: string}): Promise<BotProviderAccountsState>;
  reorderProviderAccounts(input: {provider: BotProviderId; accountIds: string[]}): Promise<BotProviderAccountsState>;
  togglePauseProviderAccount(input: {provider: BotProviderId; accountId: string; paused: boolean}): Promise<BotProviderAccountsState>;
  startProviderCliLogin(input: {provider: BotProviderId; accountId?: string; createNew?: boolean; label?: string}): Promise<BotProviderAccountsState>;
  cancelProviderCliLogin(input?: {provider?: BotProviderId}): Promise<BotProviderAccountsState>;
  installProviderCli(provider: BotProviderId): Promise<BotCliInstallResult>;
  saveProviderApiAccount(input: BotSaveProviderApiAccountInput): Promise<BotProviderAccountsState>;
  removeProviderAccount(input: {provider: BotProviderId; accountId: string}): Promise<BotProviderAccountsState>;
  renameProviderAccount(input: {provider: BotProviderId; accountId: string; label: string}): Promise<BotProviderAccountsState>;
  updateProviderConfig(input: {provider: BotProviderId; site?: 'bigmodel' | 'zai' | 'cn' | 'intl' | 'custom'; baseUrl?: string; defaultModelId?: string}): Promise<BotProviderAccountsState>;
  getPathForFile(file: File): string;
  readChatAttachments(paths: string[]): Promise<{ok: boolean; attachments: BotChatAttachmentInput[]; error?: string}>;
  pickChatAttachments(): Promise<{ok: boolean; attachments: BotChatAttachmentInput[]; error?: string}>;
  // Orca-aligned Codex Provider Accounts
  getCodexAccounts(): Promise<BotCodexAccountsState>;
  refreshCodexAccounts(): Promise<BotCodexAccountsState>;
  startCodexLogin(mode?: BotCodexAccountMode): Promise<BotCodexAccountsState>;
  cancelCodexLogin(): Promise<BotCodexAccountsState>;
  logoutCodexAccount(mode?: BotCodexAccountMode): Promise<BotCodexAccountsState>;
  selectCodexAccountMode(mode: BotCodexAccountMode): Promise<BotCodexAccountsState>;
  openExternalUrl(url: string): Promise<{ok: boolean}>;
  // Orca-aligned Host MCP Discovery & Management
  listMcpServers(): Promise<McpServersState>;
  scanHostMcpServers(): Promise<McpServersState>;
  saveMcpServer(input: McpServerInput): Promise<McpServersState>;
  deleteMcpServer(id: string): Promise<McpServersState>;
  toggleMcpServer(id: string, enabled: boolean): Promise<McpServersState>;
  importHostMcpServer(name: string): Promise<McpServersState>;
  // Interactive Bot Chat
  reconnectCore(input: {botId: string; chatId: string}): Promise<{ok: boolean; error?: string}>;
  startBotChatTurn(input: BotChatTurnRequest): Promise<BotChatTurnResult>;
  cancelBotChatTurn(runId?: string): Promise<{ok: boolean; cancelled: boolean}>;
  runChatSuggest(input: BotChatSuggestInput): Promise<BotChatSuggestResult>;
  cancelChatSuggest(runId?: string): Promise<{ok: boolean; cancelled: boolean}>;
  hasChatSuggestSupport(): boolean;
  onProviderChanged(listener: (provider: BotProviderId, signal: AbortSignal) => Promise<void>): () => void;
  subscribeBotChatEvents(listener: (event: BotChatTurnEvent) => void): () => void;
  subscribeWorkspaceMutated(listener: (event: BotWorkspaceMutatedEvent) => void): () => void;
  // Skills, Persistent Bot Home, Capabilities, Tidy Up & Notifications
  listBotSkills(): Promise<BotSkillsState>;
  scanHostSkills(): Promise<BotSkillsState>;
  getBotHome(input: {botId: string; workspacePath?: string | null}): Promise<BotHomeInfo | null>;
  syncBotHome(input: {
    botId: string;
    soul: string;
    memory: string;
    docRevision: number;
    workspacePath?: string | null;
  }): Promise<BotHomeInfo | null>;
  openBotWorkspace(input: {botId: string; workspacePath?: string | null}): Promise<{ok: boolean; path?: string; error?: string}>;
  pickBotWorkspace(): Promise<{ok: boolean; path?: string | null; error?: string}>;
  importBotHomeDocument(input: {botId: string; kind: 'soul' | 'memory'}): Promise<{ok: boolean; body?: string; error?: string}>;
  getBotCapabilities(input: {
    provider: BotProviderId;
    permissionMode?: BotPermissionMode | null;
    enabledMcpIds?: string[];
    enabledSkillIds?: string[];
    useCoreMcp?: boolean;
    workspacePath?: string | null;
    browserAutomation?: boolean;
    allowChatBrowserReply?: boolean;
    coreGrants?: unknown;
    background?: boolean;
  }): Promise<BotEffectiveCapabilities | null>;
  runBotTidyUpNow(input: {botId: string}): Promise<{ok: boolean; runId?: string; changed?: boolean; summary?: string; error?: string}>;
  sendReplyDraftNow(input: BotSendReplyDraftInput): Promise<BotSendReplyDraftResult>;
  getAutoSendStatus(): Promise<BotAutoSendRuntimeStatus>;
  setAutoSendPaused(paused: boolean): Promise<BotAutoSendRuntimeStatus>;
  onBotNotificationClick(listener: (payload: BotNotificationClickPayload) => void): () => void;
  resetForSessionChange(): void;
  dispose(): void;
}

function makeUnavailableSmokeResult(): BotSmokeTestResult {
  return {
    ok: false,
    runId: '',
    phase: 'failed',
    durationMs: 0,
    timings: {resolveMs: 0, startupMs: 0, totalMs: 0},
    output: null,
    error: WEB_UNAVAILABLE_MESSAGE,
  };
}

function defaultGetWindow(): BotWindowLike | null {
  return typeof window !== 'undefined' ? (window as unknown as BotWindowLike) : null;
}

function safeCallUnsub(unsub: (() => void) | null): void {
  if (!unsub) return;
  try {
    unsub();
  } catch {
    /* ignore cleanup failures from detached bridge */
  }
}

const VALID_CHAT_TURN_CODES = new Set<NonNullable<BotChatTurnResult['code']>>([
  'busy',
  'cancelled',
  'auth',
  'scope_changed',
  'limit',
  'error',
]);

function normalizeBotChatTurnCode(
  rawCode: unknown,
  rawError: unknown,
): NonNullable<BotChatTurnResult['code']> {
  if (isBotBusyMessage(rawError)) return 'busy';
  if (typeof rawCode === 'string' && VALID_CHAT_TURN_CODES.has(rawCode as NonNullable<BotChatTurnResult['code']>)) {
    return rawCode as NonNullable<BotChatTurnResult['code']>;
  }
  const errStr = typeof rawError === 'string' ? rawError : '';
  if (/\bcancell?ed\b|\bAbortError\b|已取消|已停止/i.test(errStr)) {
    return 'cancelled';
  }
  if (/\bscope_changed\b|授权已更新|配置已变更|权限已变更/i.test(errStr)) {
    return 'scope_changed';
  }
  if (/\bauth\b|未登录|登录已失效|密钥无效/i.test(errStr)) {
    return 'auth';
  }
  if (/\blimit\b|次数过多|额度|rate.?limit/i.test(errStr)) {
    return 'limit';
  }
  return 'error';
}

function normalizeBotChatTurnError(
  code: NonNullable<BotChatTurnResult['code']>,
  rawError: unknown,
): string {
  if (code === 'busy') return '上一条还在处理，消息已保留';
  if (code === 'cancelled') return '已停止生成。';
  return readableError(rawError, '本机对话执行失败，请重试。');
}

function normalizeReceipts(
  raw: unknown,
): BotChatTurnResult['receipts'] {
  if (!Array.isArray(raw)) return undefined;
  const list: NonNullable<BotChatTurnResult['receipts']> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.opId === 'string' && typeof rec.tool === 'string' && typeof rec.status === 'string') {
      list.push({opId: rec.opId, tool: rec.tool, status: rec.status});
    }
  }
  return list.length > 0 ? list : undefined;
}

export function createBotDesktopClient(options?: {
  getWindow?: () => BotWindowLike | null | undefined;
  localBridgeProbe?: 'auto' | 'always' | 'never';
  fetcher?: typeof fetch;
}): BotDesktopClient {
  const resolveWindow = options?.getWindow ?? defaultGetWindow;
  const localBridgeProbeMode = options?.localBridgeProbe ?? 'auto';
  const listeners = new Set<() => void>();

  let sessionEpoch = 0;
  let windowBound = false;
  let smokeInFlight = false;
  let localHttpBridge: BotDesktopBridge | null = null;
  let localSession = new AbortController();
  let unsubStatus: (() => void) | null = null;
  let unsubProgress: (() => void) | null = null;
  let unsubScheduler: (() => void) | null = null;
  let unsubCodexAccounts: (() => void) | null = null;
  let unsubProviderAccounts: (() => void) | null = null;
  let unsubCliInstall: (() => void) | null = null;
  let unsubBotChat: (() => void) | null = null;
  let unsubWorkspaceMutated: (() => void) | null = null;
  let unsubNotificationClick: (() => void) | null = null;
  const botChatListeners = new Set<(event: BotChatTurnEvent) => void>();
  const workspaceMutatedListeners = new Set<(event: BotWorkspaceMutatedEvent) => void>();
  const notificationClickListeners = new Set<(payload: BotNotificationClickPayload) => void>();

  const initialBridge = probeBotDesktopBridge(resolveWindow());
  let state: BotDesktopClientState = {
    bridgePresent: initialBridge !== null,
    schedulerSupported: hasWave2SchedulerBridge(initialBridge),
    codexAccountsSupported: hasCodexAccountsBridge(initialBridge),
    providerAccountsSupported: hasProviderAccountsBridge(initialBridge),
    mcpSupported: hasMcpBridge(initialBridge),
    botChatSupported: hasBotChatBridge(initialBridge),
    skillsSupported: hasBotSkillsBridge(initialBridge),
    homeSupported: hasBotHomeBridge(initialBridge),
    initialized: initialBridge === null,
    busyAction: 'none',
    status: idleBotDesktopStatus(0),
    scheduler: idleBotSchedulerStatus(),
    codexAccounts: idleCodexAccountsState(),
    providerAccounts: idleProviderAccountsState(),
    mcpServers: idleMcpServersState(),
    skills: idleBotSkillsState(),
    cliInstallByProvider: {},
    progress: null,
    lastSmokeResult: null,
    error: '',
  };

  function emit(): void {
    for (const listener of [...listeners]) listener();
  }

  const providerListeners = new Set<(provider: BotProviderId, signal: AbortSignal) => Promise<void>>();
  const providerChanges = new Map<BotProviderId, Promise<unknown>>();

  function trackAccountChanges(nextState: BotProviderAccountsState) {
    if (!nextState.available || !state.providerAccounts.available) return;
    for (const next of nextState.providers) {
      const prev = state.providerAccounts.providers.find(p => p.id === next.id);
      if (!prev) continue;
      const removed = prev.accounts.some(a => !next.accounts.some(b => b.id === a.id &&
        (!a.email || !b.email || b.email === a.email)));
      if (!removed && prev.activeAccountId === next.activeAccountId) continue;
      const session = localSession.signal;
      const signal = AbortSignal.any([session, AbortSignal.timeout(8000)]);
      const pending = Promise.all([...providerListeners].map(listener => listener(next.id, signal))).catch(() => {
        if (!session.aborted) setState({error: '账号已更新，旧会话未能解绑，请检查网络后重试。'});
      });
      providerChanges.set(next.id, pending);
    }
  }

  function setState(patch: Partial<BotDesktopClientState>): void {
    if (patch.providerAccounts) trackAccountChanges(patch.providerAccounts);
    state = {...state, ...patch};
    emit();
  }

  function detachBridgeSubscriptions(): void {
    const prevStatus = unsubStatus;
    const prevProgress = unsubProgress;
    const prevScheduler = unsubScheduler;
    const prevCodex = unsubCodexAccounts;
    const prevProviders = unsubProviderAccounts;
    const prevCliInstall = unsubCliInstall;
    const prevBotChat = unsubBotChat;
    const prevWorkspaceMutated = unsubWorkspaceMutated;
    const prevNotif = unsubNotificationClick;
    unsubStatus = null;
    unsubProgress = null;
    unsubScheduler = null;
    unsubCodexAccounts = null;
    unsubProviderAccounts = null;
    unsubCliInstall = null;
    unsubBotChat = null;
    unsubWorkspaceMutated = null;
    unsubNotificationClick = null;
    safeCallUnsub(prevStatus);
    safeCallUnsub(prevProgress);
    safeCallUnsub(prevScheduler);
    safeCallUnsub(prevCodex);
    safeCallUnsub(prevProviders);
    safeCallUnsub(prevCliInstall);
    safeCallUnsub(prevBotChat);
    safeCallUnsub(prevWorkspaceMutated);
    safeCallUnsub(prevNotif);
  }

  function resolveBridge(): BotDesktopBridge | null {
    return probeBotDesktopBridge(resolveWindow()) ?? localHttpBridge;
  }

  function shouldProbeLocalBridge(): boolean {
    if (probeBotDesktopBridge(resolveWindow())) return false;
    if (localBridgeProbeMode === 'never') return false;
    if (localBridgeProbeMode === 'always') return true;
    return isLoopbackBrowserWindow(resolveWindow());
  }

  function triggerLocalBridgeProbe(): void {
    if (!shouldProbeLocalBridge()) return;
    const epoch = sessionEpoch;
    void probeLocalBotBridge(options?.fetcher).then(payload => {
      if (epoch !== sessionEpoch || !payload || probeBotDesktopBridge(resolveWindow())) return;
      const nextBridge = createLocalHttpBotBridge(payload, {fetcher: options?.fetcher, session: localSession.signal});
      localHttpBridge = nextBridge;
      if (
        listeners.size > 0 ||
        botChatListeners.size > 0 ||
        workspaceMutatedListeners.size > 0 ||
        notificationClickListeners.size > 0
      ) {
        attachBridgeSubscriptions();
      }
      setState({
        bridgePresent: true,
        schedulerSupported: hasWave2SchedulerBridge(nextBridge),
        codexAccountsSupported: hasCodexAccountsBridge(nextBridge),
        providerAccountsSupported: hasProviderAccountsBridge(nextBridge),
        mcpSupported: hasMcpBridge(nextBridge),
        botChatSupported: hasBotChatBridge(nextBridge),
        skillsSupported: hasBotSkillsBridge(nextBridge),
        homeSupported: hasBotHomeBridge(nextBridge),
        initialized: true,
        status: payload.desktopStatus ?? {
          ...idleBotDesktopStatus(1),
          available: true,
          cliState: 'ready',
          cliPathVerified: true,
          isolatedHomeReady: true,
          lastCheckedAt: new Date().toISOString(),
        },
        error: '',
      });
      void getProviderAccounts();
    });
  }

  function attachBridgeSubscriptions(): BotDesktopBridge | null {
    const bridge = resolveBridge();
    if (!bridge) {
      detachBridgeSubscriptions();
      return null;
    }
    if (unsubStatus && unsubProgress) return bridge;
    detachBridgeSubscriptions();
    const boundEpoch = sessionEpoch;
    try {
      unsubStatus = bridge.onStatus(next => {
        if (boundEpoch !== sessionEpoch) return;
        if (state.status.generation > 0 && next.generation < state.status.generation) return;
        const identityChanged = statusIdentityChanged(state.status, next);
        setState({
          bridgePresent: true,
          schedulerSupported: hasWave2SchedulerBridge(bridge),
          codexAccountsSupported: hasCodexAccountsBridge(bridge),
          providerAccountsSupported: hasProviderAccountsBridge(bridge),
          mcpSupported: hasMcpBridge(bridge),
          botChatSupported: hasBotChatBridge(bridge),
          skillsSupported: hasBotSkillsBridge(bridge),
          homeSupported: hasBotHomeBridge(bridge),
          initialized: true,
          status: next,
          progress: isBotRunActive(next.activePhase) ? state.progress : null,
          ...(identityChanged ? {lastSmokeResult: null} : {}),
        });
      });
      unsubProgress = bridge.onProgress(event => {
        if (boundEpoch !== sessionEpoch) return;
        if (state.status.generation > 0 && event.generation < state.status.generation) return;
        setState({
          progress: event,
          status: {
            ...state.status,
            activeRunId: event.runId || state.status.activeRunId,
            activePhase: event.phase,
          },
        });
      });
      if (typeof bridge.onSchedulerStatus === 'function') {
        unsubScheduler = bridge.onSchedulerStatus(nextScheduler => {
          if (boundEpoch !== sessionEpoch) return;
          setState({
            schedulerSupported: hasWave2SchedulerBridge(bridge),
            scheduler: nextScheduler,
          });
        });
      }
      if (typeof bridge.onCodexAccounts === 'function') {
        unsubCodexAccounts = bridge.onCodexAccounts(nextCodex => {
          if (boundEpoch !== sessionEpoch) return;
          setState({
            codexAccountsSupported: hasCodexAccountsBridge(bridge),
            codexAccounts: nextCodex,
          });
        });
      }
      if (typeof bridge.onProviderAccounts === 'function') {
        unsubProviderAccounts = bridge.onProviderAccounts(nextProviders => {
          if (boundEpoch !== sessionEpoch) return;
          setState({
            providerAccountsSupported: hasProviderAccountsBridge(bridge),
            providerAccounts: nextProviders,
          });
        });
      }
      if (typeof bridge.onProviderCliInstallProgress === 'function') {
        unsubCliInstall = bridge.onProviderCliInstallProgress(event => {
          if (boundEpoch !== sessionEpoch) return;
          setState({
            cliInstallByProvider: {
              ...state.cliInstallByProvider,
              [event.provider]: event as BotCliInstallProgressEvent,
            },
          });
        });
      }
      if (typeof bridge.onBotChatEvent === 'function') {
        unsubBotChat = bridge.onBotChatEvent(event => {
          if (boundEpoch !== sessionEpoch) return;
          for (const listener of [...botChatListeners]) listener(event);
        });
      }
      if (typeof bridge.onWorkspaceMutated === 'function') {
        unsubWorkspaceMutated = bridge.onWorkspaceMutated(event => {
          if (boundEpoch !== sessionEpoch) return;
          for (const listener of [...workspaceMutatedListeners]) listener(event);
        });
      }
      if (typeof bridge.onBotNotificationClick === 'function') {
        unsubNotificationClick = bridge.onBotNotificationClick(payload => {
          if (boundEpoch !== sessionEpoch) return;
          for (const listener of [...notificationClickListeners]) listener(payload);
        });
      }
    } catch {
      detachBridgeSubscriptions();
      return null;
    }
    return bridge;
  }

  const onSessionReset = () => {
    resetForSessionChange();
  };

  function attachWindowListeners(): void {
    if (windowBound) return;
    const win = resolveWindow();
    if (!win?.addEventListener) return;
    for (const eventName of BOT_SESSION_RESET_EVENTS) {
      win.addEventListener(eventName, onSessionReset);
    }
    windowBound = true;
  }

  function detachWindowListeners(): void {
    if (!windowBound) return;
    const win = resolveWindow();
    if (win?.removeEventListener) {
      for (const eventName of BOT_SESSION_RESET_EVENTS) {
        win.removeEventListener(eventName, onSessionReset);
      }
    }
    windowBound = false;
  }

  function resetForSessionChange(): void {
    sessionEpoch += 1;
    smokeInFlight = false;
    providerChanges.clear();
    localSession.abort();
    localSession = new AbortController();
    localHttpBridge = null;
    detachBridgeSubscriptions();
    const bridge = probeBotDesktopBridge(resolveWindow());
    const hasBridge = bridge !== null;
    state = {
      bridgePresent: hasBridge,
      schedulerSupported: hasWave2SchedulerBridge(bridge),
      codexAccountsSupported: hasCodexAccountsBridge(bridge),
      providerAccountsSupported: hasProviderAccountsBridge(bridge),
      mcpSupported: hasMcpBridge(bridge),
      botChatSupported: hasBotChatBridge(bridge),
      skillsSupported: hasBotSkillsBridge(bridge),
      homeSupported: hasBotHomeBridge(bridge),
      initialized: !hasBridge,
      busyAction: 'none',
      status: idleBotDesktopStatus(0),
      scheduler: idleBotSchedulerStatus(),
      codexAccounts: idleCodexAccountsState(),
      providerAccounts: idleProviderAccountsState(),
      mcpServers: idleMcpServersState(),
      skills: idleBotSkillsState(),
      cliInstallByProvider: {},
      progress: null,
      lastSmokeResult: null,
      error: '',
    };
    emit();
    triggerLocalBridgeProbe();
  }

  function ensureBridge(): BotDesktopBridge | null {
    const bridge = resolveBridge();
    if (!bridge) {
      detachBridgeSubscriptions();
      if (
        state.bridgePresent ||
        !state.initialized ||
        state.status.available ||
        state.scheduler.available ||
        state.codexAccounts.available ||
        state.providerAccounts.available ||
        state.mcpServers.available ||
        state.skills.available
      ) {
        setState({
          bridgePresent: false,
          schedulerSupported: false,
          codexAccountsSupported: false,
          providerAccountsSupported: false,
          mcpSupported: false,
          botChatSupported: false,
          skillsSupported: false,
          homeSupported: false,
          initialized: true,
          busyAction: 'none',
          status: idleBotDesktopStatus(0),
          scheduler: idleBotSchedulerStatus(),
          codexAccounts: idleCodexAccountsState(),
          providerAccounts: idleProviderAccountsState(),
          mcpServers: idleMcpServersState(),
          skills: idleBotSkillsState(),
          progress: null,
          error: '',
        });
      }
      return null;
    }
    if (
      listeners.size > 0 ||
      botChatListeners.size > 0 ||
      workspaceMutatedListeners.size > 0 ||
      notificationClickListeners.size > 0
    ) attachBridgeSubscriptions();
    return bridge;
  }

  async function refreshStatus(): Promise<BotDesktopStatus> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return idleBotDesktopStatus(0);
    const shouldMarkRefresh = state.busyAction === 'none' && state.initialized && !state.status.available;
    if (shouldMarkRefresh) setState({busyAction: 'refresh', error: ''});
    try {
      const next = await bridge.getStatus();
      if (epoch !== sessionEpoch) return idleBotDesktopStatus(0);
      const identityChanged = statusIdentityChanged(state.status, next);
      setState({
        bridgePresent: true,
        schedulerSupported: hasWave2SchedulerBridge(bridge),
        initialized: true,
        busyAction: state.busyAction === 'refresh' ? 'none' : state.busyAction,
        status: next,
        progress: isBotRunActive(next.activePhase) ? state.progress : null,
        ...(identityChanged ? {lastSmokeResult: null} : {}),
        error: '',
      });
      return next;
    } catch (err) {
      if (epoch !== sessionEpoch) return idleBotDesktopStatus(0);
      const fallback = idleBotDesktopStatus(state.status.generation);
      setState({
        bridgePresent: true,
        initialized: true,
        busyAction: state.busyAction === 'refresh' ? 'none' : state.busyAction,
        status: fallback,
        progress: null,
        lastSmokeResult: null,
        error: readableError(err instanceof Error ? err.message : '', '暂时无法读取本机智能体状态，请稍后重试。'),
      });
      return fallback;
    }
  }

  async function checkCli(): Promise<BotDesktopStatus> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return idleBotDesktopStatus(0);
    setState({busyAction: 'check', error: ''});
    try {
      const next = await bridge.checkCli();
      if (epoch !== sessionEpoch) return idleBotDesktopStatus(0);
      setState({
        bridgePresent: true,
        initialized: true,
        busyAction: 'none',
        status: next,
        error: '',
      });
      return next;
    } catch (err) {
      if (epoch !== sessionEpoch) return idleBotDesktopStatus(0);
      setState({
        busyAction: 'none',
        error: readableError(err instanceof Error ? err.message : '', '未能完成本机环境检查，请稍后重试。'),
      });
      return state.status;
    }
  }

  async function setDefaultEffort(effort: BotReasoningEffort): Promise<BotDesktopStatus> {
    const normalized = normalizeBotEffort(effort);
    if (!normalized) return state.status;
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return idleBotDesktopStatus(0);
    setState({busyAction: 'effort', error: ''});
    try {
      const next = await bridge.setDefaultEffort(normalized);
      if (epoch !== sessionEpoch) return idleBotDesktopStatus(0);
      setState({
        bridgePresent: true,
        initialized: true,
        busyAction: 'none',
        status: next,
        error: '',
      });
      return next;
    } catch (err) {
      if (epoch !== sessionEpoch) return idleBotDesktopStatus(0);
      setState({
        busyAction: 'none',
        error: readableError(err instanceof Error ? err.message : '', '未能保存默认推理档位，请重试。'),
      });
      return state.status;
    }
  }

  async function startSmokeTest(input?: BotSmokeTestInput): Promise<BotSmokeTestResult> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return makeUnavailableSmokeResult();
    smokeInFlight = true;
    setState({
      busyAction: 'smoke',
      error: '',
      lastSmokeResult: null,
      progress: {
        generation: state.status.generation,
        runId: '',
        phase: 'starting',
        message: '正在启动隔离自检…',
        updatedAt: new Date().toISOString(),
      },
    });
    try {
      const result = await bridge.startSmokeTest(input);
      if (epoch !== sessionEpoch) return result;
      smokeInFlight = false;
      setState({
        busyAction: 'none',
        lastSmokeResult: result,
        progress: null,
        status: {
          ...state.status,
          activeRunId: null,
          activePhase: result.phase,
        },
        error: result.ok || result.phase === 'cancelled'
          ? ''
          : readableError(result.error, '本机自检未通过，请重试。'),
      });
      return result;
    } catch (err) {
      if (epoch !== sessionEpoch) return makeUnavailableSmokeResult();
      smokeInFlight = false;
      const message = readableError(err instanceof Error ? err.message : '', '本机自检未能完成，请重试。');
      const failed: BotSmokeTestResult = {
        ok: false,
        runId: '',
        phase: 'failed',
        durationMs: 0,
        timings: {resolveMs: 0, startupMs: 0, totalMs: 0},
        output: null,
        error: message,
      };
      setState({
        busyAction: 'none',
        progress: null,
        lastSmokeResult: failed,
        status: {
          ...state.status,
          activeRunId: null,
          activePhase: 'failed',
        },
        error: message,
      });
      return failed;
    }
  }

  async function cancelRun(runId?: string): Promise<{ok: boolean; cancelled: boolean}> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, cancelled: false};
    const targetRunId = runId || state.status.activeRunId || state.progress?.runId || undefined;
    setState({busyAction: 'cancel'});
    try {
      const res = await bridge.cancelRun(targetRunId);
      if (epoch !== sessionEpoch) return {ok: false, cancelled: false};
      setState({
        busyAction: smokeInFlight ? 'smoke' : 'none',
        progress: res.cancelled ? null : state.progress,
      });
      return res;
    } catch {
      if (epoch !== sessionEpoch) return {ok: false, cancelled: false};
      setState({busyAction: smokeInFlight ? 'smoke' : 'none'});
      return {ok: false, cancelled: false};
    }
  }

  async function revokeDevice(): Promise<BotDesktopStatus> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return idleBotDesktopStatus(0);
    setState({busyAction: 'revoke', error: ''});
    try {
      const next = await bridge.revokeDevice();
      if (epoch !== sessionEpoch) return idleBotDesktopStatus(0);
      setState({
        bridgePresent: true,
        schedulerSupported: hasWave2SchedulerBridge(bridge),
        initialized: true,
        busyAction: 'none',
        status: next,
        scheduler: next.deviceBound ? state.scheduler : idleBotSchedulerStatus(),
        progress: null,
        lastSmokeResult: null,
        error: '',
      });
      return next;
    } catch (err) {
      if (epoch !== sessionEpoch) return idleBotDesktopStatus(0);
      setState({
        busyAction: 'none',
        error: readableError(err instanceof Error ? err.message : '', '未能解除本机绑定，请重试。'),
      });
      return state.status;
    }
  }

  async function bindServerDevice(): Promise<{ok: boolean; deviceId?: string; fingerprintShort?: string; error?: string}> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.bindServerDevice !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    setState({busyAction: 'bind', error: ''});
    try {
      const res = await bridge.bindServerDevice();
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      setState({
        busyAction: 'none',
        error: res.ok ? '' : readableError(res.error, '未能完成当前电脑绑定，请重试。'),
      });
      if (res.ok) {
        void getSchedulerStatus();
      }
      return res.ok ? res : {...res, error: readableError(res.error, '未能完成当前电脑绑定，请重试。')};
    } catch (err) {
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      const message = readableError(err instanceof Error ? err.message : '', '未能完成当前电脑绑定，请重试。');
      setState({busyAction: 'none', error: message});
      return {ok: false, error: message};
    }
  }

  async function savePolicyWithDevice(
    patch: Record<string, unknown>,
  ): Promise<{ok: boolean; policy?: unknown; status?: number; error?: string}> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.savePolicyWithDevice !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    setState({busyAction: 'policy', error: ''});
    try {
      const res = await bridge.savePolicyWithDevice(patch);
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      setState({
        busyAction: 'none',
        error: res.ok ? '' : readableError(res.error, '未能保存定时整理设置，请重试。'),
      });
      return res.ok ? res : {...res, error: readableError(res.error, '未能保存定时整理设置，请重试。')};
    } catch (err) {
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      const message = readableError(err instanceof Error ? err.message : '', '未能保存定时整理设置，请重试。');
      setState({busyAction: 'none', error: message});
      return {ok: false, error: message};
    }
  }

  async function saveGrantsWithDevice(input: {
    botId: string;
    expectedScopeVersion: number;
    coreGrants: unknown;
  }): Promise<{ok: boolean; bot?: unknown; scopeVersion?: number; status?: number; error?: string}> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.saveGrantsWithDevice !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    setState({busyAction: 'policy', error: ''});
    try {
      const res = await bridge.saveGrantsWithDevice(input);
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      setState({
        busyAction: 'none',
        error: res.ok ? '' : readableError(res.error, '未能保存中台数据授权，请重试。'),
      });
      return res.ok ? res : {...res, error: readableError(res.error, '未能保存中台数据授权，请重试。')};
    } catch (err) {
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      const message = readableError(err instanceof Error ? err.message : '', '未能保存中台数据授权，请重试。');
      setState({busyAction: 'none', error: message});
      return {ok: false, error: message};
    }
  }

  async function saveTakeoverWithDevice(input: {
    accountId: string;
    expectedVersion: number;
    takeoverMode: string;
    takeoverBotId?: string | null;
    takeoverPolicy?: unknown;
  }): Promise<{ok: boolean; account?: unknown; status?: number; error?: string}> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.saveTakeoverWithDevice !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    setState({busyAction: 'policy', error: ''});
    try {
      const res = await bridge.saveTakeoverWithDevice(input);
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      setState({
        busyAction: 'none',
        error: res.ok ? '' : readableError(res.error, '未能保存未回复接管设置，请重试。'),
      });
      return res.ok ? res : {...res, error: readableError(res.error, '未能保存未回复接管设置，请重试。')};
    } catch (err) {
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      const message = readableError(err instanceof Error ? err.message : '', '未能保存未回复接管设置，请重试。');
      setState({busyAction: 'none', error: message});
      return {ok: false, error: message};
    }
  }

  async function triggerOwnRun(input: {
    operationId: string;
    kind: 'crm_daily' | 'order_prefill';
    threadId?: string;
    companyId?: string;
    autoSyncUnbound?: boolean;
    automationId?: string;
  }): Promise<{ok: boolean; runId?: string; deduplicated?: boolean; error?: string}> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.triggerOwnRun !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    const fallbackError = input.kind === 'order_prefill'
      ? '未能启动单证预填，请稍后重试。'
      : '未能启动本机整理，请稍后重试。';
    setState({busyAction: 'trigger', error: ''});
    try {
      const res = await bridge.triggerOwnRun(input);
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      setState({
        busyAction: 'none',
        error: res.ok ? '' : readableError(res.error, fallbackError),
      });
      return res.ok ? res : {...res, error: readableError(res.error, fallbackError)};
    } catch (err) {
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      const message = readableError(err instanceof Error ? err.message : '', fallbackError);
      setState({busyAction: 'none', error: message});
      return {ok: false, error: message};
    }
  }

  async function getSchedulerStatus(): Promise<BotDesktopSchedulerStatus> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge || typeof bridge.getSchedulerStatus !== 'function') {
      const fallback = idleBotSchedulerStatus();
      if (state.scheduler.available || state.scheduler.serverBound) {
        setState({scheduler: fallback, schedulerSupported: false});
      }
      return fallback;
    }
    try {
      const next = await bridge.getSchedulerStatus();
      if (epoch !== sessionEpoch) return idleBotSchedulerStatus();
      setState({
        schedulerSupported: hasWave2SchedulerBridge(bridge),
        scheduler: next,
      });
      return next;
    } catch {
      if (epoch !== sessionEpoch) return idleBotSchedulerStatus();
      const fallback = idleBotSchedulerStatus();
      setState({scheduler: fallback});
      return fallback;
    }
  }

  async function setSchedulerPaused(paused: boolean): Promise<BotDesktopSchedulerStatus> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge || typeof bridge.setSchedulerPaused !== 'function') {
      return idleBotSchedulerStatus();
    }
    setState({busyAction: 'pause', error: ''});
    try {
      const next = await bridge.setSchedulerPaused(paused);
      if (epoch !== sessionEpoch) return idleBotSchedulerStatus();
      setState({
        busyAction: 'none',
        schedulerSupported: hasWave2SchedulerBridge(bridge),
        scheduler: next,
        error: '',
      });
      return next;
    } catch (err) {
      if (epoch !== sessionEpoch) return idleBotSchedulerStatus();
      setState({
        busyAction: 'none',
        error: readableError(err instanceof Error ? err.message : '', '未能切换本机队列状态，请重试。'),
      });
      return state.scheduler;
    }
  }

  async function runProviderAccountsCall(
    invoke: (bridge: BotDesktopBridge) => Promise<BotProviderAccountsState>,
    fallbackError: string,
    markBusy = true,
  ): Promise<BotProviderAccountsState> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge || !hasProviderAccountsBridge(bridge)) {
      const idle = idleProviderAccountsState();
      if (state.providerAccounts.available || state.providerAccountsSupported) {
        setState({providerAccounts: idle, providerAccountsSupported: false});
      }
      return idle;
    }
    if (markBusy) setState({busyAction: 'provider_accounts', error: ''});
    try {
      const next = await invoke(bridge);
      if (epoch !== sessionEpoch) return idleProviderAccountsState();
      setState({
        bridgePresent: true,
        providerAccountsSupported: true,
        busyAction: state.busyAction === 'provider_accounts' ? 'none' : state.busyAction,
        providerAccounts: next,
        error: '',
      });
      await Promise.all(providerChanges.values());
      return epoch === sessionEpoch ? next : idleProviderAccountsState();
    } catch (err) {
      if (epoch !== sessionEpoch) return idleProviderAccountsState();
      const message = readableError(err instanceof Error ? err.message : '', fallbackError);
      const next = {...state.providerAccounts, error: message};
      setState({
        busyAction: state.busyAction === 'provider_accounts' ? 'none' : state.busyAction,
        providerAccounts: next,
      });
      return next;
    }
  }

  const getProviderAccounts = () =>
    runProviderAccountsCall(b => b.getProviderAccounts!(), '暂时无法读取 AI 提供商账号状态，请重试。', false);

  const refreshProviderAccounts = (input?: {provider?: BotProviderId}) =>
    runProviderAccountsCall(b => b.refreshProviderAccounts!(input), '未能刷新提供商账号与用量，请重试。', true);

  const setAutoSwitchEnabled = (enabled: boolean) =>
    runProviderAccountsCall(
      b => typeof b.setAutoSwitchEnabled === 'function'
        ? b.setAutoSwitchEnabled(enabled)
        : Promise.resolve({...state.providerAccounts, autoSwitchEnabled: enabled}),
      '未能保存自动切换设置，请重试。',
      false,
    );

  const selectProviderAccount = (input: {provider: BotProviderId; accountId: string}) =>
    runProviderAccountsCall(b => b.selectProviderAccount!(input), '未能切换当前账号，请重试。', true);

  const reorderProviderAccounts = (input: {provider: BotProviderId; accountIds: string[]}) =>
    runProviderAccountsCall(
      b => typeof b.reorderProviderAccounts === 'function'
        ? b.reorderProviderAccounts(input)
        : Promise.resolve(state.providerAccounts),
      '未能保存账户优先级顺序，请重试。',
      false,
    );

  const togglePauseProviderAccount = (input: {provider: BotProviderId; accountId: string; paused: boolean}) =>
    runProviderAccountsCall(
      b => typeof b.togglePauseProviderAccount === 'function'
        ? b.togglePauseProviderAccount(input)
        : Promise.resolve(state.providerAccounts),
      '未能更新账户暂停状态，请重试。',
      false,
    );

  const startProviderCliLogin = (input: {provider: BotProviderId; accountId?: string; createNew?: boolean; label?: string}) =>
    runProviderAccountsCall(
      b => typeof b.startProviderCliLogin === 'function'
        ? b.startProviderCliLogin(input)
        : Promise.reject(new Error(LEGACY_SHELL_UNAVAILABLE_MESSAGE)),
      '未能发起浏览器登录，请重试。',
      true,
    );

  const cancelProviderCliLogin = (input?: {provider?: BotProviderId}) =>
    runProviderAccountsCall(
      b => typeof b.cancelProviderCliLogin === 'function'
        ? b.cancelProviderCliLogin(input)
        : Promise.resolve(state.providerAccounts),
      '未能取消当前登录，请重试。',
      false,
    );

  const installProviderCli = async (provider: BotProviderId): Promise<BotCliInstallResult> => {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) {
      return {ok: false, code: 'unsupported_provider', provider, message: WEB_UNAVAILABLE_MESSAGE};
    }
    if (typeof bridge.installProviderCli !== 'function') {
      return {ok: false, code: 'unsupported_provider', provider, message: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    setState({
      cliInstallByProvider: {
        ...state.cliInstallByProvider,
        [provider]: {provider, phase: 'installing', message: '正在准备安装…', updatedAt: new Date().toISOString()},
      },
    });
    try {
      const res = (await bridge.installProviderCli({provider})) as BotCliInstallResult;
      if (epoch !== sessionEpoch) return res;
      const phase: BotCliInstallProgressEvent['phase'] = res.ok
        ? 'done'
        : res.code === 'npm_missing'
          ? 'npm_missing'
          : res.code === 'guide_only'
            ? 'guide'
            : res.code === 'cancelled'
              ? 'cancelled'
              : 'error';
      setState({
        cliInstallByProvider: {
          ...state.cliInstallByProvider,
          [provider]: {
            provider,
            phase,
            message: res.message,
            ...(res.guideUrl ? {guideUrl: res.guideUrl} : {}),
            updatedAt: new Date().toISOString(),
          },
        },
      });
      if (res.ok) void getProviderAccounts();
      return res;
    } catch (err) {
      const message = readableError(err instanceof Error ? err.message : '', '安装 CLI 失败，请重试。');
      if (epoch === sessionEpoch) {
        setState({
          cliInstallByProvider: {
            ...state.cliInstallByProvider,
            [provider]: {provider, phase: 'error', message, updatedAt: new Date().toISOString()},
          },
        });
      }
      return {ok: false, code: 'install_failed', provider, message};
    }
  };

  const saveProviderApiAccount = async (input: BotSaveProviderApiAccountInput) => {
    const saved = await runProviderAccountsCall(
      b => typeof b.saveProviderApiAccount === 'function'
        ? b.saveProviderApiAccount(input)
        : Promise.reject(new Error(LEGACY_SHELL_UNAVAILABLE_MESSAGE)),
      '未能保存 API 账户，请检查密钥与参数后重试。',
      true,
    );
    if (saved.available && !saved.error) void refreshProviderAccounts({provider: input.provider});
    return saved;
  };

  const removeProviderAccount = (input: {provider: BotProviderId; accountId: string}) =>
    runProviderAccountsCall(
      b => typeof b.removeProviderAccount === 'function'
        ? b.removeProviderAccount(input)
        : Promise.reject(new Error(LEGACY_SHELL_UNAVAILABLE_MESSAGE)),
      '未能移除该账户，请重试。',
      true,
    );

  const renameProviderAccount = (input: {provider: BotProviderId; accountId: string; label: string}) =>
    runProviderAccountsCall(
      b => typeof b.renameProviderAccount === 'function'
        ? b.renameProviderAccount(input)
        : Promise.resolve(state.providerAccounts),
      '未能重命名该账户，请重试。',
      false,
    );

  const updateProviderConfig = (input: {
    provider: BotProviderId;
    site?: 'bigmodel' | 'zai' | 'cn' | 'intl' | 'custom';
    baseUrl?: string;
    defaultModelId?: string;
  }) =>
    runProviderAccountsCall(
      b => typeof b.updateProviderConfig === 'function'
        ? b.updateProviderConfig(input)
        : Promise.resolve(state.providerAccounts),
      '未能保存提供商配置，请重试。',
      false,
    );

  function getPathForFile(file: File): string {
    try {
      const bridge = ensureBridge();
      return bridge?.readChatAttachments ? bridge.getPathForFile?.(file) ?? '' : '';
    } catch {
      return '';
    }
  }

  async function readChatAttachments(paths: string[]) {
    const bridge = ensureBridge();
    if (!bridge?.readChatAttachments) {
      return {ok: false, attachments: [], error: bridge ? LEGACY_SHELL_UNAVAILABLE_MESSAGE : WEB_UNAVAILABLE_MESSAGE};
    }
    try {
      return await bridge.readChatAttachments(paths);
    } catch {
      return {ok: false, attachments: [], error: '附件读取失败，请重新拖入文件。'};
    }
  }

  async function pickChatAttachments(): Promise<{ok: boolean; attachments: BotChatAttachmentInput[]; error?: string}> {
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, attachments: [], error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.pickChatAttachments !== 'function') {
      return {ok: false, attachments: [], error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    try {
      return await bridge.pickChatAttachments();
    } catch (err) {
      return {
        ok: false,
        attachments: [],
        error: readableError(err instanceof Error ? err.message : '', '未能读取所选文件，请重试。'),
      };
    }
  }

  async function runCodexAccountsCall(
    invoke: (bridge: BotDesktopBridge) => Promise<BotCodexAccountsState>,
    fallbackError: string,
    markBusy = true,
  ): Promise<BotCodexAccountsState> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge || !hasCodexAccountsBridge(bridge)) {
      const idle = idleCodexAccountsState();
      if (state.codexAccounts.available || state.codexAccountsSupported) {
        setState({codexAccounts: idle, codexAccountsSupported: false});
      }
      return idle;
    }
    if (markBusy) setState({busyAction: 'codex_accounts', error: ''});
    try {
      const next = await invoke(bridge);
      if (epoch !== sessionEpoch) return idleCodexAccountsState();
      setState({
        bridgePresent: true,
        codexAccountsSupported: true,
        busyAction: state.busyAction === 'codex_accounts' ? 'none' : state.busyAction,
        codexAccounts: next,
        error: '',
      });
      return next;
    } catch (err) {
      if (epoch !== sessionEpoch) return idleCodexAccountsState();
      const message = readableError(err instanceof Error ? err.message : '', fallbackError);
      const next = {...state.codexAccounts, error: message};
      setState({
        busyAction: state.busyAction === 'codex_accounts' ? 'none' : state.busyAction,
        codexAccounts: next,
      });
      return next;
    }
  }

  const getCodexAccounts = () =>
    runCodexAccountsCall(b => b.getCodexAccounts!(), '暂时无法读取 Codex 账号状态，请重试。', false);

  const refreshCodexAccounts = () =>
    runCodexAccountsCall(b => b.refreshCodexAccounts!(), '未能刷新 Codex 账号状态，请重试。', true);

  const startCodexLogin = (mode?: BotCodexAccountMode) =>
    runCodexAccountsCall(b => b.startCodexLogin!(mode ? {mode} : undefined), '未能发起 Codex 登录，请重试。', true);

  const cancelCodexLogin = () =>
    runCodexAccountsCall(b => b.cancelCodexLogin!(), '未能取消当前登录，请重试。', false);

  const logoutCodexAccount = (mode?: BotCodexAccountMode) =>
    runCodexAccountsCall(b => b.logoutCodexAccount!(mode ? {mode} : undefined), '未能退出该账号，请重试。', true);

  const selectCodexAccountMode = (mode: BotCodexAccountMode) =>
    runCodexAccountsCall(b => b.selectCodexAccountMode!(mode), '未能切换当前 Codex 账号，请重试。', true);

  async function openExternalUrl(url: string): Promise<{ok: boolean}> {
    const bridge = ensureBridge();
    if (bridge && typeof bridge.openExternalUrl === 'function') {
      return bridge.openExternalUrl(url);
    }
    if (typeof window !== 'undefined' && /^https?:\/\//i.test(url)) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return {ok: true};
    }
    return {ok: false};
  }

  async function runMcpCall(
    invoke: (bridge: BotDesktopBridge) => Promise<McpServersState>,
    fallbackError: string,
    markBusy = true,
  ): Promise<McpServersState> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge || !hasMcpBridge(bridge)) {
      const idle = idleMcpServersState();
      if (state.mcpServers.available || state.mcpSupported) {
        setState({mcpServers: idle, mcpSupported: false});
      }
      return idle;
    }
    if (markBusy) setState({busyAction: 'mcp', error: ''});
    try {
      const next = await invoke(bridge);
      if (epoch !== sessionEpoch) return idleMcpServersState();
      setState({
        bridgePresent: true,
        mcpSupported: true,
        busyAction: state.busyAction === 'mcp' ? 'none' : state.busyAction,
        mcpServers: next,
        error: '',
      });
      return next;
    } catch (err) {
      if (epoch !== sessionEpoch) return idleMcpServersState();
      const message = readableError(err instanceof Error ? err.message : '', fallbackError);
      const next = {...state.mcpServers, error: message};
      setState({
        busyAction: state.busyAction === 'mcp' ? 'none' : state.busyAction,
        mcpServers: next,
      });
      return next;
    }
  }

  const listMcpServers = () =>
    runMcpCall(b => b.listMcpServers!(), '暂时无法读取 MCP 服务器列表，请重试。', false);

  const scanHostMcpServers = () =>
    runMcpCall(b => b.scanHostMcpServers!(), '未能扫描本机 MCP 配置，请重试。', true);

  const saveMcpServer = (input: McpServerInput) =>
    runMcpCall(b => b.saveMcpServer!(input), '未能保存 MCP 服务器设置，请重试。', true);

  const deleteMcpServer = (id: string) =>
    runMcpCall(b => b.deleteMcpServer!(id), '未能删除该 MCP 服务器，请重试。', true);

  const toggleMcpServer = (id: string, enabled: boolean) =>
    runMcpCall(b => b.toggleMcpServer!({id, enabled}), '未能切换 MCP 服务器状态，请重试。', false);

  const importHostMcpServer = (name: string) =>
    runMcpCall(b => b.importHostMcpServer!(name), '未能导入该 MCP 服务器，请重试。', true);

  async function reconnectCore(input: {botId: string; chatId: string}) {
    const bridge = ensureBridge();
    if (!bridge?.reconnectCore) return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    try {
      const result = await bridge.reconnectCore(input);
      await refreshStatus();
      return result;
    } catch {
      return {ok: false, error: '未能连接，请检查网络和设备授权后重试。'};
    }
  }

  async function startBotChatTurn(input: BotChatTurnRequest): Promise<BotChatTurnResult> {
    const bridge = ensureBridge();
    if (!bridge) {
      return {ok: false, runId: '', chatId: input.chatId, codexThreadId: input.codexThreadId ?? null, text: '', code: 'error', error: WEB_UNAVAILABLE_MESSAGE};
    }
    if (typeof bridge.startBotChatTurn !== 'function') {
      return {ok: false, runId: '', chatId: input.chatId, codexThreadId: input.codexThreadId ?? null, text: '', code: 'error', error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    const epoch = sessionEpoch;
    const expired = (): BotChatTurnResult => ({ok: false, runId: '', chatId: input.chatId, codexThreadId: null,
      text: '', code: 'cancelled', error: '登录状态已变更，请重试。'});
    try {
      const provider = input.provider ?? 'codex';
      const binding = providerChanges.get(provider);
      if (bridge === localHttpBridge && input.attachments?.some(item => item.dataUrl)) {
        return {ok: false, runId: '', chatId: input.chatId, codexThreadId: input.codexThreadId ?? null,
          text: '', code: 'error', error: '浏览器暂不支持读图，请在桌面端重新发送图片。'};
      }
      const raw = await bridge.startBotChatTurn(input);
      if (epoch !== sessionEpoch) return expired();
      const receipts = normalizeReceipts(raw?.receipts);
      if (raw && raw.ok) {
        return {
          ...raw,
          codexThreadId: providerChanges.get(provider) === binding ? raw.codexThreadId : null,
          ...(receipts ? {receipts} : {}),
        };
      }
      const code = normalizeBotChatTurnCode(raw?.code, raw?.error);
      return {
        ok: false,
        runId: raw?.runId ?? '',
        chatId: raw?.chatId ?? input.chatId,
        provider: raw?.provider,
        accountId: raw?.accountId,
        codexThreadId: null,
        text: raw?.text ?? '',
        code,
        retryable: typeof raw?.retryable === 'boolean' ? raw.retryable : code === 'busy',
        ...(receipts ? {receipts} : {}),
        switchedAccountNotice: raw?.switchedAccountNotice,
        usage: raw?.usage,
        error: normalizeBotChatTurnError(code, raw?.error),
      };
    } catch (err) {
      if (epoch !== sessionEpoch) return expired();
      const errObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
      const rawMessage = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
      const code = normalizeBotChatTurnCode(errObj?.code, rawMessage);
      const receipts = normalizeReceipts(errObj?.receipts);
      return {
        ok: false,
        runId: '',
        chatId: input.chatId,
        codexThreadId: null,
        text: '',
        code,
        retryable: code === 'busy',
        ...(receipts ? {receipts} : {}),
        error: normalizeBotChatTurnError(code, rawMessage),
      };
    }
  }

  async function cancelBotChatTurn(runId?: string): Promise<{ok: boolean; cancelled: boolean}> {
    const bridge = ensureBridge();
    if (!bridge || typeof bridge.cancelBotChatTurn !== 'function') {
      return {ok: false, cancelled: false};
    }
    try {
      return await bridge.cancelBotChatTurn(runId);
    } catch {
      return {ok: false, cancelled: false};
    }
  }

  function subscribeBotChatEvents(listener: (event: BotChatTurnEvent) => void): () => void {
    botChatListeners.add(listener);
    if (botChatListeners.size === 1) {
      attachWindowListeners();
      attachBridgeSubscriptions();
    }
    return () => {
      botChatListeners.delete(listener);
      if (
        listeners.size === 0 &&
        botChatListeners.size === 0 &&
        workspaceMutatedListeners.size === 0 &&
        notificationClickListeners.size === 0
      ) {
        detachBridgeSubscriptions();
      }
    };
  }

  function subscribeWorkspaceMutated(listener: (event: BotWorkspaceMutatedEvent) => void): () => void {
    workspaceMutatedListeners.add(listener);
    if (workspaceMutatedListeners.size === 1) {
      attachWindowListeners();
      attachBridgeSubscriptions();
    }
    return () => {
      workspaceMutatedListeners.delete(listener);
      if (
        listeners.size === 0 &&
        botChatListeners.size === 0 &&
        workspaceMutatedListeners.size === 0 &&
        notificationClickListeners.size === 0
      ) {
        detachBridgeSubscriptions();
      }
    };
  }

  async function runSkillsCall(
    invoke: (bridge: BotDesktopBridge) => Promise<BotSkillsState>,
    fallbackError: string,
    markBusy = true,
  ): Promise<BotSkillsState> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge || !hasBotSkillsBridge(bridge)) {
      const idle = idleBotSkillsState();
      if (state.skills.available || state.skillsSupported) {
        setState({skills: idle, skillsSupported: false});
      }
      return idle;
    }
    if (markBusy) setState({busyAction: 'skills', error: ''});
    try {
      const next = await invoke(bridge);
      if (epoch !== sessionEpoch) return idleBotSkillsState();
      setState({
        bridgePresent: true,
        skillsSupported: true,
        busyAction: state.busyAction === 'skills' ? 'none' : state.busyAction,
        skills: next,
        error: '',
      });
      return next;
    } catch (err) {
      if (epoch !== sessionEpoch) return idleBotSkillsState();
      const message = readableError(err instanceof Error ? err.message : '', fallbackError);
      const next = {...state.skills, error: message};
      setState({
        busyAction: state.busyAction === 'skills' ? 'none' : state.busyAction,
        skills: next,
      });
      return next;
    }
  }

  const listBotSkills = () =>
    runSkillsCall(b => b.listBotSkills!(), '暂时无法读取技能列表，请重试。', false);

  const scanHostSkills = () =>
    runSkillsCall(
      b => (typeof b.scanHostSkills === 'function' ? b.scanHostSkills() : b.listBotSkills!()),
      '未能扫描本机技能，请重试。',
      true,
    );

  async function getBotHome(input: {botId: string; workspacePath?: string | null}): Promise<BotHomeInfo | null> {
    const bridge = ensureBridge();
    if (!bridge || typeof bridge.getBotHome !== 'function') return null;
    try {
      return await bridge.getBotHome(input);
    } catch {
      return null;
    }
  }

  async function syncBotHome(input: {
    botId: string;
    soul: string;
    memory: string;
    docRevision: number;
    workspacePath?: string | null;
  }): Promise<BotHomeInfo | null> {
    const bridge = ensureBridge();
    if (!bridge || typeof bridge.syncBotHome !== 'function') return null;
    try {
      return await bridge.syncBotHome(input);
    } catch {
      return null;
    }
  }

  async function openBotWorkspace(input: {
    botId: string;
    workspacePath?: string | null;
  }): Promise<{ok: boolean; path?: string; error?: string}> {
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.openBotWorkspace !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    try {
      return await bridge.openBotWorkspace(input);
    } catch (err) {
      return {
        ok: false,
        error: readableError(err instanceof Error ? err.message : '', '无法打开工作目录，请重试。'),
      };
    }
  }

  async function pickBotWorkspace(): Promise<{ok: boolean; path?: string | null; error?: string}> {
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, path: null, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.pickBotWorkspace !== 'function') {
      return {ok: false, path: null, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    try {
      return await bridge.pickBotWorkspace();
    } catch (err) {
      return {
        ok: false,
        path: null,
        error: readableError(err instanceof Error ? err.message : '', '未能选择工作目录，请重试。'),
      };
    }
  }

  async function importBotHomeDocument(input: {
    botId: string;
    kind: 'soul' | 'memory';
  }): Promise<{ok: boolean; body?: string; error?: string}> {
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.importBotHomeDocument !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    try {
      return await bridge.importBotHomeDocument(input);
    } catch (err) {
      return {
        ok: false,
        error: readableError(err instanceof Error ? err.message : '', '未能从本机文件导入，请重试。'),
      };
    }
  }

  async function getBotCapabilities(input: {
    provider: BotProviderId;
    permissionMode?: BotPermissionMode | null;
    enabledMcpIds?: string[];
    enabledSkillIds?: string[];
    useCoreMcp?: boolean;
    workspacePath?: string | null;
    browserAutomation?: boolean;
    allowChatBrowserReply?: boolean;
    coreGrants?: unknown;
    background?: boolean;
  }): Promise<BotEffectiveCapabilities | null> {
    const bridge = ensureBridge();
    if (!bridge || typeof bridge.getBotCapabilities !== 'function') return null;
    try {
      return await bridge.getBotCapabilities(input);
    } catch {
      return null;
    }
  }

  async function runBotTidyUpNow(input: {
    botId: string;
  }): Promise<{ok: boolean; runId?: string; changed?: boolean; summary?: string; error?: string}> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.runBotTidyUpNow !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    setState({busyAction: 'tidy', error: ''});
    try {
      const res = await bridge.runBotTidyUpNow(input);
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      setState({
        busyAction: state.busyAction === 'tidy' ? 'none' : state.busyAction,
        error: res.ok ? '' : readableError(res.error, '整理记忆未能完成，请稍后重试。'),
      });
      return res.ok ? res : {...res, error: readableError(res.error, '整理记忆未能完成，请稍后重试。')};
    } catch (err) {
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      const message = readableError(err instanceof Error ? err.message : '', '整理记忆未能完成，请稍后重试。');
      setState({busyAction: state.busyAction === 'tidy' ? 'none' : state.busyAction, error: message});
      return {ok: false, error: message};
    }
  }

  async function sendReplyDraftNow(input: BotSendReplyDraftInput): Promise<BotSendReplyDraftResult> {
    const epoch = sessionEpoch;
    const bridge = ensureBridge();
    if (!bridge) return {ok: false, error: WEB_UNAVAILABLE_MESSAGE};
    if (typeof bridge.sendReplyDraftNow !== 'function') {
      return {ok: false, error: LEGACY_SHELL_UNAVAILABLE_MESSAGE};
    }
    try {
      const res = await bridge.sendReplyDraftNow(input);
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      return res.ok ? res : {...res, error: readableError(res.error, '浏览器发送未能完成，请在聊天页核对后重试。')};
    } catch (err) {
      if (epoch !== sessionEpoch) return {ok: false, error: '登录状态已变更，请重试。'};
      return {ok: false, error: readableError(err instanceof Error ? err.message : '', '浏览器发送未能完成，请重试。')};
    }
  }

  async function getAutoSendStatus(): Promise<BotAutoSendRuntimeStatus> {
    const bridge = ensureBridge();
    if (!bridge || typeof bridge.getAutoSendStatus !== 'function') {
      return {available: false, paused: false, idleSeconds: 0, lastSendAt: null, lastSkipReason: '', lastError: ''};
    }
    try {
      return await bridge.getAutoSendStatus();
    } catch {
      return {available: false, paused: false, idleSeconds: 0, lastSendAt: null, lastSkipReason: '', lastError: ''};
    }
  }

  async function setAutoSendPaused(paused: boolean): Promise<BotAutoSendRuntimeStatus> {
    const bridge = ensureBridge();
    if (!bridge || typeof bridge.setAutoSendPaused !== 'function') {
      return {available: false, paused, idleSeconds: 0, lastSendAt: null, lastSkipReason: '', lastError: WEB_UNAVAILABLE_MESSAGE};
    }
    try {
      return await bridge.setAutoSendPaused(paused);
    } catch (err) {
      return {
        available: false,
        paused,
        idleSeconds: 0,
        lastSendAt: null,
        lastSkipReason: '',
        lastError: readableError(err instanceof Error ? err.message : '', '更新自动发送暂停状态失败。'),
      };
    }
  }

  async function runChatSuggest(input: BotChatSuggestInput): Promise<BotChatSuggestResult> {
    const bridge = resolveBridge();
    if (!bridge) {
      return {
        ok: false,
        runId: input.runId ?? '',
        provider: input.provider ?? 'codex',
        model: input.model ?? '',
        accountId: input.accountId ?? null,
        error: WEB_UNAVAILABLE_MESSAGE,
      };
    }
    if (typeof bridge.runChatSuggest !== 'function') {
      return {
        ok: false,
        runId: input.runId ?? '',
        provider: input.provider ?? 'codex',
        model: input.model ?? '',
        accountId: input.accountId ?? null,
        error: LEGACY_SHELL_UNAVAILABLE_MESSAGE,
      };
    }
    const epoch = sessionEpoch;
    try {
      const result = await bridge.runChatSuggest(input);
      if (epoch !== sessionEpoch) {
        return {
          ok: false,
          runId: input.runId ?? '',
          provider: input.provider ?? 'codex',
          model: input.model ?? '',
          accountId: input.accountId ?? null,
          cancelled: true,
          error: '登录状态已变更，请重试。',
        };
      }
      return result.ok
        ? result
        : {...result, error: readableError(result.error, '回复建议生成失败，请检查模型与账号后重试。')};
    } catch (err) {
      return {
        ok: false,
        runId: input.runId ?? '',
        provider: input.provider ?? 'codex',
        model: input.model ?? '',
        accountId: input.accountId ?? null,
        error: readableError(err instanceof Error ? err.message : '', '回复建议生成失败，请稍后重试。'),
      };
    }
  }

  async function cancelChatSuggest(runId?: string): Promise<{ok: boolean; cancelled: boolean}> {
    const bridge = resolveBridge();
    if (!bridge || typeof bridge.cancelChatSuggest !== 'function') {
      return {ok: false, cancelled: false};
    }
    try {
      return await bridge.cancelChatSuggest(runId);
    } catch {
      return {ok: false, cancelled: false};
    }
  }

  function onBotNotificationClick(listener: (payload: BotNotificationClickPayload) => void): () => void {
    notificationClickListeners.add(listener);
    if (notificationClickListeners.size === 1) {
      attachWindowListeners();
      attachBridgeSubscriptions();
    }
    return () => {
      notificationClickListeners.delete(listener);
      if (
        listeners.size === 0 &&
        botChatListeners.size === 0 &&
        workspaceMutatedListeners.size === 0 &&
        notificationClickListeners.size === 0
      ) {
        detachBridgeSubscriptions();
      }
    };
  }

  // Keep session-reset listeners attached from client creation until dispose()
  // so member switches on other pages still wipe cached desktop status/smoke results.
  attachWindowListeners();
  triggerLocalBridgeProbe();

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (listeners.size === 1) {
      attachWindowListeners();
      attachBridgeSubscriptions();
    }
    return () => {
      listeners.delete(listener);
      if (
        listeners.size === 0 &&
        botChatListeners.size === 0 &&
        workspaceMutatedListeners.size === 0 &&
        notificationClickListeners.size === 0
      ) {
        detachBridgeSubscriptions();
      }
    };
  }

  function dispose(): void {
    sessionEpoch += 1;
    providerChanges.clear();
    localSession.abort();
    localHttpBridge = null;
    listeners.clear();
    providerListeners.clear();
    botChatListeners.clear();
    workspaceMutatedListeners.clear();
    notificationClickListeners.clear();
    detachBridgeSubscriptions();
    detachWindowListeners();
  }

  return {
    isDesktopAvailable: () => resolveBridge() !== null,
    hasSchedulerSupport: () => hasWave2SchedulerBridge(resolveBridge()),
    getSnapshot: () => state,
    subscribe,
    refreshStatus,
    checkCli,
    setDefaultEffort,
    startSmokeTest,
    cancelRun,
    revokeDevice,
    bindServerDevice,
    savePolicyWithDevice,
    saveGrantsWithDevice,
    saveTakeoverWithDevice,
    triggerOwnRun,
    getSchedulerStatus,
    setSchedulerPaused,
    getProviderAccounts,
    refreshProviderAccounts,
    setAutoSwitchEnabled,
    selectProviderAccount,
    reorderProviderAccounts,
    togglePauseProviderAccount,
    startProviderCliLogin,
    cancelProviderCliLogin,
    installProviderCli,
    saveProviderApiAccount,
    removeProviderAccount,
    renameProviderAccount,
    updateProviderConfig,
    getPathForFile,
    readChatAttachments,
    pickChatAttachments,
    getCodexAccounts,
    refreshCodexAccounts,
    startCodexLogin,
    cancelCodexLogin,
    logoutCodexAccount,
    selectCodexAccountMode,
    openExternalUrl,
    listMcpServers,
    scanHostMcpServers,
    saveMcpServer,
    deleteMcpServer,
    toggleMcpServer,
    importHostMcpServer,
    reconnectCore,
    startBotChatTurn,
    cancelBotChatTurn,
    runChatSuggest,
    cancelChatSuggest,
    hasChatSuggestSupport: () => typeof resolveBridge()?.runChatSuggest === 'function',
    onProviderChanged(listener) {
      providerListeners.add(listener);
      return () => { providerListeners.delete(listener); };
    },
    subscribeBotChatEvents,
    subscribeWorkspaceMutated,
    listBotSkills,
    scanHostSkills,
    getBotHome,
    syncBotHome,
    openBotWorkspace,
    pickBotWorkspace,
    importBotHomeDocument,
    getBotCapabilities,
    runBotTidyUpNow,
    sendReplyDraftNow,
    getAutoSendStatus,
    setAutoSendPaused,
    onBotNotificationClick,
    resetForSessionChange,
    dispose,
  };
}

export const botDesktopClient = createBotDesktopClient();
