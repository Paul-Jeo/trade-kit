import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  allowedMetaRequest,
  isMetaMainFrameUrl,
  isMetaRememberableUrl,
  memberNamespace,
  metaMainHosts,
  scopedPartitionForSlot,
} from './boundaries.mjs';
import {loadConfig} from './config.mjs';
import {start} from './main.mjs';
import {slotBindingFilePath} from './slot-manager.mjs';
import {readZalo, zaloContext} from './zalo-adapter.mjs';

function makeTempDir(prefix) {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

async function createDesktopHarness(t, options = {}) {
  const origin = 'https://trade.example';
  const signedIn = {user: {id: 'm1', name: 'Alice', role: 'member'}, workspaceId: 'ws1'};
  const owner = {origin, workspaceId: 'ws1', memberId: 'm1'};
  const ownerDir = memberNamespace(owner);
  const root = makeTempDir('qa-reg-');
  mkdirSync(join(root, ownerDir), {recursive: true});

  const clearedPartitions = [];
  const handlers = {};
  const events = [];
  const views = [];
  const state = {
    registerHandler: options.registerHandler ?? (() => Response.json({
      account: {id: 'acc-wa-1', memberId: 'm1', status: 'active', waJid: '123@c.us'},
    })),
    accountsHandler: options.accountsHandler ?? (() => Response.json({
      accounts: [
        {id: 'acc-wa-1', memberId: 'm1', status: 'active', waJid: '123@c.us'},
        {id: 'acc-zalo-1', memberId: 'm1', status: 'active', waJid: 'zalo:1000000001'},
      ],
    })),
    threadsHandler: options.threadsHandler ?? (() => Response.json({threads: [], hasMore: false})),
    snapshotByPlatform: options.snapshotByPlatform ?? {},
  };

  const makePartitionSession = partition => Object.assign(new EventEmitter(), {
    partition,
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {},
    setCertificateVerifyProc() {},
    setProxy() {},
    getUserAgent: () => '',
    webRequest: {onBeforeRequest() {}},
    async clearStorageData() { clearedPartitions.push(partition); },
    async clearCache() {},
    async fetch(url, init) {
      const parsed = new URL(url);
      if (parsed.pathname === '/api/session') return Response.json(signedIn);
      if (parsed.pathname === '/api/chat/accounts') return state.accountsHandler(parsed);
      if (parsed.pathname === '/api/chat/accounts/register') return state.registerHandler(parsed, init);
      if (parsed.pathname === '/api/chat/threads/lookup') return Response.json({error: 'not found'}, {status: 404});
      if (parsed.pathname === '/api/chat/threads') return state.threadsHandler(parsed);
      if (parsed.pathname === '/api/chat/sync') return Response.json({mediaIds: []});
      return Response.json({mediaIds: [], threads: [], messages: []});
    },
  });

  const sessions = new Map();
  const getSession = part => {
    if (!sessions.has(part)) sessions.set(part, makePartitionSession(part));
    return sessions.get(part);
  };
  const shell = Object.assign(new EventEmitter(), {
    session: getSession('persist:tradekit'),
    mainFrame: {url: origin + '/chat'},
    setWindowOpenHandler() {},
    isDestroyed: () => false,
    getZoomFactor: () => 1,
    focus() {},
    send: (ch, data) => events.push([ch, data]),
    async loadURL() {},
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: shell,
    contentView: {addChildView() {}, removeChildView() {}},
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true,
    isMinimized: () => false,
    getContentSize: () => [1280, 800],
  });
  t.after(async () => {
    win.emit('closed');
    // Allow async dispose(ctx) to finish closing SQLite LocalQueue handles before removing temp files on Windows.
    await new Promise(resolve => setTimeout(resolve, 50));
    try {
      rmSync(root, {recursive: true, force: true, maxRetries: 8, retryDelay: 100});
    } catch {
      // Match desktop.test.mjs tolerance for transient Windows handle release.
    }
  });

  await start({
    app: {async whenReady() {}, getPath: () => root, quit() {}},
    session: {fromPartition: getSession},
    BrowserWindow: function () { return win; },
    dialog: {async showMessageBox() { return {response: 1}; }},
    WebContentsView: function ({webPreferences}) {
      const platform = webPreferences.session.partition.includes(':zalo-')
        ? 'zalo'
        : webPreferences.session.partition.includes(':meta-')
          ? 'meta'
          : 'whatsapp';
      const page = Object.assign(new EventEmitter(), {
        session: webPreferences.session,
        mainFrame: {
          url: platform === 'zalo' ? 'https://chat.zalo.me/' : 'https://web.whatsapp.com/',
          executeJavaScript: async () => {
            const snap = state.snapshotByPlatform[platform];
            return typeof snap === 'function' ? snap() : (snap ?? null);
          },
        },
        setWindowOpenHandler() {},
        isDestroyed: () => Boolean(page.closed),
        isLoadingMainFrame: () => false,
        isFocused: () => false,
        setZoomFactor() {},
        close() { page.closed = true; },
        async loadURL(url) {
          page.loadedUrl = url;
          page.mainFrame.url = url;
        },
      });
      const view = {
        platform,
        webContents: page,
        visible: false,
        bounds: null,
        setBounds(b) { view.bounds = b; },
        setVisible(v) { view.visible = v; },
      };
      views.push(view);
      return view;
    },
    ipcMain: {handle: (name, fn) => { handlers[name] = fn; }},
  }, loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin, TRADEKIT_PREWARM_PLATFORMS: ''}));

  const ipc = (name, arg) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, arg);
  return {root, owner, ipc, views, events, clearedPartitions, state};
}

