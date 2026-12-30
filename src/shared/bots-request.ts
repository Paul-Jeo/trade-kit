import {isValidBotOperationId} from '../bot-types.ts';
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

export function defaultGetWindow(): BotsWindowLike | null {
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

export async function requestJson<T>(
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

export function botRequest<T>(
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

export function stateRequest<T>(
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
