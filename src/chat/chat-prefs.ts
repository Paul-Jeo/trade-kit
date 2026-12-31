import type {DesktopSendTranslateConfig} from '../chat-desktop-bridge.ts';
import {
  chatLanguageLabel,
  toForeignChatLanguage,
  type ChatForeignLanguage,
} from './chat-utils.ts';

export const CHAT_PREFS_STORAGE_KEY = 'trade_kit_chat_prefs_v1';

export const CHAT_ZOOM_OPTIONS = [80, 85, 90, 100] as const;
export type ChatZoomPercent = (typeof CHAT_ZOOM_OPTIONS)[number];
export const DEFAULT_CHAT_ZOOM: ChatZoomPercent = 85;

export const CHAT_TRANSLATE_TONE_OPTIONS = [
  {code: 'standard', label: '标准'},
  {code: 'formal', label: '商务正式'},
  {code: 'friendly', label: '友好简洁'},
] as const;
export type ChatTranslateTone = (typeof CHAT_TRANSLATE_TONE_OPTIONS)[number]['code'];

export type ChatDefaultSendLang = 'follow' | ChatForeignLanguage;

export interface ChatQuickReply {
  id: string;
  title: string;
  content: string;
}

export interface ChatWorkbenchPrefs {
  leftRailCollapsed: boolean;
  waZoom: ChatZoomPercent;
  sendRealtimeTranslate: boolean;
  defaultSendLang: ChatDefaultSendLang;
  translateTone: ChatTranslateTone;
  quickReplies: ChatQuickReply[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const MAX_QUICK_REPLIES = 30;
export const MAX_QUICK_REPLY_TITLE_LENGTH = 40;
export const MAX_QUICK_REPLY_CONTENT_LENGTH = 800;

export const DEFAULT_QUICK_REPLIES: readonly ChatQuickReply[] = Object.freeze([
  {
    id: 'builtin-welcome',
    title: '询盘欢迎',
    content:
      'Hello, thank you for your inquiry. Could you please share the product specifications and estimated quantity so we can prepare an accurate quotation?',
  },
  {
    id: 'builtin-specs',
    title: '确认规格与数量',
    content:
      'Could you confirm the required model, dimensions, destination port, and order quantity? We will calculate the best FOB/CIF price for you.',
  },
  {
    id: 'builtin-quote-lead',
    title: '报价与交期说明',
    content:
      'Our standard production lead time is 10-15 working days after deposit confirmation. Payment term: 30% T/T deposit, 70% balance before shipment.',
  },
  {
    id: 'builtin-catalog',
    title: '发送产品资料',
    content:
      'I am sending you our latest product catalog and technical datasheet. Please let me know which items interest you most.',
  },
]);

export function createDefaultChatPrefs(): ChatWorkbenchPrefs {
  return {
    leftRailCollapsed: false,
    waZoom: DEFAULT_CHAT_ZOOM,
    sendRealtimeTranslate: true,
    defaultSendLang: 'follow',
    translateTone: 'standard',
    quickReplies: DEFAULT_QUICK_REPLIES.map(item => ({...item})),
  };
}

function isValidZoom(value: unknown): value is ChatZoomPercent {
  return (
    typeof value === 'number' &&
    (CHAT_ZOOM_OPTIONS as readonly number[]).includes(value)
  );
}

function isValidTone(value: unknown): value is ChatTranslateTone {
  return (
    value === 'standard' ||
    value === 'formal' ||
    value === 'friendly'
  );
}

function sanitizeDefaultSendLang(value: unknown): ChatDefaultSendLang {
  if (value === 'follow') return 'follow';
  if (typeof value === 'string') {
    const lang = toForeignChatLanguage(value);
    if (lang) return lang;
  }
  return 'follow';
}

function sanitizeQuickReplies(raw: unknown): ChatQuickReply[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_QUICK_REPLIES.map(item => ({...item}));
  }
  const seen = new Set<string>();
  const cleaned: ChatQuickReply[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const title =
      typeof record.title === 'string'
        ? record.title.trim().slice(0, MAX_QUICK_REPLY_TITLE_LENGTH)
        : '';
    const content =
      typeof record.content === 'string'
        ? record.content.trim().slice(0, MAX_QUICK_REPLY_CONTENT_LENGTH)
        : '';
    if (!id || !title || !content || seen.has(id)) continue;
    seen.add(id);
    cleaned.push({id, title, content});
    if (cleaned.length >= MAX_QUICK_REPLIES) break;
  }
  return cleaned;
}

export function sanitizeChatPrefs(raw: unknown): ChatWorkbenchPrefs {
  const defaults = createDefaultChatPrefs();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;
  return {
    leftRailCollapsed:
      typeof obj.leftRailCollapsed === 'boolean'
        ? obj.leftRailCollapsed
        : defaults.leftRailCollapsed,
    waZoom: isValidZoom(obj.waZoom) ? obj.waZoom : defaults.waZoom,
    sendRealtimeTranslate:
      typeof obj.sendRealtimeTranslate === 'boolean'
        ? obj.sendRealtimeTranslate
        : defaults.sendRealtimeTranslate,
    defaultSendLang: sanitizeDefaultSendLang(obj.defaultSendLang),
    translateTone: isValidTone(obj.translateTone) ? obj.translateTone : defaults.translateTone,
    quickReplies:
      obj.quickReplies !== undefined
        ? sanitizeQuickReplies(obj.quickReplies)
        : defaults.quickReplies,
  };
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadChatPrefs(storage?: StorageLike | null): ChatWorkbenchPrefs {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return createDefaultChatPrefs();
  try {
    const raw = target.getItem(CHAT_PREFS_STORAGE_KEY);
    if (!raw) return createDefaultChatPrefs();
    return sanitizeChatPrefs(JSON.parse(raw));
  } catch {
    return createDefaultChatPrefs();
  }
}

export function saveChatPrefs(
  prefs: ChatWorkbenchPrefs,
  storage?: StorageLike | null,
): boolean {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return false;
  try {
    target.setItem(CHAT_PREFS_STORAGE_KEY, JSON.stringify(sanitizeChatPrefs(prefs)));
    return true;
  } catch {
    return false;
  }
}

export function addQuickReply(
  list: readonly ChatQuickReply[],
  input: {title: string; content: string; id?: string},
): ChatQuickReply[] {
  if (list.length >= MAX_QUICK_REPLIES) return [...list];
  const title = input.title.trim().slice(0, MAX_QUICK_REPLY_TITLE_LENGTH);
  const content = input.content.trim().slice(0, MAX_QUICK_REPLY_CONTENT_LENGTH);
  if (!title || !content) return [...list];
  const id =
    input.id?.trim() ||
    `qr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return [...list, {id, title, content}];
}

export function updateQuickReply(
  list: readonly ChatQuickReply[],
  id: string,
  input: {title: string; content: string},
): ChatQuickReply[] {
  const title = input.title.trim().slice(0, MAX_QUICK_REPLY_TITLE_LENGTH);
  const content = input.content.trim().slice(0, MAX_QUICK_REPLY_CONTENT_LENGTH);
  if (!id || !title || !content) return [...list];
  const index = list.findIndex(item => item.id === id);
  if (index < 0) return [...list];
  return list.map((item, i) => (i === index ? {id: item.id, title, content} : item));
}

export function removeQuickReply(
  list: readonly ChatQuickReply[],
  id: string,
): ChatQuickReply[] {
  return list.filter(item => item.id !== id);
}

export function translateToneLabel(tone: ChatTranslateTone): string {
  return CHAT_TRANSLATE_TONE_OPTIONS.find(item => item.code === tone)?.label ?? '标准';
}

export function resolveConfiguredTargetLang(
  defaultSendLang: ChatDefaultSendLang,
  fallbackLang: ChatForeignLanguage,
): ChatForeignLanguage {
  return defaultSendLang === 'follow' ? fallbackLang : defaultSendLang;
}

export function formatTranslateSettingsSummary(
  prefs: Pick<ChatWorkbenchPrefs, 'defaultSendLang' | 'translateTone'>,
  showTranslations: boolean,
): string {
  const realtimeLabel = showTranslations ? '实时译开' : '实时译关';
  const langLabel =
    prefs.defaultSendLang === 'follow'
      ? '跟随客户'
      : chatLanguageLabel(prefs.defaultSendLang) || prefs.defaultSendLang;
  return `${realtimeLabel} · ${langLabel} · ${translateToneLabel(prefs.translateTone)}`;
}

export function formatTranslateDuration(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return '';
  if (durationMs < 100) return '0.1 秒';
  const seconds = Math.round(durationMs / 100) / 10;
  return `${seconds.toFixed(1)} 秒`;
}

export function applyDesktopWhatsAppZoom(
  zoomPercent: ChatZoomPercent,
  host?: {tradeKitDesktop?: unknown} | null,
): boolean {
  const target = host === undefined ? (typeof window !== 'undefined' ? window : null) : host;
  const bridge = target?.tradeKitDesktop;
  if (!bridge || typeof bridge !== 'object') return false;
  const setZoom = (bridge as {setWhatsAppZoom?: unknown}).setWhatsAppZoom;
  if (typeof setZoom !== 'function') return false;
  try {
    const result = setZoom.call(bridge, zoomPercent / 100);
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      void (result as Promise<unknown>).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

export function applyDesktopSendTranslateConfig(
  config: DesktopSendTranslateConfig,
  host?: {tradeKitDesktop?: unknown} | null,
): boolean {
  const target = host === undefined ? (typeof window !== 'undefined' ? window : null) : host;
  const bridge = target?.tradeKitDesktop;
  if (!bridge || typeof bridge !== 'object' || !('setSendTranslateConfig' in bridge)
    || typeof bridge.setSendTranslateConfig !== 'function') return false;
  try {
    void Promise.resolve(bridge.setSendTranslateConfig(config)).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export function avatarInitials(label: string | null | undefined): string {
  const trimmed = (label ?? '').trim();
  if (!trimmed) return '?';
  const cleaned = trimmed.replace(/^[+\d\s\-()]+$/, '');
  if (!cleaned) {
    const digits = trimmed.replace(/\D/g, '');
    return digits.slice(-2) || '#';
  }
  const firstChar = Array.from(cleaned)[0] ?? '?';
  if (/[\u4e00-\u9fff]/.test(firstChar)) {
    return firstChar;
  }
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const a = Array.from(words[0])[0] ?? '';
    const b = Array.from(words[1])[0] ?? '';
    return `${a}${b}`.toUpperCase();
  }
  return Array.from(cleaned).slice(0, 2).join('').toUpperCase();
}

export function avatarToneIndex(seed: string | null | undefined): number {
  const text = (seed ?? '').trim();
  if (!text) return 0;
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return hash % 5;
}
