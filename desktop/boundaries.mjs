import {createHash, X509Certificate} from 'node:crypto';
import {lstatSync, mkdirSync, realpathSync} from 'node:fs';
import {isAbsolute, join, relative} from 'node:path';
import {isSameOriginUrl, normalizeCertFingerprint} from '../src/chat-desktop-bridge.ts';

export const waOrigin = 'https://web.whatsapp.com';
export const zaloOrigin = 'https://chat.zalo.me';
export const zaloLoginOrigin = 'https://id.zalo.me';
export const metaOrigin = 'https://business.facebook.com';
export const metaEntryUrl = metaOrigin + '/?locale=zh';
export const metaLoginPopupPrefix = metaOrigin + '/business/loginrequest/fb/';
const images = 'img,video,canvas,svg image,[style*="background-image: url("],[style*="background: url("]';
const restore = images + ',[data-tk-floating-bar],[data-tk-outbox]';
export const META_DARK_CSS = '@media (prefers-color-scheme: dark){html{filter:invert(.93) hue-rotate(180deg)!important}'
  + ':is(' + restore + '){filter:hue-rotate(-180deg) invert(1) contrast(1.163)!important}'
  + ':is(' + restore.replace('svg image,', '') + ') :is(' + images + '){filter:none!important}}';

function secureHost(url, websocket = false) {
  if (typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    return !u.username && !u.password && !u.port && (u.protocol === 'https:' || (websocket && u.protocol === 'wss:'))
      ? u.hostname : '';
  } catch {
    return '';
  }
}

export function isAllowedMetaLoginPopupUrl(url) {
  return secureHost(url) === 'business.facebook.com'
    && new URL(url).pathname.startsWith('/business/loginrequest/fb/');
}

export function isMetaMainFrameUrl(url) {
  return ['business.facebook.com', 'www.facebook.com', 'm.facebook.com', 'facebook.com', 'www.messenger.com',
    'messenger.com', 'accountscenter.facebook.com', 'auth.meta.com'].includes(secureHost(url));
}

export function isMetaInPlaceUrl(url) {
  return /(^|\.)(facebook|messenger)\.com$/.test(secureHost(url));
}

export function isMetaRememberableUrl(url) {
  return isSameOriginUrl(url, metaOrigin) && !/^\/(business\/login|login)/.test(new URL(url).pathname);
}

export function allowedMetaRequest({url, resourceType}) {
  if (typeof url !== 'string') return false;
  if (resourceType === 'mainFrame') return isMetaMainFrameUrl(url);
  if (url.startsWith('blob:')) return isMetaMainFrameUrl(url.slice(5));
  if (url.startsWith('data:')) return ['image', 'media', 'font'].includes(resourceType);
  if (url === 'about:blank') return resourceType === 'subFrame';
  const host = secureHost(url, true);
  return ['facebook.com', 'fbcdn.net', 'facebook.net', 'messenger.com', 'fbsbx.com', 'meta.com']
    .some(domain => host === domain || host.endsWith('.' + domain));
}
export const securePreferences = Object.freeze({
  sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false,
  devTools: false, navigateOnDragDrop: false, safeDialogs: true, spellcheck: false,
});

export const chatViewPreferences = Object.freeze({...securePreferences, backgroundThrottling: false});

