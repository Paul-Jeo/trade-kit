import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DEFAULT_WHATSAPP_ZOOM, normalizeWhatsAppZoom, normalizeCertFingerprint, isSameOriginUrl} from '../src/chat-desktop-bridge.ts';

export function workbenchIdentity(origin, session, generation) {
  const {user, workspaceId = 'local', openAccess = false} = session ?? {};
  if (openAccess !== false || !user || user.id === 'open-access' || user.disabled === true || user.status === 'disabled'
    || !['admin', 'member'].includes(user.role)
    || typeof user.id !== 'string' || !user.id.trim() || typeof workspaceId !== 'string' || !workspaceId.trim()) {
    throw Object.assign(new Error('请先登录工作台'), {authInvalid: true});
  }
  return Object.freeze({origin, workspaceId, memberId: user.id, role: user.role, openAccess, generation});
}

export function loadConfig(argv = process.argv, env = process.env) {
  const file = join(env.LOCALAPPDATA || homedir(), 'TradeKitDesktop', 'config.json');
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
  const zoomError = '请检查 WhatsApp 缩放比例（0.70–1.20）';
  function option(name, fallback) {
    const key = name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
    const flag = argv.findIndex(arg => [name, key].some(k => arg === '--' + k || arg.startsWith('--' + k + '=')));
    if (flag >= 0) {
      const value = argv[flag].includes('=') ? argv[flag].slice(argv[flag].indexOf('=') + 1) : argv[flag + 1];
      if (!value || value.startsWith('--')) throw new Error(name === 'waZoom' ? zoomError : '缺少启动参数 ' + name);
      return value;
    }
    const configured = env['TRADEKIT_' + key.replaceAll('-', '_').toUpperCase()];
    if (name === 'waZoom' && Object.hasOwn(saved, name)) return configured ?? saved[name];
    return configured ?? saved[name] ?? fallback;
  }
  function enabled(name) {
    const value = option(name, true);
    if ([true, 'true', '1'].includes(value)) return true;
    if ([false, 'false', '0'].includes(value)) return false;
    throw new Error('无效的开关 ' + name);
  }
  const url = new URL(option('serverUrl', 'https://paulzhou.xyz'));
  if (!isSameOriginUrl(url.href, url.origin) || (url.protocol !== 'https:'
    && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('请配置安全的 Trade Kit 地址');
  const pin = option('pinnedCertSha256', '');
  const pinnedCertSha256 = normalizeCertFingerprint(pin);
  if (pin !== '' && (!pinnedCertSha256 || url.protocol !== 'https:')) throw new Error('请检查 HTTPS 证书的 SHA-256 指纹');
  const rawZoom = option('waZoom', DEFAULT_WHATSAPP_ZOOM);
  const waZoom = normalizeWhatsAppZoom(typeof rawZoom === 'string' && /^\d+(?:\.\d+)?$/.test(rawZoom)
    ? Number(rawZoom) : rawZoom);
  if (waZoom === null) throw new Error(zoomError);
  return {
    waZoom, sendTranslate: enabled('sendTranslate'),
    serverUrl: url.href, tradeKitOrigin: url.origin, tradeKitHost: url.hostname, pinnedCertSha256,
    autoTranslate: enabled('autoTranslate'), waProxyBypassTradeKit: enabled('waProxyBypassTradeKit'),
  };
}
