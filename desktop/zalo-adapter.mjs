import {isSameOriginUrl} from '../src/chat-desktop-bridge.ts';
import {isZaloMainFrameUrl, zaloOrigin, zaloLoginOrigin} from './boundaries.mjs';

// Serialized into the page world. No Electron or Node capabilities are exposed to Zalo.
function visibleZaloElement(node) {
  const rect = node?.getBoundingClientRect();
  return rect?.width > 0 && rect.height > 0;
}

export function applyZaloStartupRemediations() {
  const state = window[Symbol.for('TradeKit.zaloStartup.v1')] ??= {};
  function style(id, css) {
    if (document.getElementById(id)) return;
    const node = document.createElement('style');
    node.id = id;
    node.textContent = css;
    (document.head || document.documentElement).appendChild(node);
  }
  if (location.origin === 'https://id.zalo.me') {
    if (!/(?:^|;\s*)_zlang=en(?:;|$)/.test(document.cookie)) {
      document.cookie = '_zlang=en; domain=.zalo.me; path=/; secure';
    }
    style('tk-zalo-login-style', '.zcard-body > div:has(a[href*="zalo.me/download"]) { display: none !important; }');
    const refresh = document.querySelector('.qrcode-expired a.btn');
    if (visibleZaloElement(refresh) && (state.refreshAt == null || Date.now() - state.refreshAt >= 5000)) {
      state.refreshAt = Date.now();
      refresh.click();
    }
    return;
  }
  if (location.origin !== 'https://chat.zalo.me') return;
  if (localStorage.getItem('za_theme') === null) {
    const dark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    localStorage.setItem('za_theme', JSON.stringify({theme: dark ? 'dark' : 'light', theme_setting: 2, has_used_dark_mode: dark}));
  }
  if (localStorage.getItem('sh_language') === null) localStorage.setItem('sh_language', '1');
  const lock = localStorage.getItem('sh_singleton_web_app');
  if (window.top === window && !window.opener && lock !== null && lock !== sessionStorage.getItem('backup-tab-key')) {
    localStorage.removeItem('sh_singleton_web_app');
  }
  if (!state.probe && typeof window.fetch === 'function') {
    const original = window.fetch.bind(window);
    const probe = /^https:\/\/www\.(google|apple|microsoft)\.com\/?(\?.*)?$/i;
    window.fetch = (input, options) => probe.test(input?.url ?? String(input))
      ? original('/', {method: 'HEAD', mode: 'no-cors', cache: 'no-store'}) : original(input, options);
    state.probe = true;
  }
  const promo = ':has(.fa-Download_24_Line, [data-translate-inner="STR_NOTI_DOWNLOAD_BUTTON"])';
  style('tk-zalo-promo-style', '.system-banner__item__wrapper' + promo + ' { display: none !important; }\n'
    + '.system-banner__container' + promo + ' { height: auto !important; min-height: 0 !important; }');
}

export function setZaloBackgroundHidden(hidden) {
  if (hidden === true && window.status === 'active') window.ifvisible?.blur?.();
}

function discoverZaloModules() {
  const key = Symbol.for('TradeKit.zaloReq.v1');
  let rq = window[key];
  if (!rq) {
    const jp = window.webpackJsonp;
    if (!jp?.push || jp.push === Array.prototype.push) return {};
    try {
      rq = jp.push([[], {__tk_req__: (m, e, r) => { m.exports = r; }}, [['__tk_req__']]]);
    } catch { return {}; }
    if (!rq?.c) return {};
    window[key] = rq;
  }
  const found = window[Symbol.for('TradeKit.zaloModules.v1')] ??= {};
  // Zalo loads exports lazily. Avoid scanning thousands of modules at every input event.
  if (Date.now() < found.nextScan) return found;
  for (const id of Object.keys(rq.c)) {
    let x;
    try {
      x = rq.c[id]?.exports;
      if (!x) continue;
      const d = x.default;
      if (typeof x.ModuleContainer?.resolveToken === 'function' && typeof x.ModuleContainer.isRegistered === 'function') {
        found.moduleContainer ??= x.ModuleContainer;
      }
      if (d?.EventType && typeof d.addMessages === 'function') found.msgEvents ??= d;
      if (typeof x.subscribeZStorageAddDbMessagesEvent === 'function') found.storageEvents ??= x;
      if (typeof d?.subscribe === 'function' && typeof d.unsubscribe === 'function' && typeof d.send === 'function'
        && 'listeners' in d && 'eventEmitter' in d) found.dispatcher ??= d;
      if (x.FetchActions?.UNDO !== undefined && x.FetchActions.UNDO_MULTI !== undefined) found.undoActionTypes ??= x.FetchActions;
    } catch { continue; }
    for (const name of Object.keys(x)) {
      try {
        const v = x[name];
        if (!v || (typeof v !== 'object' && typeof v !== 'function')) continue;
        if (typeof v.getUidMe === 'function' && typeof v.getZaloName === 'function') found.friendService ??= v;
        if ('sendToMeId' in v && 'online_configs' in v) found.pageConfig ??= v;
        if (typeof v.getAvatarGroup === 'function' && typeof v.getDName === 'function') found.groupService ??= v;
        if (typeof v.getTextToSend === 'function' && typeof v.getRemainText === 'function') found.splitUtil ??= v;
        if (typeof v === 'function' && typeof v.toJPGUrl === 'function' && typeof v.isJXLSource === 'function') found.toJPGHelper ??= v;
        if (!found.dataFacade && typeof v.getInstance === 'function'
          && typeof v.getInstance()?.Core?.Message?.getAll === 'function') found.dataFacade = v;
      } catch {
        // An export may still be initializing or require constructor arguments.
      }
    }
  }
  found.nextScan = Date.now() + (found.friendService && found.moduleContainer && found.dataFacade ? 10000 : 1000);
  return found;
}

