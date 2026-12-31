export const BOT_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type BotReasoningEffort = (typeof BOT_REASONING_EFFORTS)[number];

export const BOT_PROVIDER_IDS = [
  'codex',
  'antigravity',
  'claude',
  'deepseek',
  'workbuddy',
  'glm',
  'kimi',
] as const;
export type BotProviderId = (typeof BOT_PROVIDER_IDS)[number];

export const BOT_PERMISSION_MODES = ['default', 'accept-edits', 'plan', 'full-access'] as const;
export type BotPermissionMode = (typeof BOT_PERMISSION_MODES)[number];

export const BOT_EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] as const;
export type BotEffortLevel = (typeof BOT_EFFORT_LEVELS)[number];

export type BotModelThinkingMode = 'none' | 'effort' | 'boolean' | 'builtin';

export interface BotEffortChoice {
  value: BotEffortLevel;
  label: string;
}

export interface BotModelCapability {
  id: string;
  label: string;
  provider: BotProviderId;
  thinkingMode: BotModelThinkingMode;
  efforts: BotEffortChoice[];
  defaultEffort?: BotEffortLevel | null;
  defaultThinkingEnabled?: boolean;
  contextWindow: number;
  description?: string;
  /** How CLI level variants are combined when applicable (e.g. agy `<family>-<level>` or `<family>:<level>`). */
  variantSeparator?: '-' | ':' | null;
}

export interface BotPrepaidBalanceEntry {
  currencyCode: string;
  total: number;
  granted?: number;
  toppedUp?: number;
}

export interface BotProviderAccountUsage {
  status: 'ok' | 'unavailable' | 'error';
  windowLabel?: string;
  usedPercent?: number | null;
  remainingPercent?: number | null;
  resetsAt?: string | null;
  prepaidBalances?: BotPrepaidBalanceEntry[];
  summaryText?: string;
  error?: string | null;
  updatedAt?: string | null;
}

export interface BotProviderAccountInfo {
  id: string;
  provider: BotProviderId;
  kind: 'system' | 'managed_cli' | 'api_key';
  label: string;
  email?: string | null;
  maskedKey?: string | null;
  baseUrl?: string | null;
  site?: 'bigmodel' | 'zai' | 'cn' | 'intl' | 'custom' | null;
  plan?: string | null;
  loggedIn: boolean;
  active: boolean;
  paused: boolean;
  priority: number;
  cooldownUntil?: string | null;
  usage?: BotProviderAccountUsage | null;
  error?: string | null;
}

export interface BotProviderSummary {
  id: BotProviderId;
  name: string;
  kind: 'cli' | 'api' | 'hybrid';
  cliInstalled: boolean;
  cliVersion: string | null;
  cliHint?: string;
  activeAccountId: string | null;
  accounts: BotProviderAccountInfo[];
  models: BotModelCapability[];
  defaultModelId: string | null;
  site?: 'bigmodel' | 'zai' | 'cn' | 'intl' | 'custom' | null;
  baseUrl?: string | null;
  loginInProgress: boolean;
  pendingLoginUrl: string | null;
  error: string;
}

export interface BotProviderAccountsState {
  available: boolean;
  autoSwitchEnabled: boolean;
  providers: BotProviderSummary[];
  lastCheckedAt: string | null;
  error: string;
}

export interface BotSaveProviderApiAccountInput {
  id?: string;
  provider: BotProviderId;
  label?: string;
  apiKey: string;
  baseUrl?: string;
  site?: 'bigmodel' | 'zai' | 'cn' | 'intl' | 'custom';
  defaultModel?: string;
}

export interface BotChatAttachmentInput {
  name: string;
  mimeType: string;
  size: number;
  path?: string;
  textExcerpt?: string;
  dataUrl?: string;
  parseNotice?: string;
  pageImages?: {name: string; mimeType: string; size: number; dataUrl: string}[];
}

export interface BotTurnTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  contextWindow?: number;
}

export type BotCliState =
  | 'unverified'
  | 'ready'
  | 'missing_cli'
  | 'unauthenticated'
  | 'blocked_shared_host'
  | 'containment_unavailable'
  | 'error';

export type BotRunPhase =
  | 'idle'
  | 'checking'
  | 'starting'
  | 'running'
  | 'validating'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type BotContainmentMode = 'windows_job_object' | 'posix_process_group' | 'unavailable';