// ===== P1 #2: Cross-Platform resetSlot must NOT hijack activePlatform =====

test('P1 #2: resetting a non-active Zalo slot while on WhatsApp preserves activePlatform and WhatsApp layout', async t => {
  const {root, owner, ipc, views, clearedPartitions} = await createDesktopHarness(t);

  // Open WhatsApp, then Zalo (so Zalo has a live view and binding), then return to WhatsApp.
  const waStatus = await ipc('switchPlatform', 'whatsapp');
  assert.equal(waStatus.platform, 'whatsapp');
  await ipc('switchPlatform', 'zalo');
  const zaloBinding = slotBindingFilePath(root, owner, 'zalo', 'primary');
  writeFileSync(zaloBinding, 'acc-zalo-1');
  await ipc('switchPlatform', 'whatsapp');

  const waView = views.find(v => v.platform === 'whatsapp' && !v.webContents.isDestroyed());
  const zaloView = views.find(v => v.platform === 'zalo' && !v.webContents.isDestroyed());
  assert.ok(waView && zaloView);

  await ipc('setWhatsAppLayout', {
    visible: true,
    platform: 'whatsapp',
    bounds: {x: 80, y: 40, width: 900, height: 700},
  });
  assert.equal(waView.visible, true);
  assert.equal(zaloView.visible, false);

  // Reset Zalo primary slot from the unified Orbit rail while WhatsApp is active.
  const afterReset = await ipc('resetSlot', {slot: 'primary', platform: 'zalo'});
  assert.equal(afterReset.platform, 'whatsapp', 'activePlatform must stay whatsapp');
  assert.equal(afterReset.slot, 'primary');
  assert.equal(zaloView.webContents.isDestroyed(), true, 'Zalo view should be disposed');
  assert.equal(existsSync(zaloBinding), false, 'Zalo binding file should be cleaned');
  assert.ok(clearedPartitions.includes(scopedPartitionForSlot(owner, 'primary', 'zalo')));
  assert.equal(waView.webContents.isDestroyed(), false, 'WhatsApp view must remain intact');
  assert.equal(views.filter(v => v.platform === 'zalo' && !v.webContents.isDestroyed()).length, 0);

  // Subsequent setWhatsAppLayout for WhatsApp must continue working (not ignored by activePlatform desync).
  await ipc('setWhatsAppLayout', {
    visible: true,
    platform: 'whatsapp',
    bounds: {x: 100, y: 50, width: 880, height: 680},
  });
  assert.equal(waView.visible, true);
  assert.deepEqual(waView.bounds, {x: 100, y: 50, width: 880, height: 680});
});

