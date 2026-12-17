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
  allowedWhatsAppRequest, guardPage, guardSession, isTrustedTradeKitFrame, partitionForSlot,
  registerHandlers, securePreferences, verifyPinnedCertificate, waOrigin,
} from './boundaries.mjs';
import {loadConfig} from './config.mjs';
import {chatClient, LocalQueue} from './local-queue.mjs';
import {cachedBubbleEntries, DraftTranslateController, resolveDraftDebounceMs, resolveDraftTargetLang, start, syncSnapshot, translateActive} from './main.mjs';
import {fillActiveComposer, readWhatsApp, runWhatsApp} from './wa-adapter.mjs';
import {quoteWarning} from './outbox.mjs';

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
    'setWhatsAppZoom', 'setSendTranslateConfig'];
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
  drafts.update({...next, urgentSend: true}, config, chat);
  drafts.update({...next, urgentSend: true}, config, chat);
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
  const input = {waJid, activeChat: {peerJid}, urgentSend: true};
  async function run(n, settings = config, owner = waJid) {
    drafts.update({...input, waJid: owner, composerText: '测试' + n}, settings);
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

test('Japanese allows translated kanji, but a verbatim echo requires a deliberate edit or bypass', async () => {
  const f = sendFixture('ja');
  await f.peek();
  f.input('明天发货');
  f.enter();
  await f.complete((await f.peek()).outgoing[0], ' 明天发货 ');
  assert.equal(f.sent.length, 0);
  assert.match(f.main.textContent, /明天发货/);
  f.press('重发');
  await f.complete((await f.peek()).outgoing[0], '明日発送します');
  assert.equal(f.sent[0].text, '明日発送します');
});

test('outbound quote checks reject changed commercial values and allow localized numbers', () => {
  const original = 'JKM630N-66HL4M 型号 630W 每柜720块，FOB 每瓦0.096美元';
  const ok = 'FOB USD 0.096 per W, 720 panels of JKM630N-66HL4M rated 630 W';
  assert.equal(quoteWarning(original, ok, 'en'), '');
  assert.equal(quoteWarning('每柜1000块，单价0.096美元', '1.000 tấm, đơn giá 0,096 USD', 'vi'), '');
  assert.equal(quoteWarning('可以发货了', 'Ready for shipment', 'en'), '');
  assert.ok(quoteWarning('每瓦0.096美元', '0.096 USD/kW', 'en'));
  assert.ok(quoteWarning('630W 每柜720块', '720W, 630 units', 'en'));
  for (const [from, to] of [['USD', 'EUR'], ['FOB', 'CIF'], ['0.096', '0.96'], ['720', '702'],
    ['630 W', '630 kW'], ['JKM630N', 'JKM630P']]) {
    assert.ok(quoteWarning(original, ok.replace(from, to), 'en'), from);
  }
});

test('mismatched prices stay in the preview or a failure row, never sent automatically', async () => {
  const f = sendFixture();
  await f.peek();
  const sourceText = '单价100美元';
  f.input(sourceText);
  await f.push('ready', {sourceText, translatedText: 'USD 10'});
  f.enter();
  assert.equal(f.box.textContent, sourceText);
  assert.match(f.bar().textContent, /核对/);
  f.input('单价100美元，运费另计');
  f.enter();
  const [job] = (await f.peek()).outgoing;
  await f.complete(job, 'USD 10');
  assert.match(f.main.textContent, /核对金额/);
  assert.equal(f.sent.length, 0);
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
  await f.complete((await f.peek()).outgoing[0], '仍含中文');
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

test('draft bar is in flow, text-only, editable and sends the edit on one real Enter', async () => {
  const f = liveFixture();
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
  assert.equal(f.target.sends, 1);
  assert.equal(f.box.textContent, 'Edited');
  assert.equal(f.bar(), undefined);
});

test('synthetic, modified, composing, disabled and non-Chinese Enter never trigger replacement or sending', async () => {
  const f = liveFixture();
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
  assert.equal(f.target.sends, 0);
});

test('trusted Enter queues once, consumes once and rechecks the replaced text and current peer before click', async () => {
  for (const change of ['none', 'peer', 'owner', 'text']) {
    const f = liveFixture();
    await f.peek();
    f.input('你好');
    await f.push('loading');
    assert.equal(f.enter(), true);
    assert.equal((await f.peek()).urgentSend, true);
    assert.match(f.bar().textContent, /翻译完成后自动发送/);
    const result = f.push('ready');
    if (change === 'peer') f.target.id = 'other';
    if (change === 'owner') f.target.owner = 'other';
    if (change === 'text') f.box.textContent = 'changed';
    await result;
    await f.push('ready');
    assert.equal(f.target.sends, change === 'none' ? 1 : 0);
    assert.equal((await f.peek()).urgentSend, false);
  }
});

test('queued Enter is cancelled by edits, navigation, account changes, IME, timeout, disabling or original-text bypass', async () => {
  for (const change of ['edit', 'peer', 'owner', 'composition', 'expired', 'disabled', 'bypass', 'error']) {
    const f = liveFixture();
    await f.peek();
    f.input('你好');
    assert.equal(f.enter(), true);
    if (change === 'edit') { f.input('新文本'); f.input('你好'); }
    if (change === 'peer') { f.target.id = 'other'; f.chats.emit('change:active'); f.target.id = peerJid; }
    if (change === 'owner') { f.target.owner = 'other'; await f.peek(); f.target.owner = waJid; }
    if (change === 'composition') {
      f.box.dispatchEvent({type: 'compositionstart'});
      f.box.dispatchEvent({type: 'compositionend'});
    }
    if (change === 'expired') f.target.now += 10000;
    if (change === 'disabled') await f.peek(false);
    if (change === 'bypass') {
      f.bar().find(el => el.textContent === '发原文').click();
      await f.push('idle', {visible: false});
      assert.equal((await f.peek()).bypassed, true);
      assert.equal(f.enter(), false);
      assert.equal(f.bar(), undefined);
    }
    if (change === 'error') {
      await f.push('error');
      f.bar().find(el => el.textContent === '重试').click();
      assert.equal((await f.peek()).retryNonce, 1);
    }
    assert.equal((await f.peek()).urgentSend, false, change);
    await f.push('ready');
    assert.equal(f.box.textContent, '你好', change);
    assert.equal(f.target.sends, 0, change);
  }
});

test('oversized Chinese never submits a truncated translation or silently sends the original', async () => {
  const f = liveFixture();
  await f.peek();
  const text = '中'.repeat(4001);
  f.input(text);
  assert.equal((await f.peek()).composerText, '');
  assert.equal(f.enter(), true);
  assert.match(f.bar().textContent, /分段翻译/);
  await f.push('ready', {sourceText: text.slice(0, 4000)});
  assert.equal(f.box.textContent, text);
  assert.equal(f.target.sends, 0);
  f.bar().find(el => el.textContent === '发原文').click();
  assert.equal(f.enter(), false);
});

test('an early retry before the first heartbeat still belongs to the displayed chat', async () => {
  const f = liveFixture();
  await runWhatsApp(f.page, 'render', {waJid, peerJid, args: [[{externalMsgId: 'M1', text: '你好'}]]});
  f.bubble.find(el => el.className === 'tk-inline-tr-retry').click();
  assert.equal((await f.peek()).retranslateRequests[0]?.externalMsgId, 'M1');
});

test('forged public state cannot authorize delivery, stale ready cannot cross settings or draft generations', async () => {
  const f = liveFixture();
  await f.peek();
  f.input('你好');
  const {draftRevision} = await f.peek();
  f.state().barState.sendWhenReady = {waJid, peerJid, sourceText: '你好', expiresAt: 5000};
  await f.push('ready');
  assert.equal(f.target.sends, 0);
  assert.equal(f.box.textContent, '你好');
  await f.peek(false);
  await f.peek();
  await f.push('ready', {draftRevision});
  assert.equal(f.bar(), undefined);
  assert.equal(f.enter(), true);
  await f.push('ready', {sourceText: '不匹配'});
  assert.equal(f.target.sends, 0);
  assert.equal(f.box.textContent, '你好');
  f.input('不同');
  await f.push('ready');
  assert.equal(f.bar(), undefined);
  assert.equal(f.target.sends, 0);
});

async function editingFixture() {
  const f = liveFixture();
  await f.peek();
  f.input('你好');
  await f.push('ready');
  f.bar().children[0].click();
  return {...f, editor: f.bar().children[0]};
}

test('background language changes cannot replace an active or saved edit or arm a deferred send', async () => {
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
    assert.equal((await f.peek()).urgentSend, false);
    await f.push('ready', other);
    assert.equal(f.target.sends, 1);
    assert.equal(f.box.textContent, 'Custom English Edit');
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
  assert.equal(f.box.textContent, 'Hello');
  assert.equal(f.target.sends, 1);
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
    f.input('新的中文');
    assert.equal((await f.peek()).isComposing, false);
    assert.equal(f.enter(), true);
    assert.equal((await f.peek()).urgentSend, true);
    assert.equal(f.target.sends, 0);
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

test('guard the native fallback against replacement after a peer change or further typing', async () => {
  for (const reason of ['new input', 'switch', 'intact']) {
    const f = liveFixture();
    const peek = () => runWhatsApp(f.page, 'peek', {nativeCommit: true, sendConfig: {enabled: true}});
    await peek();
    f.input('你好');
    await f.push('ready');
    f.enter();
    const req = (await peek()).commitRequest;
    const prep = await runWhatsApp(f.page, 'prepareReplace', req);
    assert.ok(prep.ok);
    if (reason === 'new input') f.input('下一句');
    if (reason === 'switch') {
      f.target.id = '99999@c.us';
      f.chats.emit('change:active');
    }
    assert.equal(await runWhatsApp(f.page, 'checkReplace', {...req, ...prep}), reason === 'intact');
    assert.equal(f.target.sends, 0);
  }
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

test('replaceComposerAndSend survives async Lexical commit, wds-ic-send-filled mount and mid-commit peek, and aborts on switch', async () => {
  for (const mode of ['send', 'switch']) {
    const listeners = {};
    const target = {owner: waJid, id: peerJid, sends: 0};
    let sendMounted = false;
    const chats = Object.assign(new EventEmitter(), {getActive: () => target});
    const all = new EventEmitter();
    const modules = {
      WAWebChatCollection: {ChatCollection: chats}, WAWebMsgCollection: {MsgCollection: all},
      WAWebUserPrefsMeUser: {getMaybeMePnUser: () => target.owner},
    };
    class El {
      constructor(tag) { this.tag = tag; this.children = []; this.style = {}; this.dataset = {}; this.text = ''; this.events = {}; }
      set textContent(v) { this.text = v; this.children = []; }
      get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
      setAttribute(k, v) { this[k] = v; }
      getAttribute(k) { return this[k]; }
      appendChild(n) { n.parentNode = this; this.children.push(n); }
      addEventListener(k, fn) { this.events[k] = fn; }
      focus() {}
      dispatchEvent(e) { listeners[e.type]?.({...e, type: e.type, target: this}); }
      click() { this.events.click?.({preventDefault() {}, stopPropagation() {}}); }
      remove() { this.parentNode.children = this.parentNode.children.filter(n => n !== this); }
      replaceWith(n) { n.parentNode = this.parentNode; this.parentNode.children[this.parentNode.children.indexOf(this)] = n; }
      find(fn) { return fn(this) ? this : this.children.map(c => c.find(fn)).find(Boolean); }
    }
    const main = new El('main');
    const box = new El('editable');
    const footer = new El('footer');
    main.appendChild(footer);
    footer.appendChild(box);
    footer.insertAdjacentElement = (_where, el) => { el.parentNode = main; main.children.splice(main.children.indexOf(footer), 0, el); };
    const sendButton = {
      disabled: false,
      click() {
        target.sends++;
        box.textContent = '';
      },
    };
    const sendIcon = {closest: sel => sel === 'button' ? sendButton : null};
    const document = {
      querySelector: sel => sel === '#pane-side' ? {} : sel === '#main footer' ? footer
        : sel.includes('wds-ic-send-filled') ? (sendMounted ? sendIcon : null)
        : sel.includes('contenteditable') ? box : null,
      querySelectorAll: () => [],
      createElement: tag => new El(tag),
      createRange: () => ({selectNodeContents() {}}),
      execCommand(cmd, _ui, value) {
        if (cmd === 'selectAll') return true;
        if (cmd === 'insertText') {
          setTimeout(() => {
            box.textContent = value + '\u200b';
            box.dispatchEvent({type: 'input', isComposing: false});
          }, 30);
          setTimeout(() => { sendMounted = true; }, 55);
          return false;
        }
        return false;
      },
      addEventListener(k, fn) { listeners[k] = fn; },
    };
    const context = {
      location: {origin: waOrigin},
      window: {require: name => modules[name], getSelection: () => ({removeAllRanges() {}, addRange() {}})},
      document, setTimeout, Date,
      InputEvent: class { constructor(type) { this.type = type; } },
    };
    const page = {
      isDestroyed: () => false, isLoadingMainFrame: () => false,
      mainFrame: {url: waOrigin, executeJavaScript: script => runInNewContext(script, context)},
    };
    const peek = () => runWhatsApp(page, 'peek', {sendConfig: {enabled: true, targetLangLabel: '英语'}});
    await peek();
    box.textContent = '我们是这样的一个形式';
    box.dispatchEvent({type: 'input', isComposing: false});
    await runWhatsApp(page, 'floatingBar', {
      visible: true, status: 'ready', waJid, peerJid,
      sourceText: '我们是这样的一个形式', targetLangLabel: '英语', translatedText: 'This is our format.', latencyMs: 800,
    });
    const bar = main.find(n => n['data-tk-floating-bar'] === '1');
    bar.children[0].click();
    const editor = bar.children[0];
    assert.equal(editor.tag, 'textarea');
    editor.value = 'This is the format we use.';
    listeners.keydown({target: editor, key: 'Enter', isTrusted: true, preventDefault() {}, stopImmediatePropagation() {}});
    await new Promise(resolve => setTimeout(resolve, 18));
    if (mode === 'switch') {
      target.id = 'other@c.us';
      chats.emit('change:active');
    } else {
      await peek();
    }
    await new Promise(resolve => setTimeout(resolve, 120));
    if (mode === 'send') {
      assert.equal(target.sends, 1);
      assert.equal(box.textContent, '');
    } else {
      assert.equal(target.sends, 0);
    }
  }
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

test('native commit drains once from private closure, runs selectAll+insertText and sends without page tampering', async () => {
  const f = liveFixture();
  await runWhatsApp(f.page, 'peek', {sendConfig: {enabled: true, targetLangLabel: '英语'}, nativeCommit: true});
  f.input('你是书');
  await f.push('ready', {sourceText: '你是书', translatedText: 'You are a book'});
  assert.equal(f.enter(), true);
  assert.equal(f.target.sends, 0);
  const first = await runWhatsApp(f.page, 'peek', {sendConfig: {enabled: true, targetLangLabel: '英语'}, nativeCommit: true});
  assert.deepEqual({...first.commitRequest}, {waJid, peerJid, sourceText: '你是书', finalText: 'You are a book'});
  const second = await runWhatsApp(f.page, 'peek', {sendConfig: {enabled: true, targetLangLabel: '英语'}, nativeCommit: true});
  assert.equal(second.commitRequest, null);
  const prep = await runWhatsApp(f.page, 'prepareReplace', first.commitRequest);
  assert.equal(prep.ok, true);
  f.box.textContent = 'You are a book';
  const outcome = await runWhatsApp(f.page, 'confirmSend', {...first.commitRequest, seq: prep.seq, revision: prep.revision});
  assert.equal(outcome.sent, true);
  assert.equal(f.target.sends, 1);
  await runWhatsApp(f.page, 'finishReplace', prep.seq);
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
