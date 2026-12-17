import {isSameOriginUrl} from '../src/chat-desktop-bridge.ts';
import {waOrigin} from './boundaries.mjs';

// These functions run in the page world. Only data is serialized into their arguments.
export async function readWhatsApp(source, activeOnly = false) {
  const load = name => {
    try { return window.require?.(name); } catch { return null; }
  };
  const rows = collection => collection?.getModelsArray?.() ?? collection?._models ?? [];
  const jid = id => typeof id === 'string' ? id : id?._serialized || (id?.user && id.server ? id.user + '@' + id.server : '');
  const direct = id => /^\d{5,20}@(c\.us|lid|s\.whatsapp\.net)$/.test(id);
  const me = load('WAWebUserPrefsMeUser');
  const owner = () => jid(me?.getMaybeMePnUser?.() || me?.getMaybeMeUser?.() || me?.getMaybeMeLidUser?.());
  const waJid = owner();
  const chats = load('WAWebChatCollection')?.ChatCollection || load('WAWebCollections')?.Chat;
  const all = load('WAWebMsgCollection')?.MsgCollection || load('WAWebCollections')?.Msg;
  if (!document.querySelector('#pane-side')) {
    if (document.querySelector('canvas, [data-ref], [data-testid="qrcode"]')) return {waState: 'qr'};
    return {waState: /unsupported browser|update (?:your )?Chrome|更新\s*Chrome/i.test(document.body?.innerText)
      ? 'unsupported' : 'loading'};
  }
  if (!direct(waJid) || !chats || !all) return {waState: 'unsupported'};
  const active = chats.getActive?.();
  const describe = chat => {
    const peerJid = jid(chat.id);
    const phone = chat.contact?.phoneNumber?.user || (peerJid.endsWith('@lid') ? '' : peerJid.split('@')[0]);
    const peerName = String(chat.formattedTitle || chat.contact?.name || chat.contact?.pushname || '')
      .replaceAll('\0', '').slice(0, 180);
    return {peerJid, peerPhone: /^\d{6,15}$/.test(phone) ? String(phone) : '', peerName,
      isGroup: Boolean(chat.isGroup || peerJid.endsWith('@g.us'))};
  };
  const activeChat = active && jid(active.id) ? {waJid, ...describe(active)} : null;
  if (activeOnly) return {waJid, activeChat};
  const roster = new Map();
  for (const chat of [active, ...rows(chats)]) {
    const peer = jid(chat?.id);
    if (direct(peer) && !chat.isGroup && !chat.isNewsletter && !roster.has(peer)) roster.set(peer, chat);
  }
  const recent = chat => {
    const loaded = rows(chat.msgs);
    const last = chat.lastReceivedKey && all.get?.(chat.lastReceivedKey);
    return last && last !== loaded.at(-1) ? [...loaded, last] : loaded;
  };
  const maxBytes = 50 * 1024 * 1024;
  if (source) {
    const chat = roster.get(source.peerJid);
    if (!chat || source.waJid !== waJid) return null;
    const msg = recent(chat).find(m => m.id?.id === source.externalMsgId && jid(m.id.remote) === source.peerJid
      && m.id.fromMe === (source.dir === 'out'));
    if (!msg || msg.isViewOnce || msg.size > maxBytes) return null;
    let media = msg.mediaData?.mediaBlob;
    media = await (media?.forceToBlob?.() ?? media);
    if (!(media instanceof Blob)) {
      if (!(msg.size > 0 && msg.size <= maxBytes) || !msg.directPath || !msg.mediaKey) return null;
      const manager = load('WAWebDownloadManager')?.downloadManager;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        media = await manager?.downloadAndMaybeDecrypt({
          directPath: msg.directPath, encFilehash: msg.encFilehash, filehash: msg.filehash,
          mediaKey: msg.mediaKey, mediaKeyTimestamp: msg.mediaKeyTimestamp, type: msg.type,
          signal: controller.signal, encIv: msg.encIv,
        });
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }
    if (media instanceof Blob) media = media.size <= maxBytes ? await media.arrayBuffer() : null;
    if (owner() !== waJid || !media?.byteLength || media.byteLength > maxBytes) return null;
    return new Uint8Array(media).buffer;
  }
  const threads = [];
  const messages = [];
  const types = new Set(['image', 'video', 'audio', 'ptt', 'document', 'sticker']);
  const sorted = [...roster.values()].sort((a, b) => Number(b.t || 0) - Number(a.t || 0));
  const selected = new Set([active, ...sorted.slice(0, 60)]);
  for (const chat of selected) {
    const peerJid = jid(chat?.id);
    if (!roster.has(peerJid)) continue;
    threads.push(describe(chat));
    const seen = new Set();
    for (const msg of recent(chat).slice(chat === active ? -60 : -8)) {
      const id = msg.id;
      if (typeof id?.fromMe !== 'boolean' || jid(id.remote) !== peerJid || typeof id.id !== 'string'
        || !/^[\w.:-]{1,180}$/.test(id.id) || seen.has(id.fromMe + id.id) || msg.isViewOnce) continue;
      const msgType = msg.type;
      const attachment = types.has(msgType);
      if (!attachment && !['chat', 'interactive', 'automated_greeting_message', 'revoked', 'location', 'vcard'].includes(msgType)) continue;
      const bodyText = attachment ? msg.caption || '' : msgType === 'revoked' ? ''
        : msg.interactiveMessage?.body?.text || msg.body || msg.caption || '';
      if (typeof bodyText !== 'string' || bodyText.includes('\0') || bodyText.length > 130000
        || (msgType === 'chat' && !bodyText.trim()) || !Number.isSafeInteger(msg.t) || msg.t <= 0 || msg.t > 253402300799) continue;
      const sentAt = new Date(msg.t * 1000).toISOString();
      const message = {
        peerJid, externalMsgId: id.id, dir: id.fromMe ? 'out' : 'in', msgType, bodyText, sentAt,
        ack: id.fromMe && Number.isInteger(msg.ack) && msg.ack >= -1 && msg.ack <= 5 ? msg.ack : null,
        fromHistory: !msg.isNewMsg,
      };
      if (msgType === 'revoked') message.deletedAt = sentAt;
      if (attachment) {
        const sizeBytes = Number.isSafeInteger(msg.size) && msg.size > 0 ? msg.size : 0;
        const filename = String(msg.filename || msgType).replaceAll('\0', '').slice(0, 256);
        const clientMime = String(msg.mimetype || '').replaceAll('\0', '').slice(0, 256);
        message.media = [{filename, sizeBytes, clientMime, status: sizeBytes > maxBytes ? 'too_large' : 'pending'}];
      }
      seen.add(id.fromMe + id.id);
      messages.push(message);
    }
  }
  return {waState: 'ready', waJid, activeChat, threads, messages};
}

