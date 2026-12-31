import {
  formatUnreadBadge,
  type DesktopLiveViewSummary,
  type DesktopSyncStatus,
} from '../chat-desktop-bridge.ts';
import {
  CHAT_PLATFORMS,
  isChatPlatform,
  type ChatPlatform,
  type WaAccount,
} from '../chat-types.ts';
import type {DesktopStatusPresentation, DesktopStatusTone} from './chat-desktop-state.ts';
import {avatarInitials, type StorageLike} from './chat-prefs.ts';
import {stripJid} from './chat-utils.ts';

export const ORBIT_RAIL_STORAGE_KEY = 'trade_kit_chat_orbit_rail_v1';
export const ORBIT_RAIL_COMPACT_WIDTH = 64;
export const ORBIT_RAIL_EXPANDED_WIDTH = 208;
export const MAX_SLOT_ALIAS_LENGTH = 32;

const PLATFORM_LIST: readonly ChatPlatform[] = ['whatsapp', 'zalo', 'meta'];

export const PLATFORM_SHORT_LABEL: Readonly<Record<ChatPlatform, string>> = Object.freeze({
  whatsapp: 'WA',
  zalo: 'Zalo',
  meta: 'Meta',
});

export interface OrbitPendingSlotSync {
  alias?: boolean;
  companyId?: boolean;
}

export interface OrbitRailPrefs {
  compact: boolean;
  unreadOnly: boolean;
  slotOrder: string[];
  aliases: Record<string, string>;
  companyIds?: Record<string, string>;
  pendingSync?: Record<string, OrbitPendingSlotSync>;
}

export interface OrbitSlotItem {
  key: string;
  platform: ChatPlatform;
  slot: string;
  platformIndex: number;
  platformSlotCount: number;
  isPrimary: boolean;
  isActive: boolean;
  waJid: string;
  accountId: string | null;
  alias: string;
  companyId: string;
  companyName: string;
  microBadge: string;
  defaultTitle: string;
  displayName: string;
  subText: string;
  subIsMono: boolean;
  unreadCount: number;
  unreadBadge: string;
  pendingCount: number;
  waState: DesktopLiveViewSummary['waState'];
  dotTone: DesktopStatusTone;
  warm: boolean;
}

export function formatOrbitMicroAlias(rawAlias: string): string {
  const trimmed = rawAlias.trim();
  if (!trimmed) return '';
  const chars = Array.from(trimmed);
  if (chars.length <= 2) return trimmed.toUpperCase();
  const initials = avatarInitials(trimmed);
  return initials === '?' ? chars.slice(0, 2).join('').toUpperCase() : initials;
}

export function resolveOrbitSlotMicroBadge(input: {
  alias: string;
  platformIndex: number;
  platformSlotCount: number;
}): string {
  const shortAlias = formatOrbitMicroAlias(input.alias);
  if (shortAlias) return shortAlias;
  if (input.platformSlotCount > 1) return String(input.platformIndex + 1);
  return '';
}

export interface OrbitUnreadFilterResult {
  visibleItems: OrbitSlotItem[];
  totalUnread: number;
  unreadAccountCount: number;
  hasAnyUnread: boolean;
}

export function slotCompositeKey(platform: ChatPlatform, slot: string): string {
  return `${platform}:${slot}`;
}

export function parseSlotCompositeKey(
  raw: string,
): {platform: ChatPlatform; slot: string} | null {
  if (typeof raw !== 'string') return null;
  const sep = raw.indexOf(':');
  if (sep <= 0 || sep >= raw.length - 1) return null;
  const platform = raw.slice(0, sep);
  const slot = raw.slice(sep + 1).trim();
  if (!isChatPlatform(platform) || !slot) return null;
  return {platform, slot};
}

export function createDefaultOrbitRailPrefs(): OrbitRailPrefs {
  return {
    compact: false,
    unreadOnly: false,
    slotOrder: [],
    aliases: {},
  };
}

