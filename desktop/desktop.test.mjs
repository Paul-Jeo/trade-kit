import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {EventEmitter, once} from 'node:events';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {isArrayBuffer} from 'node:util/types';
import {runInNewContext} from 'node:vm';
import {createWorkspaceMutationBus} from '../src/shared/mutation-events.ts';
import {
  allowedMetaRequest, allowedPlatformRequest, allowedWhatsAppRequest, allowedZaloRequest, botDirectory, botPartitionKey, botPath,
  guardPage, guardSession, isAllowedMetaLoginPopupUrl, isMetaInPlaceUrl, isMetaMainFrameUrl, isMetaRememberableUrl,
  isTrustedTradeKitFrame, META_DARK_CSS, metaEntryUrl, metaLoginPopupPrefix, metaOrigin, memberNamespace, partitionForSlot, scopedPartitionForSlot,
  registerHandlers, securePreferences, verifyPinnedCertificate, waOrigin, zaloLoginOrigin, zaloOrigin,
} from './boundaries.mjs';
import {BotScheduler} from './bot-scheduler.mjs';
import {BotAccount, botEnvironment, readCodexAuthIdentity} from './bot-accounts.mjs';
import {BotMcpStore, discoverHostMcpRaw} from './bot-mcp.mjs';
import {processTree, executeContained} from './bot-process-tree.mjs';
import {cleanBotRuns, CodexRunner} from './bot-runner.mjs';
import {loadConfig} from './config.mjs';
import {chatClient, LocalQueue, mediaHash} from './local-queue.mjs';
import {cachedBubbleEntries, classifyObservation, DraftTranslateController, findThread, resolveDraftDebounceMs, resolveDraftTargetLang, start, syncSnapshot, translateActive} from './main.mjs';
import {fillActiveComposer, readWhatsApp, runWhatsApp} from './wa-adapter.mjs';
import {runMeta} from './meta-adapter.mjs';
import {runZalo} from './zalo-adapter.mjs';

const origin = 'https://trade.test';
const waJid = '123456@c.us';
const peerJid = '654321@c.us';
const owner = {origin, workspaceId: 'local', memberId: 'member-a'};
const ownerDir = memberNamespace(owner);
const signedIn = {user: {id: owner.memberId, role: 'member'}};
const account = {id: 'account-1', waJid, status: 'active', memberId: owner.memberId};
const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');
function temp(t, close) {
  const dir = mkdtempSync(join(tmpdir(), 'trade-desktop-'));
  t.after(() => {
    close?.();
    try { rmSync(dir, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}); } catch { /* ignore transient Windows handle */ }
  });
  return dir;
}

test('config precedence and TLS restrictions', t => {
  const dir = temp(t);
  const env = {LOCALAPPDATA: dir, APPDATA: dir, HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir};
  const defaults = loadConfig([], env);
  assert.equal(defaults.standalone, true);
  assert.equal(defaults.tradeKitOrigin, null);
  assert.equal(defaults.autoTranslate, true);
  assert.equal(defaults.waZoom, 0.85);
  assert.deepEqual(defaults.prewarmPlatforms, []);
  assert.equal(defaults.backgroundProbe, false);
  assert.deepEqual(loadConfig(['--prewarm-platforms=meta,zalo'], env).prewarmPlatforms, ['meta', 'zalo']);
  assert.throws(() => loadConfig(['--meta-observe-ms=Infinity'], env));
  assert.equal(defaults.sendTranslate, true);
  mkdirSync(join(dir, 'TradeKitDesktop'));
  writeFileSync(join(dir, 'TradeKitDesktop', 'config.json'), '\uFEFF' + JSON.stringify({
    serverUrl: origin, autoTranslate: false, waZoom: 0.8, sendTranslate: false,
  }));
  assert.equal(loadConfig([], env).waZoom, 0.8);
  assert.equal(loadConfig([], env).sendTranslate, false);
  env.TRADEKIT_WA_ZOOM = '0.90';
  assert.equal(loadConfig([], env).waZoom, 0.9);
  assert.equal(loadConfig(['--wa-zoom=1.00'], env).waZoom, 1);
  assert.equal(loadConfig(['--send-translate=0'], env).sendTranslate, false);
  assert.throws(() => loadConfig(['--send-translate=maybe'], env));
  for (const bad of ['', '0.69', '1.21', 'Infinity', 'NaN', '1e0', '1px', '0x1', ' 1']) {
    assert.throws(() => loadConfig(['--wa-zoom', bad], env), /请检查 WhatsApp 缩放比例/);
  }
  assert.equal(loadConfig([], env).tradeKitOrigin, origin);
  env.TRADEKIT_SERVER_URL = 'https://preview.test:8443';
  assert.equal(loadConfig([], env).tradeKitHost, 'preview.test');
  const config = loadConfig(['--server-url=https://stage.test/chat', '--wa-proxy-bypass-trade-kit', 'false'], env);
  assert.equal(config.tradeKitOrigin, 'https://stage.test');
  assert.equal(config.waProxyBypassTradeKit, false);
  assert.equal(config.autoTranslate, false);
  for (const url of ['file:///path', 'http://external.test', 'https://user@server.test']) {
    assert.throws(() => loadConfig(['--server-url', url], env));
  }
  assert.throws(() => loadConfig(['--pinned-cert-sha256=ab'], env));
});

