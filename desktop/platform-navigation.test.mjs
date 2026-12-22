import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import * as net from './boundaries.mjs';
import {runZalo} from './zalo-adapter.mjs';

const {waOrigin, metaOrigin, zaloOrigin, zaloLoginOrigin} = net;
const chats = {whatsapp: waOrigin, zalo: zaloOrigin, meta: metaOrigin};
const main = url => ({url, resourceType: 'mainFrame'});

async function session(options) {
  const ses = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler(fn) { this.check = fn; },
    setPermissionRequestHandler(fn) { this.request = fn; },
    setDevicePermissionHandler(fn) { this.device = fn; },
    setDisplayMediaRequestHandler(fn) { this.display = fn; },
    setProxy() {}, setCertificateVerifyProc() {}, setUserAgent() {}, getUserAgent: () => '',
    webRequest: {onBeforeRequest(fn) { ses.filter = fn; }},
  });
  await net.guardSession(ses, options);
  return ses;
}

function page(session, url) {
  return Object.assign(new EventEmitter(), {session, getURL: () => url, setWindowOpenHandler() {}});
}

function blocked(target, event, details) {
  let count = 0;
  target.emit(event, {...details, preventDefault() { count++; }});
  return count;
}

test('verification resources cannot become main frames or attachment sources', () => {
  const shared = [
    ['https://www.google.com/recaptcha/api2/anchor?k=private', 'subFrame'],
    ['https://www.gstatic.com/recaptcha/releases/a/style.css', 'stylesheet'],
    ['https://www.gstatic.com/recaptcha/releases/a/api.js', 'script'],
    ['https://recaptcha.net/recaptcha/x', 'image'],
    ['https://www.recaptcha.net/recaptcha/api2/reload', 'xhr'],
  ];
  for (const platform of ['meta', 'zalo']) {
    const extra = platform === 'zalo' ? [
      ['https://js.hcaptcha.com/1/api.js', 'script'], ['https://challenges.cloudflare.com/turnstile/x', 'subFrame'],
    ] : [
      ['https://fonts.gstatic.com/s/roboto/v1/x.woff2', 'font'],
      ['https://fonts.googleapis.com/css?family=Roboto:400,700', 'stylesheet'],
      ['https://www.googleapis.com/recaptcha/api2/reload', 'xhr'],
    ];
    for (const [url, resourceType] of [...shared, ...extra]) {
      assert.ok(net.allowedPlatformRequest(platform, {url, resourceType}), url);
      assert.equal(net.allowedPlatformRequest(platform, main(url)), false);
      assert.equal(net.allowedPlatformDownload(platform, url), false);
      assert.equal(net.allowedPlatformRequest('whatsapp', {url, resourceType}), false);
    }
    for (const url of ['http://www.google.com/recaptcha/x', 'https://www.google.com/maps', 'https://www.gstatic.com/recaptcha2/x',
      'https://recaptcha.net.evil', 'https://a@recaptcha.net', 'https://recaptcha.net:123', 'wss://recaptcha.net',
      'https://www.googleapis.com/drive', 'https://foo.googleapis.com/recaptcha/x', 'blob:https://recaptcha.net/x']) {
      assert.equal(net.allowedPlatformRequest(platform, {url, resourceType: 'script'}), false, url);
    }
    for (const url of ['about:blank', 'data:text/html,hi', 'blob:' + chats[platform] + '/id']) {
      assert.equal(net.allowedPlatformRequest(platform, main(url)), false);
    }
    assert.ok(net.allowedPlatformRequest(platform, {url: 'about:blank', resourceType: 'subFrame'}));
    assert.equal(net.allowedPlatformRequest(platform, {url: 'about:blank', resourceType: 'script'}), false);
    assert.equal(net.allowedPlatformRequest(platform, {url: 'data:text/html,x', resourceType: 'subFrame'}), false);
    assert.ok(net.allowedPlatformDownload(platform, 'blob:' + chats[platform] + '/id'));
    assert.equal(net.allowedPlatformDownload(platform, 'blob:' + waOrigin + '/id'), false);
  }
});

test('managed frames, redirects, downloads and redacted diagnostics use separate rules', async t => {
  const log = t.mock.method(console, 'warn', () => {});
  const ses = await session({platform: 'meta'});
  const parent = page(ses, metaOrigin);
  net.guardPage(parent, {platform: 'meta', session: ses}, () => true);
  const url = 'https://www.google.com/recaptcha/api2/anchor?k=private';
  const hidden = 'https://user:pass@outside.example/secret?token=private#answer';
  for (const event of ['will-frame-navigate', 'will-redirect']) {
    assert.equal(blocked(parent, event, {url, isMainFrame: false}), 0);
    assert.equal(blocked(parent, event, {url, isMainFrame: true}), 1);
    assert.equal(blocked(parent, event, {url: hidden, isMainFrame: false}), 1);
  }
  ses.filter({url: hidden, resourceType: 'script'}, result => assert.equal(result.cancel, true));
  let denied = 0, saved = 0;
  for (const chain of [[metaOrigin, url, metaOrigin], ['https://cdn.fbcdn.net/image.jpg']]) {
    ses.emit('will-download', {preventDefault() { denied++; }}, {
      getURLChain: () => chain, setSaveDialogOptions() { saved++; },
    }, parent);
  }
  assert.deepEqual([denied, saved], [1, 1]);
  const logs = JSON.stringify(log.mock.calls.map(call => call.arguments));
  assert.match(logs, /outside\.example/);
  assert.doesNotMatch(logs, /private|secret|answer|pass|token|anchor/);
});