export function zaloContext() {
  const modules = location.origin === 'https://chat.zalo.me' ? discoverZaloModules() : {};
  const {moduleContainer, friendService, pageConfig, groupService} = modules;
  const resolve = token => {
    try { return moduleContainer?.isRegistered({token}) ? moduleContainer.resolveIfExist({token}) : null; }
    catch { return null; }
  };
  const sidebarController = resolve('sidebar-controller');
  const popupChatboxManager = resolve('popup-chatbox-manager');
  const currConvId = String(sidebarController?.getCurrMainConvId?.() ?? '');
  const ctrl = currConvId && popupChatboxManager?.getChatBoxControllerByWindowId?.('1');
  const controller = currConvId && ctrl && String(ctrl.convId) === currConvId ? ctrl : null;
  const isNumericUid = id => /^[0-9]{6,32}$/.test(id) && !/^0+$/.test(id);
  const readUid = () => {
    const id = String(friendService?.getUidMe?.() ?? '').trim();
    return isNumericUid(id) ? id : '';
  };
  const uid = readUid();
  const waJid = uid ? 'zalo:' + uid : '';
  const owner = () => {
    const id = readUid();
    return id ? 'zalo:' + id : '';
  };
  const accountName = uid ? String(friendService.getDName?.(uid) || friendService.getZaloName(uid) || '').replaceAll('\0', '').slice(0, 120) : '';
  const isDirectConv = id => isNumericUid(id) && id !== uid && id !== String(pageConfig?.sendToMeId ?? '')
    && !friendService?.isOA?.(id) && !friendService?.isZaloBot?.(id);
  const isGroupConv = id => /^g[0-9]{6,32}$/.test(id);
  const describe = id => {
    const isGroup = isGroupConv(id);
    const name = isGroup ? groupService?.getDName?.(id) : friendService?.getDName?.(id);
    return {peerJid: 'zalo:' + id, peerPhone: '', peerName: String(name || '').replaceAll('\0', '').slice(0, 180), isGroup};
  };
  const activeChat = uid && (isDirectConv(currConvId) || isGroupConv(currConvId))
    ? {platform: 'zalo', waJid, ...describe(currConvId)} : null;
  const activeChatSkipReason = !uid || !currConvId
    ? null
    : isDirectConv(currConvId)
      ? null
      : isGroupConv(currConvId)
        ? 'group_chat'
        : 'unsupported_chat';
  return {...modules, uid, owner, waJid, accountName, activeChat, activeChatSkipReason, describe, isDirectConv, isGroupConv, currConvId,
    sidebarController, popupChatboxManager, controller, ref: controller?.chatboxInputRef ?? controller?._getInputboxRef?.(),
    convListController: resolve('conv-list-controller'), convInfoManager: resolve('conv-info-manager'),
    previewManager: resolve('preview-manager'), inputPreviewUiController: resolve('input-preview-ui-controller'),
    conversationSettingController: resolve('conversation-setting-controller'), stickerSuggestion: resolve('sticker-sugesstion')};
}

export function zaloConnectionState(ctx) {
  if (location.origin === 'https://id.zalo.me') {
    const svg = document.querySelector('.qr-container svg');
    return visibleZaloElement(svg) && svg.querySelector('path, rect') ? 'qr' : 'loading';
  }
  return ctx.uid && ctx.dataFacade && ctx.sidebarController ? 'ready' : 'loading';
}