test('only an exact configured host and matching complete SHA-256 may override system trust', () => {
  const pin = {hostname: 'trade.test', pinnedHost: 'trade.test', pinnedSha256: 'ab'.repeat(32),
    certificate: {fingerprint: 'AB:'.repeat(31) + 'AB'}};
  assert.equal(verifyPinnedCertificate(pin), 0);
  for (const changed of [{hostname: 'x.trade.test'}, {hostname: 'trade.test.evil'}, {pinnedSha256: ''},
    {pinnedSha256: undefined}, {pinnedSha256: 'ac'.repeat(32)}, {certificate: {fingerprint: 'ab'.repeat(20)}},
    {certificate: {...pin.certificate, data: 'malformed'}}]) {
    assert.equal(verifyPinnedCertificate({...pin, ...changed}), -3);
  }
  assert.doesNotMatch(['main.mjs', 'config.mjs', 'boundaries.mjs'].map(source).join(''),
    /ignore-certificate-errors|NODE_TLS_REJECT_UNAUTHORIZED|certificate-error['"]/);
});

test('security preferences, partition isolation, permissions, request and navigation boundaries', async () => {
  assert.equal(partitionForSlot('primary'), 'persist:wa-primary');
  assert.throws(() => partitionForSlot('../tradekit'));
  assert.throws(() => partitionForSlot('primary/other'));
  for (const [key, value] of Object.entries({sandbox: true, contextIsolation: true, nodeIntegration: false,
    nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webSecurity: true, webviewTag: false,
    allowRunningInsecureContent: false})) assert.equal(securePreferences[key], value);
  const main = source('main.mjs');
  assert.match(main, /session.fromPartition\('persist:tradekit'\)/);
  assert.match(main, /const partition = scopedPartitionForSlot\(owner, slot, platform\)/);
  assert.match(main, /session.fromPartition\(partition\)/);
  assert.doesNotMatch(main, /session.fromPartition\(partitionForSlot\(/);
  assert.match(main, /webPreferences: \{\.\.\.securePreferences, session: tradeKitSession, preload:/);
  assert.match(main, /webPreferences: \{\.\.\.chatViewPreferences, session: ses\}/);
  assert.doesNotMatch(main + source('wa-adapter.mjs') + source('preload.cjs'),
    /\bfetch\s*\(|ignore-certificate-errors|NODE_TLS_REJECT_UNAUTHORIZED/);
  const handlers = {};
  const ses = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: fn => handlers.request = fn, setPermissionCheckHandler: fn => handlers.check = fn,
    setDevicePermissionHandler: fn => handlers.device = fn, setDisplayMediaRequestHandler: fn => handlers.display = fn,
    setCertificateVerifyProc: fn => handlers.cert = fn, setProxy: opts => handlers.proxy = opts,
    webRequest: {onBeforeRequest: fn => handlers.filter = fn},
  });
  await guardSession(ses, {tradeKitOrigin: origin, waProxyBypassTradeKit: true});
  assert.equal(handlers.proxy.mode, 'direct');
  assert.equal(handlers.check(), false);
  assert.equal(handlers.device(), false);
  handlers.request(null, 'camera', value => assert.equal(value, false));
  handlers.display(null, value => assert.deepEqual(value, {}));
  handlers.filter({resourceType: 'mainFrame', url: waOrigin}, value => assert.equal(value.cancel, true));
  const page = Object.assign(new EventEmitter(), {session: ses, getURL: () => origin,
    setWindowOpenHandler: fn => handlers.popup = fn});
  guardPage(page, origin, () => true);
  assert.deepEqual(handlers.popup(), {action: 'deny'});
  let prevented = 0;
  const event = {url: waOrigin, preventDefault: () => prevented++};
  page.emit('will-navigate', event);
  page.emit('will-redirect', event);
  page.emit('will-navigate', {...event, url: origin + '/chat'});
  let dialogs = 0;
  const item = {getURLChain: () => [origin, waOrigin], setSaveDialogOptions: () => dialogs++};
  ses.emit('will-download', event, item, page);
  ses.emit('will-download', event, {...item, getURLChain: () => [origin + '/file']}, page);
  assert.equal(prevented, 3);
  assert.equal(dialogs, 1);
  for (const url of [waOrigin, 'https://mmg.whatsapp.net/file', 'wss://web.whatsapp.com/ws', 'blob:' + waOrigin + '/id']) {
    assert.ok(allowedWhatsAppRequest({url}));
  }
  for (const url of ['https://whatsapp.com.bad', 'https://evilwhatsapp.net', origin, 'file:///a',
    'https://user@web.whatsapp.com', 'https://web.whatsapp.com:8080', 'blob:' + origin + '/id']) {
    assert.equal(allowedWhatsAppRequest({url}), false);
  }
  assert.equal(allowedWhatsAppRequest({url: 'https://mmg.whatsapp.net/', resourceType: 'mainFrame'}), false);
});

test('workbench request guards invalidate synchronously and ignore a previous login’s 401', async () => {
  let generation = 0;
  const changed = [], hooks = {};
  const ses = {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {}, setProxy() {},
    webRequest: {
      onBeforeRequest: fn => hooks.before = fn,
      onHeadersReceived: fn => hooks.headers = fn,
      onErrorOccurred: fn => hooks.error = fn,
    },
  };
  await guardSession(ses, {tradeKitOrigin: origin, sessionGeneration: () => generation,
    onSessionChange: () => generation++, onAccountChange: id => changed.push(id)});
  const request = {url: origin + '/api/state', method: 'GET', id: 1, webContentsId: 4};
  const before = req => hooks.before(req, result => assert.equal(result.cancel, false));
  const headers = req => hooks.headers(req, result => assert.deepEqual(result, {}));
  before(request);
  before({...request, id: 2, method: 'POST', url: origin + '/api/logout'});
  assert.equal(generation, 1);
  headers({...request, statusCode: 401});
  assert.equal(generation, 1);
  before(request);
  headers({...request, statusCode: 401});
  assert.equal(generation, 2);
  const update = {...request, id: 3, method: 'POST', url: origin + '/api/chat/accounts/account-a/status'};
  before(update);
  headers({...update, statusCode: 200});
  assert.deepEqual(changed, ['account-a']);
  before(request);
  hooks.error(request);
  headers({...request, statusCode: 401});
  assert.equal(generation, 2);
  before({...request, id: 4, method: 'POST', url: origin + '/api/register'});
  assert.equal(generation, 3);
});

test('preload exposes exactly the bridge, never forwards events and every invocation checks the main frame', async () => {
  const handlers = {};
  const frame = {url: origin + '/chat'};
  const shell = {mainFrame: frame, isDestroyed: () => false};
  const event = {sender: shell, senderFrame: frame};
  const names = ['setWindowTheme', 'getAppInfo', 'openBrowserSpace', 'getDesktopPrefs', 'saveDesktopPrefs', 'syncSlotMetadata', 'setWhatsAppLayout', 'getStatus', 'refreshSync', 'switchPlatform', 'switchSlot', 'addSlot', 'removeSlot', 'resetSlot', 'reloadSlot', 'fillComposer', 'setAutoTranslate',
    'setWhatsAppZoom', 'setSendTranslateConfig', 'navigateHistory'];
  registerHandlers({handle: (key, fn) => handlers[key] = fn}, shell, origin,
    Object.fromEntries(names.map(name => [name, () => name])));
  let bridge;
  const ipcRenderer = Object.assign(new EventEmitter(), {invoke: key => handlers[key](event)});
  const contextBridge = {exposeInMainWorld(key, value) { assert.equal(key, 'tradeKitDesktop'); bridge = value; }};
  runInNewContext(source('preload.cjs'), {process: {isMainFrame: false}, require: () => ({ipcRenderer, contextBridge})});
  assert.equal(bridge, undefined);
  runInNewContext(source('preload.cjs'), {process: {isMainFrame: true}, require: () => ({ipcRenderer, contextBridge})});
  assert.deepEqual(Object.keys(bridge), ['platform', ...names, 'onStatus', 'onActiveChat', 'onSyncNotice', 'onTrayNavigateSlot', 'bot']);
  const botMethods = ['getStatus', 'checkCli', 'setDefaultEffort', 'startSmokeTest', 'cancelRun', 'revokeDevice',
    'bindServerDevice', 'savePolicyWithDevice', 'saveGrantsWithDevice', 'saveTakeoverWithDevice', 'triggerOwnRun', 'getSchedulerStatus', 'setSchedulerPaused',
    'getProviderAccounts', 'refreshProviderAccounts', 'setAutoSwitchEnabled', 'selectProviderAccount',
    'reorderProviderAccounts', 'togglePauseProviderAccount', 'startProviderCliLogin', 'cancelProviderCliLogin', 'installProviderCli',
    'saveProviderApiAccount', 'removeProviderAccount', 'renameProviderAccount', 'updateProviderConfig',
    'pickChatAttachments', 'readChatAttachments', 'getPathForFile',
    'getCodexAccounts', 'refreshCodexAccounts', 'startCodexLogin', 'cancelCodexLogin', 'logoutCodexAccount',
    'selectCodexAccountMode', 'openExternalUrl',
    'listMcpServers', 'scanHostMcpServers', 'saveMcpServer', 'deleteMcpServer', 'toggleMcpServer', 'importHostMcpServer',
    'reconnectCore', 'startBotChatTurn', 'cancelBotChatTurn', 'runChatSuggest', 'cancelChatSuggest', 'listBotSkills', 'scanHostSkills', 'getBotHome', 'syncBotHome',
    'openBotWorkspace', 'pickBotWorkspace', 'importBotHomeDocument', 'getBotCapabilities', 'runBotTidyUpNow',
    'sendReplyDraftNow', 'getAutoSendStatus', 'setAutoSendPaused'];
  assert.equal(bridge.bot.getPathForFile({}), '');
  assert.deepEqual(Object.keys(bridge.bot), [...botMethods, 'onStatus', 'onSchedulerStatus', 'onProgress', 'onProviderAccounts',
    'onProviderCliInstallProgress', 'onCodexAccounts', 'onBotChatEvent', 'onWorkspaceMutated', 'onBotNotificationClick']);
  for (const method of botMethods) {
    if (method === 'getPathForFile') continue;
    const name = 'bot' + method[0].toUpperCase() + method.slice(1);
    registerHandlers({handle: (key, fn) => handlers[key] = fn}, shell, origin, {[name]: () => name});
    if (method === 'readChatAttachments') assert.equal((await bridge.bot[method](['unknown'])).ok, false);
    else assert.equal(await bridge.bot[method](), name);
    assert.throws(() => handlers['tk:' + name]({...event, senderFrame: {...frame}}));
  }
  assert.ok(isTrustedTradeKitFrame(frame.url, origin));
  for (const name of names) {
    const call = handlers['tk:' + name];
    assert.equal(await bridge[name](), name);
    for (const url of ['file:///path', waOrigin, origin + '.evil', 'blob:' + origin + '/x', 'http://trade.test']) {
      frame.url = url;
      assert.throws(() => call(event));
    }
    frame.url = origin;
    assert.throws(() => call({...event, sender: {}}));
    assert.throws(() => call({...event, senderFrame: {...frame}}));
    assert.throws(() => call({...event, senderFrame: null}));
  }
  const calls = [];
  const off = bridge.onStatus((...args) => calls.push(args));
  ipcRenderer.emit('tk:status', {sender: 'private'}, 'first');
  off();
  ipcRenderer.emit('tk:status', {}, 'second');
  assert.deepEqual(calls, [['first']]);
  for (const [listen, channel] of [
    ['onStatus', 'tk:botStatus'],
    ['onProgress', 'tk:botProgress'],
    ['onSchedulerStatus', 'tk:botSchedulerStatus'],
    ['onProviderAccounts', 'tk:providerAccounts'],
    ['onCodexAccounts', 'tk:codexAccounts'],
    ['onBotChatEvent', 'tk:botChatEvent'],
    ['onWorkspaceMutated', 'tk:botWorkspaceMutated'],
    ['onBotNotificationClick', 'tk:botNotificationClick'],
  ]) {
    const received = [];
    const unsubscribe = bridge.bot[listen]((...args) => received.push(args));
    ipcRenderer.emit(channel, {sender: 'private'}, 'first');
    unsubscribe();
    ipcRenderer.emit(channel, {}, 'second');
    assert.deepEqual(received, [['first']]);
  }
  const resets = [], window = new EventTarget();
  const renderer = {invoke: async key => { resets.push(key); }};
  runInNewContext(source('preload.cjs'), {window, process: {isMainFrame: true}, require: () => ({ipcRenderer: renderer, contextBridge})});
  window.dispatchEvent(new Event('trade-kit-session-expired'));
  window.dispatchEvent(new Event('trade-kit-session-changed'));
  assert.deepEqual(resets, ['tk:resetSession', 'tk:resetSession']);
  assert.deepEqual(Object.keys(bridge), ['platform', ...names, 'onStatus', 'onActiveChat', 'onSyncNotice', 'onTrayNavigateSlot', 'bot']);
});

const message = {externalMsgId: 'M1', peerJid, dir: 'in', bodyText: 'hello', sentAt: '2026-01-01T00:00:00Z'};
const snapshot = {waJid, threads: [{peerJid}], messages: [message]};

test('only continuous foreground observations qualify, queued retries and history do not', async t => {
  const now = Date.now();
  const previous = {at: now - 1000, waJid, visible: true};
  assert.equal(classifyObservation(null, snapshot, true, now), 'history');
  assert.equal(classifyObservation(previous, snapshot, false, now), 'history');
  assert.equal(classifyObservation(previous, {...snapshot, pageId: 'new'}, true, now), 'history');
  assert.equal(classifyObservation(previous, snapshot, true, now + 60000), 'reconcile');
  assert.equal(classifyObservation(previous, snapshot, true, now), 'realtime');
  const root = temp(t);
  const queue = new LocalQueue(root, origin, 'primary', waJid);
  queue.enqueue({...snapshot, syncSource: 'realtime', realtimeSince: now, messages: [
    {...message, sentAt: new Date(now - 5000).toISOString()},
    {...message, externalMsgId: 'new', sentAt: new Date(now).toISOString()},
  ]});
  await assert.rejects(queue.replay(account, async (_, payload) => {
    assert.equal(payload.syncSource, 'realtime');
    assert.equal(payload.messages[0].syncSource, 'history');
    assert.equal(payload.messages[1].syncSource, undefined);
    throw new Error('offline');
  }), /offline/);
  queue.enqueue({...snapshot, messages: [], syncSource: 'reconcile'});
  const sources = [];
  await queue.replay(account, async (_, payload) => {
    sources.push(payload.syncSource);
    return {mediaIds: []};
  });
  assert.deepEqual(sources, ['history', 'reconcile']);
  queue.enqueue({...snapshot, messages: [{...message, externalMsgId: 'unsent'}], syncSource: 'realtime'});
  queue.close();
  const reopened = new LocalQueue(root, origin, 'primary', waJid);
  try {
    await reopened.replay(account, async (_, payload) => {
      assert.equal(payload.syncSource, 'history');
      return {mediaIds: []};
    });
    assert.equal(reopened.counts().pendingQueue, 0);
  } finally {
    reopened.close();
  }
});

test('member partitions and SQLite queues never reuse old, cross-workspace or cross-server data', t => {
  const root = temp(t);
  const expected = createHash('sha256').update(JSON.stringify([origin, 'local', owner.memberId])).digest('hex').slice(0, 32);
  assert.equal(ownerDir, expected);
  assert.throws(() => scopedPartitionForSlot({...owner, memberId: ''}, 'primary'));
  assert.throws(() => scopedPartitionForSlot(owner, '../primary'));
  assert.throws(() => scopedPartitionForSlot(owner, 'primary', 'other'));
  const old = new LocalQueue(root, origin, 'primary', waJid);
  old.enqueue(snapshot);
  old.close();
  const a = new LocalQueue(root, owner, 'primary', waJid);
  a.enqueue(snapshot);
  a.putTranslation(message, {translatedText: 'private A'});
  a.close();
  assert.equal(a.db.isOpen, false);
  const dirs = new Set([old.dir, a.dir]);
  const partitions = new Set([partitionForSlot('primary'), scopedPartitionForSlot(owner, 'primary')]);
  for (const [scope, platform] of [
    [{...owner, memberId: 'member-b'}, 'whatsapp'],
    [{...owner, origin: 'https://production.test'}, 'whatsapp'],
    [{...owner, workspaceId: 'second'}, 'whatsapp'],
    [owner, 'meta'], [owner, 'zalo'],
  ]) {
    const partition = scopedPartitionForSlot(scope, 'primary', platform);
    assert.equal(partitions.has(partition), false);
    partitions.add(partition);
    const b = new LocalQueue(root, scope, 'primary', waJid, platform);
    try {
      assert.equal(dirs.has(b.dir), false);
      dirs.add(b.dir);
      assert.equal(b.counts().pendingQueue, 0);
      assert.equal(b.getTranslation(message), null);
    } finally { b.close(); }
  }
  const restored = new LocalQueue(root, owner, 'primary', waJid);
  assert.equal(restored.counts().pendingQueue, 1);
  assert.equal(restored.getTranslation(message).translatedText, 'private A');
  restored.close();
});

test('pending and disabled registration block sync, failed login does not buffer another member’s data', async t => {
  const root = temp(t, () => queue.close());
  const queue = new LocalQueue(root, origin, 'primary', waJid);
  for (const status of ['pending', 'disabled']) {
    const paths = [];
    const request = async path => { paths.push(path); return {account: {...account, status}}; };
    await syncSnapshot(snapshot, queue, request, assert.fail, result => assert.equal(result, status));
    assert.deepEqual(paths, ['accounts/register']);
  }
  await assert.rejects(syncSnapshot(snapshot, queue, async () => {
    throw Object.assign(new Error('login'), {status: 401});
  }, assert.fail, assert.fail));
  assert.equal(queue.counts().pendingQueue, 0);
  await assert.rejects(queue.replay({...account, waJid: 'wrong'}, assert.fail));
  await syncSnapshot(snapshot, queue, async path => path === 'sync' ? {mediaIds: []} : {account}, assert.fail,
    status => assert.equal(status, 'active'));
  assert.equal(queue.counts().pendingQueue, 0);
});

test('an active registration for a different workbench member cannot write local data', async t => {
  const root = temp(t, () => queue.close());
  const queue = new LocalQueue(root, owner, 'primary', waJid);
  const other = {...account, memberId: 'member-b'};
  await assert.rejects(syncSnapshot(snapshot, queue, async () => ({account: other}), assert.fail, () => {}), /不匹配/);
  assert.equal(queue.counts().pendingQueue, 0);
  await assert.rejects(queue.replay(other, assert.fail), /未启用/);
});

test('503, restart, FIFO, retry upload and same-account reuse preserve bytes and attachment positions', async t => {
  const root = temp(t, () => { server.close(); queue.close(); });
  const bytes = Buffer.from([0, 128, 255, 42]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let down = true;
  let failedUpload = false;
  let uploaded = false;
  const log = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const data = req.method === 'PUT' ? body : JSON.parse(body);
    log.push({method: req.method, url: req.url, headers: req.headers, data});
    const reply = (result, code = 200) => { res.writeHead(code); res.end(JSON.stringify(result)); };
    if (req.url.endsWith('/sync')) {
      if (down) return reply({error: 'offline'}, 503);
      return reply({mediaIds: data.messages[0].externalMsgId === 'M1' ? ['large', 'media1'] : ['media2']});
    }
    if (req.url.endsWith('/check')) return reply({exists: uploaded});
    if (req.method === 'PUT') {
      if (!failedUpload) { failedUpload = true; return reply({}, 503); }
      uploaded = true;
    }
    reply({media: {id: req.url.split('/')[4], status: 'uploaded', sha256}});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port;
  const request = chatClient({fetch(url, options) {
    assert.equal(options.credentials, 'include');
    assert.equal(options.redirect, 'error');
    return fetch(url, options);
  }}, local, new AbortController().signal);
  let queue = new LocalQueue(root, local, 'primary', waJid);
  const media = {filename: '../../a.bin', sizeBytes: bytes.length};
  const one = {...snapshot, messages: [{...message, media: [{...media, status: 'too_large'}, media]}]};
  const two = {...snapshot, messages: [{...message, externalMsgId: 'M2', media: [media]}]};
  queue.enqueue(one);
  await assert.rejects(queue.replay(account, request), /offline/);
  queue.enqueue(two);
  queue.enqueue(one);
  assert.equal(queue.counts().pendingQueue, 2);
  await queue.cacheMedia(async src => {
    assert.equal(src.waJid, waJid);
    return bytes;
  });
  assert.equal(queue.counts().pendingMedia, 2);
  queue.close();
  queue = new LocalQueue(root, local, 'primary', waJid);
  down = false;
  await assert.rejects(queue.replay(account, request), /503/);
  assert.equal(queue.counts().pendingQueue, 0);
  assert.equal(queue.counts().pendingMedia, 2);
  await queue.replay(account, request);
  queue.enqueue(two);
  await queue.replay(account, request);
  assert.deepEqual(log.slice(0, 3).map(r => r.data.messages[0].externalMsgId), ['M1', 'M1', 'M2']);
  assert.deepEqual(log.map(r => [r.method, r.url.slice(10)]), [
    ['POST', 'sync'], ['POST', 'sync'], ['POST', 'sync'], ['POST', 'media/check'], ['PUT', 'media/media1'],
    ['POST', 'media/check'], ['PUT', 'media/media1'], ['POST', 'media/check'], ['POST', 'media/media2/reuse'],
  ]);
  for (const row of log.filter(r => r.url.endsWith('/check'))) assert.deepEqual(row.data, {waAccountId: account.id, sha256});
  assert.deepEqual(log.at(-1).data, {reuseExisting: true, sha256});
  assert.equal(log[6].headers['content-type'], 'application/octet-stream');
  assert.equal(log[6].headers['x-media-sha256'], sha256);
  assert.deepEqual(log[6].data, bytes);
  assert.deepEqual({...queue.counts()}, {pendingQueue: 0, pendingMedia: 0});
  assert.equal(readdirSync(queue.dir).some(file => file.endsWith('.bin')), false);
});

test('offline registration cannot buffer unverified snapshots, verified sync retries unavailable media', async t => {
  const root = temp(t, () => { queue.close(); other.close(); });
  const queue = new LocalQueue(root, origin, 'primary', waJid);
  const other = new LocalQueue(root, origin, 'primary', 'other');
  const input = {...snapshot, messages: [{...message, media: [{filename: 'image.jpg', sizeBytes: 4}]}]};
  await assert.rejects(syncSnapshot(input, queue, async () => { throw new Error('offline'); }, async () => null, assert.fail));
  assert.deepEqual({...queue.counts()}, {pendingQueue: 0, pendingMedia: 0});
  await assert.rejects(syncSnapshot(input, queue, async () => {
    throw Object.assign(new Error('unavailable'), {status: 503});
  }, assert.fail, assert.fail));
  assert.deepEqual({...queue.counts()}, {pendingQueue: 0, pendingMedia: 0});
  await assert.rejects(syncSnapshot(input, queue, async path => {
    if (path === 'accounts/register') return {account};
    throw new Error('offline');
  }, async () => null, () => {}));
  assert.deepEqual({...queue.counts()}, {pendingQueue: 1, pendingMedia: 1});
  assert.equal(other.counts().pendingQueue, 0);
  await assert.rejects(queue.replay(account, async () => ({mediaIds: []})), /附件数量/);
  assert.equal(queue.counts().pendingQueue, 1);
  const paths = [];
  await assert.rejects(syncSnapshot(input, queue, async path => {
    paths.push(path);
    return {account, mediaIds: ['image'], exists: false};
  }, async () => Buffer.from('data'), () => {}), /未确认/);
  assert.deepEqual(paths, ['accounts/register', 'sync', 'media/check', 'media/image']);
  assert.equal(queue.counts().pendingMedia, 1);
  assert.ok(readdirSync(queue.dir).some(file => file.endsWith('.bin')));
  queue.enqueue({...snapshot, messages: [{...message, bodyText: 'edited'}]});
  assert.equal(queue.counts().pendingQueue, 1);
});

test('inbound translation matches the active thread and message body, and reuses cached Chinese', async () => {
  const paths = [];
  const stored = {threadId: 'thread', direction: 'in', id: 'id1', externalMsgId: 'M1', bodyText: 'hello'};
  const request = async (path, body) => {
    paths.push([path, body]);
    if (path === 'translate') return {translatedText: '你好'};
    return {messages: [stored, {...stored, id: 'id2', externalMsgId: 'M2', translatedLang: 'zh', translatedText: '缓存'},
      {...stored, direction: 'out'}, {...stored, threadId: 'other'}, {...stored, deletedAt: 'today'},
      {...stored, bodyText: 'edited'}]};
  };
  const messages = [message, {...message, externalMsgId: 'M2'}];
  const result = await translateActive(request, {threadId: 'thread', peerJid}, {messages}, () => true);
  assert.equal(result.length, 2);
  assert.equal(result[0].text, '缓存');
  assert.equal(result[1].dataId, 'false_' + peerJid + '_M1');
  assert.deepEqual(paths.slice(1), [['translate', {messageId: 'id1', mode: 'message', targetLang: 'zh', trigger: 'auto'}]]);
  assert.deepEqual(await translateActive(assert.fail, {peerJid}, {messages: [{...message, bodyText: '中文'}]}, () => true), []);
});

function pageFixture() {
  const msg = {id: {remote: peerJid, id: 'M1', fromMe: false}, type: 'chat', body: 'hello', t: 1700000000};
  const chat = {id: peerJid, msgs: {_models: [msg]}};
  const chats = {_models: [chat], getActive: () => chat};
  const modules = {WAWebUserPrefsMeUser: {getMaybeMePnUser: () => waJid},
    WAWebChatCollection: {ChatCollection: chats}, WAWebMsgCollection: {MsgCollection: {}}};
  const events = [];
  const box = {textContent: '', focus: () => events.push('focus'), dispatchEvent: e => events.push(e.type)};
  let el;
  const bubble = {getAttribute: () => 'false_' + peerJid + '_M1', querySelector: () => el,
    appendChild: child => { assert.equal(el, undefined); el = child; }};
  const document = {
    querySelector: selector => selector === '#pane-side' ? {} : selector.includes('footer') ? box : null,
    querySelectorAll: () => [bubble],
    createElement: tag => { assert.equal(tag, 'div'); return {style: {}}; },
  };
  const context = {location: {origin: waOrigin}, window: {require: name => modules[name]}, document, Blob,
    InputEvent: class { constructor(type) { this.type = type; } }};
  const page = {isDestroyed: () => false, isLoadingMainFrame: () => false,
    mainFrame: {url: waOrigin, executeJavaScript: script => runInNewContext(script, context)}};
  return {page, msg, chat, box, events, element: () => el};
}

test('isolated page adapter reads only direct recent messages and bounded media from the expected owner', async () => {
  const {page, msg, chat} = pageFixture();
  const media = {...msg, id: {...msg.id, id: 'M2', fromMe: true}, type: 'image', caption: 'pic', size: 3, ack: 2,
    mediaData: {mediaBlob: new Blob(['abc'])}};
  chat.msgs._models.push(media, {...msg, id: {...msg.id, id: 'M3'}, isViewOnce: true});
  const state = await runWhatsApp(page, 'read');
  assert.equal(state.waJid, waJid);
  assert.equal(state.activeChat.peerJid, peerJid);
  assert.equal(state.messages.length, 2);
  assert.equal(state.messages[1].ack, 2);
  assert.equal(state.messages[1].dir, 'out');
  assert.equal(state.messages[1].bodyText, 'pic');
  const src = {waJid, peerJid, dir: 'out', externalMsgId: 'M2'};
  const buffer = await runWhatsApp(page, 'media', src);
  assert.ok(isArrayBuffer(buffer));
  assert.equal(Buffer.from(buffer).toString(), 'abc');
  assert.equal(await runWhatsApp(page, 'media', {...src, waJid: 'other'}), null);
  media.size = 50 * 1024 * 1024 + 1;
  assert.equal(await runWhatsApp(page, 'media', src), null);
  assert.equal((await runWhatsApp(page, 'read')).messages[1].media[0].status, 'too_large');
  chat.id = '123@g.us';
  assert.equal((await runWhatsApp(page, 'read')).messages.length, 0);
  page.mainFrame.url = origin;
  await assert.rejects(runWhatsApp(page, 'read'));
  assert.doesNotMatch(String(readWhatsApp), /tradeKitDesktop|cookies|session\.fetch/);
});

test('translation injection is text-only and composer preserves drafts, verifies peer and never sends', async () => {
  const {page, element, box, events} = pageFixture();
  assert.doesNotMatch(source('wa-adapter.mjs'), /innerHTML|outerHTML|insertAdjacentHTML|KeyboardEvent|sendTextMsg|tradeKitDesktop|tradeKitSession|\/api\/chat/);
  assert.doesNotMatch(String(fillActiveComposer), /\.click\(|KeyboardEvent|sendTextMsg|Enter/);
  const text = '<img src=x onerror=alert(1)>';
  const entry = {dataId: 'false_' + peerJid + '_M1', text};
  await runWhatsApp(page, 'render', {waJid, peerJid, args: [[entry]]});
  assert.equal(element().className, 'tk-inline-tr');
  assert.equal(element().textContent, text);
  await runWhatsApp(page, 'render', {args: [[], false]});
  assert.equal(element().hidden, true);
  await runWhatsApp(page, 'render', {waJid, peerJid, args: [[{...entry, text: '中文'}]]});
  assert.equal(element().textContent, '中文');
  assert.equal(element().hidden, false);
  assert.equal((await runWhatsApp(page, 'fill', {waJid, peerJid: 'other', args: [text]})).ok, false);
  assert.equal(box.textContent, '');
  assert.equal((await runWhatsApp(page, 'fill', {waJid, peerJid, args: [text]})).ok, true);
  assert.equal((await runWhatsApp(page, 'fill', {waJid, peerJid, args: ['replace']})).ok, false);
  assert.equal((await runWhatsApp(page, 'verifyFill', {waJid, peerJid, args: ['different']})).ok, false);
  assert.equal(box.textContent, text);
  assert.deepEqual(events, ['focus', 'input']);
});

test('inline translation matches bare WhatsApp 2026 data-id / conv-msg testid, skips quoted span and outbound bubbles', async () => {
  const msg = {id: {remote: '85139254194298@lid', id: 'AC0088_M1', fromMe: false}, type: 'chat', body: 'Hi Paul', t: 1700000000};
  const chat = {id: '85139254194298@lid', msgs: {_models: [msg]}};
  const modules = {
    WAWebUserPrefsMeUser: {getMaybeMePnUser: () => waJid},
    WAWebChatCollection: {ChatCollection: {_models: [chat], getActive: () => chat}},
    WAWebMsgCollection: {MsgCollection: {}},
  };
  const inserted = [];
  const quoteSpan = {textContent: 'Quoted text'};
  const quoteBox = {contains: node => node === quoteSpan};
  const bodySpan = {textContent: 'Hi Paul', insertAdjacentElement(pos, node) { inserted.push({pos, node}); }};
  const inboundBubble = {
    attrs: {'data-id': 'AC0088_M1'},
    getAttribute(name) { return this.attrs[name] ?? null; },
    querySelector: sel => sel === '[data-testid="quoted-message"]' ? quoteBox : null,
    querySelectorAll: sel => sel === '.tk-inline-tr' ? inserted.map(i => i.node)
      : sel === 'span[data-testid="selectable-text"]' ? [quoteSpan, bodySpan] : [],
    appendChild: () => assert.fail('should attach next to body text node'),
  };
  const duplicateTestIdNode = {
    attrs: {'data-testid': 'conv-msg-AC0088_M1'},
    getAttribute(name) { return this.attrs[name] ?? null; },
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: () => assert.fail('should not duplicate on conv-msg child'),
  };
  let outboundAppended = false;
  const outboundBubble = {
    attrs: {'data-id': 'true_85139254194298@lid_AC0088_M1'},
    getAttribute(name) { return this.attrs[name] ?? null; },
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: () => { outboundAppended = true; },
  };
  const composeBox = {
    textContent: '',
    matches: sel => sel === '[contenteditable="true"]',
    getBoundingClientRect: () => ({width: 320, height: 24}),
    focus() {},
    dispatchEvent() {},
  };
  const document = {
    body: {classList: {contains: () => false}},
    querySelector: sel => sel === '#pane-side' ? {}
      : sel === '#main [data-testid="conversation-compose-box-input"]' ? composeBox : null,
    querySelectorAll: sel => sel === '#main .tk-inline-tr' ? inserted.map(i => i.node)
      : [inboundBubble, duplicateTestIdNode, outboundBubble],
    createElement: tag => { assert.equal(tag, 'div'); return {style: {}}; },
  };
  const context = {
    location: {origin: waOrigin},
    window: {require: name => modules[name]},
    document,
    Blob,
    InputEvent: class { constructor(type) { this.type = type; } },
  };
  const page = {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    mainFrame: {url: waOrigin, executeJavaScript: script => runInNewContext(script, context)},
  };
  const entry = {
    dataId: 'false_85139254194298@lid_AC0088_M1',
    externalMsgId: 'AC0088_M1',
    text: '你好，Paul',
  };
  await runWhatsApp(page, 'render', {waJid, peerJid: '85139254194298@lid', args: [[entry]]});
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].pos, 'afterend');
  assert.equal(inserted[0].node.textContent, '你好，Paul');
  assert.equal(inserted[0].node.hidden, false);
  assert.equal(outboundAppended, false);
  await runWhatsApp(page, 'render', {args: [[], false]});
  assert.equal(inserted[0].node.hidden, true);
  const fillRes = await runWhatsApp(page, 'fill', {waJid, peerJid: '85139254194298@lid', args: ['Hello!']});
  assert.equal(fillRes.ok, true);
  assert.equal(composeBox.textContent, 'Hello!');
});

test('SQLite translations survive restart, isolate identities, reject empty writes and prune oldest rows', t => {
  const root = temp(t, () => queue.close());
  let queue = new LocalQueue(root, origin, 'primary', waJid);
  queue.putTranslation(message, {translatedText: '旧'});
  queue.putTranslation(message, {translatedText: '新', sourceLang: 'en'});
  queue.putTranslation(message, {translatedText: ' '});
  queue.close();
  queue = new LocalQueue(root, origin, 'primary', waJid);
  assert.deepEqual(queue.getTranslation(message), {translatedText: '新', sourceLang: 'en'});
  for (const diff of [{bodyText: 'hi'}, {targetLang: 'vi'}, {peerJid: 'other'}, {externalMsgId: 'other'}]) {
    assert.equal(queue.getTranslation({...message, ...diff}), null);
  }
  for (const args of [[origin, 'second', waJid], [origin, 'primary', 'other'], ['other', 'primary', waJid]]) {
    const other = new LocalQueue(root, ...args);
    assert.equal(other.getTranslation(message), null);
    other.close();
  }
  queue.transaction(() => {
    for (let i = 0; i < 10000; i++) queue.putTranslation({...message, bodyText: String(i)}, {translatedText: '缓存'});
  });
  assert.equal(queue.db.prepare('SELECT count(*) AS n FROM translation_cache').get().n, 8001);
  assert.equal(queue.getTranslation(message), null);
  assert.equal(queue.getTranslation({...message, bodyText: '9999'}).translatedText, '缓存');
});

test('local hits skip the network, force bypasses both caches and four workers overlap', async t => {
  const root = temp(t, () => queue.close());
  const queue = new LocalQueue(root, origin, 'primary', waJid);
  const chat = {threadId: 'thread', peerJid};
  queue.putTranslation(message, {translatedText: '旧', sourceLang: 'vi'});
  const cached = cachedBubbleEntries(queue, peerJid, snapshot);
  assert.equal(cached[0].text, '旧');
  assert.deepEqual(await translateActive(assert.fail, chat, snapshot, () => true, {queue}), cached);
  assert.equal(chat.detectedLang, 'vi');
  const messages = Array.from({length: 12}, (_, i) => ({...message, externalMsgId: 'M' + (i + 1)}));
  const calls = [];
  let active = 0;
  let maxInFlight = 0;
  const request = async (path, body) => {
    if (path !== 'translate') return {messages: messages.map((msg, i) => ({
      ...msg, id: i, threadId: 'thread', direction: 'in',
      ...(i < 2 ? {translatedLang: 'zh', translatedText: '服务端'} : {}),
    }))};
    calls.push(body);
    maxInFlight = Math.max(maxInFlight, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return {translatedText: '新' + body.messageId, sourceLang: 'fr'};
  };
  const entries = await translateActive(request, chat, {messages}, () => true, {queue, forceMsgIds: new Set(['M1'])});
  assert.equal(maxInFlight, 4);
  assert.equal(entries.length, 10);
  assert.deepEqual(calls.map(c => c.messageId), [11, 10, 9, 8, 7, 6, 5, 4, 0]);
  assert.equal(calls.at(-1).force, true);
  assert.equal(queue.getTranslation(message).translatedText, '新0');
  assert.equal(queue.getTranslation(messages[1]).translatedText, '服务端');
  assert.equal(chat.detectedLang, 'fr');
});

test('draft debounce, urgency, cancellation, retry and target selection use separate requests', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const calls = [];
  const pushed = [];
  const drafts = new DraftTranslateController((path, body, signal) => new Promise(resolve => {
    calls.push({path, body, signal, resolve});
  }), payload => pushed.push(payload));
  const config = {enabled: true, targetLang: 'follow', tone: 'friendly'};
  const chat = {peerJid, threadId: 'thread', detectedLang: 'vi'};
  const input = {waJid, activeChat: chat, composerText: '你好'};
  assert.equal(resolveDraftTargetLang(config, 'zh'), 'en');
  assert.equal(resolveDraftTargetLang(config, 'unknown'), 'en');
  assert.equal(resolveDraftTargetLang({...config, targetLang: 'fr'}, 'vi'), 'fr');
  assert.equal(resolveDraftDebounceMs('你好'), 200);
  assert.equal(resolveDraftDebounceMs('我们周一寄样品。'), 200);
  assert.equal(resolveDraftDebounceMs('可以报价吗？'), 200);
  drafts.update({...input, composerText: '你'}, config, chat);
  t.mock.timers.tick(150);
  drafts.update(input, config, chat);
  t.mock.timers.tick(199);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  assert.equal(calls[0].path, 'translate');
  assert.equal(pushed.at(-1).status, 'loading');
  assert.deepEqual(calls[0].body, {mode: 'draft', text: '你好', targetLang: 'vi', includeBackTranslation: false,
    threadId: 'thread', tone: 'friendly'});
  drafts.update({...input, composerText: '下周一寄样品。'}, config, chat);
  assert.ok(calls[0].signal.aborted);
  t.mock.timers.tick(199);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  assert.equal(calls.length, 2);
  const next = {...input, composerText: '再见'};
  drafts.update(next, config, chat);
  assert.ok(calls[1].signal.aborted);
  calls[0].resolve({translatedText: 'stale'});
  calls[1].resolve({translatedText: 'stale2'});
  await Promise.resolve();
  assert.equal(pushed.length, 2);
  drafts.update(next, config, chat, true);
  drafts.update(next, config, chat, true);
  assert.equal(calls.length, 3);
  calls[2].resolve({translatedText: 'Bye', latencyMs: 900});
  await Promise.resolve();
  assert.equal(pushed.at(-1).latencyMs, 900);
  drafts.update(input, config, chat);
  drafts.update(next, config, chat);
  assert.equal(pushed.at(-1).translatedText, 'Bye');
  assert.equal(pushed.at(-1).latencyMs, 0);
  drafts.update({...next, retryNonce: 1}, config, chat);
  assert.equal(calls.length, 4);
  drafts.update({...next, retryNonce: 1, activeChat: {peerJid: 'other'}, composerText: '新的'}, config);
  assert.ok(calls[3].signal.aborted);
  drafts.cancel();
  t.mock.timers.tick(900);
  assert.equal(calls.length, 4);
});

test('draft cache evicts the least recently used entry after 200 texts and isolates tone and owner', async () => {
  const output = [];
  const drafts = new DraftTranslateController(async () => ({translatedText: 'OK', latencyMs: 3}), value => output.push(value));
  const config = {enabled: true, tone: 'standard', targetLang: 'en'};
  const input = {waJid, activeChat: {peerJid}};
  async function run(n, settings = config, owner = waJid) {
    drafts.update({...input, waJid: owner, composerText: '测试' + n}, settings, undefined, true);
    await Promise.resolve();
    return output.at(-1).latencyMs;
  }
  for (let n = 0; n < 200; n++) await run(n);
  assert.equal(await run(0), 0);
  await run(200);
  assert.equal(await run(0), 0);
  assert.equal(await run(1), 3);
  assert.equal(await run(0, {...config, tone: 'formal'}), 3);
  assert.equal(await run(0, config, 'other'), 3);
});

test('draft cache and in-flight lookups are scoped to the customer and resolved thread', async () => {
  const calls = [], output = [];
  const drafts = new DraftTranslateController(async (_, body) => {
    calls.push(body.threadId);
    return {translatedText: body.threadId || 'No context'};
  }, event => output.push(event));
  for (const [id, threadId] of [[peerJid, 'sample'], ['987654@c.us'], ['987654@c.us', 'container']]) {
    const chat = {peerJid: id, threadId};
    drafts.update({waJid, activeChat: chat, composerText: '已经准备好了'}, {enabled: true, targetLang: 'en'}, chat, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(output.at(-1).translatedText, threadId || 'No context');
  }
  assert.deepEqual(calls, ['sample', undefined, 'container']);
});

function liveFixture() {
  const listeners = {};
  const target = {owner: waJid, id: peerJid, sends: 0, now: 1000};
  const chats = Object.assign(new EventEmitter(), {getActive: () => target});
  const all = new EventEmitter();
  const modules = {
    WAWebChatCollection: {ChatCollection: chats}, WAWebMsgCollection: {MsgCollection: all},
    WAWebUserPrefsMeUser: {getMaybeMePnUser: () => target.owner},
  };
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.style = {};
      this.dataset = {};
      this.text = '';
      this.events = {};
    }
    set textContent(text) { this.text = text; this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    setAttribute(k, v) { this[k] = v; }
    getAttribute(k) { return this[k]; }
    appendChild(node) { node.parentNode = this; this.children.push(node); }
    addEventListener(k, fn) { this.events[k] = fn; }
    focus() { target.focus = this; }
    dispatchEvent(e) { listeners[e.type]({...e, type: e.type, target: this}); }
    click() { this.events.click({preventDefault() {}, stopPropagation() {}}); }
    remove() { this.parentNode.children = this.parentNode.children.filter(node => node !== this); }
    replaceWith(node) {
      node.parentNode = this.parentNode;
      this.parentNode.children[this.parentNode.children.indexOf(this)] = node;
    }
    find(fn) { return fn(this) ? this : this.children.map(child => child.find(fn)).find(Boolean); }
  }
  const main = new Element('main');
  const box = new Element('editable');
  const footer = new Element('footer');
  const bubble = new Element('bubble');
  bubble['data-id'] = 'M1';
  bubble.querySelector = s => s.includes('tk-inline-tr') ? bubble.children[0] : null;
  main.appendChild(bubble);
  main.appendChild(footer);
  footer.appendChild(box);
  footer.insertAdjacentElement = (where, el) => {
    assert.equal(where, 'beforebegin');
    el.parentNode = main;
    main.children.splice(main.children.indexOf(footer), 0, el);
  };
  const send = {click() { target.sends++; }};
  const document = {
    querySelector: sel => sel === '#pane-side' ? {} : sel === '#main footer' ? footer
      : sel.includes('compose-btn-send') ? send : sel.includes('contenteditable') ? box : null,
    querySelectorAll: () => [bubble],
    createElement: tag => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    addEventListener(k, fn, capture) {
      assert.equal(capture, true);
      assert.equal(listeners[k], undefined);
      listeners[k] = fn;
    },
  };
  const context = {location: {origin: waOrigin}, window: {require: name => modules[name]}, document,
    Date: class extends Date { static now() { return target.now; } }, setTimeout: fn => fn(),
    InputEvent: class { constructor(type) { this.type = type; } }};
  const page = {isDestroyed: () => false, isLoadingMainFrame: () => false,
    mainFrame: {url: waOrigin, executeJavaScript: script => runInNewContext(script, context)}};
  const peek = (enabled = true) => runWhatsApp(page, 'peek', {sendConfig: {enabled, targetLangLabel: '英语'}});
  const push = (status, fields) => runWhatsApp(page, 'floatingBar', {visible: true, status, waJid, peerJid,
    sourceText: '你好', targetLangLabel: '英语', translatedText: 'Hello', latencyMs: 900, ...fields});
  const input = text => { box.textContent = text; box.dispatchEvent({type: 'input'}); };
  function enter(overrides) {
    let prevented = false;
    listeners.keydown({target: box, key: 'Enter', isTrusted: true, preventDefault: () => prevented = true,
      stopImmediatePropagation() {}, ...overrides});
    return prevented;
  }
  return {page, peek, push, input, enter, chats, all, main, box, target, footer, bubble, modules, listeners, document, send,
    state: () => context.window[Symbol.for('TradeKit.waWatch.v1')],
    bar: () => main.find(node => node['data-tk-floating-bar'] === '1')};
}

function sendFixture(lang = 'en') {
  const f = liveFixture();
  const sent = [];
  const other = {id: '998877@c.us', formattedTitle: 'Customer B'};
  f.target.formattedTitle = 'Customer A';
  let active = f.target;
  f.chats.getActive = () => active;
  f.modules.WAWebSendTextMsgChatAction = {
    async sendTextMsgToChat(chat, text, options) { sent.push({id: chat.id, text, quote: options?.quotedMsg}); },
  };
  const peek = (enabled = true) => runWhatsApp(f.page, 'peek', {nativeCommit: true,
    sendConfig: {enabled, waJid, peerJid: active.id, threadId: 'thread-' + active.id,
      targetLang: lang, resolvedLang: lang, tone: 'standard', targetLangLabel: '英语'}});
  const switchTo = chat => {
    active = chat;
    f.chats.emit('change:active');
    f.input('');
    return peek();
  };
  const complete = (job, translatedText) => runWhatsApp(f.page, 'outgoingResult', {id: job.id, translatedText});
  const action = name => f.main.find(el => el.tag === 'button' && el.textContent === name);
  const press = name => action(name).events.click({isTrusted: true, preventDefault() {}, stopPropagation() {}});
  const clickSend = (trusted = true) => {
    let prevented = false;
    f.listeners.click({target: f.send, isTrusted: trusted, preventDefault() { prevented = true; }, stopImmediatePropagation() {}});
    return prevented;
  };
  return {...f, peek, complete, sent, switchTo, other, press, action, clickSend};
}

test('open suggestions only own Enter, a trusted send click never leaks raw text during composition', async () => {
  const f = sendFixture();
  await f.peek();
  f.input('现在发货');
  const query = f.document.querySelector;
  f.document.querySelector = sel => sel.includes('listbox') ? {} : query(sel);
  assert.equal(f.enter(), false);
  f.box.dispatchEvent({type: 'compositionstart'});
  assert.equal(f.clickSend(), true);
  assert.equal(f.box.textContent, '现在发货');
  assert.equal((await f.peek()).outgoing.length, 0);
  f.box.dispatchEvent({type: 'compositionend'});
  assert.equal(f.clickSend(), true);
  assert.equal((await f.peek()).outgoing[0].sourceText, '现在发货');
  assert.equal(f.sent.length, 0);
});

test('outbox trusts model translation output including quotes and local formats without regex blocking', async () => {
  const f = sendFixture('vi');
  await f.peek();
  f.input('单价100美元，运费另计');
  f.enter();
  const [job] = (await f.peek()).outgoing;
  await f.complete(job, 'Đơn giá 100 USD, chưa gồm cước');
  assert.equal(f.sent[0].text, 'Đơn giá 100 USD, chưa gồm cước');
});

test('Enter clears immediately, queues per peer, keeps quotes and never rewrites a later draft', async () => {
  const f = sendFixture();
  await f.peek();
  const quote = {id: 'q1'};
  f.target.composeQuotedMsg = quote;
  f.input('第一句');
  assert.ok(f.enter());
  assert.equal(f.box.textContent, '');
  assert.equal(f.target.composeQuotedMsg, null);
  f.input('第二句');
  assert.ok(f.clickSend());
  assert.equal(f.box.textContent, '');
  const [one] = (await f.peek()).outgoing;
  assert.equal(one.sourceText, '第一句');
  assert.equal((await f.peek()).outgoing.length, 0);
  await f.switchTo(f.other);
  f.input('给另一位客户');
  f.enter();
  const [other] = (await f.peek()).outgoing;
  assert.equal(other.threadId, 'thread-' + f.other.id);
  f.input('另一位客户的新草稿');
  await f.complete(other, 'B');
  await f.complete(one, 'First');
  await f.complete(one, 'Duplicate');
  const [two] = (await f.peek()).outgoing;
  assert.equal(two.sourceText, '第二句');
  await f.complete(two, 'Second');
  assert.deepEqual(f.sent.map(s => [s.id, s.text]), [[f.other.id, 'B'], [peerJid, 'First'], [peerJid, 'Second']]);
  assert.equal(f.sent[1].quote, quote);
  assert.equal(f.box.textContent, '另一位客户的新草稿');
});

test('failure panel retains the original recipient and only a real retry can resubmit', async () => {
  const f = sendFixture();
  await f.peek();
  f.input('请报价');
  f.enter();
  const [job] = (await f.peek()).outgoing;
  await f.complete(job, '');
  assert.match(f.main.textContent, /请报价/);
  f.action('重发').click();
  assert.equal((await f.peek()).outgoing.length, 0);
  await f.switchTo(f.other);
  f.press('重发');
  const [retry] = (await f.peek()).outgoing;
  assert.equal(retry.peerJid, peerJid);
  assert.notEqual(retry.id, job.id);
  await f.complete(job, 'Old');
  await f.complete(retry, 'Please quote');
  assert.deepEqual(f.sent.map(s => s.id), [peerJid]);
  f.input('不再发送');
  f.enter();
  await f.complete((await f.peek()).outgoing[0], '');
  assert.equal(f.sent.length, 1);
  f.press('删除');
  assert.equal(f.action('重发'), undefined);
});

test('queued sends reject synthetic actions, IME, changed accounts and disabled translation', async () => {
  for (const reason of ['account', 'disabled']) {
    const f = sendFixture();
    await f.peek();
    f.input('你好');
    assert.equal(f.enter({isTrusted: false}), false);
    assert.equal(f.enter({isComposing: true}), false);
    assert.equal(f.clickSend(false), false);
    assert.equal((await f.peek()).outgoing.length, 0);
    assert.equal(f.box.textContent, '你好');
    f.enter();
    const [job] = (await f.peek()).outgoing;
    if (reason === 'account') f.target.owner = '123123@c.us';
    await f.peek(reason !== 'disabled');
    await f.complete(job, 'Hello');
    assert.equal(f.sent.length, 0);
    if (reason === 'account') assert.doesNotMatch(f.main.textContent, /你好/);
  }
});

test('watcher is idempotent and SVG retry preserves text, deduplicates and drains once', async () => {
  const f = liveFixture();
  const first = await f.peek();
  await f.peek();
  f.all.emit('add');
  f.chats.emit('change:active');
  assert.equal((await f.peek()).revision, first.revision + 2);
  const entry = {externalMsgId: 'M1', text: '<img src=x onerror=alert(1)>'};
  await runWhatsApp(f.page, 'render', {waJid, peerJid, args: [[entry]]});
  const node = f.bubble.children[0];
  assert.equal(node.textContent, entry.text);
  assert.equal(node.children[0].className, 'tk-inline-tr-text');
  const retry = node.children[1];
  assert.equal(retry['aria-label'], '重新翻译');
  assert.equal(retry.textContent, '');
  assert.equal(retry.children[0].tag, 'svg');
  retry.click();
  retry.click();
  const {retranslateRequests} = await f.peek();
  assert.equal(retranslateRequests.length, 1);
  assert.deepEqual({...retranslateRequests[0]}, {peerJid, externalMsgId: 'M1'});
  assert.equal((await f.peek()).retranslateRequests.length, 0);
});

test('draft bar is in flow, text-only, editable and sends the edit via outbox on one real Enter', async () => {
  const f = sendFixture();
  await f.peek();
  f.input('你好');
  await f.push('ready', {translatedText: '<b>Hello</b>'});
  assert.equal(f.main.children.at(-2), f.bar());
  assert.equal(f.main.children.at(-1), f.footer);
  assert.match(f.bar().textContent, /<b>Hello<\/b>英语 · 0.9秒/);
  f.bar().children[0].click();
  const editor = f.bar().children[0];
  assert.equal(editor.tag, 'textarea');
  editor.value = 'Edited';
  assert.equal(f.enter({target: editor}), true);
  await Promise.resolve();
  assert.equal(f.sent[0].text, 'Edited');
  assert.equal(f.box.textContent, '');
  assert.equal(f.bar(), undefined);
});

test('synthetic, modified, composing, disabled and non-Chinese Enter never trigger sending', async () => {
  const f = sendFixture();
  await f.peek();
  f.input('你好');
  await f.push('ready');
  for (const flags of [{isTrusted: false}, {isComposing: true}, {keyCode: 229}, {shiftKey: true},
    {altKey: true}, {ctrlKey: true}, {metaKey: true}, {target: f.footer}]) assert.equal(f.enter(flags), false);
  f.box.dispatchEvent({type: 'compositionstart'});
  assert.equal(f.enter(), false);
  f.box.dispatchEvent({type: 'compositionend'});
  await f.peek(false);
  assert.equal(f.enter(), false);
  await f.push('ready');
  assert.equal(f.bar(), undefined);
  assert.equal(f.box.textContent, '你好');
  await f.peek();
  f.input('hello');
  assert.equal(f.enter(), false);
  await f.push('ready', {sourceText: 'hello'});
  assert.equal(f.bar(), undefined);
  assert.equal(f.sent.length, 0);
});

test('unavailable sendTextMsgToChat shows a clear notice without losing the draft, and group chats stay native', async () => {
  const f = liveFixture();
  await f.peek();
  f.input('你好');
  assert.equal(f.enter(), true);
  assert.match(f.main.textContent, /当前发送通道不可用/);
  assert.equal(f.box.textContent, '你好');
  f.target.id = '123456@g.us';
  f.chats.emit('change:active');
  await f.peek();
  f.input('群消息');
  assert.equal(f.enter(), false);
});

test('oversized Chinese never submits a truncated translation or silently sends the original', async () => {
  const f = sendFixture();
  await f.peek();
  const text = '中'.repeat(4001);
  f.input(text);
  assert.equal((await f.peek()).composerText, '');
  assert.equal(f.enter(), true);
  assert.match(f.bar().textContent, /分段翻译/);
  await f.push('ready', {sourceText: text.slice(0, 4000)});
  assert.equal(f.box.textContent, text);
  assert.equal(f.sent.length, 0);
  f.bar().find(el => el.textContent === '发原文').click();
  assert.equal(f.enter(), false);
});

test('an early retry before the first heartbeat still belongs to the displayed chat', async () => {
  const f = liveFixture();
  await runWhatsApp(f.page, 'render', {waJid, peerJid, args: [[{externalMsgId: 'M1', text: '你好'}]]});
  f.bubble.find(el => el.className === 'tk-inline-tr-retry').click();
  assert.equal((await f.peek()).retranslateRequests[0]?.externalMsgId, 'M1');
});

test('stale ready results cannot cross settings or draft generations', async () => {
  const f = sendFixture();
  await f.peek();
  f.input('你好');
  const {draftRevision} = await f.peek();
  await f.peek(false);
  await f.peek();
  await f.push('ready', {draftRevision});
  assert.equal(f.bar(), undefined);
  await f.push('ready', {sourceText: '不匹配'});
  assert.equal(f.bar(), undefined);
  f.input('不同');
  await f.push('ready');
  assert.equal(f.bar(), undefined);
  assert.equal(f.sent.length, 0);
});

async function editingFixture() {
  const f = sendFixture();
  await f.peek();
  f.input('你好');
  await f.push('ready');
  f.bar().children[0].click();
  return {...f, editor: f.bar().children[0]};
}

test('background language changes cannot replace an active or saved edit', async () => {
  for (const mode of ['loading', 'ready', 'blur']) {
    const f = await editingFixture();
    f.editor.value = ' Custom English Edit ';
    if (mode === 'blur') f.editor.events.blur({target: f.editor});
    const other = {translatedText: 'Xin chao', targetLangLabel: '越南语'};
    await f.push('loading', other);
    if (mode !== 'loading') {
      await f.push('error', other);
      await f.push('ready', other);
    }
    const {status, translatedText, targetLangLabel} = f.state().barState;
    assert.equal(f.enter({target: mode === 'blur' ? f.box : f.editor}), true);
    await Promise.resolve();
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].text, 'Custom English Edit');
    assert.deepEqual([status, translatedText, targetLangLabel], ['ready', 'Hello', '英语']);
  }
});

test('blank edit on blur restores the original translation and allows trusted Enter', async () => {
  const f = await editingFixture();
  f.editor.value = '   ';
  f.editor.events.blur({target: f.editor});
  assert.equal(f.state().barState.editedText, null);
  assert.equal(f.bar().children[0].textContent, 'Hello');
  assert.equal(f.enter(), true);
  await Promise.resolve();
  assert.equal(f.box.textContent, '');
  assert.equal(f.sent[0].text, 'Hello');
});

test('removing a composing editor or receiving a final input recovers without compositionend', async () => {
  for (const mode of ['bypass', 'reset', 'input']) {
    const f = await editingFixture();
    if (mode === 'input') {
      f.editor.events.blur({target: f.editor});
      f.box.dispatchEvent({type: 'compositionstart'});
      f.box.dispatchEvent({type: 'input', isComposing: false});
    } else {
      f.editor.dispatchEvent({type: 'compositionstart'});
      assert.equal((await f.peek()).isComposing, true);
      if (mode === 'bypass') f.bar().find(el => el.textContent === '发原文').click();
      else await f.peek(false);
    }
    assert.equal((await f.peek()).isComposing, false, mode);
    if (mode === 'reset') await f.peek(true);
    f.input('新的中文');
    assert.equal((await f.peek()).isComposing, false);
    assert.equal(f.enter(), true);
    assert.equal((await f.peek()).outgoing[0].sourceText, '新的中文');
    assert.equal(f.sent.length, 0);
  }
});

test('a detached long-text notice remounts after the page rebuilds its conversation', async () => {
  const f = liveFixture();
  await f.peek();
  f.input('中'.repeat(4001));
  await f.peek();
  const old = f.bar();
  old.remove();
  old.isConnected = false;
  await f.peek();
  assert.match(f.bar()?.textContent ?? '', /分段翻译/);
  assert.notEqual(f.bar(), old);
});

test('a failed forced retry keeps both cached bubbles and the original retry control', async t => {
  const root = temp(t, () => queue.close());
  const queue = new LocalQueue(root, origin, 'primary', waJid);
  const messages = [message, {...message, externalMsgId: 'M2', bodyText: 'bye'}];
  const chat = {threadId: 'thread', peerJid};
  const stored = {...message, threadId: chat.threadId, direction: 'in', id: 'msg-1'};
  queue.putTranslation(message, {translatedText: '旧译文'});
  queue.putTranslation(messages[1], {translatedText: '再见'});
  const f = liveFixture();
  const render = entries => runWhatsApp(f.page, 'render', {waJid, peerJid, args: [entries]});
  await render(cachedBubbleEntries(queue, peerJid, {messages}));
  const retry = f.bubble.find(el => el.className === 'tk-inline-tr-retry');
  for (const failure of ['503', 'empty', 'missing']) {
    let notices = 0;
    const request = async path => {
      if (path !== 'translate') return {messages: failure === 'missing' ? [] : [stored]};
      if (failure === 'empty') return {translatedText: '  '};
      throw Object.assign(new Error('offline'), {status: 503});
    };
    const result = await translateActive(request, chat, {messages}, () => true,
      {queue, forceMsgIds: new Set(['M1']), onForceFailure: () => notices++});
    await render(result);
    assert.equal(f.bubble.children[0].hidden, false);
    assert.equal(f.bubble.find(el => el.className === 'tk-inline-tr-retry'), retry);
    assert.deepEqual(Object.fromEntries(result.map(e => [e.externalMsgId, e.text])), {M1: '旧译文', M2: '再见'});
    assert.equal(notices, 1);
    assert.equal(queue.getTranslation(message).translatedText, '旧译文');
  }
  const serverOnly = async path => {
    if (path === 'translate') throw new Error('429');
    return {messages: [{...stored, translatedLang: 'zh', translatedText: '服务端旧译文'}]};
  };
  const result = await translateActive(serverOnly, chat, snapshot, () => true, {forceMsgIds: new Set(['M1'])});
  assert.equal(result[0].text, '服务端旧译文');
});

test('Zalo account partitions, login redirects, request origins and visible downloads stay isolated', async () => {
  const uuid = '12345678-abcd-4321-9876-123456789abc';
  assert.equal(partitionForSlot('primary', 'whatsapp'), 'persist:wa-primary');
  assert.equal(partitionForSlot(uuid, 'zalo'), 'persist:zalo-' + uuid);
  assert.throws(() => partitionForSlot('primary', 'other'), /账号分区无效/);
  assert.throws(() => partitionForSlot('../primary', 'zalo'), /账号分区无效/);
  const main = url => ({url, resourceType: 'mainFrame'});
  for (const url of [zaloOrigin, zaloLoginOrigin + '/account']) {
    assert.equal(allowedZaloRequest(main(url)), true);
    assert.equal(allowedPlatformRequest('whatsapp', main(url)), false);
    assert.equal(allowedZaloRequest({url: 'blob:' + url + '/id'}), true);
  }
  for (const domain of ['zalo.me', 'zaloapp.com']) {
    assert.ok(allowedPlatformRequest('zalo', {url: 'https://' + domain}));
    assert.ok(allowedZaloRequest({url: 'wss://media.' + domain + '/ws'}));
    assert.equal(allowedZaloRequest(main('https://media.' + domain)), true);
  }
  for (const domain of ['zadn.vn', 'zdn.vn', 'zalo.vn', 'zalo.video', 'zapps.me']) {
    assert.ok(allowedPlatformRequest('zalo', {url: 'https://' + domain}));
    assert.ok(allowedZaloRequest({url: 'wss://media.' + domain + '/ws'}));
    assert.equal(allowedZaloRequest(main('https://media.' + domain)), false);
  }
  for (const url of ['https://zalo.me.evil', 'https://evilzalo.me', 'http://chat.zalo.me', 'https://www.google.com',
    'https://chat.zalo.me:8443', 'https://x:y@id.zalo.me', 'blob:https://zdn.vn/abc', 'data:text/html,test', waOrigin]) {
    assert.equal(allowedZaloRequest({url}), false);
  }
  assert.equal(allowedPlatformRequest('other', main(zaloOrigin)), false);
  for (const resourceType of ['image', 'media', 'font']) assert.ok(allowedZaloRequest({url: 'data:,ok', resourceType}));
  assert.ok(allowedZaloRequest({url: 'about:blank', resourceType: 'subFrame'}));
  assert.equal(allowedZaloRequest(main('about:blank')), false);
  let cookie, ua, filter, proxy;
  const ses = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {},
    setProxy: options => proxy = options, cookies: {set: async data => cookie = data},
    getUserAgent: () => 'Mozilla/5.0 Win (KHTML, like Gecko) Electron/45 Chrome/145.0 Safari/537.36',
    setUserAgent: agent => ua = agent, webRequest: {onBeforeRequest: fn => filter = fn},
  });
  await guardSession(ses, {platform: 'zalo'});
  assert.deepEqual(cookie, {url: zaloLoginOrigin, name: '_zlang', value: 'en', domain: '.zalo.me', path: '/', secure: true});
  assert.doesNotMatch(ua, /Electron/);
  assert.equal(proxy.mode, 'system');
  filter(main(zaloLoginOrigin), result => assert.equal(result.cancel, false));
  filter(main(waOrigin), result => assert.equal(result.cancel, true));
  let visible = true;
  const page = Object.assign(new EventEmitter(), {session: ses, getURL: () => zaloOrigin, setWindowOpenHandler() {}});
  guardPage(page, [zaloOrigin, zaloLoginOrigin], () => visible);
  let blocked = 0, saved = 0;
  const event = {preventDefault: () => blocked++};
  page.emit('will-redirect', {...event, url: zaloLoginOrigin + '/account'});
  page.emit('will-navigate', {...event, url: zaloOrigin});
  assert.equal(blocked, 0);
  page.emit('will-redirect', {...event, url: origin});
  const download = (...chain) => ses.emit('will-download', event, {
    getURLChain: () => chain, setSaveDialogOptions: () => saved++,
  }, page);
  download(zaloOrigin, 'https://pic.zdn.vn/file');
  download('blob:' + zaloOrigin + '/abc');
  download(zaloOrigin, origin, zaloOrigin);
  download('wss://chat.zalo.me');
  download('blob:' + waOrigin + '/abc');
  visible = false;
  download(zaloOrigin);
  assert.equal(saved, 2);
  assert.equal(blocked, 5);
  page.emit('destroyed');
  assert.equal(ses.listenerCount('will-download'), 0);
});