test('Zalo redirects stay within exact HTTPS domain families and adapters only run on chat or login', async () => {
  const ses = await session({platform: 'zalo'});
  const p = page(ses, zaloOrigin);
  net.guardPage(p, [zaloOrigin, zaloLoginOrigin], () => true);
  for (const url of ['https://zalo.me', 'https://a.b.zalo.me:443/path', 'https://zaloapp.com', 'https://id.zaloapp.com/login']) {
    assert.ok(net.isZaloMainFrameUrl(url));
    assert.ok(net.allowedZaloRequest(main(url)));
    assert.equal(blocked(p, 'will-navigate', {url}), 0);
    assert.equal(blocked(p, 'will-redirect', {url}), 0);
  }
  for (const url of ['https://evil-zalo.me', 'https://zalo.me.bad', 'https://evilzaloapp.com', 'http://chat.zalo.me',
    'https://chat.zalo.me:444', 'https://user:pass@zalo.me', 'https://zdn.vn', 'blob:https://zalo.me/id']) {
    assert.equal(net.isZaloMainFrameUrl(url), false);
    assert.equal(net.allowedZaloRequest(main(url)), false);
    assert.equal(blocked(p, 'will-navigate', {url}), 1);
  }
  p.isDestroyed = () => false;
  p.isLoadingMainFrame = () => true;
  p.mainFrame = {url: 'https://login.zaloapp.com', executeJavaScript: assert.fail};
  for (const action of ['boot', 'read', 'peek', 'probe']) {
    const result = await runZalo(p, action);
    assert.equal(result.transitioning, true);
    assert.equal(result.ready, false);
    assert.equal(result.waState, 'loading');
    assert.match(result.message, /跳转/);
    if (action === 'peek') assert.deepEqual(result.retranslateRequests, []);
  }
  assert.equal(await runZalo(p, 'hasOutgoing'), false);
  p.isLoadingMainFrame = () => false;
  p.mainFrame.url = zaloOrigin;
  p.mainFrame.executeJavaScript = () => ({waState: 'ready', waJid: 'zalo:123456'});
  assert.equal((await runZalo(p, 'read')).waJid, 'zalo:123456');
});

test('Chrome UA cleanup keeps the actual OS, engine and version and preserves unknown formats', () => {
  for (const os of ['Windows NT 10.0; Win64; x64', 'Macintosh; Intel Mac OS X 10_15_7']) {
    const prefix = 'Mozilla/5.0 (' + os + ') AppleWebKit/537.36 (KHTML, like Gecko) ';
    const chrome = prefix + 'Chrome/150.0.7654.31 Safari/537.36';
    assert.equal(net.cleanChromeUserAgent(prefix + 'Vela/1.0 Chrome/150.0.7654.31 Electron/45.7.0 Safari/537.36'), chrome);
    assert.equal(net.cleanChromeUserAgent(chrome), chrome);
  }
  for (const ua of ['', 'custom Electron/45.7', 'Mozilla/5.0 Vela/1 Chrome/151']) assert.equal(net.cleanChromeUserAgent(ua), ua);
});

function ask(ses, wc, requestingUrl, permission = 'notifications', isMainFrame = true) {
  const replies = [];
  ses.request(wc, permission, value => replies.push(value), {requestingUrl, isMainFrame});
  assert.equal(replies.length, 1);
  return replies[0];
}

test('Electron notification request and synchronous check validate platform, frame and service worker origins', async () => {
  for (const [platform, origin] of Object.entries(chats)) {
    const ses = await session({platform});
    const wc = page(ses, origin);
    const url = origin + '/inbox';
    const check = (contents, details) => ses.check(contents, 'notifications', origin, details);
    assert.equal(ask(ses, wc, url), true);
    assert.equal(ask(ses, wc, url, 'notifications', false), false);
    assert.equal(ask(ses, null, url), false);
    assert.equal(check(wc, {requestingUrl: url, embeddingOrigin: origin}), true);
    assert.equal(check(null), true);
    assert.equal(check(null, {requestingUrl: url}), true);
    assert.equal(check(wc, {isMainFrame: false}), false);
    for (const other of [...Object.values(chats).filter(value => value !== origin), zaloLoginOrigin,
      'https://www.facebook.com', 'https://workbench.example', origin + '.evil', 'blob:' + origin + '/id', '']) {
      assert.equal(ask(ses, wc, other), false);
      assert.equal(ses.check(null, 'notifications', other, {requestingUrl: url}), false);
      assert.equal(check(null, {embeddingOrigin: other}), false);
      assert.equal(check(wc, {requestingUrl: other}), false);
      assert.equal(check(page(ses, other)), false);
    }
    for (const permission of ['media', 'geolocation', 'display-capture', 'usb', 'midi', 'midiSysex', 'camera', 'microphone']) {
      assert.equal(ask(ses, wc, url, permission), false);
      assert.equal(ses.check(null, permission, origin), false);
    }
    assert.equal(ses.device(), false);
    ses.display({}, result => assert.deepEqual(result, {}));
  }
});

test('workbench, unrecognized partitions and Meta login children never receive notification permission', async () => {
  for (const options of [{tradeKitOrigin: 'https://workbench.example', platform: 'whatsapp'}, {}, {platform: 'unknown'}]) {
    const ses = await session(options);
    assert.equal(ask(ses, page(ses, waOrigin), waOrigin), false);
    assert.equal(ses.check(null, 'notifications', waOrigin), false);
  }
  const ses = await session({platform: 'meta'});
  const parent = page(ses, metaOrigin);
  const child = page(ses, metaOrigin);
  net.guardPage(parent, {platform: 'meta', session: ses}, () => true);
  parent.emit('did-create-window', {webContents: child});
  assert.equal(ask(ses, child, metaOrigin), false);
  assert.equal(ses.check(child, 'notifications', metaOrigin), false);
  assert.equal(ask(ses, parent, metaOrigin), true);
});
