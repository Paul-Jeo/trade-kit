import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {cliDirectories, cliPath, findNpmCli, findProviderCli, velaToolsBinDir, velaToolsDir} from './bot-cli.mjs';
import {
  CLI_INSTALL_SPECS,
  NODE_DOWNLOAD_GUIDE_URL,
  getCliInstallSpec,
  installProviderCli,
} from './bot-cli-installer.mjs';
import {CodexRunner} from './bot-runner.mjs';
import {isMetaRememberableUrl, memberNamespace, scopedPartitionForSlot, zaloOrigin} from './boundaries.mjs';
import {loadConfig} from './config.mjs';
import {LocalQueue} from './local-queue.mjs';
import {start} from './main.mjs';
import {
  SlotRecoveryError,
  cleanupSlotStorage,
  removeSlotFromStore,
  slotBindingFilePath,
  slotQueueManifestPath,
  trackSlotQueueDir,
} from './slot-manager.mjs';
import {
  isZaloOutgoingBubble,
  normalizeZaloBubbleText,
  readZalo,
  renderZaloBubbleTranslations,
} from './zalo-adapter.mjs';

function makeTempDir(t, prefix) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 3}));
  return dir;
}

// ===== 1. AI Provider CLI One-Click Installer =====

test('CLI installer enforces strict backend allowlist and rejects raw package names or shell input', async t => {
  const home = makeTempDir(t, 'paul12-cli-allow-');
  assert.deepEqual(Object.keys(CLI_INSTALL_SPECS).sort(), ['antigravity', 'claude', 'codex', 'kimi', 'workbuddy']);
  assert.equal(getCliInstallSpec('codex')?.packageName, '@openai/codex');
  assert.equal(getCliInstallSpec('claude')?.packageName, '@anthropic-ai/claude-code');
  assert.equal(getCliInstallSpec('workbuddy')?.packageName, '@tencent-ai/codebuddy-code');
  assert.equal(getCliInstallSpec('antigravity')?.kind, 'guide');
  assert.equal(getCliInstallSpec('kimi')?.kind, 'guide');

  let spawned = false;
  const spawnFn = () => {
    spawned = true;
    throw new Error('must not spawn');
  };
  for (const bad of ['@openai/codex', 'codex; rm -rf /', 'deepseek', 'glm', '__proto__', 'constructor', '', null]) {
    assert.equal(getCliInstallSpec(bad), null);
    const res = await installProviderCli({provider: bad, home, spawnFn, findNpm: () => ({file: '/bin/npm', args: []})});
    assert.equal(res.ok, false);
    assert.equal(res.code, 'unsupported_provider');
  }
  assert.equal(spawned, false);

  for (const guideId of ['antigravity', 'kimi']) {
    const res = await installProviderCli({provider: guideId, home, spawnFn, findNpm: () => ({file: '/bin/npm', args: []})});
    assert.equal(res.ok, false);
    assert.equal(res.code, 'guide_only');
    assert.match(res.guideUrl, /^https:\/\//);
  }
  assert.equal(spawned, false);
});

test('CLI installer returns structured npm_missing guide when local npm is unavailable', async t => {
  const home = makeTempDir(t, 'paul12-cli-nonpm-');
  const events = [];
  const res = await installProviderCli({
    provider: 'codex',
    home,
    findNpm: () => null,
    onProgress: ev => events.push(ev),
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'npm_missing');
  assert.equal(res.guideUrl, NODE_DOWNLOAD_GUIDE_URL);
  assert.match(res.message, /Node\.js/i);
  assert.equal(events.at(-1)?.phase, 'npm_missing');
});

test('CLI installer installs isolated into ~/.vela/tools, prepends scan paths and auto-refreshes BotProviders', async t => {
  const home = makeTempDir(t, 'paul12-cli-iso-');
  const isWin = process.platform === 'win32';
  const dirs = cliDirectories(home, {PATH: isWin ? 'C:\\Windows\\System32' : '/usr/bin'}, process.platform);
  assert.equal(dirs[0], velaToolsBinDir(home));
  assert.equal(dirs[1], velaToolsDir(home));

  const materializeFakeClaude = () => {
    const binDir = velaToolsBinDir(home);
    const pkgDir = join(velaToolsDir(home), 'node_modules', '@anthropic-ai', 'claude-code');
    mkdirSync(binDir, {recursive: true});
    mkdirSync(pkgDir, {recursive: true});
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', bin: {claude: 'cli.js'}}));
    writeFileSync(join(pkgDir, 'cli.js'), 'console.log("1.2.3");\n');
    writeFileSync(
      join(binDir, 'claude.cmd'),
      '@ECHO off\r\n"%dp0%\\..\\@anthropic-ai\\claude-code\\cli.js" %*\r\n',
    );
    const posixBin = join(binDir, 'claude');
    writeFileSync(posixBin, '#!/bin/sh\necho "1.2.3"\n');
    if (!isWin) chmodSync(posixBin, 0o755);
  };

  const spawnCalls = [];
  const fakeSpawn = (file, args, opts) => {
    spawnCalls.push({file, args, opts});
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      materializeFakeClaude();
      child.stdout.emit('data', Buffer.from('added 12 packages in 2s\n'));
      child.emit('close', 0);
    });
    return child;
  };

  const fakeNpm = isWin
    ? {file: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js']}
    : {file: '/opt/homebrew/bin/npm', args: []};
  const progress = [];
  const result = await installProviderCli({
    provider: 'claude',
    home,
    platform: process.platform,
    findNpm: () => fakeNpm,
    spawnFn: fakeSpawn,
    onProgress: ev => progress.push(ev),
  });

  assert.equal(result.ok, true);
  assert.equal(result.code, 'installed');
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].file, fakeNpm.file);
  assert.deepEqual(spawnCalls[0].args, [...fakeNpm.args, 'install', '--prefix', velaToolsDir(home), '--no-audit', '--no-fund', '@anthropic-ai/claude-code']);
  assert.equal(spawnCalls[0].opts.shell, false);
  assert.ok(progress.some(p => p.phase === 'installing'));
  assert.ok(progress.some(p => p.phase === 'verifying'));

  const found = findProviderCli('claude', home, process.env, process.platform);
  assert.ok(found, 'installed claude CLI should be discoverable from ~/.vela/tools');
  if (isWin) {
    assert.ok(found.file.toLowerCase().endsWith('node.exe'));
    assert.equal(found.args[0], realpathSync.native(join(velaToolsDir(home), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')));
  } else {
    assert.equal(found.file, join(velaToolsBinDir(home), 'claude'));
  }

  // Verify BotProviders.installCli refreshes availability immediately after install.
  const root = makeTempDir(t, 'paul12-cli-runner-');
  const sent = [];
  const runner = new CodexRunner({
    root,
    homeDir: home,
    identity: {origin: 'https://trade.example', workspaceId: 'ws', memberId: 'm1'},
    storage: {
      isEncryptionAvailable: () => true,
      encryptString: v => Buffer.from(v),
      decryptString: v => v.toString(),
    },
    generation: 1,
    send: (ch, data) => sent.push([ch, data]),
    probe: async () => '1.2.3',
  });
  t.after(() => runner.dispose());
  const installed = await runner.providers.installCli(
    {provider: 'claude'},
    {findNpm: () => fakeNpm, spawnFn: fakeSpawn, platform: process.platform},
  );
  assert.equal(installed.ok, true);
  assert.equal(installed.cliInstalled, true);
  assert.equal(installed.cliVersion, '1.2.3');
  assert.ok(sent.some(([ch, ev]) => ch === 'providerCliInstallProgress' && ev.phase === 'done'));
});

test('Windows CLI scanner handles ; PATH delimiter, npm.cmd -> npm-cli.js, and isolated ~/.vela/tools .cmd shims', t => {
  const home = makeTempDir(t, 'paul12-win-cli-');
  const nodeDir = makeTempDir(t, 'paul12-win-node-');
  const extraDir = makeTempDir(t, 'paul12-win-extra-');

  const nodeExe = join(nodeDir, 'node.exe');
  const npmCliJs = join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  mkdirSync(join(nodeDir, 'node_modules', 'npm', 'bin'), {recursive: true});
  writeFileSync(nodeExe, '');
  if (process.platform !== 'win32') chmodSync(nodeExe, 0o755);
  writeFileSync(npmCliJs, '// fake npm-cli.js\n');
  writeFileSync(join(nodeDir, 'npm.cmd'), '@ECHO off\r\n"%~dp0\\node.exe" "%~dp0\\node_modules\\npm\\bin\\npm-cli.js" %*\r\n');

  const winEnv = {Path: `${nodeDir};${extraDir}`};
  const winDirs = cliDirectories(home, winEnv, 'win32');
  assert.equal(winDirs[0], velaToolsBinDir(home));
  assert.equal(winDirs[1], velaToolsDir(home));
  assert.ok(winDirs.includes(nodeDir));
  assert.ok(winDirs.includes(extraDir));
  assert.ok(cliPath(winEnv, home, 'win32').includes(';'));

  const npm = findNpmCli(home, winEnv, 'win32');
  assert.deepEqual(npm, {file: nodeExe, args: [npmCliJs]});

  const binDir = velaToolsBinDir(home);
  const pkgDir = join(velaToolsDir(home), 'node_modules', '@anthropic-ai', 'claude-code');
  mkdirSync(binDir, {recursive: true});
  mkdirSync(pkgDir, {recursive: true});
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', bin: {claude: 'cli.js'}}));
  writeFileSync(join(pkgDir, 'cli.js'), 'console.log("1.2.3");\n');
  writeFileSync(join(binDir, 'claude.cmd'), '@ECHO off\r\n"%dp0%\\..\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');

  const found = findProviderCli('claude', home, winEnv, 'win32');
  assert.deepEqual(found, {file: nodeExe, args: [realpathSync.native(join(pkgDir, 'cli.js'))]});
});

// ===== 2. Multi-Account removeSlot / resetSlot & Deadlock Recovery =====

test('slot-manager atomically cleans partition storage, binding file, metaUrls and tracked local queues', async t => {
  const root = makeTempDir(t, 'paul12-slot-clean-');
  const owner = {origin: 'https://trade.example', workspaceId: 'ws1', memberId: 'mem1'};
  const memberDir = join(root, memberNamespace(owner));
  mkdirSync(memberDir, {recursive: true});

  const slot = '11111111-2222-3333-4444-555555555555';
  const bindingFile = slotBindingFilePath(root, owner, 'meta', slot);
  writeFileSync(bindingFile, 'acc-1');
  const queueDir = join(root, 'queue-abc');
  mkdirSync(queueDir, {recursive: true});
  writeFileSync(join(queueDir, 'queue.sqlite'), 'dummy');
  trackSlotQueueDir(root, owner, 'meta', slot, queueDir);
  assert.ok(existsSync(slotQueueManifestPath(root, owner, 'meta', slot)));

  const metaUrlFile = join(memberDir, 'meta-last-urls.json');
  const metaUrls = {primary: 'https://business.facebook.com/latest/inbox', [slot]: 'https://business.facebook.com/latest/inbox/all'};
  writeFileSync(metaUrlFile, JSON.stringify(metaUrls));

  const clearedPartitions = [];
  const fakeSession = {
    fromPartition(part) {
      return {
        async clearStorageData() { clearedPartitions.push(part); },
        async clearCache() {},
      };
    },
  };

  await cleanupSlotStorage({root, owner, platform: 'meta', slot, session: fakeSession, metaUrls, metaUrlFile});
  assert.deepEqual(clearedPartitions, [scopedPartitionForSlot(owner, slot, 'meta')]);
  assert.equal(existsSync(bindingFile), false);
  assert.equal(existsSync(queueDir), false);
  assert.equal(existsSync(slotQueueManifestPath(root, owner, 'meta', slot)), false);
  assert.equal(metaUrls[slot], undefined);
  assert.equal(JSON.parse(readFileSync(metaUrlFile, 'utf8'))[slot], undefined);

  const slotFiles = {meta: join(memberDir, 'meta-slots.json')};
  const slotsByPlatform = {meta: ['primary', slot]};
  writeFileSync(slotFiles.meta, JSON.stringify(slotsByPlatform.meta));
  assert.throws(() => removeSlotFromStore({slotsByPlatform, slotFiles, platform: 'meta', slot: 'primary'}), /主账号不可删除/);
  const remaining = removeSlotFromStore({slotsByPlatform, slotFiles, platform: 'meta', slot});
  assert.deepEqual(remaining, ['primary']);
  assert.deepEqual(JSON.parse(readFileSync(slotFiles.meta, 'utf8')), ['primary']);
});

test('boundaries excludes logout/checkpoint from Meta remembered URLs', () => {
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/logout.php'), false);
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/checkpoint/123'), false);
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/two_step_verification/'), false);
  assert.equal(isMetaRememberableUrl('https://business.facebook.com/latest/inbox/all'), true);
});

test('verifyBinding mismatch and 409 conflict enter recoverable slotRecovery state instead of resetSession deadlock, and resetSlot/removeSlot recover cleanly', async t => {
  const origin = 'https://trade.example';
  const signedIn = {user: {id: 'm1', name: 'Alice', role: 'member'}, workspaceId: 'ws1'};
  const owner = {origin, workspaceId: 'ws1', memberId: 'm1'};
  const ownerDir = memberNamespace(owner);
  const root = makeTempDir(t, 'paul12-main-slot-');
  mkdirSync(join(root, ownerDir), {recursive: true});

  let accountsResponse = {accounts: [{id: 'acc-disabled', memberId: 'm1', status: 'disabled', waJid: '123@c.us'}]};
  let registerStatus = 200;
  const clearedPartitions = [];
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
    async fetch(url) {
      const path = new URL(url).pathname;
      if (path === '/api/session') return Response.json(signedIn);
      if (path === '/api/chat/accounts') return Response.json(accountsResponse);
      if (path === '/api/chat/accounts/register') {
        if (registerStatus === 409) return Response.json({error: '该账号已绑定到其他成员'}, {status: 409});
        return Response.json({account: {id: 'acc-ok', memberId: 'm1', status: 'active', waJid: '123@c.us'}});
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

  let abortNextZaloLoad = false;
  let mockWaReadSnapshot = null;
  let messageBoxResponse = 1;
  await start({
    app: {async whenReady() {}, getPath: () => root, quit() {}},
    session: {fromPartition: getSession},
    BrowserWindow: function () { return win; },
    dialog: {async showMessageBox() { return {response: messageBoxResponse}; }},
    WebContentsView: function ({webPreferences}) {
      const page = Object.assign(new EventEmitter(), {
        session: webPreferences.session,
        mainFrame: {
          url: 'https://web.whatsapp.com/',
          executeJavaScript: async () => mockWaReadSnapshot,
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
          if (abortNextZaloLoad && url === zaloOrigin) {
            abortNextZaloLoad = false;
            throw Object.assign(new Error('aborted'), {code: 'ERR_ABORTED'});
          }
        },
      });
      const view = {webContents: page, visible: false, setBounds() {}, setVisible(v) { view.visible = v; }};
      views.push(view);
      return view;
    },
    ipcMain: {handle: (name, fn) => { handlers[name] = fn; }},
  }, loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin, TRADEKIT_PREWARM_PLATFORMS: ''}));

  const ipc = (name, arg) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, arg);

  // Pre-create a stale binding file for primary WhatsApp pointing to a disabled account.
  const primaryBinding = slotBindingFilePath(root, owner, 'whatsapp', 'primary');
  writeFileSync(primaryBinding, 'acc-disabled');

  const statusBeforeReset = await ipc('switchPlatform', 'whatsapp');
  assert.equal(statusBeforeReset.waState, 'error');
  assert.equal(statusBeforeReset.slotRecovery?.reason, 'binding_mismatch');
  assert.equal(statusBeforeReset.slotRecovery?.slot, 'primary');
  assert.equal(views.length, 0, 'disabled bound account must not open view before reset');

  // Messages read in an earlier session but never uploaded still sit in this slot's local queue.
  const queued = new LocalQueue(root, owner, 'primary', '123@c.us', 'whatsapp');
  queued.db.prepare("INSERT INTO queued_sync_batches(wa_jid,payload_json) VALUES ('123@c.us','[]')").run();
  queued.close();
  trackSlotQueueDir(root, owner, 'whatsapp', 'primary', queued.dir);

  // Declining the warning leaves the slot untouched, in recovery, with its messages intact.
  messageBoxResponse = 0;
  await assert.rejects(ipc('resetSlot', {slot: 'primary', platform: 'whatsapp'}), /已取消清除本机数据/);
  assert.equal(existsSync(queued.dir), true, 'declining must keep the unsynced messages');
  assert.equal(existsSync(primaryBinding), true, 'declining must keep the binding');
  assert.equal((await ipc('getStatus')).slotRecovery?.reason, 'binding_mismatch');

  // Calling resetSlot clears partition + binding file and creates a clean login view.
  messageBoxResponse = 1;
  const recovered = await ipc('resetSlot', {slot: 'primary', platform: 'whatsapp'});
  assert.equal(recovered.waState, 'loading');
  assert.equal(recovered.slotRecovery, null);
  assert.equal(existsSync(primaryBinding), false);
  assert.equal(existsSync(queued.dir), false, 'confirming clears the queue together with the slot');
  assert.ok(clearedPartitions.includes(scopedPartitionForSlot(owner, 'primary', 'whatsapp')));
  assert.equal(views.length, 1);

  // Simulate accounts/register 409 conflict on primary slot -> must enter conflict_409 slotRecovery without resetSession deadlock.
  registerStatus = 409;
  mockWaReadSnapshot = {waState: 'ready', waJid: '123@c.us', activeChat: null, threads: [], messages: []};
  const conflictStatus = await ipc('refreshSync');
  assert.equal(conflictStatus.waState, 'error');
  assert.equal(conflictStatus.slotRecovery?.reason, 'conflict_409');
  assert.equal(views[0].visible, false);
  registerStatus = 200;
  mockWaReadSnapshot = null;
  const afterConflictReset = await ipc('resetSlot', {slot: 'primary', platform: 'whatsapp'});
  assert.equal(afterConflictReset.slotRecovery, null);
  assert.equal(afterConflictReset.waState, 'loading');

  // Add a secondary slot and remove it cleanly.
  const added = await ipc('addSlot');
  assert.equal(added.slots.length, 2);
  const secondary = added.slot;
  assert.notEqual(secondary, 'primary');
  // A partition that still holds unsynced messages is not deleted.
  const queuedSecondary = new LocalQueue(root, owner, secondary, '123@c.us', 'whatsapp');
  queuedSecondary.db.prepare("INSERT INTO queued_media(wa_jid,source_json) VALUES ('123@c.us','{}')").run();
  queuedSecondary.close();
  trackSlotQueueDir(root, owner, 'whatsapp', secondary, queuedSecondary.dir);
  await assert.rejects(ipc('removeSlot', {slot: secondary, platform: 'whatsapp'}), /没同步到服务器/);
  assert.equal(existsSync(queuedSecondary.dir), true, 'refused removal must keep the messages');
  const drained = new LocalQueue(root, owner, secondary, '123@c.us', 'whatsapp');
  drained.db.exec('DELETE FROM queued_sync_batches; DELETE FROM queued_media');
  drained.close();
  const afterRemove = await ipc('removeSlot', {slot: secondary, platform: 'whatsapp'});
  assert.deepEqual(afterRemove.slots, ['primary']);
  assert.equal(afterRemove.slot, 'primary');
  assert.ok(clearedPartitions.includes(scopedPartitionForSlot(owner, secondary, 'whatsapp')));

  // Zalo logout -> re-login ERR_ABORTED must not trap view in error state.
  abortNextZaloLoad = true;
  const zaloStatus = await ipc('switchPlatform', 'zalo');
  assert.equal(zaloStatus.platform, 'zalo');
  assert.notEqual(zaloStatus.waState, 'error');
});

// ===== 3. Zalo Adapter Incoming/Outgoing Classification, bodyText Fallback & msgId =====

function createZaloDomFixture() {
  const bubbles = [];
  const translations = [];
  const scroll = {scrollTop: 500, scrollHeight: 550, clientHeight: 50};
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
      classList: {
        contains: cls => (node.className || '').split(/\s+/).includes(cls),
      },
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
      querySelector(sel) {
        if (sel === 'span[id^="mtc-"]' && node.mtcSpan) return node.mtcSpan;
        return null;
      },
      contains: child => node.children.includes(child),
      insertAdjacentElement(_pos, el) {
        node.nextElementSibling = el;
        translations.push(el);
      },
      appendChild(child) { node.children.push(child); },
      addEventListener(type, fn) { node['on' + type] = fn; },
      click() { node.onclick?.({preventDefault() {}, stopPropagation() {}}); },
    };
    return node;
  };
  const doc = {
    documentElement: {classList: {contains: () => false}},
    body: {classList: {contains: () => false}},
    getElementById: id => (id === 'messageViewScroll' ? scroll : null),
    querySelectorAll: sel => {
      if (sel.includes('.tk-inline-tr')) return translations;
      if (sel.includes('message-text-content')) return bubbles;
      return [];
    },
    createElement: tag => makeNode(tag),
  };
  return {bubbles, translations, scroll, doc, makeNode};
}

