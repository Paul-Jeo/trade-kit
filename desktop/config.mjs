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

export function configPaths(env = process.env, platform = process.platform) {
  const home = (platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
  const base = platform === 'win32' ? env.APPDATA || join(home, 'AppData', 'Roaming')
    : platform === 'darwin' ? join(home, 'Library', 'Application Support')
    : env.XDG_CONFIG_HOME || join(home, '.config');
  return [join(base, 'Vela', 'config.json'), join(env.LOCALAPPDATA || home, 'TradeKitDesktop', 'config.json'),
    join(base, 'TradeKitDesktop', 'config.json')];
}

export function loadConfig(argv = process.argv, env = process.env, platform = process.platform) {
  const file = configPaths(env, platform).find(existsSync);
  const saved = file ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
  const zoomError = '请检查 WhatsApp 缩放比例（0.70–1.20）';
  function option(name, fallback) {
    const key = name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
    const flag = argv.findIndex(arg => [name, key].some(k => arg === '--' + k || arg.startsWith('--' + k + '=')));
    if (flag >= 0) {
      const value = argv[flag].includes('=') ? argv[flag].slice(argv[flag].indexOf('=') + 1) : argv[flag + 1];
      if (!value || value.startsWith('--')) throw new Error(name === 'waZoom' ? zoomError : '缺少启动参数 ' + name);
      return value;
    }
    const suffix = key.replaceAll('-', '_').toUpperCase();
    const configured = env['VELA_' + suffix] ?? env['TRADEKIT_' + suffix];
    if (name === 'waZoom' && Object.hasOwn(saved, name)) return configured ?? saved[name];
    return configured ?? saved[name] ?? fallback;
  }
  function enabled(name, fallback = true) {
    const value = option(name, fallback);
    if ([true, 'true', '1'].includes(value)) return true;
    if ([false, 'false', '0'].includes(value)) return false;
    throw new Error('无效的开关 ' + name);
  }
  function milliseconds(name, fallback, max) {
    const value = Number(option(name, fallback));
    if (!Number.isInteger(value) || value < 0 || value > max) throw new Error('无效的时间设置 ' + name);
    return value;
  }
  const prewarmPlatforms = String(option('prewarmPlatforms', '')).split(',').map(p => p.trim()).filter(Boolean);
  if (prewarmPlatforms.some(p => !['whatsapp', 'zalo', 'meta'].includes(p))) throw new Error('无效的预热平台');
  const server = option('serverUrl', '');
  const url = server ? new URL(server) : null;
  if (url && (!isSameOriginUrl(url.href, url.origin) || (url.protocol !== 'https:'
    && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('请配置安全的 Vela 地址');
  const pin = option('pinnedCertSha256', '');
  const pinnedCertSha256 = normalizeCertFingerprint(pin);
  if (pin !== '' && (!pinnedCertSha256 || url?.protocol !== 'https:')) throw new Error('请检查 HTTPS 证书的 SHA-256 指纹');
  const rawZoom = option('waZoom', DEFAULT_WHATSAPP_ZOOM);
  const waZoom = normalizeWhatsAppZoom(typeof rawZoom === 'string' && /^\d+(?:\.\d+)?$/.test(rawZoom)
    ? Number(rawZoom) : rawZoom);
  if (waZoom === null) throw new Error(zoomError);
  return {
    prewarmPlatforms, backgroundProbe: enabled('backgroundProbe', false),
    metaObserveMs: milliseconds('metaObserveMs', 250, 10000),
    metaCooldownMs: milliseconds('metaCooldownMs', 15000, 60000),
    waZoom, sendTranslate: enabled('sendTranslate'),
    standalone: !url, serverUrl: url?.href ?? null, tradeKitOrigin: url?.origin ?? null,
    tradeKitHost: url?.hostname ?? null, pinnedCertSha256,
    autoTranslate: enabled('autoTranslate'), waProxyBypassTradeKit: enabled('waProxyBypassTradeKit'),
  };
}