export interface BotDesktopSchedulerStatus {
  available: boolean;
  serverBound: boolean;
  deviceId: string | null;
  paused: boolean;
  state: 'idle' | 'claiming' | 'preparing' | 'running' | 'committing' | 'error';
  activeRunId: string | null;
  activeJobId: string | null;
  completedCount?: number;
  totalCount?: number;
  lastSyncAt: string | null;
  lastError: string;
}

export type BotCodexAccountMode = 'isolated' | 'system';

export interface BotCodexAccountInfo {
  id: string;
  mode: BotCodexAccountMode;
  label: string;
  email: string | null;
  plan: string | null;
  loggedIn: boolean;
  active: boolean;
  expiresAt: string | null;
}

export interface BotCodexAccountsState {
  available: boolean;
  cliInstalled: boolean;
  cliVersion: string | null;
  activeMode: BotCodexAccountMode;
  accounts: BotCodexAccountInfo[];
  loginInProgress: boolean;
  pendingLoginUrl: string | null;
  lastCheckedAt: string | null;
  error: string;
}

export type McpTransport = 'stdio' | 'http';

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  envKeys: string[];
  url?: string;
  headerKeys: string[];
  sourceAgent?: string;
  updatedAt: string;
}

export interface McpServerInput {
  id?: string;
  name: string;
  transport: McpTransport;
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  sourceAgent?: string;
}

export interface HostDiscoveredMcpServer {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  agents: string[];
  configPaths: string[];
  alreadyImported: boolean;
}

export interface McpServersState {
  available: boolean;
  servers: McpServerConfig[];
  discovered: HostDiscoveredMcpServer[];
  lastScannedAt: string | null;
  error: string;
}

export interface BotSkillInfo {
  id: string;
  name: string;
  description: string;
  source: 'builtin' | 'host';
  sourceAgent: string;
  path: string;
  digest: string;
  ready: boolean;
  dependencyHint?: string;
  requiresFullAccess?: boolean;
}

export interface BotSkillsState {
  available: boolean;
  skills: BotSkillInfo[];
  lastScannedAt: string | null;
  error: string;
}

export interface BotHomeInfo {
  botId: string;
  homeDir: string;
  workDir: string;
  customWorkDir: string | null;
  soulPath: string;
  memoryPath: string;
  docRevision: number;
  localDrift: {
    soul: boolean;
    memory: boolean;
  };
}

export type BotWorkspaceMutationScope =
  | 'workspace'
  | 'crm'
  | 'kb'
  | 'chat'
  | 'bots'
  | 'settings'
  | 'exports'
  | 'shares';

export interface BotWorkspaceMutatedEvent {
  opId: string;
  workspaceId?: string;
  memberId?: string;
  generation?: number;
  mutatedScopes: BotWorkspaceMutationScope[];
  workspaceRevision?: number;
  versions?: Record<string, number>;
  ids?: string[];
  tool?: string;
  at: string;
}

export interface BotEffectiveCapabilities {
  provider: BotProviderId;
  mode: BotPermissionMode;
  hostMode?: BotPermissionMode;
  writeMode?: 'direct' | 'propose';
  sandboxLabel: string;
  shellAllowed: boolean;
  fileWriteScope: 'none' | 'workspace' | 'host';
  coreMcpActive: boolean;
  browserToolsActive?: boolean;
  activeAccountId?: string | null;
  allowedDirs?: string[];
  availableCoreTools?: string[];
  unavailableReasons?: string[];
  externalMcpNames: string[];
  skillNames: string[];
  warnings: string[];
}

export interface BotChatTurnInput {
  priorMessages?: {role: 'user' | 'assistant'; content: string}[];
  resetHistory?: boolean;
  botId?: string;
  chatId: string;
  botName: string;
  soul?: string;
  memory?: string;
  prompt: string;
  codexThreadId?: string | null;
  provider?: BotProviderId | null;
  accountId?: string | null;
  model?: string | null;
  effort?: BotEffortLevel | null;
  thinkingEnabled?: boolean | null;
  permissionMode?: BotPermissionMode | null;
  attachments?: BotChatAttachmentInput[];
  unreadAutomationPreamble?: string | null;
  enabledMcpIds?: string[];
  enabledSkillIds?: string[];
  workspacePath?: string | null;
  useCoreMcp?: boolean;
  allowBrowserTools?: boolean;
  expectedDocRevision?: number;
  expectedScopeVersion?: number;
  expectedProfileVersion?: number;
}

