import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter, once} from 'node:events';
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {isArrayBuffer} from 'node:util/types';
import {runInNewContext} from 'node:vm';
import {
  allowedMetaRequest, allowedPlatformRequest, isAllowedMetaLoginPopupUrl, isMetaInPlaceUrl, isMetaRememberableUrl,
  isMetaMainFrameUrl, metaEntryUrl, metaOrigin, metaLoginPopupPrefix, META_DARK_CSS,
  allowedWhatsAppRequest, guardPage, guardSession, isTrustedTradeKitFrame, partitionForSlot,
  registerHandlers, securePreferences, verifyPinnedCertificate, waOrigin,
} from './boundaries.mjs';
import {loadConfig} from './config.mjs';
import {chatClient, LocalQueue} from './local-queue.mjs';
import {cachedBubbleEntries, DraftTranslateController, resolveDraftDebounceMs, resolveDraftTargetLang, start, syncSnapshot, translateActive} from './main.mjs';
import {fillActiveComposer, readWhatsApp, runWhatsApp} from './wa-adapter.mjs';
import {runMeta} from './meta-adapter.mjs';

const origin = 'https://trade.test';
const waJid = '123456@c.us';
const peerJid = '654321@c.us';
const account = {id: 'account-1', waJid, status: 'active'};
const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');
function temp(t, close) {
  const dir = mkdtempSync(join(tmpdir(), 'trade-desktop-'));
  t.after(() => {
    close?.();
    rmSync(dir, {recursive: true, force: true});
  });
  return dir;
}

