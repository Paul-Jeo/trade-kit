import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdirSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {memberNamespace, scopedPartitionForSlot, zaloOrigin} from './boundaries.mjs';
import {loadConfig} from './config.mjs';
import {start} from './main.mjs';
import {
  inspectZaloPageHealth,
  normalizeZaloBubbleText,
  readZaloBubbleOriginalText,
  renderZaloBubbleTranslations,
} from './zalo-adapter.mjs';
import {
  ZALO_RECOVERY_DEFAULTS,
  classifyZaloPageHealth,
  createZaloRecoveryTracker,
  resolveSlotAccountLabel,
  shouldIgnoreZaloLoadFailure,
  shouldSyncAccountLabel,
} from './zalo-recovery.mjs';

function makeTempDir(t, prefix) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 3}));
  return dir;
}

// ===== 1. Pure blank-screen / kicked-offline detection =====

test('classifyZaloPageHealth distinguishes blank/kicked states from healthy QR, login form, active chat, and loading spinner', () => {
  // Healthy: active chat or QR state
  assert.equal(classifyZaloPageHealth({waState: 'ready', pageHealth: null}), 'healthy');
  assert.equal(classifyZaloPageHealth({waState: 'qr', pageHealth: {visibleTextLength: 0, readyState: 'complete'}}), 'healthy');
  assert.equal(classifyZaloPageHealth({waState: 'login', pageHealth: {visibleTextLength: 0, readyState: 'complete'}}), 'healthy');

  // Healthy: DOM shows QR canvas/svg even while waState is still loading
  assert.equal(classifyZaloPageHealth({
    waState: 'loading',
    pageHealth: {
      origin: 'https://id.zalo.me', readyState: 'complete', visibleTextLength: 0, rootChildCount: 1,
      hasQr: true, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: false,
    },
  }), 'healthy');

  // Healthy: DOM shows login form
  assert.equal(classifyZaloPageHealth({
    waState: 'loading',
    pageHealth: {
      origin: 'https://id.zalo.me', readyState: 'complete', visibleTextLength: 20, rootChildCount: 2,
      hasQr: false, hasLoginForm: true, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: false,
    },
  }), 'healthy');

  // Healthy: DOM shows chat UI
  assert.equal(classifyZaloPageHealth({
    waState: 'loading',
    pageHealth: {
      origin: 'https://chat.zalo.me', readyState: 'complete', visibleTextLength: 100, rootChildCount: 3,
      hasQr: false, hasLoginForm: false, hasChatUi: true, hasLoadingIndicator: false, hasKickedNotice: false,
    },
  }), 'healthy');

  // Loading: active splash/loading indicator is NOT blank
  assert.equal(classifyZaloPageHealth({
    waState: 'loading',
    pageHealth: {
      origin: 'https://chat.zalo.me', readyState: 'complete', visibleTextLength: 0, rootChildCount: 1,
      hasQr: false, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: true, hasKickedNotice: false,
    },
  }), 'loading');

  // Blank: complete DOM with zero visible text and no QR/login/chat/loading
  assert.equal(classifyZaloPageHealth({
    waState: 'loading',
    pageHealth: {
      origin: 'https://chat.zalo.me', readyState: 'complete', visibleTextLength: 0, rootChildCount: 1,
      hasQr: false, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: false,
    },
  }), 'blank');

  // Blank: about:blank page
  assert.equal(classifyZaloPageHealth({
    waState: 'loading',
    pageHealth: {
      origin: 'about:blank', readyState: 'complete', visibleTextLength: 0, rootChildCount: 0,
      hasQr: false, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: false,
    },
  }), 'blank');

  // Kicked offline notice without QR/chat
  assert.equal(classifyZaloPageHealth({
    waState: 'loading',
    pageHealth: {
      origin: 'https://chat.zalo.me', readyState: 'complete', visibleTextLength: 42, rootChildCount: 1,
      hasQr: false, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: true,
    },
  }), 'kicked');
});

