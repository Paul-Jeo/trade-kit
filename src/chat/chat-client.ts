import type {
  ChatMessage,
  ChatThread,
  ChatTranslateResponse,
  WaAccount,
} from '../chat-types.ts';
import {readableError} from '../shared/ui-errors.ts';
import type {AccountWriteRecord, ThreadWriteRecord} from './chat-state.ts';

export const MAX_CHAT_SEARCH_LENGTH = 256;

export interface ThreadListFilter {
  limit?: number;
  offset?: number;
  memberId?: string;
  accountId?: string;
  q?: string;
  needsReply?: boolean;
}

export interface ThreadListResponse {
  threads: ChatThread[];
  hasMore: boolean;
}

export interface ThreadMessagesResponse {
  thread: ChatThread;
  messages: ChatMessage[];
  hasMore: boolean;
}

export type ChatWriteEvent =
  | {kind: 'account'; version: number; account: WaAccount}
  | {kind: 'thread'; version: number; thread: ChatThread};

interface PendingMutation {
  signature: string;
  promise: Promise<unknown>;
}

interface PendingMessageTranslation {
  signature: string;
  controller: AbortController;
  waiters: number;
  promise: Promise<ChatTranslateResponse>;
}

interface SessionWriteStore {
  accountVersion: number;
  threadVersion: number;
  accounts: Map<string, AccountWriteRecord>;
  threads: Map<string, ThreadWriteRecord>;
  listeners: Set<(event: ChatWriteEvent) => void>;
}

function createSessionWriteStore(): SessionWriteStore {
  return {
    accountVersion: 0,
    threadVersion: 0,
    accounts: new Map(),
    threads: new Map(),
    listeners: new Set(),
  };
}

const inFlightMutations = new Map<string, PendingMutation>();
const inFlightMessageTranslations = new Map<string, PendingMessageTranslation>();
let activeSessionScopeKey = '';
let activeSessionStore: SessionWriteStore = createSessionWriteStore();

function abortInFlightTranslations(): void {
  for (const entry of inFlightMessageTranslations.values()) {
    entry.controller.abort();
  }
  inFlightMessageTranslations.clear();
}

export function clearChatSessionState(): void {
  activeSessionScopeKey = '';
  activeSessionStore = createSessionWriteStore();
  inFlightMutations.clear();
  abortInFlightTranslations();
}

function ensureSessionStore(scopeKey: string): SessionWriteStore {
  const normalized = scopeKey || 'default';
  if (activeSessionScopeKey !== normalized) {
    activeSessionScopeKey = normalized;
    activeSessionStore = createSessionWriteStore();
    inFlightMutations.clear();
    abortInFlightTranslations();
  }
  return activeSessionStore;
}

export function syncChatSessionScope(scopeKey: string): void {
  if (!scopeKey) {
    clearChatSessionState();
    return;
  }
  ensureSessionStore(scopeKey);
}

export function getAccountWriteVersion(scopeKey: string): number {
  return ensureSessionStore(scopeKey).accountVersion;
}

export function getThreadWriteVersion(scopeKey: string): number {
  return ensureSessionStore(scopeKey).threadVersion;
}

export function getAccountWriteRecords(scopeKey: string): ReadonlyMap<string, AccountWriteRecord> {
  return ensureSessionStore(scopeKey).accounts;
}

export function getThreadWriteRecords(scopeKey: string): ReadonlyMap<string, ThreadWriteRecord> {
  return ensureSessionStore(scopeKey).threads;
}

export function subscribeChatWrites(
  scopeKey: string,
  listener: (event: ChatWriteEvent) => void,
): () => void {
  const store = ensureSessionStore(scopeKey);
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
}

function recordAccountWrite(store: SessionWriteStore, account: WaAccount): void {
  if (activeSessionStore !== store) return;
  const version = ++store.accountVersion;
  store.accounts.set(account.id, {version, account});
  const event: ChatWriteEvent = {kind: 'account', version, account};
  for (const listener of store.listeners) listener(event);
}