export interface BotChatTurnEvent {
  generation: number;
  runId: string;
  chatId: string;
  kind: 'started' | 'status' | 'completed' | 'failed' | 'cancelled';
  provider?: BotProviderId;
  accountId?: string | null;
  codexThreadId?: string | null;
  text?: string;
  toolCall?: {
    name: string;
    label: string;
    status: 'running' | 'done' | 'error';
  } | null;
  effectiveCapabilities?: BotEffectiveCapabilities | null;
  switchedAccountNotice?: string | null;
  usage?: BotTurnTokenUsage | null;
  error?: string;
  updatedAt: string;
}

export interface BotChatTurnResult {
  ok: boolean;
  runId: string;
  chatId: string;
  provider?: BotProviderId;
  accountId?: string | null;
  codexThreadId: string | null;
  text: string;
  code?: 'busy' | 'cancelled' | 'auth' | 'scope_changed' | 'limit' | 'error';
  retryable?: boolean;
  receipts?: {opId: string; tool: string; status: string}[];
  switchedAccountNotice?: string | null;
  usage?: BotTurnTokenUsage | null;
  error: string;
}

export interface BotBuiltinMcpDescriptor {
  id: 'trade-kit-crm' | 'trade-kit-orders';
  name: string;
  uri: string;
  summary: string;
  phase: 'pr-b2' | 'pr-b4';
  status: 'builtin_readonly' | 'planned';
  maxPayloadBytes: number;
  allowedReadScopes: readonly string[];
  forbiddenActions: readonly string[];
  authorizedBots: readonly {id: string; name: string; authorized: boolean}[];
}

export const BOT_BUILTIN_MCPS: readonly BotBuiltinMcpDescriptor[] = [
  {
    id: 'trade-kit-crm',
    name: 'trade-kit-crm',
    uri: 'built-in://server/crm/extraction',
    summary: '受控只读单聊证据快照与 CRM 提案验真（三段式安全通道）',
    phase: 'pr-b2',
    status: 'builtin_readonly',
    maxPayloadBytes: 24_000,
    allowedReadScopes: [
      '本人名下已授权有效单聊最近 80 条受限投影消息',
      '已显式授权解析的附件受限文本摘录（最多 6 份）',
      '当前工作区已启用标签词典与 S1–S5 商机阶段定义',
    ],
    forbiddenActions: [
      '禁止跨成员读取同事聊天或附件',
      '禁止绕过人工直接改写客户主档、商机阶段或自动写时间线',
      '禁止在模型侧开放任意本机 Shell、文件系统或自定义 stdio 命令',
    ],
    authorizedBots: [
      {id: 'crm-daily', name: 'CRM 助手', authorized: true},
      {id: 'order-prefill', name: '单证预填', authorized: false},
    ],
  },
  {
    id: 'trade-kit-orders',
    name: 'trade-kit-orders',
    uri: 'built-in://server/orders/prefill',
    summary: '产品库与术语只读查询 + 人工新单预填提案（默认仅报价）',
    phase: 'pr-b4',
    status: 'builtin_readonly',
    maxPayloadBytes: 24_000,
    allowedReadScopes: [
      '指定单聊消息与绑定客户基础档案',
      '匹配产品库 SKU 与固定术语译文（只读）',
    ],
    forbiddenActions: [
      '禁止审批前插入正式订单或覆盖既有报价修订',
      '禁止自动导出正式 PDF、生成公开分享链接或代发客户消息',
      '禁止模型推定收款账户、印章、未批折扣或擅自标记成交',
    ],
    authorizedBots: [
      {id: 'crm-daily', name: 'CRM 助手', authorized: false},
      {id: 'order-prefill', name: '单证预填', authorized: true},
    ],
  },
];

export interface BotDesktopStatus {
  coreConnected?: boolean;
  available: boolean;
  generation: number;
  cliState: BotCliState;
  cliVersion: string | null;
  cliPathVerified: boolean;
  containmentMode: BotContainmentMode;
  isolatedHomeReady: boolean;
  deviceBound: boolean;
  deviceFingerprintShort: string | null;
  defaultEffort: BotReasoningEffort;
  activeRunId: string | null;
  activePhase: BotRunPhase;
  lastCheckedAt: string | null;
  lastError: string;
}

export interface BotSmokeTestInput {
  effort?: BotReasoningEffort;
}

export interface BotSmokeTestOutput {
  ok: true;
  summary: string;
  proposedStage: 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | null;
  riskCount: number;
}

