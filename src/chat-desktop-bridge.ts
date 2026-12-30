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
export const META_LIST_MIN_WIDTH = 200;
export const META_LIST_MAX_WIDTH = 460;
export const META_CHAT_MIN_WIDTH = 280;
export type DesktopSendTranslateConfig = {enabled: boolean; targetLang: string; tone: ChatTranslateTone};

export type DesktopMetaLayoutPrefs = {
  hideRightSidebar: boolean;
  listWidthPx: number | null;
};

export type DesktopMetaLayoutPatch = Partial<DesktopMetaLayoutPrefs>;

export const DEFAULT_META_LAYOUT_PREFS: Readonly<DesktopMetaLayoutPrefs> = Object.freeze({
  hideRightSidebar: true,
  listWidthPx: null,
});

export type DesktopShellPrefs = {
  minimizeToTrayOnClose: boolean;
  bossHotkeyEnabled: boolean;
  bossHotkey: string;
};

export type DesktopShellPrefsResult = {
  ok: boolean;
  prefs: DesktopShellPrefs;
  conflictWarning?: string;
  error?: string;
};

export type DesktopTrayNavigatePayload = {
  platform: ChatPlatform;
  slot: string;
};

export type DesktopSlotMetadataSync = {
  aliases?: Record<string, string>;
  companyIds?: Record<string, string>;
  order?: string[];
};

export const DEFAULT_DESKTOP_SHELL_PREFS: Readonly<DesktopShellPrefs> = Object.freeze({
  minimizeToTrayOnClose: false,
  bossHotkeyEnabled: false,
  bossHotkey: '',
});

const MODIFIER_CANONICAL: Record<string, string> = {
  cmdorctrl: 'CommandOrControl',
  commandorcontrol: 'CommandOrControl',
  ctrl: 'Control',
  control: 'Control',
  cmd: 'Command',
  command: 'Command',
  meta: 'Command',
  super: 'Command',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  shift: 'Shift',
};

const MODIFIER_ORDER = ['CommandOrControl', 'Control', 'Command', 'Alt', 'Shift'] as const;

const NAMED_MAIN_KEYS: Record<string, string> = {
  space: 'Space',
  spacebar: 'Space',
  tab: 'Tab',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  insert: 'Insert',
  delete: 'Delete',
  del: 'Delete',
  backspace: 'Backspace',
  enter: 'Return',
  return: 'Return',
  plus: 'Plus',
  minus: '-',
  equal: '=',
  comma: ',',
  period: '.',
  slash: '/',
  backslash: '\\',
  semicolon: ';',
  quote: "'",
  backquote: '`',
  bracketleft: '[',
  bracketright: ']',
};

const SINGLE_PUNCTUATION_KEYS = new Set(['`', '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/']);

export type BossHotkeyValidation = {
  valid: boolean;
  normalized: string;
  error?: string;
};

export function validateBossHotkey(raw: unknown): BossHotkeyValidation {
  if (typeof raw !== 'string') {
    return {valid: false, normalized: '', error: '请设置有效的快捷键组合'};
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {valid: false, normalized: '', error: '请先录入快捷键组合'};
  }
  const parts = trimmed.split('+').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0) {
    return {valid: false, normalized: '', error: '请先录入快捷键组合'};
  }
  const modifiers = new Set<string>();
  const mainKeys: string[] = [];

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'esc' || lower === 'escape') {
      return {valid: false, normalized: '', error: '不支持使用 Esc 作为老板键'};
    }
    if (Object.prototype.hasOwnProperty.call(MODIFIER_CANONICAL, lower)) {
      modifiers.add(MODIFIER_CANONICAL[lower]);
      continue;
    }
    if (/^[a-z]$/i.test(part)) {
      mainKeys.push(part.toUpperCase());
      continue;
    }
    if (/^[0-9]$/.test(part)) {
      mainKeys.push(part);
      continue;
    }
    if (/^f(?:[1-9]|1[0-9]|2[0-4])$/i.test(part)) {
      mainKeys.push(part.toUpperCase());
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(NAMED_MAIN_KEYS, lower)) {
      mainKeys.push(NAMED_MAIN_KEYS[lower]);
      continue;
    }
    if (SINGLE_PUNCTUATION_KEYS.has(part)) {
      mainKeys.push(part);
      continue;
    }
    return {valid: false, normalized: '', error: `不支持的按键：${part}`};
  }

  if (modifiers.size === 0) {
    return {valid: false, normalized: '', error: '需包含至少一个修饰键（Ctrl / Cmd / Alt / Shift）'};
  }
  if (mainKeys.length === 0) {
    return {valid: false, normalized: '', error: '请补充一个主键（如字母、数字或功能键）'};
  }
  if (mainKeys.length > 1) {
    return {valid: false, normalized: '', error: '仅支持单个主键搭配修饰键'};
  }

  const mainKey = mainKeys[0];
  const orderedModifiers = MODIFIER_ORDER.filter(mod => modifiers.has(mod));
  const hasCtrlOrCmd = modifiers.has('Control') || modifiers.has('Command') || modifiers.has('CommandOrControl');
  if (mainKey === 'Delete' && modifiers.has('Alt') && hasCtrlOrCmd) {
    return {valid: false, normalized: '', error: '不能使用系统保留快捷键 Ctrl+Alt+Del'};
  }
  if (mainKey === 'F4' && modifiers.has('Alt') && orderedModifiers.length === 1) {
    return {valid: false, normalized: '', error: '不能使用系统关闭窗口快捷键 Alt+F4'};
  }
  if (mainKey === 'Q' && (modifiers.has('Command') || modifiers.has('CommandOrControl')) && orderedModifiers.length === 1) {
    return {valid: false, normalized: '', error: '不能使用系统退出快捷键 Cmd+Q'};
  }

  return {valid: true, normalized: [...orderedModifiers, mainKey].join('+')};
}

