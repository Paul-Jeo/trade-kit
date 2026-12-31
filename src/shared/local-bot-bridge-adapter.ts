import {
  idleBotDesktopStatus,
  idleProviderAccountsState,
  type BotChatSuggestInput,
  type BotChatSuggestResult,
  type BotChatTurnEvent,
  type BotChatTurnInput,
  type BotChatTurnResult,
  type BotDesktopBridge,
  type BotDesktopStatus,
  type BotProgressEvent,
  type BotProviderAccountsState,
  type BotProviderId,
  type BotReasoningEffort,
  type BotSaveProviderApiAccountInput,
} from '../bot-desktop-bridge.ts';
import {attachmentMeta, limitBotImages} from '../bot-attachments.ts';

export interface LocalBridgeStatusPayload {
  available: true;
  bridgeVersion: number;
  cliProviders?: Array<{
    id: BotProviderId;
    name: string;
    installed: boolean;
    version: string | null;
    command: string | null;
    loggedIn: boolean;
  }>;
  desktopStatus?: BotDesktopStatus;
}

export interface LocalBridgeWindowLike {
  location?: {hostname?: string};
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const BASE_PATH = '/api/local-bot-bridge';

export function isLoopbackBrowserWindow(win?: LocalBridgeWindowLike | null): boolean {
  const host = win?.location?.hostname?.toLowerCase() ?? '';
  return LOOPBACK_HOSTNAMES.has(host);
}

export async function probeLocalBotBridge(
  fetcher: typeof fetch = globalThis.fetch,
): Promise<LocalBridgeStatusPayload | null> {
  if (typeof fetcher !== 'function') return null;
  try {
    const res = await fetcher(`${BASE_PATH}/status`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {Accept: 'application/json'},
    });
    if (res.status !== 200) return null;
    const ct = res.headers?.get?.('content-type') ?? '';
    if (ct && !ct.toLowerCase().includes('application/json')) return null;
    const data = (await res.json()) as Partial<LocalBridgeStatusPayload> | null;
    if (
      !data ||
      typeof data !== 'object' ||
      data.available !== true ||
      typeof data.bridgeVersion !== 'number' ||
      !Number.isInteger(data.bridgeVersion) ||
      data.bridgeVersion < 1
    ) {
      return null;
    }
    return data as LocalBridgeStatusPayload;
  } catch {
    return null;
  }
}

async function readApiJson<T>(res: Response, fallbackMessage: string): Promise<T> {
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    if (!res.ok) throw new Error(fallbackMessage);
    throw new Error('本机 CLI 桥接返回了无效响应');
  }
  if (!res.ok) {
    const errText =
      parsed && typeof parsed === 'object' && typeof (parsed as {error?: unknown}).error === 'string'
        ? (parsed as {error: string}).error
        : fallbackMessage;
    throw new Error(errText);
  }
  return parsed as T;
}

export function localTurnBody(input: BotChatTurnInput, runId: string) {
  const {attachments, ...turn} = input;
  const files = attachments && limitBotImages(attachments, true).map(item => ({
    ...attachmentMeta(item), textExcerpt: item.textExcerpt,
  }));
  const request = {...turn, runId, stream: true, persistReply: false, attachments: files};
  const encoder = new TextEncoder();
  const fits = (body: string) => encoder.encode(body).length <= 262_144;
  let body = JSON.stringify(request);
  if (files?.length) {
    while (!fits(body) && request.priorMessages?.length) {
      request.priorMessages = request.priorMessages.slice(1);
      body = JSON.stringify(request);
    }
    for (let limit = 8192; !fits(body) && limit >= 256; limit /= 2) {
      for (const file of files) {
        if (file.textExcerpt && file.textExcerpt.length > limit) {
          file.textExcerpt = file.textExcerpt.slice(0, limit) + '\n【本轮内容较长，摘录已缩短】';
        }
      }
      body = JSON.stringify(request);
    }
    if (!fits(body)) throw new Error('本轮文字过多，请缩短消息后重试。');
  }
  return body;
}

