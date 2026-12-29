import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  aggregateUnreadSummary,
  buildTrayMenuTemplate,
  createTrayHotkeyController,
  formatUnreadBadge,
  parseUnreadCountFromTitle,
  renderTaskbarBadgeSvg,
  toggleBossWindow,
  validateBossHotkey,
} from './tray-hotkey.mjs';

function makeTempPrefsFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'vela-tray-hotkey-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return join(dir, 'ui-prefs.json');
}

function makeFakeWindow({visible = true, focused = true, minimized = false} = {}) {
  const state = {visible, focused, minimized, destroyed: false, overlayCalls: []};
  return {
    state,
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    isFocused: () => state.focused,
    isMinimized: () => state.minimized,
    hide: () => {
      state.visible = false;
      state.focused = false;
    },
    show: () => {
      state.visible = true;
    },
    focus: () => {
      state.focused = true;
    },
    restore: () => {
      state.minimized = false;
      state.visible = true;
    },
    setOverlayIcon: (icon, description) => {
      state.overlayCalls.push({icon, description});
    },
  };
}

test('validateBossHotkey rejects bare keys, Esc, pure modifiers, and system traps; accepts valid combos', () => {
  // Reject bare single keys
  for (const bare of ['', '   ', 'A', 'H', 'F1', 'Space', 'Enter', 'Tab']) {
    assert.equal(validateBossHotkey(bare).valid, false, `expected bare key "${bare}" to fail`);
  }

  // Reject Esc with or without modifiers
  for (const esc of ['Esc', 'Escape', 'Ctrl+Esc', 'Alt+Escape', 'Cmd+Shift+Esc']) {
    assert.equal(validateBossHotkey(esc).valid, false, `expected Esc combo "${esc}" to fail`);
  }

  // Reject pure modifiers
  for (const modOnly of ['Ctrl', 'Cmd', 'Alt', 'Shift', 'Ctrl+Shift', 'CommandOrControl+Alt']) {
    assert.equal(validateBossHotkey(modOnly).valid, false, `expected pure modifier "${modOnly}" to fail`);
  }

  // Reject system traps & multi-key combos
  for (const trap of ['Ctrl+Alt+Del', 'Control+Alt+Delete', 'CommandOrControl+Alt+Delete', 'Alt+F4', 'Cmd+Q', 'Ctrl+A+B']) {
    assert.equal(validateBossHotkey(trap).valid, false, `expected system trap "${trap}" to fail`);
  }

  // Accept and normalize valid combinations
  assert.deepEqual(validateBossHotkey('Ctrl+Shift+h'), {valid: true, normalized: 'Control+Shift+H'});
  assert.deepEqual(validateBossHotkey('CmdOrCtrl+Shift+V'), {valid: true, normalized: 'CommandOrControl+Shift+V'});
  assert.deepEqual(validateBossHotkey('Alt+Space'), {valid: true, normalized: 'Alt+Space'});
  assert.deepEqual(validateBossHotkey('Option+Cmd+k'), {valid: true, normalized: 'Command+Alt+K'});
  assert.deepEqual(validateBossHotkey('Shift+F12'), {valid: true, normalized: 'Shift+F12'});
});

test('unread badge formatting and title parsing handle 0, 1..9, and 9+ across platforms', () => {
  assert.equal(formatUnreadBadge(0), '');
  assert.equal(formatUnreadBadge(-3), '');
  assert.equal(formatUnreadBadge(1), '1');
  assert.equal(formatUnreadBadge(9), '9');
  assert.equal(formatUnreadBadge(10), '9+');
  assert.equal(formatUnreadBadge(245), '9+');

  assert.equal(parseUnreadCountFromTitle('(3) WhatsApp'), 3);
  assert.equal(parseUnreadCountFromTitle('(12) Zalo'), 12);
  assert.equal(parseUnreadCountFromTitle('(5) Meta Business Suite'), 5);
  assert.equal(parseUnreadCountFromTitle('[7] Inbox'), 7);
  assert.equal(parseUnreadCountFromTitle('(99+) WhatsApp'), 99);
  assert.equal(parseUnreadCountFromTitle('WhatsApp'), 0);
  assert.equal(parseUnreadCountFromTitle(''), 0);
  assert.equal(parseUnreadCountFromTitle(null), 0);

  const svg = renderTaskbarBadgeSvg('9+');
  assert.match(svg, /<svg/);
  assert.match(svg, />9\+</);
});

