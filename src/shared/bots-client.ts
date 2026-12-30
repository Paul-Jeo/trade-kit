import {
  isValidBotOperationId,
  type BotAccountTakeoverConfig,
  type BotAutomation,
  type BotAutomationResultNote,
  type BotAvatarKey,
  type BotChatAttachmentMeta,
  type BotChatMessage,
  type BotChatThread,
  type BotCoreGrants,
  type BotCrmUpdate,
  type BotCreateRunRequest,
  type BotCreateRunResponse,
  type BotCreatePlanRequest, type BotOrchestrationPlan, type BotPendingDecisions,
  type BotQuickActionRequest, type BotDiffPreview, type BotQuickModule,
  type BotDecisionRecord,
  type BotDocHistoryEntry,
  type BotDocKind,
  type BotDocPatchRequest,
  type BotDocPatchResponse,
  type BotInboxResponse,
  type BotInboxSourceKind,
  type BotJobOrigin,
  type BotJobStatus,
  type BotMeResponse,
  type BotOrderPrefillProposal,
  type BotPolicy,
  type BotPolicyPatch,
  type BotPrefillsListResponse,
  type BotPresetKind,
  type BotProfile,
  type BotResolveDecisionRequest,
  type BotResolveDecisionResponse,
  type BotReviewResponse,
  type BotRunState,
  type BotRunSummary,
  type BotSilentFollowupsResponse,
  type BotTaskKind,
  type BotWorkspaceResponse,
  type ChatTakeoverMode,
  type ChatTakeoverPolicy,
} from '../bot-types.ts';
import type {Data} from '../domain.ts';
import type {VelaCoreToolReceipt} from '../bot-tools.ts';
import {workspaceMutationBus, type WorkspaceMutationBus} from './mutation-events.ts';
import {readableError} from './ui-errors.ts';

export const BOTS_INVALIDATE_EVENT = 'trade-kit-bots-invalidate' as const;

export const BOTS_SESSION_RESET_EVENTS = [
  'trade-kit-session-expired',
  'trade-kit-session-changed',
] as const;

export interface BotsWindowLike {
  addEventListener?: (type: string, listener: (event: Event) => void) => void;
  removeEventListener?: (type: string, listener: (event: Event) => void) => void;
  dispatchEvent?: (event: Event) => boolean;
}

export interface BotRunJobBrief {
  id: string;
  threadId: string;
  customerId: string;
  accountId: string;
  status: BotJobStatus;
  origin: BotJobOrigin;
  reason?: string | null;
  actionableCount?: number;
  createdAt?: string;
  completedAt?: string | null;
}

export interface BotRunDetail {
  run: BotRunSummary;
  jobs: BotRunJobBrief[];
}

export class BotsRequestError extends Error {
  status: number;
  retryAfterSec: number | null;
  code: string;
  appliedQuoteId: string | null;
  revision: number | null;
  docRevision: number | null;
  currentBody: string | null;
  scopeVersion: number | null;
  version: number | null;

  constructor(
    status: number,
    message: string,
    options?: {
      retryAfterSec?: number | null;
      code?: string;
      appliedQuoteId?: string | null;
      revision?: number | null;
      docRevision?: number | null;
      currentBody?: string | null;
      scopeVersion?: number | null;
      version?: number | null;
    },
  ) {
    super(message);
    this.name = 'BotsRequestError';
    this.status = status;
    this.retryAfterSec = options?.retryAfterSec ?? null;
    this.code = options?.code ?? '';
    this.appliedQuoteId = options?.appliedQuoteId ?? null;
    this.revision = options?.revision ?? null;
    this.docRevision = options?.docRevision ?? null;
    this.currentBody = options?.currentBody ?? null;
    this.scopeVersion = options?.scopeVersion ?? null;
    this.version = options?.version ?? null;
  }
}

function defaultGetWindow(): BotsWindowLike | null {
  return typeof window !== 'undefined' ? (window as unknown as BotsWindowLike) : null;
}

export function dispatchBotsInvalidate(source?: string, win?: BotsWindowLike | null): void {
  const target = win === undefined ? defaultGetWindow() : win;
  if (!target?.dispatchEvent) return;
  try {
    const event = typeof CustomEvent !== 'undefined'
      ? new CustomEvent(BOTS_INVALIDATE_EVENT, {detail: source ? {source} : undefined})
      : new Event(BOTS_INVALIDATE_EVENT);
    target.dispatchEvent(event);
  } catch {
    /* ignore event dispatch failures in detached environments */
  }
}

