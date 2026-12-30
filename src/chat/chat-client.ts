import type {
  ChatAccountPatchRequest,
  ChatActivity,
  ChatReminder,
  ChatCustomer,
  ChatCustomerContextResponse,
  ChatMessage,
  ChatPlatform,
  ChatQuickCreateCustomerRequest,
  ChatSuggestCommitRequest,
  ChatSuggestPrepareResponse,
  ChatSuggestRequest,
  ChatSuggestionRecord,
  ChatThread,
  ChatTranslateResponse,
  ChatTranslateTone,
  WaAccount,
} from '../chat-types.ts';
import type {Customer} from '../domain.ts';
import {readableError} from '../shared/ui-errors.ts';
import type {AccountWriteRecord, ThreadWriteRecord} from './chat-state.ts';

export const MAX_CHAT_SEARCH_LENGTH = 256;

export interface ThreadListFilter {
  limit?: number;
  offset?: number;
  platform?: ChatPlatform;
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

export interface SuggestionWriteRecord {
  version: number;
  suggestion: ChatSuggestionRecord;
}

export interface QuickCreateCustomerResponse {
  thread: ChatThread;
  customer: ChatCustomer & Partial<Customer>;
}

export type ChatWriteEvent =
  | {kind: 'account'; version: number; account: WaAccount}
  | {kind: 'thread'; version: number; thread: ChatThread}
  | {kind: 'suggestion'; version: number; suggestion: ChatSuggestionRecord};

export class ChatApiError extends Error {
  readonly status: number;
  readonly retryAfterSec: number | null;

  constructor(status: number, message: string, options?: {retryAfterSec?: number | null}) {
    super(message);
    this.name = 'ChatApiError';
    this.status = status;
    this.retryAfterSec = options?.retryAfterSec ?? null;
  }
}

export function parseRetryAfterSeconds(
  header: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (typeof header !== 'string') return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : null;
  }
  const targetMs = Date.parse(trimmed);
  if (!Number.isFinite(targetMs)) return null;
  return Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
}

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

interface PendingSuggestionRequest {
  signature: string;
  controller: AbortController;
  waiters: number;
  promise: Promise<ChatSuggestionRecord>;
}

interface PendingAdoptWaiter {
  seq: number;
  resolve: (record: ChatSuggestionRecord) => void;
  reject: (error: unknown) => void;
}

interface AdoptQueueEntry {
  key: string;
  store: SessionWriteStore;
  suggestionId: string;
  latestSeq: number;
  activeIndex: number | null;
  queued: {seq: number; adoptedIndex: number; signal?: AbortSignal} | null;
  running: boolean;
  waiters: PendingAdoptWaiter[];
}

interface SessionWriteStore {
  accountVersion: number;
  threadVersion: number;
  suggestionVersion: number;
  accounts: Map<string, AccountWriteRecord>;
  threads: Map<string, ThreadWriteRecord>;
  suggestions: Map<string, SuggestionWriteRecord>;
  listeners: Set<(event: ChatWriteEvent) => void>;
}

function createSessionWriteStore(): SessionWriteStore {
  return {
    accountVersion: 0,
    threadVersion: 0,
    suggestionVersion: 0,
    accounts: new Map(),
    threads: new Map(),
    suggestions: new Map(),
    listeners: new Set(),
  };
}

const inFlightMutations = new Map<string, PendingMutation>();
const inFlightMessageTranslations = new Map<string, PendingMessageTranslation>();
const inFlightSuggestions = new Map<string, PendingSuggestionRequest>();
const adoptQueues = new Map<string, AdoptQueueEntry>();
let sessionController = new AbortController();
let activeSessionScopeKey = '';
let activeSessionStore: SessionWriteStore = createSessionWriteStore();

function abortInFlightTranslations(): void {
  for (const entry of inFlightMessageTranslations.values()) {
    entry.controller.abort();
  }
  inFlightMessageTranslations.clear();
}

function abortInFlightSuggestions(): void {
  for (const entry of inFlightSuggestions.values()) {
    entry.controller.abort();
  }
  inFlightSuggestions.clear();
}