function zaloFixture(url = zaloOrigin) {
  const uid = '123456789012345678', convId = '6543210987654321098', second = '5555555555555555555';
  const group = 'g' + second, oa = '111111111111', bot = '222222222222', self = '333333333333';
  const f = {uid, convId, second, group, oa, bot, self, waJid: 'zalo:' + uid, peerJid: 'zalo:' + convId, current: convId,
    listeners: {}, text: '', rich: false, loading: false, now: 10000, rows: [], reads: [], calls: [], sent: [],
    requests: [], styles: {}, bubbles: [], attachments: [], mentions: [], pushCount: 0, blur: 0, clicks: 0, scripts: []};
  const listen = (type, fn) => {
    assert.equal(f.listeners[type], undefined, type);
    f.listeners[type] = fn;
  };
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.style = {};
      this.dataset = {};
      this.children = [];
      this.events = {};
      this.isConnected = true;
    }
    set textContent(text) { this.text = text; this.children = []; }
    get textContent() { return this.text; }
    getBoundingClientRect() { return {width: 200, height: 36}; }
    setAttribute(k, value) { this[k] = value; }
    appendChild(el) { el.parentElement = this; this.children.push(el); }
    remove() {
      this.isConnected = false;
      this.parentElement.children = this.parentElement.children.filter(el => el !== this);
    }
    addEventListener(type, fn) { this.events[type] = fn; }
    closest(selector) { return selector === '#chatInput .send-msg-btn' && this.tag === 'send' ? this : null; }
    contains(target) { return this.children.includes(target); }
    find(fn) { return fn(this) ? this : this.children.map(el => el.find(fn)).find(Boolean); }
    click() { this.events.click({isTrusted: true, preventDefault() {}, stopPropagation() {}}); }
  }
  const input = f.input = new Element('input');
  const box = f.box = new Element('richInput');
  const send = f.send = new Element('send');
  input.appendChild(box);
  input.appendChild(send);
  const scroll = f.scroll = Object.assign(new Element('scroll'), {scrollHeight: 500, scrollTop: 260, clientHeight: 200});
  const refresh = Object.assign(new Element('refresh'), {click: () => f.clicks++});
  const qr = Object.assign(new Element('svg'), {querySelector: s => s === 'path, rect' && f.hasQr});
  const document = f.document = {
    cookie: '_zlang=vn', head: {appendChild: node => f.styles[node.id] = node},
    getElementById: id => ({chatInput: input, richInput: f.rich ? null : box, messageViewScroll: scroll})[id] ?? f.styles[id],
    querySelector: selector => ({'#chatInput #richInput': f.rich ? null : box, '.input-v4': box,
      '.qrcode-expired a.btn': refresh, '.qr-container svg': qr})[selector] ?? null,
    querySelectorAll: selector => selector === '.qrs-popover' ? f.popover ? [send] : []
      : selector.endsWith('.tk-inline-tr') ? f.bubbles.map(b => b.nextElementSibling).filter(Boolean) : f.bubbles,
    createElement: tag => new Element(tag), addEventListener: listen,
  };
  f.bubble = (id, me = false) => {
    const el = new Element('bubble');
    el.querySelector = selector => selector === 'span[id^="mtc-"]' && {id: 'mtc-' + id};
    el.closest = selector => selector === '.me' && me;
    el.insertAdjacentElement = (where, node) => {
      assert.equal(where, 'afterend');
      el.nextElementSibling = node;
      scroll.scrollHeight += 25;
    };
    f.bubbles.push(el);
    return el;
  };
  const storage = () => {
    const map = new Map();
    return {getItem: key => map.get(key) ?? null, setItem: (k, v) => map.set(k, v), removeItem: key => map.delete(key)};
  };
  const localStorage = f.local = storage(), sessionStorage = f.session = storage();
  const ref = f.ref = {
    _getText: () => f.text, changeText(...args) { f.calls.push(args); f.text = args[2]; },
    _callClearMessage() { f.calls.push('clear'); f.text = ''; }, _addText(text) { f.calls.push('rich'); f.text = text; },
    moveCaretToPosition(...args) { f.calls.push(args); },
    replaceTextWithMentions(text, mentions) { f.calls.push('mentions'); f.text = text; f.mentions = mentions; },
  };
  const ctrl = f.ctrl = {
    convId, chatboxInputRef: ref, _tagNameHelper: {getRealListMention: () => f.mentions},
    _clearBoxChatOnly() { f.text = ''; },
    _sendMessage(...args) {
      f.sent.push(['direct', args[0].userId, args[2]]);
      f.sendArgs = args;
      args[12]({code: 'MsgArrivedBeforeAPIResponse'});
    },
    _sendTextMessage(...args) { f.sent.push(['fallback', f.text, ...args]); f.text = ''; },
  };
  const services = f.services = {
    'sidebar-controller': {getCurrMainConvId: () => f.current},
    'popup-chatbox-manager': {getChatBoxControllerByWindowId: id => id === '1' && ctrl},
    'conv-list-controller': {getAllConvIdsSorted: () => [oa, uid, bot, group, self, second, convId, '123']},
    'input-preview-ui-controller': {getOrderedItems: () => f.attachments},
    'conversation-setting-controller': {verifySetting: () => f.locked},
    'sticker-sugesstion': {getIShow: () => f.sticker, getSelectedIndex: () => 0},
  };
  const config = f.config = {sendToMeId: self, online_configs: {}, limitMsgCheckThreshold: 1500};
  const modules = f.modules = {
    ModuleContainer: {resolveToken() {}, isRegistered: ({token}) => token in services, resolveIfExist: ({token}) => services[token]},
    friends: {getUidMe: () => f.uid, getZaloName: () => 'Minh', getDName: id => id === uid ? 'Minh\0' : 'Lan',
      isOA: id => id === oa, isZaloBot: id => id === bot},
    config, group: {getAvatarGroup() {}, getDName: () => 'Group'},
    facade: {getInstance: () => ({Core: {Message: {async getAll(range, params) {
      f.reads.push({range, params});
      return params.partition === convId ? f.rows : [];
    }}}})},
    split: {getTextToSend: text => text.slice(0, 4), getRemainText: (text, head) => text.slice(head.length)},
    default: {EventType: {AddMessages: 'add'}, addMessages() {}, Event: {addEventListener: listen}},
    subscribeZStorageAddDbMessagesEvent: fn => listen('storage', fn),
    FetchActions: {UNDO: 4, UNDO_MULTI: 5},
  };
  const dispatcher = {subscribe: fn => listen('dispatch', fn), unsubscribe() {}, send() {}, listeners: [], eventEmitter: {}};
  const window = f.window = {
    webpackJsonp: {push(chunk) {
      f.pushCount++;
      assert.equal(chunk[2][0][0], '__tk_req__');
      const m = {};
      chunk[1].__tk_req__(m, {}, {c: {a: {exports: modules}, b: {exports: {default: dispatcher}}}});
      return m.exports;
    }},
    addEventListener: listen, matchMedia: () => ({matches: f.dark}), getComputedStyle: node => node.style,
    status: 'active', ifvisible: {blur: () => f.blur++},
    fetch: async (url, opts) => { f.requests.push({url, opts}); return new Response(new Uint8Array(f.bytes || [])); },
  };
  window.top = window;
  const context = {document, window, location: {origin: url}, localStorage, sessionStorage, setTimeout, clearTimeout,
    Date: class extends Date { static now() { return f.now; } }, AbortController, URL, Blob,
    MutationObserver: class { constructor(callback) { f.mutated = callback; } observe(el) { f.observed = el; } disconnect() {} }};
  f.page = {isDestroyed: () => false, isLoadingMainFrame: () => f.loading,
    mainFrame: {url, executeJavaScript: script => { f.scripts.push(script.length); return runInNewContext(script, context); }}};
  f.run = (action, data) => runZalo(f.page, action, data);
  f.peek = (enabled = true) => f.run('peek', {sendConfig: {enabled, targetLang: 'vi', tone: 'standard'}});
  f.type = text => { f.text = text; f.listeners.input({target: box, type: 'input', isComposing: false}); };
  f.event = (type, extra = {}) => {
    let stopped = false;
    f.listeners[type]({type, key: 'Enter', target: type === 'keydown' ? box : send, isTrusted: true, detail: 1,
      isComposing: false, preventDefault: () => stopped = true, stopImmediatePropagation() {}, ...extra});
    return stopped;
  };
  return f;
}

test('Zalo boot handles QR expiration, system defaults, stale locks, probes and background visibility', async () => {
  const login = zaloFixture(zaloLoginOrigin);
  login.loading = true;
  await login.run('boot');
  await assert.rejects(login.run('read'), /尚未就绪/);
  login.loading = false;
  assert.equal((await login.peek()).waState, 'loading');
  assert.equal(login.document.cookie, '_zlang=en; domain=.zalo.me; path=/; secure');
  assert.match(login.styles['tk-zalo-login-style'].textContent, /zalo.me\/download/);
  login.hasQr = true;
  assert.equal((await login.run('read')).waState, 'qr');
  assert.equal(login.clicks, 1);
  login.now += 5000;
  await login.peek();
  assert.equal(login.clicks, 2);
  assert.equal(login.pushCount, 0);
  const f = zaloFixture();
  f.dark = true;
  f.local.setItem('sh_singleton_web_app', 'stale');
  await f.run('boot');
  const wrapped = f.window.fetch;
  assert.deepEqual(JSON.parse(f.local.getItem('za_theme')), {theme: 'dark', theme_setting: 2, has_used_dark_mode: true});
  assert.equal(f.local.getItem('sh_language'), '1');
  assert.equal(f.local.getItem('sh_singleton_web_app'), null);
  f.local.setItem('sh_singleton_web_app', 'same');
  f.session.setItem('backup-tab-key', 'same');
  f.local.setItem('sh_language', '0');
  await f.peek();
  assert.equal(f.window.fetch, wrapped);
  assert.equal(f.local.getItem('sh_language'), '0');
  assert.equal(f.local.getItem('sh_singleton_web_app'), 'same');
  assert.match(f.styles['tk-zalo-promo-style'].textContent, /system-banner__container:has\(.+STR_NOTI_DOWNLOAD_BUTTON/);
  for (const url of ['https://www.google.com', 'https://www.apple.com/?v=1', 'https://www.microsoft.com/']) {
    await f.window.fetch({url});
    assert.equal(f.requests.at(-1).url, '/');
    assert.deepEqual({...f.requests.at(-1).opts}, {method: 'HEAD', mode: 'no-cors', cache: 'no-store'});
  }
  await f.window.fetch('https://www.apple.com/path');
  assert.equal(f.requests.at(-1).url, 'https://www.apple.com/path');
  await f.run('backgroundHidden', true);
  await f.run('backgroundHidden', false);
  assert.equal(f.blur, 1);
  assert.ok(f.scripts.at(-1) < 500);
  delete f.window[Symbol.for('TradeKit.zaloAction.v1')];
  assert.equal((await f.peek()).waState, 'ready');
  assert.ok(f.scripts.at(-1) > 5000);
  f.page.mainFrame.url = waOrigin;
  await assert.rejects(f.run('boot'), /尚未就绪/);
});

test('Zalo archive selects direct conversations, filters local rows and represents images, files and revokes', async () => {
  const f = zaloFixture();
  const row = {msgId: '1', fromUid: f.convId, msgType: 1, serverTime: 1700000000, message: 'Đơn hàng'};
  f.rows = [row, ...[2, 3, 4, 5, 7, 17, 18, 19, 20, 25].map(msgType => ({
    ...row, msgId: String(msgType), msgType, message: msgType === 2 ? {title: 'pic', params: '{"hd":"https://img.zdn.vn/p"}'}
      : msgType === 19 ? {title: 'invoice.pdf'} : {description: 'Card'},
  })), {...row, msgId: 'ack', src: 5, status: 1, fromUid: '0'}, {...row, msgId: 'own', fromUid: f.uid},
  ...['', '.tmp', 'sys_evt', 'a b', 'a'.repeat(181)].map(msgId => ({...row, msgId})),
  ...[{msgType: -1}, {status: -1}, {src: 5}, {message: ''}, {msgType: 25, message: {action: 'show.profile'}},
    {serverTime: Infinity}].map((extra, i) => ({...row, msgId: 'bad' + i, ...extra}))];
  const state = await f.run('read');
  assert.equal(state.accountName, 'Minh');
  assert.equal(state.waJid, f.waJid);
  assert.deepEqual({...state.activeChat}, {platform: 'zalo', waJid: f.waJid, peerJid: f.peerJid, peerPhone: '', peerName: 'Lan', isGroup: false});
  assert.deepEqual(Array.from(state.threads, t => t.peerJid), [f.peerJid, 'zalo:' + f.second]);
  assert.deepEqual(f.reads.map(r => r.params.limit), [60, 8]);
  assert.equal(f.reads[0].params.index, 'userId_sendDttm_msgId');
  assert.deepEqual(Array.from(f.reads[0].range.to), [f.convId, '9999999999999999', '9223372036854775808']);
  assert.equal(state.messages.length, 13);
  const byId = Object.fromEntries(state.messages.map(m => [m.externalMsgId, m]));
  assert.equal(byId[1].sentAt, '2023-11-14T22:13:20.000Z');
  assert.equal(byId[2].media[0].status, 'pending');
  assert.equal(byId[2].bodyText, 'pic');
  assert.deepEqual([3, 4, 5, 7, 17, 18, 19, 20, 25].map(id => byId[id].msgType),
    ['audio', 'sticker', 'image', 'image', 'location', 'video', 'document', 'revoked', 'interactive']);
  assert.equal(byId[5].bodyText, '[涂鸦]');
  assert.equal(byId[7].bodyText, '[动图]');
  assert.equal(byId[19].rawMeta.filename, 'invoice.pdf');
  assert.equal(byId[20].deletedAt, byId[20].sentAt);
  assert.equal(byId[25].bodyText, 'Card');
  assert.equal(byId.ack.dir, 'out');
  assert.equal(byId.own.dir, 'out');
  f.current = f.group;
  assert.equal((await f.peek()).activeChat.peerName, 'Group');
  f.current = f.uid;
  assert.equal((await f.peek()).activeChat, null);
  f.uid = '00000000';
  assert.equal((await f.run('read')).waState, 'loading');
  assert.equal(f.pushCount, 1);
});

test('Zalo image fetch converts JXL URLs, omits credentials, checks bytes and refuses a changed owner', async () => {
  const f = zaloFixture();
  const source = {peerJid: f.peerJid, waJid: f.waJid, dir: 'in', externalMsgId: 'pic'};
  f.rows = [{msgId: 'pic', msgType: 2, sendDttm: 1700000000000, fromUid: f.convId, message: {
    oriUrl: 'https://img.zdn.vn/file?e2esession', hdUrl: 'https://img.zdn.vn/jxl/a.jxl?jxlstatus=1&n=2',
  }}];
  for (const bytes of [[255, 216, 255, 0], [137, 80, 78, 71], [71, 73, 70, 56], [...Buffer.from('RIFF1234WEBP')]]) {
    f.bytes = bytes;
    const result = await f.run('media', source);
    assert.ok(isArrayBuffer(result));
    assert.deepEqual([...new Uint8Array(result)], bytes);
  }
  assert.equal(f.requests[0].url, 'https://img.zdn.vn/jpg/a.jpg?n=2');
  assert.equal(f.requests[0].opts.credentials, 'omit');
  for (const bytes of [[255, 10], [0, 0, 0, 12, 74, 88, 76, 32], [...Buffer.from('<html>')]]) {
    f.bytes = bytes;
    assert.equal(await f.run('media', source), null);
  }
  f.rows[0].message.size = 50 * 1024 * 1024 + 1;
  assert.equal((await f.run('read')).messages[0].media[0].status, 'too_large');
  assert.equal(await f.run('media', source), null);
  delete f.rows[0].message.size;
  assert.equal(await f.run('media', {...source, dir: 'out'}), null);
  assert.equal(await f.run('media', {...source, waJid: 'other'}), null);
  f.window.fetch = async () => { f.uid = f.second; return new Response(new Uint8Array([255, 216, 255])); };
  assert.equal(await f.run('media', source), null);
});

test('Zalo bubble translations preserve scroll, support incoming and outgoing bubbles with unified dashed style, and queue retries once', async () => {
  const f = zaloFixture();
  await f.peek();
  const incoming = f.bubble('m1'), own = f.bubble('m2', true), reversed = f.bubble('m3');
  reversed.parentElement = {style: {flexDirection: 'row-reverse'}};
  const entries = [
    {externalMsgId: 'm1', dir: 'in', text: '<img>'},
    {externalMsgId: 'm2', dir: 'out', text: '我方译文'},
    {externalMsgId: 'm3', dir: 'in', text: 'inbound-only'},
  ];
  await f.run('render', {args: [entries]});
  assert.equal(f.scroll.scrollTop, 550);
  const el = incoming.nextElementSibling;
  assert.equal(el.textContent, '<img>');
  assert.match(el.style.cssText, /#15803d/);
  assert.match(el.style.cssText, /repeating-linear-gradient/);
  assert.equal(own.nextElementSibling?.textContent, '我方译文');
  assert.equal(reversed.nextElementSibling, undefined);
  assert.equal(el.children[0].textContent, '↻');
  el.children[0].click();
  el.children[0].click();
  assert.deepEqual(JSON.parse(JSON.stringify((await f.peek()).retranslateRequests)), [{peerJid: f.peerJid, externalMsgId: 'm1'}]);
  f.scroll.scrollTop = 0;
  f.dark = true;
  await f.run('render', {args: [[{dataId: 'false_' + f.peerJid + '_m1', text: '新译文'}]]});
  assert.equal(el.textContent, '新译文');
  assert.match(el.style.cssText, /#8ce9b0/);
  await f.run('render', {args: [[], false]});
  assert.equal(el.hidden, true);
  assert.equal(f.scroll.scrollTop, 0);
});

test('Zalo fill preserves existing content and refuses a mismatched window controller', async () => {
  const f = zaloFixture();
  const fill = text => f.run('fill', {waJid: f.waJid, peerJid: f.peerJid, args: [text]});
  assert.equal((await fill('Hello')).ok, true);
  assert.deepEqual(f.calls, [[0, 0, 'Hello', true], [f.convId, 5]]);
  assert.match((await fill('Again')).reason, /已有内容/);
  f.text = '';
  f.rich = true;
  assert.equal((await fill('Xin chào')).ok, true);
  assert.deepEqual(f.calls.slice(-2), ['clear', 'rich']);
  f.ctrl.convId = f.second;
  f.text = '';
  assert.equal((await fill('wrong')).ok, false);
  assert.equal(f.text, '');
  assert.equal(f.sent.length, 0);
});

test('Zalo watcher follows stable input, IME, candidate selection and message event revisions', async () => {
  const f = zaloFixture();
  const first = await f.peek();
  assert.equal(f.observed, f.input);
  f.listeners.add();
  f.listeners.storage();
  f.listeners.dispatch(4);
  f.listeners.dispatch(5);
  f.listeners.dispatch(6);
  assert.equal((await f.peek()).syncRevision, first.syncRevision + 4);
  f.text = '你好';
  f.mutated();
  assert.equal((await f.peek()).composerText, '你好');
  for (const options of [{isTrusted: false}, {shiftKey: true}, {altKey: true}, {isComposing: true}, {keyCode: 229}]) {
    assert.equal(f.event('keydown', options), false);
  }
  f.rich = true;
  assert.equal(f.event('keydown', {ctrlKey: true}), false);
  assert.equal(f.event('keydown', {metaKey: true}), false);
  f.rich = false;
  f.sticker = true;
  assert.equal(f.event('keydown'), false);
  f.sticker = false;
  f.popover = true;
  assert.equal(f.event('keydown'), false);
  f.popover = false;
  f.ctrl.chatboxCommandRef = {isActive: () => true, state: {selectedIndex: 0}};
  assert.equal(f.event('keydown'), false);
  f.ctrl.chatboxCommandRef = null;
  f.ref._getLastMention = () => '@';
  f.ctrl.tagNameController = {shouldSendOnEnter: () => false, suggestTagName: true, selectedIndex: 0};
  assert.equal(f.event('keydown'), false);
  f.ctrl.tagNameController = null;
  f.listeners.compositionstart({type: 'compositionstart', target: f.box});
  assert.equal((await f.peek()).isComposing, true);
  assert.equal(f.event('keydown', {ctrlKey: true}), true);
  assert.equal(f.text, '');
  assert.equal((await f.peek()).outgoing.length, 1);
  assert.equal(f.sent.length, 0);
});

test('Zalo direct send uses verified chunk calls, arrives-before-response success and trusted click guards', async () => {
  const f = zaloFixture();
  await f.peek();
  f.config.limitMsgCheckThreshold = 4;
  f.type('请报价');
  for (const type of ['pointerdown', 'mousedown', 'mouseup']) {
    assert.equal(f.event(type), true);
    assert.equal(f.text, '请报价');
    assert.equal(await f.run('hasOutgoing'), false);
  }
  assert.equal(f.event('click'), true);
  assert.equal(f.event('click', {detail: 2, target: f.box}), true);
  assert.equal(f.text, '');
  const [job] = (await f.peek()).outgoing;
  assert.equal(job.sourceText, '请报价');
  assert.equal(await f.run('hasOutgoing'), true);
  f.type('下一句');
  await f.run('outgoingResult', {id: job.id, translatedText: 'ABCDEFGHI'});
  assert.deepEqual(f.sent, ['ABCD', 'EFGH', 'I'].map(chunk => ['direct', f.convId, chunk]));
  assert.deepEqual(structuredClone(f.sendArgs.slice(1, 11)), [1, 'I', false, [], false, false, null, true, false, false]);
  assert.equal(f.text, '下一句');
  assert.equal(await f.run('hasOutgoing'), false);
  await f.run('outgoingResult', {id: job.id, translatedText: 'replay'});
  assert.equal(f.sent.length, 3);
});

test('Zalo translated fallback preserves quotes, attachments, mentions, links and rich inputs', async () => {
  for (const mode of ['quote', 'attachment', 'url', 'mention', 'rich', 'link', 'lock', 'command']) {
    const f = zaloFixture();
    await f.peek();
    if (mode === 'quote') f.ctrl._quoteBannerData = {quote: {}};
    if (mode === 'attachment') f.attachments.push({id: 'jpg'});
    if (mode === 'mention') f.mentions = [{pos: 0, len: 4, uid: 'lan'}];
    if (mode === 'rich') f.rich = true;
    if (mode === 'link') f.ctrl.linkPreviewData = {content: 'preview'};
    if (mode === 'lock') f.locked = true;
    const prefix = mode === 'mention' ? '@Lan ' : mode === 'url' ? 'https://example.com ' : mode === 'command' ? '/' : '';
    const text = prefix + '你好', translatedText = prefix + 'Xin chào';
    f.type(text);
    assert.equal(f.event('keydown'), true, mode);
    assert.equal(f.text, text, mode);
    assert.equal(f.sent.length, 0);
    const [job] = (await f.peek()).outgoing;
    await f.run('outgoingResult', {id: job.id, translatedText});
    assert.deepEqual(f.sent, [['fallback', translatedText, true, null, null, undefined, undefined, f.rich]], mode);
    if (mode === 'mention') assert.ok(f.calls.includes('mentions'));
    assert.equal(await f.run('hasOutgoing'), false);
  }
});

test('Zalo refuses stale or failed translations and never sends untranslated captions', async () => {
  for (const mode of ['edit', 'switch', 'echo', 'failed', 'removed attachment', 'wrong controller']) {
    const f = zaloFixture();
    await f.peek();
    f.attachments.push({});
    f.type('中文说明');
    f.event('keydown');
    const [job] = (await f.peek()).outgoing;
    if (mode === 'edit') f.type('新草稿');
    if (mode === 'switch') f.current = f.second;
    if (mode === 'wrong controller') f.ctrl.convId = f.second;
    if (mode === 'removed attachment') f.attachments = [];
    const translatedText = mode === 'failed' ? '' : mode === 'echo' ? '中文说明' : 'Caption';
    await f.run('outgoingResult', {id: job.id, translatedText});
    assert.equal(f.sent.length, 0, mode);
    assert.equal(f.text, mode === 'edit' ? '新草稿' : '中文说明', mode);
    assert.equal(await f.run('hasOutgoing'), true);
  }
});

test('Zalo retries belong to the original customer and recheck restrictions when the translation arrives', async () => {
  const f = zaloFixture();
  await f.peek();
  f.type('你好');
  f.event('keydown');
  const [job] = (await f.peek()).outgoing;
  f.locked = true;
  await f.run('outgoingResult', {id: job.id, translatedText: 'Hello'});
  assert.equal(f.sent.length, 0);
  const retry = () => f.input.find(node => node.textContent === '重试').click();
  f.current = f.ctrl.convId = f.second;
  await f.peek();
  retry();
  assert.equal((await f.peek()).outgoing.length, 0);
  f.current = f.ctrl.convId = f.convId;
  f.locked = false;
  await f.peek();
  retry();
  const [resubmitted] = (await f.peek()).outgoing;
  assert.notEqual(resubmitted.id, job.id);
  await f.run('outgoingResult', {id: job.id, translatedText: 'stale'});
  await f.run('outgoingResult', {id: resubmitted.id, translatedText: 'Xin chào'});
  assert.deepEqual(f.sent, [['direct', f.convId, 'Xin chào']]);
  assert.equal(await f.run('hasOutgoing'), false);
});

test('a rejected native Zalo send retains the translated draft and retries only after explicit confirmation', async () => {
  const f = zaloFixture();
  await f.peek();
  f.ctrl._quoteBannerData = {quote: {}};
  const native = f.ctrl._sendTextMessage;
  f.ctrl._sendTextMessage = () => false;
  f.type('请报价');
  f.event('keydown');
  const [job] = (await f.peek()).outgoing;
  await f.run('outgoingResult', {id: job.id, translatedText: 'Please quote'});
  assert.equal(f.text, 'Please quote');
  assert.equal(await f.run('hasOutgoing'), true);
  f.ctrl._sendTextMessage = native;
  const retry = f.input.find(node => node.textContent === '重试');
  f.window.confirm = () => false;
  retry.click();
  assert.equal(f.sent.length, 0);
  f.window.confirm = () => true;
  retry.click();
  await f.peek();
  assert.deepEqual(f.sent, [['fallback', 'Please quote', true, null, null, undefined, undefined, false]]);
  assert.equal(await f.run('hasOutgoing'), false);
});

test('Zalo fallback verifies the asynchronous write and refuses later changes or a disabled setting', async () => {
  for (const mode of ['delayed', 'switch', 'disabled']) {
    const f = zaloFixture();
    await f.peek();
    f.type('报价');
    f.ctrl._clearBoxChatOnly = () => {};
    f.event('keydown');
    const [job] = (await f.peek()).outgoing;
    f.ref.changeText = (_start, _length, text) => setTimeout(() => {
      f.text = text;
      if (mode === 'switch') f.current = f.second;
    }, 5);
    if (mode === 'disabled') await f.peek(false);
    await f.run('outgoingResult', {id: job.id, translatedText: 'Quote'});
    assert.equal(f.sent.length, mode === 'delayed' ? 1 : 0);
    if (mode === 'delayed') assert.equal(f.sent[0][1], 'Quote');
    if (mode === 'disabled') assert.equal(f.text, '报价');
  }
});

test('Zalo floating preview is pinned above the composer, used once, and removed after send', async () => {
  const f = zaloFixture();
  await f.peek();
  f.type('你好');
  const {draftRevision} = await f.peek();
  await f.run('floatingBar', {visible: true, status: 'ready', waJid: f.waJid, peerJid: f.peerJid,
    sourceText: '你好', translatedText: 'Xin chào', draftRevision});
  assert.match(f.input.find(el => el['data-tk-floating-bar']).textContent, /Xin chào/);
  assert.equal(f.scroll.style.paddingBottom, '36px');
  assert.equal(f.event('keydown', {metaKey: true}), true);
  await f.peek();
  assert.deepEqual(f.sent, [['direct', f.convId, 'Xin chào']]);
  assert.equal(f.scroll.style.paddingBottom, undefined);
  assert.equal(await f.run('hasOutgoing'), false);
});

test('Zalo passes non-customer chats, idle foreign text and bypassed drafts through natively while ordering queued follow-ups', async () => {
  const f = zaloFixture();
  await f.peek();
  for (const convId of [f.group, f.oa, f.bot, f.self]) {
    f.current = f.ctrl.convId = convId;
    f.type('你好');
    assert.equal(f.event('keydown'), false, convId);
    assert.equal(f.text, '你好', convId);
  }
  f.current = '';
  f.box.textContent = 'Xin chào';
  f.type('Xin chào');
  assert.equal(f.event('keydown'), false);
  f.box.textContent = '中文防泄露';
  f.type('中文防泄露');
  assert.equal(f.event('keydown'), true);
  assert.equal(f.sent.length, 0);
  f.box.textContent = '';
  f.current = f.ctrl.convId = f.convId;
  await f.peek();
  f.type('Xin chào');
  assert.equal(f.event('keydown'), false);
  f.type('先发这句中文');
  const {draftRevision} = await f.peek();
  await f.run('floatingBar', {visible: true, status: 'ready', waJid: f.waJid, peerJid: f.peerJid,
    sourceText: '先发这句中文', translatedText: 'Send Chinese first', draftRevision});
  f.input.find(node => node.textContent === '发原文').click();
  assert.equal((await f.peek()).bypassed, true);
  assert.equal(f.event('keydown'), false);
  f.type('排队中文');
  assert.equal(f.event('keydown'), true);
  const [firstJob] = (await f.peek()).outgoing;
  f.type('OK');
  assert.equal(f.event('keydown'), true);
  assert.equal(f.sent.length, 0);
  await f.run('outgoingResult', {id: firstJob.id, translatedText: 'Queued Chinese'});
  await f.peek();
  assert.deepEqual(f.sent, [['direct', f.convId, 'Queued Chinese'], ['direct', f.convId, 'OK']]);
  assert.equal(await f.run('hasOutgoing'), false);
});

test('desktop blocks unauthenticated IPC and detaches every old view before another member opens chat', async t => {
  const handlers = {}, views = [], notifications = [];
  const root = temp(t);
  let sessionData = {user: null};
  let accountData = account;
  let pendingSession;
  const cookies = new EventEmitter();
  const session = {fromPartition: partition => Object.assign(new EventEmitter(), {
    partition, cookies, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {}, setProxy() {}, getUserAgent: () => '',
    webRequest: {onBeforeRequest() {}},
    async fetch(url, options) {
      assert.equal(partition, 'persist:tradekit');
      if (url === origin + '/api/session') {
        assert.equal(options.credentials, 'include');
        assert.equal(options.redirect, 'error');
        assert.equal(options.cache, 'no-store');
        if (pendingSession) return pendingSession.promise;
        if (typeof sessionData === 'number') return Response.json({}, {status: sessionData});
        return Response.json(sessionData);
      }
      if (url.includes('/accounts?platform=')) return Response.json({accounts: [accountData]});
      if (url.endsWith('/register')) return Response.json({account: accountData});
      return Response.json({threads: [], mediaIds: []});
    },
  })};
  const shell = Object.assign(new EventEmitter(), {mainFrame: {url: origin}, session: new EventEmitter(),
    setWindowOpenHandler() {}, getZoomFactor: () => 1, isDestroyed: () => false, async loadURL() {},
    send(channel, value) { notifications.push([channel, value]); }});
  const win = Object.assign(new EventEmitter(), {webContents: shell, contentView: {addChildView() {}, removeChildView() {}},
    isDestroyed: () => false, isVisible: () => true, isFocused: () => true, isMinimized: () => false, getContentSize: () => [640, 480]});
  function WebContentsView({webPreferences}) {
    const fixture = liveFixture();
    const view = {setBounds() {}, setVisible(value) { this.visible = value; }};
    view.webContents = Object.assign(new EventEmitter(), fixture.page, {session: webPreferences.session,
      setWindowOpenHandler() {}, isFocused: () => false, setZoomFactor() {}, async loadURL() {},
      close() {
        assert.equal(view.visible, false);
        this.closed = true;
        this.emit('destroyed');
      }});
    views.push(view);
    return view;
  }
  await start({session, WebContentsView, BrowserWindow: function () { return win; },
    app: {async whenReady() {}, getPath: () => root, quit() {}},
    ipcMain: {handle: (name, handler) => handlers[name] = handler},
  }, loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin}));
  t.after(() => win.emit('closed'));
  const ipc = (name, value) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, value);
  const show = () => ipc('setWhatsAppLayout', {visible: true, bounds: {x: 0, y: 0, width: 300, height: 300}});
  const fill = () => ipc('fillComposer', {text: 'A-only', memberId: 'forged'});
  for (sessionData of [{user: null}, {...signedIn, openAccess: true}, 401, 503]) {
    await assert.rejects(show());
    await assert.rejects(fill());
    await assert.rejects(ipc('switchPlatform', 'meta'));
    assert.equal(views.length, 0);
    assert.deepEqual(readdirSync(root), []);
  }
  sessionData = signedIn;
  pendingSession = Promise.withResolvers();
  const staleShow = show();
  ipc('setWhatsAppLayout', {visible: false});
  pendingSession.resolve(Response.json(signedIn));
  await staleShow;
  pendingSession = null;
  assert.equal(views.length, 0);
  await show();
  await ipc('refreshSync');
  assert.equal(views[0].visible, true);
  assert.equal(ipc('getStatus').waJid, waJid);
  pendingSession = Promise.withResolvers();
  const late = fill();
  ipc('resetSession');
  assert.equal(views[0].visible, false);
  assert.equal(views[0].webContents.closed, true);
  assert.equal(ipc('getStatus').waJid, '');
  assert.deepEqual(notifications.at(-2), ['tk:activeChat', null]);
  const previous = pendingSession;
  pendingSession = null;
  sessionData = {user: {id: 'member-b', role: 'member'}};
  await show();
  assert.notEqual(views[1].webContents.session.partition, views[0].webContents.session.partition);
  assert.equal(ipc('getStatus').pendingQueue, 0);
  previous.resolve(Response.json({}, {status: 401}));
  await assert.rejects(late);
  assert.equal(views[1].visible, true);
  sessionData = 401;
  await assert.rejects(fill());
  assert.equal(views[1].visible, false);
  sessionData = signedIn;
  await show();
  sessionData = {user: {id: 'member-b', role: 'member'}};
  await assert.rejects(show(), /登录已变更/);
  assert.equal(views.at(-1).visible, false);
  sessionData = signedIn;
  for (const revoked of [{...account, status: 'disabled'}, {...account, memberId: 'member-b'}]) {
    accountData = account;
    await ipc('resetSlot', {slot: 'primary', platform: 'whatsapp'});
    await show();
    await ipc('refreshSync');
    accountData = revoked;
    const failedSync = await ipc('refreshSync');
    assert.equal(failedSync.waState, 'error');
    assert.equal(failedSync.slotRecovery?.reason, 'account_disabled');
    assert.equal(views.at(-1).visible, false);
    assert.equal(views.at(-1).webContents.closed, true);
    const count = views.length;
    await show();
    assert.equal(views.length, count);
    assert.equal(ipc('getStatus').slotRecovery?.reason, 'binding_mismatch');
  }
});

