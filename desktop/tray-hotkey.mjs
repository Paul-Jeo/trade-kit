import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import sharp from 'sharp';
import {
  DEFAULT_DESKTOP_SHELL_PREFS,
  formatUnreadBadge,
  normalizeDesktopShellPrefs,
  parseUnreadCountFromTitle,
  validateBossHotkey,
} from '../src/chat-desktop-bridge.ts';
import {CHAT_PLATFORMS, isChatPlatform} from '../src/chat-types.ts';

export {formatUnreadBadge, parseUnreadCountFromTitle, validateBossHotkey};

const BADGE_ICON_SIZE = 32;
const overlayIconCache = new Map();

function nonNegInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function readShellPrefs(prefsFile) {
  if (!prefsFile || !existsSync(prefsFile)) return {...DEFAULT_DESKTOP_SHELL_PREFS};
  try {
    const parsed = JSON.parse(readFileSync(prefsFile, 'utf8'));
    return normalizeDesktopShellPrefs(parsed?.desktopShellPrefs);
  } catch {
    return {...DEFAULT_DESKTOP_SHELL_PREFS};
  }
}

export function writeShellPrefs(prefsFile, prefs) {
  if (!prefsFile) return;
  let existing = {};
  if (existsSync(prefsFile)) {
    try {
      const parsed = JSON.parse(readFileSync(prefsFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
    } catch {
      existing = {};
    }
  }
  const normalized = normalizeDesktopShellPrefs(prefs);
  mkdirSync(dirname(prefsFile), {recursive: true});
  writeFileSync(prefsFile, JSON.stringify({...existing, desktopShellPrefs: normalized}));
}

export function sanitizeSlotMetadata(input) {
  const aliases = {};
  if (input?.aliases && typeof input.aliases === 'object' && !Array.isArray(input.aliases)) {
    for (const [key, value] of Object.entries(input.aliases)) {
      if (typeof key !== 'string' || typeof value !== 'string') continue;
      const clean = value.trim().slice(0, 32);
      if (clean) aliases[key] = clean;
    }
  }
  const companyIds = {};
  if (input?.companyIds && typeof input.companyIds === 'object' && !Array.isArray(input.companyIds)) {
    for (const [key, value] of Object.entries(input.companyIds)) {
      if (typeof key !== 'string' || typeof value !== 'string') continue;
      const clean = value.trim().slice(0, 128);
      if (clean && !/[\x00-\x1f]/.test(clean)) companyIds[key] = clean;
    }
  }
  const order = [];
  if (Array.isArray(input?.order)) {
    for (const key of input.order) {
      if (typeof key === 'string' && key.includes(':') && !order.includes(key)) {
        order.push(key);
        if (order.length >= 120) break;
      }
    }
  }
  return {aliases, companyIds, order};
}

export function aggregateUnreadSummary(entries = [], metadata = {aliases: {}, order: []}) {
  const aliases = metadata?.aliases ?? {};
  const order = Array.isArray(metadata?.order) ? metadata.order : [];
  const orderIndex = new Map(order.map((key, idx) => [key, idx]));

  const normalized = [];
  let totalUnread = 0;

  for (let i = 0; i < entries.length; i += 1) {
    const raw = entries[i];
    if (!raw || !isChatPlatform(raw.platform) || typeof raw.slot !== 'string' || !raw.slot.trim()) continue;
    const unreadCount = nonNegInt(raw.unreadCount);
    const key = `${raw.platform}:${raw.slot}`;
    const alias = typeof aliases[key] === 'string' && aliases[key].trim() ? aliases[key].trim() : '';
    const accountName = typeof raw.accountName === 'string' ? raw.accountName.trim() : '';
    const defaultLabel = raw.slot === 'primary' ? '主账号' : '账号';
    const label = alias || accountName || defaultLabel;
    totalUnread += unreadCount;
    normalized.push({
      key,
      platform: raw.platform,
      platformLabel: CHAT_PLATFORMS[raw.platform],
      slot: raw.slot,
      label,
      unreadCount,
      sortOrder: orderIndex.has(key) ? orderIndex.get(key) : 100000 + i,
    });
  }

  const unreadEntries = normalized
    .filter(item => item.unreadCount > 0)
    .sort((a, b) => (b.unreadCount - a.unreadCount) || (a.sortOrder - b.sortOrder));

  const badgeText = formatUnreadBadge(totalUnread);
  const highestUnread = unreadEntries[0] ?? null;
  const tooltip = totalUnread > 0 ? `Vela · ${totalUnread} 条未读消息` : 'Vela';

  return {totalUnread, badgeText, unreadEntries, highestUnread, tooltip};
}

export function buildTrayMenuTemplate({
  summary,
  windowVisible = true,
  onNavigateSlot,
  onToggleWindow,
  onQuit,
}) {
  const items = [];
  if (summary?.unreadEntries?.length > 0) {
    items.push({
      label: `未读消息 (${summary.badgeText || summary.totalUnread})`,
      enabled: false,
    });
    for (const entry of summary.unreadEntries) {
      items.push({
        label: `${entry.label} · ${entry.platformLabel} (${entry.unreadCount})`,
        click: () => onNavigateSlot?.({platform: entry.platform, slot: entry.slot}),
      });
    }
  } else {
    items.push({label: '暂无未读消息', enabled: false});
  }

  items.push({type: 'separator'});
  items.push({
    label: windowVisible ? '隐藏窗口' : '显示 Vela',
    click: () => onToggleWindow?.(),
  });
  items.push({type: 'separator'});
  items.push({
    label: '退出 Vela',
    click: () => onQuit?.(),
  });
  return items;
}

export function restoreAndFocusWindow(win) {
  if (!win || win.isDestroyed?.()) return false;
  if (win.isMinimized?.()) win.restore?.();
  win.show?.();
  win.focus?.();
  return true;
}

export function toggleBossWindow(win) {
  if (!win || win.isDestroyed?.()) return 'noop';
  if (win.isVisible?.() && !win.isMinimized?.() && win.isFocused?.()) {
    win.hide?.();
    return 'hidden';
  }
  restoreAndFocusWindow(win);
  return 'shown';
}

export function renderTaskbarBadgeSvg(badgeText) {
  const text = typeof badgeText === 'string' ? badgeText.trim() : '';
  if (!text) return '';
  const fontSize = text.length > 1 ? 16 : 20;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BADGE_ICON_SIZE}" height="${BADGE_ICON_SIZE}" viewBox="0 0 32 32">`,
    '  <circle cx="16" cy="16" r="15" fill="#dc2626"/>',
    `  <text x="16" y="22" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff">${text}</text>`,
    '</svg>',
  ].join('\n');
}

