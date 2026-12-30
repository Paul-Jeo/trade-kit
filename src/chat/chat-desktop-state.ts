import {
  normalizeDesktopBounds,
  shouldHideNativeOverlay,
  type DesktopActiveChat,
  type DesktopAutoTranslateSkipReason,
  type DesktopFillComposerInput,
  type DesktopRect,
  type DesktopSyncStatus,
  type TradeKitDesktopBridge,
} from '../chat-desktop-bridge.ts';
import {
  CHAT_PLATFORMS,
  normalizeChatPlatform,
  parseMetaPeerKey,
  type ChatReminder,
  type ChatPlatform,
  type ChatThread,
  type WaAccount,
} from '../chat-types.ts';
import {readableError} from '../shared/ui-errors.ts';
import type {DraftStore} from './chat-translate-state.ts';
import {stripJid} from './chat-utils.ts';

export type ChatViewMode = 'live' | 'archive';
export type DesktopStatusTone = 'neutral' | 'ok' | 'warn' | 'danger';

export interface DesktopStatusPresentation {
  waLabel: string;
  waTone: DesktopStatusTone;
  accountLabel: string;
  accountTone: DesktopStatusTone | null;
  queueLabel: string;
  errorLabel: string;
  translateHint: string;
  slot: string;
  slots: string[];
}

export function formatAutoTranslateSkipHint(reason?: DesktopAutoTranslateSkipReason | null): string {
  switch (reason) {
    case 'group_chat':
      return '群聊暂不自动翻译';
    case 'unsupported_chat':
      return '此类型会话暂不自动翻译';
    case 'syncing_thread':
      return '等待会话同步';
    default:
      return '';
  }
}

export interface HostRectLike {
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  x?: number;
  y?: number;
  width: number;
  height: number;
}

export interface ViewportLike {
  width: number;
  height: number;
}

export interface WhatsAppLayoutPayload {
  visible: boolean;
  bounds: DesktopRect | null;
  platform?: ChatPlatform;
}

export interface FillComposerEvaluation {
  ok: boolean;
  shouldAdopt: boolean;
  toast: {text: string; kind: 'success' | 'error'};
}

function resolveBridgeObject(host?: {tradeKitDesktop?: unknown} | null): Record<string, unknown> | null {
  const target = host === undefined ? (typeof window !== 'undefined' ? window : null) : host;
  const raw = target?.tradeKitDesktop;
  if (!raw || typeof raw !== 'object') return null;
  return raw as Record<string, unknown>;
}

export function getDesktopBridge(host?: {tradeKitDesktop?: unknown} | null): TradeKitDesktopBridge | null {
  const candidate = resolveBridgeObject(host);
  if (!candidate) return null;
  if (
    typeof candidate.setWhatsAppLayout !== 'function' ||
    typeof candidate.getStatus !== 'function' ||
    typeof candidate.onStatus !== 'function' ||
    typeof candidate.onActiveChat !== 'function'
  ) {
    return null;
  }
  return candidate as unknown as TradeKitDesktopBridge;
}

export function getDesktopFillComposer(
  host?: {tradeKitDesktop?: unknown} | null,
): TradeKitDesktopBridge['fillComposer'] | null {
  const candidate = resolveBridgeObject(host);
  if (!candidate || typeof candidate.fillComposer !== 'function') return null;
  return (candidate as unknown as TradeKitDesktopBridge).fillComposer.bind(candidate);
}

function nonNegativeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function acceptsDesktopStatus(
  previous: DesktopSyncStatus | null,
  next: DesktopSyncStatus,
  target: ChatPlatform,
): boolean {
  const reset = next.waState === 'idle' && next.generation !== undefined;
  if (!reset && (next.platform ?? 'whatsapp') !== target) return false;
  if (!previous) return true;
  if ((next.generation ?? -1) !== (previous.generation ?? -1)) {
    return (next.generation ?? -1) > (previous.generation ?? -1);
  }
  if (previous.switchSeq === undefined) return true;
  if (next.switchSeq !== previous.switchSeq) return (next.switchSeq ?? -1) > previous.switchSeq;
  return next.slot === previous.slot && next.platform === previous.platform
    && (next.revision ?? 0) >= (previous.revision ?? 0);
}

export function acceptsDesktopChat(
  status: DesktopSyncStatus | null,
  chat: DesktopActiveChat | null,
  target: ChatPlatform,
): boolean {
  if (!chat) return status?.switchSeq === undefined;
  if ((chat.platform ?? 'whatsapp') !== target) return false;
  if (status?.switchSeq === undefined) return chat.switchSeq === undefined;
  return chat.generation === status.generation && chat.switchSeq === status.switchSeq
    && chat.slot === status.slot && chat.platform === status.platform
    && (chat.revision ?? 0) >= (status.revision ?? 0);
}

