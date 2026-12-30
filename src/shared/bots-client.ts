import {
  type BotAccountTakeoverConfig,
  type BotCrmUpdate,
  type BotCreateRunRequest,
  type BotCreateRunResponse,
  type BotCreatePlanRequest, type BotOrchestrationPlan, type BotPendingDecisions,
  type BotQuickActionRequest, type BotDiffPreview, type BotQuickModule,
  type BotDecisionRecord,
  type BotInboxResponse,
  type BotInboxSourceKind,
  type BotJobOrigin,
  type BotJobStatus,
  type BotMeResponse,
  type BotOrderPrefillProposal,
  type BotPolicy,
  type BotPolicyPatch,
  type BotPrefillsListResponse,
  type BotResolveDecisionRequest,
  type BotResolveDecisionResponse,
  type BotReviewResponse,
  type BotRunState,
  type BotRunSummary,
  type BotSilentFollowupsResponse,
  type BotTaskKind,
  type ChatTakeoverMode,
  type ChatTakeoverPolicy,
} from '../bot-types.ts';
import type {Data} from '../domain.ts';
import type {VelaCoreToolReceipt} from '../bot-tools.ts';
import {workspaceMutationBus, type WorkspaceMutationBus} from './mutation-events.ts';
import {readableError} from './ui-errors.ts';
import {
  BOTS_INVALIDATE_EVENT, BOTS_SESSION_RESET_EVENTS, BotsRequestError,
  botRequest, defaultGetWindow, dispatchBotsInvalidate, requestJson, stateRequest,
  type BotsFetchLike, type BotsWindowLike,
} from './bots-request.ts';

export {
  BOTS_INVALIDATE_EVENT, BOTS_SESSION_RESET_EVENTS, BotsRequestError,
  dispatchBotsInvalidate, generateBotOperationId, type BotsFetchLike, type BotsWindowLike,
} from './bots-request.ts';
export * from './bots-workspace-client.ts';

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

export interface WorkspaceStateSnapshot {
  revision: number;
  data: Data | null;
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