export async function createTaskbarOverlayBadge(nativeImage, badgeText) {
  if (!badgeText || typeof nativeImage?.createFromBuffer !== 'function') return null;
  let pngPromise = overlayIconCache.get(badgeText);
  if (!pngPromise) {
    const svg = renderTaskbarBadgeSvg(badgeText);
    pngPromise = sharp(Buffer.from(svg)).resize(BADGE_ICON_SIZE, BADGE_ICON_SIZE).png().toBuffer();
    overlayIconCache.set(badgeText, pngPromise);
  }
  try {
    const pngBuffer = await pngPromise;
    return nativeImage.createFromBuffer(pngBuffer);
  } catch {
    overlayIconCache.delete(badgeText);
    return null;
  }
}

export function createTrayHotkeyController({
  app,
  win,
  Tray,
  Menu,
  nativeImage,
  globalShortcut,
  platform = process.platform,
  prefsFile,
  iconPath,
  onNavigateSlot,
  onQuit,
}) {
  let prefs = readShellPrefs(prefsFile);
  let registeredAccelerator = '';
  let slotMetadata = {aliases: {}, order: []};
  let lastEntries = [];
  let lastSummary = aggregateUnreadSummary([], slotMetadata);
  let tray = null;
  let badgeSeq = 0;
  let pendingBadge = Promise.resolve();

  function unregisterCurrentHotkey() {
    if (!registeredAccelerator) return;
    try {
      globalShortcut?.unregister?.(registeredAccelerator);
    } catch {
      // Ignore shortcut teardown errors.
    }
    registeredAccelerator = '';
  }

  function tryRegisterHotkey(accelerator) {
    if (!accelerator || typeof globalShortcut?.register !== 'function') return false;
    try {
      const ok = Boolean(globalShortcut.register(accelerator, () => toggleBossWindow(win)));
      if (ok) registeredAccelerator = accelerator;
      return ok;
    } catch {
      return false;
    }
  }

  // Only register at startup if user previously opted in and saved a valid shortcut.
  if (prefs.bossHotkeyEnabled && prefs.bossHotkey) {
    const ok = tryRegisterHotkey(prefs.bossHotkey);
    if (!ok) {
      // Keep saved preference visible in UI, but do not fail app startup.
      registeredAccelerator = '';
    }
  }

  function refreshMenu() {
    if (!tray || typeof Menu?.buildFromTemplate !== 'function') return;
    const windowVisible = Boolean(win && !win.isDestroyed?.() && win.isVisible?.() && !win.isMinimized?.());
    const template = buildTrayMenuTemplate({
      summary: lastSummary,
      windowVisible,
      onNavigateSlot: payload => {
        restoreAndFocusWindow(win);
        onNavigateSlot?.(payload);
      },
      onToggleWindow: () => {
        toggleBossWindow(win);
        refreshMenu();
      },
      onQuit: () => onQuit?.(),
    });
    tray.setToolTip?.(lastSummary.tooltip);
    tray.setContextMenu?.(Menu.buildFromTemplate(template));
  }

  function handleTrayActivate() {
    restoreAndFocusWindow(win);
    if (lastSummary.highestUnread) {
      onNavigateSlot?.({
        platform: lastSummary.highestUnread.platform,
        slot: lastSummary.highestUnread.slot,
      });
    }
    refreshMenu();
  }

  if (typeof Tray === 'function') {
    try {
      let trayIcon = iconPath;
      if (typeof nativeImage?.createFromPath === 'function' && iconPath && existsSync(iconPath)) {
        const img = nativeImage.createFromPath(iconPath);
        trayIcon = platform === 'darwin' && typeof img?.resize === 'function'
          ? img.resize({width: 18, height: 18})
          : img;
      } else if (typeof nativeImage?.createEmpty === 'function' && (!iconPath || !existsSync(iconPath))) {
        trayIcon = nativeImage.createEmpty();
      }
      tray = new Tray(trayIcon);
      tray.on?.('click', handleTrayActivate);
      tray.on?.('double-click', handleTrayActivate);
      refreshMenu();
    } catch {
      tray = null;
    }
  }

  function applyOsBadges(summary) {
    const seq = ++badgeSeq;
    try {
      app?.setBadgeCount?.(summary.totalUnread);
    } catch {
      // Some Linux desktop environments do not support launcher badges.
    }
    if (platform === 'darwin') {
      try {
        app?.dock?.setBadge?.(summary.badgeText);
      } catch {
        // Ignore dock badge error.
      }
    }
    if (platform === 'win32' && win && !win.isDestroyed?.() && typeof win.setOverlayIcon === 'function') {
      if (!summary.badgeText) {
        pendingBadge = Promise.resolve();
        win.setOverlayIcon(null, '');
      } else {
        pendingBadge = createTaskbarOverlayBadge(nativeImage, summary.badgeText).then(icon => {
          if (seq !== badgeSeq || win.isDestroyed?.()) return;
          if (icon) win.setOverlayIcon(icon, `${summary.totalUnread} 条未读消息`);
        });
      }
    }
  }

  function updateUnread(entries) {
    lastEntries = Array.isArray(entries) ? entries : [];
    lastSummary = aggregateUnreadSummary(lastEntries, slotMetadata);
    applyOsBadges(lastSummary);
    refreshMenu();
    return lastSummary;
  }

  function updateSlotMetadata(input) {
    slotMetadata = sanitizeSlotMetadata(input);
    lastSummary = aggregateUnreadSummary(lastEntries, slotMetadata);
    refreshMenu();
  }

  function getPrefs() {
    return {...prefs};
  }

  function savePrefs(patch) {
    const previousPrefs = {...prefs};
    const previousAccelerator = registeredAccelerator;
    const minimizeToTrayOnClose = typeof patch?.minimizeToTrayOnClose === 'boolean'
      ? patch.minimizeToTrayOnClose
      : previousPrefs.minimizeToTrayOnClose;
    const bossHotkeyEnabled = typeof patch?.bossHotkeyEnabled === 'boolean'
      ? patch.bossHotkeyEnabled
      : previousPrefs.bossHotkeyEnabled;
    const rawHotkey = typeof patch?.bossHotkey === 'string'
      ? patch.bossHotkey.trim()
      : previousPrefs.bossHotkey;

    let normalizedHotkey = previousPrefs.bossHotkey;
    if (bossHotkeyEnabled) {
      const checked = validateBossHotkey(rawHotkey);
      if (!checked.valid) {
        return {ok: false, prefs: previousPrefs, error: checked.error};
      }
      normalizedHotkey = checked.normalized;
    } else if (rawHotkey) {
      const checked = validateBossHotkey(rawHotkey);
      if (!checked.valid) {
        return {ok: false, prefs: previousPrefs, error: checked.error};
      }
      normalizedHotkey = checked.normalized;
    } else {
      normalizedHotkey = '';
    }

    if (bossHotkeyEnabled) {
      if (normalizedHotkey !== previousAccelerator) {
        unregisterCurrentHotkey();
        const ok = tryRegisterHotkey(normalizedHotkey);
        if (!ok) {
          if (previousPrefs.bossHotkeyEnabled && previousAccelerator) {
            tryRegisterHotkey(previousAccelerator);
          }
          return {
            ok: false,
            prefs: previousPrefs,
            conflictWarning: `快捷键 ${normalizedHotkey} 已被其他应用占用，已保留原有设置`,
          };
        }
      }
    } else {
      unregisterCurrentHotkey();
    }

    prefs = {minimizeToTrayOnClose, bossHotkeyEnabled, bossHotkey: normalizedHotkey};
    writeShellPrefs(prefsFile, prefs);
    refreshMenu();
    return {ok: true, prefs: {...prefs}};
  }

  function shouldMinimizeOnClose(isQuitting) {
    return Boolean(!isQuitting && prefs.minimizeToTrayOnClose && tray);
  }

  function dispose() {
    unregisterCurrentHotkey();
    try {
      app?.setBadgeCount?.(0);
      if (platform === 'darwin') app?.dock?.setBadge?.('');
    } catch {
      // Ignore badge clear error on exit.
    }
    try {
      tray?.destroy?.();
    } catch {
      // Ignore tray teardown error.
    }
    tray = null;
  }

  return {
    getPrefs,
    savePrefs,
    updateUnread,
    updateSlotMetadata,
    shouldMinimizeOnClose,
    refreshMenu,
    dispose,
    flushBadge: () => pendingBadge,
    getSummary: () => lastSummary,
  };
}