export function describeDesktopStatus(
  status: DesktopSyncStatus | null,
  platform?: ChatPlatform,
  switching = false,
  switchError = '',
): DesktopStatusPresentation {
  const effectivePlatform = normalizeChatPlatform(platform ?? status?.platform);
  const platformName = CHAT_PLATFORMS[effectivePlatform];
  if (!status || switching || switchError) {
    return {
      waLabel: switchError ? `切换至 ${platformName} 失败` : switching ? `正在切换至 ${platformName}…` : `正在连接 ${platformName}…`,
      waTone: switchError ? 'danger' : 'neutral',
      accountLabel: '',
      accountTone: null,
      queueLabel: '',
      errorLabel: '',
      translateHint: '',
      slot: 'primary',
      slots: ['primary'],
    };
  }

  let waLabel = `正在打开 ${platformName}…`;
  let waTone: DesktopStatusTone = 'neutral';
  switch (status.waState) {
    case 'idle':
      waLabel = `等待连接 ${platformName}`;
      waTone = 'neutral';
      break;
    case 'loading':
      waLabel = `正在打开 ${platformName}…`;
      waTone = 'neutral';
      break;
    case 'qr':
      waLabel = `请扫码登录 ${platformName}`;
      waTone = 'warn';
      break;
    case 'login':
      waLabel = `请登录 ${platformName}`;
      waTone = 'warn';
      break;
    case 'ready':
      waLabel = `${platformName} 已连接`;
      waTone = 'ok';
      break;
    case 'error':
      waLabel = `${platformName} 连接中断`;
      waTone = 'danger';
      break;
    case 'unsupported':
      waLabel = '当前页面暂不支持自动读取';
      waTone = 'warn';
      break;
  }

  let accountLabel = '';
  let accountTone: DesktopStatusTone | null = null;
  switch (status.accountStatus) {
    case 'pending':
      accountLabel = '等待管理员启用同步';
      accountTone = 'warn';
      break;
    case 'active':
      accountLabel = '已启用同步';
      accountTone = 'ok';
      break;
    case 'disabled':
      accountLabel = '同步已停用，请联系管理员';
      accountTone = 'danger';
      break;
    case 'unregistered':
      if (status.waState === 'ready') {
        accountLabel = '正在核对账号';
        accountTone = 'neutral';
      }
      break;
    case 'unknown':
      if (status.waState === 'ready') {
        accountLabel = '待刷新同步状态';
        accountTone = 'warn';
      }
      break;
  }

  const pendingQueue = nonNegativeCount(status.pendingQueue);
  const pendingMedia = nonNegativeCount(status.pendingMedia);
  let queueLabel = '';
  if (pendingQueue > 0 && pendingMedia > 0) {
    queueLabel = `待上传 ${pendingQueue} 批消息 · ${pendingMedia} 个附件`;
  } else if (pendingQueue > 0) {
    queueLabel = `待上传 ${pendingQueue} 批消息`;
  } else if (pendingMedia > 0) {
    queueLabel = `待上传 ${pendingMedia} 个附件`;
  }

  const rawError = typeof status.lastError === 'string' ? status.lastError.trim() : '';
  const redundantError =
    (status.accountStatus === 'pending' && rawError === '待管理员审批') ||
    (status.accountStatus === 'disabled' && rawError === '账号已停用');
  const errorLabel =
    rawError && !redundantError ? readableError(rawError, '同步暂时受阻，请稍后重试。') : '';

  const slots = Array.isArray(status.slots) && status.slots.length > 0 ? status.slots : [status.slot || 'primary'];
  const slot = status.slot || slots[0] || 'primary';

  const translateHint = status.waState === 'ready'
    ? formatAutoTranslateSkipHint(status.autoTranslateSkipReason)
    : '';

  return {
    waLabel,
    waTone,
    accountLabel,
    accountTone,
    queueLabel,
    errorLabel,
    translateHint,
    slot,
    slots,
  };
}