export interface BotSmokeTestResult {
  ok: boolean;
  runId: string;
  phase: BotRunPhase;
  durationMs: number;
  timings: {
    resolveMs: number;
    startupMs: number;
    totalMs: number;
  };
  output: BotSmokeTestOutput | null;
  error: string;
}

export interface BotProgressEvent {
  generation: number;
  runId: string;
  phase: BotRunPhase;
  message: string;
  updatedAt: string;
}

export interface BotChatSuggestInput {
  runId?: string;
  provider?: BotProviderId;
  model?: string | null;
  accountId?: string | null;
  effort?: BotEffortLevel | null;
  thinkingEnabled?: boolean | null;
  systemPrompt: string;
  userPayload: Record<string, unknown>;
  schema?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface BotChatSuggestResult {
  ok: boolean;
  runId: string;
  provider: BotProviderId;
  model: string;
  accountId: string | null;
  switchedAccountNotice?: string | null;
  latencyMs?: number;
  usage?: {promptTokens?: number; cachedTokens?: number};
  rawReply?: unknown;
  cancelled?: boolean;
  error: string;
}

export interface BotSendReplyDraftInput {
  sourceKind: 'reply_reminder' | 'silent_outbox';
  id: string;
  accountId: string;
  platform: string;
  waJid?: string;
  peerJid?: string;
  text: string;
  expectedDraftVersion: number;
  expectedActivityEpoch: number;
  allowAutoSwitchChat?: boolean;
}

export interface BotSendReplyDraftResult {
  ok: boolean;
  deliveryStatus?: string;
  code?: string;
  sentAt?: string;
  error?: string;
}

export interface BotAutoSendRuntimeStatus {
  available: boolean;
  paused: boolean;
  idleSeconds: number;
  lastSendAt: string | null;
  lastSkipReason: string;
  lastError: string;
}

export interface BotDesktopBridge {
  getStatus(): Promise<BotDesktopStatus>;
  checkCli(): Promise<BotDesktopStatus>;
  setDefaultEffort(effort: BotReasoningEffort): Promise<BotDesktopStatus>;
  startSmokeTest(input?: BotSmokeTestInput): Promise<BotSmokeTestResult>;
  cancelRun(runId?: string): Promise<{ok: boolean; cancelled: boolean}>;
  revokeDevice(): Promise<BotDesktopStatus>;
  onStatus(cb: (status: BotDesktopStatus) => void): () => void;
  onProgress(cb: (event: BotProgressEvent) => void): () => void;
  // Scheduler & server device proof
  bindServerDevice?(): Promise<{ok: boolean; deviceId?: string; fingerprintShort?: string; error?: string}>;
  savePolicyWithDevice?(patch: Record<string, unknown>): Promise<{ok: boolean; policy?: unknown; status?: number; error?: string}>;
  saveGrantsWithDevice?(input: {botId: string; expectedScopeVersion: number; coreGrants: unknown}): Promise<{ok: boolean; bot?: unknown; scopeVersion?: number; status?: number; error?: string}>;
  saveTakeoverWithDevice?(input: {accountId: string; expectedVersion: number; takeoverMode: string; takeoverBotId?: string | null; takeoverPolicy?: unknown}): Promise<{ok: boolean; account?: unknown; status?: number; error?: string}>;
  triggerOwnRun?(input: {operationId: string; kind: 'crm_daily' | 'order_prefill'; threadId?: string; companyId?: string; autoSyncUnbound?: boolean; automationId?: string}): Promise<{ok: boolean; runId?: string; deduplicated?: boolean; error?: string}>;
  getSchedulerStatus?(): Promise<BotDesktopSchedulerStatus>;
  setSchedulerPaused?(paused: boolean): Promise<BotDesktopSchedulerStatus>;
  onSchedulerStatus?(cb: (status: BotDesktopSchedulerStatus) => void): () => void;
  // Orca-aligned Multi-Provider Accounts (Codex, Antigravity, Claude, DeepSeek, WorkBuddy, GLM, Kimi)
  getProviderAccounts?(): Promise<BotProviderAccountsState>;
  refreshProviderAccounts?(input?: {provider?: BotProviderId}): Promise<BotProviderAccountsState>;
  setAutoSwitchEnabled?(enabled: boolean): Promise<BotProviderAccountsState>;
  selectProviderAccount?(input: {provider: BotProviderId; accountId: string}): Promise<BotProviderAccountsState>;
  reorderProviderAccounts?(input: {provider: BotProviderId; accountIds: string[]}): Promise<BotProviderAccountsState>;
  togglePauseProviderAccount?(input: {provider: BotProviderId; accountId: string; paused: boolean}): Promise<BotProviderAccountsState>;
  startProviderCliLogin?(input: {provider: BotProviderId; accountId?: string; createNew?: boolean; label?: string}): Promise<BotProviderAccountsState>;
  cancelProviderCliLogin?(input?: {provider?: BotProviderId}): Promise<BotProviderAccountsState>;
  installProviderCli?(input: {provider: BotProviderId}): Promise<{
    ok: boolean; code: string; provider: string; message: string; guideUrl?: string;
    exitCode?: number; stderrTail?: string; cliInstalled?: boolean; cliVersion?: string | null;
  }>;
  saveProviderApiAccount?(input: BotSaveProviderApiAccountInput): Promise<BotProviderAccountsState>;
  removeProviderAccount?(input: {provider: BotProviderId; accountId: string}): Promise<BotProviderAccountsState>;
  renameProviderAccount?(input: {provider: BotProviderId; accountId: string; label: string}): Promise<BotProviderAccountsState>;
  updateProviderConfig?(input: {provider: BotProviderId; site?: 'bigmodel' | 'zai' | 'cn' | 'intl' | 'custom'; baseUrl?: string; defaultModelId?: string}): Promise<BotProviderAccountsState>;
  onProviderAccounts?(cb: (state: BotProviderAccountsState) => void): () => void;
  onProviderCliInstallProgress?(cb: (event: {
    provider: BotProviderId; phase: string; message: string; line?: string; updatedAt: string;
  }) => void): () => void;
  pickChatAttachments?(): Promise<{ok: boolean; attachments: BotChatAttachmentInput[]; error?: string}>;
  readChatAttachments?(paths: string[]): Promise<{ok: boolean; attachments: BotChatAttachmentInput[]; error?: string}>;
  getPathForFile?(file: File): string;
  // Legacy Codex Provider Accounts (kept for backward compatibility)
  getCodexAccounts?(): Promise<BotCodexAccountsState>;
  refreshCodexAccounts?(): Promise<BotCodexAccountsState>;
  startCodexLogin?(input?: {mode?: BotCodexAccountMode}): Promise<BotCodexAccountsState>;
  cancelCodexLogin?(): Promise<BotCodexAccountsState>;
  logoutCodexAccount?(input?: {mode?: BotCodexAccountMode}): Promise<BotCodexAccountsState>;
  selectCodexAccountMode?(mode: BotCodexAccountMode): Promise<BotCodexAccountsState>;
  openExternalUrl?(url: string): Promise<{ok: boolean}>;
  onCodexAccounts?(cb: (state: BotCodexAccountsState) => void): () => void;
  // Orca-aligned Host MCP Discovery & Management
  listMcpServers?(): Promise<McpServersState>;
  scanHostMcpServers?(): Promise<McpServersState>;
  saveMcpServer?(input: McpServerInput): Promise<McpServersState>;
  deleteMcpServer?(id: string): Promise<McpServersState>;
  toggleMcpServer?(input: {id: string; enabled: boolean}): Promise<McpServersState>;
  importHostMcpServer?(name: string): Promise<McpServersState>;
  // Interactive Bot Chat via Multi-Provider Runner
  reconnectCore?(input: {botId: string; chatId: string}): Promise<{ok: boolean; error?: string}>;
  startBotChatTurn?(input: BotChatTurnInput): Promise<BotChatTurnResult>;
  cancelBotChatTurn?(runId?: string): Promise<{ok: boolean; cancelled: boolean}>;
  onBotChatEvent?(cb: (event: BotChatTurnEvent) => void): () => void;
  onWorkspaceMutated?(cb: (event: BotWorkspaceMutatedEvent) => void): () => void;
  // Chat Copilot Reply Suggestions via Multi-Provider Runner (decoupled from Translation API)
  runChatSuggest?(input: BotChatSuggestInput): Promise<BotChatSuggestResult>;
  cancelChatSuggest?(runId?: string): Promise<{ok: boolean; cancelled: boolean}>;
  // Skills, Persistent Bot Home, Sandbox & Automation Engine
  listBotSkills?(): Promise<BotSkillsState>;
  scanHostSkills?(): Promise<BotSkillsState>;
  getBotHome?(input: {botId: string; workspacePath?: string | null}): Promise<BotHomeInfo>;
  syncBotHome?(input: {botId: string; soul: string; memory: string; docRevision: number; workspacePath?: string | null}): Promise<BotHomeInfo>;
  openBotWorkspace?(input: {botId: string; workspacePath?: string | null}): Promise<{ok: boolean; path?: string; error?: string}>;
  pickBotWorkspace?(): Promise<{ok: boolean; path?: string | null; error?: string}>;
  importBotHomeDocument?(input: {botId: string; kind: 'soul' | 'memory'}): Promise<{ok: boolean; body?: string; error?: string}>;
  getBotCapabilities?(input: {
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
  }): Promise<BotEffectiveCapabilities>;
  runBotTidyUpNow?(input: {botId: string}): Promise<{ok: boolean; runId?: string; changed?: boolean; summary?: string; error?: string}>;
  sendReplyDraftNow?(input: BotSendReplyDraftInput): Promise<BotSendReplyDraftResult>;
  getAutoSendStatus?(): Promise<BotAutoSendRuntimeStatus>;
  setAutoSendPaused?(paused: boolean): Promise<BotAutoSendRuntimeStatus>;
  onBotNotificationClick?(cb: (payload: {botId?: string | null; itemKey?: string | null; sourceKind?: string | null}) => void): () => void;
}

export const BOT_RUNNER_IPC_METHODS = [
  'getStatus', 'checkCli', 'setDefaultEffort', 'startSmokeTest', 'cancelRun', 'revokeDevice',
  'getCodexAccounts', 'refreshCodexAccounts', 'startCodexLogin', 'cancelCodexLogin',
  'logoutCodexAccount', 'selectCodexAccountMode', 'openExternalUrl',
  'getProviderAccounts', 'refreshProviderAccounts', 'setAutoSwitchEnabled',
  'selectProviderAccount', 'reorderProviderAccounts', 'togglePauseProviderAccount',
  'startProviderCliLogin', 'cancelProviderCliLogin', 'installProviderCli', 'saveProviderApiAccount',
  'removeProviderAccount', 'renameProviderAccount', 'updateProviderConfig',
  'pickChatAttachments', 'readChatAttachments',
  'listMcpServers', 'scanHostMcpServers', 'saveMcpServer', 'deleteMcpServer',
  'toggleMcpServer', 'importHostMcpServer',
  'reconnectCore', 'startBotChatTurn', 'cancelBotChatTurn',
  'runChatSuggest', 'cancelChatSuggest',
  'listBotSkills', 'scanHostSkills',
  'getBotHome', 'syncBotHome', 'openBotWorkspace', 'pickBotWorkspace', 'importBotHomeDocument',
  'getBotCapabilities',
] as const;

export const BOT_PASSTHROUGH_ERROR_METHODS = new Set<string>([
  'saveMcpServer', 'toggleMcpServer', 'importHostMcpServer',
  'startBotChatTurn', 'runChatSuggest', 'startCodexLogin',
  'startProviderCliLogin', 'installProviderCli', 'saveProviderApiAccount', 'removeProviderAccount',
  'renameProviderAccount', 'updateProviderConfig', 'selectProviderAccount',
  'reorderProviderAccounts', 'togglePauseProviderAccount', 'setAutoSwitchEnabled',
  'pickChatAttachments', 'readChatAttachments',
  'listBotSkills', 'scanHostSkills',
  'getBotHome', 'syncBotHome', 'openBotWorkspace', 'pickBotWorkspace', 'importBotHomeDocument',
  'getBotCapabilities', 'runBotTidyUpNow', 'triggerOwnRun', 'bindServerDevice', 'getSchedulerStatus', 'setSchedulerPaused',
  'saveGrantsWithDevice', 'saveTakeoverWithDevice',
  'sendReplyDraftNow', 'getAutoSendStatus', 'setAutoSendPaused',
]);

export function isBotProviderId(raw: unknown): raw is BotProviderId {
  return typeof raw === 'string' && (BOT_PROVIDER_IDS as readonly string[]).includes(raw);
}

export function normalizeBotPermissionMode(raw: unknown): BotPermissionMode | null {
  return typeof raw === 'string' && (BOT_PERMISSION_MODES as readonly string[]).includes(raw)
    ? (raw as BotPermissionMode)
    : null;
}

export function normalizeBotEffortLevel(raw: unknown): BotEffortLevel | null {
  return typeof raw === 'string' && (BOT_EFFORT_LEVELS as readonly string[]).includes(raw)
    ? (raw as BotEffortLevel)
    : null;
}

export function idleProviderAccountsState(): BotProviderAccountsState {
  return {
    available: false,
    autoSwitchEnabled: false,
    providers: [],
    lastCheckedAt: null,
    error: '',
  };
}

const VALID_STAGES = new Set(['S1', 'S2', 'S3', 'S4', 'S5']);

export function normalizeBotEffort(raw: unknown): BotReasoningEffort | null {
  return typeof raw === 'string' && (BOT_REASONING_EFFORTS as readonly string[]).includes(raw)
    ? (raw as BotReasoningEffort)
    : null;
}

export function normalizeBotSmokeInput(raw: unknown): {effort?: BotReasoningEffort} | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.some(k => k !== 'effort')) return null;
  const effortRaw = (raw as {effort?: unknown}).effort;
  if (effortRaw === undefined) return {};
  const effort = normalizeBotEffort(effortRaw);
  return effort ? {effort} : null;
}