export function renderBubbleTranslations(entries, enabled = true) {
  const byDataId = new Map();
  const byMsgId = new Map();
  for (const entry of entries || []) {
    if (!entry || typeof entry.text !== 'string' || !entry.text) continue;
    let msgId = typeof entry.externalMsgId === 'string' && entry.externalMsgId ? entry.externalMsgId : '';
    if (!msgId && typeof entry.dataId === 'string' && entry.dataId.startsWith('false_')) {
      const sep = entry.dataId.indexOf('_', 6);
      if (sep > 6) msgId = entry.dataId.slice(sep + 1);
    }
    const item = {key: msgId || entry.dataId, text: entry.text};
    if (typeof entry.dataId === 'string' && entry.dataId) byDataId.set(entry.dataId, item);
    if (msgId) byMsgId.set(msgId, item);
  }
  if (!enabled) {
    for (const node of document.querySelectorAll('#main .tk-inline-tr')) {
      if (node.className === 'tk-inline-tr') node.hidden = true;
    }
    for (const bubble of document.querySelectorAll('#main [data-testid^="conv-msg-"], #main [data-id]')) {
      const el = bubble.querySelector?.(':scope > .tk-inline-tr') || bubble.querySelector?.('.tk-inline-tr');
      if (el) el.hidden = true;
    }
    return;
  }
  const lookup = bubble => {
    const rawId = bubble.getAttribute?.('data-id') || '';
    if (rawId) {
      if (byDataId.has(rawId)) return byDataId.get(rawId);
      if (!rawId.startsWith('true_') && byMsgId.has(rawId)) return byMsgId.get(rawId);
      if (rawId.startsWith('false_')) {
        const sep = rawId.indexOf('_', 6);
        if (sep > 6) {
          const msgId = rawId.slice(sep + 1);
          if (byMsgId.has(msgId)) return byMsgId.get(msgId);
        }
      }
    }
    const testId = bubble.getAttribute?.('data-testid') || '';
    if (testId.startsWith('conv-msg-')) {
      const msgId = testId.slice('conv-msg-'.length);
      if (byMsgId.has(msgId)) return byMsgId.get(msgId);
      if (byDataId.has(msgId)) return byDataId.get(msgId);
    }
    return null;
  };
  const dark = Boolean(document.body?.classList?.contains('dark'));
  const color = dark ? '#b7ae9e' : '#15803d';
  const line = dark ? 'rgba(255,255,255,.28)' : 'rgba(11,20,26,.28)';
  const cssText = 'display:block;width:100%;box-sizing:border-box;margin-top:5px;padding-top:5px;'
    + 'background-image:repeating-linear-gradient(to right,' + line + ' 0 8px,transparent 8px 14px);'
    + 'background-repeat:no-repeat;background-size:100% 1px;background-position:left top;'
    + 'color:' + color + ';font-size:13px;line-height:1.45;font-weight:400;'
    + 'white-space:pre-wrap;overflow-wrap:anywhere';
  const textSelectors = [
    'span[data-testid="selectable-text"]',
    'span.selectable-text',
    '[data-testid="conversation-text"]',
    '.copyable-text span',
  ];
  const findTextAnchor = (bubble, quoteBox) => {
    if (typeof bubble.querySelectorAll !== 'function') return null;
    for (const sel of textSelectors) {
      for (const node of bubble.querySelectorAll(sel)) {
        if (quoteBox?.contains?.(node)) continue;
        if (String(node.textContent || '').trim()) return node;
      }
    }
    return null;
  };
  const renderedKeys = new Set();
  for (const bubble of document.querySelectorAll('#main [data-testid^="conv-msg-"], #main [data-id]')) {
    const match = lookup(bubble);
    if (match && renderedKeys.has(match.key)) continue;
    const quoteBox = bubble.querySelector?.('[data-testid="quoted-message"]') || null;
    let el = null;
    if (typeof bubble.querySelectorAll === 'function') {
      for (const existing of bubble.querySelectorAll('.tk-inline-tr')) {
        if (quoteBox?.contains?.(existing)) continue;
        el = existing;
        break;
      }
    } else {
      el = bubble.querySelector?.(':scope > .tk-inline-tr') || null;
    }
    if (!match) {
      if (el) el.hidden = true;
      continue;
    }
    renderedKeys.add(match.key);
    if (!el) {
      el = document.createElement('div');
      el.className = 'tk-inline-tr';
      el.dir = 'auto';
      el.style.cssText = cssText;
      const anchor = findTextAnchor(bubble, quoteBox);
      if (anchor && typeof anchor.insertAdjacentElement === 'function') {
        anchor.insertAdjacentElement('afterend', el);
      } else {
        bubble.appendChild(el);
      }
    } else if (el.style) {
      el.style.cssText = cssText;
    }
    if (el.textContent !== match.text) el.textContent = match.text;
    el.hidden = false;
  }
}