test('Zalo outgoing classification does not misclassify incoming bubbles inside column flex-end wrappers', () => {
  const ctx = createZaloDomFixture();
  const prevWindow = globalThis.window;
  globalThis.window = {
    getComputedStyle: el => el?.style || {},
  };
  try {
    // Incoming Zalo bubble wrapped in column + align-items: flex-end container (common in Zalo Web)
    const flexEndWrapper = ctx.makeNode('div', {
      className: 'chat-message-wrap',
      style: {display: 'flex', flexDirection: 'column', alignItems: 'flex-end'},
    });
    const chatItemIn = ctx.makeNode('div', {className: 'chat-item', parentElement: flexEndWrapper});
    const incomingBubble = ctx.makeNode('div', {className: 'text', parentElement: chatItemIn});
    assert.equal(isZaloOutgoingBubble(incomingBubble), false);

    // Incoming bubble even without .chat-item wrapper, under column flex-end ancestor
    const bareIncoming = ctx.makeNode('div', {className: 'text', parentElement: flexEndWrapper});
    assert.equal(isZaloOutgoingBubble(bareIncoming), false);

    // Explicit incoming data-id marker
    const recvCard = ctx.makeNode('div', {attributes: {'data-id': 'div_ReceivedMsg_Text'}, parentElement: flexEndWrapper});
    const recvBubble = ctx.makeNode('div', {parentElement: recvCard});
    assert.equal(isZaloOutgoingBubble(recvBubble), false);

    // Outgoing via .me class
    const chatItemOut = ctx.makeNode('div', {className: 'chat-item me'});
    const outgoingMe = ctx.makeNode('div', {parentElement: chatItemOut});
    assert.equal(isZaloOutgoingBubble(outgoingMe), true);

    // Outgoing via div_SentMsg_Text
    const sentCard = ctx.makeNode('div', {attributes: {'data-id': 'div_SentMsg_Text'}});
    const outgoingSent = ctx.makeNode('div', {parentElement: sentCard});
    assert.equal(isZaloOutgoingBubble(outgoingSent), true);

    // Outgoing via row-reverse
    const reversedRow = ctx.makeNode('div', {style: {flexDirection: 'row-reverse'}});
    const outgoingReversed = ctx.makeNode('div', {parentElement: reversedRow});
    assert.equal(isZaloOutgoingBubble(outgoingReversed), true);
  } finally {
    globalThis.window = prevWindow;
  }
});

