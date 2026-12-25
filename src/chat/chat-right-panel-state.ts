import type {BotEffortLevel, BotProviderId} from '../bot-desktop-bridge.ts';
import {PROVIDER_META} from '../bot-models.ts';
import type {
  ChatCustomerContextResponse,
  ChatCustomerDetail,
  ChatOrderSummary,
  ChatRecommendedAsset,
  ChatSuggestionBlocked,
  ChatSuggestionCitation,
  ChatSuggestionLine,
  ChatSuggestionMetrics,
  ChatSuggestionOption,
  ChatSuggestionRecord,
  ChatThread,
} from '../chat-types.ts';
import {languageNames, languages} from '../companies.ts';
import {currencyNames, type Customer, type Language} from '../domain.ts';
import type {SuggestionWriteRecord} from './chat-client.ts';
import type {ThreadWriteRecord} from './chat-state.ts';
import {
  countCodePoints,
  toForeignChatLanguage,
  type ChatForeignLanguage,
} from './chat-utils.ts';

export const MAX_SUGGESTION_INTENT_CODE_POINTS = 1000;
export const MAX_QUICK_CUSTOMER_NAME_CODE_POINTS = 120;
export const MAX_QUICK_CUSTOMER_NOTE_LENGTH = 4000;
export const MAX_RECENT_SUGGESTIONS = 5;

export const QUICK_CUSTOMER_LANGUAGE_OPTIONS: ReadonlyArray<{
  code: Language;
  label: string;
}> = languages.map(code => ({code, label: languageNames[code]}));

export const QUICK_CUSTOMER_CURRENCY_OPTIONS: ReadonlyArray<{
  code: string;
  label: string;
}> = Object.entries(currencyNames).map(([code, label]) => ({code, label}));

export interface SuggestionGenerateOptions {
  deepMode?: boolean;
  forceTakeover?: boolean;
  provider?: BotProviderId;
  model?: string;
  accountId?: string | null;
  effort?: BotEffortLevel | null;
  thinkingEnabled?: boolean;
}

export type SuggestionGeneratingKind = 'standard' | 'deep' | 'takeover';

export interface CitationTierPresentation {
  label: string;
  tone: 'danger' | 'info' | 'neutral' | 'ok' | 'warn';
}

export interface SuggestionDraftState {
  intent: string;
  pendingIntent: string;
  targetLang: ChatForeignLanguage | null;
  version: number;
  generating: boolean;
  generatingKind: SuggestionGeneratingKind | null;
  lastDeepMode: boolean;
  lastForceTakeover: boolean;
  activeRequestVersion: number | null;
  error: string;
  errorStatus: number | null;
  selectedSuggestionId: string | null;
}

export type SuggestionDraftStore = Record<string, SuggestionDraftState>;

export interface QuickCustomerDraftState {
  open: boolean;
  name: string;
  contact: string;
  phone: string;
  phoneTouched: boolean;
  language: '' | Language;
  currency: string;
  note: string;
  submitting: boolean;
  error: string;
  duplicateConflict: boolean;
}

export type QuickCustomerDraftStore = Record<string, QuickCustomerDraftState>;

export interface SuggestionActionToken {
  threadId: string;
  suggestionId: string;
  index: number;
  opSeq: number;
}

export interface ContactCopyToken {
  threadId: string | null;
  customerId: string | null;
  liveKey: string;
  field: string;
  value: string;
  seq: number;
}

export interface OrderStagePresentation {
  label: string;
  tone: 'amber' | 'indigo' | 'emerald' | 'slate';
}

export const EMPTY_SUGGESTION_DRAFT: Readonly<SuggestionDraftState> = Object.freeze({
  intent: '',
  pendingIntent: '',
  targetLang: null,
  version: 0,
  generating: false,
  generatingKind: null,
  lastDeepMode: false,
  lastForceTakeover: false,
  activeRequestVersion: null,
  error: '',
  errorStatus: null,
  selectedSuggestionId: null,
});