test('aggregateUnreadSummary & buildTrayMenuTemplate aggregate cross-platform unread counts and route clicks', () => {
  const summary = aggregateUnreadSummary(
    [
      {platform: 'whatsapp', slot: 'primary', unreadCount: 3, accountName: 'WA 主号'},
      {platform: 'zalo', slot: 'primary', unreadCount: 8, accountName: 'Zalo 越南'},
      {platform: 'meta', slot: 'slot-2', unreadCount: 0, accountName: 'Meta 客服'},
    ],
    {
      aliases: {'zalo:primary': '河内大客户'},
      order: ['whatsapp:primary', 'zalo:primary'],
    },
  );

  assert.equal(summary.totalUnread, 11);
  assert.equal(summary.badgeText, '9+');
  assert.equal(summary.unreadEntries.length, 2);
  assert.equal(summary.highestUnread?.platform, 'zalo');
  assert.equal(summary.highestUnread?.label, '河内大客户');
  assert.equal(summary.tooltip, 'Vela · 11 条未读消息');

  const routed = [];
  let toggled = 0;
  let quitCalls = 0;
  const template = buildTrayMenuTemplate({
    summary,
    windowVisible: true,
    onNavigateSlot: payload => routed.push(payload),
    onToggleWindow: () => { toggled += 1; },
    onQuit: () => { quitCalls += 1; },
  });

  assert.equal(template[0].label, '未读消息 (9+)');
  assert.equal(template[1].label, '河内大客户 · Zalo (8)');
  assert.equal(template[2].label, 'WA 主号 · WhatsApp (3)');

  template[1].click();
  assert.deepEqual(routed, [{platform: 'zalo', slot: 'primary'}]);

  const toggleItem = template.find(item => item.label === '隐藏窗口');
  assert.ok(toggleItem);
  toggleItem.click();
  assert.equal(toggled, 1);

  const quitItem = template.find(item => item.label === '退出 Vela');
  assert.ok(quitItem);
  quitItem.click();
  assert.equal(quitCalls, 1);
});

test('toggleBossWindow hides visible+focused window and restores hidden/minimized/background window', () => {
  const win = makeFakeWindow({visible: true, focused: true, minimized: false});
  assert.equal(toggleBossWindow(win), 'hidden');
  assert.equal(win.state.visible, false);

  assert.equal(toggleBossWindow(win), 'shown');
  assert.equal(win.state.visible, true);
  assert.equal(win.state.focused, true);

  // Visible but unfocused (background) -> brings to front instead of hiding
  win.state.focused = false;
  assert.equal(toggleBossWindow(win), 'shown');
  assert.equal(win.state.focused, true);

  // Minimized -> restores and focuses
  win.state.minimized = true;
  assert.equal(toggleBossWindow(win), 'shown');
  assert.equal(win.state.minimized, false);
  assert.equal(win.state.focused, true);
});