function recordThreadWrite(store: SessionWriteStore, thread: ChatThread): void {
  if (activeSessionStore !== store) return;
  const version = ++store.threadVersion;
  store.threads.set(thread.id, {version, thread});
  const event: ChatWriteEvent = {kind: 'thread', version, thread};
  for (const listener of store.listeners) listener(event);
}

if (typeof window !== 'undefined') {
  window.addEventListener('trade-kit-session-expired', clearChatSessionState);
}

export function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

export function buildThreadsQuery(filter: ThreadListFilter): string {
  const params = new URLSearchParams();
  params.set('limit', String(filter.limit ?? 50));
  params.set('offset', String(filter.offset ?? 0));
  if (filter.memberId) params.set('memberId', filter.memberId);
  if (filter.accountId) params.set('accountId', filter.accountId);
  const query = filter.q?.trim().slice(0, MAX_CHAT_SEARCH_LENGTH);
  if (query) params.set('q', query);
  if (filter.needsReply) params.set('needsReply', '1');
  return params.toString();
}

function runExclusiveMutation<T>(
  entityKey: string,
  signature: string,
  fn: () => Promise<T>,
): Promise<T> {
  const existing = inFlightMutations.get(entityKey);
  if (existing) {
    if (existing.signature === signature) {
      return existing.promise as Promise<T>;
    }
    return Promise.reject(new Error('上一步操作尚未完成，请稍后刷新重试'));
  }
  const promise = fn().finally(() => {
    if (inFlightMutations.get(entityKey)?.promise === promise) {
      inFlightMutations.delete(entityKey);
    }
  });
  inFlightMutations.set(entityKey, {signature, promise});
  return promise;
}

async function chatRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    signal?: AbortSignal;
    fallback: string;
    rateLimitFallback?: string;
  },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      headers: options.body === undefined ? undefined : {'Content-Type': 'application/json'},
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error(readableError(error instanceof Error ? error.message : '', options.fallback));
  }

  if (response.status === 401) {
    clearChatSessionState();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('trade-kit-session-expired'));
    }
  }

  let data: Record<string, unknown> | null = null;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }

  if (!response.ok) {
    const fallback =
      response.status === 429
        ? options.rateLimitFallback ?? '操作过于频繁，请一分钟后再试。'
        : options.fallback;
    throw new Error(readableError(data?.error, fallback));
  }
  if (!data) {
    throw new Error(options.fallback);
  }
  return data as T;
}

export async function fetchChatAccounts(signal?: AbortSignal): Promise<WaAccount[]> {
  const result = await chatRequest<{accounts: WaAccount[]}>('/api/chat/accounts', {
    signal,
    fallback: '读取账号列表失败，请稍后重试。',
  });
  return result.accounts;
}

export function updateWaAccountStatus(
  id: string,
  status: 'active' | 'disabled',
  memberId?: string,
  scopeKey = activeSessionScopeKey || 'default',
): Promise<WaAccount> {
  const store = ensureSessionStore(scopeKey);
  const signature = JSON.stringify({status, memberId: memberId ?? null});
  return runExclusiveMutation(`${activeSessionScopeKey}:account-status:${id}`, signature, async () => {
    const payload = memberId ? {status, memberId} : {status};
    const result = await chatRequest<{account: WaAccount}>(
      `/api/chat/accounts/${encodeURIComponent(id)}/status`,
      {
        method: 'POST',
        body: payload,
        fallback: status === 'active' ? '启用账号失败，请稍后重试。' : '停用账号失败，请稍后重试。',
      },
    );
    recordAccountWrite(store, result.account);
    return result.account;
  });
}

export function fetchChatThreads(
  filter: ThreadListFilter,
  signal?: AbortSignal,
): Promise<ThreadListResponse> {
  return chatRequest<ThreadListResponse>(`/api/chat/threads?${buildThreadsQuery(filter)}`, {
    signal,
    fallback: '读取会话列表失败，请稍后重试。',
  });
}