export const EMPTY_QUICK_CUSTOMER_DRAFT: Readonly<QuickCustomerDraftState> = Object.freeze({
  open: false,
  name: '',
  contact: '',
  phone: '',
  phoneTouched: false,
  language: '',
  currency: '',
  note: '',
  submitting: false,
  error: '',
  duplicateConflict: false,
});

export function getSuggestionDraft(
  store: SuggestionDraftStore,
  threadId: string | null,
): SuggestionDraftState {
  if (!threadId) return EMPTY_SUGGESTION_DRAFT;
  return store[threadId] ?? EMPTY_SUGGESTION_DRAFT;
}

export function effectiveSuggestionTargetLang(
  draft: Pick<SuggestionDraftState, 'targetLang'>,
  defaultLang: ChatForeignLanguage,
): ChatForeignLanguage {
  return draft.targetLang ?? defaultLang;
}

export function resolveSuggestionDefaultTargetLang(
  thread: Pick<ChatThread, 'detectedLang'> | null | undefined,
  linkedCustomer?: Pick<ChatCustomerDetail, 'language'> | null,
  storeCustomer?: Pick<Customer, 'language'> | null,
): ChatForeignLanguage {
  const fromThread = toForeignChatLanguage(thread?.detectedLang);
  if (fromThread) return fromThread;
  const fromLinked = toForeignChatLanguage(linkedCustomer?.language);
  if (fromLinked) return fromLinked;
  const fromStore = toForeignChatLanguage(storeCustomer?.language);
  if (fromStore) return fromStore;
  return 'en';
}

export function updateSuggestionIntent(
  store: SuggestionDraftStore,
  threadId: string,
  intent: string,
): SuggestionDraftStore {
  const prev = store[threadId] ?? EMPTY_SUGGESTION_DRAFT;
  if (prev.intent === intent && !prev.error) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      intent,
      error: '',
      errorStatus: null,
    },
  };
}

export function updateSuggestionTargetLang(
  store: SuggestionDraftStore,
  threadId: string,
  targetLang: ChatForeignLanguage,
): SuggestionDraftStore {
  const prev = store[threadId] ?? EMPTY_SUGGESTION_DRAFT;
  if (prev.targetLang === targetLang && !prev.error) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      targetLang,
      error: '',
      errorStatus: null,
    },
  };
}

export function selectSuggestionRecord(
  store: SuggestionDraftStore,
  threadId: string,
  suggestionId: string | null,
): SuggestionDraftStore {
  const prev = store[threadId] ?? EMPTY_SUGGESTION_DRAFT;
  if (prev.selectedSuggestionId === suggestionId) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      selectedSuggestionId: suggestionId,
    },
  };
}

export function startSuggestionGeneration(
  store: SuggestionDraftStore,
  threadId: string,
  options: SuggestionGenerateOptions = {},
): {store: SuggestionDraftStore; requestVersion: number} {
  const prev = store[threadId] ?? EMPTY_SUGGESTION_DRAFT;
  const requestVersion = prev.version + 1;
  const deepMode = Boolean(options.deepMode);
  const forceTakeover = Boolean(options.forceTakeover);
  const generatingKind: SuggestionGeneratingKind = forceTakeover
    ? 'takeover'
    : deepMode
      ? 'deep'
      : 'standard';
  return {
    requestVersion,
    store: {
      ...store,
      [threadId]: {
        ...prev,
        intent: '',
        pendingIntent: prev.intent,
        version: requestVersion,
        generating: true,
        generatingKind,
        lastDeepMode: deepMode,
        lastForceTakeover: forceTakeover,
        activeRequestVersion: requestVersion,
        error: '',
        errorStatus: null,
      },
    },
  };
}