test('desktop keeps live view on transient /api/session failures and restores layout after auth reset', async t => {
  const handlers = {}, views = [];
  const root = temp(t);
  let sessionMode = signedIn;
  let syncCalls = 0;
  const session = {fromPartition: partition => Object.assign(new EventEmitter(), {
    partition, cookies: new EventEmitter(), setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {},
    setProxy() {}, getUserAgent: () => '', webRequest: {onBeforeRequest() {}},
    async fetch(url) {
      if (url === origin + '/api/session') {
        if (sessionMode instanceof Error) throw sessionMode;
        if (typeof sessionMode === 'number') return Response.json({}, {status: sessionMode});
        return Response.json(sessionMode);
      }
      if (url.includes('/accounts?platform=')) return Response.json({accounts: [account]});
      if (url.endsWith('/register')) return Response.json({account});
      if (url.endsWith('/sync')) syncCalls++;
      return Response.json({threads: [], mediaIds: []});
    },
  })};
  const shell = Object.assign(new EventEmitter(), {mainFrame: {url: origin}, session: new EventEmitter(),
    setWindowOpenHandler() {}, getZoomFactor: () => 1, isDestroyed: () => false, async loadURL() {}, send() {}});
  const win = Object.assign(new EventEmitter(), {webContents: shell, contentView: {addChildView() {}, removeChildView() {}},
    isDestroyed: () => false, isVisible: () => true, isFocused: () => true, isMinimized: () => false, getContentSize: () => [640, 480]});
  function WebContentsView({webPreferences}) {
    const fixture = liveFixture();
    const view = {fixture, setBounds(rect) { this.rect = rect; }, setVisible(value) { this.visible = value; }};
    view.webContents = Object.assign(new EventEmitter(), fixture.page, {session: webPreferences.session,
      setWindowOpenHandler() {}, isFocused: () => false, setZoomFactor() {}, async loadURL() {},
      close() {
        assert.equal(view.visible, false);
        this.closed = true;
        this.emit('destroyed');
      }});
    views.push(view);
    return view;
  }
  await start({session, WebContentsView, BrowserWindow: function () { return win; },
    app: {async whenReady() {}, getPath: () => root, quit() {}},
    ipcMain: {handle: (name, handler) => handlers[name] = handler},
  }, loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin}));
  t.after(() => win.emit('closed'));
  const ipc = (name, value) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, value);
  await ipc('setWhatsAppLayout', {visible: true, bounds: {x: 0, y: 0, width: 320, height: 300}});
  await ipc('refreshSync');
  assert.equal(views.length, 1);
  assert.equal(views[0].visible, true);
  assert.equal(ipc('getStatus').waState, 'ready');
  const target = {text: 'Please confirm', platform: 'whatsapp', waJid, peerJid, slot: 'primary', pageId: ''};
  const {fixture, webContents} = views[0];
  let inserts = 0;
  webContents.insertText = async () => {
    inserts++;
    fixture.box.textContent = 'user edited';
  };
  for (const field of ['platform', 'waJid', 'slot', 'pageId', 'peerJid', 'draftRevision']) {
    assert.equal((await ipc('fillComposer', {...target, [field]: 'wrong'})).ok, false, field);
  }
  assert.equal(inserts, 0);
  assert.equal((await ipc('fillComposer', target)).ok, false);
  assert.equal(inserts, 1);
  assert.equal(fixture.box.textContent, 'user edited');
  assert.equal((await ipc('fillComposer', target)).ok, false);
  assert.equal(inserts, 1);
  fixture.box.textContent = '';
  webContents.insertText = async text => {
    fixture.box.textContent = text;
    fixture.target.id = 'changed@c.us';
  };
  assert.equal((await ipc('fillComposer', target)).ok, false);
  assert.equal(fixture.box.textContent, target.text);
  assert.equal(fixture.target.sends, 0);
  fixture.target.id = peerJid;
  fixture.box.textContent = '';
  webContents.insertText = async text => { fixture.box.textContent = text; };
  win.isFocused = () => false;
  assert.equal((await ipc('fillComposer', target)).ok, false);
  assert.equal(fixture.box.textContent, '');
  win.isFocused = () => true;
  assert.equal((await ipc('fillComposer', target)).ok, true);
  assert.equal(fixture.box.textContent, target.text);
  assert.equal(fixture.target.sends, 0);
  const syncsBeforeBlip = syncCalls;

  for (const transient of [503, new TypeError('network down')]) {
    sessionMode = transient;
    await assert.rejects(ipc('refreshSync'));
    views[0].webContents.emit('did-finish-load');
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(views.length, 1);
    assert.equal(views[0].visible, true);
    assert.notEqual(views[0].webContents.closed, true);
    assert.equal(ipc('getStatus').waState, 'ready');
    assert.ok(ipc('getStatus').lastError);
    assert.equal(syncCalls, syncsBeforeBlip);
  }

  sessionMode = signedIn;
  await ipc('refreshSync');
  assert.equal(views.length, 1);
  assert.equal(views[0].visible, true);
  assert.equal(ipc('getStatus').lastError, '');
  assert.equal(ipc('getStatus').accountStatus, 'active');

  sessionMode = 401;
  await assert.rejects(ipc('refreshSync'));
  assert.equal(views[0].visible, false);
  assert.equal(views[0].webContents.closed, true);
  assert.equal(ipc('getStatus').waState, 'idle');

  sessionMode = signedIn;
  await ipc('refreshSync');
  assert.equal(views.length, 2);
  assert.equal(views[1].visible, true);
  assert.equal(views[1].rect.width, 320);

  await ipc('setWhatsAppLayout', {visible: false, bounds: null});
  sessionMode = 403;
  await assert.rejects(ipc('refreshSync'));
  assert.equal(views[1].webContents.closed, true);
  sessionMode = signedIn;
  await ipc('refreshSync');
  assert.equal(views.length, 3);
  assert.equal(views[2].visible, false);
});

test('standalone starts before shell navigation and waits for teardown on quit', async t => {
  const app = new EventEmitter(), events = [];
  const local = 'http://127.0.0.1:43321';
  const {win, ipc} = await switchingFixture(t, {
    config: {standalone: true}, app, quit() { events.push('quit'); },
    async launch() {
      events.push('start');
      return {origin: local, async stop() { events.push('stopping'); await delay(5); events.push('stopped'); }};
    },
  });
  assert.equal(win.webContents.mainFrame.url, local + '/');
  assert.deepEqual(ipc('getAppInfo'), {name: 'Vela', platform: process.platform, standalone: true, serverOrigin: local});
  app.emit('before-quit', {preventDefault() { events.push('prevent'); }});
  assert.equal(win.closed, true);
  win.emit('closed');
  await delay(20);
  assert.deepEqual(events, ['start', 'prevent', 'stopping', 'stopped', 'quit']);
});

test('window theme and app info use the guarded shell bridge', async t => {
  const {ipc, win} = await switchingFixture(t);
  assert.deepEqual(ipc('getAppInfo'), {name: 'Vela', platform: process.platform, standalone: false, serverOrigin: origin});
  const updates = [];
  win.setTitleBarOverlay = options => updates.push(options);
  ipc('setWindowTheme', 'dark');
  ipc('setWindowTheme', 'light');
  assert.throws(() => ipc('setWindowTheme', 'blue'));
  assert.deepEqual(updates, process.platform === 'win32' ? [
    {color: '#141922', symbolColor: '#e6edf3', height: 36},
    {color: '#f7f8fa', symbolColor: '#213044', height: 36},
  ] : []);
});

async function switchingFixture(t, overrides = {}) {
  const handlers = {}, sessions = new Map(), views = [], prompts = [], events = [], registrations = [];
  const root = temp(t, () => win.emit('closed'));
  const slotFile = join(root, 'slots.json');
  writeFileSync(slotFile, '["primary"]');
  const originPage = session => Object.assign(new EventEmitter(), {
    session, setWindowOpenHandler() {}, isDestroyed: () => false, isFocused: () => false,
    getURL() { return this.mainFrame.url; },
    async loadURL(url) { this.loads = (this.loads ?? 0) + 1; this.mainFrame.url = url; }, setZoomFactor(value) { this.zoom = value; },
    close() { this.closed = true; this.emit('destroyed'); },
  });
  const shell = Object.assign(originPage(new EventEmitter()), {mainFrame: {url: origin}, getZoomFactor: () => 1,
    send: (name, data) => events.push([name, data])});
  const win = Object.assign(new EventEmitter(), {webContents: shell, contentView: {addChildView() {}, removeChildView() {}},
    isDestroyed: () => false, isVisible: () => true, isFocused: () => true, isMinimized: () => false,
    getContentSize: () => [640, 480], close() { this.closed = true; }});
  const session = {fromPartition(partition) {
    if (!sessions.has(partition)) sessions.set(partition, Object.assign(new EventEmitter(), {
      partition, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
      setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {}, setProxy() {}, getUserAgent: () => '',
      webRequest: {onBeforeRequest() {}},
      async fetch(url, {body}) {
        if (overrides.fetch) {
          const result = await overrides.fetch(url);
          if (result) return result;
        }
        if (url.endsWith('/api/session')) return Response.json(signedIn);
        if (url.includes('/accounts?platform=')) return Response.json({accounts: [account]});
        if (url.endsWith('/register')) {
          const data = JSON.parse(body);
          registrations.push(data);
          return Response.json({account: {...account, ...data}});
        }
        return Response.json({threads: [], mediaIds: []});
      },
    }));
    return sessions.get(partition);
  }};
  function WebContentsView({webPreferences}) {
    const ses = webPreferences.session;
    const fixture = ses.partition.startsWith('persist:zalo-') ? zaloFixture()
      : ses.partition.startsWith('persist:meta-') ? metaFixture() : liveFixture();
    const page = Object.assign(originPage(ses), fixture.page);
    const visibility = [];
    const view = {fixture, webPreferences, webContents: page, visibility, setBounds(rect) { this.rect = rect; }, setVisible(on) { visibility.push(on); this.visible = on; }};
    views.push(view);
    return view;
  }
  await start({session, WebContentsView, BrowserWindow: function ({webPreferences}) { win.preferences = webPreferences; return win; },
    app: Object.assign(overrides.app ?? {}, {async whenReady() {}, getPath: () => root, quit: overrides.quit ?? (() => {})}),
    dialog: {async showMessageBox(_win, prompt) { prompts.push(prompt); return {response: 0}; }},
    ipcMain: {handle: (name, handler) => handlers[name] = handler},
  }, {...loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin}), ...overrides.config}, undefined, overrides.launch);
  const ipc = (name, value) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, value);
  const layout = platform => ipc('setWhatsAppLayout', {platform, visible: true, bounds: {x: 2, y: 1, width: 400, height: 400}});
  return {root, slotFile, views, events, registrations, prompts, win, ipc, layout};
}

test('resident slots keep their original page, composer and chat without reloading', async t => {
  const {ipc, layout, views} = await switchingFixture(t);
  await layout('whatsapp');
  const first = await ipc('refreshSync');
  await views[0].fixture.peek();
  views[0].fixture.input('保留草稿');
  const second = await ipc('addSlot');
  assert.equal(second.activeChat, null);
  assert.equal(views[0].visible, false);
  for (const slot of ['primary', second.slot, 'primary']) {
    const switched = ipc('switchSlot', slot);
    assert.equal(ipc('getStatus').slot, slot);
    const status = await switched;
    assert.equal(status.activeChat?.peerJid, slot === 'primary' ? first.activeChat.peerJid : undefined);
    if (status.activeChat) assert.equal(status.activeChat.switchSeq, status.switchSeq);
  }
  assert.equal(views[0].fixture.box.textContent, '保留草稿');
  assert.deepEqual(views.map(v => [v.webContents.loads, !!v.webContents.closed, v.visible]), [[1, false, true], [1, false, false]]);
});

test('resident platform switch does not wait for session or account I/O and rechecks revoked bindings after 30 s', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 100000});
  const gate = Promise.withResolvers();
  const requests = [];
  let delayed = false;
  const {ipc, layout, views} = await switchingFixture(t, {
    fetch(url) {
      requests.push(url);
      if (delayed && url.endsWith('/api/session')) return gate.promise;
      if (delayed && url.endsWith('accounts?platform=whatsapp')) {
        return Response.json({accounts: [{...account, status: 'disabled'}]});
      }
    },
  });
  await layout('whatsapp');
  await ipc('refreshSync');
  await ipc('switchPlatform', 'zalo');
  requests.length = 0;
  t.mock.timers.tick(29999);
  await ipc('switchPlatform', 'whatsapp');
  assert.deepEqual(requests, []);
  await ipc('switchPlatform', 'zalo');
  t.mock.timers.tick(1);
  delayed = true;
  const switched = ipc('switchPlatform', 'whatsapp');
  assert.equal(views[0].visible, true);
  assert.equal(views[1].visible, false);
  assert.equal((await switched).platform, 'whatsapp');
  await flushMeta();
  assert.ok(requests.some(url => url.endsWith('/api/session')));
  gate.resolve(Response.json(signedIn));
  await flushMeta();
  assert.ok(requests.some(url => url.endsWith('accounts?platform=whatsapp')));
  assert.equal(ipc('getStatus').waState, 'error');
  assert.equal(ipc('getStatus').slotRecovery?.reason, 'binding_mismatch');
  assert.equal(views[0].webContents.closed, true);
  assert.equal(views[0].visible, false);
});

test('LRU skips pending sends and evicts the oldest idle background slot', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 100000});
  const {ipc, layout, views} = await switchingFixture(t, {config: {maxLiveViews: 3}});
  await ipc('switchPlatform', 'zalo');
  await layout('zalo');
  const f = views[0].fixture;
  await f.peek();
  f.type('请报价');
  assert.ok(f.event('keydown'));
  assert.equal(await f.run('hasOutgoing'), true);
  t.mock.timers.tick(1);
  const second = await ipc('addSlot');
  t.mock.timers.tick(1);
  const third = await ipc('addSlot');
  t.mock.timers.tick(1);
  await ipc('switchSlot', second.slot);
  t.mock.timers.tick(1);
  await ipc('addSlot');
  await flushMeta();
  assert.deepEqual(views.map(v => !!v.webContents.closed), [false, false, true, false]);
  assert.equal(ipc('getStatus').liveViews.length, 3);
  assert.ok(!ipc('getStatus').liveViews.some(v => v.slot === third.slot));
  assert.equal(await f.run('hasOutgoing'), true);
});

test('when every eviction candidate has outgoing work the live limit stays soft', async t => {
  const {ipc, layout, views} = await switchingFixture(t, {config: {maxLiveViews: 1}});
  await ipc('switchPlatform', 'zalo');
  await layout('zalo');
  const f = views[0].fixture;
  await f.peek();
  f.type('待发送');
  assert.ok(f.event('keydown'));
  await ipc('addSlot');
  await flushMeta();
  assert.equal(ipc('getStatus').liveViews.length, 2);
  assert.ok(views.every(view => !view.webContents.closed));
  assert.equal(await f.run('hasOutgoing'), true);
  await ipc('switchSlot', 'primary');
  await flushMeta();
  assert.equal(ipc('getStatus').liveViews.length, 1);
  assert.ok(views[0].visible);
  assert.ok(views[1].webContents.closed);
});

test('liveViews broadcasts hidden load progress and only chat views disable background throttling', async t => {
  const {ipc, layout, views, events, win} = await switchingFixture(t);
  await layout('whatsapp');
  assert.equal(win.preferences.backgroundThrottling, undefined);
  assert.equal(securePreferences.backgroundThrottling, undefined);
  assert.deepEqual(views[0].webPreferences, {...securePreferences, backgroundThrottling: false, session: views[0].webContents.session});
  await ipc('switchPlatform', 'zalo');
  await ipc('refreshSync');
  views[0].webContents.emit('did-finish-load');
  const status = events.filter(([channel]) => channel === 'tk:status').at(-1)[1];
  assert.deepEqual(status.liveViews, [
    {platform: 'whatsapp', slot: 'primary', waState: 'loading', warm: true, active: false, waJid: '', accountName: ''},
    {platform: 'zalo', slot: 'primary', waState: 'ready', warm: true, active: true, waJid: status.waJid, accountName: 'Minh'},
  ]);
  assert.deepEqual(ipc('getStatus').liveViews, status.liveViews);
});

test('desktop lazily retains both platforms, scopes slots and checks inactive Zalo sends on close', async t => {
  const {root, slotFile, views, events, registrations, prompts, win, ipc, layout} = await switchingFixture(t);
  assert.equal(views.length, 0);
  await layout('whatsapp');
  assert.equal(views.length, 1);
  assert.equal(views[0].webContents.session.partition, 'persist:wa-' + ownerDir + '-primary');
  await assert.rejects(ipc('switchPlatform', 'other'), /平台无效/);
  const switching = ipc('switchPlatform', 'zalo');
  const firstLayout = ipc('setWhatsAppLayout', {platform: 'zalo', visible: true, bounds: {x: 10, y: 1, width: 300, height: 400}});
  assert.equal((await switching).platform, 'zalo');
  await firstLayout;
  assert.equal(views.length, 2);
  assert.equal(views[0].visible, false);
  const zalo = views[1];
  assert.equal(zalo.rect.width, 300);
  assert.equal(zalo.webContents.session.partition, 'persist:zalo-' + ownerDir + '-primary');
  assert.equal(zalo.webContents.mainFrame.url, zaloOrigin);
  zalo.webContents.emit('dom-ready');
  assert.ok(zalo.fixture.styles['tk-zalo-promo-style']);
  await layout('zalo');
  await ipc('setWhatsAppLayout', {platform: 'whatsapp', visible: false});
  assert.ok(zalo.visible);
  await ipc('setWhatsAppLayout', {visible: false, bounds: null});
  assert.equal(zalo.visible, false);
  assert.equal(zalo.fixture.blur, 1);
  await layout('zalo');
  assert.ok(zalo.visible);
  await ipc('refreshSync');
  assert.equal((await ipc('getStatus')).accountName, 'Minh');
  assert.deepEqual(registrations[0], {waJid: zalo.fixture.waJid, displayPhone: '', label: 'Minh'});
  const hash = createHash('sha256').update(JSON.stringify([scopedPartitionForSlot(owner, 'primary', 'zalo'), zalo.fixture.waJid])).digest('hex');
  assert.ok(readdirSync(root).includes(hash));
  assert.equal((await ipc('fillComposer', {peerJid: zalo.fixture.peerJid, text: 'Xin chào'})).ok, true);
  assert.equal((await zalo.fixture.run('verifyFill',
    {waJid: zalo.fixture.waJid, peerJid: zalo.fixture.peerJid, args: ['Xin']})).ok, false);
  assert.equal(zalo.fixture.text, 'Xin chào');
  await ipc('switchPlatform', 'whatsapp');
  assert.equal(zalo.fixture.blur, 2);
  assert.ok(events.filter(([name, data]) => name === 'tk:activeChat' && data).every(([, data]) => Boolean(data.platform)));
  assert.equal(zalo.webContents.closed, undefined);
  assert.equal(zalo.visible, false);
  assert.ok(views[0].visible);
  await ipc('setWhatsAppZoom', 1.1);
  assert.equal(zalo.webContents.zoom, 1.1);
  assert.equal(views[0].webContents.zoom, 1.1);
  await ipc('switchPlatform', 'zalo');
  assert.equal(views.length, 2);
  assert.equal(events.filter(([name]) => name === 'tk:status').at(-1)[1].platform, 'zalo');
  const back = ipc('getStatus');
  assert.equal(back.activeChat.platform, 'zalo');
  assert.equal(back.activeChat.switchSeq, back.switchSeq);
  assert.equal(back.activeChat.slot, 'primary');
  assert.equal(back.activeChat.generation, back.generation);
  win.emit('minimize');
  assert.equal(zalo.fixture.blur, 3);
  const another = await ipc('addSlot');
  assert.equal(another.slots.length, 2);
  assert.equal(zalo.webContents.closed, undefined);
  assert.equal(zalo.visible, false);
  assert.deepEqual(JSON.parse(readFileSync(join(root, ownerDir, 'zalo-slots.json'), 'utf8')), ['primary', another.slot]);
  assert.equal(readFileSync(slotFile, 'utf8'), '["primary"]');
  const next = views[2].fixture;
  await next.peek();
  next.type('请报价');
  next.event('keydown');
  assert.equal((await ipc('switchSlot', 'primary')).slot, 'primary');
  assert.equal(await next.run('hasOutgoing'), true);
  await ipc('switchPlatform', 'whatsapp');
  win.emit('close', {preventDefault() {}});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompts.length, 1);
  assert.equal(win.closed, undefined);
  win.emit('closed');
  assert.ok(views.every(view => view.webContents.closed));
});