test('shouldIgnoreZaloLoadFailure ignores subframes and ERR_ABORTED while catching main-frame failures', () => {
  assert.equal(shouldIgnoreZaloLoadFailure({isMainFrame: false, errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED'}), true);
  assert.equal(shouldIgnoreZaloLoadFailure({isMainFrame: true, errorCode: -3, errorDescription: 'ERR_ABORTED'}), true);
  assert.equal(shouldIgnoreZaloLoadFailure({isMainFrame: true, errorCode: -100, errorDescription: 'ERR_ABORTED'}), true);
  assert.equal(shouldIgnoreZaloLoadFailure({isMainFrame: true, errorCode: -106, errorDescription: 'ERR_INTERNET_DISCONNECTED'}), false);
  assert.equal(shouldIgnoreZaloLoadFailure({isMainFrame: true, errorCode: -21, errorDescription: 'ERR_NETWORK_CHANGED'}), false);
});

test('inspectZaloPageHealth detects blank white screen, kicked-offline notices, and healthy QR/chat DOM', () => {
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const visibleNode = {getBoundingClientRect: () => ({width: 200, height: 200})};
  try {
    globalThis.location = {origin: 'https://chat.zalo.me'};

    // Pure blank DOM
    globalThis.document = {
      readyState: 'complete',
      body: {innerText: '   ', children: []},
      getElementById: () => ({children: []}),
      querySelector: () => null,
    };
    const blank = inspectZaloPageHealth();
    assert.equal(blank.visibleTextLength, 0);
    assert.equal(blank.rootChildCount, 0);
    assert.equal(blank.hasQr, false);
    assert.equal(blank.hasChatUi, false);
    assert.equal(blank.hasKickedNotice, false);
    assert.equal(classifyZaloPageHealth({waState: 'loading', pageHealth: blank}), 'blank');

    // Kicked offline notice (English / Vietnamese / Chinese)
    for (const text of [
      'Your account has been logged out because you signed in on another browser.',
      'Tài khoản đã đăng xuất do đăng nhập ở nơi khác',
      '您的账号已在其他设备登录，当前会话已过期',
    ]) {
      globalThis.document = {
        readyState: 'complete',
        body: {innerText: text, children: [{}]},
        getElementById: () => ({children: [{}]}),
        querySelector: () => null,
      };
      const kicked = inspectZaloPageHealth();
      assert.equal(kicked.hasKickedNotice, true, `expected kicked detection for: ${text}`);
      assert.equal(classifyZaloPageHealth({waState: 'loading', pageHealth: kicked}), 'kicked');
    }

    // Healthy QR on id.zalo.me
    globalThis.location = {origin: 'https://id.zalo.me'};
    globalThis.document = {
      readyState: 'complete',
      body: {innerText: 'Scan QR to sign in', children: [{}]},
      getElementById: () => ({children: [{}]}),
      querySelector: sel => (sel.includes('qr') ? visibleNode : null),
    };
    const qrHealth = inspectZaloPageHealth();
    assert.equal(qrHealth.hasQr, true);
    assert.equal(classifyZaloPageHealth({waState: 'loading', pageHealth: qrHealth}), 'healthy');
  } finally {
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
  }
});

// ===== 2. Auto-reload cooldown, max-retry cap, and healthy reset =====

test('createZaloRecoveryTracker enforces grace period, sustain window, cooldown, max cap, and resets on healthy or manual action', () => {
  let now = 100_000;
  const tracker = createZaloRecoveryTracker({
    initialLoadGraceMs: 8000,
    blankSustainMs: 4000,
    kickedSustainMs: 2500,
    cooldownMs: 15000,
    maxAutoAttempts: 2,
    attemptWindowMs: 300_000,
    now: () => now,
  });

  const blankSnap = {
    waState: 'loading',
    pageHealth: {
      origin: 'https://chat.zalo.me', readyState: 'complete', visibleTextLength: 0, rootChildCount: 0,
      hasQr: false, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: false,
    },
  };

  // Within initial load grace period -> wait
  now += 5000;
  assert.equal(tracker.evaluateObservation(blankSnap).reason, 'load_grace');

  // Past grace period, first blank observation -> starts sustain timer
  now += 3500; // +8500ms total
  assert.equal(tracker.evaluateObservation(blankSnap).reason, 'sustaining');

  // Still under blankSustainMs (3s < 4s) -> still waiting
  now += 3000;
  assert.equal(tracker.evaluateObservation(blankSnap).reason, 'sustaining');

  // Sustained blank >= 4s -> triggers auto-reload attempt #1
  now += 1500;
  const firstReload = tracker.evaluateObservation(blankSnap);
  assert.equal(firstReload.action, 'reload');
  assert.equal(firstReload.attempt, 1);
  assert.equal(firstReload.targetUrl, zaloOrigin);

  // Immediate process failure during cooldown -> cooldown (no infinite loop!)
  now += 3000;
  const duringCooldown = tracker.evaluateProcessFailure('did-fail-load');
  assert.equal(duringCooldown.action, 'cooldown');
  assert.equal(duringCooldown.retryAfterMs, 12000);

  // After cooldown -> attempt #2 succeeds
  now += 12000;
  const secondReload = tracker.evaluateProcessFailure('render-process-gone');
  assert.equal(secondReload.action, 'reload');
  assert.equal(secondReload.attempt, 2);

  // After cooldown again -> maxAutoAttempts (2) exhausted -> stops auto-reloading
  now += 16000;
  const exhausted = tracker.evaluateProcessFailure('did-fail-load');
  assert.equal(exhausted.action, 'exhausted');
  assert.match(exhausted.message, /刷新页面/);
  assert.match(exhausted.message, /重新扫码/);
  assert.equal(tracker.getState().exhausted, true);

  // Once healthy QR renders -> resets attempts and exhausted flag!
  now += 1000;
  const healthy = tracker.evaluateObservation({waState: 'qr', pageHealth: null});
  assert.equal(healthy.action, 'none');
  assert.equal(healthy.status, 'healthy');
  assert.equal(tracker.getState().attemptsUsed, 0);
  assert.equal(tracker.getState().exhausted, false);

  // After reaching exhausted again, manual reload/reset clears budget cleanly
  now += 20000;
  assert.equal(tracker.evaluateProcessFailure('did-fail-load').action, 'reload');
  now += 16000;
  assert.equal(tracker.evaluateProcessFailure('did-fail-load').action, 'reload');
  now += 16000;
  assert.equal(tracker.evaluateProcessFailure('did-fail-load').action, 'exhausted');

  tracker.resetForManualAction();
  assert.equal(tracker.getState().attemptsUsed, 0);
  assert.equal(tracker.getState().exhausted, false);
  assert.equal(ZALO_RECOVERY_DEFAULTS.cooldownMs >= 10000, true);
  assert.equal(ZALO_RECOVERY_DEFAULTS.maxAutoAttempts <= 3, true);
});

// ===== 3. Slot alias helper unit checks =====

test('resolveSlotAccountLabel and shouldSyncAccountLabel prioritize custom alias and trigger sync when label is missing', () => {
  assert.equal(resolveSlotAccountLabel({alias: ' 华妍-Zalo ', accountName: 'Lan'}), '华妍-Zalo');
  assert.equal(resolveSlotAccountLabel({alias: '', accountName: 'Lan'}), 'Lan');
  assert.equal(resolveSlotAccountLabel({alias: '   ', accountName: '   '}), '');

  // Missing backend label -> must sync
  assert.equal(shouldSyncAccountLabel({cachedAccount: {label: ''}, label: '华妍-Zalo', isMeta: false}), true);
  // Existing non-empty Zalo label -> avoid spamming register every poll
  assert.equal(shouldSyncAccountLabel({cachedAccount: {label: '华妍-Zalo'}, label: '华妍-Zalo', isMeta: false}), false);
  // Meta updates label on change; custom alias also triggers sync on WA/Zalo when changed
  assert.equal(shouldSyncAccountLabel({cachedAccount: {label: 'Page A'}, label: '华妍-Meta', isMeta: true}), true);
  assert.equal(shouldSyncAccountLabel({cachedAccount: {label: '旧别名'}, label: '新别名', isMeta: false, hasCustomAlias: true}), true);
  assert.equal(shouldSyncAccountLabel({cachedAccount: {label: '新别名'}, label: '新别名', isMeta: false, hasCustomAlias: true}), false);
  assert.equal(shouldSyncAccountLabel({cachedAccount: {label: ''}, label: '', isMeta: false}), false);
});

// ===== 4. Desktop main.mjs integration: auto-recovery, manual reloadSlot/resetSlot & alias sync =====

test('desktop main process auto-recovers Zalo blank/crash with cap, supports reloadSlot without clearing storage, and syncs custom aliases', async t => {
  const origin = 'https://trade.example';
  const signedIn = {user: {id: 'm1', name: 'Alice', role: 'admin'}, workspaceId: 'ws1'};
  const owner = {origin, workspaceId: 'ws1', memberId: 'm1'};
  const ownerDir = memberNamespace(owner);
  const root = makeTempDir(t, 'paul23-zalo-main-');
  mkdirSync(join(root, ownerDir), {recursive: true});

  const clearedPartitions = [];
  const registerPayloads = [];
  const handlers = {};
  const events = [];
  const views = [];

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
      const path = new URL(url).pathname;
      if (path === '/api/session') return Response.json(signedIn);
      if (path === '/api/chat/accounts') return Response.json({accounts: []});
      if (path === '/api/chat/accounts/register') {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        registerPayloads.push(body);
        return Response.json({
          account: {
            id: 'acc-zalo-1',
            memberId: 'm1',
            status: 'active',
            waJid: body.waJid,
            label: body.label || '',
            companyId: 'server-fixed-company',
          },
        });
      }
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
  t.after(() => win.emit('closed'));

  let mockZaloSnapshot = {
    waState: 'loading',
    pageHealth: {
      origin: zaloOrigin, readyState: 'complete', visibleTextLength: 0, rootChildCount: 0,
      hasQr: false, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: false,
    },
  };
  let now = 1_000_000;

  await start({
    app: {async whenReady() {}, getPath: () => root, quit() {}},
    session: {fromPartition: getSession},
    BrowserWindow: function () { return win; },
    dialog: {async showMessageBox() { return {response: 1}; }},
    WebContentsView: function ({webPreferences}) {
      const page = Object.assign(new EventEmitter(), {
        session: webPreferences.session,
        loadUrls: [],
        mainFrame: {
          url: zaloOrigin,
          executeJavaScript: async () => mockZaloSnapshot,
        },
        setWindowOpenHandler() {},
        isDestroyed: () => Boolean(page.closed),
        isLoadingMainFrame: () => false,
        isFocused: () => false,
        setZoomFactor() {},
        close() { page.closed = true; },
        async loadURL(url) {
          page.loadUrls.push(url);
          page.mainFrame.url = url;
        },
      });
      const view = {webContents: page, visible: false, setBounds() {}, setVisible(v) { view.visible = v; }};
      views.push(view);
      return view;
    },
    ipcMain: {handle: (name, fn) => { handlers[name] = fn; }},
  }, {
    ...loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin, TRADEKIT_PREWARM_PLATFORMS: ''}),
    zaloRecovery: {
      initialLoadGraceMs: 5000,
      blankSustainMs: 2000,
      kickedSustainMs: 1000,
      cooldownMs: 10000,
      maxAutoAttempts: 2,
      attemptWindowMs: 300_000,
      now: () => now,
    },
  });

  const ipc = (name, arg) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, arg);

  // 1. Sync custom alias before/after switching to Zalo
  await ipc('syncSlotMetadata', {aliases: {'zalo:primary': '华妍-Zalo'}, order: ['zalo:primary']});
  const initialStatus = await ipc('switchPlatform', 'zalo');
  assert.equal(initialStatus.platform, 'zalo');
  assert.equal(initialStatus.alias, '华妍-Zalo');
  assert.equal(initialStatus.liveViews?.find(v => v.platform === 'zalo' && v.slot === 'primary')?.alias, '华妍-Zalo');
  assert.equal(views.length, 1);
  const zaloPage = views[0].webContents;
  assert.equal(zaloPage.loadUrls.length, 1);

  // 2. Subframe did-fail-load and ERR_ABORTED are ignored
  zaloPage.emit('did-fail-load', {}, -106, 'ERR_INTERNET_DISCONNECTED', zaloOrigin, false);
  zaloPage.emit('did-fail-load', {}, -3, 'ERR_ABORTED', zaloOrigin, true);
  assert.equal(zaloPage.loadUrls.length, 1);

  // 3. Sustained blank screen triggers automatic reload to zaloOrigin
  now += 6000; // past initialLoadGraceMs
  await ipc('refreshSync'); // starts blank sustain timer
  assert.equal(zaloPage.loadUrls.length, 1);
  now += 2500; // past blankSustainMs -> auto-reload #1
  await ipc('refreshSync');
  assert.equal(zaloPage.loadUrls.length, 2);
  assert.equal(zaloPage.loadUrls[1], zaloOrigin);
  assert.equal(clearedPartitions.length, 0, 'auto-reload must not wipe partition cookies');

  // 4. Crash during cooldown does NOT infinite-loop
  now += 2000;
  zaloPage.emit('render-process-gone');
  assert.equal(zaloPage.loadUrls.length, 2, 'cooldown must block immediate re-reload');
  assert.equal((await ipc('getStatus')).waState, 'error');

  // 5. After cooldown, crash triggers attempt #2; then attempt #3 hits exhausted cap
  now += 9000;
  zaloPage.emit('render-process-gone');
  assert.equal(zaloPage.loadUrls.length, 3);
  now += 11000;
  zaloPage.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', zaloOrigin, true);
  assert.equal(zaloPage.loadUrls.length, 3, 'maxAutoAttempts cap prevents further auto-reloads');
  const exhaustedStatus = await ipc('getStatus');
  assert.equal(exhaustedStatus.waState, 'error');
  assert.match(exhaustedStatus.lastError, /刷新页面/);

  // 6. Manual reloadSlot reloads zaloOrigin WITHOUT clearing storage AND resets recovery cap
  const afterReload = await ipc('reloadSlot', {slot: 'primary', platform: 'zalo'});
  assert.equal(afterReload.waState, 'loading');
  assert.equal(afterReload.lastError, '');
  assert.equal(zaloPage.loadUrls.length, 4);
  assert.equal(zaloPage.loadUrls[3], zaloOrigin);
  assert.equal(clearedPartitions.length, 0, 'reloadSlot must preserve session cookies');

  // 7. When Zalo connects as ready with empty profile name, custom alias is registered as backend account label
  mockZaloSnapshot = {
    waState: 'ready',
    waJid: 'zalo:8800112233',
    accountName: '',
    activeChat: null,
    threads: [],
    messages: [],
  };
  await ipc('refreshSync');
  assert.equal(registerPayloads.length, 1);
  assert.equal(registerPayloads[0].waJid, 'zalo:8800112233');
  assert.equal(registerPayloads[0].label, '华妍-Zalo');

  // Updating alias & companyId via syncSlotMetadata reflects immediately and never stampedes the 10s verifyAccount cache
  await ipc('syncSlotMetadata', {
    aliases: {'zalo:primary': '光伏-Zalo'},
    companyIds: {'zalo:primary': 'local-other-company'},
    order: ['zalo:primary'],
  });
  const renamedStatus = await ipc('getStatus');
  assert.equal(renamedStatus.alias, '光伏-Zalo');
  assert.equal(renamedStatus.liveViews?.find(v => v.platform === 'zalo' && v.slot === 'primary')?.alias, '光伏-Zalo');
  await ipc('refreshSync');
  const countAfterSync = registerPayloads.length;
  assert.ok(countAfterSync >= 2, 'changed custom alias/companyId should trigger register sync');
  assert.equal(registerPayloads.at(-1).companyId, 'local-other-company');
  // Re-sending identical metadata when server kept a different companyId must NOT invalidate the 10s cache or trigger extra register calls
  await ipc('syncSlotMetadata', {
    aliases: {'zalo:primary': '光伏-Zalo'},
    companyIds: {'zalo:primary': 'local-other-company'},
    order: ['zalo:primary'],
  });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(registerPayloads.length, countAfterSync);

  // 8. Manual resetSlot clears partition storage and rebuilds a fresh login view
  const afterReset = await ipc('resetSlot', {slot: 'primary', platform: 'zalo'});
  assert.equal(afterReset.waState, 'loading');
  assert.equal(afterReset.alias, '光伏-Zalo');
  assert.ok(clearedPartitions.includes(scopedPartitionForSlot(owner, 'primary', 'zalo')));
  assert.equal(views.length, 2);
});