export function cancelSuggestionGeneration(
  store: SuggestionDraftStore,
  threadId: string | null,
): SuggestionDraftStore {
  if (!threadId) return store;
  const prev = store[threadId];
  if (!prev || (!prev.generating && prev.activeRequestVersion === null)) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      intent: prev.intent.trim() ? prev.intent : prev.pendingIntent,
      pendingIntent: '',
      version: prev.version + 1,
      generating: false,
      generatingKind: null,
      activeRequestVersion: null,
    },
  };
}

export function cancelSuggestionGenerationForVersion(
  store: SuggestionDraftStore,
  threadId: string | null,
  requestVersion: number,
): SuggestionDraftStore {
  if (!threadId) return store;
  const prev = store[threadId];
  if (!prev || prev.activeRequestVersion !== requestVersion) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      intent: prev.intent.trim() ? prev.intent : prev.pendingIntent,
      pendingIntent: '',
      version: prev.version + 1,
      generating: false,
      generatingKind: null,
      activeRequestVersion: null,
    },
  };
}

export function finishSuggestionGenerationSuccess(
  store: SuggestionDraftStore,
  params: {
    threadId: string;
    activeThreadId: string | null;
    requestVersion: number;
    suggestion: ChatSuggestionRecord;
  },
): SuggestionDraftStore {
  const {threadId, activeThreadId, requestVersion, suggestion} = params;
  if (threadId !== activeThreadId || suggestion.threadId !== threadId) return store;
  const prev = store[threadId];
  if (
    !prev ||
    prev.version !== requestVersion ||
    prev.activeRequestVersion !== requestVersion
  ) {
    return store;
  }
  return {
    ...store,
    [threadId]: {
      ...prev,
      pendingIntent: '',
      generating: false,
      generatingKind: null,
      lastDeepMode: false,
      lastForceTakeover: false,
      activeRequestVersion: null,
      error: '',
      errorStatus: null,
      selectedSuggestionId: suggestion.id,
    },
  };
}

export function finishSuggestionGenerationError(
  store: SuggestionDraftStore,
  params: {
    threadId: string;
    activeThreadId: string | null;
    requestVersion: number;
    error: string;
    errorStatus?: number | null;
  },
): SuggestionDraftStore {
  const {threadId, activeThreadId, requestVersion, error, errorStatus = null} = params;
  if (threadId !== activeThreadId) return store;
  const prev = store[threadId];
  if (
    !prev ||
    prev.version !== requestVersion ||
    prev.activeRequestVersion !== requestVersion
  ) {
    return store;
  }
  return {
    ...store,
    [threadId]: {
      ...prev,
      intent: prev.intent.trim() ? prev.intent : prev.pendingIntent,
      pendingIntent: '',
      generating: false,
      generatingKind: null,
      activeRequestVersion: null,
      error,
      errorStatus,
    },
  };
}

export function shouldApplySuggestResponse({
  requestEpoch,
  currentEpoch,
  requestThreadId,
  currentThreadId,
  requestCustomerId,
  currentCustomerId,
  requestCompanyId,
  currentCompanyId,
  requestVersion,
  currentVersion,
  aborted,
}: {
  requestEpoch: number;
  currentEpoch: number;
  requestThreadId: string;
  currentThreadId: string | null;
  requestCustomerId: string | null;
  currentCustomerId: string | null;
  requestCompanyId?: string;
  currentCompanyId?: string;
  requestVersion: number;
  currentVersion: number | null | undefined;
  aborted: boolean;
}): boolean {
  const companyMatches =
    requestCompanyId === undefined ||
    currentCompanyId === undefined ||
    requestCompanyId === currentCompanyId;
  return (
    !aborted &&
    requestEpoch === currentEpoch &&
    requestThreadId === currentThreadId &&
    requestCustomerId === currentCustomerId &&
    companyMatches &&
    requestVersion === currentVersion
  );
}