async function pollingFixture(t) {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 100000});
  const f = liveFixture();
  const calls = [];
  const handlers = {};
  const session = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {}, setProxy() {}, getUserAgent: () => '',
    webRequest: {onBeforeRequest() {}},
    async fetch(url, {body}) {
      const path = new URL(url).pathname.split('/').at(-1);
      if (path === 'session') return Response.json(signedIn);
      if (path === 'accounts') return Response.json({accounts: [account]});
      calls.push({path, body: body && JSON.parse(body)});
      if (path === 'register') return f.offline ? Response.json({error: 'offline'}, {status: 503}) : Response.json({account});
      if (path === 'sync') return Response.json({mediaIds: []});
      if (path === 'lookup') return Response.json({}, {status: 404});
      if (path === 'threads') return Response.json({threads: [{id: 'thread', waAccountId: account.id, peerJid}]});
      if (path === 'messages') return Response.json({messages: [{...message, threadId: 'thread', direction: 'in', id: 'm'}]});
      if (path === 'translate' && calls.at(-1).body?.mode === 'draft' && f.translate) return f.translate();
      return Response.json({translatedText: '你好'});
    },
  });
  const webContents = data => Object.assign(new EventEmitter(), {session, setWindowOpenHandler() {}, isDestroyed: () => false,
    async loadURL() {}, ...data});
  const shell = webContents({mainFrame: {url: origin}, getZoomFactor: () => 1, send() {}});
  const page = webContents({...f.page, isFocused: () => false, setZoomFactor() {}, close() {}});
  const win = Object.assign(new EventEmitter(), {webContents: shell, contentView: {addChildView() {}, removeChildView() {}},
    isDestroyed: () => false, isVisible: () => true, isFocused: () => true, isMinimized: () => false, getContentSize: () => [640, 480]});
  const root = temp(t, () => win.emit('closed'));
  f.closeWindow = () => win.emit('close', {preventDefault() {}});
  f.prompts = [];
  win.close = () => { f.closed = true; };
  f.target.msgs = {_models: [{id: {id: 'M1', fromMe: false, remote: peerJid}, type: 'chat', body: 'hello', t: 1700000000}]};
  const ipc = (name, value) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, value);
  await start({
    app: {async whenReady() {}, getPath: () => root, quit() {}}, session: {fromPartition: () => session},
    BrowserWindow: function () { return win; },
    dialog: {async showMessageBox(_win, prompt) { f.prompts.push(prompt); return {response: f.exitChoice ?? 0}; }},
    WebContentsView: function () { return {webContents: page, setBounds() {}, setVisible() {}}; },
    ipcMain: {handle: (name, handler) => handlers[name] = handler},
  }, loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin}));
  await ipc('setWhatsAppLayout', {visible: true, bounds: {x: 0, y: 0, width: 400, height: 400}});
  const advance = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  page.emit('did-finish-load');
  await advance(0);
  await advance(500);
  calls.length = 0;
  return {f, win, page, calls, advance, ipc, retry: () => f.bubble.find(el => el.className === 'tk-inline-tr-retry').click()};
}

test('slot switching cannot discard the queue when the page status check fails', async t => {
  const {f, ipc} = await pollingFixture(t);
  f.modules.WAWebSendTextMsgChatAction = {sendTextMsgToChat() {}};
  f.input('报价');
  f.enter();
  const read = f.page.mainFrame.executeJavaScript;
  f.page.mainFrame.executeJavaScript = async () => { throw new Error('frame not ready'); };
  assert.equal((await ipc('switchSlot', 'primary')).slot, 'primary');
  f.page.mainFrame.executeJavaScript = read;
  assert.equal(await runWhatsApp(f.page, 'hasOutgoing'), true);
});

test('the desktop heartbeat transfers the live preview to an authorized send without a second request', async t => {
  const {f, calls, advance, ipc} = await pollingFixture(t);
  const sent = [];
  f.modules.WAWebSendTextMsgChatAction = {async sendTextMsgToChat(chat, text) { sent.push([chat.id, text]); }};
  const pending = Promise.withResolvers();
  f.translate = () => pending.promise;
  f.input('给我报价');
  await advance(150);
  await advance(200);
  assert.equal(calls.filter(c => c.body?.mode === 'draft').length, 1);
  assert.equal(f.enter(), true);
  assert.equal(f.box.textContent, '');
  await advance(150);
  assert.equal((await ipc('switchSlot', 'primary')).slot, 'primary');
  const another = await ipc('addSlot');
  assert.equal(another.slots.length, 2);
  assert.equal((await ipc('switchSlot', 'primary')).slot, 'primary');
  f.closeWindow();
  await advance(0);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.closed, undefined);
  f.input('下一句');
  pending.resolve(Response.json({translatedText: 'Please quote'}));
  await advance(0);
  assert.deepEqual(sent, [[peerJid, 'Please quote']]);
  assert.equal(f.box.textContent, '下一句');
  assert.equal(calls.filter(c => c.body?.mode === 'draft').length, 1);
  f.closeWindow();
  await advance(0);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.closed, true);
});

test('preview edit is retained, native rejection never falls through and a late result cannot be replayed', async () => {
  const f = sendFixture();
  await f.peek();
  let submissions = 0;
  f.modules.WAWebSendTextMsgChatAction.sendTextMsgToChat = async (chat, text) => {
    submissions++;
    assert.equal(text, 'Edited');
    return false;
  };
  f.input('你好');
  await f.push('ready');
  f.bar().children[0].click();
  const editor = f.bar().children[0];
  editor.value = 'Edited';
  f.enter({target: editor});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 1);
  assert.match(f.main.textContent, /发送失败/);
  f.press('重发');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 2);
  assert.equal(f.target.sends, 0);
  f.press('删除');
  f.input('稍后回复');
  f.enter();
  const [job] = (await f.peek()).outgoing;
  f.target.now += 35001;
  await f.peek();
  assert.match(f.main.textContent, /翻译超时/);
  await f.complete(job, 'Late');
  assert.equal(submissions, 2);
});

test('one retry under continuous registration 503 causes only one poll in 1400ms and no later forced replay', async t => {
  const {f, calls, advance, ipc, retry} = await pollingFixture(t);
  f.offline = true;
  retry();
  for (const ms of [250, 250, 250, 250, 250, 150]) await advance(ms);
  assert.deepEqual(calls.map(call => call.path), ['register']);
  f.offline = false;
  await ipc('refreshSync');
  assert.equal(calls.some(call => call.body?.force), false);
  retry();
  await advance(250);
  assert.equal(calls.filter(call => call.body?.force).length, 1);
});

test('a config change does not discard retries drained by an in-flight heartbeat', async t => {
  const {f, calls, advance, ipc, retry} = await pollingFixture(t);
  const execute = f.page.mainFrame.executeJavaScript;
  const paused = Promise.withResolvers();
  f.page.mainFrame.executeJavaScript = async script => {
    const result = await execute(script);
    if (result?.retranslateRequests?.length) await paused.promise;
    return result;
  };
  retry();
  await advance(250);
  await ipc('setSendTranslateConfig', {enabled: true, targetLang: 'vi', tone: 'formal'});
  paused.resolve();
  await advance(0);
  assert.equal(calls.filter(call => call.body?.force).length, 1);
});

test('fillActiveComposer waits for async Lexical commit without false error or duplicate insert', async () => {
  const {page, box} = pageFixture();
  const chat = {id: peerJid, msgs: {_models: []}};
  let execCalls = 0;
  const document = {
    querySelector: sel => sel === '#pane-side' ? {} : sel.includes('footer') ? box : null,
    execCommand(cmd, _ui, value) {
      if (cmd !== 'insertText') return false;
      execCalls++;
      setTimeout(() => { box.textContent = value + '\u200b'; }, 35);
      return true;
    },
  };
  const modules = {
    WAWebUserPrefsMeUser: {getMaybeMePnUser: () => waJid},
    WAWebChatCollection: {ChatCollection: {_models: [chat], getActive: () => chat}},
    WAWebMsgCollection: {MsgCollection: {}},
  };
  const context = {
    location: {origin: waOrigin}, window: {require: name => modules[name]}, document, setTimeout,
    InputEvent: class { constructor(type) { this.type = type; } },
  };
  const asyncPage = {
    isDestroyed: () => false, isLoadingMainFrame: () => false,
    mainFrame: {url: waOrigin, executeJavaScript: script => runInNewContext(script, context)},
  };
  const res = await runWhatsApp(asyncPage, 'fill', {waJid, peerJid, args: ['Bạn đang làm gì vậy?']});
  assert.deepEqual({...res}, {ok: true});
  assert.equal(execCalls, 1);
  assert.equal(box.textContent, 'Bạn đang làm gì vậy?\u200b');
  assert.ok(page);
});

test('floating bar copies flex footer order and z-index so it stays docked above the composer', async () => {
  const f = liveFixture();
  const origExec = f.page.mainFrame.executeJavaScript;
  const styles = new Map([[f.footer, {position: 'relative', order: '3'}], [f.main, {flexDirection: 'column'}]]);
  await f.page.mainFrame.executeJavaScript('window.getComputedStyle = el => ({position: el.tag === "footer" ? "relative" : "static", order: el.tag === "footer" ? "3" : "0", flexDirection: "column"})');
  await f.peek();
  f.input('你是书');
  await f.push('ready', {sourceText: '你是书', translatedText: 'You are a book'});
  const bar = f.bar();
  assert.ok(bar);
  assert.match(bar.style.cssText, /position:relative/);
  assert.match(bar.style.cssText, /z-index:200/);
  assert.match(bar.style.cssText, /order:3/);
  assert.ok(origExec && styles.size === 2);
});

test('runWhatsApp uses tiny fast-path scripts after bootstrap and recovers automatically after reload', async () => {
  const f = liveFixture();
  const lengths = [];
  const origExec = f.page.mainFrame.executeJavaScript;
  f.page.mainFrame.executeJavaScript = script => {
    lengths.push(script.length);
    return origExec(script);
  };
  await f.peek();
  await f.peek();
  assert.ok(lengths[0] > 10000);
  assert.ok(lengths[1] < 1000);
  // Simulate a page reload wiping window state and DOM listeners while keeping the same mainFrame reference.
  for (const key of Object.keys(f.listeners)) delete f.listeners[key];
  await origExec('delete window[Symbol.for("TradeKit.waWatch.v1")]');
  const recovered = await f.peek();
  assert.equal(recovered.waState, 'ready');
  assert.ok(lengths.at(-1) > 10000);
});

test('typing does not trigger poll, Enter wakes immediately and repeated sends hit draft cache', async t => {
  const {f, page, calls, advance} = await pollingFixture(t);
  const sent = [];
  f.modules.WAWebSendTextMsgChatAction = {async sendTextMsgToChat(chat, text) { sent.push([chat.id, text]); }};
  f.translate = () => Response.json({translatedText: 'Price confirmed'});
  f.input('价格确认');
  await advance(120);
  assert.equal(calls.some(c => c.path === 'register' || c.path === 'sync'), false);
  assert.equal(f.enter(), true);
  // Simulate Electron before-input-event wakeup on Enter (12ms) without waiting for the 80ms heartbeat.
  page.emit('before-input-event', {}, {type: 'keyDown', key: 'Enter', shift: false, control: false, alt: false, meta: false});
  await advance(15);
  assert.deepEqual(sent, [[peerJid, 'Price confirmed']]);
  assert.equal(calls.filter(c => c.body?.mode === 'draft').length, 1);
  // Sending the same phrase again hits DraftTranslateController cache with zero extra draft requests.
  f.input('价格确认');
  assert.equal(f.enter(), true);
  page.emit('before-input-event', {}, {type: 'keyDown', key: 'Enter', shift: false, control: false, alt: false, meta: false});
  await advance(15);
  assert.deepEqual(sent, [[peerJid, 'Price confirmed'], [peerJid, 'Price confirmed']]);
  assert.equal(calls.filter(c => c.body?.mode === 'draft').length, 1);
});

test('active account and thread caches skip redundant roundtrips and translateActive emits progressive updates', async t => {
  const {f, calls, advance} = await pollingFixture(t);
  // New incoming message within 10s reuses active account & threadId without re-calling register or threads.
  f.target.msgs._models.push({id: {id: 'M2', fromMe: false, remote: peerJid}, type: 'chat', body: 'hi again', t: 1700000010});
  f.all.emit('add');
  await advance(120);
  assert.equal(calls.some(c => c.path === 'register'), false);
  assert.equal(calls.some(c => c.path === 'threads'), false);
  // translateActive invokes onUpdate as each worker completes.
  const updates = [];
  const messages = [
    {...message, externalMsgId: 'P1', bodyText: 'one'},
    {...message, externalMsgId: 'P2', bodyText: 'two'},
  ];
  const req = async (path, body) => {
    if (path !== 'translate') return {messages: messages.map((m, i) => ({...m, id: 'id-' + i, threadId: 't1', direction: 'in'}))};
    return {translatedText: '译' + body.messageId, sourceLang: 'en'};
  };
  await translateActive(req, {threadId: 't1', peerJid}, {messages}, () => true, {
    concurrency: 1,
    onUpdate: list => updates.push(list.length),
  });
  assert.deepEqual(updates, [1, 2]);
});

test('Lexical ignored execCommand delete falls back to native selectAll+delete and submits without error', async t => {
  const {f, page, advance} = await pollingFixture(t);
  const sent = [];
  f.modules.WAWebSendTextMsgChatAction = {async sendTextMsgToChat(chat, text) { sent.push([chat.id, text]); }};
  f.translate = () => Response.json({translatedText: 'What do you mean?'});
  // Simulate real WhatsApp Web Lexical where in-page execCommand('delete') does not clear DOM,
  // while Electron native page.selectAll() + page.delete() clears asynchronously.
  f.document.execCommand = () => false;
  f.document.activeElement = f.box;
  await f.page.mainFrame.executeJavaScript('window.getSelection = () => ({selectAllChildren() {}, removeAllRanges() {}, addRange() {}})');
  let nativeDeleted = 0;
  page.insertText = async () => {};
  page.selectAll = () => {};
  page.delete = () => {
    nativeDeleted++;
    queueMicrotask(() => { f.box.textContent = ''; });
  };
  await advance(80);
  f.input('你是什么意思');
  assert.equal(f.enter(), true);
  // Not rejected with '输入框未清空'; waiting for native clear instead.
  assert.doesNotMatch(f.main.textContent, /输入框未清空/);
  // Duplicate Enter while pending clear is ignored cleanly without double-send.
  assert.equal(f.enter(), true);
  page.emit('before-input-event', {}, {type: 'keyDown', key: 'Enter', shift: false, control: false, alt: false, meta: false});
  await advance(15);
  await advance(0);
  assert.equal(nativeDeleted, 1);
  assert.equal(f.box.textContent, '');
  assert.deepEqual(sent, [[peerJid, 'What do you mean?']]);
  assert.doesNotMatch(f.main.textContent, /输入框未清空/);
});

test('missed Windows IME compositionend recovers on Enter with isComposing=false and never leaks raw Chinese', async () => {
  const f = sendFixture();
  await f.peek();
  f.input('我们希望给你一个最优惠的报价');
  // Simulate compositionstart whose compositionend never fired before a real Enter (isComposing: false).
  f.box.dispatchEvent({type: 'compositionstart'});
  assert.equal(f.enter({isComposing: false, keyCode: 13}), true);
  const [job] = (await f.peek()).outgoing;
  assert.equal(job.sourceText, '我们希望给你一个最优惠的报价');
  assert.equal(f.sent.length, 0);
  await f.complete(job, 'We hope to offer you our best quote');
  assert.equal(f.sent[0].text, 'We hope to offer you our best quote');
});

test('stale clear-failure notice disappears when user edits the composer again', async () => {
  const f = liveFixture();
  f.modules.WAWebSendTextMsgChatAction = {async sendTextMsgToChat() {}};
  f.document.execCommand = () => false;
  f.document.activeElement = f.box;
  await f.page.mainFrame.executeJavaScript('window.getSelection = () => ({selectAllChildren() {}})');
  await runWhatsApp(f.page, 'peek', {nativeCommit: false,
    sendConfig: {enabled: true, waJid, peerJid, threadId: 't1', targetLang: 'en', resolvedLang: 'en', tone: 'standard', targetLangLabel: '英语'}});
  f.input('测试提示');
  f.enter();
  assert.match(f.main.textContent, /输入框未清空/);
  f.input('重新输入');
  assert.doesNotMatch(f.main.textContent, /输入框未清空/);
});

test('Meta session limits main frames, popup ownership, in-place verification and download chains', async () => {
  assert.equal(partitionForSlot('primary', 'meta'), 'persist:meta-primary');
  assert.throws(() => partitionForSlot('primary', 'other'), /账号分区无效/);
  assert.throws(() => partitionForSlot('../primary', 'meta'));
  const login = metaLoginPopupPrefix + '?x=1';
  const verify = 'https://www.facebook.com/two_step_verification/';
  assert.ok(isAllowedMetaLoginPopupUrl(login));
  assert.ok(isMetaInPlaceUrl(verify));
  assert.ok(isMetaInPlaceUrl('https://web.messenger.com/'));
  assert.ok(!isAllowedMetaLoginPopupUrl(verify));
  assert.ok(!isAllowedMetaLoginPopupUrl(metaLoginPopupPrefix + '../../evil'));
  assert.ok(!isMetaInPlaceUrl('https://auth.meta.com/'));
  assert.ok(isMetaRememberableUrl(metaEntryUrl));
  for (const url of [verify, metaOrigin + '/login', metaOrigin + '/business/loginpage/foo', metaLoginPopupPrefix]) {
    assert.ok(!isMetaRememberableUrl(url));
  }
  for (const url of ['http://business.facebook.com', 'https://a@facebook.com', metaOrigin + ':1234', 'https://badfacebook.com',
    metaOrigin + '.evil/business/loginrequest/fb/', 'https://evil.com', 'file:///a', 'blob:' + origin]) {
    assert.ok(!isMetaMainFrameUrl(url) && !isAllowedMetaLoginPopupUrl(url) && !isMetaInPlaceUrl(url) && !allowedMetaRequest({url}));
  }
  for (const url of [metaEntryUrl, verify, 'https://auth.meta.com', 'https://accountscenter.facebook.com', 'https://messenger.com']) {
    assert.ok(allowedPlatformRequest('meta', {url, resourceType: 'mainFrame'}));
    assert.ok(!allowedPlatformRequest('whatsapp', {url, resourceType: 'mainFrame'}));
  }
  for (const url of ['wss://chat.facebook.com', 'https://cdn.fbsbx.com', 'https://fbcdn.net', 'blob:' + metaOrigin + '/x']) {
    assert.ok(allowedMetaRequest({url}));
    assert.ok(!allowedMetaRequest({url, resourceType: 'mainFrame'}));
  }
  assert.ok(allowedMetaRequest({url: 'data:,a', resourceType: 'image'}));
  assert.ok(!allowedMetaRequest({url: 'data:,a', resourceType: 'script'}));
  assert.ok(allowedMetaRequest({url: 'about:blank', resourceType: 'subFrame'}));
  const h = {};
  const ses = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: fn => h.ask = fn, setPermissionCheckHandler: fn => h.check = fn,
    setDevicePermissionHandler: fn => h.device = fn, setDisplayMediaRequestHandler: fn => h.display = fn,
    setProxy: opts => h.proxy = opts, webRequest: {onBeforeRequest: fn => h.filter = fn},
    getUserAgent: () => 'Mozilla/5.0 (Windows) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0 Electron/30 Safari/537.36',
    setUserAgent: ua => h.ua = ua,
  });
  await guardSession(ses, {platform: 'meta'});
  assert.equal(h.proxy.mode, 'system');
  assert.doesNotMatch(h.ua, /Electron/);
  assert.equal(h.check(), false);
  assert.equal(h.device(), false);
  h.ask(null, 'media', value => assert.equal(value, false));
  h.display(null, value => assert.deepEqual(value, {}));
  h.filter({url: verify, resourceType: 'mainFrame'}, v => assert.equal(v.cancel, false));
  h.filter({url: waOrigin, resourceType: 'mainFrame'}, v => assert.equal(v.cancel, true));
  const page = () => Object.assign(new EventEmitter(), {session: ses, getURL: () => metaOrigin,
    setWindowOpenHandler(fn) { this.open = fn; }, async loadURL(url) { this.target = url; }});
  const parent = page();
  const child = {webContents: page()};
  guardPage(parent, {platform: 'meta', session: ses, onChildWindow: win => h.child = win}, () => true);
  const popup = parent.open({url: login});
  assert.equal(popup.action, 'allow');
  assert.deepEqual(popup.overrideBrowserWindowOptions.webPreferences, {...securePreferences, session: ses});
  assert.equal(parent.open({url: verify}).action, 'deny');
  assert.equal(parent.open({url: origin}).action, 'deny');
  assert.equal(parent.target, verify);
  parent.emit('did-create-window', child);
  assert.equal(h.child, child);
  assert.equal(child.webContents.open({url: login}).action, 'deny');
  let denied = 0;
  const event = {url: origin, preventDefault() { denied++; }};
  child.webContents.emit('will-redirect', event);
  child.webContents.emit('will-attach-webview', event);
  parent.emit('will-navigate', {...event, url: verify});
  let saved = 0;
  const file = {getURLChain: () => [metaOrigin, 'blob:' + metaOrigin + '/x'], setSaveDialogOptions() { saved++; }};
  ses.emit('will-download', event, file, parent);
  ses.emit('will-download', event, file, child.webContents);
  ses.emit('will-download', event, {...file, getURLChain: () => [metaOrigin, origin]}, parent);
  assert.equal(denied, 4);
  assert.equal(saved, 1);
  parent.emit('destroyed');
  assert.equal(ses.listenerCount('will-download'), 0);
});

const metaOwner = 'meta:100001234567890';
const pageId = '1298205913382739';
const threadFbid = '100003884558189';
const metaPeer = 'meta:' + pageId + '_' + threadFbid;

function metaFixture(path = '/latest/inbox/all') {
  const location = new URL(path, metaEntryUrl);
  const listeners = {};
  const calls = [];
  const sent = [];
  const scripts = [];
  const storage = new Map();
  class El {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.events = {};
      this.dataset = {};
      this.style = {};
      this.text = '';
      this.classList = {contains: name => name === this.className};
    }
    get firstElementChild() { return this.children[0]; }
    get lastElementChild() { return this.children.at(-1); }
    get nextElementSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1]; }
    get nextSibling() { return this.nextElementSibling; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text + this.children.map(n => n.textContent).join(''); }
    getAttribute(name) { return this[name]; }
    setAttribute(name, value) { this[name] = value; }
    appendChild(node) { this.insertBefore(node, null); }
    insertBefore(node, next) {
      this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node);
      node.parentElement = node.parentNode = this;
    }
    remove() { this.parentNode.children = this.parentNode.children.filter(c => c !== this); }
    contains(node) { return node === this || this.children.some(c => c.contains(node)); }
    closest(s) {
      if (s === '[role="textbox"]' && this === box || s === '[role="button"]' && this === button
        || s === '[data-message-id]' && this[s.slice(1,-1)] || s === '.' + this.className) return this;
      return this.parentElement?.closest(s);
    }
    querySelector() { return null; }
    querySelectorAll(selector) { return selector === '[role="button"]' ? [button] : []; }
    getBoundingClientRect() { return {width: 500, height: 50, left: 15, top: 600}; }
    addEventListener(k, fn) { this.events[k] = fn; }
    dispatchEvent(event) {
      calls.push(event.type);
      this.events[event.type]?.(event);
    }
    focus() {}
    find(fn) { return fn(this) ? this : this.children.map(c => c.find(fn)).find(Boolean); }
  }
  const body = new El('body'), header = new El('header'), scope = {scope_id: pageId, scope_name: 'Page A'};
  const identity = {pageID: pageId, threadFBID: threadFbid};
  const child = new El('child');
  child.__reactPropsX = {props: {pageID: 'wrong', nested: {identity}}};
  child.__reactPropsX.self = child.__reactPropsX;
  header.appendChild(child);
  const selector = {__reactPropsX: {children: {props: {value: {currentScope: scope}}}}};
  const box = new El('box'), button = new El('button'), bubble = new El('bubble'), outbound = new El('bubble');
  button['aria-label'] = 'Send';
  button.click = () => { sent.push(box.innerText); box.innerText = ''; };
  body.appendChild(bubble);
  body.appendChild(outbound);
  body.appendChild(box);
  body.appendChild(button);
  box.innerText = '';
  bubble.text = outbound.text = 'Hello';
  bubble.css = {backgroundColor: 'rgb(255, 255, 255)', borderRadius: '8px'};
  outbound.css = {color: 'rgb(245, 245, 245)'};
  const document = {
    body, activeElement: box, cookie: 'x=1; c_user=' + metaOwner.slice(5), hasFocus: () => true,
    createElement: tag => new El(tag),
    querySelector: selector => selector.includes('BizInboxDetailViewHeaderSectionWrapper') ? header : null,
    querySelectorAll: s => s.includes('BizKitPresenceSelector') ? [selector] : s === '[role="textbox"]' ? [box]
      : s.includes('div[dir=') ? [bubble, outbound, box] : s.includes('.tk-inline-tr') ? bubble.children : s === 'div' ? [box] : [],
    addEventListener(name, fn, capture) {
      assert.equal(capture, true);
      assert.equal(listeners[name], undefined);
      listeners[name] = fn;
    },
  };
  box.__lexicalEditor = {
    getEditorState: () => ({toJSON: () => ({root: {children: [{type: 'paragraph'}]}})}),
    parseEditorState: st => st, focus() {},
    setEditorState(st) {
      calls.push('write');
      box.innerText = st.root.children[0].children.map(n => n.type === 'linebreak' ? '\n' : n.text).join('');
    },
  };
  const provider = {};
  const props = {inputBoxRef: {current: box}, onInputChange() {}, onSendMessage() {}, platform: 'MESSENGER',
    pageID: pageId, threadID: 'user:' + threadFbid, message: '', attachments: []};
  box.__reactFiberX = {type: provider, memoizedProps: {value: {replyToMessage: null}}, child: {memoizedProps: props}};
  const thread = {threadKey: threadFbid, threadType: 1, folderName: 'inbox', lastActivityTimestampMs: 33};
  const tables = {ig_thread_info: [{threadKey: '99'}], threads: [thread, {...thread, threadKey: '99'}, {...thread, threadType: 2}],
    messages: [], contacts: [{threadKey: threadFbid, name: 'Alice'}], attachments: []};
  const db = {tables, runInTransaction: fn => fn({})};
  const ref = {currentStreamGroupId: 'group', reconnectHandler: () => {}};
  const modules = {
    LSBizInboxDbSingleton: {getClientKey: () => scope.scope_id, getDB: () => db}, BizInboxStateContext: provider,
    LSStreamGroupRef: {streamGroupRef: ref}, I64: {of_string: String, of_int32: Number, to_string: String, to_float: Number},
    ReQL: {fromTableAscending: rows => ({rows, getKeyRange: (key, id) => ({
      rows: rows.filter(r => r.threadKey === key && (!id || r.messageId === id)),
    })}), firstAsync: async q => q.rows[0], toArrayAsync: async q => [...q.rows]},
    LSFactory: tx => tx, LSShape: {ofRecord: v => v}, LSIntEnum: {ofNumber: Number}, LSMailboxType: {MESSENGER: 1},
    LSMessagingThreadAttributionType: {UNIFIED_BUSINESS_INBOX: 8}, MessagePowerUp: {NONE: 0},
    LSOptimisticSendMessageV2StoredProcedure(_tx, params) { sent.push(params); return ['otid' + sent.length]; },
  };
  modules.__debug = {modulesMap: Object.fromEntries(Object.keys(modules).map(k => [k, {factoryFinished: true}]))};
  location.replace = url => calls.push(['replace', url]);
  location.reload = () => calls.push('reload');
  const window = {document, location, innerHeight: 900, setTimeout, clearTimeout, require: name => modules[name],
    open: (...args) => calls.push(args), getComputedStyle: node => node.css || {},
    sessionStorage: {getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k)}};
  const context = {window, document, location, URL, URLSearchParams, Event, AbortController, setTimeout, clearTimeout};
  const page = {isDestroyed: () => false, isLoadingMainFrame: () => false,
    mainFrame: {url: location.href, executeJavaScript(script) { scripts.push(script.length); return runInNewContext(script, context); }}};
  const run = (action, data) => runMeta(page, action, data);
  const peek = (enabled = true) => run('peek', {sendConfig: {enabled, waJid: metaOwner, peerJid: metaPeer, resolvedLang: 'en'}});
  const event = (type, fields = {}) => {
    let blocked = false;
    listeners[type]({type, key: 'Enter', isTrusted: true, target: box, preventDefault() { blocked = true; },
      stopImmediatePropagation() {}, ...fields});
    return blocked;
  };
  const result = (job, translatedText) => run('outgoingResult', {id: job.id, translatedText});
  return {window, document, location, context, page, modules, db, tables, storage, ref, box, button, bubble, outbound, identity,
    scope, props, run, peek, result, event, calls, sent, scripts, body};
}

test('Meta boots once, redirects only automatic business home and preserves login and _self', async () => {
  const q = '?nav_ref=bm_home_redirect&business_id=123';
  const f = metaFixture('/latest/business_home' + q);
  await f.run('boot');
  await f.run('boot');
  assert.deepEqual(f.calls, [['replace', metaOrigin + '/latest/inbox/all?business_id=123&locale=zh_CN']]);
  assert.ok(f.scripts[1] < 500);
  f.window.open('', '_self');
  f.window.open(metaLoginPopupPrefix, '_blank');
  assert.deepEqual(f.calls.slice(1), [['', '_self'], [metaLoginPopupPrefix, '_blank']]);
  f.window.open(origin);
  assert.equal(f.location.origin, metaOrigin);
  f.window.open('/latest/inbox/all?asset_id=1');
  assert.equal(f.location.href, metaOrigin + '/latest/inbox/all?asset_id=1');
  f.window.open('https://www.facebook.com/two_step_verification/');
  assert.equal(f.location.hostname, 'www.facebook.com');
  const home = metaFixture('/latest/home' + q);
  await home.run('boot');
  assert.deepEqual(home.calls, []);
  const login = metaFixture('https://www.facebook.com/login');
  for (const action of ['boot', 'read', 'peek']) assert.equal((await login.run(action)).waState, 'login');
  await assert.rejects(metaFixture(origin).run('read'), /尚未就绪/);
});