export function inspectZaloPageHealth() {
  const origin = location.origin;
  const readyState = document.readyState || '';
  const body = document.body;
  const rawText = String(body?.innerText ?? body?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const visibleTextLength = rawText.length;
  const qrEl = document.querySelector('.qr-container svg, .qr-container canvas, .qrcode-expired, [class*="qr"] canvas, [class*="qr"] svg');
  const hasQr = Boolean(qrEl && visibleZaloElement(qrEl));
  const loginFormEl = document.querySelector('form input, input[type="password"], input[type="tel"], .zcard-body, .login-container, .form-signin');
  const hasLoginForm = Boolean(loginFormEl && visibleZaloElement(loginFormEl));
  const chatUiEl = document.querySelector('#messageViewContainer, #chatInput, #conversationListId, .conv-item, [data-id="div_Main_TabMsg"]');
  const hasChatUi = Boolean(chatUiEl && visibleZaloElement(chatUiEl));
  const loadingEl = document.querySelector('.loading-screen, .spinner, [class*="loading"], [class*="Splash"], #app-loading');
  const hasLoadingIndicator = Boolean(loadingEl && visibleZaloElement(loadingEl));
  const rootEl = document.getElementById('app') || document.getElementById('root') || body;
  const rootChildCount = rootEl ? rootEl.children?.length ?? 0 : 0;
  const kickedPattern = /(?:logged\s+out|another\s+(?:device|browser|computer|session|tab)|signed\s+out|session\s+expired|đăng\s+nhập\s+ở\s+nơi\s+khác|tài\s+khoản\s+đã\s+đăng\s+xuất|đăng\s+xuất\s+khỏi|phien\s+dang\s+nhap|phiên\s+đăng\s+nhập|已在其他|其他设备登录|已退出登录|会话已过期)/i;
  const hasKickedNotice = !hasChatUi && !hasQr && visibleTextLength > 0 && visibleTextLength <= 600 && kickedPattern.test(rawText);
  return {
    origin,
    readyState,
    visibleTextLength,
    rootChildCount,
    hasQr,
    hasLoginForm,
    hasChatUi,
    hasLoadingIndicator,
    hasKickedNotice,
  };
}

function zaloImage(message) {
  const parse = value => {
    if (typeof value !== 'string') return value || {};
    try { return JSON.parse(value) || {}; } catch { return {}; }
  };
  const image = parse(message);
  const params = parse(image.params);
  const url = [image.oriUrl, image.hdUrl, params.hd, image.normalUrl, params.rawUrl, image.thumbUrl]
    .find(u => typeof u === 'string' && /^https:\/\//.test(u) && !u.includes('?e2esession'));
  const size = Number(image.size ?? params.size);
  return {url, sizeBytes: Number.isSafeInteger(size) && size > 0 ? size : 0,
    filename: String(image.filename || 'image.jpg').replaceAll('\0', '').slice(0, 256), title: image.title || ''};
}

async function downloadZaloImage(ctx, url, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    let jpeg;
    try { jpeg = ctx.toJPGHelper?.toJPGUrl(url); } catch { /* Use the URL conversion below. */ }
    if (!jpeg) {
      const u = new URL(url);
      if (u.searchParams.has('jxlstatus')) u.searchParams.delete('jxlstatus');
      jpeg = u.href.replace('/jxl/', '/jpg/').replace('.jxl', '.jpg');
    }
    if (!/^https:\/\//.test(jpeg) || jpeg.includes('?e2esession')) return null;
    const response = await window.fetch(jpeg, {credentials: 'omit', signal: controller.signal});
    if (!response.ok || Number(response.headers?.get('content-length')) > maxBytes) return null;
    let bytes;
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
      bytes = await new Blob(chunks).arrayBuffer();
    } else bytes = await response.arrayBuffer();
    if (bytes.byteLength > maxBytes || ctx.owner() !== ctx.waJid) return null;
    const data = new Uint8Array(bytes);
    const match = (...prefix) => prefix.every((b, i) => data[i] === b);
    if (match(0xff, 0x0a) || match(0, 0, 0, 12, 0x4a, 0x58, 0x4c, 0x20)) return null;
    return match(0xff, 0xd8, 0xff) || match(0x89, 0x50, 0x4e, 0x47) || match(0x47, 0x49, 0x46, 0x38)
      || (match(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...data.slice(8, 12)) === 'WEBP') ? bytes : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isZaloSystemMsgId(externalMsgId, row) {
  if (row?.isSystem === true) return true;
  return /^(?:sys|system|event|noti|notification|action)_/i.test(externalMsgId);
}

export async function readZalo(source, activeOnly = false) {
  applyZaloStartupRemediations();
  const ctx = zaloContext();
  const waState = zaloConnectionState(ctx);
  if (waState !== 'ready') return {waState, pageHealth: inspectZaloPageHealth()};
  const {uid, owner, waJid, accountName, activeChat, activeChatSkipReason, currConvId, isDirectConv, convListController, dataFacade} = ctx;
  if (activeOnly) return {waJid, accountName, activeChat, activeChatSkipReason};
  const maxBytes = 50 * 1024 * 1024;
  const load = convId => dataFacade.getInstance().Core.Message.getAll({
    from: [convId, '', ''], to: [convId, '9999999999999999', '9223372036854775808'], excludeFrom: false, excludeTo: false,
  }, {index: 'userId_sendDttm_msgId', direction: 'prev', limit: convId === currConvId ? 60 : 8, partition: convId});
  const threads = [];
  const messages = [];
  const selected = new Set();
  if (source) {
    const id = source.peerJid?.slice(5);
    if (source.waJid !== waJid || !source.peerJid?.startsWith('zalo:') || !isDirectConv(id)) return null;
    selected.add(id);
  } else {
    if (isDirectConv(currConvId)) selected.add(currConvId);
    const ids = convListController?.getAllConvIdsSorted?.() || [];
    for (const id of ids.map(String).filter(isDirectConv).slice(0, 60)) selected.add(id);
  }
  const types = {1: 'chat', 2: 'image', 3: 'audio', 4: 'sticker', 5: 'image', 7: 'image', 17: 'location',
    18: 'video', 19: 'document', 20: 'revoked', 25: 'interactive'};
  const placeholders = {3: '[语音]', 4: '[贴纸]', 5: '[涂鸦]', 7: '[动图]', 17: '[位置]', 18: '[视频]', 25: '[卡片]'};
  for (const id of selected) {
    const thread = ctx.describe(id);
    threads.push(thread);
    const rows = await load(id);
    if (owner() !== waJid) return source ? null : {waState: 'loading'};
    for (const m of rows.slice().reverse()) {
      const externalMsgId = String(m?.msgId ?? '');
      if (!/^[\w.:-]{1,180}$/.test(externalMsgId) || externalMsgId.startsWith('.') || isZaloSystemMsgId(externalMsgId, m)) continue;
      const out = String(m.fromUid) === '0' || String(m.fromUid) === uid;
      const dir = out ? 'out' : 'in';
      const type = Number(m.msgType);
      const msgType = types[type];
      if (!msgType || Number(m.status) < 0 || (Number(m.src) === 5 && !(out && Number(m.status) > 0))
        || (type === 25 && m.message?.action === 'show.profile')) continue;
      let ms = Number(m.serverTime) || Number(m.sendDttm) || 0;
      if (ms > 0 && ms < 1e12) ms *= 1000;
      if (!Number.isFinite(ms) || ms <= 0 || ms > 253402300799999) continue;
      const sentAt = new Date(ms).toISOString();
      const image = type === 2 ? zaloImage(m.message) : null;
      if (source) {
        if (externalMsgId !== source.externalMsgId || dir !== source.dir) continue;
        return image?.url && image.sizeBytes <= maxBytes ? downloadZaloImage(ctx, image.url, maxBytes) : null;
      }
      let bodyText = type === 1 && typeof m.message === 'string' ? m.message : image?.title || m.message?.title || '';
      if (type === 25) bodyText ||= m.message?.description || '';
      if (type === 20) bodyText = '';
      if (typeof bodyText !== 'string' || bodyText.includes('\0') || bodyText.length > 130000) continue;
      if (type === 1 && !bodyText.trim()) continue;
      bodyText ||= placeholders[type] || '';
      const msg = {peerJid: thread.peerJid, externalMsgId, dir, msgType, bodyText, sentAt};
      if (type === 19) {
        msg.rawMeta = {filename: bodyText || 'document'};
        msg.bodyText = '[文件] ' + msg.rawMeta.filename;
      }
      if (type === 20) msg.deletedAt = sentAt;
      if (image?.url) {
        const {filename, sizeBytes} = image;
        msg.media = [{filename, sizeBytes, clientMime: 'image/jpeg', status: sizeBytes > maxBytes ? 'too_large' : 'pending'}];
      }
      messages.push(msg);
    }
  }
  return source ? null : {waState, waJid, accountName, activeChat, activeChatSkipReason, threads, messages};
}

function zaloDark() {
  let theme;
  try { theme = JSON.parse(localStorage.getItem('za_theme'))?.theme; } catch { /* Use the live page theme. */ }
  return theme === 'dark' || document.documentElement?.classList?.contains('dark') || document.body?.classList?.contains('dark')
    || window.matchMedia?.('(prefers-color-scheme: dark)').matches;
}

function zaloScroll() {
  const scroll = document.getElementById('messageViewScroll');
  if (scroll) return scroll;
  let node = document.getElementById('messageViewContainer')?.parentElement;
  while (node) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(window.getComputedStyle(node).overflowY)) return node;
    node = node.parentElement;
  }
}

function preserveZaloScroll(change) {
  const scroll = zaloScroll();
  const pinned = scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 40;
  change(scroll);
  if (pinned) scroll.scrollTop = scroll.scrollHeight;
}

export function normalizeZaloBubbleText(raw) {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function readZaloBubbleOriginalText(el, translationNode) {
  let text = String(el?.textContent ?? '');
  if (translationNode?.textContent && el.contains?.(translationNode) && text.endsWith(translationNode.textContent)) {
    text = text.slice(0, -translationNode.textContent.length);
  }
  return normalizeZaloBubbleText(text);
}

export function isZaloOutgoingBubble(el) {
  if (!el) return false;
  if (el.closest?.('.me')) return true;
  if (el.closest?.('.is-me, [data-me="true"], [data-is-me="true"], [data-id="div_SentMsg_Text"], .card--text.me, .message-view__blur__overlay--me')) {
    return true;
  }
  if (el.closest?.('[data-id="div_ReceivedMsg_Text"]')) {
    return false;
  }
  const item = el.closest?.('.chat-item, .chat-message, [data-component="chat-item"]');
  if (item) {
    if (item.classList?.contains?.('me') || item.classList?.contains?.('is-me')) return true;
    const itemStyle = window.getComputedStyle?.(item);
    if (itemStyle?.flexDirection === 'row-reverse') return true;
    return false;
  }
  // Never treat generic column + align-items: flex-end wrappers as outgoing; only explicit row-reverse or .me markers indicate outgoing.
  for (let p = el.parentElement, depth = 0; p && p.id !== 'messageViewContainer' && depth < 6; p = p.parentElement, depth++) {
    if (p.classList?.contains?.('me') || p.classList?.contains?.('is-me')) return true;
    const style = window.getComputedStyle?.(p);
    if (style?.flexDirection === 'row-reverse') return true;
  }
  return false;
}

export function renderZaloBubbleTranslations(entries, enabled = true) {
  const byInId = new Map();
  const byOutId = new Map();
  const byInText = new Map();
  const byOutText = new Map();
  for (const entry of entries || []) {
    if (!entry || !entry.text) continue;
    const id = entry.externalMsgId
      || (typeof entry.dataId === 'string' ? entry.dataId.replace(/^(?:true|false)_[^_]+_/, '') : '');
    const normBody = normalizeZaloBubbleText(entry.bodyText);
    if (!id && !normBody) continue;
    const record = {externalMsgId: id, text: entry.text};
    const isOut = entry.dir === 'out' || (typeof entry.dataId === 'string' && entry.dataId.startsWith('true_'));
    const isIn = entry.dir === 'in' || (typeof entry.dataId === 'string' && entry.dataId.startsWith('false_'));
    if (isOut) {
      if (id) byOutId.set(id, record);
      if (normBody) byOutText.set(normBody, record);
    } else if (isIn) {
      if (id) byInId.set(id, record);
      if (normBody) byInText.set(normBody, record);
    } else {
      if (id) {
        byInId.set(id, record);
        byOutId.set(id, record);
      }
      if (normBody) {
        byInText.set(normBody, record);
        byOutText.set(normBody, record);
      }
    }
  }
  const peerJid = zaloContext().activeChat?.peerJid;
  const dark = zaloDark();
  const color = dark ? '#8ce9b0' : '#15803d';
  const line = dark ? 'rgba(255,255,255,.28)' : 'rgba(11,20,26,.28)';
  const cssText = 'display:block;width:100%;box-sizing:border-box;margin-top:5px;padding-top:5px;'
    + 'background-image:repeating-linear-gradient(to right,' + line + ' 0 8px,transparent 8px 14px);'
    + 'background-repeat:no-repeat;background-size:100% 1px;background-position:left top;'
    + 'color:' + color + ';font-size:13px;line-height:1.45;font-weight:400;'
    + 'white-space:pre-wrap;overflow-wrap:anywhere';
  const stats = {totalBubbles: 0, matchedById: 0, matchedByText: 0, unmatched: 0};
  preserveZaloScroll(() => {
    const stale = new Set(document.querySelectorAll('#messageViewContainer .tk-inline-tr'));
    if (enabled) {
      const candidates = [...document.querySelectorAll('#messageViewContainer [data-component="message-text-content"]')];
      const candidateSet = new Set(candidates);
      for (const fallbackEl of document.querySelectorAll('#messageViewContainer [data-id="div_ReceivedMsg_Text"] .text, #messageViewContainer [data-id="div_SentMsg_Text"] .text') || []) {
        if (!candidateSet.has(fallbackEl) && !fallbackEl.closest?.('[data-component="message-text-content"]')) {
          candidates.push(fallbackEl);
          candidateSet.add(fallbackEl);
        }
      }
      stats.totalBubbles = candidates.length;
      for (const el of candidates) {
        const domId = el.querySelector?.('span[id^="mtc-"]')?.id?.slice(4)
          || (el.id?.startsWith('mtc-') ? el.id.slice(4) : '')
          || el.closest?.('[data-msg-id]')?.getAttribute?.('data-msg-id')
          || '';
        const isOut = isZaloOutgoingBubble(el);
        let matched = domId ? (isOut ? byOutId : byInId).get(domId) : null;
        if (matched) {
          stats.matchedById++;
        } else {
          const existingTr = el.nextElementSibling?.className === 'tk-inline-tr' ? el.nextElementSibling : null;
          const origText = readZaloBubbleOriginalText(el, existingTr);
          if (origText) {
            matched = (isOut ? byOutText : byInText).get(origText) || null;
            if (matched) stats.matchedByText++;
          }
        }
        if (!matched?.text) {
          stats.unmatched++;
          continue;
        }
        const id = matched.externalMsgId || domId;
        const text = matched.text;
        let node = el.nextElementSibling;
        if (node?.className !== 'tk-inline-tr') {
          node = document.createElement('div');
          node.className = 'tk-inline-tr';
          node.dir = 'auto';
          el.insertAdjacentElement('afterend', node);
        }
        stale.delete(node);
        node.hidden = false;
        node.style.cssText = cssText;
        if (node.dataset.tkId === id && node.dataset.peer === peerJid && node.firstChild?.textContent === text) continue;
        node.dataset.tkId = id;
        node.dataset.peer = peerJid;
        node.textContent = text;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'tk-inline-tr-retry';
        retry.title = '重新翻译';
        retry.setAttribute('aria-label', retry.title);
        retry.style.cssText = 'color:inherit;vertical-align:middle;margin-left:4px;padding:4px;cursor:pointer;background:none;border:0';
        if (typeof document.createElementNS === 'function') {
          const ns = 'http://www.w3.org/2000/svg';
          const svg = document.createElementNS(ns, 'svg');
          svg.setAttribute('width', '12');
          svg.setAttribute('height', '12');
          svg.setAttribute('viewBox', '0 0 16 16');
          const path = document.createElementNS(ns, 'path');
          path.setAttribute('d', 'M14 7a6 6 0 1 0-1 4M14 2v5H9');
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', 'currentColor');
          path.setAttribute('stroke-width', '1.6');
          svg.appendChild(path);
          retry.appendChild(svg);
        } else {
          retry.textContent = '↻';
        }
        retry.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          watchZalo().requestRetranslation(peerJid, id);
        });
        node.appendChild(retry);
      }
    }
    for (const node of stale) {
      node.hidden = true;
      node.style.display = 'none';
    }
  });
  return stats;
}