export function getQuickCustomerDraft(
  store: QuickCustomerDraftStore,
  threadId: string | null,
  defaultPhone = '',
): QuickCustomerDraftState {
  if (!threadId) return EMPTY_QUICK_CUSTOMER_DRAFT;
  const existing = store[threadId];
  if (!existing) {
    return defaultPhone
      ? {...EMPTY_QUICK_CUSTOMER_DRAFT, phone: defaultPhone}
      : EMPTY_QUICK_CUSTOMER_DRAFT;
  }
  if (!existing.phoneTouched && !existing.phone && defaultPhone) {
    return {...existing, phone: defaultPhone};
  }
  return existing;
}

export function openQuickCustomerForm(
  store: QuickCustomerDraftStore,
  threadId: string,
  defaultPhone = '',
): QuickCustomerDraftStore {
  const prev = store[threadId] ?? EMPTY_QUICK_CUSTOMER_DRAFT;
  return {
    ...store,
    [threadId]: {
      ...prev,
      open: true,
      phone: prev.phoneTouched ? prev.phone : prev.phone || defaultPhone,
      error: '',
      duplicateConflict: false,
    },
  };
}

export function closeQuickCustomerForm(
  store: QuickCustomerDraftStore,
  threadId: string,
): QuickCustomerDraftStore {
  const prev = store[threadId];
  if (!prev || !prev.open) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      open: false,
      error: '',
      duplicateConflict: false,
    },
  };
}

export type QuickCustomerFieldPatch = Partial<
  Pick<QuickCustomerDraftState, 'name' | 'contact' | 'phone' | 'language' | 'currency' | 'note'>
>;

export function updateQuickCustomerFields(
  store: QuickCustomerDraftStore,
  threadId: string,
  patch: QuickCustomerFieldPatch,
  defaultPhone = '',
): QuickCustomerDraftStore {
  const base = getQuickCustomerDraft(store, threadId, defaultPhone);
  return {
    ...store,
    [threadId]: {
      ...base,
      ...patch,
      phoneTouched: patch.phone !== undefined ? true : base.phoneTouched,
      error: '',
      duplicateConflict: false,
    },
  };
}

export function startQuickCustomerSubmit(
  store: QuickCustomerDraftStore,
  threadId: string,
  defaultPhone = '',
): QuickCustomerDraftStore {
  const base = getQuickCustomerDraft(store, threadId, defaultPhone);
  return {
    ...store,
    [threadId]: {
      ...base,
      open: true,
      submitting: true,
      error: '',
      duplicateConflict: false,
    },
  };
}

export function finishQuickCustomerSubmitError(
  store: QuickCustomerDraftStore,
  threadId: string,
  error: string,
  duplicateConflict: boolean,
): QuickCustomerDraftStore {
  const prev = store[threadId];
  if (!prev) return store;
  return {
    ...store,
    [threadId]: {
      ...prev,
      open: true,
      submitting: false,
      error,
      duplicateConflict,
    },
  };
}

export function clearQuickCustomerDraft(
  store: QuickCustomerDraftStore,
  threadId: string,
): QuickCustomerDraftStore {
  if (!store[threadId]) return store;
  const next = {...store};
  delete next[threadId];
  return next;
}

export function canSubmitQuickCustomer(draft: Pick<QuickCustomerDraftState, 'name' | 'note' | 'submitting'>): boolean {
  if (draft.submitting) return false;
  const trimmedName = draft.name.trim();
  if (!trimmedName) return false;
  if (countCodePoints(trimmedName) > MAX_QUICK_CUSTOMER_NAME_CODE_POINTS) return false;
  if (draft.note.length > MAX_QUICK_CUSTOMER_NOTE_LENGTH) return false;
  return true;
}

export function reconcileContextWithThreadLink(
  prev: ChatCustomerContextResponse | null,
  thread: Pick<ChatThread, 'id' | 'customerId' | 'customerCandidates'>,
): ChatCustomerContextResponse | null {
  if (!prev || prev.threadId !== thread.id) return prev;
  const prevCustomerId = prev.linkedCustomer?.id ?? null;
  if (prevCustomerId === thread.customerId) return prev;
  return {
    ...prev,
    linkedCustomer: null,
    candidates: thread.customerId ? [] : thread.customerCandidates,
  };
}