export function generateBotOperationId(prefix = 'op'): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 16) || 'op';
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const candidate = `${cleanPrefix}:${rand}`;
  return isValidBotOperationId(candidate) ? candidate : `op:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : null;
}

function defaultErrorForStatus(status: number): string {
  if (status === 401) return '登录状态已失效，请重新登录。';
  if (status === 403) return '当前模式暂不允许使用智能体功能。';
  if (status === 404) return '未找到对应记录，可能已被调整或无权查看。';
  if (status === 409) return '设置或记录刚刚有更新，请刷新后再试。';
  if (status === 410) return '本次整理上下文已过期，请重新整理。';
  if (status === 422) return '整理结果未通过核验，请重试。';
  if (status === 429) return '今日整理次数已达上限或操作过于频繁，请稍后再试。';
  if (status === 503) return '当前较忙，请稍后再试。';
  return '操作未完成，请稍后重试。';
}

export type BotsFetchLike = typeof fetch;

async function requestJson<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
    fetchImpl?: BotsFetchLike;
    win?: BotsWindowLike | null;
  } = {},
): Promise<T> {
  const fetchFn = options.fetchImpl ?? fetch;
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
  const init: RequestInit = {
    method,
    signal: options.signal,
    cache: 'no-store',
  };
  if (method !== 'GET') {
    init.headers = {'Content-Type': 'application/json'};
    init.body = options.body === undefined ? '{}' : JSON.stringify(options.body);
  }
  if (/^\/api\/bots\/(plans|quick-actions|decisions)(\/|\?|$)/.test(url)) {
    if (typeof window !== 'undefined' && window.location?.pathname.startsWith('/share/')) {
      throw new BotsRequestError(403, '公开分享页面无法处理内部任务');
    }
    init.headers = {...init.headers, 'X-Bot-View': 'internal'};
  }
  const response = await fetchFn(url, init);
  if (response.status === 401) {
    const win = options.win === undefined ? defaultGetWindow() : options.win;
    try {
      win?.dispatchEvent?.(new Event('trade-kit-session-expired'));
    } catch {
      /* ignore */
    }
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as {
      error?: unknown;
      code?: unknown;
      appliedQuoteId?: unknown;
      revision?: unknown;
      docRevision?: unknown;
      currentDocRevision?: unknown;
      currentBody?: unknown;
      scopeVersion?: unknown;
      version?: unknown;
    };
    const fallback = defaultErrorForStatus(response.status);
    const message = readableError(payload.error, fallback);
    throw new BotsRequestError(response.status, message, {
      retryAfterSec: parseRetryAfter(response.headers?.get?.('Retry-After') ?? null),
      code: typeof payload.code === 'string' ? payload.code : '',
      appliedQuoteId:
        typeof payload.appliedQuoteId === 'string' && payload.appliedQuoteId.trim()
          ? payload.appliedQuoteId.trim()
          : null,
      revision:
        typeof payload.revision === 'number' && Number.isSafeInteger(payload.revision)
          ? payload.revision
          : null,
      docRevision:
        typeof payload.currentDocRevision === 'number' && Number.isSafeInteger(payload.currentDocRevision)
          ? payload.currentDocRevision
          : typeof payload.docRevision === 'number' && Number.isSafeInteger(payload.docRevision)
            ? payload.docRevision
            : null,
      currentBody: typeof payload.currentBody === 'string' ? payload.currentBody : null,
      scopeVersion:
        typeof payload.scopeVersion === 'number' && Number.isSafeInteger(payload.scopeVersion)
          ? payload.scopeVersion
          : null,
      version:
        typeof payload.version === 'number' && Number.isSafeInteger(payload.version)
          ? payload.version
          : null,
    });
  }
  return response.json() as Promise<T>;
}

function botRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
    fetchImpl?: BotsFetchLike;
    win?: BotsWindowLike | null;
  } = {},
): Promise<T> {
  return requestJson<T>(`/api/bots${path}`, options);
}

export interface WorkspaceStateSnapshot {
  revision: number;
  data: Data | null;
}

function stateRequest<T>(
  options: {
    method: 'GET' | 'PUT';
    body?: unknown;
    signal?: AbortSignal;
    fetchImpl?: BotsFetchLike;
    win?: BotsWindowLike | null;
  },
): Promise<T> {
  return requestJson<T>('/api/state', options);
}

export function fetchBotMe(signal?: AbortSignal, fetchImpl?: BotsFetchLike): Promise<BotMeResponse> {
  return botRequest<BotMeResponse>('/me', {method: 'GET', signal, fetchImpl});
}

export async function patchBotPolicy(
  patch: BotPolicyPatch,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
  options?: {invalidate?: boolean},
): Promise<BotPolicy> {
  const raw = await botRequest<{policy?: BotPolicy} | BotPolicy>('/me/policy', {
    method: 'PATCH',
    body: patch,
    signal,
    fetchImpl,
  });
  const policy = raw && typeof raw === 'object' && 'policy' in raw && raw.policy
    ? raw.policy
    : (raw as BotPolicy);
  if (options?.invalidate !== false) {
    dispatchBotsInvalidate('bots-policy');
  }
  return policy;
}

export async function createBotRun(
  input: BotCreateRunRequest,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotCreateRunResponse> {
  const res = await botRequest<BotCreateRunResponse>('/runs', {
    method: 'POST',
    body: input,
    signal,
    fetchImpl,
  });
  dispatchBotsInvalidate('bots-run');
  return res;
}

export async function cancelBotRun(
  runId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotRunSummary> {
  const res = await botRequest<BotRunSummary>(`/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
    body: {},
    signal,
    fetchImpl,
  });
  dispatchBotsInvalidate('bots-run-cancel');
  return res;
}

