import {X509Certificate} from 'node:crypto';
import {isSameOriginUrl, normalizeCertFingerprint} from '../src/chat-desktop-bridge.ts';

export const waOrigin = 'https://web.whatsapp.com';
export const securePreferences = Object.freeze({
  sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false,
  devTools: false, navigateOnDragDrop: false, safeDialogs: true, spellcheck: false,
});

export function partitionForSlot(slot) {
  if (typeof slot !== 'string' || !/^(primary|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/.test(slot)) {
    throw new Error('账号分区无效');
  }
  return 'persist:wa-' + slot;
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
export function allowedWhatsAppRequest({url, resourceType}) {
  if (typeof url !== 'string') return false;
  if (resourceType === 'mainFrame') return isSameOriginUrl(url, waOrigin);
  if (url.startsWith('blob:')) return isSameOriginUrl(url.slice(5), waOrigin);
  if (url.startsWith('data:')) return ['image', 'media', 'font'].includes(resourceType);
  if (url === 'about:blank') return resourceType === 'subFrame';
  try {
    const u = new URL(url);
    return !u.username && !u.password && !u.port && ['https:', 'wss:'].includes(u.protocol)
      && mediaDomains.some(domain => u.hostname === domain || u.hostname.endsWith('.' + domain));
  } catch {
    return false;
  }
}

export function guardSession(ses, config) {
  ses.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, answer) => answer({}));
  if (config) {
    const {tradeKitHost, pinnedCertSha256, tradeKitOrigin} = config;
    ses.setCertificateVerifyProc(({hostname, certificate}, answer) => {
      answer(verifyPinnedCertificate({hostname, certificate, pinnedHost: tradeKitHost, pinnedSha256: pinnedCertSha256}));
    });
    ses.webRequest.onBeforeRequest(({resourceType, url}, answer) => {
      answer({cancel: resourceType === 'mainFrame' && !isSameOriginUrl(url, tradeKitOrigin)});
    });
    return ses.setProxy({mode: config.waProxyBypassTradeKit ? 'direct' : 'system'});
  }
  const agent = ses.getUserAgent().match(/^(Mozilla\/5\.0 .+?\(KHTML, like Gecko\)) .*?(Chrome\/[\d.]+).*?(Safari\/[\d.]+)/);
  if (agent) ses.setUserAgent(agent.slice(1).join(' '));
  ses.webRequest.onBeforeRequest((request, answer) => answer({cancel: !allowedWhatsAppRequest(request)}));
  return ses.setProxy({mode: 'system'});
}

export function guardPage(page, origin, visible) {
  const navigation = event => {
    if (event.isMainFrame !== false && !isSameOriginUrl(event.url, origin)) event.preventDefault();
  };
  page.on('will-navigate', navigation);
  page.on('will-redirect', navigation);
  page.on('will-attach-webview', event => event.preventDefault());
  page.on('select-bluetooth-device', (event, _devices, answer) => {
    event.preventDefault();
    answer('');
  });
  page.setWindowOpenHandler(() => ({action: 'deny'}));
  const download = (event, item, sender) => {
    const chain = item.getURLChain();
    const valid = url => {
      if (url.startsWith('blob:')) return isSameOriginUrl(url.slice(5), origin);
      return origin === waOrigin ? url.startsWith('https:') && allowedWhatsAppRequest({url}) : isSameOriginUrl(url, origin);
    };
    if (!visible() || sender !== page || !isSameOriginUrl(page.getURL(), origin) || !chain.length || !chain.every(valid)) {
      event.preventDefault();
      return;
    }
    item.setSaveDialogOptions({title: '保存附件', buttonLabel: '保存到本机'});
  };
  const ses = page.session;
  ses.on('will-download', download);
  page.once('destroyed', () => ses.removeListener('will-download', download));
}