export function clearChatSessionState(): void {
  const previous = sessionController;
  sessionController = new AbortController();
  activeSessionScopeKey = '';
  activeSessionStore.accounts.clear();
  activeSessionStore.threads.clear();
  activeSessionStore.suggestions.clear();
  activeSessionStore.listeners.clear();
  activeSessionStore = createSessionWriteStore();
  inFlightMutations.clear();
  for (const entry of adoptQueues.values()) {
    entry.queued = null;
    for (const waiter of entry.waiters.splice(0)) waiter.reject(createAbortError());
  }
  adoptQueues.clear();
  previous.abort();
  abortInFlightTranslations();
  abortInFlightSuggestions();
}

function ensureSessionStore(scopeKey: string): SessionWriteStore {
  const normalized = scopeKey || 'default';
  if (activeSessionScopeKey !== normalized) {
    clearChatSessionState();
    activeSessionScopeKey = normalized;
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

export function getSuggestionWriteVersion(scopeKey: string): number {
  return ensureSessionStore(scopeKey).suggestionVersion;
}

export function getAccountWriteRecords(scopeKey: string): ReadonlyMap<string, AccountWriteRecord> {
  return ensureSessionStore(scopeKey).accounts;
}

export function getThreadWriteRecords(scopeKey: string): ReadonlyMap<string, ThreadWriteRecord> {
  return ensureSessionStore(scopeKey).threads;
}

export function getSuggestionWriteRecords(
  scopeKey: string,
): ReadonlyMap<string, SuggestionWriteRecord> {
  return ensureSessionStore(scopeKey).suggestions;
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

function recordSuggestionWrite(store: SessionWriteStore, suggestion: ChatSuggestionRecord): void {
  if (activeSessionStore !== store) return;
  const version = ++store.suggestionVersion;
  store.suggestions.set(suggestion.id, {version, suggestion});
  const event: ChatWriteEvent = {kind: 'suggestion', version, suggestion};
  for (const listener of store.listeners) listener(event);
}

export function commitSuggestionWrite(
  suggestion: ChatSuggestionRecord,
  scopeKey = activeSessionScopeKey || 'default',
): void {
  const store = ensureSessionStore(scopeKey);
  recordSuggestionWrite(store, suggestion);
}

if (typeof window !== 'undefined') {
  window.addEventListener('trade-kit-session-expired', clearChatSessionState);
  window.addEventListener('trade-kit-session-changed', clearChatSessionState);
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
  if (filter.platform) params.set('platform', filter.platform);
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
    method?: 'GET' | 'POST' | 'PATCH';
    body?: unknown;
    signal?: AbortSignal;
    fallback: string;
    rateLimitFallback?: string;
  },
): Promise<T> {
  let response: Response;
  const session = sessionController.signal;
  const signal = options.signal ? AbortSignal.any([session, options.signal]) : session;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      headers: options.body === undefined ? undefined : {'Content-Type': 'application/json'},
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error(readableError(error instanceof Error ? error.message : '', options.fallback));
  }

  signal.throwIfAborted();
  if (response.status === 401) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('trade-kit-session-expired'));
    }
    if (!session.aborted) clearChatSessionState();
    throw new ChatApiError(401, '请先登录');
  }

  let data: Record<string, unknown> | null = null;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }

  signal.throwIfAborted();
  if (!response.ok) {
    const fallback =
      response.status === 429
        ? options.rateLimitFallback ?? '操作过于频繁，请一分钟后再试。'
        : options.fallback;
    const headerRetryAfter = parseRetryAfterSeconds(response.headers?.get?.('Retry-After'));
    const bodyRetryAfter =
      typeof data?.retryAfterSec === 'number' && Number.isFinite(data.retryAfterSec) && data.retryAfterSec >= 0
        ? Math.ceil(data.retryAfterSec)
        : null;
    const retryAfterSec = headerRetryAfter ?? bodyRetryAfter;
    throw new ChatApiError(response.status, readableError(data?.error, fallback), {retryAfterSec});
  }
  if (!data) {
    throw new Error(options.fallback);
  }
  return data as T;
}