export function validateBotSmokeOutput(raw: unknown): BotSmokeTestOutput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 4 || !['ok', 'summary', 'proposedStage', 'riskCount'].every(k => Object.prototype.hasOwnProperty.call(obj, k))) {
    return null;
  }
  if (obj.ok !== true) return null;
  if (typeof obj.summary !== 'string' || !obj.summary.trim() || obj.summary.length > 500 || obj.summary.includes('\0')) {
    return null;
  }
  const stage = obj.proposedStage;
  if (stage !== null && (typeof stage !== 'string' || !VALID_STAGES.has(stage))) return null;
  if (typeof obj.riskCount !== 'number' || !Number.isSafeInteger(obj.riskCount) || obj.riskCount < 0 || obj.riskCount > 50) {
    return null;
  }
  return {
    ok: true,
    summary: obj.summary.trim(),
    proposedStage: stage as BotSmokeTestOutput['proposedStage'],
    riskCount: obj.riskCount,
  };
}

export function idleBotDesktopStatus(generation = 0): BotDesktopStatus {
  return {
    available: false,
    generation,
    cliState: 'unverified',
    cliVersion: null,
    cliPathVerified: false,
    containmentMode: 'unavailable',
    isolatedHomeReady: false,
    deviceBound: false,
    deviceFingerprintShort: null,
    defaultEffort: 'medium',
    activeRunId: null,
    activePhase: 'idle',
    lastCheckedAt: null,
    lastError: '',
  };
}