export function resolveLinkedCustomerForThread(
  context: ChatCustomerContextResponse | null,
  thread: Pick<ChatThread, 'id' | 'customerId'> | null,
): ChatCustomerDetail | null {
  if (!thread || !context || context.threadId !== thread.id) return null;
  if (!thread.customerId || !context.linkedCustomer) return null;
  return context.linkedCustomer.id === thread.customerId ? context.linkedCustomer : null;
}

export function isDuplicateCustomerNameConflict(status: number | null | undefined, message: string): boolean {
  return status === 409 && message.includes('同名客户');
}

export function shouldApplyCustomerContextResponse({
  requestEpoch,
  currentEpoch,
  requestThreadId,
  currentThreadId,
  aborted,
}: {
  requestEpoch: number;
  currentEpoch: number;
  requestThreadId: string;
  currentThreadId: string | null;
  aborted: boolean;
}): boolean {
  return !aborted && requestEpoch === currentEpoch && requestThreadId === currentThreadId;
}

export function reconcileCustomerContextSnapshot(
  fetched: ChatCustomerContextResponse,
  options: {
    threadReadVersion: number;
    threadWrites: ReadonlyMap<string, ThreadWriteRecord>;
    suggestionReadVersion: number;
    suggestionWrites: ReadonlyMap<string, SuggestionWriteRecord>;
  },
): {context: ChatCustomerContextResponse; customerStale: boolean} {
  const {threadReadVersion, threadWrites, suggestionReadVersion, suggestionWrites} = options;
  const writtenThread = threadWrites.get(fetched.threadId);
  const fetchedCustomerId = fetched.linkedCustomer?.id ?? null;
  const customerStale = Boolean(
    writtenThread &&
      writtenThread.version > threadReadVersion &&
      writtenThread.thread.customerId !== fetchedCustomerId,
  );

  const mergedById = new Map<string, {record: ChatSuggestionRecord; writeVersion: number}>();
  for (const item of fetched.recentSuggestions) {
    mergedById.set(item.id, {record: item, writeVersion: 0});
  }
  for (const entry of suggestionWrites.values()) {
    if (entry.version <= suggestionReadVersion) continue;
    if (entry.suggestion.threadId !== fetched.threadId) continue;
    const existing = mergedById.get(entry.suggestion.id);
    if (!existing || entry.version > existing.writeVersion) {
      mergedById.set(entry.suggestion.id, {record: entry.suggestion, writeVersion: entry.version});
    }
  }

  const recentSuggestions = [...mergedById.values()]
    .sort((a, b) => {
      const timeCmp = b.record.createdAt.localeCompare(a.record.createdAt);
      if (timeCmp !== 0) return timeCmp;
      if (b.writeVersion !== a.writeVersion) return b.writeVersion - a.writeVersion;
      return b.record.id.localeCompare(a.record.id);
    })
    .slice(0, MAX_RECENT_SUGGESTIONS)
    .map(entry => entry.record);

  return {
    customerStale,
    context: {
      ...fetched,
      recentSuggestions,
    },
  };
}

export function upsertRecentSuggestion(
  recentSuggestions: readonly ChatSuggestionRecord[],
  record: ChatSuggestionRecord,
): ChatSuggestionRecord[] {
  const existingIndex = recentSuggestions.findIndex(item => item.id === record.id);
  if (existingIndex >= 0) {
    return recentSuggestions.map(item => (item.id === record.id ? record : item));
  }
  return [record, ...recentSuggestions].slice(0, MAX_RECENT_SUGGESTIONS);
}