// ===== P1 #3: Removing Non-Active Platform's Active Secondary Slot =====

test('P1 #3: removing non-active Zalo secondary slot reassigns activeSlotByPlatform so switching back to Zalo succeeds on primary', async t => {
  const {ipc} = await createDesktopHarness(t);

  // Switch to Zalo and add a secondary slot (making slot2 Zalo's active slot).
  await ipc('switchPlatform', 'zalo');
  const added = await ipc('addSlot');
  assert.equal(added.platform, 'zalo');
  assert.equal(added.slots.length, 2);
  const slot2 = added.slot;
  assert.notEqual(slot2, 'primary');

  // Switch to WhatsApp so Zalo is no longer activePlatform.
  const waStatus = await ipc('switchPlatform', 'whatsapp');
  assert.equal(waStatus.platform, 'whatsapp');

  // Remove zalo:slot2 while WhatsApp is active.
  const afterRemove = await ipc('removeSlot', {slot: slot2, platform: 'zalo'});
  assert.equal(afterRemove.platform, 'whatsapp');
  assert.deepEqual(afterRemove.slotsByPlatform?.zalo, ['primary']);

  // Switching back to Zalo must fall back to 'primary' cleanly without throwing.
  const backToZalo = await ipc('switchPlatform', 'zalo');
  assert.equal(backToZalo.platform, 'zalo');
  assert.equal(backToZalo.slot, 'primary');
  assert.deepEqual(backToZalo.slots, ['primary']);
});

// ===== P1 #4: setWhatsAppLayout catches SlotRecoveryError =====

test('P1 #4: setWhatsAppLayout enters slotRecovery cleanly instead of rejecting when verifyAccount throws SlotRecoveryError', async t => {
  let registerMode = 'active';
  const {ipc, views, events, state} = await createDesktopHarness(t, {
    registerHandler: () => {
      if (registerMode === 'disabled') {
        return Response.json({account: {id: 'acc-wa-1', memberId: 'm1', status: 'disabled', waJid: '123@c.us'}});
      }
      if (registerMode === 'conflict_409') {
        return Response.json({error: '该账号已绑定到其他成员'}, {status: 409});
      }
      return Response.json({account: {id: 'acc-wa-1', memberId: 'm1', status: 'active', waJid: '123@c.us'}});
    },
  });

  state.snapshotByPlatform.whatsapp = {
    waState: 'ready',
    waJid: '123@c.us',
    accountName: 'Alice WA',
    activeChat: null,
    threads: [],
    messages: [],
  };

  await ipc('switchPlatform', 'whatsapp');
  const ready = await ipc('refreshSync');
  assert.equal(ready.waState, 'ready');
  assert.equal(ready.accountStatus, 'active');

  // Mount layout, then leave /chat (visible: false).
  await ipc('setWhatsAppLayout', {visible: true, platform: 'whatsapp', bounds: {x: 0, y: 0, width: 800, height: 600}});
  assert.equal(views[0].visible, true);
  await ipc('setWhatsAppLayout', {visible: false, platform: 'whatsapp', bounds: null});
  assert.equal(views[0].visible, false);

  // Account becomes disabled while user is away; returning to /chat calls setWhatsAppLayout({visible: true}).
  registerMode = 'disabled';
  await assert.doesNotReject(() =>
    ipc('setWhatsAppLayout', {visible: true, platform: 'whatsapp', bounds: {x: 0, y: 0, width: 800, height: 600}}),
  );
  const statusAfterDisabled = await ipc('getStatus');
  assert.equal(statusAfterDisabled.waState, 'error');
  assert.equal(statusAfterDisabled.slotRecovery?.reason, 'account_disabled');
  assert.equal(statusAfterDisabled.slotRecovery?.platform, 'whatsapp');
  assert.ok(events.some(([ch, payload]) => ch === 'tk:status' && payload?.slotRecovery?.reason === 'account_disabled'));

  // Reset slot, re-ready, then verify 409 conflict on layout return also enters slotRecovery cleanly.
  registerMode = 'active';
  await ipc('resetSlot', {slot: 'primary', platform: 'whatsapp'});
  await ipc('refreshSync');
  await ipc('setWhatsAppLayout', {visible: true, platform: 'whatsapp', bounds: {x: 0, y: 0, width: 800, height: 600}});
  await ipc('setWhatsAppLayout', {visible: false, platform: 'whatsapp', bounds: null});

  registerMode = 'conflict_409';
  await assert.doesNotReject(() =>
    ipc('setWhatsAppLayout', {visible: true, platform: 'whatsapp', bounds: {x: 0, y: 0, width: 800, height: 600}}),
  );
  const statusAfter409 = await ipc('getStatus');
  assert.equal(statusAfter409.waState, 'error');
  assert.equal(statusAfter409.slotRecovery?.reason, 'conflict_409');
});

