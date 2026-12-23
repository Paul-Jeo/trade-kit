import {allowedWhatsAppRequest, waOrigin} from './boundaries.mjs';
import {createOutbox} from './outbox.mjs';

// These functions run in the page world. Only data is serialized into their arguments.
function whatsAppContext() {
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
  const active = chats?.getActive?.();
  const describe = chat => {
    const peerJid = jid(chat.id);
    const phone = chat.contact?.phoneNumber?.user || (peerJid.endsWith('@lid') ? '' : peerJid.split('@')[0]);
    const peerName = String(chat.formattedTitle || chat.contact?.name || chat.contact?.pushname || '')
      .replaceAll('\0', '').slice(0, 180);
    return {peerJid, peerPhone: /^\d{6,15}$/.test(phone) ? String(phone) : '', peerName,
      isGroup: Boolean(chat.isGroup || peerJid.endsWith('@g.us'))};
  };
  const activeChat = active && jid(active.id) ? {waJid, ...describe(active)} : null;
  return {load, rows, jid, direct, owner, waJid, chats, all, active, describe, activeChat};
}

function connectionState({direct, waJid, chats, all}) {
  if (!document.querySelector('#pane-side')) {
    if (document.querySelector('canvas, [data-ref], [data-testid="qrcode"]')) return 'qr';
    return /unsupported browser|update (?:your )?Chrome|更新\s*Chrome/i.test(document.body?.innerText)
      ? 'unsupported' : 'loading';
  }
  if (!direct(waJid) || !chats || !all) return 'unsupported';
  return 'ready';
}

export async function readWhatsApp(source, activeOnly = false) {
  const context = whatsAppContext();
  const waState = connectionState(context);
  if (waState !== 'ready') return {waState};
  const {load, rows, jid, direct, owner, waJid, all, chats, active, describe, activeChat} = context;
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
  const byInMsgId = new Map();
  const byOutMsgId = new Map();
  const parseDataId = raw => {
    const out = raw.startsWith('true_');
    const prefixLen = out ? 5 : raw.startsWith('false_') ? 6 : 0;
    if (!prefixLen) return null;
    const sep = raw.indexOf('_', prefixLen);
    return sep > prefixLen ? {out, msgId: raw.slice(sep + 1)} : null;
  };
  for (const entry of entries || []) {
    if (!entry || typeof entry.text !== 'string' || !entry.text) continue;
    const parsed = typeof entry.dataId === 'string' ? parseDataId(entry.dataId) : null;
    const out = entry.dir === 'out' || Boolean(parsed?.out);
    const msgId = (typeof entry.externalMsgId === 'string' && entry.externalMsgId) || parsed?.msgId || '';
    const item = {key: msgId || entry.dataId, uniqueKey: (out ? 'out:' : 'in:') + (msgId || entry.dataId), text: entry.text};
    if (typeof entry.dataId === 'string' && entry.dataId) byDataId.set(entry.dataId, item);
    if (msgId) (out ? byOutMsgId : byInMsgId).set(msgId, item);
  }
  function conceal(node) {
    node.hidden = true;
    node.style.display = 'none';
  }
  if (!enabled) {
    for (const node of document.querySelectorAll('#main .tk-inline-tr')) {
      if (node.className === 'tk-inline-tr') conceal(node);
    }
    for (const bubble of document.querySelectorAll('#main [data-testid^="conv-msg-"], #main [data-id]')) {
      const el = bubble.querySelector?.(':scope > .tk-inline-tr') || bubble.querySelector?.('.tk-inline-tr');
      if (el) conceal(el);
    }
    return;
  }
  const lookup = bubble => {
    const rawId = bubble.getAttribute?.('data-id') || '';
    if (rawId) {
      if (byDataId.has(rawId)) return byDataId.get(rawId);
      const parsed = parseDataId(rawId);
      if (parsed) return (parsed.out ? byOutMsgId : byInMsgId).get(parsed.msgId) || null;
      return byInMsgId.get(rawId) || byOutMsgId.get(rawId) || null;
    }
    const testId = bubble.getAttribute?.('data-testid') || '';
    if (testId.startsWith('conv-msg-')) {
      const msgId = testId.slice('conv-msg-'.length);
      return byInMsgId.get(msgId) || byOutMsgId.get(msgId) || byDataId.get(msgId) || null;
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
  const chat = whatsAppContext().activeChat;
  const renderedKeys = new Set();
  for (const bubble of document.querySelectorAll('#main [data-testid^="conv-msg-"], #main [data-id]')) {
    if (bubble.closest?.('[data-testid="quoted-message"]')) continue;
    const match = lookup(bubble);
    if (match && renderedKeys.has(match.uniqueKey)) continue;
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
      if (el) conceal(el);
      continue;
    }
    renderedKeys.add(match.uniqueKey);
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
    if (typeof document.createElementNS !== 'function' || !el.appendChild) {
      el.textContent = match.text;
    } else if (el.textContent !== match.text || el.dataset.tkMessage !== match.key) {
      el.dataset.tkMessage = match.key;
      el.textContent = '';
      const span = document.createElement('span');
      span.className = 'tk-inline-tr-text';
      span.textContent = match.text;
      el.appendChild(span);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tk-inline-tr-retry';
      button.title = '重新翻译';
      button.setAttribute('aria-label', button.title);
      button.style.cssText = 'color:inherit;vertical-align:middle;margin-left:4px;padding:4px;cursor:pointer;background:none;border:0';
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
      button.appendChild(svg);
      button.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        if (button.disabled || !watchWhatsApp().requestRetranslation(chat, match.key)) return;
        button.disabled = true;
        button.style.opacity = '0.5';
        setTimeout(() => {
          button.disabled = false;
          button.style.opacity = '';
        }, 1000);
      });
      el.appendChild(button);
    }
    el.style.display = 'block';
    el.hidden = false;
  }
}