export function formatDesktopSlotLabel(
  slot: string,
  index: number,
  status?: Pick<DesktopSyncStatus, 'slot' | 'waJid' | 'accountName' | 'alias' | 'platform' | 'liveViews'> | null,
  aliases?: Readonly<Record<string, string>> | null,
): string {
  const platform = status?.platform;
  const fromMap =
    (platform ? aliases?.[`${platform}:${slot}`]?.trim() : '') ||
    aliases?.[slot]?.trim() ||
    '';
  if (fromMap) return fromMap;
  const fromActiveStatus = status && status.slot === slot ? status.alias?.trim() || '' : '';
  if (fromActiveStatus) return fromActiveStatus;
  const fromLiveView = status?.liveViews?.find(
    view => view.slot === slot && (!platform || view.platform === platform),
  )?.alias?.trim() || '';
  if (fromLiveView) return fromLiveView;
  const base = slot === 'primary' ? '主账号' : `账号 ${index + 1}`;
  if (status && status.slot === slot) {
    const display = status.accountName?.trim() || stripJid(status.waJid);
    if (display) return `${base} (${display})`;
  }
  return base;
}

export function matchActiveChatThread(
  activeChat: DesktopActiveChat | null,
  threads: readonly ChatThread[],
  accounts: readonly WaAccount[],
  activeThreadDetail?: ChatThread | null,
): ChatThread | null {
  if (!activeChat) return null;

  const targetThreadId = activeChat.threadId?.trim();
  if (targetThreadId) {
    if (activeThreadDetail?.id === targetThreadId) return activeThreadDetail;
    const byId = threads.find(item => item.id === targetThreadId);
    if (byId) return byId;
  }

  const peerJid = activeChat.peerJid.trim();
  const waJid = activeChat.waJid.trim();
  if (!peerJid || !waJid) return null;

  const matchedAccountIds = new Set(
    accounts.filter(account => account.waJid.trim() === waJid).map(account => account.id),
  );
  if (matchedAccountIds.size === 0) return null;

  if (
    activeThreadDetail &&
    matchedAccountIds.has(activeThreadDetail.waAccountId) &&
    activeThreadDetail.peerJid === peerJid
  ) {
    return activeThreadDetail;
  }

  return (
    threads.find(item => matchedAccountIds.has(item.waAccountId) && item.peerJid === peerJid) ??
    null
  );
}

export function resolveDesktopActiveThreadId(
  activeChat: DesktopActiveChat | null,
  threads: readonly ChatThread[],
  accounts: readonly WaAccount[],
  activeThreadDetail?: ChatThread | null,
): string | null {
  if (!activeChat) return null;
  const targetThreadId = activeChat.threadId?.trim();
  if (targetThreadId) return targetThreadId;
  return matchActiveChatThread(activeChat, threads, accounts, activeThreadDetail)?.id ?? null;
}

export function computeHostDesktopRect(
  rect: HostRectLike | null | undefined,
  viewport: ViewportLike | null | undefined,
): DesktopRect | null {
  if (!rect || !viewport) return null;
  const rawX = typeof rect.left === 'number' ? rect.left : rect.x;
  const rawY = typeof rect.top === 'number' ? rect.top : rect.y;
  const rawWidth = rect.width;
  const rawHeight = rect.height;
  const rawViewportWidth = viewport.width;
  const rawViewportHeight = viewport.height;

  if (
    typeof rawX !== 'number' ||
    typeof rawY !== 'number' ||
    typeof rawWidth !== 'number' ||
    typeof rawHeight !== 'number' ||
    typeof rawViewportWidth !== 'number' ||
    typeof rawViewportHeight !== 'number'
  ) {
    return null;
  }
  if (
    !Number.isFinite(rawX) ||
    !Number.isFinite(rawY) ||
    !Number.isFinite(rawWidth) ||
    !Number.isFinite(rawHeight) ||
    !Number.isFinite(rawViewportWidth) ||
    !Number.isFinite(rawViewportHeight) ||
    rawWidth <= 0 ||
    rawHeight <= 0 ||
    rawViewportWidth <= 0 ||
    rawViewportHeight <= 0
  ) {
    return null;
  }

  const rawRight =
    typeof rect.right === 'number' && Number.isFinite(rect.right) ? rect.right : rawX + rawWidth;
  const rawBottom =
    typeof rect.bottom === 'number' && Number.isFinite(rect.bottom) ? rect.bottom : rawY + rawHeight;

  const vw = Math.floor(rawViewportWidth);
  const vh = Math.floor(rawViewportHeight);
  const x = Math.max(0, Math.ceil(rawX));
  const y = Math.max(0, Math.ceil(rawY));
  const right = Math.min(vw, Math.floor(rawRight));
  const bottom = Math.min(vh, Math.floor(rawBottom));
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0) return null;

  return normalizeDesktopBounds({x, y, width, height}, {width: vw, height: vh});
}