function isRichFormat() {
  return Boolean(document.getElementById('chatInput')) && !document.querySelector('#chatInput #richInput');
}

function readComposerText(ctx) {
  const text = ctx.ref?._getText?.();
  if (typeof text === 'string') return text;
  const box = document.getElementById('richInput') || document.querySelector('.input-v4');
  return String(box?.innerText ?? box?.textContent ?? '').replace(/[\u200b\ufeff]/g, '').trim();
}

function sameZaloChat(ctx, now = zaloContext()) {
  return ctx.waJid && ctx.waJid === now.waJid && ctx.currConvId === now.currConvId && ctx.controller === now.controller
    && now.activeChat && now.ref;
}

function mentionsOf(ctx) {
  return ctx.controller?._tagNameHelper?.getRealListMention?.() ?? ctx.ref?._getListMention?.() ?? [];
}

async function writeComposer(ctx, text) {
  const {ref, currConvId} = ctx;
  const before = readComposerText(ctx);
  const mentions = mentionsOf(ctx);
  let replaced;
  if (before === text) return true;
  if (mentions.length) {
    let start = 0;
    replaced = [];
    for (const item of [...mentions].sort((a, b) => a.pos - b.pos)) {
      const name = before.slice(item.pos, item.pos + item.len);
      const pos = text.indexOf(name, start);
      if (!name || pos < 0 || item.isCmd) return false;
      replaced.push({...item, pos});
      start = pos + item.len;
    }
    ref.replaceTextWithMentions(text, replaced);
  } else if (isRichFormat()) {
    if (typeof ref._callClearMessage !== 'function' || typeof ref._addText !== 'function') return false;
    ref._callClearMessage();
    ref._addText(text);
  } else {
    ref.changeText(0, before.length, text, true);
    await Promise.resolve();
    if (sameZaloChat(ctx)) ref.moveCaretToPosition?.(currConvId, text.length);
  }
  const signature = list => JSON.stringify(list.map(({pos, len, uid}) => [pos, len, String(uid)]));
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, i === 0 ? 0 : 30));
    const now = zaloContext();
    if (!sameZaloChat(ctx, now)) return false;
    if (readComposerText(now) === text && (!replaced || signature(mentionsOf(now)) === signature(replaced))) return true;
  }
  return false;
}