// ===== P2 #1: Zalo Legacy UID Classification & Auto-Translation Skip Reason =====

test('P2 #1: Zalo aligns isDirectConv with >=6-digit legacy UIDs and classifies group/OA/bot/self chats with skip reasons', async () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;
  try {
    let currConvId = '123456'; // 6-digit legacy UID
    const oaIds = new Set(['8888888888']);
    const botIds = new Set(['7777777777']);
    globalThis.location = {origin: 'https://chat.zalo.me'};
    globalThis.localStorage = {getItem: () => '1', setItem() {}, removeItem() {}};
    globalThis.sessionStorage = {getItem: () => null};
    globalThis.document = {
      getElementById: () => ({id: 'tk-zalo-promo-style'}),
      createElement: () => ({}),
      head: {appendChild() {}},
    };
    globalThis.window = {
      top: null,
      [Symbol.for('TradeKit.zaloReq.v1')]: {c: {}},
      [Symbol.for('TradeKit.zaloStartup.v1')]: {probe: true},
      [Symbol.for('TradeKit.zaloModules.v1')]: {
        nextScan: Date.now() + 60_000,
        friendService: {
          getUidMe: () => '1000000001',
          getDName: id => 'User ' + id,
          getZaloName: id => 'User ' + id,
          isOA: id => oaIds.has(id),
          isZaloBot: id => botIds.has(id),
        },
        groupService: {getDName: id => 'Group ' + id},
        moduleContainer: {
          isRegistered: ({token}) => ['sidebar-controller', 'conv-list-controller'].includes(token),
          resolveIfExist: ({token}) => token === 'sidebar-controller'
            ? {getCurrMainConvId: () => currConvId}
            : {getAllConvIdsSorted: () => ['123456', '8888888888', '7777777777']},
        },
        pageConfig: {sendToMeId: '999999'},
        dataFacade: {getInstance: () => ({Core: {Message: {getAll: async () => []}}})},
      },
    };
    globalThis.window.top = globalThis.window;

    // 1. Legacy 6-digit numeric UID is accepted as direct conv (no skip reason).
    let ctx = zaloContext();
    assert.equal(ctx.isDirectConv('123456'), true);
    assert.equal(ctx.isDirectConv('000000'), false);
    assert.equal(ctx.isDirectConv('12345'), false);
    assert.equal(ctx.isDirectConv('1000000001'), false, 'self uid must not be direct conv');
    assert.equal(ctx.isDirectConv('999999'), false, 'sendToMeId must not be direct conv');
    assert.equal(ctx.isDirectConv('8888888888'), false, 'OA must not be direct conv');
    assert.equal(ctx.isDirectConv('7777777777'), false, 'ZaloBot must not be direct conv');
    assert.equal(ctx.activeChat?.peerJid, 'zalo:123456');
    assert.equal(ctx.activeChatSkipReason, null);

    // 2. Group chat reports group_chat.
    currConvId = 'g12345678901';
    ctx = zaloContext();
    assert.equal(ctx.activeChat?.isGroup, true);
    assert.equal(ctx.activeChatSkipReason, 'group_chat');

    // 3. OA / Bot / sendToMeId report unsupported_chat.
    for (const id of ['8888888888', '7777777777', '999999', '1000000001']) {
      currConvId = id;
      const snap = await readZalo();
      assert.equal(snap.activeChat, null, id);
      assert.equal(snap.activeChatSkipReason, 'unsupported_chat', id);
    }

    // 4. Empty convId reports null skip reason.
    currConvId = '';
    const emptySnap = await readZalo();
    assert.equal(emptySnap.activeChat, null);
    assert.equal(emptySnap.activeChatSkipReason, null);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
    globalThis.localStorage = prevLocalStorage;
    globalThis.sessionStorage = prevSessionStorage;
  }
});