export function computeWhatsAppLayoutPayload(input: {
  hasBridge: boolean;
  blocked: boolean;
  mode: ChatViewMode;
  hasModalOpen: boolean;
  pageVisible: boolean;
  narrowPanelActive?: boolean;
  platform?: ChatPlatform;
  rect: HostRectLike | null | undefined;
  viewport: ViewportLike | null | undefined;
}): WhatsAppLayoutPayload {
  const platformPatch = input.platform !== undefined ? {platform: input.platform} : {};
  const inLiveChatMode =
    input.hasBridge && !input.blocked && input.mode === 'live' && !input.narrowPanelActive;
  if (
    shouldHideNativeOverlay({
      inLiveChatMode,
      hasModalOpen: input.hasModalOpen,
      visible: input.pageVisible,
    })
  ) {
    return {visible: false, bounds: null, ...platformPatch};
  }
  const bounds = computeHostDesktopRect(input.rect, input.viewport);
  if (!bounds) {
    return {visible: false, bounds: null, ...platformPatch};
  }
  return {visible: true, bounds, ...platformPatch};
}

export function isSameWhatsAppLayout(
  a: WhatsAppLayoutPayload | null,
  b: WhatsAppLayoutPayload | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.visible !== b.visible) return false;
  if (a.platform !== b.platform) return false;
  if (a.bounds === b.bounds) return true;
  if (!a.bounds || !b.bounds) return false;
  return (
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height
  );
}

export function hasOpenModalInDocument(
  root?: {querySelector?: (selector: string) => unknown} | null,
): boolean {
  if (!root || typeof root.querySelector !== 'function') return false;
  return Boolean(root.querySelector('[aria-modal="true"]'));
}

export function hasBlockingOverlay(
  root?: {querySelector?: (selector: string) => unknown} | null,
  hostEl?: {closest?: (selector: string) => unknown} | null,
): boolean {
  if (hasOpenModalInDocument(root)) return true;
  if (hostEl && typeof hostEl.closest === 'function' && Boolean(hostEl.closest('[inert]'))) {
    return true;
  }
  if (
    root &&
    typeof root.querySelector === 'function' &&
    (Boolean(root.querySelector('.sidebar-scrim')) ||
      Boolean(root.querySelector('.sb-popover')) ||
      Boolean(root.querySelector('.chat-slot-context-menu')))
  ) {
    return true;
  }
  return false;
}

export function isSameDesktopActiveChat(
  a: DesktopActiveChat | null,
  b: DesktopActiveChat | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    (a.platform ?? '') === (b.platform ?? '') &&
    a.slot === b.slot && a.generation === b.generation && a.switchSeq === b.switchSeq &&
    a.waJid === b.waJid &&
    a.peerJid === b.peerJid &&
    a.peerPhone === b.peerPhone &&
    a.peerName === b.peerName &&
    a.isGroup === b.isGroup &&
    (a.threadId ?? '') === (b.threadId ?? '')
  );
}

export function matchesDesktopActiveChat(
  chat: DesktopActiveChat | null,
  expected: {waJid: string; peerJid: string},
): boolean {
  if (!chat) return false;
  const expectedPeer = expected.peerJid.trim();
  const expectedWa = expected.waJid.trim();
  if (!expectedPeer || chat.peerJid.trim() !== expectedPeer) return false;
  if (expectedWa && chat.waJid.trim() !== expectedWa) return false;
  return true;
}

export function reminderFillInput(
  reminder: Pick<ChatReminder, 'platform' | 'waAccountId' | 'threadId' | 'peerJid' | 'draftText'>,
  account: WaAccount | undefined,
  status: DesktopSyncStatus | null,
  chat: DesktopActiveChat | null,
): DesktopFillComposerInput | null {
  const {platform, waAccountId, threadId, peerJid, draftText} = reminder;
  if (!draftText.trim() || !account || account.id !== waAccountId || account.status !== 'active' ||
    !status || status.waState !== 'ready' || status.accountStatus !== 'active' || !status.slot ||
    status.platform !== platform || status.waJid !== account.waJid || !chat || chat.isGroup ||
    chat.waJid !== account.waJid || chat.peerJid !== peerJid || chat.threadId !== threadId ||
    chat.platform !== platform || chat.slot !== status.slot || chat.switchSeq !== status.switchSeq ||
    chat.generation !== status.generation) return null;
  const pageId = status.pageId ?? '';
  if (platform === 'meta' && (!pageId || parseMetaPeerKey(peerJid)?.pageId !== pageId)) return null;
  return {platform, waJid: account.waJid, peerJid, slot: status.slot, pageId, text: draftText};
}

export function resolveLiveFillTarget(
  chat: DesktopActiveChat | null,
): {waJid: string; peerJid: string} | null {
  if (!chat) return null;
  const waJid = chat.waJid.trim();
  const peerJid = chat.peerJid.trim();
  if (!waJid || !peerJid) return null;
  return {waJid, peerJid};
}