test('controller disables boss hotkey by default, handles conflict by preserving previous valid config, and updates OS badges + tray routing', async t => {
  const prefsFile = makeTempPrefsFile(t);
  writeFileSync(prefsFile, JSON.stringify({waZoom: 0.9}));

  const win = makeFakeWindow({visible: false, focused: false});
  const badgeCounts = [];
  const dockBadges = [];
  const app = {
    setBadgeCount: count => badgeCounts.push(count),
    dock: {setBadge: text => dockBadges.push(text)},
  };

  const registered = new Map();
  let blockedAccelerator = 'Control+Shift+X';
  const globalShortcut = {
    register: (acc, cb) => {
      if (acc === blockedAccelerator) return false;
      registered.set(acc, cb);
      return true;
    },
    unregister: acc => {
      registered.delete(acc);
    },
  };

  let createdTray = null;
  class FakeTray extends EventEmitter {
    constructor(icon) {
      super();
      this.icon = icon;
      this.tooltip = '';
      this.menu = null;
      this.destroyed = false;
      createdTray = this;
    }
    setToolTip(tip) { this.tooltip = tip; }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { this.destroyed = true; }
  }

  const Menu = {buildFromTemplate: items => ({items})};
  const nativeImage = {
    createEmpty: () => ({kind: 'empty'}),
    createFromBuffer: buf => ({kind: 'buffer', bytes: buf.length}),
  };

  const navigated = [];
  const controller = createTrayHotkeyController({
    app,
    win,
    Tray: FakeTray,
    Menu,
    nativeImage,
    globalShortcut,
    platform: 'darwin',
    prefsFile,
    iconPath: '',
    onNavigateSlot: payload => navigated.push(payload),
    onQuit: () => {},
  });

  // Disabled by default: never hijacks system hotkeys unprompted
  assert.deepEqual(controller.getPrefs(), {
    minimizeToTrayOnClose: false,
    bossHotkeyEnabled: false,
    bossHotkey: '',
  });
  assert.equal(registered.size, 0);
  assert.equal(controller.shouldMinimizeOnClose(false), false);

  // Enable minimize-to-tray and valid boss hotkey
  const saved = controller.savePrefs({
    minimizeToTrayOnClose: true,
    bossHotkeyEnabled: true,
    bossHotkey: 'CmdOrCtrl+Shift+H',
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.prefs.bossHotkey, 'CommandOrControl+Shift+H');
  assert.equal(registered.has('CommandOrControl+Shift+H'), true);
  assert.equal(controller.shouldMinimizeOnClose(false), true);
  assert.equal(controller.shouldMinimizeOnClose(true), false);

  // Preserves existing waZoom in ui-prefs.json
  const persistedJson = JSON.parse(readFileSync(prefsFile, 'utf8'));
  assert.equal(persistedJson.waZoom, 0.9);
  assert.equal(persistedJson.desktopShellPrefs.bossHotkey, 'CommandOrControl+Shift+H');

  // Conflict warning preserves previous valid shortcut and re-registers it
  const conflict = controller.savePrefs({
    bossHotkeyEnabled: true,
    bossHotkey: 'Ctrl+Shift+X',
  });
  assert.equal(conflict.ok, false);
  assert.match(conflict.conflictWarning, /已被其他应用占用/);
  assert.equal(conflict.prefs.bossHotkey, 'CommandOrControl+Shift+H');
  assert.equal(registered.has('CommandOrControl+Shift+H'), true);

  // Aggregated unread updates Dock badge ('9+') and tray click routes to highest unread
  controller.updateUnread([
    {platform: 'whatsapp', slot: 'primary', unreadCount: 4, accountName: 'WA1'},
    {platform: 'zalo', slot: 'primary', unreadCount: 7, accountName: 'Zalo1'},
  ]);
  assert.equal(badgeCounts.at(-1), 11);
  assert.equal(dockBadges.at(-1), '9+');
  assert.equal(createdTray.tooltip, 'Vela · 11 条未读消息');

  createdTray.emit('click');
  assert.equal(win.state.visible, true);
  assert.equal(win.state.focused, true);
  assert.deepEqual(navigated, [{platform: 'zalo', slot: 'primary'}]);

  controller.dispose();
  assert.equal(registered.size, 0);
  assert.equal(createdTray.destroyed, true);
  assert.equal(badgeCounts.at(-1), 0);
  assert.equal(dockBadges.at(-1), '');
});

test('Windows taskbar overlay icon renders 9+ badge and clears to null when unread returns to 0', async t => {
  const prefsFile = makeTempPrefsFile(t);
  const win = makeFakeWindow();
  const nativeImage = {
    createEmpty: () => ({kind: 'empty'}),
    createFromBuffer: buf => ({kind: 'png', size: buf.length}),
  };

  const controller = createTrayHotkeyController({
    app: {setBadgeCount: () => {}},
    win,
    Tray: null,
    Menu: null,
    nativeImage,
    globalShortcut: null,
    platform: 'win32',
    prefsFile,
    iconPath: '',
  });

  controller.updateUnread([
    {platform: 'whatsapp', slot: 'primary', unreadCount: 15, accountName: 'WA'},
  ]);
  await controller.flushBadge();
  assert.equal(win.state.overlayCalls.length, 1);
  assert.equal(win.state.overlayCalls[0].icon.kind, 'png');
  assert.ok(win.state.overlayCalls[0].icon.size > 0);
  assert.equal(win.state.overlayCalls[0].description, '15 条未读消息');

  controller.updateUnread([
    {platform: 'whatsapp', slot: 'primary', unreadCount: 0, accountName: 'WA'},
  ]);
  assert.equal(win.state.overlayCalls.at(-1).icon, null);
  assert.equal(win.state.overlayCalls.at(-1).description, '');
  controller.dispose();
});