export function partitionForSlot(slot, platform = 'whatsapp') {
  if (typeof slot !== 'string' || !/^(primary|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/.test(slot)) {
    throw new Error('账号分区无效');
  }
  if (platform === 'whatsapp') return 'persist:wa-' + slot;
  if (platform === 'zalo') return 'persist:zalo-' + slot;
  if (platform === 'meta') return 'persist:meta-' + slot;
  throw new Error('账号分区无效');
}

export function memberNamespace({origin, workspaceId, memberId}) {
  if (!isSameOriginUrl(origin, origin) || new URL(origin).origin !== origin
    || [workspaceId, memberId].some(value => typeof value !== 'string' || !value.trim())) throw new Error('工作台身份无效');
  return createHash('sha256').update(JSON.stringify([origin, workspaceId, memberId])).digest('hex').slice(0, 32);
}

export function scopedPartitionForSlot(identity, slot, platform = 'whatsapp') {
  const legacy = partitionForSlot(slot, platform);
  return legacy.slice(0, -slot.length) + memberNamespace(identity) + '-' + slot;
}

export function botPartitionKey(identity) {
  return 'member-' + memberNamespace(identity);
}

export function botPath(root, name) {
  if (!isAbsolute(root) || !/^\.?[a-z0-9_][a-z0-9._-]*$/i.test(name) || name.endsWith('.')) {
    throw new Error('本机隔离路径无效');
  }
  const path = join(root, name);
  const realRoot = realpathSync.native(root);
  if (!lstatSync(realRoot).isDirectory()) throw new Error('本机隔离目录不可用');
  const stat = lstatSync(path, {throwIfNoEntry: false});
  if (stat) {
    if (stat.isSymbolicLink()) throw new Error('本机隔离目录不可用');
    const child = relative(realRoot, realpathSync.native(path));
    if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('本机隔离目录不可用');
  }
  return path;
}

export function botDirectory(root, name) {
  const path = botPath(root, name);
  if (!lstatSync(path, {throwIfNoEntry: false})) mkdirSync(path, {mode: 0o700});
  if (!lstatSync(botPath(root, name)).isDirectory()) throw new Error('本机隔离目录不可用');
  return path;
}

export function verifyPinnedCertificate({hostname, certificate, pinnedHost, pinnedSha256}) {
  const pin = normalizeCertFingerprint(pinnedSha256);
  if (!pin || !pinnedHost || hostname !== pinnedHost || !certificate) return -3;
  try {
    const actual = certificate.data ? new X509Certificate(certificate.data).fingerprint256
      : certificate.fingerprint256 ?? certificate.fingerprint;
    return normalizeCertFingerprint(actual) === pin ? 0 : -3;
  } catch {
    return -3;
  }
}

export function isTrustedTradeKitFrame(frameUrl, tradeKitOrigin) {
  return isSameOriginUrl(frameUrl, tradeKitOrigin);
}

export function registerHandlers(ipcMain, shell, tradeKitOrigin, methods) {
  for (const [name, method] of Object.entries(methods)) {
    ipcMain.handle('tk:' + name, (event, arg) => {
      const frame = event.senderFrame;
      if (!frame || shell.isDestroyed() || event.sender !== shell || frame !== shell.mainFrame
        || !isTrustedTradeKitFrame(frame.url, tradeKitOrigin)) throw new Error('请求来源无效');
      return method(arg);
    });
  }
}

const mediaDomains = ['whatsapp.com', 'whatsapp.net', 'fbcdn.net', 'facebook.net'];
const zaloDomains = ['zalo.me', 'zaloapp.com', 'zadn.vn', 'zdn.vn', 'zalo.vn', 'zalo.video', 'zapps.me'];

function allowedRequest({url, resourceType}, origins, domains) {
  if (typeof url !== 'string') return false;
  if (resourceType === 'mainFrame') return origins.some(origin => isSameOriginUrl(url, origin));
  if (url.startsWith('blob:')) return origins.some(origin => isSameOriginUrl(url.slice(5), origin));
  if (url.startsWith('data:')) return ['image', 'media', 'font'].includes(resourceType);
  if (url === 'about:blank') return resourceType === 'subFrame';
  try {
    const u = new URL(url);
    return !u.username && !u.password && !u.port && ['https:', 'wss:'].includes(u.protocol)
      && domains.some(domain => u.hostname === domain || u.hostname.endsWith('.' + domain));
  } catch {
    return false;
  }
}

export function allowedWhatsAppRequest(request) {
  return allowedRequest(request, [waOrigin], mediaDomains);
}

export function allowedZaloRequest(request) {
  return allowedRequest(request, [zaloOrigin, zaloLoginOrigin], zaloDomains);
}

export function allowedPlatformRequest(platform, request) {
  if (platform === 'zalo') return allowedZaloRequest(request);
  if (platform === 'meta') return allowedMetaRequest(request);
  return platform === 'whatsapp' && allowedWhatsAppRequest(request);
}

export async function guardSession(ses, config) {
  ses.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, answer) => answer({}));
  if (config?.tradeKitHost || config?.tradeKitOrigin) {
    const {tradeKitHost, pinnedCertSha256, tradeKitOrigin} = config;
    ses.setCertificateVerifyProc(({hostname, certificate}, answer) => {
      answer(verifyPinnedCertificate({hostname, certificate, pinnedHost: tradeKitHost, pinnedSha256: pinnedCertSha256}));
    });
    const pending = new Map();
    ses.webRequest.onBeforeRequest(({resourceType, url, method, id, webContentsId}, answer) => {
      if (isSameOriginUrl(url, tradeKitOrigin)) {
        const path = new URL(url).pathname;
        if (method === 'POST' && ['/api/login', '/api/setup', '/api/logout'].includes(path)) config.onSessionChange?.();
        if (webContentsId != null && path.startsWith('/api/') && config.sessionGeneration) {
          pending.set(id, config.sessionGeneration());
        }
      }
      answer({cancel: resourceType === 'mainFrame' && !isSameOriginUrl(url, tradeKitOrigin)});
    });
    ses.webRequest.onHeadersReceived?.(({id, statusCode, url, method}, answer) => {
      const expected = pending.get(id);
      pending.delete(id);
      if (expected !== undefined && expected === config.sessionGeneration()) {
        if (statusCode === 401) config.onSessionChange();
        if (method === 'POST' && statusCode === 200) {
          const match = new URL(url).pathname.match(/^\/api\/chat\/accounts\/([^/]+)\/status$/);
          if (match) config.onAccountChange(match[1]);
        }
      }
      answer({});
    });
    ses.webRequest.onErrorOccurred?.(({id}) => pending.delete(id));
    return ses.setProxy({mode: config.waProxyBypassTradeKit ? 'direct' : 'system'});
  }
  const agent = ses.getUserAgent().match(/^(Mozilla\/5\.0 .+?\(KHTML, like Gecko\)) .*?(Chrome\/[\d.]+).*?(Safari\/[\d.]+)/);
  if (agent) ses.setUserAgent(agent.slice(1).join(' '));
  const platform = config?.platform ?? 'whatsapp';
  ses.webRequest.onBeforeRequest((request, answer) => answer({cancel: !allowedPlatformRequest(platform, request)}));
  if (platform === 'zalo' && ses.cookies?.set) {
    try {
      await ses.cookies.set({url: zaloLoginOrigin, name: '_zlang', value: 'en', domain: '.zalo.me', path: '/', secure: true});
    } catch {
      // The login page also sets the language after redirects.
    }
  }
  return ses.setProxy({mode: 'system'});
}

