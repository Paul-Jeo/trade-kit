import type {BotDesktopBridge} from './bot-desktop-bridge.ts';
import {
  CHAT_TARGET_LANGUAGES,
  CHAT_TRANSLATE_TONES,
  isChatPlatform,
  type ChatPlatform,
  type ChatTranslateTone,
  type WaAccountStatus,
} from './chat-types.ts';

export const DEFAULT_WHATSAPP_ZOOM = 0.85;
export const MIN_WHATSAPP_ZOOM = 0.7;
export const MAX_WHATSAPP_ZOOM = 1.2;
export type DesktopSendTranslateConfig = {enabled: boolean; targetLang: string; tone: ChatTranslateTone};

export function normalizeDesktopPlatform(raw: unknown): ChatPlatform | null {
  return isChatPlatform(raw) ? raw : null;
}

export function normalizeWhatsAppZoom(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < MIN_WHATSAPP_ZOOM || raw > MAX_WHATSAPP_ZOOM) return null;
  return Math.round(raw * 100) / 100;
}

function isOption<T extends object>(options: T, key: unknown): key is keyof T {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(options, key);
}

export function normalizeSendTranslateConfig(raw: unknown): DesktopSendTranslateConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || !('enabled' in raw && 'targetLang' in raw && 'tone' in raw)
    || !['enabled', 'targetLang', 'tone'].every(key => Object.prototype.hasOwnProperty.call(raw, key))) return null;
  const {enabled, targetLang, tone} = raw;
  if (typeof enabled !== 'boolean' || targetLang === 'zh'
    || (targetLang !== 'follow' && !isOption(CHAT_TARGET_LANGUAGES, targetLang))
    || !isOption(CHAT_TRANSLATE_TONES, tone)) return null;
  return {enabled, targetLang, tone};
}

export type DesktopRect = {x: number; y: number; width: number; height: number};
type DesktopVersion = {
  platform?: ChatPlatform;
  slot?: string;
  generation?: number;
  switchSeq?: number;
  revision?: number;
};
export type DesktopActiveChat = DesktopVersion & {
  waJid: string;
  peerJid: string;
  peerPhone: string;
  peerName: string;
  isGroup: boolean;
  threadId?: string;
};
export type DesktopLiveViewSummary = {
  platform: ChatPlatform;
  slot: string;
  waState: 'idle' | 'loading' | 'qr' | 'login' | 'ready' | 'error' | 'unsupported';
  warm: boolean;
  active: boolean;
  waJid?: string;
  accountName?: string;
};
export type DesktopSlotRecovery = {
  reason: 'conflict_409' | 'binding_mismatch' | 'account_disabled';
  message: string;
  slot: string;
  platform: ChatPlatform;
};
export type DesktopSyncStatus = DesktopVersion & {
  activeChat?: DesktopActiveChat | null;
  waState: 'idle' | 'loading' | 'qr' | 'login' | 'ready' | 'error' | 'unsupported';
  waJid: string;
  accountName?: string;
  pageId?: string;
  canGoBack?: boolean;
  canGoForward?: boolean;
  accountStatus: WaAccountStatus | 'unregistered' | 'unknown';
  pendingQueue: number;
  pendingMedia: number;
  lastSyncAt: string | null;
  lastError: string;
  slotRecovery?: DesktopSlotRecovery | null;
  slot: string;
  slots: string[];
  liveViews?: DesktopLiveViewSummary[];
};
export type DesktopFillComposerInput = {
  peerJid?: string;
  text: string;
  targetLang?: string;
  platform?: ChatPlatform;
  waJid?: string;
  slot?: string;
  pageId?: string;
  draftRevision?: number;
};
export type DesktopFillComposerResult = {ok: boolean; reason?: string};

export interface TradeKitDesktopBridge {
  platform?: string;
  setWindowTheme?(theme: 'light' | 'dark'): Promise<void>;
  getAppInfo?(): Promise<{name: 'Vela'; platform: string; standalone: boolean; serverOrigin: string}>;
  bot?: BotDesktopBridge;
  setWhatsAppLayout(layout: {visible: boolean; bounds: DesktopRect | null; platform?: ChatPlatform}): Promise<void>;
  getStatus(): Promise<DesktopSyncStatus>;
  refreshSync(): Promise<DesktopSyncStatus>;
  switchPlatform?(platform: ChatPlatform): Promise<DesktopSyncStatus>;
  switchSlot(slot: string): Promise<DesktopSyncStatus>;
  addSlot(): Promise<DesktopSyncStatus>;
  removeSlot?(input: string | {slot: string; platform?: ChatPlatform}): Promise<DesktopSyncStatus>;
  resetSlot?(input?: string | {slot?: string; platform?: ChatPlatform}): Promise<DesktopSyncStatus>;
  navigateHistory?(direction: 'back' | 'forward'): Promise<void>;
  fillComposer(input: DesktopFillComposerInput): Promise<DesktopFillComposerResult>;
  setAutoTranslate(enabled: boolean): Promise<void>;
  setWhatsAppZoom?(zoom: number): Promise<void>;
  setSendTranslateConfig?(config: DesktopSendTranslateConfig): Promise<void>;
  onStatus(cb: (status: DesktopSyncStatus) => void): () => void;
  onActiveChat(cb: (chat: DesktopActiveChat | null) => void): () => void;
  onSyncNotice(cb: (message: string) => void): () => void;
}

declare global {
  interface Window {
    tradeKitDesktop?: TradeKitDesktopBridge;
  }
}

function dimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff;
}

export function normalizeDesktopBounds(rect: unknown, viewport: unknown): DesktopRect | null {
  if (!rect || typeof rect !== 'object' || !('x' in rect && 'y' in rect && 'width' in rect && 'height' in rect)
    || !viewport || typeof viewport !== 'object' || !('width' in viewport && 'height' in viewport)) return null;
  const {x, y, width, height} = rect;
  if (!dimension(x) || !dimension(y) || !dimension(width) || !dimension(height)
    || !dimension(viewport.width) || !dimension(viewport.height)
    || !width || !height || x >= viewport.width || y >= viewport.height) return null;
  return {x, y, width: Math.min(width, viewport.width - x), height: Math.min(height, viewport.height - y)};
}

export function normalizeCertFingerprint(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  return /^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i.test(value)
    ? value.replaceAll(':', '').toLowerCase() : '';
}

export function isSameOriginUrl(url: unknown, expectedOrigin: unknown): boolean {
  if (typeof url !== 'string' || typeof expectedOrigin !== 'string') return false;
  try {
    const candidate = new URL(url);
    const expected = new URL(expectedOrigin);
    return ['https:', 'http:'].includes(candidate.protocol) && candidate.protocol === expected.protocol
      && !candidate.username && !candidate.password && !expected.username && !expected.password
      && candidate.origin === expected.origin;
  } catch {
    return false;
  }
}

export function shouldHideNativeOverlay(input: {inLiveChatMode: boolean; hasModalOpen: boolean; visible: boolean}): boolean {
  return input?.inLiveChatMode !== true || input.hasModalOpen !== false || input.visible !== true;
}