export async function fetchChatAccounts(
  signal?: AbortSignal,
  platform?: ChatPlatform,
): Promise<WaAccount[]> {
  const path = platform
    ? `/api/chat/accounts?platform=${encodeURIComponent(platform)}`
    : '/api/chat/accounts';
  const result = await chatRequest<{accounts: WaAccount[]}>(path, {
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

export function setReminderPolicy(account: WaAccount, enabled: boolean, scopeKey: string) {
  const store = ensureSessionStore(scopeKey);
  const body = {enabled, delaySeconds: account.reminderDelaySeconds ?? 600};
  return runExclusiveMutation(`${scopeKey}:account-status:${account.id}`, JSON.stringify(body), async () => {
    const result = await chatRequest<{account: WaAccount}>(`/api/chat/accounts/${account.id}/reminder-policy`, {
      method: 'POST', body, fallback: '未能更改提醒设置，请重试。',
    });
    recordAccountWrite(store, result.account);
  });
}

export function patchChatAccount(
  accountId: string,
  patch: ChatAccountPatchRequest,
  scopeKey = activeSessionScopeKey || 'default',
  signal?: AbortSignal,
): Promise<WaAccount> {
  const store = ensureSessionStore(scopeKey);
  const signature = JSON.stringify(patch);
  return runExclusiveMutation(`${scopeKey}:account-patch:${accountId}`, signature, async () => {
    const result = await chatRequest<{account: WaAccount}>(
      `/api/chat/accounts/${encodeURIComponent(accountId)}`,
      {
        method: 'PATCH',
        body: patch,
        signal,
        fallback: '保存账号设置失败，请稍后重试。',
      },
    );
    recordAccountWrite(store, result.account);
    return result.account;
  });
}

export async function fetchReminders(signal: AbortSignal) {
  const result = await chatRequest<{reminders: ChatReminder[]}>('/api/chat/reminders', {
    signal, fallback: '读取提醒失败，请重试。',
  });
  return result.reminders;
}

export function reportChatActivity(threadId: string, kind: ChatActivity) {
  return chatRequest<{activityEpoch: number}>(`/api/chat/threads/${encodeURIComponent(threadId)}/activity`, {
    method: 'POST', body: {kind}, fallback: '未能暂停会话提醒，请重试。',
  });
}

export async function reminderAction(id: string, action: 'draft' | 'dismiss') {
  const result = await chatRequest<{reminder: Pick<ChatReminder, 'id' | 'activityEpoch' | 'draftText' | 'draftLang' | 'draftSource' | 'draftVersion'>}>(
    `/api/chat/reminders/${encodeURIComponent(id)}/${action}`,
    {method: 'POST', body: {}, fallback: action === 'draft' ? '生成草稿失败，请重试。' : '未能忽略提醒，请重试。'},
  );
  return result.reminder;
}

export async function handoverReminderDraft(
  id: string,
  input: {expectedDraftVersion: number; expectedActivityEpoch?: number},
) {
  const result = await chatRequest<{
    reminder: Pick<
      ChatReminder,
      'id' | 'threadId' | 'activityEpoch' | 'draftVersion' | 'draftText' | 'draftLang' | 'draftSource' | 'draftZhReference'
    >;
  }>(`/api/chat/reminders/${encodeURIComponent(id)}/handover`, {
    method: 'POST',
    body: input,
    fallback: '草稿或会话已变化，请刷新后重新核对。',
  });
  return result.reminder;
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
  trigger?: 'auto' | 'manual';
  signal?: AbortSignal;
}

export function translateChatMessage(
  messageId: string,
  options: TranslateMessageOptions = {},
): Promise<ChatTranslateResponse> {
  const {targetLang = 'zh', force = false, trigger, signal} = options;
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
      ...(trigger ? {trigger} : {}),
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
  tone?: ChatTranslateTone;
  trigger?: 'auto' | 'manual';
  signal?: AbortSignal;
}

export function translateChatDraft(
  options: TranslateDraftOptions,
): Promise<ChatTranslateResponse> {
  const {text, targetLang, threadId, tone, trigger, includeBackTranslation = true, signal} = options;
  return chatRequest<ChatTranslateResponse>('/api/chat/translate', {
    method: 'POST',
    body: {
      mode: 'draft' as const,
      text,
      targetLang,
      ...(threadId ? {threadId} : {}),
      ...(tone ? {tone} : {}),
      ...(trigger ? {trigger} : {}),
      includeBackTranslation,
    },
    signal,
    fallback: '翻译草稿失败，请稍后重试。',
    rateLimitFallback: '翻译次数过多，请一分钟后再试。',
  });
}

export function fetchThreadCustomerContext(
  threadId: string,
  signal?: AbortSignal,
): Promise<ChatCustomerContextResponse> {
  return chatRequest<ChatCustomerContextResponse>(
    `/api/chat/threads/${encodeURIComponent(threadId)}/customer-context`,
    {
      signal,
      fallback: '读取客户信息失败，请稍后重试。',
    },
  );
}

export function quickCreateThreadCustomer(
  threadId: string,
  input: ChatQuickCreateCustomerRequest,
  scopeKey = activeSessionScopeKey || 'default',
  signal?: AbortSignal,
): Promise<QuickCreateCustomerResponse> {
  const store = ensureSessionStore(scopeKey);
  const body: ChatQuickCreateCustomerRequest = {
    name: input.name.trim(),
    ...(input.contact?.trim() ? {contact: input.contact.trim()} : {}),
    ...(input.phone?.trim() ? {phone: input.phone.trim()} : {}),
    ...(input.email?.trim() ? {email: input.email.trim()} : {}),
    ...(input.language?.trim() ? {language: input.language.trim()} : {}),
    ...(input.currency?.trim() ? {currency: input.currency.trim()} : {}),
    ...(input.note?.trim() ? {note: input.note.trim()} : {}),
  };
  const signature = JSON.stringify({kind: 'quick-create', body});
  return runExclusiveMutation(`${activeSessionScopeKey}:link-customer:${threadId}`, signature, async () => {
    const result = await chatRequest<QuickCreateCustomerResponse>(
      `/api/chat/threads/${encodeURIComponent(threadId)}/quick-customer`,
      {
        method: 'POST',
        body,
        signal,
        fallback: '新建并关联客户失败，请稍后重试。',
      },
    );
    recordThreadWrite(store, result.thread);
    return result;
  });
}

export interface GenerateSuggestionsOptions {
  signal?: AbortSignal;
  scopeKey?: string;
}

export function generateChatSuggestions(
  input: ChatSuggestRequest,
  options: GenerateSuggestionsOptions = {},
): Promise<ChatSuggestionRecord> {
  const {signal, scopeKey = activeSessionScopeKey || 'default'} = options;
  if (signal?.aborted) return Promise.reject(createAbortError());

  ensureSessionStore(scopeKey);
  const key = `${activeSessionScopeKey}:suggest:${input.threadId}`;
  const companyId = input.companyId?.trim();
  const body: ChatSuggestRequest = {
    threadId: input.threadId,
    ...(input.userIntent !== undefined && input.userIntent.trim() ? {userIntent: input.userIntent} : {}),
    ...(input.targetLang !== undefined ? {targetLang: input.targetLang} : {}),
    ...(companyId ? {companyId} : {}),
    ...(input.deepMode ? {deepMode: true} : {}),
    ...(input.forceTakeover ? {forceTakeover: true} : {}),
  };
  const signature = JSON.stringify(body);
  let entry = inFlightSuggestions.get(key);

  if (entry) {
    if (entry.signature !== signature) {
      return Promise.reject(new Error('正在生成回复建议，请稍候或先取消当前生成。'));
    }
  } else {
    const controller = new AbortController();
    const promise = chatRequest<{suggestion: ChatSuggestionRecord}>('/api/chat/suggest', {
      method: 'POST',
      body,
      signal: controller.signal,
      fallback: '生成回复建议失败，请稍后重试。',
      rateLimitFallback: '生成建议次数过多，请一分钟后再试。',
    })
      .then(result => result.suggestion)
      .finally(() => {
        if (inFlightSuggestions.get(key)?.promise === promise) {
          inFlightSuggestions.delete(key);
        }
      });
    entry = {signature, controller, waiters: 0, promise};
    inFlightSuggestions.set(key, entry);
  }

  const activeEntry = entry;
  activeEntry.waiters += 1;

  if (!signal) {
    return activeEntry.promise.finally(() => {
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
    });
  }

  return new Promise<ChatSuggestionRecord>((resolve, reject) => {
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
        if (inFlightSuggestions.get(key) === activeEntry) {
          inFlightSuggestions.delete(key);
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

export function prepareChatSuggestions(
  input: ChatSuggestRequest,
  options: GenerateSuggestionsOptions = {},
): Promise<ChatSuggestPrepareResponse> {
  return chatRequest<ChatSuggestPrepareResponse>('/api/chat/suggest/prepare', {
    method: 'POST',
    body: input,
    signal: options.signal,
    fallback: '准备回复上下文失败，请稍后重试。',
    rateLimitFallback: '生成建议次数过多，请一分钟后再试。',
  });
}

export function commitChatSuggestions(
  input: ChatSuggestCommitRequest,
  options: GenerateSuggestionsOptions = {},
): Promise<ChatSuggestionRecord> {
  return chatRequest<{suggestion: ChatSuggestionRecord}>('/api/chat/suggest/commit', {
    method: 'POST',
    body: input,
    signal: options.signal,
    fallback: '保存回复建议失败，请稍后重试。',
  }).then(result => result.suggestion);
}

export interface AdoptSuggestionOptions {
  signal?: AbortSignal;
  scopeKey?: string;
}

function drainAdoptQueue(entry: AdoptQueueEntry): void {
  if (entry.running) return;
  const next = entry.queued;
  if (!next) {
    if (adoptQueues.get(entry.key) === entry) {
      adoptQueues.delete(entry.key);
    }
    return;
  }
  entry.queued = null;
  entry.running = true;
  entry.activeIndex = next.adoptedIndex;

  chatRequest<{suggestion: ChatSuggestionRecord}>(
    `/api/chat/suggestions/${encodeURIComponent(entry.suggestionId)}/adopt`,
    {
      method: 'POST',
      body: {adoptedIndex: next.adoptedIndex},
      signal: next.signal,
      fallback: '记录采用状态失败，请稍后重试。',
    },
  )
    .then(result => {
      entry.running = false;
      entry.activeIndex = null;
      const isLatest = activeSessionStore === entry.store && entry.latestSeq === next.seq && !entry.queued;
      if (isLatest) {
        recordSuggestionWrite(entry.store, result.suggestion);
      }
      const settled: PendingAdoptWaiter[] = [];
      const remaining: PendingAdoptWaiter[] = [];
      for (const waiter of entry.waiters) {
        if (waiter.seq <= next.seq) settled.push(waiter);
        else remaining.push(waiter);
      }
      entry.waiters = remaining;
      if (activeSessionStore === entry.store && entry.queued) {
        drainAdoptQueue(entry);
      } else if (!entry.running && adoptQueues.get(entry.key) === entry) {
        adoptQueues.delete(entry.key);
      }
      for (const waiter of settled) waiter.resolve(result.suggestion);
    })
    .catch(error => {
      entry.running = false;
      entry.activeIndex = null;
      const settled: PendingAdoptWaiter[] = [];
      const remaining: PendingAdoptWaiter[] = [];
      for (const waiter of entry.waiters) {
        if (waiter.seq <= next.seq) settled.push(waiter);
        else remaining.push(waiter);
      }
      entry.waiters = remaining;
      if (activeSessionStore === entry.store && entry.queued) {
        drainAdoptQueue(entry);
      } else if (!entry.running && adoptQueues.get(entry.key) === entry) {
        adoptQueues.delete(entry.key);
      }
      for (const waiter of settled) waiter.reject(error);
    });
}

export function adoptChatSuggestion(
  suggestionId: string,
  adoptedIndex: number,
  options: AdoptSuggestionOptions = {},
): Promise<ChatSuggestionRecord> {
  const {signal, scopeKey = activeSessionScopeKey || 'default'} = options;
  if (signal?.aborted) return Promise.reject(createAbortError());

  const store = ensureSessionStore(scopeKey);
  const key = `${activeSessionScopeKey}:adopt:${suggestionId}`;
  let entry = adoptQueues.get(key);
  if (!entry || entry.store !== store) {
    entry = {
      key,
      store,
      suggestionId,
      latestSeq: 0,
      activeIndex: null,
      queued: null,
      running: false,
      waiters: [],
    };
    adoptQueues.set(key, entry);
  }

  return new Promise<ChatSuggestionRecord>((resolve, reject) => {
    if (entry.running && entry.activeIndex === adoptedIndex && !entry.queued) {
      entry.waiters.push({seq: entry.latestSeq, resolve, reject});
      return;
    }
    const seq = ++entry.latestSeq;
    entry.queued = {seq, adoptedIndex, signal};
    entry.waiters.push({seq, resolve, reject});
    drainAdoptQueue(entry);
  });
}
