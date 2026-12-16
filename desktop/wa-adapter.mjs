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
  const translated = new Map(entries.map(entry => [entry.dataId, entry.text]));
  for (const bubble of document.querySelectorAll('#main [data-id]')) {
    const text = translated.get(bubble.getAttribute('data-id'));
    let el = bubble.querySelector(':scope > .tk-inline-tr');
    if (!enabled || !text) {
      if (el) el.hidden = true;
      continue;
    }
    if (!el) {
      el = document.createElement('div');
      el.className = 'tk-inline-tr';
      el.dir = 'auto';
      el.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;padding:4px 8px;opacity:.85';
      bubble.appendChild(el);
    }
    el.textContent = text;
    el.hidden = false;
  }
}

export function fillActiveComposer(text) {
  const box = document.querySelector('#main footer [contenteditable="true"][role="textbox"]');
  if (!box || typeof text !== 'string' || !text.trim() || text.length > 16000) return {ok: false, reason: '请打开会话并检查文本'};
  if (box.textContent.trim()) return {ok: false, reason: '输入框里已有草稿，请先处理'};
  box.focus();
  if (!document.execCommand?.('insertText', false, text)) {
    box.textContent = text;
    box.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}));
  }
  return box.textContent.trim() ? {ok: true} : {ok: false, reason: '填入失败，请重试'};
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