test('Meta identity uses only the header thread and same-object page or URL page, even before DB startup', async () => {
  const f = metaFixture('/latest/inbox/all?asset_id=' + pageId + '&selected_item_id=99');
  f.box.__reactFiberX.sibling = {memoizedProps: {thread: {threadFBID: threadFbid, inboxID: pageId, title: 'Fiber contact'}}};
  f.modules.LSBizInboxDbSingleton.getClientKey = () => 'wrong';
  f.modules.LSBizInboxDbSingleton.getDB = () => assert.fail('wrong DB');
  let snap = await f.run('read');
  assert.equal(snap.waState, 'ready');
  assert.equal(snap.waJid, metaOwner);
  assert.equal(snap.accountName, 'Page A');
  assert.equal(snap.activeChat.peerJid, metaPeer);
  assert.equal(snap.activeChat.peerName, 'Fiber contact');
  assert.equal(snap.threads.length, 0);
  delete f.identity.pageID;
  assert.equal((await f.peek()).activeChat.peerJid, metaPeer);
  delete f.identity.threadFBID;
  assert.equal((await f.peek()).activeChat, null);
  f.document.cookie = 'c_user=123:invalid';
  snap = await f.run('read');
  assert.equal(snap.waState, 'loading');
  assert.equal(snap.waJid, '');
});

test('Meta reads owner-scoped LightSpeed history and image bytes, filtering IG, admin and provisional messages', async () => {
  const f = metaFixture();
  const msg = {threadKey: threadFbid, messageId: 'mid.$abc', senderId: threadFbid, timestampMs: 300, text: 'Hello'};
  f.tables.messages.push(msg, {...msg, messageId: 'mid.$tmp', offlineThreadingId: 'tmp'}, {...msg, messageId: 'admin', isAdminMessage: true},
    {...msg, timestampMs: 0}, {...msg, messageId: 'invalid\nid'}, {...msg, messageId: 'video', senderId: pageId, timestampMs: 100},
    {...msg, messageId: 'gone', timestampMs: 200, isUnsent: true});
  const image = {threadKey: threadFbid, messageId: msg.messageId, attachmentType: 3, previewUrl: 'https://cdn.fbcdn.net/file'};
  f.tables.attachments.push(image, {threadKey: threadFbid, messageId: 'video', attachmentType: 4});
  const snap = await f.run('read');
  assert.equal(snap.threads.length, 1);
  assert.equal(snap.activeChat.peerName, 'Alice');
  assert.deepEqual(Array.from(snap.messages, m => m.msgType), ['video', 'revoked', 'image']);
  assert.equal(snap.messages[0].dir, 'out');
  assert.equal(snap.messages[1].deletedAt, snap.messages[1].sentAt);
  assert.equal(snap.messages[2].media[0].status, 'pending');
  const source = {waJid: metaOwner, peerJid: metaPeer, externalMsgId: msg.messageId};
  let hits = 0;
  f.context.fetch = async () => { hits++; return new Response('ok'); };
  assert.equal((await f.run('media', source)).byteLength, 2);
  assert.equal(await f.run('media', {...source, waJid: waJid}), null);
  assert.equal(await f.run('media', {...source, peerJid: 'meta:1_' + threadFbid}), null);
  image.previewUrl = 'https://cdn.fbcdn.net.evil/file';
  assert.equal(await f.run('media', source), null);
  assert.equal(hits, 1);
  image.previewUrl = 'https://fbcdn.net/file';
  f.context.fetch = async () => { f.scope.scope_id = '5'; return new Response('wrong'); };
  assert.equal(await f.run('media', source), null);
  const entries = cachedBubbleEntries({getTranslation: () => ({translatedText: '你好'})}, metaPeer, snap);
  assert.deepEqual(entries, [
    {externalMsgId: 'video', dir: 'out', bodyText: 'Hello', text: '你好'},
    {externalMsgId: msg.messageId, bodyText: 'Hello', text: '你好'},
  ]);
});

test('Meta inline bubbles subtract prior text, exclude textboxes and outbound matches, retry only once', async () => {
  const f = metaFixture();
  Object.assign(f.body, {scrollHeight: 1000, clientHeight: 600, scrollTop: 367, css: {overflowY: 'auto'}});
  f.box.text = 'Hello';
  const render = enabled => f.run('render', {waJid: metaOwner, peerJid: metaPeer,
    args: [[{externalMsgId: 'mid.$abc', bodyText: 'Hello', text: '<b>你好</b>'}], enabled]});
  await render(true);
  assert.equal(f.body.scrollTop, 1000);
  f.body.scrollTop = 20;
  await render(true);
  assert.equal(f.body.scrollTop, 20);
  await f.run('render', {waJid: metaOwner, peerJid: metaPeer, args: [[{externalMsgId: 'mid.$empty'}], true]});
  await render(true);
  assert.equal(f.bubble.children.length, 1);
  assert.equal(f.box.children.length, 0);
  assert.equal(f.outbound.nextElementSibling, f.box);
  const tr = f.bubble.firstElementChild;
  assert.equal(tr.firstElementChild.textContent, '<b>你好</b>');
  assert.match(tr.style.cssText, /repeating-linear-gradient/);
  assert.match(tr.style.cssText, /#15803d/);
  assert.equal(tr.hidden, false);
  // Outgoing Meta bubbles render when matched with dir:'out' using bright mint-on-dark style
  await f.run('render', {waJid: metaOwner, peerJid: metaPeer,
    args: [[
      {externalMsgId: 'mid.$abc', bodyText: 'Hello', text: '<b>你好</b>'},
      {externalMsgId: 'mid.$out', dir: 'out', bodyText: 'Hello', text: '我方你好'},
    ], true]});
  assert.equal(f.outbound.nextElementSibling?.firstElementChild?.textContent, '我方你好');
  assert.match(f.outbound.nextElementSibling?.style?.cssText || '', /#d1fae5/);
  for (let i = 0; i < 2; i++) tr.lastElementChild.events.click({isTrusted: true, stopPropagation() {}});
  assert.equal((await f.peek()).retranslateRequests[0].externalMsgId, 'mid.$abc');
  assert.equal((await f.peek()).retranslateRequests.length, 0);
  await render(false);
  assert.equal(tr.hidden, true);
  f.bubble['data-message-id'] = 'mid.$abc';
  f.bubble.text = 'No text match';
  await render(true);
  assert.equal(tr.hidden, false);
  f.bubble['data-message-id'] = 'mid.$unrelated';
  f.bubble.text = 'Hello';
  await render(true);
  assert.equal(tr.hidden, true);
  assert.doesNotMatch(source('meta-adapter.mjs') + source('meta-outbox.mjs'), /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('Meta Lexical fill is click-wrapped and checks the chat and draft before writing without sending', async () => {
  const f = metaFixture();
  const fill = peer => f.run('fill', {waJid: metaOwner, peerJid: peer, args: ['first\nsecond']});
  assert.equal((await fill(peerJid)).ok, false);
  assert.equal((await fill(metaPeer)).ok, true);
  assert.equal(f.box.innerText, 'first\nsecond');
  assert.equal((await fill(metaPeer)).ok, false);
  assert.deepEqual(f.calls, ['click', 'write']);
  assert.equal(f.sent.length, 0);
});

const flushMeta = () => new Promise(resolve => setImmediate(resolve));

test('Meta direct sends use Enter with modifiers, FIFO and formal LightSpeed receipts without duplicate retries', async () => {
  const f = metaFixture();
  await f.peek();
  f.box.innerText = '你好';
  for (const fields of [{shiftKey: true}, {isComposing: true}, {keyCode: 229}, {isTrusted: false}]) {
    assert.equal(f.event('keydown', fields), false);
  }
  assert.ok(f.event('keydown', {ctrlKey: true}));
  assert.equal(f.box.innerText, '');
  assert.deepEqual(f.calls, ['click', 'write']);
  const [job] = (await f.peek()).outgoing;
  assert.equal(job.sourceText, '你好');
  f.box.innerText = 'Second';
  assert.ok(f.event('keydown'));
  assert.equal(f.sent.length, 0);
  await f.result(job, 'Hello');
  await flushMeta();
  assert.deepEqual(f.sent.map(p => p.text), ['Hello', 'Second']);
  assert.equal(f.sent[0].extraSendMessageParams.mark_read, true);
  assert.equal(f.sent[0].extraSendMessageParams.source, 8);
  assert.equal(f.sent[0].threadKey, threadFbid);
  assert.equal(await f.run('hasOutgoing'), true);
  f.tables.messages.push({threadKey: threadFbid, offlineThreadingId: 'otid1', messageId: 'm_done_formal', sendStatus: 2},
    {threadKey: threadFbid, offlineThreadingId: 'otid2', sendStatus: 4});
  await f.peek();
  await flushMeta();
  assert.match(f.body.textContent, /Meta 报告发送失败/);
  assert.doesNotMatch(f.body.textContent, /重试/);
  f.body.find(n => n.textContent === '删除').events.click({isTrusted: true});
  assert.equal(await f.run('hasOutgoing'), false);
});

test('Meta direct send receipt settles cleanly as unconfirmed after DB swap without deadlocking hasOutgoing', async () => {
  const f = metaFixture();
  await f.peek();
  f.box.innerText = '报价单';
  assert.ok(f.event('keydown'));
  const [job] = (await f.peek()).outgoing;
  await f.result(job, 'Quotation');
  await flushMeta();
  assert.equal(await f.run('hasOutgoing'), true);
  const nextDb = {...f.db};
  f.modules.LSBizInboxDbSingleton.getDB = () => nextDb;
  await f.peek();
  assert.equal(await f.run('hasOutgoing'), true);
  await new Promise(resolve => setTimeout(resolve, 310));
  await f.peek();
  await flushMeta();
  await f.peek();
  assert.match(f.body.textContent, /没法确认是否发出/);
  assert.doesNotMatch(f.body.textContent, /重试/);
  f.body.find(n => n.textContent === '删除').events.click({isTrusted: true});
  assert.equal(await f.run('hasOutgoing'), false);
});

test('Meta fast path reinstalls on reload and a prior document cannot resolve a new draft', async () => {
  const old = metaFixture();
  old.window.crypto = {randomUUID: () => 'old'};
  await old.peek();
  old.box.innerText = '原先的内容';
  old.event('keydown');
  const [stale] = (await old.peek()).outgoing;
  const next = metaFixture();
  next.window.crypto = {randomUUID: () => 'new'};
  old.page.mainFrame.executeJavaScript = next.page.mainFrame.executeJavaScript;
  await old.peek();
  assert.ok(next.scripts[0] < 500 && next.scripts[1] > 500);
  next.box.innerText = '新内容';
  next.event('keydown');
  const [job] = (await old.peek()).outgoing;
  assert.notEqual(job.id, stale.id);
  await old.result(stale, 'Old');
  await flushMeta();
  assert.deepEqual(next.sent, []);
  await old.result(job, 'New');
  await flushMeta();
  assert.equal(next.sent[0].text, 'New');
});

test('Meta captures mouse sequences and double clicks, sends attachments through native composer and protects changed drafts', async () => {
  const f = metaFixture();
  f.props.attachments.push({id: 1});
  await f.peek();
  f.box.innerText = '报价';
  // Drag-off cancel: pointerdown + mousedown without click must not queue a send.
  assert.ok(f.event('pointerdown', {target: f.button, detail: 0}));
  assert.ok(f.event('mousedown', {target: f.button, detail: 1}));
  assert.equal((await f.peek()).outgoing.length, 0);
  // Real single click followed by double-click burst even after Meta swaps Send for Thumbs-Up.
  for (const [type, detail] of [['pointerdown', 0], ['mousedown', 1], ['mouseup', 1], ['click', 1]]) {
    assert.ok(f.event(type, {target: f.button, detail}));
  }
  const thumbsUp = new f.button.constructor('button');
  thumbsUp['aria-label'] = 'Like';
  thumbsUp.closest = s => s === '[role="button"]' ? thumbsUp : null;
  for (const type of ['mousedown', 'mouseup', 'click']) {
    assert.ok(f.event(type, {target: thumbsUp, detail: 2}));
  }
  const {outgoing} = await f.peek();
  assert.equal(outgoing.length, 1);
  assert.equal(f.box.innerText, '报价');
  await f.result(outgoing[0], 'Quote');
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(f.sent, ['Quote']);
  f.box.innerText = '报价二';
  assert.ok(f.event('keydown'));
  const [job] = (await f.peek()).outgoing;
  f.box.innerText = '新草稿';
  await f.result(job, 'New quote');
  await flushMeta();
  assert.equal(f.box.innerText, '新草稿');
  assert.deepEqual(f.sent, ['Quote']);
  assert.match(f.body.textContent, /草稿已变更/);
});

test('Meta floating preview accepts trusted edits, supports bypass, and transport repair waits for drafts, jobs and attachments', async () => {
  const f = metaFixture();
  f.box.innerText = '报价';
  const preview = async () => {
    const {draftRevision} = await f.peek();
    await f.run('floatingBar', {visible: true, waJid: metaOwner, peerJid: metaPeer, sourceText: '报价', draftRevision,
      status: 'ready', targetLangLabel: '英语', translatedText: 'Quote'});
  };
  await preview();
  f.body.find(n => n.textContent === '发原文').events.click({isTrusted: true});
  assert.equal(f.event('keydown'), false);
  f.box.innerText = '';
  await f.peek();
  f.box.innerText = '报价';
  await preview();
  f.body.find(n => n.textContent === 'Quote').events.click({isTrusted: true});
  const edit = f.body.find(n => n.tag === 'textarea');
  edit.value = 'Final quote';
  edit.events.keydown({key: 'Enter', isTrusted: true, preventDefault() {}});
  await flushMeta();
  assert.equal(f.sent[0].text, 'Final quote');
  const next = {...f.db};
  f.modules.LSBizInboxDbSingleton.getDB = () => next;
  f.ref.reconnectHandler = () => {};
  await f.peek();
  assert.ok(!f.calls.includes('reload'));
  f.tables.messages.push({threadKey: threadFbid, offlineThreadingId: 'otid1', sendStatus: 2, messageId: 'mid.$final'});
  await new Promise(resolve => setTimeout(resolve, 310));
  f.box.innerText = '草稿';
  await f.peek();
  await flushMeta();
  await f.peek();
  f.box.innerText = '';
  f.props.attachments.push({});
  await f.peek();
  assert.ok(!f.calls.includes('reload'));
  f.props.attachments = [];
  await f.peek();
  await f.peek();
  assert.equal(f.calls.filter(c => c === 'reload').length, 1);
  assert.equal(f.storage.get('tk-meta-transport-reload'), pageId);
});

test('Meta sending respects listbox and explicit native mode, refuses stale recipients and never sends failed translations', async () => {
  const f = metaFixture();
  await f.peek(false);
  f.box.innerText = '原文';
  assert.equal(f.event('keydown'), false);
  await f.peek();
  f.box['aria-controls'] = 'suggestions';
  f.document.getElementById = () => ({getAttribute: k => k === 'role' ? 'listbox' : '', getClientRects: () => [{}]});
  assert.equal(f.event('keydown'), false);
  delete f.box['aria-controls'];
  f.box.innerText = '网址 www.example.org';
  assert.equal(f.event('keydown', {altKey: true}), true);
  assert.equal(f.box.innerText, '网址 www.example.org');
  const [first] = (await f.peek()).outgoing;
  await f.result(first, '');
  await flushMeta();
  assert.match(f.body.textContent, /翻译失败/);
  assert.equal(f.sent.length, 0);
  assert.equal(f.box.innerText, '网址 www.example.org');
  f.body.find(n => n.textContent === '重试').events.click({isTrusted: true});
  const [retry] = (await f.peek()).outgoing;
  f.identity.threadFBID = '987';
  await f.result(retry, 'See www.example.org');
  await flushMeta();
  assert.equal(f.sent.length, 0);
  assert.equal(f.box.innerText, '网址 www.example.org');
});

test('Meta uses the focused comment editor and synthetic Enter without fabricating a customer key', async () => {
  const f = metaFixture();
  delete f.identity.threadFBID;
  delete f.box.__reactFiberX;
  const other = new f.box.constructor('editor');
  other.__lexicalEditor = {};
  f.button['aria-label'] = 'Comment';
  const query = f.document.querySelectorAll;
  f.document.querySelectorAll = s => s === '[role="textbox"]' ? [other, f.box] : query(s);
  f.context.KeyboardEvent = Event;
  f.box.events.keydown = () => { f.sent.push(f.box.innerText); f.box.innerText = ''; };
  await f.peek();
  f.box.innerText = '谢谢';
  assert.ok(f.event('keydown'));
  const [job] = (await f.peek()).outgoing;
  assert.equal(job.peerJid, '');
  await f.result(job, 'Thank you');
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(f.sent, ['Thank you']);
  assert.equal(await f.run('hasOutgoing'), false);
});

test('Meta position gate handles keyboard activation, reply context and one delayed Lexical commit', async () => {
  const f = metaFixture();
  f.box.__reactFiberX.memoizedProps.value.replyToMessage = {id: 'quoted'};
  f.button['aria-label'] = 'Envoyer';
  const write = f.box.__lexicalEditor.setEditorState;
  f.box.__lexicalEditor.setEditorState = st => setTimeout(() => write(st), 8);
  await f.peek();
  f.box.innerText = '你好';
  assert.ok(f.event('keydown', {target: f.button, key: ' '}));
  const [job] = (await f.peek()).outgoing;
  await f.result(job, 'Hello');
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.deepEqual(f.sent, ['Hello']);
  assert.equal(f.calls.filter(c => c === 'write').length, 1);
});

test('Meta registration refreshes a changed label even with a cached active account', async () => {
  const log = [];
  const request = async (path, data) => {
    log.push([path, data]);
    return {account: {...account, ...data}};
  };
  const queue = {enqueue() {}, async cacheMedia() {}, async replay() {}};
  const cached = {...account, waJid: metaOwner, label: 'Page A'};
  const sync = accountName => syncSnapshot({waJid: metaOwner, accountName}, queue, request, null, () => {}, cached);
  assert.equal((await sync('Page A')).id, cached.id);
  assert.equal((await sync('Page B')).label, 'Page B');
  assert.deepEqual(log, [['accounts/register', {waJid: metaOwner, displayPhone: '', label: 'Page B'}]]);
});

test('Meta main process isolates slot files, remembers safe pages, tracks navigation, layout, popups and outgoing work', async t => {
  const handlers = {};
  const registrations = [], chats = [], history = [], prompts = [];
  const sessions = new Map();
  function fromPartition(key) {
    if (!sessions.has(key)) sessions.set(key, Object.assign(new EventEmitter(), {
      key, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
      setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {}, setProxy() {}, getUserAgent: () => '',
      webRequest: {onBeforeRequest() {}},
      async fetch(url, {body}) {
        const path = new URL(url).pathname.split('/').at(-1);
        if (path === 'session') return Response.json(signedIn);
        if (path === 'accounts') return Response.json({accounts: [account]});
        if (path === 'register') {
          const data = JSON.parse(body);
          registrations.push(data);
          return Response.json({account: {...account, ...data}});
        }
        if (path === 'lookup') return Response.json({thread: {id: 'thread', detectedLang: 'en'}});
        if (path === 'threads') return Response.json({threads: [{id: 'thread', waAccountId: account.id, peerJid: metaPeer}]});
        throw new Error('Unexpected request ' + path);
      },
    }));
    return sessions.get(key);
  }
  const contents = props => Object.assign(new EventEmitter(), {
    setWindowOpenHandler(fn) { this.open = fn; }, isDestroyed: () => false, isFocused: () => false, setZoomFactor() {},
    async loadURL(url) { this.loaded = url; }, getURL() { return this.loaded; },
    close() { this.emit('destroyed'); }, ...props,
  });
  const shell = contents({session: fromPartition('persist:tradekit'), mainFrame: {url: origin}, getZoomFactor: () => 1,
    send(channel, value) { if (channel === 'tk:activeChat') chats.push(value); }});
  const win = Object.assign(new EventEmitter(), {webContents: shell, contentView: {addChildView() {}, removeChildView() {}},
    isDestroyed: () => false, isVisible: () => true, isFocused: () => true, isMinimized: () => false, getContentSize: () => [640, 480],
    close() { this.closed = true; }});
  const root = temp(t, () => win.emit('closed'));
  const read = file => JSON.parse(readFileSync(join(root, ownerDir, file), 'utf8'));
  const ipc = (name, value) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, value);
  let view, page, fixture;
  await start({
    app: {async whenReady() {}, getPath: () => root, quit() {}}, session: {fromPartition},
    BrowserWindow: function () { return win; },
    dialog: {async showMessageBox(_win, prompt) { prompts.push(prompt); return {response: 0}; }},
    WebContentsView: function ({webPreferences: {session}}) {
      fixture = session.key.startsWith('persist:meta-') ? metaFixture() : liveFixture();
      page = contents({...fixture.page, session, async insertCSS(css, options) { this.css = {css, options}; },
        navigationHistory: {goBack: () => history.push('back'), goForward: () => history.push('forward'),
          canGoBack: () => true, canGoForward: () => false}});
      view = {webContents: page, setBounds() {}, setVisible(b) { this.visible = b; }};
      return view;
    },
    ipcMain: {handle: (name, handler) => handlers[name] = handler},
  }, loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin}));
  assert.equal(ipc('getStatus').platform, 'whatsapp');
  await assert.rejects(ipc('switchPlatform', 'invalid'), /平台无效/);
  await assert.rejects(ipc('navigateHistory', 'invalid'), /方向/);
  const waStatus = await ipc('addSlot');
  const waSlot = waStatus.slot;
  assert.deepEqual(read('slots.json'), ['primary', waSlot]);
  const status = await ipc('switchPlatform', 'meta');
  assert.equal(status.slot, 'primary');
  assert.equal(status.platform, 'meta');
  assert.ok(status.switchSeq > waStatus.switchSeq);
  assert.equal(status.activeChat, null);
  assert.equal(page.loaded, metaEntryUrl);
  assert.equal(page.session.key, 'persist:meta-' + ownerDir + '-primary');
  assert.equal(await ipc('switchPlatform', 'meta'), status);
  // While Meta is still loading before first login, switching platforms or closing must not deadlock.
  page.isLoadingMainFrame = () => true;
  assert.equal((await ipc('switchPlatform', 'whatsapp')).platform, 'whatsapp');
  await ipc('switchPlatform', 'meta');
  page.isLoadingMainFrame = () => false;
  page.emit('dom-ready');
  await flushMeta();
  assert.deepEqual(page.css, {css: META_DARK_CSS, options: {cssOrigin: 'user'}});
  const show = platform => ipc('setWhatsAppLayout', {platform, visible: true, bounds: {x: 0, y: 0, width: 300, height: 300}});
  await show('whatsapp');
  assert.equal(view.visible, false);
  await show('meta');
  assert.equal(view.visible, true);
  await ipc('setWhatsAppLayout', {visible: false, bounds: null});
  assert.equal(view.visible, false);
  await show('meta');
  fixture.scope.scope_name = '';
  assert.equal((await ipc('refreshSync')).waState, 'loading');
  assert.equal(ipc('getStatus').waJid, metaOwner);
  fixture.scope.scope_name = 'Page A';
  assert.equal((await ipc('refreshSync')).waState, 'ready');
  assert.deepEqual(registrations[0], {waJid: metaOwner, label: 'Page A', displayPhone: ''});
  assert.equal(chats.at(-1).platform, 'meta');
  assert.equal((await ipc('fillComposer', {text: 'test'})).ok, true);
  assert.equal((await fixture.run('verifyFill', {waJid: metaOwner, peerJid: metaPeer, args: ['wrong']})).ok, false);
  assert.equal(fixture.box.innerText, 'test');
  fixture.scope.scope_name = 'Page B';
  await ipc('refreshSync');
  assert.equal(registrations.at(-1).label, 'Page B');
  const url = metaOrigin + '/latest/inbox/all?asset_id=' + pageId;
  page.emit('did-navigate-in-page', {}, url, true);
  page.emit('did-navigate', {}, metaOrigin + '/business/loginpage');
  page.emit('did-navigate-in-page', {}, metaOrigin + '/login', true);
  assert.equal(read('meta-last-urls.json').primary, url);
  assert.equal(ipc('getStatus').canGoBack, true);
  assert.equal(ipc('getStatus').canGoForward, false);
  await ipc('navigateHistory', 'back');
  await ipc('navigateHistory', 'forward');
  assert.deepEqual(history, ['back', 'forward']);
  const child = Object.assign(new EventEmitter(), {webContents: contents({}), isDestroyed: () => false,
    destroy() { this.closed = true; this.emit('closed'); }});
  page.emit('did-create-window', child);
  const original = {page, fixture, view};
  const metaSlot = (await ipc('addSlot')).slot;
  assert.ok(child.closed);
  assert.deepEqual(read('meta-slots.json'), ['primary', metaSlot]);
  assert.deepEqual(read('slots.json'), ['primary', waSlot]);
  assert.equal((await ipc('switchPlatform', 'whatsapp')).slot, waSlot);
  assert.equal((await ipc('switchPlatform', 'meta')).slot, metaSlot);
  await ipc('switchSlot', 'primary');
  assert.equal(original.view.visible, true);
  assert.equal(original.page.loaded, metaEntryUrl);
  assert.equal(read('meta-last-urls.json').primary, url);
  await original.fixture.peek();
  original.fixture.box.innerText = '待发送';
  assert.ok(original.fixture.event('keydown'));
  assert.equal((await ipc('switchSlot', metaSlot)).slot, metaSlot);
  assert.equal(await original.fixture.run('hasOutgoing'), true);
  assert.equal(ipc('getStatus').platform, 'meta');
  await ipc('switchPlatform', 'whatsapp');
  win.emit('close', {preventDefault() {}});
  await flushMeta();
  assert.equal(prompts.length, 1);
  assert.equal(win.closed, undefined);
});

test('queue separates metadata, canonical ids and bounded UTF-8 batches', async t => {
  const q = new LocalQueue(temp(t, () => q.close()), origin, 'primary', waJid);
  const messages = Array.from({length: 401}, (_, i) => ({
    ...message, externalMsgId: undefined, canonicalKey: message.sentAt + ':' + i,
  }));
  q.enqueue({...snapshot, messages});
  const renamed = {threads: [{peerJid, peerName: 'Minh', unread: 9}], messages};
  q.enqueue(renamed);
  q.enqueue(renamed);
  q.enqueue({...snapshot, messages: ['a', 'b'].map(externalMsgId => ({
    ...message, externalMsgId, bodyText: '语'.repeat(320000),
  }))});
  const batches = [];
  await q.replay(account, async (path, batch) => {
    assert.equal(path, 'sync');
    assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= 1_900_000);
    batches.push(batch);
    return {mediaIds: []};
  });
  assert.deepEqual(batches.map(b => b.messages.length), [200, 200, 1, 0, 1, 1]);
  assert.deepEqual(batches[3].threads, renamed.threads);
  assert.deepEqual(batches.flatMap(b => b.messages.map(m => m.canonicalKey)).filter(Boolean), messages.map(m => m.canonicalKey));
});

test('queue quarantines permanent batches, yields while hashing and commits upload before unlink', async t => {
  const q = new LocalQueue(temp(t, () => q.close()), origin, 'primary', waJid);
  for (const id of ['bad', 'big', 'ok']) q.enqueue({...snapshot, messages: [{...message, externalMsgId: id}]});
  const media = [{filename: 'img', sizeBytes: 4}];
  q.enqueue({...snapshot, messages: ['broken', 'good'].map(externalMsgId => ({...message, externalMsgId, media}))});
  let yielded = false;
  setImmediate(() => { yielded = true; });
  await q.cacheMedia(async src => Buffer.alloc(3 * 1024 * 1024, src.externalMsgId === 'broken' ? 1 : 2));
  assert.ok(yielded);
  const files = q.db.prepare('SELECT local_path FROM queued_media ORDER BY id').all();
  const calls = [];
  const request = async (path, data, sha256) => {
    if (path === 'sync') {
      const id = data.messages[0].externalMsgId;
      calls.push(id);
      if (id === 'bad' || id === 'big') throw Object.assign(new Error(id), {status: id === 'bad' ? 400 : 413});
      return {mediaIds: id === 'ok' ? [] : ['broken', 'good']};
    }
    if (path === 'media/check') return {exists: false};
    calls.push(path);
    if (path === 'media/broken') throw new Error('upload failed');
    return {media: {id: 'good', status: 'uploaded', sha256}};
  };
  q.db.exec("CREATE TRIGGER interrupt BEFORE DELETE ON queued_media WHEN OLD.media_id='good' BEGIN SELECT RAISE(FAIL,'interrupt'); END");
  await assert.rejects(q.replay(account, request), /upload failed/);
  assert.deepEqual(calls, ['bad', 'big', 'ok', 'broken', 'media/broken', 'media/good']);
  assert.ok(readFileSync(files[1].local_path).length);
  q.db.exec('DROP TRIGGER interrupt');
  for (let i = 1; i < 5; i++) await assert.rejects(q.replay(account, request), /upload failed/);
  await q.replay(account, assert.fail);
  assert.equal(q.db.prepare("SELECT count(*) n FROM queued_sync_batches WHERE status='quarantined'").get().n, 2);
  const row = q.db.prepare('SELECT * FROM queued_media').get();
  assert.equal(row.status, 'quarantined');
  assert.match(row.last_error, /upload failed/);
  assert.ok(readFileSync(row.local_path).length);
  assert.throws(() => readFileSync(files[1].local_path), {code: 'ENOENT'});
  assert.ok(q.hasQuarantined());
  q.retryQuarantined();
  assert.equal(q.hasQuarantined(), false);
  assert.equal(q.counts().pendingQueue, 2);
  assert.equal(q.counts().pendingMedia, 1);
});

test('Meta missing or overdue receipts require one explicit disposition and never resend', async () => {
  for (const timeout of [false, true]) {
    const f = metaFixture();
    let now = 1000;
    f.context.Date = {now: () => now};
    await f.peek();
    f.box.innerText = '报价';
    assert.ok(f.event('keydown'));
    const [job] = (await f.peek()).outgoing;
    await f.result(job, 'Quote');
    await flushMeta();
    if (timeout) f.modules.ReQL.toArrayAsync = () => new Promise(() => {});
    for (let i = 0; i < 3; i++) {
      await f.peek();
      await flushMeta();
      now += 301;
    }
    if (timeout) now += 60000;
    await f.peek();
    await flushMeta();
    assert.match(f.body.textContent, /未收到 Meta 发送回执，请到会话中核对发送结果/);
    assert.doesNotMatch(f.body.textContent, /重试/);
    assert.equal(await f.run('hasOutgoing'), true);
    f.body.find(n => n.textContent === '删除').events.click({isTrusted: true});
    await f.peek();
    assert.equal(await f.run('hasOutgoing'), false);
    assert.equal(f.sent.length, 1);
  }
});

test('desktop thread lookup uses scoped query once, falls back only for 404 and caches exact peers', async () => {
  const cache = new Map();
  const thread = {id: 'precise', detectedLang: 'vi'};
  const calls = [];
  const lookup = async path => {
    calls.push(path);
    return {thread};
  };
  assert.equal(await findThread(lookup, 'a&1', 'meta:1+2', cache), thread);
  assert.deepEqual(calls, ['threads/lookup?accountId=a%261&peerJid=meta%3A1%2B2']);
  assert.deepEqual(cache.get('meta:1+2'), thread);
  assert.equal(await findThread(async () => ({thread: null}), account.id, peerJid), null);
  const paths = [];
  const match = await findThread(async path => {
    paths.push(path);
    if (path.startsWith('threads/lookup')) throw Object.assign(new Error('legacy'), {status: 404});
    const hasMore = path.endsWith('offset=0');
    return {hasMore, threads: [{...thread, waAccountId: hasMore ? 'other' : account.id, peerJid}]};
  }, account.id, peerJid, cache);
  assert.equal(match.waAccountId, account.id);
  assert.equal(paths.length, 3);
  assert.match(paths[2], /limit=200&offset=200$/);
  await assert.rejects(findThread(async () => { throw Object.assign(new Error('offline'), {status: 503}); }, 'a', 'b'), /offline/);
});

test('large SHA-256 yields to the event loop between chunks', async () => {
  const bytes = Buffer.alloc(2500000, 12);
  let resumed = false;
  setImmediate(() => { resumed = true; });
  assert.equal(await mediaHash(bytes), createHash('sha256').update(bytes).digest('hex'));
  assert.equal(resumed, true);
});

test('automatic prewarm staggers bound slots, honors the cap and lets a click jump the queue', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {root, ipc, views, layout} = await switchingFixture(t, {
    config: {autoPrewarmBoundSlots: true, maxPrewarmViews: 2},
  });
  const dir = join(root, ownerDir);
  mkdirSync(dir, {recursive: true});
  const secondary = '11111111-2222-3333-4444-555555555555';
  writeFileSync(join(dir, 'slots.json'), JSON.stringify(['primary', secondary]));
  for (const name of ['whatsapp-' + secondary, 'zalo-primary', 'meta-primary']) {
    writeFileSync(join(dir, name + '.account'), account.id);
  }
  await layout('whatsapp');
  const advance = async ms => { t.mock.timers.tick(ms); await flushMeta(); };
  await advance(1799);
  assert.equal(views.length, 1);
  await advance(1);
  assert.equal(views.length, 2);
  assert.equal(views[1].webContents.session.partition, scopedPartitionForSlot(owner, secondary));
  assert.equal(ipc('getStatus').liveViews[1].warm, false);
  views[1].webContents.emit('did-finish-load');
  assert.equal(ipc('getStatus').liveViews[1].warm, true);
  await advance(1799);
  assert.equal(views.length, 2);
  await advance(1);
  assert.equal(views.length, 3);
  await advance(3600);
  assert.equal(views.length, 3);
  assert.ok(views[0].visible);
  assert.equal((await ipc('switchSlot', secondary)).slot, secondary);
  assert.equal((await ipc('switchPlatform', 'meta')).platform, 'meta');
  assert.equal(views.length, 4);
  await advance(3600);
  assert.equal(views.length, 4);
  assert.equal((await ipc('switchPlatform', 'whatsapp')).slot, secondary);
});