export function createLocalHttpBotBridge(
  initialPayload: LocalBridgeStatusPayload,
  options?: {fetcher?: typeof fetch; session?: AbortSignal},
): BotDesktopBridge {
  const fetcher = options?.fetcher ?? globalThis.fetch;
  const turns = new Map<string, AbortController>();
  const statusListeners = new Set<(status: BotDesktopStatus) => void>();
  const progressListeners = new Set<(event: BotProgressEvent) => void>();
  const providerListeners = new Set<(state: BotProviderAccountsState) => void>();
  const chatEventListeners = new Set<(event: BotChatTurnEvent) => void>();

  let cachedStatus: BotDesktopStatus = initialPayload.desktopStatus ?? {
    ...idleBotDesktopStatus(1),
    available: true,
    cliState: 'ready',
    cliPathVerified: true,
    isolatedHomeReady: true,
    lastCheckedAt: new Date().toISOString(),
  };

  const emitStatus = (next: BotDesktopStatus) => {
    cachedStatus = next;
    for (const cb of [...statusListeners]) cb(next);
  };

  const emitProviders = (next: BotProviderAccountsState) => {
    for (const cb of [...providerListeners]) cb(next);
  };

  const emitChatEvent = (ev: BotChatTurnEvent) => {
    for (const cb of [...chatEventListeners]) cb(ev);
  };

  const postJson = async <T>(path: string, body: unknown, fallbackError: string): Promise<T> => {
    const res = await fetcher(`${BASE_PATH}${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      signal: options?.session,
      headers: {'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify(body ?? {}),
    });
    return readApiJson<T>(res, fallbackError);
  };

  async function fetchStatus(): Promise<BotDesktopStatus> {
    const probed = await probeLocalBotBridge(fetcher);
    if (probed?.desktopStatus) {
      emitStatus(probed.desktopStatus);
      return probed.desktopStatus;
    }
    if (probed) {
      const next: BotDesktopStatus = {...cachedStatus, available: true, lastCheckedAt: new Date().toISOString()};
      emitStatus(next);
      return next;
    }
    throw new Error('本机 CLI 桥接已断开，请刷新后重试。');
  }

  async function getProviderAccounts(): Promise<BotProviderAccountsState> {
    const res = await fetcher(`${BASE_PATH}/providers`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {Accept: 'application/json'},
    });
    const next = await readApiJson<BotProviderAccountsState>(res, '暂时无法读取本地 AI 提供商账号状态');
    emitProviders(next);
    return next;
  }

  async function refreshProviderAccounts(input?: {provider?: BotProviderId}): Promise<BotProviderAccountsState> {
    const next = await postJson<BotProviderAccountsState>(
      '/providers/refresh',
      input ?? {},
      '未能刷新本地 CLI 与模型列表',
    );
    emitProviders(next);
    return next;
  }

  async function mutateAccount(body: Record<string, unknown>, fallbackError: string): Promise<BotProviderAccountsState> {
    const next = await postJson<BotProviderAccountsState>('/providers/account', body, fallbackError);
    emitProviders(next);
    return next;
  }

  async function removeProviderAccount(input: {
    provider: BotProviderId;
    accountId: string;
  }): Promise<BotProviderAccountsState> {
    const qs = `?provider=${encodeURIComponent(input.provider)}`;
    const res = await fetcher(`${BASE_PATH}/providers/account/${encodeURIComponent(input.accountId)}${qs}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: {Accept: 'application/json'},
    });
    const next = await readApiJson<BotProviderAccountsState>(res, '未能移除该本地账号');
    emitProviders(next);
    return next;
  }

  async function startBotChatTurn(input: BotChatTurnInput): Promise<BotChatTurnResult> {
    const runId = crypto.randomUUID();
    const controller = new AbortController();
    turns.set(runId, controller);
    const signal = options?.session ? AbortSignal.any([options.session, controller.signal]) : controller.signal;
    try {
      return await readTurn(input, runId, signal);
    } catch (error) {
      if (!signal.aborted) throw error;
      return {ok: false, runId, chatId: input.chatId, codexThreadId: input.codexThreadId ?? null,
        text: '', code: 'cancelled', error: '已停止生成。'};
    } finally {
      turns.delete(runId);
    }
  }

  async function readTurn(input: BotChatTurnInput, runId: string, signal: AbortSignal): Promise<BotChatTurnResult> {
    const res = await fetcher(`${BASE_PATH}/run`, {
      signal,
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      // BotsPage & GlobalBotContext persist assistant messages via appendBotChatMessage themselves.
      body: localTurnBody(input, runId),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => null) as {error?: string; code?: BotChatTurnResult['code']} | null;
      return {
        ok: false,
        runId: '',
        chatId: input.chatId,
        codexThreadId: input.codexThreadId ?? null,
        text: '',
        code: errData?.code ?? 'error',
        error: errData?.error || '本地 CLI 执行失败，请重试。',
      };
    }

    const ct = (res.headers?.get?.('content-type') ?? '').toLowerCase();
    if (!ct.includes('text/event-stream') || !res.body) {
      return readApiJson<BotChatTurnResult>(res, '本地 CLI 执行失败，请重试。');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: BotChatTurnResult | null = null;

    const dispatchBlock = (block: string) => {
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) return;
      try {
        const parsed = JSON.parse(dataLines.join('\n')) as unknown;
        if (eventName === 'turn' && parsed && typeof parsed === 'object') {
          emitChatEvent(parsed as BotChatTurnEvent);
        } else if (eventName === 'result' && parsed && typeof parsed === 'object') {
          finalResult = parsed as BotChatTurnResult;
        }
      } catch {
        /* ignore malformed SSE frame */
      }
    };

    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        buffer = (buffer + decoder.decode(value, {stream: true})).replace(/\r\n/g, '\n');
        let idx = buffer.indexOf('\n\n');
        while (idx >= 0) {
          dispatchBlock(buffer.slice(0, idx));
          buffer = buffer.slice(idx + 2);
          idx = buffer.indexOf('\n\n');
        }
      }
      buffer += decoder.decode().replace(/\r\n/g, '\n');
      if (buffer.trim()) dispatchBlock(buffer);
    } finally {
      reader.releaseLock();
    }

    return (
      finalResult ?? {
        ok: false,
        runId: '',
        chatId: input.chatId,
        codexThreadId: input.codexThreadId ?? null,
        text: '',
        code: 'error',
        error: '本地 CLI 流式回复意外中断，请重试。',
      }
    );
  }

  async function cancelRun(runId?: string): Promise<{ok: boolean; cancelled: boolean}> {
    const target = runId ?? (turns.size === 1 ? turns.keys().next().value : undefined);
    if (!target) return {ok: true, cancelled: false};
    const local = turns.get(target);
    if (local) {
      local.abort();
      return {ok: true, cancelled: true};
    }
    try {
      return await postJson<{ok: boolean; cancelled: boolean}>('/cancel', {runId: target}, '取消失败');
    } catch {
      return {ok: false, cancelled: false};
    }
  }

  async function runChatSuggest(input: BotChatSuggestInput): Promise<BotChatSuggestResult> {
    try {
      return await postJson<BotChatSuggestResult>('/suggest', input, '回复建议生成失败，请重试。');
    } catch (err) {
      return {
        ok: false,
        runId: input.runId ?? '',
        provider: input.provider ?? 'codex',
        model: input.model ?? '',
        accountId: input.accountId ?? null,
        error: err instanceof Error ? err.message : '回复建议生成失败，请重试。',
      };
    }
  }

  return {
    getStatus: fetchStatus,
    checkCli: async () => {
      await refreshProviderAccounts().catch(() => idleProviderAccountsState());
      return fetchStatus();
    },
    setDefaultEffort: async (effort: BotReasoningEffort) => {
      const next = {...cachedStatus, defaultEffort: effort};
      emitStatus(next);
      return next;
    },
    startSmokeTest: async () => ({
      ok: false,
      runId: '',
      phase: 'failed',
      durationMs: 0,
      timings: {resolveMs: 0, startupMs: 0, totalMs: 0},
      output: null,
      error: '浏览器模式不支持隔离自检，请直接在对话或设置中测试本地 CLI。',
    }),
    cancelRun,
    revokeDevice: async () => cachedStatus,
    onStatus: cb => {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    onProgress: cb => {
      progressListeners.add(cb);
      return () => progressListeners.delete(cb);
    },
    getProviderAccounts,
    refreshProviderAccounts,
    setAutoSwitchEnabled: enabled => mutateAccount({action: 'auto_switch', enabled}, '未能保存自动切换设置'),
    selectProviderAccount: input => mutateAccount({action: 'select', ...input}, '未能切换当前账号'),
    reorderProviderAccounts: input => mutateAccount({action: 'reorder', ...input}, '未能保存账号顺序'),
    togglePauseProviderAccount: input => mutateAccount({action: 'pause', ...input}, '未能更新账号暂停状态'),
    saveProviderApiAccount: (input: BotSaveProviderApiAccountInput) =>
      mutateAccount({action: 'save', ...input}, '未能保存本地 API 账号'),
    removeProviderAccount,
    renameProviderAccount: input => mutateAccount({action: 'rename', ...input}, '未能重命名账号'),
    updateProviderConfig: input => mutateAccount({action: 'config', ...input}, '未能保存提供商配置'),
    onProviderAccounts: cb => {
      providerListeners.add(cb);
      return () => providerListeners.delete(cb);
    },
    startBotChatTurn,
    cancelBotChatTurn: cancelRun,
    onBotChatEvent: cb => {
      chatEventListeners.add(cb);
      return () => chatEventListeners.delete(cb);
    },
    runChatSuggest,
    cancelChatSuggest: id => id ? cancelRun(id) : Promise.resolve({ok: true, cancelled: false}),
  };
}