export function fetchThreadMessages(
  threadId: string,
  page: {limit?: number; offset?: number} = {},
  signal?: AbortSignal,
): Promise<ThreadMessagesResponse> {
  const params = new URLSearchParams({
    limit: String(page.limit ?? 50),
    offset: String(page.offset ?? 0),
  });
  return chatRequest<ThreadMessagesResponse>(
    `/api/chat/threads/${encodeURIComponent(threadId)}/messages?${params.toString()}`,
    {
      signal,
      fallback: '读取聊天记录失败，请稍后重试。',
    },
  );
}

export function linkThreadCustomer(
  threadId: string,
  customerId: string | null,
  scopeKey = activeSessionScopeKey || 'default',
): Promise<ChatThread> {
  const store = ensureSessionStore(scopeKey);
  const signature = JSON.stringify({customerId});
  return runExclusiveMutation(`${activeSessionScopeKey}:link-customer:${threadId}`, signature, async () => {
    const result = await chatRequest<{thread: ChatThread}>(
      `/api/chat/threads/${encodeURIComponent(threadId)}/link-customer`,
      {
        method: 'POST',
        body: {customerId},
        fallback: customerId ? '关联客户失败，请稍后重试。' : '解除关联失败，请稍后重试。',
      },
    );
    recordThreadWrite(store, result.thread);
    return result.thread;
  });
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

export interface TranslateMessageOptions {
  targetLang?: string;
  force?: boolean;
  signal?: AbortSignal;
}

export function translateChatMessage(
  messageId: string,
  options: TranslateMessageOptions = {},
): Promise<ChatTranslateResponse> {
  const {targetLang = 'zh', force = false, signal} = options;
  if (signal?.aborted) return Promise.reject(createAbortError());

  const scope = activeSessionScopeKey || 'default';
  const key = `${scope}:translate-message:${messageId}`;
  const signature = `${targetLang}:${force ? '1' : '0'}`;
  let entry = inFlightMessageTranslations.get(key);

  if (entry) {
    if (entry.signature !== signature) {
      return Promise.reject(new Error('该消息正在翻译中，请稍候。'));
    }
  } else {
    const controller = new AbortController();
    const body = {
      mode: 'message' as const,
      messageId,
      targetLang,
      ...(force ? {force: true} : {}),
    };
    const promise = chatRequest<ChatTranslateResponse>('/api/chat/translate', {
      method: 'POST',
      body,
      signal: controller.signal,
      fallback: '翻译消息失败，请稍后重试。',
      rateLimitFallback: '翻译次数过多，请一分钟后再试。',
    }).finally(() => {
      if (inFlightMessageTranslations.get(key)?.promise === promise) {
        inFlightMessageTranslations.delete(key);
      }
    });
    entry = {signature, controller, waiters: 0, promise};
    inFlightMessageTranslations.set(key, entry);
  }

  const activeEntry = entry;
  activeEntry.waiters += 1;

  if (!signal) {
    return activeEntry.promise.finally(() => {
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
    });
  }

  return new Promise<ChatTranslateResponse>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (activeEntry.waiters === 0) {
        activeEntry.controller.abort();
        if (inFlightMessageTranslations.get(key) === activeEntry) {
          inFlightMessageTranslations.delete(key);
        }
      }
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, {once: true});
    activeEntry.promise.then(
      value => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

export interface TranslateDraftOptions {
  text: string;
  targetLang: string;
  threadId?: string;
  includeBackTranslation?: boolean;
  signal?: AbortSignal;
}

export function translateChatDraft(
  options: TranslateDraftOptions,
): Promise<ChatTranslateResponse> {
  const {text, targetLang, threadId, includeBackTranslation = true, signal} = options;
  return chatRequest<ChatTranslateResponse>('/api/chat/translate', {
    method: 'POST',
    body: {
      mode: 'draft' as const,
      text,
      targetLang,
      ...(threadId ? {threadId} : {}),
      includeBackTranslation,
    },
    signal,
    fallback: '翻译草稿失败，请稍后重试。',
    rateLimitFallback: '翻译次数过多，请一分钟后再试。',
  });
}