test('explicit empty prewarm list stays idle with bound files on disk', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {root, layout, views} = await switchingFixture(t, {config: {prewarmPlatforms: []}});
  await layout('whatsapp');
  writeFileSync(join(root, ownerDir, 'zalo-primary.account'), account.id);
  t.mock.timers.tick(60000);
  await flushMeta();
  assert.equal(views.length, 1);
});

test('a queued cold open cannot take focus back from a later resident switch', async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const {ipc, layout, views, root} = await switchingFixture(t, {
    fetch(url) {
      if (url.endsWith('accounts?platform=meta')) {
        started.resolve();
        return gate.promise;
      }
    },
  });
  await layout('whatsapp');
  await ipc('switchPlatform', 'zalo');
  writeFileSync(join(root, ownerDir, 'meta-primary.account'), account.id);
  const cold = ipc('switchPlatform', 'meta');
  await started.promise;
  const warm = ipc('switchPlatform', 'whatsapp');
  const immediatelyVisible = views[0].visible;
  gate.resolve(Response.json({accounts: [account]}));
  await Promise.all([warm, cold]);
  assert.equal(immediatelyVisible, true);
  assert.equal(ipc('getStatus').platform, 'whatsapp');
  assert.deepEqual(views.map(view => view.visible), [true, false, false]);
});

test('expired background authorization resets every slot on 401, even after switching away', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 100000});
  const gate = Promise.withResolvers();
  let expired = false;
  const {ipc, layout, views} = await switchingFixture(t, {
    fetch(url) {
      if (expired && url.endsWith('accounts?platform=whatsapp')) return gate.promise;
    },
  });
  await layout('whatsapp');
  await ipc('refreshSync');
  const next = await ipc('addSlot');
  t.mock.timers.tick(30001);
  expired = true;
  await ipc('switchSlot', 'primary');
  await flushMeta();
  await ipc('switchSlot', next.slot);
  gate.resolve(Response.json({}, {status: 401}));
  await flushMeta();
  assert.equal(ipc('getStatus').waState, 'idle');
  assert.ok(views.every(view => view.webContents.closed));
});

test('crashed slot retry recreates only that page and leaves another resident slot intact', async t => {
  const {ipc, layout, views} = await switchingFixture(t);
  await layout('whatsapp');
  const next = await ipc('addSlot');
  views[1].webContents.emit('render-process-gone');
  assert.equal(ipc('getStatus').waState, 'error');
  assert.equal((await ipc('refreshSync')).slot, next.slot);
  assert.equal(views.length, 3);
  assert.ok(views[1].webContents.closed);
  await ipc('switchSlot', 'primary');
  assert.equal(views[0].webContents.loads, 1);
  assert.ok(views[0].visible);
});

test('delayed prewarm shares creation with a click, never activates itself and rejects foreign bindings', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const gate = Promise.withResolvers();
  let checks = 0;
  const {root, views, layout, ipc, events} = await switchingFixture(t, {
    config: {prewarmPlatforms: ['zalo', 'meta'], prewarmDelayMs: 50},
    fetch(url) {
      if (url.endsWith('accounts?platform=zalo')) {
        checks++;
        return gate.promise;
      }
      if (url.endsWith('accounts?platform=meta')) return Response.json({accounts: [{...account, memberId: 'foreign'}]});
    },
  });
  assert.equal(views.length, 0);
  await layout('whatsapp');
  for (const p of ['zalo', 'meta']) writeFileSync(join(root, ownerDir, p + '-primary.account'), account.id);
  const advance = async ms => {
    t.mock.timers.tick(ms);
    await flushMeta();
  };
  await advance(49);
  assert.equal(checks, 0);
  await advance(1);
  assert.equal(checks, 1);
  const click = ipc('switchPlatform', 'zalo');
  await advance(0);
  assert.equal(views.length, 1);
  assert.equal(ipc('getStatus').platform, 'whatsapp');
  assert.equal(checks, 1);
  gate.resolve(Response.json({accounts: [account]}));
  const status = await click;
  assert.equal(status.platform, 'zalo');
  assert.equal(views.length, 2);
  assert.deepEqual(views[1].visibility, [false, true]);
  await advance(50);
  assert.equal(views.length, 2);
  assert.equal(ipc('getStatus'), status);
  assert.equal(events.filter(([c]) => c === 'tk:status').length, 2);
});

test('background views only probe once at a time and never bootstrap Meta, peek or drain sends', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {root, views, layout, ipc, registrations} = await switchingFixture(t, {
    config: {prewarmPlatforms: ['meta'], prewarmDelayMs: 20, backgroundProbe: true, probeIntervalMs: 50},
  });
  await layout('whatsapp');
  writeFileSync(join(root, ownerDir, 'meta-primary.account'), account.id);
  const advance = async ms => {
    t.mock.timers.tick(ms);
    await flushMeta();
  };
  await advance(20);
  assert.equal(views.length, 2);
  assert.deepEqual(views[1].visibility, [false]);
  assert.equal(ipc('getStatus').platform, 'whatsapp');
  assert.equal(views[0].visible, true);
  const {webContents: page, fixture} = views[1];
  page.emit('did-finish-load');
  const gate = Promise.withResolvers();
  const scripts = [];
  page.mainFrame.executeJavaScript = script => {
    scripts.push(script);
    return gate.promise;
  };
  await advance(30);
  await advance(100);
  assert.equal(scripts.length, 1);
  assert.doesNotMatch(scripts[0], /bootMetaPage|peekMeta|checkMetaTransport|installMetaWatcher|readMeta|location.replace/);
  assert.equal(registrations.length, 0);
  assert.equal(fixture.calls.length, 0);
  const meta = await ipc('switchPlatform', 'meta');
  assert.equal(meta.platform, 'meta');
  assert.ok(meta.switchSeq > 1);
  gate.resolve({waState: 'ready', waJid: 'untrusted'});
  await advance(0);
  assert.equal(ipc('getStatus').waJid, '');
  assert.equal(views.length, 2);
});

test('stale running sync finishes after reset without removing the rebuilt slot', async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  let delay = true;
  const {views, ipc, layout} = await switchingFixture(t, {
    fetch(url) {
      if (delay && url.endsWith('/register')) {
        started.resolve();
        return pending.promise;
      }
    },
  });
  await layout('whatsapp');
  const old = ipc('refreshSync');
  await started.promise;
  const seq = ipc('getStatus').switchSeq;
  ipc('resetSession');
  assert.ok(views[0].webContents.closed);
  delay = false;
  await layout('whatsapp');
  const rebuilt = ipc('getStatus');
  assert.ok(rebuilt.switchSeq > seq);
  pending.resolve(Response.json({account}));
  await assert.rejects(old, /登录已变更/);
  assert.equal((await ipc('switchPlatform', 'whatsapp')).switchSeq, rebuilt.switchSeq);
  assert.equal(views.length, 2);
  assert.equal(views[1].visible, true);
  assert.equal((await ipc('refreshSync')).waState, 'ready');
});

test('platform probes leave drafts and redirects alone, Meta observes reconnect and disables background repair', async () => {
  const wa = liveFixture();
  const probe = await runWhatsApp(wa.page, 'probe');
  assert.equal(probe.waJid, waJid);
  assert.ok(!('composerText' in probe));
  const zalo = zaloFixture();
  await zalo.peek();
  assert.equal((await zalo.run('probe')).waJid, zalo.waJid);
  const home = metaFixture('/latest/business_home?nav_ref=bm_home_redirect&business_id=123');
  await home.run('probe');
  await home.run('boot', {background: true});
  await home.run('peek', {background: true});
  assert.deepEqual(home.calls, []);
  const f = metaFixture();
  let now = 100;
  f.context.Date = {now: () => now};
  await f.peek();
  const next = {...f.db};
  f.modules.LSBizInboxDbSingleton.getDB = () => next;
  f.ref.reconnectHandler = () => {};
  await f.run('peek', {observeMs: 900});
  now += 899;
  await f.run('peek', {observeMs: 900});
  now++;
  await f.run('peek', {background: true});
  assert.ok(!f.calls.includes('reload'));
  await f.run('peek', {observeMs: 900});
  assert.equal(f.calls.filter(value => value === 'reload').length, 1);
});

test('a revoked binding between hidden prewarm and activation cannot expose its view', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let memberId = owner.memberId;
  const {root, views, layout, ipc} = await switchingFixture(t, {
    config: {prewarmPlatforms: ['zalo'], prewarmDelayMs: 5},
    fetch(url) {
      if (url.endsWith('accounts?platform=zalo')) return Response.json({accounts: [{...account, memberId}]});
    },
  });
  await layout('whatsapp');
  writeFileSync(join(root, ownerDir, 'zalo-primary.account'), account.id);
  t.mock.timers.tick(5);
  await flushMeta();
  assert.equal(views.length, 2);
  memberId = 'other';
  const blocked = await ipc('switchPlatform', 'zalo');
  assert.equal(blocked.waState, 'error');
  assert.equal(blocked.slotRecovery?.reason, 'binding_mismatch');
  assert.ok(!views[1].visibility.includes(true));
  assert.equal(views[1].webContents.closed, true);
});

test('legacy queue migration preserves pending payloads and quarantines missing media until explicit retry', async t => {
  const root = temp(t, () => q.close());
  let q = new LocalQueue(root, owner, 'primary', waJid);
  const source = {...message, media: [{filename: 'lost.bin', sizeBytes: 4}]};
  const input = {...snapshot, messages: [source]};
  q.enqueue(input);
  q.db.exec(`ALTER TABLE queued_sync_batches DROP COLUMN status;
    ALTER TABLE queued_media DROP COLUMN last_error;
    DROP TABLE seen_threads`);
  q.db.prepare('UPDATE seen_messages SET signature=?').run(
    createHash('sha256').update(JSON.stringify([source, input.threads[0]])).digest('hex'));
  q.close();
  q = new LocalQueue(root, owner, 'primary', waJid);
  q.enqueue(input);
  const batches = q.db.prepare('SELECT payload_json FROM queued_sync_batches ORDER BY id').all();
  assert.deepEqual(batches.flatMap(row => JSON.parse(row.payload_json).messages), [source]);
  await q.cacheMedia(async () => Buffer.from('test'));
  rmSync(q.db.prepare('SELECT local_path FROM queued_media').get().local_path);
  const request = async (path, data, sha256) => {
    if (path === 'sync') return {mediaIds: data.messages.length ? ['lost'] : []};
    if (path === 'media/check') return {exists: false};
    assert.equal(path, 'media/lost');
    return {media: {id: 'lost', status: 'uploaded', sha256}};
  };
  await assert.rejects(q.replay(account, request), {code: 'ENOENT'});
  assert.equal(q.db.prepare('SELECT local_path FROM queued_media').get().local_path, null);
  for (let i = 0; i < 4; i++) await q.cacheMedia(async () => { throw new Error('source unavailable'); });
  assert.ok(q.hasQuarantined());
  q.enqueue({...snapshot, messages: [{...message, externalMsgId: 'new'}]});
  await q.replay(account, async () => ({mediaIds: []}));
  assert.equal(q.counts().pendingQueue, 0);
  q.retryQuarantined();
  await q.cacheMedia(async () => Buffer.from('test'));
  await q.replay(account, request);
  assert.equal(q.hasQuarantined(), false);
  assert.equal(q.counts().pendingMedia, 0);
});

test('suspended or obscured current view never peeks drafts or initiates an outgoing job', async t => {
  const {win, page, advance, ipc} = await pollingFixture(t);
  const execute = page.mainFrame.executeJavaScript;
  let peeks = 0;
  page.mainFrame.executeJavaScript = async script => {
    if (script.includes('w.peek(')) peeks++;
    return execute(script);
  };
  win.emit('minimize');
  await advance(15000);
  await ipc('setSendTranslateConfig', {enabled: true, tone: 'formal', targetLang: 'en'});
  assert.equal(peeks, 0);
  win.emit('restore');
  await advance(100);
  assert.ok(peeks > 0);
  win.emit('blur');
  const before = peeks;
  await advance(11000);
  assert.equal(peeks, before);
  await ipc('setWhatsAppLayout', {visible: false, bounds: null});
  win.emit('focus');
  await advance(11000);
  assert.equal(peeks, before);
});

test('blurred or minimized current view continues read-only sync without peeking drafts and keeps Zalo blur guard', async t => {
  const {f, win, page, calls, advance} = await pollingFixture(t);
  let focused = true;
  let minimized = false;
  win.isFocused = () => focused;
  win.isMinimized = () => minimized;
  const execute = page.mainFrame.executeJavaScript;
  let peeks = 0;
  page.mainFrame.executeJavaScript = async script => {
    if (script.includes('w.peek(')) peeks++;
    return execute(script);
  };
  const syncedIds = () => calls.filter(c => c.path === 'sync').flatMap(c => c.body.messages.map(m => m.externalMsgId));

  focused = false;
  win.emit('blur');
  f.target.msgs._models.push({id: {id: 'M2', fromMe: false, remote: peerJid}, type: 'chat', body: 'hi while blurred', t: 1700000010});
  for (let i = 0; i < 40 && !syncedIds().includes('M2'); i++) await advance(350);
  assert.ok(syncedIds().includes('M2'));
  assert.equal(peeks, 0);

  minimized = true;
  win.emit('minimize');
  f.target.msgs._models.push({id: {id: 'M3', fromMe: false, remote: peerJid}, type: 'chat', body: 'hi while minimized', t: 1700000020});
  for (let i = 0; i < 12 && !syncedIds().includes('M3'); i++) await advance(1500);
  assert.ok(syncedIds().includes('M3'));
  assert.equal(peeks, 0);

  const z = await switchingFixture(t);
  await z.ipc('switchPlatform', 'zalo');
  await z.layout('zalo');
  const zalo = z.views[0];
  const blurBefore = zalo.fixture.blur;
  z.win.emit('minimize');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(zalo.fixture.blur > blurBefore);
  z.win.emit('restore');
  await new Promise(resolve => setImmediate(resolve));
  const blurAfterRestore = zalo.fixture.blur;
  z.win.emit('blur');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(zalo.fixture.blur > blurAfterRestore);
});

const secureStore = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from([...value].reverse().join('')),
  decryptString: value => [...value.toString()].reverse().join(''),
};

const familyScript = `
  const {spawn} = require('node:child_process');
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 5000)'], {stdio:'ignore', shell:false, windowsHide:true});
  console.log(process.pid, grandchild.pid);
  setInterval(() => {}, 5000);
`;

async function assertExited(pids) {
  assert.equal(pids.length, 2);
  const alive = pid => {
    assert.ok(Number.isInteger(pid) && pid > 0);
    try { process.kill(pid, 0); return true; }
    catch (error) { assert.equal(error.code, 'ESRCH'); return false; }
  };
  for (let i = 0; i < 100 && pids.some(alive); i++) await delay(20);
  assert.deepEqual(pids.filter(alive), []);
}

test('bot POSIX cancellation targets the entire group and unavailable launch fails closed', async t => {
  const group = await processTree(null, {platform: 'linux'});
  assert.equal(group.mode, 'posix_process_group');
  const kill = t.mock.method(process, 'kill', () => true);
  group.kill({pid: 123});
  assert.deepEqual(kill.mock.calls[0].arguments, [-123, 'SIGKILL']);
  const unavailable = await processTree(null, {platform: 'unknown'});
  assert.equal(unavailable.mode, 'unavailable');
  assert.throws(() => executeContained(unavailable, {file: process.execPath}));
});

test('bot containment cancels 100 live fake CLI process trees without survivors', {timeout: 300000}, async t => {
  const root = temp(t);
  const tree = await processTree(root);
  assert.equal(tree.mode, process.platform === 'win32' ? 'windows_job_object' : 'posix_process_group');
  const startup = [];
  for (let i = 0; i < 100; i++) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    const startTime = performance.now();
    let line = '';
    const job = executeContained(tree, {file: process.execPath, args: ['-e', familyScript], cwd: root,
      env: botEnvironment(root, root), signal, onData(chunk) {
        line += chunk.toString();
        if (!line.includes('\n')) return;
        startup.push(Math.round(performance.now() - startTime));
        setTimeout(() => controller.abort(), Math.floor(Math.random() * 24));
      }});
    await assert.rejects(job, /已中止/);
    assert.ok(controller.signal.aborted);
    await assertExited(line.trim().split(' ').map(Number));
  }
  const warm = startup.slice(1).sort((a, b) => a - b);
  t.diagnostic('CLI tree ready ms, first ' + startup[0] + ', warm p50 ' + warm[49] + ', p95 ' + warm[94]);
});

test('bot Windows job closes when the desktop parent dies', {skip: process.platform !== 'win32'}, async t => {
  const root = temp(t);
  const launcher = `
    import {processTree} from './desktop/bot-process-tree.mjs';
    const dir = process.argv[1];
    const child = (await processTree(dir)).launch(process.execPath, ['-e', process.argv[2]], {
      cwd: dir, env: {SystemRoot: process.env.SystemRoot}, stdio: 'pipe',
    });
    child.stdout.pipe(process.stdout);
  `;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', launcher, root, familyScript], {
    cwd: join(import.meta.dirname, '..'), env: botEnvironment(root, root), windowsHide: true, shell: false,
  });
  const closed = once(parent, 'close');
  try {
    const [line] = await once(parent.stdout, 'data', {signal: AbortSignal.timeout(15000)});
    parent.kill('SIGKILL');
    await closed;
    await assertExited(line.toString().trim().split(' ').map(Number));
  } finally {
    if (!parent.killed) parent.kill('SIGKILL');
  }
});

function fakeBot(root, mode = 'ok', extra = {}, sandbox) {
  const script = join(root, '模拟 CLI.cjs');
  writeFileSync(script, String.raw`
    const fs = require('node:fs');
    const assert = require('node:assert/strict');
    const [mode, log, command, ...args] = process.argv.slice(2);
    const {CODEX_HOME, HOME, TEMP, TMP} = process.env;
    if (process.platform !== 'darwin') assert.equal(HOME, CODEX_HOME);
    assert.match(CODEX_HOME, /run-[0-9a-f-]{36}$/);
    const stagedConfig = fs.readFileSync(require('path').join(CODEX_HOME, 'config.toml'), 'utf8');
    assert.match(stagedConfig, /cli_auth_credentials_store="file"/);
    assert.match(stagedConfig, /project_doc_max_bytes=0/);
    assert.equal(stagedConfig.includes('[mcp_servers.'), false);
    assert.equal(TEMP, TMP);
    assert.deepEqual(fs.readdirSync(process.cwd()), []);
    console.error('SYNTHETIC_SECRET');
    if (command === 'login') {
      assert.equal(args[0], 'status');
      process.exit(mode === 'logout' ? 1 : 0);
    }
    assert.equal(command, 'exec');
    assert.equal(args.at(-1), '-');
    assert.ok(!args.includes('--ignore-user-config'));
    for (const arg of ['--ephemeral', '--skip-git-repo-check', '--json', 'model_reasoning_effort="high"']) assert.ok(args.includes(arg));
    const sandbox = ${JSON.stringify(sandbox)};
    assert.equal(args.includes('--dangerously-bypass-approvals-and-sandbox'), !sandbox);
    assert.equal(args.includes('--sandbox'), Boolean(sandbox));
    if (sandbox) assert.equal(args[args.indexOf('--sandbox') + 1], sandbox);
    assert.equal(args[args.indexOf('-C') + 1], process.cwd());
    assert.ok(!args.includes('features.shell_tool=false'));
    assert.ok(!args.includes('--trust') && !args.includes('resume'));
    const schema = JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
    assert.equal(schema.additionalProperties, false);
    const input = fs.readFileSync(0, 'utf8');
    if (mode === 'prefill') {
      assert.equal(schema.properties.items.maxItems, 20);
      assert.equal(schema.properties.items.items.additionalProperties, false);
      assert.match(input, /Widget/);
      assert.doesNotMatch(input + JSON.stringify(process.env), /LEASE_SECRET|COOKIE_SECRET|BANK_SECRET/);
    } else if (mode === 'crm') {
      assert.deepEqual(schema.required, ['tagSuggestions', 'profileHints', 'stageHint', 'followupDraft', 'tierHint', 'customerNameHint']);
      assert.deepEqual(schema.properties.tierHint.anyOf[1].properties.tier.enum, ['A', 'B', 'C']);
      assert.equal(schema.properties.customerNameHint.$ref, '#/$defs/hint');
      assert.match(input, /customerNameHint/);
      assert.match(input, /importer/);
      assert.doesNotMatch(input + JSON.stringify(process.env), /LEASE_SECRET|a{64}|COOKIE_SECRET/);
    } else {
      assert.deepEqual(schema.required, ['ok', 'summary', 'proposedStage', 'riskCount']);
      assert.match(input, /合成自检/);
    }
    const send = event => console.log(JSON.stringify(event));
    send({type:'thread.started',thread_id:'SYNTHETIC_SECRET'});
    send({type:'turn.started'});
    if (mode === 'hang') {
      const child = require('node:child_process').spawn(process.execPath, ['-e','setInterval(()=>{},5000)'],
        {stdio:'ignore', windowsHide:true, shell:false});
      fs.writeFileSync(log, [process.pid,child.pid].join(' '));
      setInterval(()=>{},5000);
      return;
    }
    if (mode === 'tool') send({type:'item.completed',item:{type:'tool_call',text:'SYNTHETIC_SECRET'}});
    if (mode === 'unknown') send({type:'unexpected'});
    if (mode === 'large') process.stdout.write(' '.repeat(65537));
    if (mode === 'stderr') process.stderr.write('x'.repeat(32769));
    if (mode === 'invalidUtf8') process.stdout.write(Buffer.from([255]));
    const output = mode === 'crm' ? {tagSuggestions:[],profileHints:{needs:null,cityPort:null,cycle:null,nextAction:null,nextFollowup:null},
      stageHint:null,followupDraft:null,tierHint:null,customerNameHint:null}
      : mode === 'prefill' ? {action:'create',targetOrderId:null,updateSummary:null,buyerName:null,buyerAddress:null,buyerContact:null,currency:null,incoterm:null,payment:null,leadTime:null,notes:null,items:[{name:'Widget',quote:'Widget',
        messageId:'mid',mediaId:null,productRef:null,skuOrModel:null,spec:null,quantity:null,unit:null,unitPrice:null}],missingInfo:[]}
      : {ok:true,summary:'自检通过',proposedStage:null,riskCount:0};
    if (mode === 'invalid') output.extra = 'SYNTHETIC_SECRET';
    const answer = {type:'item.completed',item:{type:'agent_message',text:JSON.stringify(output)}};
    if (mode === 'commentary') answer.item.phase = 'commentary';
    send(answer);
    if (mode === 'duplicate') send(answer);
    if (mode !== 'incomplete') send({type:'turn.completed'});
    if (mode === 'truncated') process.stdout.write('{"');
    if (mode === 'exit') process.exitCode = 2;
  `);
  return new CodexRunner({root, homeDir: root, identity: owner, generation: 5, storage: secureStore, send() {},
    resolveProviderCli: async () => null,
    resolveCli: async () => ({file: process.execPath, args: [script, mode, join(root, 'pids')], version: 'test'}), ...extra});
}

test('bot partition, environment, safe storage, revoked homes and reparse points stay isolated', async t => {
  const root = temp(t);
  for (const change of [{memberId: 'b'}, {workspaceId: 'b'}, {origin: 'https://b.test'}]) {
    assert.notEqual(botPartitionKey(owner), botPartitionKey({...owner, ...change}));
  }
  for (const name of ['..', '../x', 'x\\b', 'a:b', '/tmp', 'a.']) assert.throws(() => botPath(root, name));
  const env = botEnvironment('own', 'tmp', {OPENAI_API_KEY: 'secret', GEMINI_API_KEY: 'secret', NODE_OPTIONS: 'secret',
    DEEPSEEK_API_KEY: 'secret', AGENT_TOKEN: 'secret', CODEX_HOME: 'other', PATH: 'secret', HTTPS_PROXY: 'proxy'});
  assert.doesNotMatch(JSON.stringify(env), /secret|other/);
  assert.equal(env.HTTPS_PROXY, 'proxy');
  const account = new BotAccount(root, owner, secureStore);
  account.bind();
  const home = account.home();
  assert.equal(new BotAccount(root, owner, secureStore).digest, account.digest);
  const unavailable = new BotAccount(root, owner, null);
  unavailable.bind();
  assert.throws(() => unavailable.save('high'));
  assert.equal(new BotAccount(root, owner, secureStore).digest, account.digest);
  account.revokeDevice();
  assert.ok(!existsSync(account.file));
  account.bind();
  assert.notEqual(account.home(), home);
  symlinkSync(home, join(root, 'foreign'), 'junction');
  assert.throws(() => botDirectory(root, 'foreign'));
  symlinkSync(home, join(account.home(), 'foreign'), 'junction');
  assert.throws(() => account.home());
  const runs = await cleanBotRuns(root);
  const stale = join(runs, 'run-40000000-0000-4000-8000-000000000000');
  mkdirSync(stale);
  mkdirSync(join(runs, 'unrelated'));
  await cleanBotRuns(root);
  assert.deepEqual(readdirSync(runs), ['unrelated']);
});

test('bot smoke accepts one bounded result in a Chinese path and rejects malformed streams without leaking', async t => {
  const root = botDirectory(temp(t), 'isolated');
  const dir = mkdtempSync(join(root, '成员 路径-'));
  const events = [];
  const send = (name, value) => events.push([name, value]);
  const runner = fakeBot(dir, 'ok', {send});
  assert.throws(() => runner.setDefaultEffort('xhigh'));
  assert.throws(() => runner.startSmokeTest({prompt: 'SYNTHETIC_SECRET'}));
  assert.equal(runner.setDefaultEffort('high').defaultEffort, 'high');
  assert.equal((await runner.checkCli()).cliState, 'ready');
  const result = await runner.startSmokeTest();
  assert.equal(result.phase, 'completed');
  assert.equal(result.output.summary, '自检通过');
  assert.equal(result.durationMs, result.timings.totalMs);
  assert.ok(result.timings.startupMs > 0);
  assert.equal(runner.getStatus().activeRunId, null);
  assert.equal(fakeBot(dir).getStatus().defaultEffort, 'high');
  assert.equal(runner.revokeDevice().deviceBound, false);
  for (const mode of ['tool', 'duplicate', 'large', 'stderr', 'unknown', 'invalid', 'invalidUtf8', 'commentary',
    'incomplete', 'truncated', 'exit', 'logout']) {
    const bot = fakeBot(dir, mode, {send});
    const failed = await bot.startSmokeTest({effort: 'high'});
    assert.equal(failed.phase, 'failed', mode);
    assert.equal(failed.output, null);
    if (mode === 'logout') assert.equal(bot.getStatus().cliState, 'unauthenticated');
    assert.deepEqual(readdirSync(join(dir, 'bot-runs')), []);
    assert.doesNotMatch(JSON.stringify(failed), /SYNTHETIC_SECRET/);
  }
  assert.doesNotMatch(JSON.stringify(events), /SYNTHETIC_SECRET|home-|模拟 CLI|成员 路径/);
  const missing = fakeBot(dir, 'ok', {resolveCli: async () => null});
  assert.equal((await missing.checkCli()).cliState, 'missing_cli');
  const blocked = fakeBot(dir, 'ok', {containment: () => ({mode: 'unavailable'})});
  assert.equal((await blocked.checkCli()).cliState, 'containment_unavailable');
  const insecure = fakeBot(dir, 'ok', {identity: {...owner, memberId: 'other'}, storage: null});
  assert.equal((await insecure.checkCli()).cliState, 'blocked_shared_host');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(insecure.account.file, 'utf8'))), ['digest', 'effort']);
  const tree = await processTree(dir);
  if (process.platform === 'win32') {
    assert.equal(await executeContained(tree, {file: process.execPath, args: ['-e', 'process.exit(0)'],
      digest: '0'.repeat(64), env: botEnvironment(dir, dir), cwd: dir, signal: AbortSignal.timeout(10000)}), 125);
  }
  await assert.rejects(executeContained(tree, {file: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(524289))'],
    env: botEnvironment(dir, dir), cwd: dir, signal: AbortSignal.timeout(10000)}));
});

async function familyReady(root) {
  const file = join(root, 'pids');
  for (let i = 0; i < 750; i++) {
    if (existsSync(file)) {
      const line = readFileSync(file, 'utf8');
      if (line) return line.split(' ').map(Number);
    }
    await delay(20);
  }
  assert.fail('fake CLI did not start');
}

test('bot cancellation checks run id and single concurrency, timeout also reaps grandchildren', async t => {
  const root = temp(t);
  await processTree(root);
  for (const cancel of [true, false]) {
    const runner = fakeBot(root, 'hang', {timeoutMs: cancel ? 20000 : 5000});
    const job = runner.startSmokeTest({effort: 'high'});
    const pids = await familyReady(root);
    if (cancel) {
      await assert.rejects(runner.checkCli(), /正在运行/);
      assert.equal(runner.cancelRun('invalid').cancelled, false);
      assert.equal(runner.cancelRun(runner.getStatus().activeRunId).cancelled, true);
    }
    const result = await job;
    assert.equal(result.phase, cancel ? 'cancelled' : 'failed');
    if (!cancel) assert.match(result.error, /超时/);
    await assertExited(pids);
    rmSync(join(root, 'pids'));
    assert.deepEqual(readdirSync(join(root, 'bot-runs')), []);
  }
});