function guardNavigation(page, allowed) {
  const navigation = event => {
    if (event.isMainFrame !== false && !allowed(event.url)) event.preventDefault();
  };
  page.on('will-navigate', navigation);
  page.on('will-redirect', navigation);
  page.on('will-attach-webview', event => event.preventDefault());
  page.on('select-bluetooth-device', (event, _devices, answer) => {
    event.preventDefault();
    answer('');
  });
}

export function guardPage(page, originOrOrigins, visible, options = {}) {
  const meta = originOrOrigins === metaOrigin || originOrOrigins?.platform === 'meta';
  const origins = meta ? [metaOrigin] : Array.isArray(originOrOrigins) ? originOrOrigins : [originOrOrigins];
  const platform = meta ? 'meta'
    : options.platform ?? (origins.includes(zaloOrigin) ? 'zalo' : origins.includes(waOrigin) ? 'whatsapp' : null);
  const allowed = meta ? isMetaMainFrameUrl : url => origins.some(origin => isSameOriginUrl(url, origin));
  const ses = originOrOrigins?.session ?? page.session;
  guardNavigation(page, allowed);
  page.setWindowOpenHandler(({url} = {}) => {
    if (meta && isAllowedMetaLoginPopupUrl(url)) {
      return {action: 'allow', overrideBrowserWindowOptions: {
        width: 1000, height: 760, autoHideMenuBar: true, minimizable: true,
        webPreferences: {...securePreferences, ...(ses ? {session: ses} : {})},
      }};
    }
    if (meta && isMetaInPlaceUrl(url)) {
      try { void page.loadURL?.(url)?.catch?.(() => {}); } catch {}
    }
    return {action: 'deny'};
  });
  if (meta) page.on('did-create-window', child => {
    guardNavigation(child.webContents, allowed);
    child.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    // The session's download handler below permits only the parent as sender.
    originOrOrigins.onChildWindow?.(child);
  });
  const download = (event, item, sender) => {
    const chain = item.getURLChain();
    const valid = url => {
      if (url.startsWith('blob:')) return allowed(url.slice(5));
      return platform ? url.startsWith('https:') && allowedPlatformRequest(platform, {url}) : allowed(url);
    };
    if (!visible() || sender !== page || !allowed(page.getURL()) || !chain.length || !chain.every(valid)) {
      event.preventDefault();
      return;
    }
    item.setSaveDialogOptions({title: '保存附件', buttonLabel: '保存到本机'});
  };
  ses.on('will-download', download);
  page.once('destroyed', () => ses.removeListener('will-download', download));
}