export function fillActiveComposer(text) {
  const visible = el => {
    if (!el) return false;
    if (typeof el.getBoundingClientRect !== 'function') return true;
    const rect = el.getBoundingClientRect();
    return rect.width >= 60 && rect.height >= 16;
  };
  let box = null;
  const exactHost = document.querySelector('#main [data-testid="conversation-compose-box-input"]');
  if (exactHost) {
    const candidate = exactHost.matches?.('[contenteditable="true"]')
      ? exactHost : exactHost.querySelector?.('[contenteditable="true"]');
    if (visible(candidate)) box = candidate;
  }
  if (!box) {
    const candidate = document.querySelector('#main footer [contenteditable="true"][role="textbox"]');
    if (visible(candidate)) box = candidate;
  }
  if (!box && typeof document.querySelectorAll === 'function') {
    for (const candidate of document.querySelectorAll('#main footer div[contenteditable="true"]')) {
      if (visible(candidate)) {
        box = candidate;
        break;
      }
    }
  }
  if (!box || typeof text !== 'string' || !text.trim() || text.length > 16000) return {ok: false, reason: '请打开会话并检查文本'};
  if (String(box.textContent || '').trim()) return {ok: false, reason: '输入框里已有草稿，请先处理'};
  box.focus();
  if (!document.execCommand?.('insertText', false, text)) {
    box.textContent = text;
    box.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}));
  }
  return String(box.textContent || '').trim() ? {ok: true} : {ok: false, reason: '填入失败，请重试'};
}

export async function runWhatsApp(page, action, data) {
  if (page.isDestroyed() || page.isLoadingMainFrame() || !isSameOriginUrl(page.mainFrame.url, waOrigin)) {
    throw new Error('WhatsApp 尚未就绪');
  }
  const argument = JSON.stringify(data);
  const guard = 'location.origin === ' + JSON.stringify(waOrigin);
  let script;
  if (action === 'read' || action === 'media') {
    script = '(' + readWhatsApp + ')(' + argument + ')';
  } else if (action === 'render' || action === 'fill') {
    const apply = action === 'fill' ? fillActiveComposer : renderBubbleTranslations;
    script = '(async input => {' +
      'const state = await (' + readWhatsApp + ')(undefined,true);' +
      'if (input.peerJid && (state.waJid !== input.waJid || state.activeChat?.peerJid !== input.peerJid))' +
      'return {ok:false,reason:"当前会话已切换"};' +
      'return (' + apply + ')(...input.args);})(' + argument + ')';
  } else {
    throw new Error('操作无效');
  }
  return page.mainFrame.executeJavaScript(guard + ' ? ' + script + ' : null', false);
}