test('P2 #1: desktop main process propagates Zalo autoTranslateSkipReason (group_chat, unsupported_chat, syncing_thread) and clears when auto-translate disabled', async t => {
  const {ipc, state} = await createDesktopHarness(t, {
    registerHandler: () => Response.json({
      account: {id: 'acc-zalo-1', memberId: 'm1', status: 'active', waJid: 'zalo:1000000001'},
    }),
  });

  // Group chat -> group_chat
  state.snapshotByPlatform.zalo = {
    waState: 'ready',
    waJid: 'zalo:1000000001',
    accountName: 'Zalo Sales',
    activeChat: {platform: 'zalo', waJid: 'zalo:1000000001', peerJid: 'zalo:g12345678901', peerPhone: '', peerName: 'Sales Group', isGroup: true},
    activeChatSkipReason: 'group_chat',
    threads: [],
    messages: [],
  };
  await ipc('switchPlatform', 'zalo');
  const groupStatus = await ipc('refreshSync');
  assert.equal(groupStatus.autoTranslateSkipReason, 'group_chat');

  // OA / unsupported chat -> unsupported_chat
  state.snapshotByPlatform.zalo = {
    waState: 'ready',
    waJid: 'zalo:1000000001',
    accountName: 'Zalo Sales',
    activeChat: null,
    activeChatSkipReason: 'unsupported_chat',
    threads: [],
    messages: [],
  };
  const oaStatus = await ipc('refreshSync');
  assert.equal(oaStatus.autoTranslateSkipReason, 'unsupported_chat');

  // Direct chat whose threadId is not yet persisted -> syncing_thread
  state.snapshotByPlatform.zalo = {
    waState: 'ready',
    waJid: 'zalo:1000000001',
    accountName: 'Zalo Sales',
    activeChat: {platform: 'zalo', waJid: 'zalo:1000000001', peerJid: 'zalo:123456', peerPhone: '', peerName: 'Legacy Buyer', isGroup: false},
    activeChatSkipReason: null,
    threads: [],
    messages: [],
  };
  const syncingStatus = await ipc('refreshSync');
  assert.equal(syncingStatus.autoTranslateSkipReason, 'syncing_thread');

  // Disabling auto-translate clears the skip reason immediately.
  await ipc('setAutoTranslate', false);
  const disabledStatus = await ipc('getStatus');
  assert.equal(disabledStatus.autoTranslateSkipReason, null);
});

// ===== P2 #2: Meta Logout / Re-Login Redirect Domain Coverage =====

test('P2 #2: boundaries permits exact Meta Accounts Center hosts while blocking evil domains and unrememberable paths', () => {
  for (const host of ['accountscenter.meta.com', 'accounts.meta.com', 'business.meta.com', 'www.meta.com', 'auth.meta.com']) {
    assert.ok(metaMainHosts.includes(host), host);
    const url = `https://${host}/profiles`;
    assert.equal(isMetaMainFrameUrl(url), true, url);
    assert.equal(allowedMetaRequest({url, resourceType: 'mainFrame'}), true, url);
  }
  for (const bad of [
    'http://accountscenter.meta.com/profiles',
    'https://evil.meta.com/',
    'https://accountscenter.meta.com.evil.com/',
    'https://user:pass@accounts.meta.com/',
    'https://business.meta.com:8443/',
    'https://phish-meta.com/',
  ]) {
    assert.equal(isMetaMainFrameUrl(bad), false, bad);
    assert.equal(allowedMetaRequest({url: bad, resourceType: 'mainFrame'}), false, bad);
  }

  // /recover/ and /security/ paths must NOT be remembered as deep links.
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/recover/initiate/'), false);
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/recover'), false);
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/security/2fac/setup'), false);
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/security'), false);
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/latest/inbox/all'), true);
});