export function idleBotSchedulerStatus(): BotDesktopSchedulerStatus {
  return {
    available: false,
    serverBound: false,
    deviceId: null,
    paused: false,
    state: 'idle',
    activeRunId: null,
    activeJobId: null,
    lastSyncAt: null,
    lastError: '',
  };
}

export function idleCodexAccountsState(): BotCodexAccountsState {
  return {
    available: false,
    cliInstalled: false,
    cliVersion: null,
    activeMode: 'isolated',
    accounts: [],
    loginInProgress: false,
    pendingLoginUrl: null,
    lastCheckedAt: null,
    error: '',
  };
}

export function idleMcpServersState(): McpServersState {
  return {
    available: false,
    servers: [],
    discovered: [],
    lastScannedAt: null,
    error: '',
  };
}

function splitCommandLine(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < input.length) current += input[++i];
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) { parts.push(current); current = ''; }
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function deriveNameFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '').replace(/^mcp\./i, '');
    const first = host.split('.')[0] || 'mcp-server';
    return first.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || 'mcp-server';
  } catch {
    return 'mcp-server';
  }
}

function deriveNameFromCommand(command: string, args: string[]): string {
  const pkg = args.find(a => a && !a.startsWith('-'));
  const raw = pkg ? pkg.split('/').pop()!.replace(/@.*$/, '') : command.split(/[\\/]/).pop() || 'mcp-server';
  return raw.replace(/^server-/i, '').replace(/^mcp-/i, '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || 'mcp-server';
}

function parseJsonServerMap(obj: Record<string, unknown>): McpServerInput[] {
  const out: McpServerInput[] = [];
  for (const [name, raw] of Object.entries(obj)) {
    if (!name.trim() || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const url = typeof entry.url === 'string' ? entry.url.trim()
      : typeof entry.serverUrl === 'string' ? entry.serverUrl.trim() : '';
    const command = typeof entry.command === 'string' ? entry.command.trim() : '';
    const args = Array.isArray(entry.args) ? entry.args.filter((v): v is string => typeof v === 'string') : [];
    const env: Record<string, string> = {};
    if (entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env)) {
      for (const [k, v] of Object.entries(entry.env)) {
        if (typeof v === 'string') env[k] = v;
      }
    }
    const headers: Record<string, string> = {};
    const rawHeaders = entry.headers ?? entry.httpHeaders;
    if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (typeof v === 'string') headers[k] = v;
      }
    }
    if (url && /^https?:\/\//i.test(url)) {
      out.push({ name: name.trim().slice(0, 64), transport: 'http', url, headers });
    } else if (command) {
      out.push({ name: name.trim().slice(0, 64), transport: 'stdio', command, args, env });
    }
  }
  return out;
}