function findComposer() {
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
  return box;
}

function readComposerText(box) {
  return String(box?.innerText ?? box?.textContent ?? '').replace(/[\u200b\ufeff]/g, '').replace(/\r\n?/g, '\n').trim();
}

async function openChat({waJid, peerJid}) {
  const ctx = whatsAppContext();
  const failed = {ok: false, code: 'switch_failed', reason: '无法确认已切换到目标会话'};
  if (ctx.waJid !== waJid || !ctx.direct(peerJid) || connectionState(ctx) !== 'ready') return failed;
  if (ctx.activeChat?.peerJid === peerJid) return {ok: true, alreadyActive: true};
  if (readComposerText(findComposer())) {
    return {ok: false, code: 'composer_busy', reason: '当前会话输入框有未发送草稿，已中止切换'};
  }
  const chat = ctx.rows(ctx.chats).find(v => ctx.jid(v.id) === peerJid);
  const cmd = ctx.load('WAWebCmd')?.Cmd;
  if (!chat || chat.isGroup || chat.isBroadcast || chat.isNewsletter || !cmd?.openChatBottom) return failed;
  try {
    let rejected = false;
    Promise.resolve(cmd.openChatBottom(chat)).catch(() => { rejected = true; });
    for (let i = 0; i < 50; i++) {
      const next = whatsAppContext();
      if (rejected || next.waJid !== waJid) return failed;
      if (next.activeChat?.peerJid === peerJid && findComposer()) return {ok: true, switched: true};
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } catch { return failed; }
  return failed;
}

export function prepareFillComposer(text) {
  const box = findComposer();
  if (!box || typeof text !== 'string' || !text.trim() || text.length > 16000) return {ok: false, reason: '请打开会话并检查文本'};
  if (readComposerText(box)) return {ok: false, reason: '输入框里已有草稿，请先处理'};
  box.focus();
  if (findComposer() !== box || readComposerText(box)) return {ok: false, reason: '输入框内容已变化，请核对'};
  return {ok: true};
}

export async function verifyFillComposer(expectedText) {
  const box = findComposer();
  if (!box) return {ok: false, reason: '请打开会话并检查文本'};
  const wait = () => typeof setTimeout === 'function' ? new Promise(resolve => setTimeout(resolve, 16)) : Promise.resolve();
  for (let i = 0; i < 15 && !readComposerText(box); i++) await wait();
  return findComposer() === box && readComposerText(box) === expectedText.trim()
    ? {ok: true} : {ok: false, reason: '输入框内容已变化，请核对'};
}

export async function fillActiveComposer(text) {
  const prepared = prepareFillComposer(text);
  if (!prepared.ok) return prepared;
  const box = findComposer();
  const wait = () => typeof setTimeout === 'function' ? new Promise(resolve => setTimeout(resolve, 16)) : Promise.resolve();
  if (typeof document.execCommand === 'function') {
    const inserted = document.execCommand('insertText', false, text);
    for (let i = 0; i < 15 && !readComposerText(box); i++) await wait();
    if (!readComposerText(box) && !inserted) {
      if (findComposer() !== box) return {ok: false, reason: '会话已切换'};
      box.textContent = text;
      box.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}));
    }
  } else {
    box.textContent = text;
    box.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}));
  }
  return findComposer() === box && readComposerText(box) === text.trim()
    ? {ok: true} : {ok: false, reason: '输入框内容已变化，请核对'};
}