test('config precedence and TLS restrictions', t => {
  const dir = temp(t);
  const env = {LOCALAPPDATA: dir};
  const defaults = loadConfig([], env);
  assert.equal(defaults.tradeKitOrigin, 'https://paulzhou.xyz');
  assert.equal(defaults.autoTranslate, true);
  assert.equal(defaults.waZoom, 0.85);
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
  assert.match(main, /session.fromPartition\(partitionForSlot\(slot\)\)/);
  assert.match(main, /webPreferences: \{\.\.\.securePreferences, session: tradeKitSession, preload:/);
  assert.match(main, /webPreferences: \{\.\.\.securePreferences, session: ses\}/);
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

test('preload exposes exactly the bridge, never forwards events and every invocation checks the main frame', async () => {
  const handlers = {};
  const frame = {url: origin + '/chat'};
  const shell = {mainFrame: frame, isDestroyed: () => false};
  const event = {sender: shell, senderFrame: frame};
  const names = ['setWhatsAppLayout', 'getStatus', 'refreshSync', 'switchSlot', 'addSlot', 'fillComposer', 'setAutoTranslate',
    'setWhatsAppZoom', 'setSendTranslateConfig', 'switchPlatform', 'navigateHistory'];
  registerHandlers({handle: (key, fn) => handlers[key] = fn}, shell, origin,
    Object.fromEntries(names.map(name => [name, () => name])));
  let bridge;
  const ipcRenderer = Object.assign(new EventEmitter(), {invoke: key => handlers[key](event)});
  const contextBridge = {exposeInMainWorld(key, value) { assert.equal(key, 'tradeKitDesktop'); bridge = value; }};
  runInNewContext(source('preload.cjs'), {process: {isMainFrame: false}, require: () => ({ipcRenderer, contextBridge})});
  assert.equal(bridge, undefined);
  runInNewContext(source('preload.cjs'), {process: {isMainFrame: true}, require: () => ({ipcRenderer, contextBridge})});
  assert.deepEqual(Object.keys(bridge), [...names, 'onStatus', 'onActiveChat', 'onSyncNotice']);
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
});

const message = {externalMsgId: 'M1', peerJid, dir: 'in', bodyText: 'hello', sentAt: '2026-01-01T00:00:00Z'};
const snapshot = {waJid, threads: [{peerJid}], messages: [message]};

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

test('offline registration queues the snapshot, not credentials, and retries previously unavailable media', async t => {
  const root = temp(t, () => { queue.close(); other.close(); });
  const queue = new LocalQueue(root, origin, 'primary', waJid);
  const other = new LocalQueue(root, origin, 'primary', 'other');
  const input = {...snapshot, messages: [{...message, media: [{filename: 'image.jpg', sizeBytes: 4}]}]};
  await assert.rejects(syncSnapshot(input, queue, async () => { throw new Error('offline'); }, async () => null, assert.fail));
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
  assert.deepEqual(paths.slice(1), [['translate', {messageId: 'id1', mode: 'message', targetLang: 'zh'}]]);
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
      calls.push({path, body: body && JSON.parse(body)});
      if (path === 'register') return f.offline ? Response.json({error: 'offline'}, {status: 503}) : Response.json({account});
      if (path === 'sync') return Response.json({mediaIds: []});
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
  ipc('setWhatsAppLayout', {visible: true, bounds: {x: 0, y: 0, width: 400, height: 400}});
  const advance = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  page.emit('did-finish-load');
  await advance(0);
  await advance(500);
  calls.length = 0;
  return {f, page, calls, advance, ipc, retry: () => f.bubble.find(el => el.className === 'tk-inline-tr-retry').click()};
}

test('slot switching cannot discard the queue when the page status check fails', async t => {
  const {f, ipc} = await pollingFixture(t);
  f.modules.WAWebSendTextMsgChatAction = {sendTextMsgToChat() {}};
  f.input('报价');
  f.enter();
  const read = f.page.mainFrame.executeJavaScript;
  f.page.mainFrame.executeJavaScript = async () => { throw new Error('frame not ready'); };
  await assert.rejects(ipc('switchSlot', 'primary'), /消息待处理|正在加载/);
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
  await assert.rejects(ipc('switchSlot', 'primary'), /消息待处理/);
  await assert.rejects(ipc('addSlot'), /消息待处理/);
  assert.equal((await ipc('getStatus')).slots.length, 1);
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
  assert.deepEqual(entries, [{externalMsgId: msg.messageId, bodyText: 'Hello', text: '你好'}]);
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
  assert.equal(tr.hidden, false);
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
  const registrations = [], chats = [], history = [];
  const sessions = new Map();
  function fromPartition(key) {
    if (!sessions.has(key)) sessions.set(key, Object.assign(new EventEmitter(), {
      key, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
      setDisplayMediaRequestHandler() {}, setCertificateVerifyProc() {}, setProxy() {}, getUserAgent: () => '',
      webRequest: {onBeforeRequest() {}},
      async fetch(url, {body}) {
        const path = new URL(url).pathname.split('/').at(-1);
        if (path === 'register') {
          const data = JSON.parse(body);
          registrations.push(data);
          return Response.json({account: {...account, ...data}});
        }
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
    isDestroyed: () => false, isVisible: () => true, isFocused: () => true, isMinimized: () => false, getContentSize: () => [640, 480]});
  const root = temp(t, () => win.emit('closed'));
  const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
  const ipc = (name, value) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, value);
  let view, page, fixture;
  await start({
    app: {async whenReady() {}, getPath: () => root, quit() {}}, session: {fromPartition},
    BrowserWindow: function () { return win; },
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
  assert.throws(() => ipc('switchPlatform', 'invalid'), /不支持/);
  assert.throws(() => ipc('navigateHistory', 'invalid'), /方向/);
  const waSlot = (await ipc('addSlot')).slot;
  assert.deepEqual(read('slots.json'), ['primary', waSlot]);
  const status = await ipc('switchPlatform', 'meta');
  assert.equal(status.slot, 'primary');
  assert.equal(status.platform, 'meta');
  assert.equal(page.loaded, metaEntryUrl);
  assert.equal(page.session.key, 'persist:meta-primary');
  assert.equal(ipc('switchPlatform', 'meta'), status);
  // While Meta is still loading before first login, switching back to WhatsApp must not deadlock.
  page.isLoadingMainFrame = () => true;
  assert.equal((await ipc('switchPlatform', 'whatsapp')).platform, 'whatsapp');
  await ipc('switchPlatform', 'meta');
  page.emit('dom-ready');
  await flushMeta();
  assert.deepEqual(page.css, {css: META_DARK_CSS, options: {cssOrigin: 'user'}});
  const show = platform => ipc('setWhatsAppLayout', {platform, visible: true, bounds: {x: 0, y: 0, width: 300, height: 300}});
  show('whatsapp');
  assert.equal(view.visible, false);
  show('meta');
  assert.equal(view.visible, true);
  ipc('setWhatsAppLayout', {visible: false, bounds: null});
  assert.equal(view.visible, false);
  show('meta');
  fixture.scope.scope_name = '';
  assert.equal((await ipc('refreshSync')).waState, 'loading');
  assert.equal(ipc('getStatus').waJid, metaOwner);
  fixture.scope.scope_name = 'Page A';
  assert.equal((await ipc('refreshSync')).waState, 'ready');
  assert.deepEqual(registrations[0], {waJid: metaOwner, label: 'Page A', displayPhone: ''});
  assert.equal(chats.at(-1).platform, 'meta');
  assert.equal((await ipc('fillComposer', {text: 'test'})).ok, true);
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
  ipc('navigateHistory', 'back');
  ipc('navigateHistory', 'forward');
  assert.deepEqual(history, ['back', 'forward']);
  const child = Object.assign(new EventEmitter(), {webContents: contents({}), isDestroyed: () => false,
    destroy() { this.closed = true; this.emit('closed'); }});
  page.emit('did-create-window', child);
  const metaSlot = (await ipc('addSlot')).slot;
  assert.ok(child.closed);
  assert.deepEqual(read('meta-slots.json'), ['primary', metaSlot]);
  assert.deepEqual(read('slots.json'), ['primary', waSlot]);
  assert.equal((await ipc('switchPlatform', 'whatsapp')).slot, waSlot);
  assert.equal((await ipc('switchPlatform', 'meta')).slot, metaSlot);
  await ipc('switchSlot', 'primary');
  assert.equal(page.loaded, url);
  await fixture.peek();
  fixture.box.innerText = '待发送';
  assert.ok(fixture.event('keydown'));
  await assert.rejects(ipc('switchPlatform', 'whatsapp'), /消息待处理/);
  assert.equal(ipc('getStatus').platform, 'meta');
});