export function normalizeDesktopShellPrefs(raw: unknown): DesktopShellPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {...DEFAULT_DESKTOP_SHELL_PREFS};
  }
  const obj = raw as Record<string, unknown>;
  const minimizeToTrayOnClose = typeof obj.minimizeToTrayOnClose === 'boolean'
    ? obj.minimizeToTrayOnClose
    : DEFAULT_DESKTOP_SHELL_PREFS.minimizeToTrayOnClose;
  const rawHotkey = typeof obj.bossHotkey === 'string' ? obj.bossHotkey.trim() : '';
  const checked = rawHotkey ? validateBossHotkey(rawHotkey) : null;
  const bossHotkey = checked?.valid ? checked.normalized : '';
  const bossHotkeyEnabled = typeof obj.bossHotkeyEnabled === 'boolean' && obj.bossHotkeyEnabled && Boolean(bossHotkey);
  return {minimizeToTrayOnClose, bossHotkeyEnabled, bossHotkey};
}

export function formatUnreadBadge(count: number): string {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return '';
  const whole = Math.floor(count);
  return whole > 9 ? '9+' : String(whole);
}

export function parseUnreadCountFromTitle(title: unknown): number {
  if (typeof title !== 'string') return 0;
  const trimmed = title.trim();
  if (!trimmed) return 0;
  const match = trimmed.match(/^\((\d{1,4})\+?\)|^\[(\d{1,4})\+?\]/);
  if (!match) return 0;
  const parsed = Number(match[1] ?? match[2]);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(9999, Math.floor(parsed));
}

export function normalizeDesktopPlatform(raw: unknown): ChatPlatform | null {
  return isChatPlatform(raw) ? raw : null;
}

export function normalizeWhatsAppZoom(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < MIN_WHATSAPP_ZOOM || raw > MAX_WHATSAPP_ZOOM) return null;
  return Math.round(raw * 100) / 100;
}

export function clampMetaListWidth(rawWidth: unknown, containerWidth?: number): number | null {
  if (typeof rawWidth !== 'number' || !Number.isFinite(rawWidth)) return null;
  const rounded = Math.round(rawWidth);
  if (typeof containerWidth === 'number' && Number.isFinite(containerWidth) && containerWidth > 0) {
    const maxAllowed = Math.min(META_LIST_MAX_WIDTH, Math.floor(containerWidth - META_CHAT_MIN_WIDTH));
    if (maxAllowed < 120) return null;
    const minAllowed = Math.min(META_LIST_MIN_WIDTH, maxAllowed);
    return Math.min(maxAllowed, Math.max(minAllowed, rounded));
  }
  return Math.min(META_LIST_MAX_WIDTH, Math.max(META_LIST_MIN_WIDTH, rounded));
}

export function normalizeMetaLayoutPrefs(raw: unknown): DesktopMetaLayoutPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {...DEFAULT_META_LAYOUT_PREFS};
  }
  const obj = raw as Record<string, unknown>;
  const hideRightSidebar = typeof obj.hideRightSidebar === 'boolean'
    ? obj.hideRightSidebar
    : DEFAULT_META_LAYOUT_PREFS.hideRightSidebar;
  const listWidthPx = obj.listWidthPx === null || obj.listWidthPx === undefined
    ? null
    : clampMetaListWidth(obj.listWidthPx);
  return {hideRightSidebar, listWidthPx};
}