function watchWhatsApp() {
  const WATCH_KEY = Symbol.for('TradeKit.waWatch.v1');
  if (window[WATCH_KEY]) return window[WATCH_KEY];
  const state = {
    revision: 1, syncRevision: 1, draftRevision: 0, installed: false, isComposing: false, lastWaJid: '', lastPeerJid: '',
    retranslateQueue: [], sendConfig: {enabled: true, targetLangLabel: '英语'}, retryNonce: 0,
    barState: {
      status: 'idle', waJid: '', peerJid: '', sourceText: '', translatedText: '', editedText: null,
      targetLangLabel: '英语', latencyMs: null, error: '', bypassedSourceText: '', editing: false,
    },
    peek: peekWhatsApp, renderFloatingBar, requestRetranslation, prepareClear, confirmClear,
    outgoingResult: result => outbox.complete(result), hasOutgoing: () => outbox.hasWork(),
  };
  const bar = state.barState;
  let element;
  let editor;
  let clearRequest = null;
  let pendingClear = null;
  let useNativeCommit = false;
  let clearing = false;
  let lastInput = 0;
  let darkMode = Boolean(document.body?.classList?.contains('dark'));
  let sendSeq = 0;
  const normalize = text => String(text ?? '').replace(/[\u200b\ufeff]/g, '').replace(/\r\n?/g, '\n').trim();
  const composerText = box => normalize(box?.innerText ?? box?.textContent);
  const within = (box, target) => box && (target === box || box.contains?.(target));
  const matches = (a, b) => a.waJid === b.waJid && a.peerJid === b.peerJid && a.sourceText === b.sourceText;
  const hasChinese = text => /\p{Script=Han}/u.test(text);
  const tooLong = text => text.length > 4000 && [...text].length > 4000;
  const pause = ms => typeof setTimeout === 'function' ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
  const findSendButton = () => document.querySelector('#main footer button[data-testid="compose-btn-send"]')
    || document.querySelector('#main footer [data-testid="compose-btn-send"]')
    || document.querySelector('#main footer button[aria-label="发送"]')
    || document.querySelector('#main footer button[aria-label="Send"]')
    || document.querySelector('#main footer button[aria-label*="发送"]')
    || document.querySelector('#main footer button[aria-label*="Send"]')
    || document.querySelector('#main footer span[data-icon="wds-ic-send-filled"]')?.closest?.('button')
    || document.querySelector('#main footer span[data-icon="send"]')?.closest?.('button');

  function abortClear() {
    sendSeq++;
    clearing = false;
    clearRequest = null;
    pendingClear = null;
  }

  function selectBox(box) {
    box.focus();
    const selection = window.getSelection?.();
    if (!selection) return false;
    if (typeof document.createRange === 'function') {
      const range = document.createRange();
      range.selectNodeContents(box);
      selection.removeAllRanges?.();
      selection.addRange?.(range);
    } else {
      selection.selectAllChildren?.(box);
    }
    return !document.activeElement || within(box, document.activeElement);
  }

  function hide() {
    state.isComposing = false;
    editor = null;
    bar.editing = false;
    element?.remove();
    element = null;
  }

  function reset() {
    abortClear();
    hide();
    bar.status = 'idle';
    bar.editedText = null;
    bar.translatedText = '';
    bar.bypassedSourceText = '';
    state.draftRevision++;
  }

  function current(context = whatsAppContext()) {
    const {waJid, activeChat} = context;
    const peerJid = activeChat?.peerJid || '';
    if (state.lastWaJid !== waJid || state.lastPeerJid !== peerJid) {
      reset();
      state.lastWaJid = waJid;
      state.lastPeerJid = peerJid;
      state.retranslateQueue.length = 0;
    }
    const box = findComposer();
    const sourceText = composerText(box);
    if (!clearing && bar.sourceText !== sourceText) reset();
    Object.assign(bar, {waJid, peerJid, sourceText});
    return {waJid, peerJid, sourceText, box};
  }

  function requestRetranslation(chat, externalMsgId) {
    const {waJid, peerJid} = current();
    const queue = state.retranslateQueue;
    if (!peerJid || chat?.waJid !== waJid || chat.peerJid !== peerJid
      || queue.some(item => item.peerJid === peerJid && item.externalMsgId === externalMsgId)) return false;
    if (queue.length === 16) queue.shift();
    queue.push({peerJid, externalMsgId});
    state.revision++;
    return true;
  }

  function clearSubmitted(cur, commit) {
    const {box} = cur;
    if (box !== findComposer() || !matches(cur, current())) return false;
    if (typeof document.execCommand === 'function') {
      if (selectBox(box)) {
        document.execCommand('selectAll', false);
        document.execCommand('delete', false);
      }
    } else {
      box.focus();
      box.textContent = '';
      box.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'deleteContentBackward'}));
    }
    if (!composerText(box)) {
      reset();
      bar.sourceText = '';
      state.revision++;
      state.syncRevision++;
      return true;
    }
    if (useNativeCommit && typeof commit === 'function') {
      const mySeq = ++sendSeq;
      clearing = true;
      hide();
      pendingClear = {waJid: cur.waJid, peerJid: cur.peerJid, sourceText: cur.sourceText, seq: mySeq,
        expiresAt: Date.now() + 3000, commit};
      clearRequest = Object.freeze({waJid: cur.waJid, peerJid: cur.peerJid, sourceText: cur.sourceText, seq: mySeq,
        expiresAt: pendingClear.expiresAt});
      state.revision++;
      return 'pending';
    }
    return false;
  }

  function prepareClear(input) {
    const pendingTask = pendingClear;
    if (!pendingTask || !input || pendingTask.seq !== input.seq || Date.now() >= pendingTask.expiresAt
      || state.isComposing || !state.sendConfig.enabled) return {ok: false};
    const context = whatsAppContext();
    const box = findComposer();
    if (!box || context.waJid !== pendingTask.waJid || context.activeChat?.peerJid !== pendingTask.peerJid) return {ok: false};
    const nowText = composerText(box);
    if (!nowText) return {ok: true, alreadyEmpty: true, seq: pendingTask.seq};
    if (nowText !== pendingTask.sourceText) return {ok: false};
    clearing = true;
    hide();
    selectBox(box);
    return {ok: true, alreadyEmpty: false, seq: pendingTask.seq};
  }

  async function confirmClear(input) {
    const pendingTask = pendingClear;
    if (!pendingTask || !input || pendingTask.seq !== input.seq) return {ok: false};
    const box = findComposer();
    const stillValid = () => {
      const context = whatsAppContext();
      return pendingClear === pendingTask && sendSeq === pendingTask.seq && !state.isComposing && state.sendConfig.enabled
        && context.waJid === pendingTask.waJid && context.activeChat?.peerJid === pendingTask.peerJid && box === findComposer();
    };
    try {
      for (let i = 0; i < 12; i++) {
        if (!stillValid()) return {ok: false};
        const nowText = composerText(box);
        if (!nowText) break;
        if (nowText !== pendingTask.sourceText) return {ok: false};
        await pause(20);
      }
      if (!stillValid()) return {ok: false};
      if (composerText(box)) {
        pendingClear = null;
        clearing = false;
        pendingTask.commit(false);
        return {ok: false};
      }
      pendingClear = null;
      reset();
      bar.sourceText = '';
      state.revision++;
      state.syncRevision++;
      pendingTask.commit(true);
      return {ok: true, outgoing: outbox.peek(pendingTask.waJid)};
    } finally {
      if (pendingClear === pendingTask) pendingClear = null;
      if (sendSeq === pendingTask.seq) clearing = false;
    }
  }

  function mount(footer, node, panel = false) {
    const style = window.getComputedStyle?.(footer);
    const parent = window.getComputedStyle?.(footer.parentNode);
    const absolute = style?.position === 'absolute' || style?.position === 'fixed';
    if (absolute) {
      let dock = footer.querySelector?.('[data-tk-dock]');
      if (!dock) {
        dock = document.createElement('div');
        dock.setAttribute('data-tk-dock', '1');
        dock.style.cssText = 'position:absolute;left:12px;right:12px;bottom:100%;z-index:200;';
        footer.appendChild(dock);
      }
      if (panel) dock.prepend(node);
      else dock.appendChild(node);
      return;
    }
    node.style.cssText += ';position:relative;z-index:200;flex:0 0 auto;min-width:0;margin:4px 12px 0;'
      + (style?.order && style.order !== '0' ? 'order:' + style.order + ';' : '');
    const anchor = panel && element?.isConnected ? element : footer;
    anchor.insertAdjacentElement(parent?.flexDirection === 'column-reverse' ? 'afterend' : 'beforebegin', node);
  }

  const outbox = createOutbox(whatsAppContext, () => state.sendConfig, clearSubmitted, mount);

  function draw() {
    const footer = document.querySelector('#main footer');
    if (!footer?.parentNode) return;
    hide();
    const dark = Boolean(document.body?.classList?.contains('dark'));
    const create = (tag, text, css) => {
      const el = document.createElement(tag);
      el.textContent = text;
      el.style.cssText = css;
      return el;
    };
    const line = 'display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;justify-content:space-between;margin-top:4px;';
    const body = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:120px;overflow-y:auto;cursor:text;font-size:13.5px;line-height:1.5;';
    const idleBorder = dark ? 'rgba(255,255,255,.12)' : 'rgba(11,20,26,.12)';
    const activeBorder = dark ? '#60a5fa' : '#1d4ed8';
    element = create('div', '', 'box-sizing:border-box;padding:8px 16px;'
      + 'border-radius:16px 16px 0 0;font:13.5px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;'
      + (dark
        ? 'background:#202c33;color:#e9edef;border:1px solid ' + idleBorder + ';box-shadow:0 2px 12px rgba(0,0,0,.28)'
        : 'background:#ffffff;color:#111b21;border:1px solid ' + idleBorder + ';box-shadow:0 2px 10px rgba(11,20,26,.08)'));
    element.setAttribute('data-tk-floating-bar', '1');
    const row = create('div', '', line + 'font-size:12px;color:' + (dark ? '#c0ccd4' : '#52626d'));
    const button = (label, onClick) => {
      const btn = create('button', label, 'color:inherit;background:none;border:0;padding:4px 8px;border-radius:6px;cursor:pointer;font:inherit');
      btn.type = 'button';
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', onClick);
      row.appendChild(btn);
    };
    const label = bar.targetLangLabel;
    if (bar.status === 'ready') {
      const text = bar.editedText ?? bar.translatedText;
      const preview = create('div', text, body);
      preview.dir = 'auto';
      preview.tabIndex = 0;
      preview.setAttribute('role', 'button');
      preview.setAttribute('aria-label', '点击修改译文');
      const duration = Number.isFinite(bar.latencyMs) ? ' · ' + (bar.latencyMs / 1000).toFixed(1) + '秒' : '';
      const hintText = label + duration + ' · ' + (bar.editedText !== null ? '已修改' : '点这里可改译文') + ' · 回车发送';
      const hint = create('span', hintText, '');
      const edit = () => {
        bar.editing = true;
        editor = create('textarea', '', body + 'width:100%;box-sizing:border-box;border:0;outline:none;padding:0;margin:0;resize:none;color:inherit;background:transparent;font:inherit');
        editor.rows = 1;
        editor.maxLength = 16000;
        editor.value = text;
        editor.setAttribute('aria-label', '修改译文');
        const fit = () => {
          if (!editor?.style) return;
          editor.style.height = 'auto';
          if (Number.isFinite(editor.scrollHeight) && editor.scrollHeight > 0) {
            editor.style.height = Math.min(editor.scrollHeight, 120) + 'px';
          }
        };
        editor.addEventListener('input', fit);
        editor.addEventListener('blur', e => {
          if (editor !== e.target) return;
          bar.editedText = editor.value.trim() || null;
          draw();
        });
        element.style.borderColor = activeBorder;
        hint.textContent = label + ' · 编辑译文 · 回车直接发送 · Esc 取消';
        preview.replaceWith(editor);
        fit();
        editor.focus();
        editor.setSelectionRange?.(text.length, text.length);
      };
      preview.addEventListener('click', edit);
      preview.addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        edit();
      });
      element.appendChild(preview);
      row.appendChild(hint);
    } else if (tooLong(bar.sourceText)) {
      row.appendChild(create('span', '原文超过 4000 字，请分段翻译', ''));
    } else if (bar.status === 'error') {
      element.appendChild(create('div', bar.error || '翻译失败，请重试', 'color:' + (dark ? '#fca5a5' : '#b91c1c')));
      button('重试', () => {
        state.retryNonce++;
        state.revision++;
        bar.status = 'loading';
        draw();
      });
    } else {
      row.appendChild(create('span', '正在翻译为' + label + '…', ''));
    }
    button('发原文', () => {
      const cur = current();
      bar.bypassedSourceText = cur.sourceText;
      hide();
      cur.box?.focus();
      state.revision++;
    });
    element.appendChild(row);
    mount(footer, element);
  }

  function renderFloatingBar(payload) {
    if (!payload.visible) {
      const cur = current();
      const keepTooLong = state.sendConfig.enabled && cur.peerJid && tooLong(cur.sourceText)
        && hasChinese(cur.sourceText) && cur.sourceText !== bar.bypassedSourceText;
      if (!keepTooLong) hide();
      bar.editedText = null;
      bar.status = 'idle';
      return;
    }
    const cur = current();
    if (!state.sendConfig.enabled || !cur.peerJid || !matches(cur, payload) || !hasChinese(cur.sourceText) || tooLong(cur.sourceText)
      || cur.sourceText === bar.bypassedSourceText || (payload.draftRevision != null && payload.draftRevision !== state.draftRevision)
      || !['loading', 'ready', 'error'].includes(payload.status)) return;
    if (bar.editing || (bar.status === 'ready' && bar.editedText !== null)) return;
    bar.status = payload.status;
    bar.translatedText = payload.translatedText || '';
    bar.targetLangLabel = payload.targetLangLabel || state.sendConfig.targetLangLabel;
    bar.latencyMs = payload.latencyMs;
    bar.error = payload.error;
    draw();
  }

  function onKeyDown(e, clicked = false) {
    // A verified native Return must reach WhatsApp exactly once, outside the translation outbox.
    const native = state.nativeReply;
    if (native && !clicked && e.isTrusted && e.key === 'Enter') {
      state.nativeReply = null;
      if (Date.now() <= native.until) {
        const cur = current();
        if (!matches(native, cur) || !within(cur.box, e.target) || cur.box !== native.box || clearing || e.isComposing) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }
    }
    const editing = bar.editing && editor && e.target === editor && editor.isConnected !== false;
    if (clearing && e.isTrusted === true && (clicked || editing || within(findComposer(), e.target))) {
      if (clicked || e.key === 'Enter') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (pendingClear) return;
      }
      abortClear();
      return;
    }
    if (e.isTrusted !== true || state.sendConfig.enabled !== true) return;
    if (e.isComposing === false && e.keyCode !== 229) state.isComposing = false;
    if (e.isComposing || e.keyCode === 229 || state.isComposing) {
      if (clicked) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      return;
    }
    if (editing && e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      draw();
      findComposer()?.focus();
      return;
    }
    if (!clicked && (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey)) return;
    if (!clicked && !editing && document.querySelector('#main [role="listbox"]')) return;
    const cur = current();
    if ((!clicked && !within(cur.box, e.target) && !(editing && editor === e.target)) || !cur.box
      || !cur.peerJid || !cur.waJid || !cur.sourceText) return;
    if (!hasChinese(cur.sourceText) || bar.bypassedSourceText === cur.sourceText) {
      if (e.repeat || !outbox.submit(cur, cur.sourceText, false, true)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!whatsAppContext().direct(cur.peerJid)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (tooLong(cur.sourceText)) {
      draw();
      return;
    }
    const edited = editing ? editor.value.trim() : bar.editedText;
    if (edited === '') return;
    const text = bar.status === 'ready' && matches(bar, cur) ? edited ?? bar.translatedText : '';
    outbox.submit(cur, text, edited != null);
  }

  function installWatcher({chats, all}) {
    if (state.installed || !chats || !all) return;
    state.installed = true;
    try {
      chats.on?.('change:active', () => {
        reset();
        outbox.clearNotice();
        state.revision++;
        state.syncRevision++;
      });
      all.on?.('add', () => {
        state.revision++;
        state.syncRevision++;
      });
    } catch {
      // A periodic snapshot still runs if the page changes its event API.
    }
    document.addEventListener('compositionstart', e => {
      if (!within(findComposer(), e.target) && e.target !== editor) return;
      abortClear();
      if (bar.status === 'loading') hide();
      state.isComposing = true;
    }, true);
    document.addEventListener('compositionend', () => {
      state.isComposing = false;
      state.revision++;
    }, true);
    document.addEventListener('input', e => {
      if (clearing || (!within(findComposer(), e.target) && e.target !== editor)) return;
      if (e.isComposing === false) state.isComposing = false;
      if (e.target === editor) return;
      lastInput = Date.now();
      outbox.clearNotice();
      current();
      if (e.isComposing) state.isComposing = true;
      state.revision++;
    }, true);
    const events = typeof window.addEventListener === 'function' ? window : document;
    events.addEventListener('keydown', onKeyDown, true);
    events.addEventListener('click', e => {
      if (e.isTrusted && within(findSendButton(), e.target)) onKeyDown(e, true);
    }, true);
  }

  function peekWhatsApp(sendConfig, nativeCommit = false) {
    if (nativeCommit) useNativeCommit = true;
    const context = whatsAppContext();
    const waState = connectionState(context);
    if (sendConfig && typeof sendConfig.enabled === 'boolean') {
      const prev = state.sendConfig;
      if (prev.enabled !== sendConfig.enabled || prev.tone !== sendConfig.tone || prev.targetLang !== sendConfig.targetLang) reset();
      state.sendConfig = {...sendConfig, targetLangLabel: sendConfig.targetLangLabel || '英语'};
      if (prev.enabled !== sendConfig.enabled) outbox.draw();
    }
    if (waState !== 'ready') {
      reset();
      state.lastWaJid = state.lastPeerJid = '';
      state.retranslateQueue.length = 0;
      return {waState, waJid: '', activeChat: null, revision: state.revision, syncRevision: state.syncRevision, composerText: '', isComposing: false,
        bypassed: false, retryNonce: state.retryNonce, retranslateRequests: [], clearRequest: null};
    }
    installWatcher(context);
    const cur = current(context);
    const outgoing = outbox.peek(cur.waJid);
    if (state.sendConfig.enabled && tooLong(cur.sourceText) && hasChinese(cur.sourceText)
      && cur.sourceText !== bar.bypassedSourceText && !element?.isConnected) draw();
    const dark = Boolean(document.body?.classList?.contains('dark'));
    if (dark !== darkMode) {
      darkMode = dark;
      if (element && !bar.editing) draw();
      outbox.draw();
    }
    if (element?.isConnected === false && bar.status !== 'idle') draw();
    let drainedClear = null;
    if (clearRequest) {
      const candidate = clearRequest;
      clearRequest = null;
      if (Date.now() < candidate.expiresAt && pendingClear?.seq === candidate.seq
        && !state.isComposing && state.sendConfig.enabled) {
        drainedClear = {waJid: candidate.waJid, peerJid: candidate.peerJid, sourceText: candidate.sourceText, seq: candidate.seq};
      }
    }
    if (pendingClear && Date.now() >= pendingClear.expiresAt) {
      const expired = pendingClear;
      pendingClear = null;
      clearing = false;
      expired.commit(false);
    }
    return {
      waState, waJid: cur.waJid, activeChat: context.activeChat, revision: state.revision, syncRevision: state.syncRevision, draftRevision: state.draftRevision,
      composerText: tooLong(cur.sourceText) ? '' : cur.sourceText, isComposing: state.isComposing,
      outgoing, inputAge: lastInput ? Math.max(0, Date.now() - lastInput) : 0,
      bypassed: Boolean(cur.sourceText && cur.sourceText === bar.bypassedSourceText),
      retryNonce: state.retryNonce, retranslateRequests: state.retranslateQueue.splice(0),
      clearRequest: drainedClear,
    };
  }
  window[WATCH_KEY] = state;
  return state;
}