export function canApplyLiveFillTarget(
  expected: {waJid: string; peerJid: string} | null,
  current: DesktopActiveChat | null,
): boolean {
  if (!expected) return false;
  const waJid = expected.waJid.trim();
  const peerJid = expected.peerJid.trim();
  if (!waJid || !peerJid) return false;
  return matchesDesktopActiveChat(current, {waJid, peerJid});
}

export function liveDraftKeyForChat(waJid: string, peerJid: string): string {
  const cleanWa = waJid.trim();
  const cleanPeer = peerJid.trim();
  return cleanWa && cleanPeer ? `live:${cleanWa}::${cleanPeer}` : '';
}

export function liveDraftConflictKey(
  sourceKey: string,
  sourceVersion: number,
  targetThreadId: string,
): string {
  return `${sourceKey}@v${sourceVersion}->${targetThreadId}`;
}

export function migrateLiveDraftToThread(
  store: DraftStore,
  params: {
    waJid: string;
    peerJid: string;
    targetThreadId: string;
    targetThreadWaJid: string;
    targetThreadPeerJid: string;
    handledConflicts?: ReadonlySet<string>;
  },
): {
  store: DraftStore;
  migrated: boolean;
  cancelledOldKey: string | null;
  conflictKey: string | null;
} {
  const targetId = params.targetThreadId.trim();
  const sourceWa = params.waJid.trim();
  const sourcePeer = params.peerJid.trim();
  if (
    !targetId ||
    !sourceWa ||
    !sourcePeer ||
    params.targetThreadWaJid.trim() !== sourceWa ||
    params.targetThreadPeerJid.trim() !== sourcePeer
  ) {
    return {store, migrated: false, cancelledOldKey: null, conflictKey: null};
  }

  const sourceKey = liveDraftKeyForChat(sourceWa, sourcePeer);
  if (!sourceKey || sourceKey === targetId) {
    return {store, migrated: false, cancelledOldKey: null, conflictKey: null};
  }

  const source = store[sourceKey];
  const sourceHasContent = Boolean(
    source &&
      (source.text.length > 0 ||
        source.targetLang !== null ||
        source.result !== null ||
        source.translating),
  );
  if (!source || !sourceHasContent) {
    return {store, migrated: false, cancelledOldKey: null, conflictKey: null};
  }

  const conflictKey = liveDraftConflictKey(sourceKey, source.version, targetId);
  if (params.handledConflicts?.has(conflictKey)) {
    return {store, migrated: false, cancelledOldKey: null, conflictKey: null};
  }

  const target = store[targetId];
  const targetHasContent = Boolean(
    target &&
      (target.text.length > 0 ||
        target.targetLang !== null ||
        target.result !== null ||
        target.translating),
  );
  if (targetHasContent) {
    return {store, migrated: false, cancelledOldKey: null, conflictKey};
  }

  const nextStore: DraftStore = {...store};
  delete nextStore[sourceKey];
  const hadInFlight = source.translating || source.activeRequestVersion !== null;
  nextStore[targetId] = {
    ...source,
    version: hadInFlight ? source.version + 1 : source.version,
    translating: false,
    activeRequestVersion: null,
    activeRequestTargetLang: null,
  };
  return {
    store: nextStore,
    migrated: true,
    cancelledOldKey: hadInFlight ? sourceKey : null,
    conflictKey: null,
  };
}

export function evaluateFillComposerResult(result: unknown): FillComposerEvaluation {
  if (result && typeof result === 'object' && (result as {ok?: unknown}).ok === true) {
    return {
      ok: true,
      shouldAdopt: true,
      toast: {text: '已填入发送框', kind: 'success'},
    };
  }
  const rawReason =
    result && typeof result === 'object' && typeof (result as {reason?: unknown}).reason === 'string'
      ? (result as {reason: string}).reason.trim()
      : '';
  return {
    ok: false,
    shouldAdopt: false,
    toast: {
      text: rawReason ? readableError(rawReason, '未能填入发送框，请改用复制。') : '未能填入发送框，请改用复制。',
      kind: 'error',
    },
  };
}

export function desktopActiveChatDisplayTitle(chat: DesktopActiveChat | null): string {
  if (!chat) return '当前对话';
  return chat.peerName.trim() || chat.peerPhone.trim() || stripJid(chat.peerJid) || '未知联系人';
}

export function desktopActiveChatKey(chat: DesktopActiveChat | null): string {
  if (!chat) return '';
  return `${chat.waJid.trim()}::${chat.peerJid.trim()}`;
}