export function mergeMetaLayoutPrefs(
  current: DesktopMetaLayoutPrefs,
  patch: unknown,
): DesktopMetaLayoutPrefs | null {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const obj = patch as Record<string, unknown>;
  const hasHide = Object.prototype.hasOwnProperty.call(obj, 'hideRightSidebar');
  const hasWidth = Object.prototype.hasOwnProperty.call(obj, 'listWidthPx');
  if (!hasHide && !hasWidth) return null;
  let hideRightSidebar = current.hideRightSidebar;
  if (hasHide) {
    if (typeof obj.hideRightSidebar !== 'boolean') return null;
    hideRightSidebar = obj.hideRightSidebar;
  }
  let listWidthPx = current.listWidthPx;
  if (hasWidth) {
    if (obj.listWidthPx === null) {
      listWidthPx = null;
    } else if (typeof obj.listWidthPx === 'number' && Number.isFinite(obj.listWidthPx) && obj.listWidthPx > 0) {
      listWidthPx = clampMetaListWidth(obj.listWidthPx);
    } else {
      return null;
    }
  }
  return {hideRightSidebar, listWidthPx};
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
  alias?: string;
  unreadCount?: number;
};
export type DesktopAutoTranslateSkipReason = 'group_chat' | 'unsupported_chat' | 'syncing_thread';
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
  alias?: string;
  pageId?: string;
  canGoBack?: boolean;
  canGoForward?: boolean;
  accountStatus: WaAccountStatus | 'unregistered' | 'unknown';
  pendingQueue: number;
  pendingMedia: number;
  unreadCount?: number;
  lastSyncAt: string | null;
  lastError: string;
  slotRecovery?: DesktopSlotRecovery | null;
  autoTranslateSkipReason?: DesktopAutoTranslateSkipReason | null;
  slot: string;
  slots: string[];
  slotsByPlatform?: Partial<Record<ChatPlatform, string[]>>;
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
  getDesktopPrefs?(): Promise<DesktopShellPrefs>;
  saveDesktopPrefs?(patch: Partial<DesktopShellPrefs>): Promise<DesktopShellPrefsResult>;
  syncSlotMetadata?(input: DesktopSlotMetadataSync): Promise<void>;
  bot?: BotDesktopBridge;
  setWhatsAppLayout(layout: {visible: boolean; bounds: DesktopRect | null; platform?: ChatPlatform}): Promise<void>;
  getStatus(): Promise<DesktopSyncStatus>;
  refreshSync(): Promise<DesktopSyncStatus>;
  switchPlatform?(platform: ChatPlatform): Promise<DesktopSyncStatus>;
  switchSlot(slot: string | {slot: string; platform?: ChatPlatform}): Promise<DesktopSyncStatus>;
  addSlot(): Promise<DesktopSyncStatus>;
  removeSlot?(input: string | {slot: string; platform?: ChatPlatform}): Promise<DesktopSyncStatus>;
  resetSlot?(input?: string | {slot?: string; platform?: ChatPlatform}): Promise<DesktopSyncStatus>;
  reloadSlot?(input?: string | {slot?: string; platform?: ChatPlatform}): Promise<DesktopSyncStatus>;
  navigateHistory?(direction: 'back' | 'forward'): Promise<void>;
  fillComposer(input: DesktopFillComposerInput): Promise<DesktopFillComposerResult>;
  setAutoTranslate(enabled: boolean): Promise<void>;
  setWhatsAppZoom?(zoom: number): Promise<void>;
  setSendTranslateConfig?(config: DesktopSendTranslateConfig): Promise<void>;
  getMetaLayoutPrefs?(): Promise<DesktopMetaLayoutPrefs>;
  setMetaLayoutPrefs?(patch: DesktopMetaLayoutPatch): Promise<DesktopMetaLayoutPrefs>;
  onStatus(cb: (status: DesktopSyncStatus) => void): () => void;
  onActiveChat(cb: (chat: DesktopActiveChat | null) => void): () => void;
  onSyncNotice(cb: (message: string) => void): () => void;
  onTrayNavigateSlot?(cb: (payload: DesktopTrayNavigatePayload) => void): () => void;
  onMetaLayoutPrefs?(cb: (prefs: DesktopMetaLayoutPrefs) => void): () => void;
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