test('Zalo renderZaloBubbleTranslations supports normalized bodyText fallback when mtc- id is absent or mismatched', () => {
  const ctx = createZaloDomFixture();
  const retried = [];
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  try {
    globalThis.location = {origin: 'https://chat.zalo.me'};
    globalThis.localStorage = {getItem: () => null};
    globalThis.document = ctx.doc;
    globalThis.window = {
      getComputedStyle: el => el?.style || {},
      [Symbol.for('TradeKit.zaloReq.v1')]: {c: {}},
      [Symbol.for('TradeKit.zaloWatch.v1')]: {
        requestRetranslation: (peer, id) => retried.push([peer, id]),
      },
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

    // 1. Incoming bubble with NO span[id^="mtc-"], inside column flex-end wrapper
    const flexEndWrap = ctx.makeNode('div', {style: {flexDirection: 'column', alignItems: 'flex-end'}});
    const inBubbleNoId = ctx.makeNode('div', {
      parentElement: flexEndWrap,
      textContent: 'Xin   chào\u200b  bạn!',
    });
    // 2. Incoming bubble with mismatched cliMsgId in mtc-
    const inBubbleCliId = ctx.makeNode('div', {
      parentElement: flexEndWrap,
      textContent: 'Please send quotation',
    });
    inBubbleCliId.mtcSpan = {id: 'mtc-cli-local-999'};
    // 3. Outgoing bubble with same text as incoming — must only match outgoing entry
    const outWrap = ctx.makeNode('div', {className: 'chat-item me'});
    const outBubble = ctx.makeNode('div', {
      parentElement: outWrap,
      textContent: 'Please send quotation',
    });

    ctx.bubbles.push(inBubbleNoId, inBubbleCliId, outBubble);
    assert.equal(normalizeZaloBubbleText('Xin   chào\u200b  bạn!'), 'Xin chào bạn!');

    const stats = renderZaloBubbleTranslations([
      {externalMsgId: '1700_1', dir: 'in', bodyText: 'Xin chào bạn!', text: '你好！'},
      {externalMsgId: '1700_2', dir: 'in', bodyText: 'Please send quotation', text: '请发送报价单'},
      {externalMsgId: '1700_3', dir: 'out', bodyText: 'Please send quotation', text: '我方发出的报价请求'},
    ], true);

    assert.equal(stats.totalBubbles, 3);
    assert.equal(stats.matchedByText, 3);
    assert.equal(stats.unmatched, 0);
    assert.equal(inBubbleNoId.nextElementSibling?.textContent, '你好！');
    assert.equal(inBubbleCliId.nextElementSibling?.textContent, '请发送报价单');
    assert.equal(outBubble.nextElementSibling?.textContent, '我方发出的报价请求');
    assert.equal(inBubbleNoId.nextElementSibling?.dataset.tkId, '1700_1');

    // Retry button must pass the matched externalMsgId even when matched via bodyText fallback.
    inBubbleNoId.nextElementSibling.children[0].click();
    assert.deepEqual(retried, [['zalo:2000000001', '1700_1']]);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
    globalThis.localStorage = prevLocalStorage;
  }
});

test('readZalo keeps valid msgIds containing underscore while filtering actual system events', async () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;
  try {
    globalThis.location = {origin: 'https://chat.zalo.me'};
    globalThis.localStorage = {getItem: () => '1', setItem() {}, removeItem() {}};
    globalThis.sessionStorage = {getItem: () => null};
    globalThis.document = {
      getElementById: () => ({id: 'tk-zalo-promo-style'}),
      createElement: () => ({}),
      head: {appendChild() {}},
    };
    const rows = [
      {msgId: '1712345678_1', fromUid: '2000000001', msgType: 1, serverTime: 1712345678, message: 'Xin chào'},
      {msgId: 'cli_9981', fromUid: '2000000001', msgType: 1, serverTime: 1712345679, message: 'Price please'},
      {msgId: 'sys_1001', fromUid: '2000000001', msgType: 1, serverTime: 1712345680, message: 'System notice'},
      {msgId: 'event_join', fromUid: '2000000001', msgType: 1, serverTime: 1712345681, message: 'Joined'},
      {msgId: 'normal_flag', isSystem: true, fromUid: '2000000001', msgType: 1, serverTime: 1712345682, message: 'Flagged sys'},
    ];
    globalThis.window = {
      top: null,
      [Symbol.for('TradeKit.zaloReq.v1')]: {c: {}},
      [Symbol.for('TradeKit.zaloStartup.v1')]: {probe: true},
      [Symbol.for('TradeKit.zaloModules.v1')]: {
        nextScan: Date.now() + 60_000,
        friendService: {getUidMe: () => '1000000001', getDName: () => 'Lan', getZaloName: () => 'Lan', isOA: () => false, isZaloBot: () => false},
        moduleContainer: {
          isRegistered: ({token}) => ['sidebar-controller', 'conv-list-controller'].includes(token),
          resolveIfExist: ({token}) => token === 'sidebar-controller'
            ? {getCurrMainConvId: () => '2000000001'}
            : {getAllConvIdsSorted: () => ['2000000001']},
        },
        pageConfig: {sendToMeId: '999'},
        dataFacade: {getInstance: () => ({Core: {Message: {getAll: async () => rows.slice().reverse()}}})},
      },
    };
    globalThis.window.top = globalThis.window;

    const snap = await readZalo();
    assert.equal(snap.waState, 'ready');
    assert.deepEqual(snap.messages.map(m => m.externalMsgId), ['1712345678_1', 'cli_9981']);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
    globalThis.localStorage = prevLocalStorage;
    globalThis.sessionStorage = prevSessionStorage;
  }
});