// ===== 5. Zalo non-mtc- bubble translation fallback regression =====

test('Zalo bubble translation fallback handles div_ReceivedMsg_Text / div_SentMsg_Text non-mtc bubbles and re-renders cleanly', () => {
  const receivedBubbles = [];
  const sentBubbles = [];
  const translations = [];
  const scroll = {scrollTop: 100, scrollHeight: 140, clientHeight: 40};

  const makeNode = (tag, props = {}) => {
    const node = {
      tagName: tag.toUpperCase(),
      className: props.className || '',
      id: props.id || '',
      textContent: props.textContent || '',
      dataset: {},
      style: props.style || {},
      children: [],
      attributes: props.attributes || {},
      parentElement: props.parentElement || null,
      nextElementSibling: undefined,
      hidden: false,
      firstChild: null,
      classList: {contains: cls => (node.className || '').split(/\s+/).includes(cls)},
      getAttribute: name => node.attributes[name] ?? null,
      setAttribute(name, val) { node.attributes[name] = String(val); },
      closest(selector) {
        const parts = selector.split(',').map(s => s.trim());
        for (let cur = node; cur; cur = cur.parentElement) {
          for (const part of parts) {
            if (part.startsWith('.') && part.slice(1).split('.').every(c => cur.classList?.contains(c))) return cur;
            const attrMatch = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
            if (attrMatch) {
              const val = cur.getAttribute?.(attrMatch[1]);
              if (attrMatch[2] === undefined ? val != null : val === attrMatch[2]) return cur;
            }
          }
        }
        return null;
      },
      querySelector: () => null,
      contains: child => node.children.includes(child),
      insertAdjacentElement(_pos, el) {
        node.nextElementSibling = el;
        translations.push(el);
      },
      appendChild(child) {
        node.children.push(child);
        if (!node.firstChild) node.firstChild = {textContent: node.textContent};
      },
      addEventListener() {},
    };
    return node;
  };

  assert.equal(normalizeZaloBubbleText('  Giá\r\n\u200bbao\u00a0nhiêu?\ufeff  '), 'Giá bao nhiêu?');

  const recvCard = makeNode('div', {attributes: {'data-id': 'div_ReceivedMsg_Text'}});
  const recvText = makeNode('span', {
    className: 'text',
    parentElement: recvCard,
    textContent: 'Giá\r\n\u200bbao\u00a0nhiêu?',
  });
  receivedBubbles.push(recvText);

  const sentCard = makeNode('div', {attributes: {'data-id': 'div_SentMsg_Text'}});
  const sentText = makeNode('span', {
    className: 'text',
    parentElement: sentCard,
    textContent: 'FOB Shenzhen $12.5/pc',
  });
  sentBubbles.push(sentText);

  // Verify readZaloBubbleOriginalText strips an inline translation child when embedded
  const embeddedTr = makeNode('div', {textContent: '多少钱？'});
  const embeddedParent = makeNode('div', {textContent: 'Giá bao nhiêu?多少钱？'});
  embeddedParent.children.push(embeddedTr);
  assert.equal(readZaloBubbleOriginalText(embeddedParent, embeddedTr), 'Giá bao nhiêu?');

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  try {
    globalThis.location = {origin: 'https://chat.zalo.me'};
    globalThis.localStorage = {getItem: () => null};
    globalThis.document = {
      documentElement: {classList: {contains: () => false}},
      body: {classList: {contains: () => false}},
      getElementById: id => (id === 'messageViewScroll' ? scroll : null),
      querySelectorAll: sel => {
        if (sel.includes('.tk-inline-tr')) return translations;
        if (sel.includes('message-text-content')) return [];
        if (sel.includes('div_ReceivedMsg_Text')) return [...receivedBubbles, ...sentBubbles];
        return [];
      },
      createElement: tag => makeNode(tag),
    };
    globalThis.window = {
      getComputedStyle: el => el?.style || {},
      [Symbol.for('TradeKit.zaloReq.v1')]: {c: {}},
      [Symbol.for('TradeKit.zaloWatch.v1')]: {requestRetranslation() {}},
      [Symbol.for('TradeKit.zaloModules.v1')]: {
        nextScan: Date.now() + 60_000,
        friendService: {getUidMe: () => '1000000001', getDName: () => 'Lan', getZaloName: () => 'Lan', isOA: () => false, isZaloBot: () => false},
        moduleContainer: {
          isRegistered: ({token}) => token === 'sidebar-controller',
          resolveIfExist: () => ({getCurrMainConvId: () => '2000000001'}),
        },
        pageConfig: {sendToMeId: '999'},
      },
    };

    const entries = [
      {externalMsgId: 'z_in_1', dir: 'in', bodyText: 'Giá bao nhiêu?', text: '多少钱？'},
      {externalMsgId: 'z_out_1', dir: 'out', bodyText: 'FOB Shenzhen $12.5/pc', text: '深圳离岸价 12.5 美元/件'},
    ];

    const firstPass = renderZaloBubbleTranslations(entries, true);
    assert.equal(firstPass.totalBubbles, 2);
    assert.equal(firstPass.matchedByText, 2);
    assert.equal(firstPass.unmatched, 0);
    assert.equal(recvText.nextElementSibling?.textContent, '多少钱？');
    assert.equal(sentText.nextElementSibling?.textContent, '深圳离岸价 12.5 美元/件');

    // Re-rendering updated translation reuses existing .tk-inline-tr without duplication
    const secondPass = renderZaloBubbleTranslations([
      {externalMsgId: 'z_in_1', dir: 'in', bodyText: 'Giá bao nhiêu?', text: '价格是多少？'},
      {externalMsgId: 'z_out_1', dir: 'out', bodyText: 'FOB Shenzhen $12.5/pc', text: '深圳离岸价 12.5 美元/件'},
    ], true);
    assert.equal(secondPass.matchedByText, 2);
    assert.equal(translations.length, 2);
    assert.equal(recvText.nextElementSibling?.textContent, '价格是多少？');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
    globalThis.localStorage = prevLocalStorage;
  }
});
