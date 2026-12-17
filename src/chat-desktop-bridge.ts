import type {WaAccountStatus} from './chat-types.ts';

export type DesktopRect = {x: number; y: number; width: number; height: number};
export type DesktopActiveChat = {
  waJid: string;
  peerJid: string;
  peerPhone: string;
  peerName: string;
  isGroup: boolean;
  threadId?: string;
};
export type DesktopSyncStatus = {
  waState: 'idle' | 'loading' | 'qr' | 'ready' | 'error' | 'unsupported';
  waJid: string;
  accountStatus: WaAccountStatus | 'unregistered' | 'unknown';
  pendingQueue: number;
  pendingMedia: number;
  lastSyncAt: string | null;
  lastError: string;
  slot: string;
  slots: string[];
};
export type DesktopFillComposerInput = {peerJid?: string; text: string; targetLang?: string};
export type DesktopFillComposerResult = {ok: boolean; reason?: string};

export interface TradeKitDesktopBridge {
  setWhatsAppLayout(layout: {visible: boolean; bounds: DesktopRect | null}): Promise<void>;
  getStatus(): Promise<DesktopSyncStatus>;
  refreshSync(): Promise<DesktopSyncStatus>;
  switchSlot(slot: string): Promise<DesktopSyncStatus>;
  addSlot(): Promise<DesktopSyncStatus>;
  fillComposer(input: DesktopFillComposerInput): Promise<DesktopFillComposerResult>;
  setAutoTranslate(enabled: boolean): Promise<void>;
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