export function applyAdoptedSuggestion(
  recentSuggestions: readonly ChatSuggestionRecord[],
  updatedRecord: ChatSuggestionRecord,
): ChatSuggestionRecord[] {
  return upsertRecentSuggestion(recentSuggestions, updatedRecord);
}

export function resolveVisibleSuggestion(
  recentSuggestions: readonly ChatSuggestionRecord[],
  selectedSuggestionId: string | null,
): ChatSuggestionRecord | null {
  if (!recentSuggestions.length) return null;
  if (selectedSuggestionId) {
    const matched = recentSuggestions.find(item => item.id === selectedSuggestionId);
    if (matched) return matched;
  }
  return recentSuggestions[0] ?? null;
}

export function shouldApplySuggestionActionOutcome(
  token: SuggestionActionToken,
  current: {
    mounted: boolean;
    threadId: string | null;
    suggestionId: string | null;
    latestOpSeq: number;
  },
): boolean {
  return (
    current.mounted &&
    token.index >= 0 &&
    token.opSeq === current.latestOpSeq &&
    token.threadId === current.threadId &&
    token.suggestionId === current.suggestionId
  );
}

export function shouldApplyContactCopyOutcome(
  token: ContactCopyToken,
  current: {
    mounted: boolean;
    threadId: string | null;
    customerId: string | null;
    liveKey: string;
    value: string;
    latestSeq: number;
  },
): boolean {
  if (!current.mounted || token.seq !== current.latestSeq) return false;
  if (token.field === 'phone' || token.field === 'email' || token.field === 'address') {
    return (
      token.threadId === current.threadId &&
      token.customerId === current.customerId &&
      token.liveKey === current.liveKey &&
      token.value === current.value
    );
  }
  return true;
}

export function orderStagePresentation(stage: string | null | undefined): OrderStagePresentation {
  if (stage === 'deal') return {label: '成交', tone: 'indigo'};
  if (stage === 'shipping') return {label: '发货', tone: 'emerald'};
  if (stage === 'quote') return {label: '报价', tone: 'amber'};
  return {label: stage?.trim() || '报价', tone: 'slate'};
}

const shanghaiDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function formatOrderDate(iso: string | null | undefined): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso.trim())) return iso.trim();
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return shanghaiDateFormatter.format(new Date(ms));
}

export function orderTargetPath(order: Pick<ChatOrderSummary, 'id' | 'path'>): string {
  const path = order.path?.trim();
  if (path && path.startsWith('/')) return path;
  return `/orders/${encodeURIComponent(order.id)}`;
}

const CITATION_TIER_PRESENTATIONS: Readonly<
  Record<ChatSuggestionCitation['tier'], CitationTierPresentation>
> = {
  rule: {label: '红线', tone: 'danger'},
  quote: {label: '算式', tone: 'info'},
  fact: {label: '事实', tone: 'neutral'},
  asset: {label: '素材', tone: 'ok'},
  playbook: {label: '策略', tone: 'neutral'},
};

export function citationTierPresentation(
  tier: ChatSuggestionCitation['tier'] | string | null | undefined,
): CitationTierPresentation {
  if (tier && Object.hasOwn(CITATION_TIER_PRESENTATIONS, tier)) {
    return CITATION_TIER_PRESENTATIONS[tier as ChatSuggestionCitation['tier']];
  }
  return {label: '依据', tone: 'neutral'};
}

export function resolveSuggestionBlocked(
  record: ChatSuggestionRecord | null | undefined,
): ChatSuggestionBlocked | null {
  const blocked = record?.metadata?.blocked;
  if (!blocked) return null;
  const reason = blocked.reason?.trim() ?? '';
  const colleagueName = blocked.colleagueName?.trim() ?? '';
  const lastSentAt = blocked.lastSentAt?.trim() ?? '';
  if (!reason && !colleagueName && !lastSentAt) return null;
  return {reason, colleagueName, lastSentAt};
}