/** Orca-style paste parser: accepts URL, start command, JSON mcpServers block, or `codex/claude mcp add` lines. */
export function parseMcpServersPaste(rawText: string): McpServerInput[] {
  const text = rawText.trim();
  if (!text) return [];

  // 1. JSON block (`{ "mcpServers": { ... } }` or `{ "name": { "command": ... } }` or single server object)
  if (text.startsWith('{') || text.startsWith('"mcpServers"')) {
    const candidate = text.startsWith('"mcpServers"') ? `{${text}}` : text;
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (record.mcpServers && typeof record.mcpServers === 'object' && !Array.isArray(record.mcpServers)) {
          return parseJsonServerMap(record.mcpServers as Record<string, unknown>);
        }
        if (record.mcp_servers && typeof record.mcp_servers === 'object' && !Array.isArray(record.mcp_servers)) {
          return parseJsonServerMap(record.mcp_servers as Record<string, unknown>);
        }
        if (typeof record.command === 'string' || typeof record.url === 'string') {
          const single = parseJsonServerMap({
            [typeof record.name === 'string' && record.name.trim() ? record.name.trim() : 'custom-mcp']: record,
          });
          if (single.length) return single;
        }
        const mapParsed = parseJsonServerMap(record);
        if (mapParsed.length) return mapParsed;
      }
    } catch {
      /* fall through to line/command parsing */
    }
  }

  // 2. Plain URL
  if (/^https?:\/\/\S+$/i.test(text)) {
    return [{ name: deriveNameFromUrl(text), transport: 'http', url: text, headers: {} }];
  }

  // 3. `codex mcp add <name> ...` or `claude mcp add <name> ...`
  const cliMatch = text.match(/^(?:codex|claude)\s+mcp\s+add\s+(.+)$/is);
  if (cliMatch) {
    const tokens = splitCommandLine(cliMatch[1]);
    const env: Record<string, string> = {};
    const headers: Record<string, string> = {};
    const positional: string[] = [];
    let afterDash = false;
    const cmdTokens: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (afterDash) { cmdTokens.push(tok); continue; }
      if (tok === '--') { afterDash = true; continue; }
      if ((tok === '-e' || tok === '--env') && i + 1 < tokens.length) {
        const pair = tokens[++i];
        const eq = pair.indexOf('=');
        if (eq > 0) env[pair.slice(0, eq)] = pair.slice(eq + 1);
        continue;
      }
      if ((tok === '-H' || tok === '--header') && i + 1 < tokens.length) {
        const pair = tokens[++i];
        const sep = pair.indexOf(':');
        if (sep > 0) headers[pair.slice(0, sep).trim()] = pair.slice(sep + 1).trim();
        continue;
      }
      if ((tok === '-t' || tok === '--transport' || tok === '-s' || tok === '--scope') && i + 1 < tokens.length) {
        i++;
        continue;
      }
      if (tok.startsWith('-')) continue;
      positional.push(tok);
    }
    const name = positional[0] || 'custom-mcp';
    const rest = cmdTokens.length ? cmdTokens : positional.slice(1);
    if (rest.length === 1 && /^https?:\/\//i.test(rest[0])) {
      return [{ name, transport: 'http', url: rest[0], headers }];
    }
    if (rest.length >= 1) {
      return [{ name, transport: 'stdio', command: rest[0], args: rest.slice(1), env }];
    }
  }

  // 4. Direct command line (e.g. `npx -y @modelcontextprotocol/server-filesystem C:\docs`)
  const parts = splitCommandLine(text);
  if (parts.length >= 1) {
    return [{
      name: deriveNameFromCommand(parts[0], parts.slice(1)),
      transport: 'stdio',
      command: parts[0],
      args: parts.slice(1),
      env: {},
    }];
  }
  return [];
}
