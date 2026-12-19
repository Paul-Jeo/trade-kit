export const BOT_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type BotReasoningEffort = (typeof BOT_REASONING_EFFORTS)[number];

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
  lastSyncAt: string | null;
  lastError: string;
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
      {id: 'crm-daily', name: 'CRM 每日整理助理', authorized: true},
      {id: 'order-prefill', name: '报价 / PI 预填助理', authorized: false},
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
      {id: 'crm-daily', name: 'CRM 每日整理助理', authorized: false},
      {id: 'order-prefill', name: '报价 / PI 预填助理', authorized: true},
    ],
  },
];

export interface BotDesktopStatus {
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

export interface BotDesktopBridge {
  getStatus(): Promise<BotDesktopStatus>;
  checkCli(): Promise<BotDesktopStatus>;
  setDefaultEffort(effort: BotReasoningEffort): Promise<BotDesktopStatus>;
  startSmokeTest(input?: BotSmokeTestInput): Promise<BotSmokeTestResult>;
  cancelRun(runId?: string): Promise<{ok: boolean; cancelled: boolean}>;
  revokeDevice(): Promise<BotDesktopStatus>;
  onStatus(cb: (status: BotDesktopStatus) => void): () => void;
  onProgress(cb: (event: BotProgressEvent) => void): () => void;
  // Wave 2 (PR-B2 + PR-B3) optional desktop scheduler & device-proof extensions
  bindServerDevice?(): Promise<{ok: boolean; deviceId?: string; fingerprintShort?: string; error?: string}>;
  savePolicyWithDevice?(patch: Record<string, unknown>): Promise<{ok: boolean; policy?: unknown; status?: number; error?: string}>;
  triggerOwnRun?(input: {operationId: string; kind: 'crm_daily' | 'order_prefill'; threadId?: string; companyId?: string}): Promise<{ok: boolean; runId?: string; deduplicated?: boolean; error?: string}>;
  getSchedulerStatus?(): Promise<BotDesktopSchedulerStatus>;
  setSchedulerPaused?(paused: boolean): Promise<BotDesktopSchedulerStatus>;
  onSchedulerStatus?(cb: (status: BotDesktopSchedulerStatus) => void): () => void;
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
