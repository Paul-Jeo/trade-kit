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
import {syncSnapshot, translateActive} from './main.mjs';
import {readWhatsApp, runWhatsApp} from './wa-adapter.mjs';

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
  mkdirSync(join(dir, 'TradeKitDesktop'));
  writeFileSync(join(dir, 'TradeKitDesktop', 'config.json'), '\uFEFF' + JSON.stringify({serverUrl: origin, autoTranslate: false}));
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
  assert.doesNotMatch(main + source('wa-adapter.mjs') + source('preload.cjs'), /\bfetch\s*\(/);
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
  const names = ['setWhatsAppLayout', 'getStatus', 'refreshSync', 'switchSlot', 'addSlot', 'fillComposer', 'setAutoTranslate'];
  registerHandlers({handle: (key, fn) => handlers[key] = fn}, shell, origin,
    Object.fromEntries(names.map(name => [name, () => name])));
  let bridge;
  const ipcRenderer = Object.assign(new EventEmitter(), {invoke: key => handlers[key](event)});
  const contextBridge = {exposeInMainWorld(key, value) { assert.equal(key, 'tradeKitDesktop'); bridge = value; }};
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
  assert.doesNotMatch(source('wa-adapter.mjs'), /innerHTML|outerHTML|insertAdjacentHTML|\.click\(|KeyboardEvent|sendTextMsg|Enter/);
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