function verifyFillComposer(expectedText) {
  const ctx = zaloContext();
  return ctx.activeChat && ctx.ref && readComposerText(ctx).trim() === expectedText.trim()
    ? {ok: true} : {ok: false, reason: '输入框内容已变化，请核对'};
}

export async function fillActiveZaloComposer(text) {
  const failure = {ok: false, reason: '无法填入，请检查当前会话'};
  const ctx = zaloContext();
  if (!ctx.activeChat || !ctx.ref || typeof text !== 'string' || !text.trim() || text.length > 16000) return failure;
  if (readComposerText(ctx)) return {ok: false, reason: '输入框已有内容，请先清空或直接发送'};
  try {
    return await writeComposer(ctx, text) ? {ok: true} : failure;
  } catch {
    return failure;
  }
}

function candidateSelected(ctx) {
  const {controller: ctrl, ref, stickerSuggestion: sticker, currConvId: id} = ctx;
  const tags = ctrl?.tagNameController;
  if (ref?._getLastMention?.() != null && tags?.suggestTagName && tags.shouldSendOnEnter?.() === false && tags.selectedIndex != null) return true;
  const command = ctrl?.chatboxCommandRef;
  if (command?.isActive?.() && command.state?.selectedIndex != null) return true;
  if (sticker?.getIShow?.(id) && sticker.getSelectedIndex?.(id) !== -1) return true;
  return [...document.querySelectorAll('.qrs-popover')].some(visibleZaloElement);
}

function canSendDirect(ctx, text) {
  const {currConvId: convId, controller: ctrl, inputPreviewUiController, conversationSettingController} = ctx;
  return ctx.isDirectConv(convId) && typeof ctrl?._sendMessage === 'function' && typeof ctrl._clearBoxChatOnly === 'function'
    && !isRichFormat() && !ctrl._quoteBannerData?.quote && typeof inputPreviewUiController?.getOrderedItems === 'function'
    && !inputPreviewUiController.getOrderedItems(convId)?.length && typeof conversationSettingController?.verifySetting === 'function'
    && !conversationSettingController.verifySetting({field: 'lockSendMsg', convId}) && !mentionsOf(ctx).length
    && !ctrl.linkPreviewData?.content && !text.trimStart().startsWith('/') && !/https?:\/\/|www\./i.test(text);
}

function splitZaloText(ctx, text) {
  const limit = Number(ctx.pageConfig?.limitMsgCheckThreshold) || 1500;
  const chunks = [];
  while (text.length > limit) {
    const head = ctx.splitUtil?.getTextToSend(text);
    if (!head || typeof head !== 'string') throw new Error('无法拆分长消息，请分段发送');
    const rest = ctx.splitUtil.getRemainText(text, head);
    if (typeof rest !== 'string' || rest.length >= text.length) throw new Error('无法拆分长消息，请分段发送');
    chunks.push(head);
    text = rest;
  }
  if (text.trim()) chunks.push(text);
  return chunks;
}

function sendZaloChunk(ctx, text) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('未确认发送')), 35000);
    const success = () => { clearTimeout(timer); resolve(); };
    const fail = error => {
      clearTimeout(timer);
      if (error?.code === 'MsgArrivedBeforeAPIResponse') resolve();
      else reject(error);
    };
    try {
      ctx.controller._sendMessage({userId: ctx.currConvId}, 1, text, false, [], false, false, null, true, false, false, success, fail);
    } catch (error) { fail(error); }
  });
}

function createZaloDock() {
  let dock;
  let anchor;
  let anchorPosition;
  let scroll;
  let originalPadding;
  let basePadding;
  let resize;
  function unmount() {
    resize?.disconnect();
    dock?.remove();
    if (anchorPosition !== undefined && anchor.style.position === 'relative') anchor.style.position = anchorPosition;
    anchorPosition = undefined;
    dock = null;
  }
  function reserve() {
    preserveZaloScroll(current => {
      if (current !== scroll || !dock?.isConnected) {
        if (scroll) scroll.style.paddingBottom = originalPadding;
        scroll = dock?.isConnected ? current : null;
        if (scroll) {
          originalPadding = scroll.style.paddingBottom;
          basePadding = parseFloat(window.getComputedStyle(scroll).paddingBottom) || 0;
        }
      }
      if (scroll) scroll.style.paddingBottom = basePadding + dock.getBoundingClientRect().height + 'px';
    });
  }
  function mount(bar, jobs, notice, retry, remove, retryDraft, bypassDraft) {
    const input = document.getElementById('chatInput');
    if (!input || (!bar && !jobs.length && !notice)) {
      unmount();
      reserve();
      return;
    }
    if (anchor !== input || !dock?.isConnected) {
      unmount();
      anchor = input;
      if (window.getComputedStyle(input).position === 'static') {
        anchorPosition = input.style.position;
        input.style.position = 'relative';
      }
      dock = document.createElement('div');
      dock.setAttribute('data-tk-dock', '1');
      dock.style.cssText = 'position:absolute;bottom:100%;left:10px;right:10px;z-index:200;max-height:32vh;overflow:auto;'
        + 'font:13px/1.5 "Segoe UI",sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;border-radius:10px 10px 0 0;'
        + 'box-shadow:0 1px 12px #0002;';
      input.appendChild(dock);
      if (typeof ResizeObserver === 'function') {
        resize = new ResizeObserver(reserve);
        resize.observe(dock);
      }
    }
    const dark = zaloDark();
    dock.style.background = dark ? '#202c33' : '#fff';
    dock.style.color = dark ? '#e9edef' : '#17233a';
    dock.textContent = '';
    function line(name, text) {
      const row = document.createElement('div');
      row.setAttribute(name, '1');
      row.style.cssText = 'padding:8px 14px;border-top:1px solid #8795aa44;';
      row.textContent = text;
      dock.appendChild(row);
      return row;
    }
    function action(row, label, run) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.style.cssText = 'cursor:pointer;color:inherit;font:inherit;margin-left:8px;padding:4px 8px;background:none;border:0;text-decoration:underline';
      btn.addEventListener('mousedown', event => event.preventDefault());
      btn.addEventListener('click', event => {
        event.stopPropagation();
        if (event.isTrusted) run();
      });
      row.appendChild(btn);
    }
    const pending = jobs.filter(job => !job.error).length;
    if (notice || pending) line('data-tk-outbox', [notice, pending && pending + ' 条正在发送'].filter(Boolean).join(' · '));
    for (const job of jobs) {
      if (!job.error) continue;
      const row = line('data-tk-outbox', job.name + ' · ' + job.error + '\n' + job.sourceText);
      action(row, '重试', () => retry(job));
      action(row, '删除', () => remove(job));
    }
    if (bar) {
      const label = bar.targetLangLabel || '英语';
      const row = line('data-tk-floating-bar', bar.status === 'ready' ? bar.translatedText + '\n' + label + ' · 回车发送'
        : bar.status === 'error' ? '翻译失败，原文已保留' : '正在翻译为' + label + '…');
      if (bar.status === 'error') action(row, '重试', retryDraft);
      if (bypassDraft) action(row, '发原文', bypassDraft);
    }
    reserve();
  }
  return {mount, stale: () => !dock?.isConnected || anchor !== document.getElementById('chatInput') || scroll !== zaloScroll()};
}