export function sanitizeOrbitRailPrefs(raw: unknown): OrbitRailPrefs {
  const defaults = createDefaultOrbitRailPrefs();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const obj = raw as Record<string, unknown>;

  const compact = typeof obj.compact === 'boolean' ? obj.compact : defaults.compact;
  const unreadOnly = typeof obj.unreadOnly === 'boolean' ? obj.unreadOnly : defaults.unreadOnly;

  const slotOrder: string[] = [];
  const seenKeys = new Set<string>();
  if (Array.isArray(obj.slotOrder)) {
    for (const item of obj.slotOrder) {
      if (typeof item !== 'string') continue;
      const parsed = parseSlotCompositeKey(item);
      if (!parsed) continue;
      const normalized = slotCompositeKey(parsed.platform, parsed.slot);
      if (seenKeys.has(normalized)) continue;
      seenKeys.add(normalized);
      slotOrder.push(normalized);
      if (slotOrder.length >= 120) break;
    }
  }

  const aliases: Record<string, string> = {};
  if (obj.aliases && typeof obj.aliases === 'object' && !Array.isArray(obj.aliases)) {
    for (const [rawKey, rawValue] of Object.entries(obj.aliases as Record<string, unknown>)) {
      const parsed = parseSlotCompositeKey(rawKey);
      if (!parsed || typeof rawValue !== 'string') continue;
      const clean = rawValue.trim().slice(0, MAX_SLOT_ALIAS_LENGTH);
      if (!clean) continue;
      aliases[slotCompositeKey(parsed.platform, parsed.slot)] = clean;
    }
  }

  const companyIds: Record<string, string> = {};
  if (obj.companyIds && typeof obj.companyIds === 'object' && !Array.isArray(obj.companyIds)) {
    for (const [rawKey, rawValue] of Object.entries(obj.companyIds as Record<string, unknown>)) {
      const parsed = parseSlotCompositeKey(rawKey);
      if (!parsed || typeof rawValue !== 'string') continue;
      const clean = rawValue.trim().slice(0, 128);
      if (!clean || /[\x00-\x1f]/.test(clean)) continue;
      companyIds[slotCompositeKey(parsed.platform, parsed.slot)] = clean;
    }
  }

  const pendingSync: Record<string, OrbitPendingSlotSync> = {};
  if (obj.pendingSync && typeof obj.pendingSync === 'object' && !Array.isArray(obj.pendingSync)) {
    for (const [rawKey, rawValue] of Object.entries(obj.pendingSync as Record<string, unknown>)) {
      const parsed = parseSlotCompositeKey(rawKey);
      if (!parsed || !rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) continue;
      const rec = rawValue as Record<string, unknown>;
      const entry: OrbitPendingSlotSync = {};
      if (rec.alias === true) entry.alias = true;
      if (rec.companyId === true) entry.companyId = true;
      if (entry.alias || entry.companyId) {
        pendingSync[slotCompositeKey(parsed.platform, parsed.slot)] = entry;
      }
    }
  }

  return {
    compact,
    unreadOnly,
    slotOrder,
    aliases,
    ...(Object.keys(companyIds).length > 0 ? {companyIds} : {}),
    ...(Object.keys(pendingSync).length > 0 ? {pendingSync} : {}),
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

export function loadOrbitRailPrefs(storage?: StorageLike | null): OrbitRailPrefs {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return createDefaultOrbitRailPrefs();
  try {
    const raw = target.getItem(ORBIT_RAIL_STORAGE_KEY);
    if (!raw) return createDefaultOrbitRailPrefs();
    return sanitizeOrbitRailPrefs(JSON.parse(raw));
  } catch {
    return createDefaultOrbitRailPrefs();
  }
}

export function saveOrbitRailPrefs(
  prefs: OrbitRailPrefs,
  storage?: StorageLike | null,
): boolean {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return false;
  try {
    target.setItem(ORBIT_RAIL_STORAGE_KEY, JSON.stringify(sanitizeOrbitRailPrefs(prefs)));
    return true;
  } catch {
    return false;
  }
}

export function setSlotAlias(
  aliases: Readonly<Record<string, string>>,
  key: string,
  rawAlias: string,
): Record<string, string> {
  const parsed = parseSlotCompositeKey(key);
  if (!parsed) return {...aliases};
  const normalizedKey = slotCompositeKey(parsed.platform, parsed.slot);
  const clean = rawAlias.trim().slice(0, MAX_SLOT_ALIAS_LENGTH);
  const next = {...aliases};
  if (!clean) {
    delete next[normalizedKey];
  } else {
    next[normalizedKey] = clean;
  }
  return next;
}

export function setSlotCompanyId(
  companyIds: Readonly<Record<string, string>> | undefined,
  key: string,
  rawCompanyId: string | null | undefined,
): Record<string, string> | undefined {
  const parsed = parseSlotCompositeKey(key);
  if (!parsed) return companyIds ? {...companyIds} : undefined;
  const normalizedKey = slotCompositeKey(parsed.platform, parsed.slot);
  const clean = typeof rawCompanyId === 'string' ? rawCompanyId.trim().slice(0, 128) : '';
  const next = {...(companyIds ?? {})};
  if (!clean) {
    delete next[normalizedKey];
  } else {
    next[normalizedKey] = clean;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function setSlotPendingSync(
  pendingSync: Readonly<Record<string, OrbitPendingSlotSync>> | undefined,
  key: string,
  patch: OrbitPendingSlotSync | null,
): Record<string, OrbitPendingSlotSync> | undefined {
  const parsed = parseSlotCompositeKey(key);
  if (!parsed) return pendingSync ? {...pendingSync} : undefined;
  const normalizedKey = slotCompositeKey(parsed.platform, parsed.slot);
  const next = {...(pendingSync ?? {})};
  if (!patch) {
    delete next[normalizedKey];
  } else {
    const merged: OrbitPendingSlotSync = {
      ...(next[normalizedKey] ?? {}),
      ...patch,
    };
    if (!merged.alias) delete merged.alias;
    if (!merged.companyId) delete merged.companyId;
    if (merged.alias || merged.companyId) {
      next[normalizedKey] = merged;
    } else {
      delete next[normalizedKey];
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function reconcileOrbitPrefsFromAccounts(input: {
  prefs: OrbitRailPrefs;
  accounts: readonly WaAccount[];
  liveViews?: readonly DesktopLiveViewSummary[];
  activePlatform?: ChatPlatform;
  desktopStatus?: DesktopSyncStatus | null;
}): OrbitRailPrefs {
  const {prefs, accounts, liveViews = [], activePlatform, desktopStatus} = input;
  if (!accounts.length) return prefs;
  const byJid = new Map<string, WaAccount>();
  for (const account of accounts) {
    if (account.waJid) byJid.set(account.waJid, account);
  }
  const slotToView = new Map<string, {waJid: string; accountName: string}>();
  for (const view of liveViews) {
    if (view.waJid) {
      slotToView.set(slotCompositeKey(view.platform, view.slot), {
        waJid: view.waJid,
        accountName: view.accountName?.trim() || '',
      });
    }
  }
  if (activePlatform && desktopStatus?.slot && desktopStatus.waJid) {
    slotToView.set(slotCompositeKey(activePlatform, desktopStatus.slot), {
      waJid: desktopStatus.waJid,
      accountName: desktopStatus.accountName?.trim() || '',
    });
  }
  let changed = false;
  const nextAliases = {...prefs.aliases};
  const nextCompanyIds = {...(prefs.companyIds ?? {})};
  let nextPending: Record<string, OrbitPendingSlotSync> | undefined = prefs.pendingSync
    ? {...prefs.pendingSync}
    : undefined;

  for (const [key, info] of slotToView) {
    const account = byJid.get(info.waJid);
    if (!account) continue;
    const pending = nextPending?.[key];
    const serverLabel = account.label.trim().slice(0, MAX_SLOT_ALIAS_LENGTH);
    const serverCustomAlias = serverLabel && serverLabel !== info.accountName ? serverLabel : '';
    const currentAlias = nextAliases[key] ?? '';

    if (pending?.alias) {
      if (currentAlias === serverCustomAlias || (currentAlias && currentAlias === serverLabel)) {
        nextPending = setSlotPendingSync(nextPending, key, {alias: false});
        changed = true;
      }
    } else if (currentAlias !== serverCustomAlias) {
      if (serverCustomAlias) nextAliases[key] = serverCustomAlias;
      else delete nextAliases[key];
      changed = true;
    }

    const serverCompany = account.companyId?.trim() || '';
    const currentCompany = nextCompanyIds[key] ?? '';
    if (pending?.companyId) {
      if (currentCompany === serverCompany) {
        nextPending = setSlotPendingSync(nextPending, key, {companyId: false});
        changed = true;
      }
    } else if (currentCompany !== serverCompany) {
      if (serverCompany) nextCompanyIds[key] = serverCompany;
      else delete nextCompanyIds[key];
      changed = true;
    }
  }
  if (!changed) return prefs;
  return {
    ...prefs,
    aliases: nextAliases,
    ...(Object.keys(nextCompanyIds).length > 0 ? {companyIds: nextCompanyIds} : {companyIds: undefined}),
    ...(nextPending && Object.keys(nextPending).length > 0 ? {pendingSync: nextPending} : {pendingSync: undefined}),
  };
}

export function removeSlotMetadata(prefs: OrbitRailPrefs, key: string): OrbitRailPrefs {
  const nextAliases = {...prefs.aliases};
  delete nextAliases[key];
  const nextCompanyIds = {...(prefs.companyIds ?? {})};
  delete nextCompanyIds[key];
  const nextPending = setSlotPendingSync(prefs.pendingSync, key, null);
  return {
    ...prefs,
    slotOrder: prefs.slotOrder.filter(item => item !== key),
    aliases: nextAliases,
    ...(Object.keys(nextCompanyIds).length > 0 ? {companyIds: nextCompanyIds} : {companyIds: undefined}),
    ...(nextPending ? {pendingSync: nextPending} : {pendingSync: undefined}),
  };
}

export function reorderOrbitSlotKeys(
  currentKeys: readonly string[],
  fromKey: string,
  toKey: string,
): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const key of currentKeys) {
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(key);
    }
  }
  const fromIdx = unique.indexOf(fromKey);
  const toIdx = unique.indexOf(toKey);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return unique;
  const next = [...unique];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

function toneForView(
  waState: DesktopLiveViewSummary['waState'],
  warm: boolean,
): DesktopStatusTone {
  if (waState === 'ready') return 'ok';
  if (waState === 'error') return 'danger';
  if (waState === 'qr' || waState === 'login' || waState === 'unsupported') return 'warn';
  return warm ? 'neutral' : 'neutral';
}

function nonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function buildOrbitSlotItems(input: {
  activePlatform: ChatPlatform;
  desktopStatus: DesktopSyncStatus | null;
  desktopStatusView: DesktopStatusPresentation | null;
  latestStatus: DesktopSyncStatus | null;
  prefs: OrbitRailPrefs;
  accounts?: readonly WaAccount[];
  companies?: readonly {id: string; name: string}[];
}): OrbitSlotItem[] {
  const {activePlatform, desktopStatus, desktopStatusView, latestStatus, prefs, accounts = [], companies = []} = input;
  const accountByJid = new Map<string, WaAccount>();
  for (const acc of accounts) {
    if (acc.waJid) accountByJid.set(acc.waJid, acc);
  }
  const companyNameById = new Map<string, string>();
  for (const c of companies) companyNameById.set(c.id, c.name);
  const activeSlot = desktopStatusView?.slot ?? desktopStatus?.slot ?? 'primary';
  const liveViews = latestStatus?.liveViews ?? desktopStatus?.liveViews ?? [];
  const viewByKey = new Map<string, DesktopLiveViewSummary>();
  for (const view of liveViews) {
    viewByKey.set(slotCompositeKey(view.platform, view.slot), view);
  }

  const slotsByPlatform: Record<ChatPlatform, string[]> = {
    whatsapp: [],
    zalo: [],
    meta: [],
  };

  const sourceMap = latestStatus?.slotsByPlatform ?? desktopStatus?.slotsByPlatform;
  if (sourceMap) {
    for (const plat of PLATFORM_LIST) {
      const list = sourceMap[plat];
      if (Array.isArray(list)) {
        for (const slot of list) {
          if (typeof slot === 'string' && slot.trim() && !slotsByPlatform[plat].includes(slot)) {
            slotsByPlatform[plat].push(slot);
          }
        }
      }
    }
  }

  // Always ensure active platform slots from desktopStatusView are present
  const activePlatformSlots = desktopStatusView?.slots ?? [activeSlot];
  for (const slot of activePlatformSlots) {
    if (slot && !slotsByPlatform[activePlatform].includes(slot)) {
      slotsByPlatform[activePlatform].push(slot);
    }
  }

  // Also ensure any liveView slots are represented even on older bridges
  for (const view of liveViews) {
    if (!slotsByPlatform[view.platform].includes(view.slot)) {
      slotsByPlatform[view.platform].push(view.slot);
    }
  }

  const pendingTotal =
    nonNegInt(desktopStatus?.pendingQueue) + nonNegInt(desktopStatus?.pendingMedia);

  const rawByKey = new Map<string, OrbitSlotItem>();
  const defaultOrder: string[] = [];

  for (const plat of PLATFORM_LIST) {
    const slots = slotsByPlatform[plat];
    slots.forEach((slot, index) => {
      const key = slotCompositeKey(plat, slot);
      const view = viewByKey.get(key);
      const isPrimary = slot === 'primary';
      const isActive = plat === activePlatform && slot === activeSlot;
      const defaultTitle = isPrimary ? '主账号' : `账号 ${index + 1}`;
      const rawJid =
        (isActive ? desktopStatus?.waJid?.trim() : '') ||
        view?.waJid?.trim() ||
        '';
      const matchedAccount = rawJid ? (accountByJid.get(rawJid) ?? null) : null;
      const accountName =
        (isActive ? desktopStatus?.accountName?.trim() : '') ||
        view?.accountName?.trim() ||
        '';
      const serverLabel = matchedAccount?.label?.trim() || '';
      const serverCustomAlias = serverLabel && serverLabel !== accountName ? serverLabel : '';
      const aliasPending = Boolean(prefs.pendingSync?.[key]?.alias);
      const companyPending = Boolean(prefs.pendingSync?.[key]?.companyId);
      const alias = matchedAccount
        ? (aliasPending ? (prefs.aliases[key]?.trim() || '') : serverCustomAlias)
        : (
            prefs.aliases[key]?.trim() ||
            (isActive ? desktopStatus?.alias?.trim() : '') ||
            view?.alias?.trim() ||
            ''
          );
      const companyId = matchedAccount
        ? (companyPending ? (prefs.companyIds?.[key]?.trim() || '') : (matchedAccount.companyId?.trim() || ''))
        : (prefs.companyIds?.[key]?.trim() || '');
      const companyName = companyId ? (companyNameById.get(companyId) ?? '') : '';
      const slotIdText = rawJid ? stripJid(rawJid) : '';
      const displayName = alias || accountName || defaultTitle;
      const platformShort = PLATFORM_SHORT_LABEL[plat];
      const detailText = alias
        ? (companyName || accountName || slotIdText || CHAT_PLATFORMS[plat])
        : accountName
          ? (companyName || slotIdText || CHAT_PLATFORMS[plat])
          : (companyName || slotIdText || CHAT_PLATFORMS[plat]);
      const subText = detailText === CHAT_PLATFORMS[plat]
        ? CHAT_PLATFORMS[plat]
        : `${platformShort} · ${detailText}`;
      const subIsMono = Boolean(slotIdText && detailText === slotIdText);

      const unreadCount = Math.max(
        nonNegInt(view?.unreadCount),
        isActive ? nonNegInt(desktopStatus?.unreadCount) : 0,
      );
      const waState = isActive
        ? (desktopStatus?.waState ?? view?.waState ?? 'idle')
        : (view?.waState ?? 'idle');
      const warm = Boolean(view?.warm || isActive);
      const dotTone = isActive && desktopStatusView
        ? desktopStatusView.waTone
        : toneForView(waState, warm);

      const microBadge = resolveOrbitSlotMicroBadge({
        alias,
        platformIndex: index,
        platformSlotCount: slots.length,
      });

      rawByKey.set(key, {
        key,
        platform: plat,
        slot,
        platformIndex: index,
        platformSlotCount: slots.length,
        isPrimary,
        isActive,
        waJid: rawJid,
        accountId: matchedAccount?.id ?? null,
        alias,
        companyId,
        companyName,
        microBadge,
        defaultTitle,
        displayName,
        subText,
        subIsMono,
        unreadCount,
        unreadBadge: formatUnreadBadge(unreadCount),
        pendingCount: isActive ? pendingTotal : 0,
        waState,
        dotTone,
        warm,
      });
      defaultOrder.push(key);
    });
  }

  const ordered: OrbitSlotItem[] = [];
  const emitted = new Set<string>();
  for (const key of prefs.slotOrder) {
    const item = rawByKey.get(key);
    if (item && !emitted.has(key)) {
      emitted.add(key);
      ordered.push(item);
    }
  }
  for (const key of defaultOrder) {
    if (!emitted.has(key)) {
      emitted.add(key);
      const item = rawByKey.get(key);
      if (item) ordered.push(item);
    }
  }
  return ordered;
}

export function filterOrbitSlotsForUnread(
  items: readonly OrbitSlotItem[],
  unreadOnly: boolean,
): OrbitUnreadFilterResult {
  let totalUnread = 0;
  let unreadAccountCount = 0;
  for (const item of items) {
    if (item.unreadCount > 0) {
      totalUnread += item.unreadCount;
      unreadAccountCount += 1;
    }
  }
  const hasAnyUnread = unreadAccountCount > 0;
  if (!unreadOnly) {
    return {visibleItems: [...items], totalUnread, unreadAccountCount, hasAnyUnread};
  }
  // Never hide the currently active account confusingly; pair with clear empty-state notice when 0 unread.
  const visibleItems = items.filter(item => item.unreadCount > 0 || item.isActive);
  return {visibleItems, totalUnread, unreadAccountCount, hasAnyUnread};
}

export function findNextUnreadSlot(
  items: readonly OrbitSlotItem[],
  activeKey: string,
): OrbitSlotItem | null {
  const unreadItems = items.filter(item => item.unreadCount > 0);
  if (unreadItems.length === 0) return null;
  if (unreadItems.length === 1) return unreadItems[0];

  const activeUnreadIndex = unreadItems.findIndex(item => item.key === activeKey);
  if (activeUnreadIndex >= 0) {
    return unreadItems[(activeUnreadIndex + 1) % unreadItems.length];
  }

  // Active account has no unread: jump to the highest-unread account (tie-break by rail order).
  let best = unreadItems[0];
  for (let i = 1; i < unreadItems.length; i += 1) {
    if (unreadItems[i].unreadCount > best.unreadCount) {
      best = unreadItems[i];
    }
  }
  return best;
}

export function shouldHandleRailKeyboardEvent(
  target: {tagName?: string; isContentEditable?: boolean} | null | undefined,
): boolean {
  if (!target) return true;
  if (target.isContentEditable) return false;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  return tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT';
}

export function resolveNextRailFocusIndex(
  key: string,
  currentIndex: number,
  total: number,
): number | null {
  if (total <= 0) return null;
  if (key === 'ArrowDown') {
    if (currentIndex < 0 || currentIndex >= total - 1) return 0;
    return currentIndex + 1;
  }
  if (key === 'ArrowUp') {
    if (currentIndex <= 0) return total - 1;
    return currentIndex - 1;
  }
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}