export function isSuggestionBlocked(record: ChatSuggestionRecord | null | undefined): boolean {
  return resolveSuggestionBlocked(record) !== null;
}

export function canTakeoverBlockedSuggestion(
  record: ChatSuggestionRecord | null | undefined,
  canGenerate: boolean,
): boolean {
  return canGenerate && isSuggestionBlocked(record);
}

export function resolveTakeoverGenerateOptions(
  record: ChatSuggestionRecord | null | undefined,
): SuggestionGenerateOptions {
  return {
    forceTakeover: true,
    ...(record?.metadata?.metrics?.deepMode ? {deepMode: true} : {}),
  };
}

const shanghaiBlockedTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatBlockedLastSentAt(raw: string | null | undefined): string {
  const clean = raw?.trim() ?? '';
  if (!clean) return '';
  const ms = Date.parse(clean);
  if (!Number.isFinite(ms)) return clean;
  return shanghaiBlockedTimeFormatter.format(new Date(ms)).replace(/\//g, '-');
}

export function normalizeSuggestionTextList(
  items: readonly string[] | null | undefined,
): string[] {
  if (!items || items.length === 0) return [];
  const out: string[] = [];
  for (const item of items) {
    const clean = typeof item === 'string' ? item.trim() : '';
    if (clean) out.push(clean);
  }
  return out;
}

export function normalizeRecommendedAssets(
  assets: readonly ChatRecommendedAsset[] | null | undefined,
): ChatRecommendedAsset[] {
  if (!assets || assets.length === 0) return [];
  return assets.filter(
    asset =>
      Boolean(asset) &&
      asset.sendPolicy === 'allow' &&
      Boolean(asset.filename?.trim() || asset.title?.trim()),
  );
}

export function resolveSuggestionLines(
  option: Pick<ChatSuggestionOption, 'foreignText' | 'lines'> | null | undefined,
): ChatSuggestionLine[] {
  if (!option?.lines || option.lines.length === 0) return [];
  return option.lines.filter(
    line => Boolean(line && (line.foreignText?.trim() || line.chineseMeaning?.trim())),
  );
}

export function resolveOptionForeignText(
  option: Pick<ChatSuggestionOption, 'foreignText' | 'lines'> | null | undefined,
): string {
  if (!option) return '';
  if (option.foreignText?.trim()) return option.foreignText;
  return resolveSuggestionLines(option)
    .map(line => line.foreignText.trim())
    .filter(Boolean)
    .join('\n');
}

export function formatSuggestionMetricsSummary(
  metrics: ChatSuggestionMetrics | null | undefined,
  provider?: string | null,
): string {
  const parts: string[] = [];
  if (provider && Object.hasOwn(PROVIDER_META, provider)) {
    const label = PROVIDER_META[provider as BotProviderId].name;
    parts.push(metrics?.model ? `${label} · ${metrics.model}` : label);
  } else if (metrics?.model) {
    parts.push(metrics.model);
  }
  if (!metrics) return parts.join(' · ');
  if (
    typeof metrics.latencyMs === 'number' &&
    Number.isFinite(metrics.latencyMs) &&
    metrics.latencyMs >= 0
  ) {
    const label =
      metrics.latencyMs < 100
        ? '0.1 秒'
        : `${(Math.round(metrics.latencyMs / 100) / 10).toFixed(1)} 秒`;
    parts.push(label);
  }
  if (typeof metrics.cachedTokens === 'number' && metrics.cachedTokens > 0) {
    parts.push('已命中缓存');
  }
  if (metrics.deepMode) {
    parts.push('深度策略');
  }
  if (metrics.toolFallbackUsed) {
    parts.push('已查阅资料库');
  }
  return parts.join(' · ');
}

export function suggestionGeneratingLabel(
  kind: SuggestionGeneratingKind | null | undefined,
): string {
  if (kind === 'deep') return '深度分析中…';
  if (kind === 'takeover') return '正在接手起草…';
  return '生成中…';
}