test('openBrowserSpace authenticates, opens only official Maps in one focused page and forgets it on reset', async t => {
  const root = temp(t), handlers = {}, windows = [];
  let loggedIn = false;
  const ses = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {}, setProxy() {},
    getUserAgent: () => 'Chrome/149', setUserAgent() {},
    webRequest: {onBeforeRequest() {}, onCompleted() {}},
    async fetch() { return loggedIn ? Response.json(signedIn) : Response.json({}, {status:401}); },
  });
  const shell = Object.assign(new EventEmitter(), {mainFrame:{url:origin + '/prospecting/leads'},session:ses,
    setWindowOpenHandler() {},isDestroyed:() => false,async loadURL() {},send() {}});
  const win = Object.assign(new EventEmitter(), {webContents:shell,isDestroyed:() => false,isVisible:() => true});
  function BrowserWindow(opts) {
    if (!opts.title?.startsWith('Vela 浏览器')) return win;
    const page = Object.assign(new EventEmitter(), {focused:0,closed:false, visible:opts.show,
      focus() { this.focused++; }, destroy() { this.closed = true; }, isDestroyed() { return this.closed; },
      webContents:{loadURL:async url => { page.url = url; },getURL:() => page.url,getTitle:() => 'Maps'}});
    windows.push(page);
    return page;
  }
  await start({session:{fromPartition:() => ses},BrowserWindow,app:{async whenReady() {},getPath:() => root,quit() {}},
    ipcMain:{handle:(name,handler) => handlers[name] = handler}},
    loadConfig([], {LOCALAPPDATA:root,TRADEKIT_SERVER_URL:origin}), options => fakeBot(root,'ok',options));
  const ipc = (name, value) => handlers['tk:' + name]({sender:shell,senderFrame:shell.mainFrame}, value);
  const open = (url,space) => ipc('openBrowserSpace',{url,space});
  const url = 'https://www.google.com/maps/place/Hanoi';
  await assert.rejects(open(url));
  loggedIn = true;
  for (const bad of ['file:///x','javascript:alert(1)','https://127.0.0.1','http://maps.google.com/?q=x',
    'https://maps.google.com.evil.test/?q=x','https://www.google.com/url?q=x','https://user@www.google.com/maps/place/x',
    'https://google.com/maps/place/X',url+'a'.repeat(2048)]) await assert.rejects(open(bad));
  await assert.rejects(open(url,'other'));
  assert.equal(windows.length,0);
  await open(url);
  await open('https://maps.google.com/?q=Two','prospect-maps');
  assert.equal(windows.length,1);
  assert.equal(windows[0].url,'https://maps.google.com/?q=Two');
  assert.ok(windows[0].visible && windows[0].focused >= 2);
  assert.equal(shell.mainFrame.url,origin+'/prospecting/leads');
  await ipc('resetSession');
  assert.ok(windows[0].closed);
});

test('bot IPC aborts on identity, session, power and renderer changes without late UI events', async t => {
  const root = temp(t);
  let sessionData = signedIn, pending, completed;
  const handlers = {}, events = [];
  const powerMonitor = new EventEmitter();
  const ses = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {}, setProxy() {},
    webRequest: {onBeforeRequest() {}, onCompleted(fn) { completed = fn; }},
    async fetch() {
      if (pending) return pending.promise;
      return typeof sessionData === 'number' ? Response.json({}, {status: sessionData}) : Response.json(sessionData);
    },
  });
  const shell = Object.assign(new EventEmitter(), {mainFrame: {url: origin}, session: ses,
    setWindowOpenHandler() {}, isDestroyed: () => false, async loadURL() {},
    send(channel, value) { if (channel.startsWith('tk:bot')) events.push([channel, value]); }});
  const win = Object.assign(new EventEmitter(), {webContents: shell, isDestroyed: () => false, isVisible: () => true});
  await start({session: {fromPartition: () => ses}, powerMonitor, safeStorage: secureStore,
    BrowserWindow: function () { return win; }, app: {async whenReady() {}, getPath: () => root, quit() {}},
    ipcMain: {handle: (name, handler) => handlers[name] = handler},
  }, loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin}), options => fakeBot(root, 'hang', options));
  const ipc = (name, value) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, value);
  for (sessionData of [401, 403, {...signedIn, openAccess: true}, {user: null}]) {
    await assert.rejects(ipc('botCheckCli'));
    assert.equal(events.length, 0);
  }
  sessionData = signedIn;
  pending = Promise.withResolvers();
  const stale = ipc('botStartSmokeTest');
  powerMonitor.emit('suspend');
  powerMonitor.emit('resume');
  pending.resolve(Response.json(signedIn));
  pending = null;
  await assert.rejects(stale);
  assert.deepEqual(events, []);
  assert.equal((await ipc('botSetDefaultEffort', 'high')).defaultEffort, 'high');
  assert.equal((await ipc('botCancelRun')).cancelled, false);
  await assert.rejects(ipc('botStartSmokeTest', {prompt: 'SYNTHETIC_SECRET'}), /本机智能体不可用/);
  const generation = (await ipc('botGetStatus')).generation;
  completed({url: origin + '/api/bots/tasks/trigger', statusCode: 403});
  assert.equal((await ipc('botGetStatus')).generation, generation);
  for (const trigger of ['member', 401, 403, 'headers', 'resetSession', 'suspend', 'lock-screen', 'resume',
    'unlock-screen', 'render-process-gone', 'closed']) {
    const before = await ipc('botGetStatus');
    const running = assert.rejects(ipc('botStartSmokeTest', {effort: 'high'}));
    const pids = await familyReady(root);
    const count = events.length;
    if (trigger === 'member' || typeof trigger === 'number') {
      sessionData = trigger === 'member' ? {user: {id: 'member-b', role: 'member'}} : trigger;
      await assert.rejects(ipc('botGetStatus'));
      sessionData = signedIn;
    } else if (trigger === 'headers') completed({url: origin + '/api/session', statusCode: 401});
    else if (trigger === 'resetSession') ipc('resetSession');
    else if (trigger === 'render-process-gone') shell.emit(trigger);
    else if (trigger === 'closed') win.emit(trigger);
    else powerMonitor.emit(trigger);
    await running;
    await assertExited(pids);
    assert.equal(events.length, count, String(trigger));
    assert.deepEqual(readdirSync(join(root, 'bot-runs')), []);
    rmSync(join(root, 'pids'));
    if (trigger === 'suspend' || trigger === 'lock-screen') {
      await assert.rejects(ipc('botCheckCli'));
      powerMonitor.emit(trigger === 'suspend' ? 'resume' : 'unlock-screen');
    }
    if (trigger !== 'closed') {
      const after = await ipc('botGetStatus');
      assert.ok(after.generation > before.generation);
      assert.equal(after.activeRunId, null);
    }
  }
  assert.equal(completed, null);
  assert.deepEqual(powerMonitor.eventNames(), []);
  assert.doesNotMatch(JSON.stringify(events), /SYNTHETIC_SECRET/);
});

test('bot recovers from corrupt or undecryptable device.json via status and revokeDevice without reusing old home', async t => {
  const root = temp(t);
  const initial = new BotAccount(root, owner, secureStore);
  initial.bind();
  const originalHome = initial.home();
  const deviceFile = initial.file;

  // Case 1: undecryptable ciphertext (e.g. DPAPI/Local State reset)
  const failingStorage = {
    isEncryptionAvailable: () => true,
    encryptString: secureStore.encryptString,
    decryptString: () => { throw new Error('Error while decrypting ciphertext'); },
  };
  const runnerUndecryptable = fakeBot(root, 'ok', {storage: failingStorage});
  const undecryptableStatus = runnerUndecryptable.getStatus();
  assert.equal(undecryptableStatus.available, true);
  assert.equal(undecryptableStatus.cliState, 'error');
  assert.equal(undecryptableStatus.deviceBound, true);
  assert.equal(undecryptableStatus.deviceFingerprintShort, null);
  assert.match(undecryptableStatus.lastError, /解除本机绑定/);
  assert.equal((await runnerUndecryptable.checkCli()).cliState, 'error');
  const revoked = runnerUndecryptable.revokeDevice();
  assert.equal(revoked.deviceBound, false);
  assert.equal(revoked.cliState, 'unverified');
  assert.equal(existsSync(deviceFile), false);

  // Case 2: corrupt / truncated JSON file on disk
  writeFileSync(deviceFile, '{broken-json', 'utf8');
  const runnerCorrupt = fakeBot(root, 'ok', {storage: secureStore});
  assert.equal(runnerCorrupt.getStatus().cliState, 'error');
  assert.equal(runnerCorrupt.getStatus().deviceBound, true);
  assert.equal(runnerCorrupt.revokeDevice().deviceBound, false);

  // Re-binding after recovery succeeds with a fresh isolated home directory
  const ready = await runnerCorrupt.checkCli();
  assert.equal(ready.cliState, 'ready');
  assert.equal(ready.deviceBound, true);
  assert.notEqual(runnerCorrupt.account.home(), originalHome);

  // Case 3: digest mismatch in device.json
  const tampered = JSON.parse(readFileSync(deviceFile, 'utf8'));
  tampered.digest = '0'.repeat(64);
  writeFileSync(deviceFile, JSON.stringify(tampered), 'utf8');
  const runnerTampered = fakeBot(root, 'ok', {storage: secureStore});
  assert.equal(runnerTampered.getStatus().cliState, 'error');
  assert.equal(runnerTampered.getStatus().deviceBound, true);
  assert.equal(runnerTampered.revokeDevice().deviceBound, false);
});

test('Codex prefill and CRM child arguments respect explicit sandbox modes', async t => {
  const payload = {companyCurrency: 'USD', products: [], tags: [], untrusted: [{messageId: 'mid', text: 'Widget importer'}]};
  for (const mode of ['prefill', 'crm']) {
    for (const [permissionMode, sandbox] of [[undefined], ['full-access'], ['plan', 'read-only'],
      ['default', 'read-only'], ['accept-edits', 'workspace-write']]) {
      const runner = fakeBot(temp(t), mode, {}, sandbox);
      const task = {payload, effort: 'high', signal: AbortSignal.timeout(20000), profile: {agent: 'codex', permissionMode}};
      if (mode === 'prefill') await runner.runOrderPrefill(task);
      else await runner.runCrmExtraction(task);
      runner.dispose();
    }
  }
});

test('CRM uses the displayed system login for both Codex login status and exec, and preserves safe failures', async t => {
  const root = temp(t);
  const runner = fakeBot(root, 'crm');
  const home = botDirectory(root, '.codex');
  writeFileSync(join(home, 'auth.json'), JSON.stringify({OPENAI_API_KEY: 'fake-key'}));
  const homes = [];
  const authSnapshots = [];
  const tree = await runner.containment(root, {signal: AbortSignal.timeout(10000)});
  runner.containment = async () => ({...tree, launch(file, args, options) {
    homes.push(options.env.CODEX_HOME);
    const authFile = join(options.env.CODEX_HOME, 'auth.json');
    authSnapshots.push(existsSync(authFile) ? readFileSync(authFile, 'utf8') : '');
    return tree.launch(file, args, options);
  }});
  const input = {effort: 'high', payload: {tags: [], untrusted: [{messageId: 'id', text: 'importer'}]}, signal: AbortSignal.timeout(20000)};
  await runner.runCrmExtraction(input);
  assert.equal(homes.length, 2);
  assert.equal(homes[0], homes[1]);
  assert.match(homes[0], /run-[0-9a-f-]{36}$/);
  assert.deepEqual(authSnapshots, [JSON.stringify({OPENAI_API_KEY: 'fake-key'}), JSON.stringify({OPENAI_API_KEY: 'fake-key'})]);
  runner.run = async () => ({ok: false, error: '模型返回格式异常'});
  await assert.rejects(runner.runCrmExtraction(input), /模型返回格式异常/);
});

test('CRM scheduler uses isolated CLI, device storage, heartbeat and idempotent commit retry', async t => {
  const root = temp(t);
  const runner = fakeBot(root, 'crm');
  runner.account.bind();
  runner.account.save('high');
  const deviceId = '20000000-0000-4000-8000-000000000000';
  const token = 'a'.repeat(64);
  const requests = [], events = [], commits = [];
  let contexts = 0;
  const session = {async fetch(url, options) {
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(url.startsWith(origin + '/api/bots/'));
    const path = new URL(url).pathname.slice('/api/bots'.length);
    if (path === '/workspace') return Response.json({bots: []});
    const body = JSON.parse(options.body);
    requests.push(path);
    if (path === '/devices') return Response.json({device: {deviceId}, deviceToken: token});
    assert.equal(options.headers['X-Bot-Device-Token'], token);
    if (path === '/runs') return Response.json({run: {id: 'run'}, deduplicated: false});
    if (path === '/dispatch/claim') return new Response(null, {status: 404});
    if (path === '/claim') return Response.json({runId: 'run', generation: 1, leaseToken: 'LEASE_SECRET', stepSeq: 0});
    assert.equal(options.headers['X-Bot-Lease-Token'], 'LEASE_SECRET');
    if (path.endsWith('/extract-context')) {
      if (contexts++) return new Response(null, {status: 204});
      return Response.json({status: 'ready', jobId: 'job', stepSeq: 1, contextDigest: 'digest', schemaVersion: 'crm-local-v2',
        payload: {tags: [], untrusted: [{messageId: 'id', direction: 'in', text: 'importer', cookie: 'COOKIE_SECRET'}]}});
    }
    if (path.endsWith('/extract-commit')) {
      commits.push(body);
      if (commits.length === 1) throw new Error('network lost');
    }
    return Response.json({});
  }};
  const scheduler = new BotScheduler({runner, origin, session, renewMs: 50, verify: async () => {},
    send(key, data) { events.push([key, data]); }});
  t.after(() => scheduler.dispose());
  assert.equal((await scheduler.triggerOwnRun({operationId: 'operation', kind: 'crm_daily'})).ok, true);
  const bound = scheduler.getSchedulerStatus();
  assert.equal(bound.deviceId, deviceId);
  assert.doesNotMatch(readFileSync(runner.account.file, 'utf8'), /a{64}/);
  assert.equal(new BotAccount(root, owner, secureStore).serverProof()['X-Bot-Device-Token'], token);
  assert.deepEqual(requests, ['/devices', '/runs']);
  await scheduler.tick();
  assert.ok(requests.includes('/runs/run/renew'));
  assert.equal(requests.filter(path => path.endsWith('/start')).length, 1);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0], commits[1]);
  assert.deepEqual(commits[0].result, {tagSuggestions: [], profileHints: {needs:null,cityPort:null,cycle:null,nextAction:null,nextFollowup:null},
    stageHint: null, followupDraft: null, tierHint: null, customerNameHint: null});
  assert.doesNotMatch(JSON.stringify([events, bound]), /LEASE_SECRET|a{64}|COOKIE_SECRET|importer/);
  assert.equal(scheduler.getSchedulerStatus().activeRunId, null);
  runner.revokeDevice();
  assert.equal(runner.account.serverProof(), null);
  assert.equal(new BotAccount(root, owner, secureStore).serverProof(), null);
});

test('scheduler pause, failed renewal and disposal abort work and never submit late results', async t => {
  for (const reason of ['pause', 'dispose', 401, 403]) {
    const account = new BotAccount(temp(t), owner, secureStore);
    account.bind();
    account.saveServerDevice('20000000-0000-4000-8000-000000000000', 'b'.repeat(64));
    const started = Promise.withResolvers(), events = [], paths = [];
    const runner = {account, async runCrmExtraction({signal}) {
      started.resolve(signal);
      await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
      return {late: true};
    }};
    const session = {async fetch(url) {
      const path = new URL(url).pathname.split('/').at(-1);
      paths.push(path);
      if (path === 'claim') return Response.json({runId: 'run', generation: 1, leaseToken: 'secret', stepSeq: 0});
      if (path === 'extract-context') return Response.json({status: 'ready', jobId: 'job', stepSeq: 1, payload: {}});
      if (path === 'renew') return Response.json({}, {status: reason});
      return Response.json({});
    }};
    const scheduler = new BotScheduler({runner, origin, session, renewMs: 25, verify: async () => {}, send: (_, v) => events.push(v)});
    const running = scheduler.tick();
    const signal = await started.promise;
    if (reason === 'pause') {
      scheduler.setSchedulerPaused(true);
      assert.equal(JSON.parse(readFileSync(account.file, 'utf8')).schedulerPaused, true);
    }
    if (reason === 'dispose') scheduler.dispose('sleeping');
    await running;
    assert.equal(signal.aborted, true);
    assert.ok(paths.includes('release'));
    assert.ok(!paths.includes('extract-commit'));
    assert.equal(events.filter(v => v.state === 'committing').length, 0);
    scheduler.dispose();
  }
});

test('order_prefill scheduler uses only prefill endpoints, retries the same commit and discards late output', async t => {
  const committedAt = new Date().toISOString();
  for (const abort of [false, true]) {
    const runner = fakeBot(temp(t), 'prefill');
    runner.account.bind();
    runner.account.save('high');
    runner.account.saveServerDevice('20000000-0000-4000-8000-000000000000', 'b'.repeat(64));
    const requests = [], commits = [], events = [], mutations = [];
    const input = {operationId: 'operation', kind: 'order_prefill', companyId: 'seller', threadId: 'thread'};
    const started = Promise.withResolvers();
    if (abort) runner.runOrderPrefill = async ({signal}) => {
      started.resolve();
      await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
      return {late: true};
    };
    const session = {async fetch(url, options) {
      const path = new URL(url).pathname.split('/').at(-1);
      if (path === 'workspace') return Response.json({bots: []});
      const body = JSON.parse(options.body);
      requests.push(path);
      if (path === 'runs') {
        assert.deepEqual(body, input);
        if (requests.length === 1) return Response.json({error: '当前聊天账号未授权'}, {status: 403});
        return Response.json({run: {id: 'run'}});
      }
      if (path === 'claim') return Response.json({runId: 'run', kind: input.kind, generation: 2, leaseToken: 'LEASE_SECRET'});
      assert.equal(options.headers['X-Bot-Lease-Token'], 'LEASE_SECRET');
      if (path === 'prefill-context') return Response.json({runId: 'run', status: 'ready', schemaVersion: 'order-prefill-v1',
        contextDigest: 'digest', payload: {companyCurrency: 'USD', products: [], bank: 'BANK_SECRET',
          untrusted: [{messageId: 'mid', direction: 'in', text: 'Widget', cookie: 'COOKIE_SECRET'}]}});
      if (path === 'prefill-commit') {
        commits.push(body);
        if (commits.length === 1) throw new Error('network lost');
        return Response.json({runId: 'run', appliedQuoteId: 'order', workspaceRevision: 9, committedAt});
      }
      return Response.json({});
    }};
    const scheduler = new BotScheduler({runner, origin, session, renewMs: 25, verify: async () => {},
      onWorkspaceMutated: event => mutations.push(event), send: (_, v) => events.push(v)});
    t.after(() => scheduler.dispose());
    assert.equal((await scheduler.triggerOwnRun({...input, kind: 'unknown'})).ok, false);
    assert.equal((await scheduler.triggerOwnRun(input)).error, '当前聊天账号未授权');
    assert.notEqual(scheduler.blocked, true);
    assert.equal((await scheduler.triggerOwnRun(input)).ok, true);
    const running = scheduler.tick();
    if (abort) {
      await started.promise;
      scheduler.setSchedulerPaused(true);
    }
    await running;
    scheduler.dispose();
    assert.equal(commits.length, abort ? 0 : 2);
    assert.equal(mutations.length, abort ? 0 : 1);
    assert.ok(!requests.some(p => p.includes('extract') || p === 'start'));
    if (abort) assert.ok(requests.includes('release'));
    else {
      assert.ok(requests.includes('renew'));
      assert.deepEqual(commits[0], commits[1]);
      assert.equal(commits[0].result.items[0].name, 'Widget');
      assert.equal(commits[0].contextDigest, 'digest');
      const bus = createWorkspaceMutationBus({desktopClient: null});
      t.after(() => bus.dispose());
      const received = [];
      bus.subscribe(event => received.push(event));
      assert.equal(bus.emit(mutations[0]), true);
      assert.deepEqual(received, [{
        opId: commits[0].operationId, at: committedAt, mutatedScopes: ['workspace', 'bots'], workspaceRevision: 9,
      }]);
    }
    assert.doesNotMatch(JSON.stringify(events), /LEASE_SECRET|COOKIE_SECRET|Widget/);
  }
});

test('host MCP scanner reads Codex TOML and Claude/Cursor JSON non-destructively and isolates MCP configs', t => {
  const dir = temp(t);
  const home = join(dir, 'fake-home');
  mkdirSync(join(home, '.codex'), {recursive: true});
  mkdirSync(join(home, '.cursor'), {recursive: true});

  const codexTomlPath = join(home, '.codex', 'config.toml');
  const codexOriginal = [
    'model = "gpt-5"',
    '[mcp_servers.context7]',
    'command = "npx"',
    'args = ["-y", "@upstash/context7-mcp"]',
    '[mcp_servers.context7.env]',
    'API_KEY = "secret-c7"',
    '[mcp_servers.remote_docs]',
    'url = "https://mcp.example.com/sse"',
  ].join('\n');
  writeFileSync(codexTomlPath, codexOriginal, 'utf8');

  const cursorJsonPath = join(home, '.cursor', 'mcp.json');
  const cursorOriginal = JSON.stringify({
    mcpServers: {
      context7: {command: 'npx', args: ['-y', '@upstash/context7-mcp']},
      gmail: {url: 'https://gmail-mcp.example.com/mcp', headers: {Authorization: 'Bearer tok'}},
    },
  });
  writeFileSync(cursorJsonPath, cursorOriginal, 'utf8');

  const raw = discoverHostMcpRaw(home, {USERPROFILE: home, HOME: home});
  const byName = new Map(raw.map(item => [item.name, item]));
  assert.ok(byName.has('context7'));
  assert.deepEqual(byName.get('context7').agents.sort(), ['Codex', 'Cursor']);
  assert.equal(byName.get('context7').command, 'npx');
  assert.equal(byName.get('remote_docs').url, 'https://mcp.example.com/sse');
  assert.equal(byName.get('gmail').url, 'https://gmail-mcp.example.com/mcp');

  const store = new BotMcpStore(
    join(dir, 'userdata'),
    {
      isEncryptionAvailable: () => true,
      encryptString: s => Buffer.from(s, 'utf8'),
      decryptString: b => b.toString('utf8'),
    },
    {homeDir: home, env: {USERPROFILE: home, HOME: home}},
  );

  const initial = store.scan();
  assert.equal(initial.available, true);
  assert.equal(initial.servers.length, 0);
  assert.equal(initial.discovered.length, 3);

  // Import non-destructively from host
  const afterImport = store.importFromHost('context7');
  assert.equal(afterImport.servers.length, 1);
  assert.equal(afterImport.servers[0].name, 'context7');
  assert.deepEqual(afterImport.servers[0].envKeys, ['API_KEY']);
  assert.equal(afterImport.discovered.find(d => d.name === 'context7').alreadyImported, true);
  // Original files untouched
  assert.equal(readFileSync(codexTomlPath, 'utf8'), codexOriginal);
  assert.equal(readFileSync(cursorJsonPath, 'utf8'), cursorOriginal);

  const afterCustom = store.save({
    name: 'gmail',
    transport: 'http',
    url: 'https://gmail-mcp.example.com/mcp',
    headers: {Authorization: 'Bearer tok'},
    enabled: true,
  });
  assert.equal(afterCustom.servers.length, 2);
  const ids = afterCustom.servers.map(s => s.id);
  const prepare = () => {
    const tmp = temp(t);
    const env = {CODEX_HOME: join(home, '.codex')};
    const args = store.prepareCli('codex', ids, tmp, env);
    assert.doesNotMatch(JSON.stringify(args), /secret-c7|Bearer tok|--ignore-user-config/);
    assert.equal(env.CODEX_HOME, tmp);
    return {config: readFileSync(join(tmp, 'config.toml'), 'utf8'), env};
  };
  const {config, env: codexEnv} = prepare();
  assert.doesNotMatch(config, /secret-c7|Bearer tok/);
  assert.match(config, /context7.*command="npx".*env_vars=\["API_KEY"\]/s);
  assert.match(config, /gmail.*https:\/\/gmail-mcp\.example\.com\/mcp.*env_http_headers=\{"Authorization"="VELA_MCP_SECRET_\d+"\}/s);
  assert.equal(codexEnv.API_KEY, 'secret-c7');
  assert.ok(Object.values(codexEnv).includes('Bearer tok'));
  assert.equal(readFileSync(codexTomlPath, 'utf8'), codexOriginal);
  const claudeEnv = {};
  const args = store.prepareCli('claude', ids, temp(t), claudeEnv);
  assert.doesNotMatch(JSON.stringify(args), /secret-c7|Bearer tok/);
  const mcpJsonRaw = readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8');
  assert.doesNotMatch(mcpJsonRaw, /secret-c7|Bearer tok/);
  const {mcpServers} = JSON.parse(mcpJsonRaw);
  assert.match(mcpServers.context7.env.API_KEY, /^\$\{VELA_MCP_SECRET_\d+\}$/);
  assert.match(mcpServers.gmail.headers.Authorization, /^\$\{VELA_MCP_SECRET_\d+\}$/);
  assert.equal(claudeEnv[mcpServers.context7.env.API_KEY.slice(2, -1)], 'secret-c7');
  assert.equal(claudeEnv[mcpServers.gmail.headers.Authorization.slice(2, -1)], 'Bearer tok');
  store.toggle(ids[0], false);
  const {config: afterToggle} = prepare();
  assert.doesNotMatch(afterToggle, /context7/);
  assert.doesNotMatch(afterToggle, /secret-c7|Bearer tok/);
  assert.match(afterToggle, /gmail/);

  // Delete server
  const afterDelete = store.delete(ids[1]);
  assert.equal(afterDelete.servers.length, 1);
});

test('readCodexAuthIdentity decodes local display claims without exposing secrets', t => {
  const dir = temp(t);
  const payload = Buffer.from(JSON.stringify({
    email: 'sales@trade.example',
    exp: Math.floor(Date.now() / 1000) + 3600,
    'https://api.openai.com/auth': {chatgpt_plan_type: 'plus'},
  })).toString('base64url');
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({
    tokens: {id_token: `eyJhbGciOiJub25lIn0.${payload}.sig`, access_token: 'SECRET_ACCESS_TOKEN'},
  }), 'utf8');
  const identity = readCodexAuthIdentity(dir);
  assert.equal(identity.loggedIn, true);
  assert.equal(identity.email, 'sales@trade.example');
  assert.equal(identity.plan, 'Plus');
  assert.doesNotMatch(JSON.stringify(identity), /SECRET_ACCESS_TOKEN/);
});

test('translateActive ignores und sourceLang in live and cached responses and preserves Vietnamese follow target', async () => {
  const viMsg = {direction: 'in', peerJid, externalMsgId: 'M-VI', bodyText: 'Xin chào anh', sentAt: 1700000001};
  const okMsg = {direction: 'in', peerJid, externalMsgId: 'M-OK', bodyText: 'OK', sentAt: 1700000002};
  const cache = new Map();
  const queue = {
    getTranslation: m => cache.get(m.externalMsgId) ?? null,
    putTranslation: (m, r) => cache.set(m.externalMsgId, r),
  };
  const request = async (path, body) => {
    if (path === 'translate') {
      return body.messageId === 'db-vi'
        ? {translatedText: '你好', sourceLang: 'vi'}
        : {translatedText: '好的', sourceLang: 'und'};
    }
    return {
      messages: [
        {threadId: 't-vi', direction: 'in', id: 'db-vi', externalMsgId: 'M-VI', bodyText: 'Xin chào anh'},
        {threadId: 't-vi', direction: 'in', id: 'db-ok', externalMsgId: 'M-OK', bodyText: 'OK'},
      ],
    };
  };
  const chat = {threadId: 't-vi', peerJid, detectedLang: 'vi'};
  await translateActive(request, chat, {messages: [viMsg, okMsg]}, () => true, {queue});
  assert.equal(chat.detectedLang, 'vi');
  assert.equal(resolveDraftTargetLang({targetLang: 'follow'}, chat.detectedLang), 'vi');

  // Cached reload with only OK in view or both cached must also preserve vi and never overwrite with und
  const chatReload = {threadId: 't-vi', peerJid, detectedLang: 'vi'};
  await translateActive(assert.fail, chatReload, {messages: [okMsg]}, () => true, {queue});
  assert.equal(chatReload.detectedLang, 'vi');
  assert.equal(resolveDraftTargetLang({targetLang: 'follow'}, chatReload.detectedLang), 'vi');
});

test('processTree reaps detached unref grandchildren immediately when parent CLI exits 0', async t => {
  const dir = temp(t);
  const tree = await processTree(dir);
  assert.ok(tree.launch);
  let out = '';
  const script = `
    const {spawn} = require('node:child_process');
    const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    grand.unref();
    process.stdout.write(String(grand.pid));
    process.exit(0);
  `;
  const code = await executeContained(tree, {
    file: process.execPath,
    args: ['-e', script],
    cwd: dir,
    env: {...process.env, ELECTRON_RUN_AS_NODE: '1'},
    signal: AbortSignal.timeout(15000),
    onData: chunk => { out += chunk.toString(); },
  });
  assert.equal(code, 0);
  const grandPid = Number(out.trim());
  assert.ok(Number.isInteger(grandPid) && grandPid > 0, 'grandPid=' + out);
  let alive = true;
  for (let i = 0; i < 20 && alive; i++) {
    try { process.kill(grandPid, 0); await delay(25); }
    catch (err) { if (err.code === 'ESRCH') alive = false; else break; }
  }
  assert.equal(alive, false, `detached grandchild ${grandPid} survived parent CLI exit 0`);
});

test('translateActive integrates TranslationScheduler with trigger, 429 cooldown notice and scope cancel', async () => {
  const {TranslationScheduler} = await import('./translation-queue.mjs');
  const scheduler = new TranslationScheduler({concurrency: 2, debounceMs: 0});
  const calls = [];
  let rateLimitedNotices = 0;
  const msg1 = {...message, externalMsgId: 'M1', bodyText: 'Hello'};
  const msg2 = {...message, externalMsgId: 'M2', bodyText: 'World'};
  const stored = [
    {threadId: 'thread', direction: 'in', id: 'id1', externalMsgId: 'M1', bodyText: 'Hello'},
    {threadId: 'thread', direction: 'in', id: 'id2', externalMsgId: 'M2', bodyText: 'World'},
  ];
  const req = async path => {
    if (path.includes('/messages')) return {messages: stored};
    throw new Error('unexpected direct call');
  };
  const requestWithSignal = async (path, body) => {
    calls.push([path, body]);
    throw Object.assign(new Error('Too many requests'), {status: 429, retryAfterSec: 15});
  };
  const entries = await translateActive(req, {threadId: 'thread', peerJid}, {messages: [msg1, msg2]}, () => true, {
    scheduler,
    memberId: 'm1',
    accountId: 'a1',
    scopeKey: 'm1:meta:primary:' + peerJid,
    requestWithSignal,
    onRateLimited: () => { rateLimitedNotices++; },
  });
  assert.deepEqual(entries, []);
  assert.ok(calls.length >= 1);
  assert.equal(calls[0][1].trigger, 'auto');
  assert.ok(rateLimitedNotices >= 1);
  assert.ok(scheduler.stats('auto').cooldownUntil > Date.now());
  scheduler.cancelScope('m1:meta:primary:' + peerJid);
});