const watchInstalled = new WeakSet();
const WATCH_BOOT_SENTINEL = '__tk_watch_boot__';

export async function runWhatsApp(page, action, data) {
  if (page.isDestroyed() || page.isLoadingMainFrame()
    || !allowedWhatsAppRequest({url: page.mainFrame.url, resourceType: 'mainFrame'})) {
    throw new Error('WhatsApp 尚未就绪');
  }
  const argument = JSON.stringify(data);
  const guard = 'location.origin === ' + JSON.stringify(waOrigin);
  let script;
  let fastCall = '';
  if (action === 'probe') {
    script = `const ctx = whatsAppContext();
      return {waState: connectionState(ctx), waJid: ctx.waJid,
        syncRevision: window[Symbol.for('TradeKit.waWatch.v1')]?.syncRevision};`;
  } else if (action === 'openChat') {
    script = 'return (' + openChat + ')(' + argument + ')';
  } else if (action === 'activeChat') {
    script = 'return (' + readWhatsApp + ')(undefined,true)';
  } else if (action === 'read' || action === 'media') {
    script = 'return (' + readWhatsApp + ')(' + argument + ')';
  } else if (action === 'render' || action === 'fill' || action === 'prepareFill' || action === 'verifyFill') {
    const apply = action === 'fill' ? fillActiveComposer
      : action === 'prepareFill' ? prepareFillComposer
      : action === 'verifyFill' ? verifyFillComposer
      : renderBubbleTranslations;
    script = 'const input = ' + argument + ';' +
      'const state = await (' + readWhatsApp + ')(undefined,true);' +
      'if (input.peerJid && (state.waJid !== input.waJid || state.activeChat?.peerJid !== input.peerJid))' +
      'return {ok:false,reason:"当前会话已切换"};' +
      'const result = await (' + apply + ')(...(input.args || []));' +
      'const now = whatsAppContext();' +
      'if (input.peerJid && (now.waJid !== input.waJid || now.activeChat?.peerJid !== input.peerJid))' +
      'return {ok:false,reason:"当前会话已切换"};' +
      (action === 'verifyFill' && data.nativeReply ? `
        const watch = window[Symbol.for('TradeKit.waWatch.v1')];
        if (result.ok && watch) {
          if (watch.isComposing || watch.hasOutgoing()) return {ok:false,reason:"当前有待发内容"};
          watch.nativeReply = {waJid:input.waJid,peerJid:input.peerJid,sourceText:input.args[0].trim(),
            box:findComposer(),until:Date.now()+1000};
        }` : '') + 'return result;';
  } else if (action === 'peek') {
    fastCall = 'const input = ' + argument + '; return w.peek(input?.sendConfig, Boolean(input?.nativeCommit));';
    script = 'const input = ' + argument + '; return watchWhatsApp().peek(input?.sendConfig, Boolean(input?.nativeCommit));';
  } else if (action === 'floatingBar') {
    fastCall = 'return w.renderFloatingBar(' + argument + ');';
    script = 'return watchWhatsApp().renderFloatingBar(' + argument + ');';
  } else if (action === 'outgoingResult' || action === 'hasOutgoing'
    || action === 'prepareClear' || action === 'confirmClear') {
    fastCall = 'return w.' + action + '(' + (argument ?? '') + ');';
    script = 'return watchWhatsApp().' + action + '(' + (argument ?? '') + ');';
  } else {
    throw new Error('操作无效');
  }
  if (fastCall && watchInstalled.has(page.mainFrame)) {
    const fastScript = guard + ' ? (async () => { const w = window[Symbol.for("TradeKit.waWatch.v1")]; if (!w) return '
      + JSON.stringify(WATCH_BOOT_SENTINEL) + '; ' + fastCall + ' })() : null';
    const fastResult = await page.mainFrame.executeJavaScript(fastScript, false);
    if (fastResult !== WATCH_BOOT_SENTINEL) return fastResult;
    watchInstalled.delete(page.mainFrame);
  }
  const helpers = [whatsAppContext, connectionState, findComposer, readComposerText];
  if (action === 'fill') helpers.push(prepareFillComposer);
  if (['peek', 'floatingBar', 'render', 'prepareClear', 'confirmClear', 'outgoingResult', 'hasOutgoing'].includes(action)) {
    helpers.push(createOutbox, watchWhatsApp);
  }
  const result = await page.mainFrame.executeJavaScript(guard + ' ? (async () => {' + helpers.join('\n') + '\n' + script + '})() : null', false);
  if (fastCall && result !== null) watchInstalled.add(page.mainFrame);
  return result;
}