export function watchZalo() {
  const key = Symbol.for('TradeKit.zaloWatch.v1');
  if (window[key]) return window[key];
  const dock = createZaloDock();
  const jobs = [];
  const retranslateQueue = [];
  const epoch = window.crypto?.randomUUID?.() || String(Date.now());
  let seq = 0;
  let config = {enabled: true, targetLang: 'en', tone: 'standard'};
  let owner = '';
  let peer = '';
  let draft = '';
  let draftRevision = 0;
  let syncRevision = 1;
  let retryNonce = 0;
  let lastInput = 0;
  let composing = false;
  let bar;
  let bypassedText = '';
  let notice = '';
  let observed;
  let observer;
  let hidden = false;
  let claimedClick = false;
  const subscribed = new Set();
  const changed = () => { syncRevision++; };
  const han = text => /\p{Script=Han}/u.test(text);
  const hasOutgoing = () => jobs.length > 0;
  const setBackgroundHidden = value => {
    hidden = Boolean(value);
    setZaloBackgroundHidden(hidden);
  };
  const nextId = () => epoch + '-' + ++seq;
  const matches = (job, ctx) => ctx.waJid === job.waJid && ctx.activeChat?.peerJid === job.peerJid;
  const pending = id => jobs.find(job => job.peerJid === id && !job.error);

  function draw() {
    dock.mount(bar, jobs, notice, retry, remove, () => {
      retryNonce++;
      bar = null;
      draw();
    }, () => {
      bypassedText = draft;
      bar = null;
      draw();
    });
  }

  function track(ctx) {
    const nextPeer = ctx.activeChat?.peerJid || '';
    const text = nextPeer ? readComposerText(ctx) : '';
    if (owner !== ctx.waJid || peer !== nextPeer) {
      if (owner !== ctx.waJid) jobs.length = 0;
      owner = ctx.waJid;
      peer = nextPeer;
      composing = false;
      retranslateQueue.length = 0;
      changed();
    } else if (draft === text) return;
    draft = text;
    bypassedText = '';
    draftRevision++;
    notice = '';
    bar = null;
    draw();
  }

  function renderFloatingBar(payload) {
    const ctx = zaloContext();
    track(ctx);
    if (!payload.visible) bar = null;
    else {
      if (!config.enabled || !matches(payload, ctx) || payload.sourceText !== draft || draft === bypassedText
        || (payload.draftRevision != null && payload.draftRevision !== draftRevision) || !han(draft)) return;
      bar = payload;
    }
    draw();
  }

  function remove(job) {
    const index = jobs.indexOf(job);
    if (index < 0) return;
    jobs.splice(index, 1);
    notice = '';
    draw();
    const next = pending(job.peerJid);
    if (next?.text) void dispatch(next);
  }

  function fail(job, error) {
    if (!jobs.includes(job)) return;
    job.error = error;
    job.sending = false;
    draw();
    const next = pending(job.peerJid);
    if (next?.text) void dispatch(next);
  }

  function retry(job) {
    const ctx = zaloContext();
    const reuseTranslation = !job.direct && job.uncertain && job.text && readComposerText(ctx) === job.text;
    if (!job.error || !jobs.includes(job) || !config.enabled || !matches(job, ctx) || !ctx.ref
      || (!job.direct && ((!reuseTranslation && readComposerText(ctx) !== job.sourceText) || !sameOptions(job, ctx)))) {
      notice = '请返回原会话，核对输入框后再试';
      return draw();
    }
    if (job.uncertain && !window.confirm('请先核对聊天记录，确定要再次发送吗？')) return;
    job.id = nextId();
    job.error = '';
    job.uncertain = false;
    job.requested = null;
    job.ctx = ctx;
    job.expectedDraft = reuseTranslation ? job.text : job.sourceText;
    if (!reuseTranslation && !job.raw && han(job.sourceText)) job.text = '';
    notice = '';
    draw();
    if (job.text) void dispatch(job);
  }

  function intact(job, ctx) {
    return jobs.includes(job) && config.enabled && sameZaloChat(job.ctx, ctx) && matches(job, ctx);
  }

  async function dispatch(job) {
    if (job.sending || job !== pending(job.peerJid)) return;
    const ctx = zaloContext();
    if (!intact(job, ctx)) return fail(job, '会话已变化，未发送');
    if (!job.text?.trim() || job.text.length > 16000 || (!job.raw && han(job.sourceText) && (job.text === job.sourceText
      || (job.targetLang !== 'ja' && han(job.text))))) return fail(job, '请检查译文，未发送');
    job.sending = true;
    try {
      if (job.direct) {
        const chunks = splitZaloText(ctx, job.text);
        for (const chunk of chunks) {
          const now = zaloContext();
          if (!intact(job, now) || !canSendDirect(now, job.sourceText)) return fail(job, '会话或发送选项已变化，请核对记录');
          job.uncertain = true;
          await sendZaloChunk(ctx, chunk);
        }
      } else {
        if (readComposerText(ctx) !== job.expectedDraft || !sameOptions(job, ctx) || typeof ctx.controller._sendTextMessage !== 'function') {
          return fail(job, '草稿或发送选项已变化，未发送');
        }
        if (!await writeComposer(ctx, job.text)) return fail(job, '请检查输入框，未发送');
        const now = zaloContext();
        if (!intact(job, now) || readComposerText(now) !== job.text || !sameOptions(job, now)) {
          return fail(job, '会话或草稿已变化，未发送');
        }
        job.uncertain = true;
        const result = await now.controller._sendTextMessage(true, null, null, undefined, undefined, isRichFormat());
        if (result === false) return fail(job, '发送失败，请核对记录');
      }
      changed();
      remove(job);
    } catch {
      fail(job, job.uncertain ? '未确认发送，请核对记录' : '无法发送，请核对草稿');
    }
  }

  function options(ctx) {
    return {quote: ctx.controller?._quoteBannerData?.quote, rich: isRichFormat(),
      items: [...(ctx.inputPreviewUiController?.getOrderedItems?.(ctx.currConvId) || [])]};
  }

  function sameOptions(job, ctx) {
    const {quote, rich, items} = options(ctx);
    return quote === job.quote && rich === job.rich && items.length === job.items.length
      && items.every((item, i) => item === job.items[i]);
  }

  function submit(ctx, sourceText) {
    track(ctx);
    const reject = reason => { notice = reason; draw(); };
    if (!ctx.ref || !peer || !owner || sourceText !== draft) return reject('无法确认会话，原文未发送');
    if (jobs.some(job => job.peerJid === peer && !job.direct && !job.error)) return;
    if (jobs.length >= 50) return reject('待处理消息较多，请先处理后再发');
    if (han(draft) && [...draft].length > 4000) return reject('原文超过 4000 字，请分段翻译');
    const same = config.waJid === owner && config.peerJid === peer;
    const targetLang = config.targetLang === 'follow' ? same && config.resolvedLang : config.targetLang;
    if (han(draft) && !targetLang) return reject('正在确认客户语言，请稍后再发');
    const direct = canSendDirect(ctx, draft);
    const rawSend = !han(draft) || draft === bypassedText;
    const job = {id: nextId(), ctx, waJid: owner, peerJid: peer, name: ctx.activeChat.peerName || peer,
      sourceText, expectedDraft: sourceText, threadId: same ? config.threadId : undefined, targetLang, tone: config.tone, direct,
      raw: rawSend,
      text: rawSend ? draft : bar?.status === 'ready' && bar.sourceText === draft ? bar.translatedText : '', ...options(ctx)};
    jobs.push(job);
    if (direct) {
      try {
        ctx.controller._clearBoxChatOnly();
      } catch {
        // Some versions throw after clearing. Only a readback confirms the current draft.
      }
      const now = zaloContext();
      if (!intact(job, now)) return fail(job, '会话已变化，未发送');
      const after = readComposerText(now);
      if (after && after !== sourceText) return fail(job, '输入框已变化，未发送');
      if (after) job.direct = false;
      track(now);
    }
    bar = null;
    notice = '';
    draw();
    if (job.text) void dispatch(job);
  }

  function outgoingResult({id, translatedText}) {
    const job = jobs.find(item => item.id === id && item.requested != null && !item.error && !item.sending);
    if (!job) return;
    job.requested = null;
    job.text = typeof translatedText === 'string' ? translatedText.trim() : '';
    if (!job.text) return fail(job, '翻译失败，未发送');
    return dispatch(job);
  }

  function drain() {
    const outgoing = [];
    for (const job of jobs) {
      if (job.error || job.sending || job.text || pending(job.peerJid) !== job) continue;
      if (job.requested != null) {
        if (Date.now() - job.requested >= 35000) fail(job, '翻译超时，未发送');
        continue;
      }
      job.requested = Date.now();
      const {id, waJid, peerJid, threadId, sourceText, targetLang, tone} = job;
      outgoing.push({id, waJid, peerJid, threadId, sourceText, targetLang, tone});
    }
    return outgoing;
  }

  function observe(ctx) {
    const {msgEvents, storageEvents, dispatcher, undoActionTypes} = ctx;
    const subscribe = (target, install) => {
      if (!target || subscribed.has(target)) return;
      try {
        install();
        subscribed.add(target);
      } catch { /* The periodic read remains available until events are ready. */ }
    };
    subscribe(msgEvents, () => msgEvents.Event.addEventListener(msgEvents.EventType.AddMessages, changed));
    subscribe(storageEvents, () => storageEvents.subscribeZStorageAddDbMessagesEvent(changed));
    if (undoActionTypes) subscribe(dispatcher, () => dispatcher.subscribe(type => {
      if (type === undoActionTypes.UNDO || type === undoActionTypes.UNDO_MULTI) changed();
    }));
    const input = document.getElementById('chatInput');
    if (observed === input) return;
    observer?.disconnect();
    observed = input;
    if (input && typeof MutationObserver === 'function') {
      observer = new MutationObserver(() => track(zaloContext()));
      observer.observe(input, {childList: true, subtree: true, characterData: true});
    }
  }

  const inInput = target => {
    const box = document.getElementById('chatInput');
    return box && (target === box || box.contains(target)) && !target.closest?.('[data-tk-dock]');
  };
  const stop = event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  function intercept(event) {
    if (!event.isTrusted || !config.enabled) return;
    const keydown = event.type === 'keydown';
    if (keydown) {
      if (event.key !== 'Enter' || !inInput(event.target) || event.isComposing || event.keyCode === 229) return;
      if (event.isComposing === false) composing = false;
      if (composing || event.shiftKey || event.altKey || (isRichFormat() && (event.ctrlKey || event.metaKey))) return;
    } else {
      if (event.type === 'mousedown' && event.detail < 2) claimedClick = false;
      if (event.detail >= 2 && claimedClick) return stop(event);
      if (!event.target?.closest?.('#chatInput .send-msg-btn')) return;
    }
    try {
      const ctx = zaloContext();
      if (keydown && candidateSelected(ctx)) return;
      const text = readComposerText(ctx);
      if (!text.trim()) return;
      if (ctx.currConvId && !ctx.isDirectConv(ctx.currConvId)) return;
      const rawSend = !han(text) || text === bypassedText;
      if (!ctx.currConvId && rawSend) return;
      const peerJid = ctx.activeChat?.peerJid || '';
      if (rawSend && (!peerJid || !jobs.some(job => job.peerJid === peerJid && !job.error))) return;
      stop(event);
      if (event.repeat || composing || (!keydown && event.type !== 'click')) return;
      if (!keydown) claimedClick = true;
      submit(ctx, text);
    } catch {
      stop(event);
      notice = '无法确认会话，请检查输入框';
      draw();
    }
  }

  function installEvents() {
    for (const type of ['keydown', 'pointerdown', 'mousedown', 'mouseup', 'click']) window.addEventListener(type, intercept, true);
    for (const type of ['input', 'compositionstart', 'compositionend']) {
      document.addEventListener(type, event => {
        if (!inInput(event.target)) return;
        track(zaloContext());
        composing = type === 'compositionstart' || (type === 'input' && (event.isComposing ?? composing));
        lastInput = Date.now();
      }, true);
    }
    window.addEventListener('beforeunload', event => {
      if (hasOutgoing()) {
        event.preventDefault();
        event.returnValue = '还有消息待处理';
      }
    });
    const blur = () => setZaloBackgroundHidden(hidden || document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', blur);
    window.setInterval?.(blur, 1000);
  }

  function peek(sendConfig) {
    applyZaloStartupRemediations();
    const ctx = zaloContext();
    const waState = zaloConnectionState(ctx);
    if (sendConfig && typeof sendConfig.enabled === 'boolean') {
      if (sendConfig.enabled !== config.enabled || sendConfig.tone !== config.tone || sendConfig.targetLang !== config.targetLang
        || sendConfig.resolvedLang !== config.resolvedLang) {
        bar = null;
        bypassedText = '';
        draftRevision++;
        draw();
      }
      config = sendConfig;
    }
    if (waState === 'ready') observe(ctx);
    track(ctx);
    if ((bar || jobs.length || notice) && dock.stale()) draw();
    if (!config.enabled) {
      for (const job of jobs) if (!job.error && !job.sending) fail(job, '翻译已关闭，未发送');
    }
    const waiting = jobs.some(job => !job.direct && job.peerJid === peer && !job.error);
    return {waState, pageHealth: waState === 'ready' ? null : inspectZaloPageHealth(),
      waJid: ctx.waJid, accountName: ctx.accountName, activeChat: ctx.activeChat,
      activeChatSkipReason: ctx.activeChatSkipReason,
      revision: syncRevision, syncRevision, draftRevision, composerText: waiting || [...draft].length > 4000 ? '' : draft,
      isComposing: composing, outgoing: drain(), inputAge: lastInput ? Date.now() - lastInput : 0,
      bypassed: Boolean(draft && draft === bypassedText), retryNonce, retranslateRequests: retranslateQueue.splice(0), clearRequest: null};
  }

  function requestRetranslation(peerJid, externalMsgId) {
    track(zaloContext());
    if (!peer || peerJid !== peer || retranslateQueue.some(item => item.externalMsgId === externalMsgId)) return;
    if (retranslateQueue.length >= 60) retranslateQueue.shift();
    retranslateQueue.push({peerJid, externalMsgId});
  }

  if (location.origin === 'https://chat.zalo.me') installEvents();
  window[key] = {get syncRevision() { return syncRevision; }, peek, renderFloatingBar, outgoingResult, hasOutgoing, setBackgroundHidden, requestRetranslation};
  return window[key];
}

async function zaloAction(action, input) {
  if (action === 'boot') {
    applyZaloStartupRemediations();
    return;
  }
  if (action === 'read' || action === 'media') return readZalo(input);
  if (action === 'render' || action === 'fill' || action === 'verifyFill') {
    const ctx = zaloContext();
    if (input.peerJid && (ctx.waJid !== input.waJid || ctx.activeChat?.peerJid !== input.peerJid)) {
      return {ok: false, reason: '当前会话已切换'};
    }
    if (action === 'verifyFill') return verifyFillComposer(...input.args);
    return action === 'render' ? renderZaloBubbleTranslations(...input.args) : fillActiveZaloComposer(...input.args);
  }
  const watch = watchZalo();
  if (action === 'peek') return watch.peek(input?.sendConfig);
  if (action === 'floatingBar') return watch.renderFloatingBar(input);
  if (action === 'outgoingResult') return watch.outgoingResult(input);
  if (action === 'hasOutgoing') return watch.hasOutgoing();
  if (action === 'backgroundHidden') return watch.setBackgroundHidden(input);
  throw new Error('操作无效');
}

const watchInstalled = new WeakSet();
const helpers = [visibleZaloElement, applyZaloStartupRemediations, setZaloBackgroundHidden, discoverZaloModules, zaloContext,
  zaloConnectionState, inspectZaloPageHealth, zaloImage, downloadZaloImage, isZaloSystemMsgId, readZalo, zaloDark, zaloScroll, preserveZaloScroll,
  normalizeZaloBubbleText, readZaloBubbleOriginalText, isZaloOutgoingBubble, renderZaloBubbleTranslations,
  isRichFormat, readComposerText, sameZaloChat, mentionsOf, writeComposer, verifyFillComposer, fillActiveZaloComposer,
  candidateSelected, canSendDirect, splitZaloText, sendZaloChunk, createZaloDock, watchZalo, zaloAction].join('\n');

export async function runZalo(page, action, data) {
  const origins = [zaloOrigin, zaloLoginOrigin];
  if (page.isDestroyed() || !isZaloMainFrameUrl(page.mainFrame.url)) throw new Error('Zalo 尚未就绪');
  const frame = page.mainFrame;
  if (!origins.some(origin => isSameOriginUrl(frame.url, origin))) {
    if (action === 'hasOutgoing') return false;
    if (action === 'media') return null;
    return {ready: false, transitioning: true, message: '正在跳转登录页…', waState: 'loading', waJid: '',
      outgoing: [], retranslateRequests: []};
  }
  if (action !== 'boot' && page.isLoadingMainFrame()) throw new Error('Zalo 尚未就绪');
  const guard = JSON.stringify(origins) + '.includes(location.origin)';
  if (action === 'probe') {
    const script = `const modules = window[Symbol.for('TradeKit.zaloModules.v1')];
      const uid = String(modules?.friendService?.getUidMe?.() ?? '').trim();
      const waJid = /^[0-9]{6,32}$/.test(uid) && !/^0+$/.test(uid) ? 'zalo:' + uid : '';
      return {waJid, waState: waJid && modules?.dataFacade && modules?.moduleContainer ? 'ready' : 'loading',
        syncRevision: window[Symbol.for('TradeKit.zaloWatch.v1')]?.syncRevision};`;
    return frame.executeJavaScript(guard + ' ? (() => {' + script + '})() : null', false);
  }
  const call = 'window[Symbol.for("TradeKit.zaloAction.v1")]';
  const args = '(' + JSON.stringify(action) + ',' + JSON.stringify(data) + ')';
  if (watchInstalled.has(frame)) {
    const result = await frame.executeJavaScript(guard + ' ? (' + call + ' ? ' + call + args + ' : "__tk_zalo_boot__") : null', false);
    if (result !== '__tk_zalo_boot__') return result;
    watchInstalled.delete(frame);
  }
  const script = guard + ' ? (() => {' + helpers + '\n' + call + ' = zaloAction; return zaloAction' + args + ';})() : null';
  const result = await frame.executeJavaScript(script, false);
  if (result !== null) watchInstalled.add(frame);
  return result;
}