export async function fetchBotRun(
  runId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotRunDetail> {
  const raw = await botRequest<{run?: BotRunSummary; jobs?: BotRunJobBrief[]} | BotRunSummary>(
    `/runs/${encodeURIComponent(runId)}`,
    {method: 'GET', signal, fetchImpl},
  );
  if (raw && typeof raw === 'object' && 'run' in raw && raw.run) {
    return {
      run: raw.run,
      jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
    };
  }
  return {
    run: raw as BotRunSummary,
    jobs: [],
  };
}

export function fetchBotCrmUpdates(customerId?: string, signal?: AbortSignal, fetchImpl?: BotsFetchLike) {
  const params = new URLSearchParams({limit: '10'});
  if (customerId) params.set('customerId', customerId);
  return botRequest<{items: BotCrmUpdate[]}>(`/crm-updates?${params}`, {signal, fetchImpl});
}

export function undoBotCrmUpdate(jobId: string, signal?: AbortSignal, fetchImpl?: BotsFetchLike) {
  return botRequest<{jobId: string; customerId: string; version: number; summary: string; undoneAt: string}>(
    `/crm-updates/${encodeURIComponent(jobId)}/undo`, {method: 'POST', body: {}, signal, fetchImpl},
  );
}

export function fetchBotReview(
  query: {cursor?: string; limit?: number} = {},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotReviewResponse> {
  const params = new URLSearchParams();
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const qs = params.toString();
  return botRequest<BotReviewResponse>(qs ? `/review?${qs}` : '/review', {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export function revokeBotDevice(
  deviceId: string,
  expectedVersion: number,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotPolicy> {
  return patchBotPolicy(
    {
      expectedVersion,
      revokeDeviceId: deviceId,
    },
    signal,
    fetchImpl,
  );
}

export function fetchBotPrefills(
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotPrefillsListResponse> {
  return botRequest<BotPrefillsListResponse>('/prefills', {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export async function fetchBotPrefill(
  runId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotOrderPrefillProposal> {
  const raw = await botRequest<{proposal?: BotOrderPrefillProposal} | BotOrderPrefillProposal>(
    `/prefills/${encodeURIComponent(runId)}`,
    {method: 'GET', signal, fetchImpl},
  );
  if (raw && typeof raw === 'object' && 'proposal' in raw && raw.proposal) {
    return raw.proposal;
  }
  return raw as BotOrderPrefillProposal;
}

export function fetchBotSilentFollowups(
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotSilentFollowupsResponse> {
  return botRequest<BotSilentFollowupsResponse>('/silent-followups', {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

// ===== Unified Translation API (Order + Chat) =====

export interface TranslationApiConfigStatus {
  configured: boolean;
  baseUrl: string;
  model: string;
}

export interface TranslationApiTestResult {
  ok: true;
  model: string;
  latencyMs: number;
}

export function fetchTranslationConfig(
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<TranslationApiConfigStatus> {
  return requestJson<TranslationApiConfigStatus>('/api/translation-config', {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export function saveTranslationConfig(
  input: {apiKey?: string; baseUrl?: string; model?: string; clearKey?: boolean},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<TranslationApiConfigStatus> {
  return requestJson<TranslationApiConfigStatus>('/api/translation-config', {
    method: 'PUT',
    body: input,
    signal,
    fetchImpl,
  });
}

export function testTranslationConfig(
  input: {apiKey?: string; baseUrl?: string; model?: string} = {},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<TranslationApiTestResult> {
  return requestJson<TranslationApiTestResult>('/api/translation-config/test', {
    method: 'POST',
    body: input,
    signal,
    fetchImpl,
  });
}

// ===== Orca-aligned Bot Profiles, Multi-Chats, Messages & Automations =====

export function fetchBotWorkspace(
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotWorkspaceResponse> {
  return botRequest<BotWorkspaceResponse>('/workspace', {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export function createBotProfile(
  input: {
    name: string;
    description?: string;
    avatar?: BotAvatarKey;
    soul?: string;
    presetKind?: BotPresetKind;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{bot: BotProfile; homeChat: BotChatThread}> {
  return botRequest<{bot: BotProfile; homeChat: BotChatThread}>('/profiles', {
    method: 'POST',
    body: input,
    signal,
    fetchImpl,
  });
}

export type BotProfileUpdatePatch = Partial<
  Pick<
    BotProfile,
    | 'name'
    | 'description'
    | 'avatar'
    | 'agent'
    | 'model'
    | 'reasoningEffort'
    | 'effort'
    | 'thinkingEnabled'
    | 'permissionMode'
    | 'autoSyncUnbound'
    | 'lookAround'
    | 'tidyUp'
    | 'notifications'
    | 'paused'
    | 'soul'
    | 'memory'
    | 'enabledMcpIds'
    | 'enabledSkillIds'
    | 'workspacePath'
    | 'capabilities'
  >
>;

export function updateBotProfile(
  botId: string,
  patch: BotProfileUpdatePatch,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotProfile> {
  return botRequest<BotProfile>(`/profiles/${encodeURIComponent(botId)}`, {
    method: 'PATCH',
    body: patch,
    signal,
    fetchImpl,
  });
}

export function deleteBotProfile(
  botId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true}> {
  return botRequest<{ok: true}>(`/profiles/${encodeURIComponent(botId)}`, {
    method: 'DELETE',
    signal,
    fetchImpl,
  });
}

export function createBotChat(
  botId: string,
  titleOrOptions?: string | {title?: string; contextScopeKey?: string},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotChatThread> {
  const body = typeof titleOrOptions === 'string'
    ? (titleOrOptions ? {title: titleOrOptions} : {})
    : {
        ...(titleOrOptions?.title ? {title: titleOrOptions.title} : {}),
        ...(titleOrOptions?.contextScopeKey ? {contextScopeKey: titleOrOptions.contextScopeKey} : {}),
      };
  return botRequest<BotChatThread>(`/profiles/${encodeURIComponent(botId)}/chats`, {
    method: 'POST',
    body,
    signal,
    fetchImpl,
  });
}

export function fetchBotChatByScope(
  botId: string,
  contextScopeKey: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{chat: BotChatThread | null; messages: BotChatMessage[]}> {
  const params = new URLSearchParams({botId, contextScopeKey});
  return botRequest<{chat: BotChatThread | null; messages: BotChatMessage[]}>(
    `/chats/by-scope?${params.toString()}`,
    {
      method: 'GET',
      signal,
      fetchImpl,
    },
  );
}

export function unbindProviderChats(provider: BotProfile['agent'], signal: AbortSignal, fetchImpl?: BotsFetchLike) {
  return botRequest<{ok: true}>('/chats/unbind', {method: 'POST', body: {provider}, signal, fetchImpl});
}

export function updateBotChat(
  chatId: string,
  patch: {title?: string; codexThreadId?: string | null},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotChatThread> {
  return botRequest<BotChatThread>(`/chats/${encodeURIComponent(chatId)}`, {
    method: 'PATCH',
    body: patch,
    signal,
    fetchImpl,
  });
}

export function deleteBotChat(
  chatId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true}> {
  return botRequest<{ok: true}>(`/chats/${encodeURIComponent(chatId)}`, {
    method: 'DELETE',
    signal,
    fetchImpl,
  });
}

export function fetchBotChatMessages(
  chatId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{messages: BotChatMessage[]}> {
  return botRequest<{messages: BotChatMessage[]}>(`/chats/${encodeURIComponent(chatId)}/messages`, {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export function appendBotChatMessage(
  chatId: string,
  input: {
    role: 'user' | 'assistant' | 'system' | 'automation_result';
    content: string;
    status?: 'done' | 'error' | 'cancelled' | 'running';
    codexThreadId?: string | null;
    expectedProfileVersion?: number;
    automationResult?: BotAutomationResultNote | null;
    attachments?: BotChatAttachmentMeta[];
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{message: BotChatMessage; chat: BotChatThread}> {
  return botRequest<{message: BotChatMessage; chat: BotChatThread}>(
    `/chats/${encodeURIComponent(chatId)}/messages`,
    {
      method: 'POST',
      body: input,
      signal,
      fetchImpl,
    },
  );
}

export function markBotAutomationResultsRead(
  chatId: string,
  messageIds: readonly string[],
  readWith: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true; updatedCount?: number}> {
  return botRequest<{ok: true; updatedCount?: number}>(
    `/chats/${encodeURIComponent(chatId)}/mark-automation-read`,
    {
      method: 'POST',
      body: {messageIds: [...messageIds], readWith},
      signal,
      fetchImpl,
    },
  );
}

export function rewindBotChatMessages(
  chatId: string,
  input: {messageId: string; inclusive?: boolean},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{chat: BotChatThread; messages: BotChatMessage[]; deletedCount: number}> {
  return botRequest<{chat: BotChatThread; messages: BotChatMessage[]; deletedCount: number}>(
    `/chats/${encodeURIComponent(chatId)}/rewind`,
    {
      method: 'POST',
      body: input,
      signal,
      fetchImpl,
    },
  );
}

export function createBotAutomation(
  botId: string,
  input: {
    name: string;
    prompt?: string;
    kind?: 'crm_daily' | 'custom_prompt';
    scheduleKind?: 'daily' | 'manual' | 'interval';
    localTime?: string;
    intervalMinutes?: number | null;
    runIfChanged?: boolean;
    enabled?: boolean;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotAutomation> {
  return botRequest<BotAutomation>(`/profiles/${encodeURIComponent(botId)}/automations`, {
    method: 'POST',
    body: input,
    signal,
    fetchImpl,
  });
}

export function updateBotAutomation(
  automationId: string,
  patch: {
    name?: string;
    prompt?: string;
    scheduleKind?: 'daily' | 'manual' | 'interval';
    localTime?: string;
    intervalMinutes?: number | null;
    runIfChanged?: boolean;
    enabled?: boolean;
    lastStatus?: string;
    markRun?: boolean;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotAutomation> {
  return botRequest<BotAutomation>(`/automations/${encodeURIComponent(automationId)}`, {
    method: 'PATCH',
    body: patch,
    signal,
    fetchImpl,
  });
}

export function deleteBotAutomation(
  automationId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true}> {
  return botRequest<{ok: true}>(`/automations/${encodeURIComponent(automationId)}`, {
    method: 'DELETE',
    signal,
    fetchImpl,
  });
}

// ===== Wave 2: Document Revisions, Core Grants, Decisions, Unified Inbox, Tasks & Takeover =====

export function patchBotDocument(
  botId: string,
  req: BotDocPatchRequest,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotDocPatchResponse> {
  return botRequest<BotDocPatchResponse>(`/profiles/${encodeURIComponent(botId)}/documents`, {
    method: 'PATCH',
    body: req,
    signal,
    fetchImpl,
  });
}

export function listBotDocumentHistory(
  botId: string,
  kind: BotDocKind,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{entries: BotDocHistoryEntry[]}> {
  const params = new URLSearchParams({kind});
  return botRequest<{entries: BotDocHistoryEntry[]}>(
    `/profiles/${encodeURIComponent(botId)}/documents/history?${params.toString()}`,
    {
      method: 'GET',
      signal,
      fetchImpl,
    },
  );
}

export async function saveBotCoreGrants(
  botId: string,
  payload: {expectedScopeVersion: number; coreGrants: BotCoreGrants},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{bot: BotProfile; scopeVersion: number}> {
  const res = await botRequest<{bot: BotProfile; scopeVersion: number}>(
    `/profiles/${encodeURIComponent(botId)}/grants`,
    {
      method: 'PATCH',
      body: payload,
      signal,
      fetchImpl,
    },
  );
  dispatchBotsInvalidate('bots-core-grants');
  return res;
}

export function listBotDecisions(
  status?: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
  botId?: string,
): Promise<{decisions: BotDecisionRecord[]}> {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (botId) params.set('botId', botId);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return botRequest<{decisions: BotDecisionRecord[]}>(`/decisions${qs}`, {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export async function resolveBotDecision(
  id: string,
  req: BotResolveDecisionRequest,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotResolveDecisionResponse> {
  const res = await botRequest<BotResolveDecisionResponse>(
    `/decisions/${encodeURIComponent(id)}/resolve`,
    {
      method: 'POST',
      body: req,
      signal,
      fetchImpl,
    },
  );
  dispatchBotsInvalidate('bots-decision');
  return res;
}

export function fetchBotInbox(
  params?: {limit?: number; cursor?: string; botId?: string; silentThreadId?: string},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotInboxResponse> {
  const search = new URLSearchParams();
  if (params?.limit !== undefined) search.set('limit', String(params.limit));
  if (params?.cursor) search.set('cursor', params.cursor);
  if (params?.botId) search.set('botId', params.botId);
  if (params?.silentThreadId) search.set('silentThreadId', params.silentThreadId);
  const qs = search.toString();
  return botRequest<BotInboxResponse>(qs ? `/inbox?${qs}` : '/inbox', {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export async function markBotInboxItem(
  payload: {
    sourceKind: BotInboxSourceKind;
    sourceKey: string;
    sourceVersion: string;
    read?: boolean;
    notified?: boolean;
    resolution?: 'rejected';
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: boolean}> {
  const res = await botRequest<{ok: boolean}>('/inbox/mark', {
    method: 'POST',
    body: payload,
    signal,
    fetchImpl,
  });
  dispatchBotsInvalidate('bots-inbox');
  return res;
}

export async function triggerBotTask(
  payload: {
    operationId: string;
    botId: string;
    kind: BotTaskKind;
    sourceId?: string;
    force?: boolean;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{run: {id: string; kind: BotTaskKind; state: string}; deduplicated?: boolean}> {
  const res = await botRequest<{run: {id: string; kind: BotTaskKind; state: string}; deduplicated?: boolean}>(
    '/tasks/trigger',
    {
      method: 'POST',
      body: payload,
      signal,
      fetchImpl,
    },
  );
  dispatchBotsInvalidate('bots-task');
  return res;
}

export function fetchBotTakeoverAccounts(
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{accounts: BotAccountTakeoverConfig[]}> {
  return botRequest<{accounts: BotAccountTakeoverConfig[]}>('/takeover', {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export async function saveBotTakeoverAccount(
  accountId: string,
  payload: {
    expectedVersion: number;
    takeoverMode: ChatTakeoverMode;
    takeoverBotId?: string | null;
    takeoverPolicy?: Partial<ChatTakeoverPolicy>;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{account: BotAccountTakeoverConfig}> {
  const res = await botRequest<{account: BotAccountTakeoverConfig}>(
    `/takeover/${encodeURIComponent(accountId)}`,
    {
      method: 'PATCH',
      body: payload,
      signal,
      fetchImpl,
    },
  );
  dispatchBotsInvalidate('bots-takeover');
  return res;
}

export async function updateBotReplyDraftText(
  id: string,
  payload: {
    sourceKind: 'reply_reminder' | 'silent_outbox';
    expectedVersion: number;
    draftText: string;
    zhReference?: string;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true; id: string; version: number; draftText: string; zhReference: string}> {
  const res = await botRequest<{ok: true; id: string; version: number; draftText: string; zhReference: string}>(
    `/takeover/drafts/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
      signal,
      fetchImpl,
    },
  );
  dispatchBotsInvalidate('bots-inbox');
  return res;
}

export async function fetchLatestWorkspaceState(
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<WorkspaceStateSnapshot> {
  const raw = await stateRequest<WorkspaceStateSnapshot>({
    method: 'GET',
    signal,
    fetchImpl,
  });
  if (!raw || typeof raw !== 'object' || !Number.isSafeInteger(raw.revision) || raw.revision < 0) {
    throw new BotsRequestError(502, '保存服务返回的工作区状态无法识别，请重试。');
  }
  return {
    revision: raw.revision,
    data: raw.data ?? null,
  };
}

export async function applyOrderPrefillWorkspace(
  input: {
    baseRevision: number;
    data: Data;
    prefillRunId: string;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{revision: number; data: Data}> {
  const raw = await stateRequest<{revision?: number; data?: Data | null}>({
    method: 'PUT',
    body: {
      baseRevision: input.baseRevision,
      data: input.data,
      prefillRunId: input.prefillRunId,
    },
    signal,
    fetchImpl,
  });
  if (
    !raw ||
    typeof raw !== 'object' ||
    !Number.isSafeInteger(raw.revision) ||
    (raw.revision as number) <= input.baseRevision ||
    !raw.data
  ) {
    throw new BotsRequestError(502, '未能确认新订单已保存，请刷新状态核对后再操作。');
  }
  dispatchBotsInvalidate('bots-order-prefill-apply');
  return {
    revision: raw.revision as number,
    data: raw.data,
  };
}

export interface BotsSummaryState {
  pendingReviewCount: number;
  enabled: boolean;
  activeRunState: BotRunState | null;
  killSwitchDisabled: boolean;
  loading: boolean;
  loaded: boolean;
  error: string;
}

const EMPTY_SUMMARY_STATE: BotsSummaryState = {
  pendingReviewCount: 0,
  enabled: false,
  activeRunState: null,
  killSwitchDisabled: false,
  loading: false,
  loaded: false,
  error: '',
};

export interface BotsSummaryStore {
  getSnapshot(): BotsSummaryState;
  subscribe(listener: () => void): () => void;
  retain(options: {enabled: boolean; userKey?: string}): () => void;
  refresh(): Promise<void>;
  applyFromMe(me: Pick<BotMeResponse, 'pendingReviewCount' | 'policy' | 'activeRun' | 'killSwitch'>): void;
  setPendingReviewCount(count: number): void;
  reset(): void;
  dispose(): void;
}

export function createBotsSummaryStore(options?: {
  fetchImpl?: BotsFetchLike;
  getWindow?: () => BotsWindowLike | null | undefined;
  mutationBus?: Pick<WorkspaceMutationBus, 'subscribe'> | null;
}): BotsSummaryStore {
  const resolveWindow = options?.getWindow ?? defaultGetWindow;
  const fetchImpl = options?.fetchImpl;
  const mutationBus = options?.mutationBus === undefined ? workspaceMutationBus : options.mutationBus;
  const listeners = new Set<() => void>();
  const activeRetainers = new Map<symbol, {enabled: boolean; userKey: string}>();

  let state: BotsSummaryState = {...EMPTY_SUMMARY_STATE};
  let epoch = 0;
  let inFlight: AbortController | null = null;
  let lastUserKey = '';
  let windowBound = false;
  let unsubMutationBus: (() => void) | null = null;

  function emit(): void {
    for (const listener of [...listeners]) listener();
  }

  function setState(patch: Partial<BotsSummaryState>): void {
    const next = {...state, ...patch};
    if (
      next.pendingReviewCount === state.pendingReviewCount &&
      next.enabled === state.enabled &&
      next.activeRunState === state.activeRunState &&
      next.killSwitchDisabled === state.killSwitchDisabled &&
      next.loading === state.loading &&
      next.loaded === state.loaded &&
      next.error === state.error
    ) {
      return;
    }
    state = next;
    emit();
  }

  function currentAccess(): {allowed: boolean; userKey: string} {
    let allowed = false;
    let userKey = '';
    for (const entry of activeRetainers.values()) {
      if (entry.enabled) {
        allowed = true;
        if (entry.userKey) userKey = entry.userKey;
      }
    }
    return {allowed, userKey};
  }

  function abortInFlight(): void {
    if (inFlight) {
      inFlight.abort();
      inFlight = null;
    }
  }

  function reset(): void {
    epoch += 1;
    abortInFlight();
    lastUserKey = '';
    state = {...EMPTY_SUMMARY_STATE};
    emit();
  }

  async function refresh(): Promise<void> {
    const {allowed, userKey} = currentAccess();
    if (!allowed) {
      if (state.pendingReviewCount !== 0 || state.loaded || state.loading) {
        reset();
      }
      return;
    }
    abortInFlight();
    const controller = new AbortController();
    inFlight = controller;
    const runEpoch = epoch;
    lastUserKey = userKey;
    setState({loading: true, error: ''});
    try {
      const me = await fetchBotMe(controller.signal, fetchImpl);
      if (runEpoch !== epoch || controller.signal.aborted || !currentAccess().allowed) return;
      setState({
        pendingReviewCount: Math.max(0, Math.floor(me.pendingReviewCount || 0)),
        enabled: Boolean(me.policy?.enabled),
        activeRunState: me.activeRun?.state ?? null,
        killSwitchDisabled: Boolean(me.killSwitch?.disabled),
        loading: false,
        loaded: true,
        error: '',
      });
    } catch (err) {
      if (runEpoch !== epoch || controller.signal.aborted) return;
      const is403Or401 = err instanceof BotsRequestError && (err.status === 401 || err.status === 403);
      setState({
        ...(is403Or401 ? {pendingReviewCount: 0, enabled: false, activeRunState: null} : {}),
        loading: false,
        error: is403Or401 ? '' : readableError(err instanceof Error ? err.message : '', '暂时无法读取助理状态。'),
      });
    } finally {
      if (inFlight === controller) inFlight = null;
    }
  }

  const onSessionReset = () => {
    reset();
  };

  const onInvalidate = () => {
    const {allowed} = currentAccess();
    if (!allowed) return;
    void refresh();
  };

  function attachMutationBus(): void {
    if (unsubMutationBus || !mutationBus) return;
    unsubMutationBus = mutationBus.subscribe(
      () => {
        const win = resolveWindow();
        if (win?.dispatchEvent) {
          dispatchBotsInvalidate('workspace-mutated', win);
          if (!windowBound && currentAccess().allowed) {
            void refresh();
          }
        } else if (currentAccess().allowed) {
          void refresh();
        }
      },
      {scopes: ['bots']},
    );
  }

  function detachMutationBus(): void {
    if (!unsubMutationBus) return;
    const unsub = unsubMutationBus;
    unsubMutationBus = null;
    try {
      unsub();
    } catch {
      /* ignore */
    }
  }

  function attachWindowListeners(): void {
    attachMutationBus();
    if (windowBound) return;
    const win = resolveWindow();
    if (!win?.addEventListener) return;
    for (const evt of BOTS_SESSION_RESET_EVENTS) {
      win.addEventListener(evt, onSessionReset);
    }
    win.addEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    windowBound = true;
  }

  function detachWindowListeners(): void {
    detachMutationBus();
    if (!windowBound) return;
    const win = resolveWindow();
    if (win?.removeEventListener) {
      for (const evt of BOTS_SESSION_RESET_EVENTS) {
        win.removeEventListener(evt, onSessionReset);
      }
      win.removeEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    }
    windowBound = false;
  }

  attachWindowListeners();

  function retain({enabled, userKey = ''}: {enabled: boolean; userKey?: string}): () => void {
    const token = Symbol('bots-summary-retainer');
    activeRetainers.set(token, {enabled, userKey});
    const access = currentAccess();
    if (!access.allowed) {
      reset();
    } else if (userKey && lastUserKey && userKey !== lastUserKey) {
      reset();
      void refresh();
    } else if (!state.loaded && !state.loading) {
      void refresh();
    }
    return () => {
      activeRetainers.delete(token);
      if (!currentAccess().allowed) {
        reset();
      }
    };
  }

  function applyFromMe(me: Pick<BotMeResponse, 'pendingReviewCount' | 'policy' | 'activeRun' | 'killSwitch'>): void {
    if (!currentAccess().allowed && activeRetainers.size > 0) return;
    setState({
      pendingReviewCount: Math.max(0, Math.floor(me.pendingReviewCount || 0)),
      enabled: Boolean(me.policy?.enabled),
      activeRunState: me.activeRun?.state ?? null,
      killSwitchDisabled: Boolean(me.killSwitch?.disabled),
      loading: false,
      loaded: true,
      error: '',
    });
  }

  function setPendingReviewCount(count: number): void {
    if (!currentAccess().allowed && activeRetainers.size > 0) return;
    setState({
      pendingReviewCount: Math.max(0, Math.floor(count || 0)),
      loaded: true,
    });
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (listeners.size === 1) attachWindowListeners();
    return () => {
      listeners.delete(listener);
    };
  }

  function dispose(): void {
    listeners.clear();
    activeRetainers.clear();
    abortInFlight();
    detachWindowListeners();
    state = {...EMPTY_SUMMARY_STATE};
  }

  return {
    getSnapshot: () => state,
    subscribe,
    retain,
    refresh,
    applyFromMe,
    setPendingReviewCount,
    reset,
    dispose,
  };
}

export const botsSummaryStore = createBotsSummaryStore();

export function listBotPlans(chatId: string, signal?: AbortSignal) {
  return botRequest<{plans: BotOrchestrationPlan[]}>(`/plans?chatId=${encodeURIComponent(chatId)}`, {signal});
}

export function getBotPlan(id: string, signal?: AbortSignal) {
  return botRequest<BotOrchestrationPlan>(`/plans/${encodeURIComponent(id)}`, {signal});
}

async function changePlan(path: string, body: unknown, signal?: AbortSignal) {
  try {
    return await botRequest<BotOrchestrationPlan>(`/plans${path}`, {body, signal});
  } finally {
    dispatchBotsInvalidate('bots-plan');
  }
}

export function createBotPlan(request: BotCreatePlanRequest, signal?: AbortSignal) {
  return changePlan('', request, signal);
}

export function resolveBotPlan(id: string, request: BotResolveDecisionRequest, signal?: AbortSignal) {
  return changePlan(`/${encodeURIComponent(id)}/resolve`, request, signal);
}

export function executeBotPlan(id: string, signal?: AbortSignal) {
  return changePlan(`/${encodeURIComponent(id)}/execute`, {}, signal);
}

export function retryBotStep(id: string, stepIndex: number, signal?: AbortSignal) {
  return changePlan(`/${encodeURIComponent(id)}/steps/${stepIndex}/retry`, {}, signal);
}

export function pendingBotDecisions(module: BotQuickModule, objectId?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({module});
  if (objectId) query.set('objectId', objectId);
  return botRequest<BotPendingDecisions>(`/decisions/pending?${query}`, {signal});
}

export function previewBotQuickAction(request: BotQuickActionRequest, signal?: AbortSignal) {
  return botRequest<BotDiffPreview>('/quick-actions/preview', {body: request, signal});
}

export async function applyBotQuickAction(previewId: string, confirmed: true, signal?: AbortSignal) {
  const result = await botRequest<VelaCoreToolReceipt>('/quick-actions/apply', {body: {previewId, confirmed}, signal});
  workspaceMutationBus.emit({...result, mutatedScopes: result.mutatedScopes ?? [], at: new Date().toISOString()});
  dispatchBotsInvalidate('bots-quick-action');
  return result;
}
