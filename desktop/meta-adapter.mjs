import {isMetaMainFrameUrl, metaMainHosts, metaOrigin, metaLoginPopupPrefix} from './boundaries.mjs';
import {createMetaOutbox, canDirectSendMeta, metaComposerState} from './meta-outbox.mjs';
import {
  clampMetaListWidthInPage,
  isMetaInboxPage,
  scoreMetaRightSidebar,
  scoreMetaConversationList,
  findMetaLayoutTargets,
  createMetaLayoutController,
} from './meta-layout.mjs';
import {
  metaTranslateKey,
  selectViewportTranslateCandidates,
  createMetaTranslateQueue,
} from './meta-translate-queue.mjs';

function stateForPage() {
  return window[Symbol.for('TradeKit.meta.v1')];
}

export function bootMetaPage(background = false) {
  if (stateForPage()) return;
  const state = window[Symbol.for('TradeKit.meta.v1')] = {
    setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window),
    retranslateQueue: [], names: new Map(), syncRevision: 0, background,
  };
  const original = window.open;
  window.open = function (url, target) {
    const value = String(url || '');
    if (/^_(self|top|parent)$/i.test(String(target || '')) || value.startsWith(metaLoginPopupPrefix)) {
      return original.apply(window, arguments);
    }
    if (!value || document.hidden || state.background) return null;
    try {
      const u = new URL(value, location.href);
      if (u.protocol === 'https:' && !u.username && !u.password && !u.port
        && metaMainHosts.includes(u.hostname) && /(^|\.)(facebook|messenger)\.com$/.test(u.hostname)) {
        window.location.href = u.href;
      }
    } catch {}
    return null;
  };
  if (location.hostname !== 'business.facebook.com') return;
  try {
    if (window.performance?.getEntriesByType('navigation')[0]?.type !== 'reload') {
      window.sessionStorage.removeItem('tk-meta-transport-reload');
    }
  } catch {}
  if (!background) redirectMetaBusinessHome();
  state.wait = ms => new Promise(resolve => state.setTimeout(resolve, ms));
}

function redirectMetaBusinessHome() {
  if (document.hidden || location.hostname !== 'business.facebook.com' || !location.pathname.startsWith('/latest/business_home')) return;
  const query = new URLSearchParams(location.search);
  const id = query.get('business_id');
  if (query.get('nav_ref') === 'bm_home_redirect' && id) {
    location.replace(location.origin + '/latest/inbox/all?' + new URLSearchParams({business_id: id, locale: 'zh_CN'}));
  }
}

function reactProperty(el, prefix) {
  const key = el && Object.keys(el).find(name => name.startsWith(prefix));
  return key ? el[key] : null;
}

export function readCurrentPage() {
  const el = document.querySelectorAll('[data-pagelet="BizKitPresenceSelector"]>div>div')[0];
  const scope = reactProperty(el, '__reactProps')?.children?.props?.value?.currentScope;
  if (!scope?.scope_id || !scope.scope_name) return null;
  return {id: String(scope.scope_id), name: String(scope.scope_name), avatar: String(scope.scope_profile_picture?.uri || '')};
}

export function metaConnectionState({cUser, currentPage}) {
  if (location.hostname !== 'business.facebook.com' || /^\/(business\/loginpage|login)/.test(location.pathname)) return 'login';
  if (!cUser) return document.querySelector('input[type="password"], form[action*="login"], #login_form') ? 'login' : 'loading';
  return currentPage ? 'ready' : 'loading';
}

export function metaContext() {
  const business = location.hostname === 'business.facebook.com';
  const cUser = business && /(?:^|;\s*)c_user=([A-Za-z0-9_-]{1,64})(?:;|$)/.exec(document.cookie)?.[1] || '';
  const currentPage = cUser ? readCurrentPage() : null;
  const waState = metaConnectionState({cUser, currentPage});
  return {waState, waJid: cUser ? 'meta:' + cUser : '', accountName: currentPage?.name || '', pageId: currentPage?.id || ''};
}

export function moduleFinished(name) {
  try { return !!window.require('__debug')?.modulesMap?.[name]?.factoryFinished; } catch { return false; }
}

export function moduleReady(name) {
  if (moduleFinished(name)) return true;
  try {
    const debug = window.require('__debug');
    return !!debug.modulesMap?.[name] && String(debug.debugUnresolvedDependencies([name])).split('\n')[0].endsWith(' is ready');
  } catch { return false; }
}

function i64ToString(value) {
  try { return value == null ? '' : String(window.require('I64').to_string(value)); } catch { return ''; }
}

function i64ToFloat(value) {
  try { return value == null ? 0 : window.require('I64').to_float(value); } catch { return 0; }
}

export function currentPageDb(pageId = readCurrentPage()?.id) {
  if (!pageId || !['LSBizInboxDbSingleton', 'ReQL', 'I64'].every(moduleFinished)) return null;
  try {
    const singleton = window.require('LSBizInboxDbSingleton');
    if (String(singleton.getClientKey() || '') !== pageId) return null;
    const db = singleton.getDB();
    return db?.tables?.threads && db.tables.messages ? {pageId, db} : null;
  } catch { return null; }
}

function threadTitles() {
  const names = new Map();
  let root;
  for (const div of document.querySelectorAll('div')) {
    root = reactProperty(div, '__reactFiber');
    if (root) break;
  }
  if (!root) return names;
  while (root.return) root = root.return;
  const stack = [root.stateNode?.current || root];
  for (let i = 0; stack.length && i < 200000; i++) {
    const f = stack.pop();
    if (f.child) stack.push(f.child);
    if (f.sibling) stack.push(f.sibling);
    const props = f.memoizedProps;
    if (!props || typeof props !== 'object') continue;
    for (const key of Object.keys(props)) {
      let v;
      try { v = props[key]; } catch { continue; }
      if (v?.inboxID && v.threadFBID && typeof v.title === 'string' && v.title) {
        const peer = 'meta:' + v.inboxID + '_' + v.threadFBID;
        if (!names.has(peer)) names.set(peer, v.title);
      }
    }
  }
  return names;
}

export function readActiveChat(ctx = metaContext(), names = stateForPage()?.names) {
  if (ctx.waState !== 'ready') return null;
  const root = document.querySelector('[data-pagelet="BizInboxDetailViewHeaderSectionWrapper"]');
  if (!root) return null;
  const seen = new Set();
  function search(obj, depth) {
    if (!obj || typeof obj !== 'object' || depth > 6 || seen.has(obj)) return;
    seen.add(obj);
    for (const key of Object.keys(obj)) {
      let value;
      try { value = obj[key]; } catch { continue; }
      if (key === 'threadFBID' && value != null && String(value)) {
        return {threadFbid: String(value), pageId: String(obj.pageID ?? '')};
      }
      const match = search(value, depth + 1);
      if (match) return match;
    }
  }
  const stack = [[root, 0]];
  while (stack.length) {
    const [el, depth] = stack.pop();
    const hit = search(reactProperty(el, '__reactProps'), 0);
    if (hit) {
      const q = new URLSearchParams(location.search);
      const pageId = hit.pageId || q.get('asset_id') || q.get('page_id');
      if (!pageId) return null;
      const peerJid = 'meta:' + pageId + '_' + hit.threadFbid;
      const peerName = (names || threadTitles()).get(peerJid) || '';
      return {waJid: ctx.waJid, peerJid, peerPhone: '', peerName, isGroup: false, pageId, threadFbid: hit.threadFbid};
    }
    if (depth < 10) {
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) stack.push([c, depth + 1]);
    }
  }
  return null;
}

function sameChat(expected) {
  const active = readActiveChat();
  return !!active && active.waJid === expected.waJid && active.peerJid === expected.peerJid
    && active.pageId === readCurrentPage()?.id;
}

function queryRows(table, ...keys) {
  const reql = window.require('ReQL');
  const query = reql.fromTableAscending(table);
  return reql.toArrayAsync(keys.length ? query.getKeyRange(...keys) : query);
}

async function firstRow(table, ...keys) {
  if (!table) return null;
  const reql = window.require('ReQL');
  return reql.firstAsync(reql.fromTableAscending(table).getKeyRange(...keys));
}

function imageUrl(att) {
  if (![2, 3].includes(i64ToFloat(att?.attachmentType))) return '';
  try {
    const u = new URL(String(att.previewUrl || att.playableUrl || ''));
    if (u.protocol === 'https:' && !u.username && !u.password && !u.port
      && /(^|\.)(fbcdn\.net|fbsbx\.com|facebook\.com)$/.test(u.hostname)) return u.href;
  } catch {}
  return '';
}

async function readImage(source, ctx, db) {
  const peer = /^meta:([A-Za-z0-9-]+)_([A-Za-z0-9-]+)$/.exec(source.peerJid);
  if (ctx.waJid !== source.waJid || peer?.[1] !== ctx.pageId || !source.externalMsgId) return null;
  const owned = () => {
    const now = metaContext();
    return now.waState === 'ready' && now.waJid === source.waJid && now.pageId === ctx.pageId && currentPageDb(now.pageId)?.db === db;
  };
  const timers = stateForPage();
  const controller = new AbortController();
  let timer;
  try {
    const att = await firstRow(db.tables.attachments, window.require('I64').of_string(peer[2]), source.externalMsgId);
    const url = imageUrl(att);
    if (!url || !owned()) return null;
    timer = timers.setTimeout(() => controller.abort(), 15000);
    const response = await fetch(url, {signal: controller.signal, redirect: 'error'});
    const maxBytes = 50 * 1024 * 1024;
    if (!response.ok || Number(response.headers?.get('content-length')) > maxBytes || !owned()) return null;
    const reader = response.body?.getReader();
    if (!reader) {
      const bytes = await response.arrayBuffer();
      return bytes.byteLength && bytes.byteLength <= maxBytes && owned() ? bytes : null;
    }
    const chunks = [];
    let size = 0;
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) return null;
      chunks.push(value);
    }
    if (!size || !owned()) return null;
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes.buffer;
  } catch { return null; }
  finally {
    controller.abort();
    timers.clearTimeout(timer);
  }
}

async function archiveMessage(m, db, pageId, peerJid) {
  const externalMsgId = String(m.messageId || '');
  const otid = String(m.offlineThreadingId || '');
  const ms = i64ToFloat(m.timestampMs);
  if (m.isAdminMessage === true || !externalMsgId.trim() || externalMsgId.length > 200 || /[\x00-\x1f\x7f-\x9f]/.test(externalMsgId)
    || (otid && (externalMsgId === otid || externalMsgId === 'mid.$' + otid)) || !(ms > 0 && ms <= 8640000000000000)) return;
  const sentAt = new Date(ms).toISOString();
  const message = {peerJid, externalMsgId, sentAt, dir: i64ToString(m.senderId) === pageId ? 'out' : 'in'};
  if (m.isUnsent === true) return {...message, msgType: 'revoked', bodyText: '', deletedAt: sentAt};
  const att = await firstRow(db.tables.attachments, m.threadKey, m.messageId);
  const type = att ? i64ToFloat(att.attachmentType) : m.stickerId != null && !m.text ? 1 : 0;
  const msgType = ['chat', 'sticker', 'image', 'image', 'video', 'audio', 'document', 'document'][type] || 'chat';
  const bodyText = typeof m.text === 'string' ? m.text : '';
  if (imageUrl(att)) {
    return {...message, msgType, bodyText, media: [{filename: String(att.filename || 'image.jpg').slice(0, 256),
      sizeBytes: 0, clientMime: 'image/jpeg', status: 'pending'}]};
  }
  if (!bodyText.trim() && msgType === 'chat') return;
  const placeholder = ['', '[贴纸]', '[图片]', '[图片]', '[视频]', '[语音]', '[文件]', '[附件]'][type];
  return {...message, msgType, bodyText: bodyText || String(att?.filename || placeholder)};
}

export async function readMeta(source) {
  const ctx = metaContext();
  const current = ctx.waState === 'ready' && currentPageDb(ctx.pageId);
  if (source) return current ? readImage(source, ctx, current.db) : null;
  const names = ctx.waState === 'ready' ? threadTitles() : new Map();
  const activeChat = readActiveChat(ctx, names);
  const snapshot = {...ctx, activeChat, threads: [], messages: []};
  const state = stateForPage();
  if (state) state.names = names;
  if (!current) return snapshot;
  const {db, pageId} = current;
  const {threads, messages, contacts, ig_thread_info: instagram} = db.tables;
  const igSet = new Set(instagram ? (await queryRows(instagram)).map(row => i64ToString(row.threadKey)) : []);
  const rows = (await queryRows(threads)).filter(t => t.folderName === 'inbox' && i64ToFloat(t.threadType) === 1
    && i64ToString(t.threadKey) && !igSet.has(i64ToString(t.threadKey)));
  rows.sort((a, b) => i64ToFloat(b.lastActivityTimestampMs) - i64ToFloat(a.lastActivityTimestampMs));
  const active = rows.find(t => activeChat?.pageId === pageId && i64ToString(t.threadKey) === activeChat.threadFbid);
  for (const t of new Set([...(active ? [active] : []), ...rows.slice(0, 60)])) {
    const key = i64ToString(t.threadKey);
    const peerJid = 'meta:' + pageId + '_' + key;
    const contact = await firstRow(contacts, window.require('I64').of_string(key));
    const peerName = String(contact?.name || names.get(peerJid) || '').slice(0, 256);
    names.set(peerJid, peerName);
    if (t === active) activeChat.peerName ||= peerName;
    snapshot.threads.push({peerJid, peerPhone: '', peerName, isGroup: false});
    const recent = await queryRows(messages, t.threadKey);
    recent.sort((a, b) => i64ToFloat(a.timestampMs) - i64ToFloat(b.timestampMs));
    const batch = await Promise.all(recent.slice(t === active ? -60 : -8).map(m => archiveMessage(m, db, pageId, peerJid)));
    snapshot.messages.push(...batch.filter(Boolean));
  }
  const now = metaContext();
  return now.waState === 'ready' && now.waJid === ctx.waJid && now.pageId === pageId && currentPageDb(now.pageId)?.db === db
    ? snapshot : null;
}

function ancestor(box, levels) {
  for (let i = 0; i < levels && box?.parentElement; i++) box = box.parentElement;
  return box;
}

function buttonsNear(box) {
  return Array.from(ancestor(box, 7)?.querySelectorAll('[role="button"]') || []);
}

function buttonName(button) {
  return String(button.getAttribute('aria-label') || button.querySelector('svg title')?.textContent || '').trim();
}

function isMetaCommentBox(box) {
  return !!box?.__lexicalEditor && !metaComposerState(box).props && buttonsNear(box).some(b =>
    /评论|評論|留言|comment|coment|komentar|kommentar|commentaire|bình luận|ความคิดเห็น|комментар|تعليق|yorum|コメント|댓글/i.test(buttonName(b)));
}

export function findMetaComposer() {
  let first;
  for (const el of document.querySelectorAll('[role="textbox"]')) {
    if (!el.__lexicalEditor) continue;
    if (!first) first = el;
    else if (el.contains(document.activeElement) && !first.contains(document.activeElement) && isMetaCommentBox(el)) return el;
  }
  return first;
}

function findMetaSendButton(box) {
  return buttonsNear(box).find(b => /^(发送|傳送|Send|按 Enter 键发送)$/i.test(buttonName(b)));
}

function findMetaSendButtonByPosition(box) {
  if (!readMetaComposerText(box) || !metaComposerState(box).props) return;
  return buttonsNear(box).filter(b => {
    const rect = b.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }).at(-1);
}

export function readMetaComposerText(box = findMetaComposer()) {
  return String(box?.innerText || '').replace(/\r\n?/g, '\n').replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ').trim();
}

export function writeMetaComposer(text, box = findMetaComposer()) {
  const ed = box?.__lexicalEditor;
  if (!ed) return false;
  let written = false;
  const span = document.createElement('span');
  span.addEventListener('click', () => {
    try {
      const st = JSON.parse(JSON.stringify(ed.getEditorState().toJSON()));
      const nodes = [];
      for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
        if (nodes.length) nodes.push({type: 'linebreak', version: 1});
        nodes.push({detail: 0, format: 0, mode: 'normal', style: '', text: line, type: 'text', version: 1});
      }
      const first = st.root?.children?.[0] || {children: [], direction: null, format: '', indent: 0, type: 'paragraph', version: 1};
      st.root.children = [Object.assign(first, {children: nodes})];
      ed.setEditorState(ed.parseEditorState(st));
      written = true;
      const active = document.activeElement;
      if (document.hasFocus() && (box.contains(active) || active?.closest('[data-tk-floating-bar]'))) ed.focus();
    } catch {}
  });
  span.dispatchEvent(new Event('click'));
  return written;
}

async function writeVerified(box, text, matches, original) {
  const target = String(text).replace(/\r\n?/g, '\n').replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ').trim();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!matches() || readMetaComposerText(box) !== original || !writeMetaComposer(text, box)) return false;
    const until = Date.now() + 1000;
    do {
      if (!matches()) return false;
      const value = readMetaComposerText(box);
      if (value === target) return true;
      if (value !== original) return false;
      await stateForPage().wait(16);
    } while (Date.now() < until);
  }
  return false;
}

function verifyFillComposer(expectedText) {
  const box = findMetaComposer();
  return box && readMetaComposerText(box) === expectedText.trim()
    ? {ok: true} : {ok: false, reason: '输入框内容已变化，请核对'};
}

export async function fillMetaComposer(input) {
  const text = input.args?.[0];
  const box = findMetaComposer();
  const matches = () => sameChat(input) && findMetaComposer() === box;
  if (!box || !matches() || typeof text !== 'string' || !text.trim()) return {ok: false, reason: '请确认当前会话和文字'};
  if (readMetaComposerText(box)) return {ok: false, reason: '输入框已有草稿，请先处理'};
  return await writeVerified(box, text, matches, '') ? {ok: true} : {ok: false, reason: '无法填入，请检查当前会话'};
}

export function checkMetaTransport(state, current, {background, observeMs = 250, cooldownMs = 15000} = {}) {
  if (background || document.hidden || !current || !moduleFinished('LSStreamGroupRef')) return;
  const ref = window.require('LSStreamGroupRef').streamGroupRef;
  if (!ref) return;
  const {currentStreamGroupId: groupId, reconnectHandler} = ref;
  const key = 'tk-meta-transport-reload';
  if (state.lastDb && state.lastDb !== current.db) {
    state.transportRepairPending = state.transportBaseline;
    state.transportChangedAt = Date.now();
    try {
      if (window.sessionStorage.getItem(key) !== current.pageId) window.sessionStorage.removeItem(key);
    } catch {}
  }
  state.lastDb = current.db;
  const pending = state.transportRepairPending;
  if (pending && groupId === pending.groupId) {
    if (Date.now() - state.transportChangedAt < observeMs || Date.now() < state.transportCooldownUntil
      || !reconnectHandler || reconnectHandler === pending.reconnectHandler) return;
    if (state.outbox?.hasOutgoing()) return;
    for (const box of document.querySelectorAll('[role="textbox"]')) {
      if (box.__lexicalEditor && (readMetaComposerText(box) || metaComposerState(box).props?.attachments.length)) return;
    }
    try {
      if (window.sessionStorage.getItem(key) !== current.pageId) {
        window.sessionStorage.setItem(key, current.pageId);
        state.transportCooldownUntil = Date.now() + cooldownMs;
        location.reload();
      }
    } catch {}
  }
  state.transportRepairPending = null;
  state.transportBaseline = {groupId, reconnectHandler};
}

function isSelfBubble(el) {
  const css = window.getComputedStyle(el);
  const m = /rgba?\(\d+,\s*\d+,\s*\d+(?:,\s*([\d.]+))?\)/.exec(css.backgroundColor);
  return !!m && Number(m[1] ?? 1) > 0.1 && parseFloat(css.borderRadius) > 4;
}

function isDarkBubble(el) {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(window.getComputedStyle(el).color);
  return m && 0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3] > 0.7 * 255;
}

function rightAligned(el) {
  for (let node = el, i = 0; node && i < 12; node = node.parentElement, i++) {
    const css = window.getComputedStyle(node);
    if (!/flex/.test(css.display)) continue;
    if (css.flexDirection === 'row-reverse') return true;
    if (css.flexDirection === 'column' && ['flex-end', 'flex-start'].includes(css.alignItems)) return css.alignItems === 'flex-end';
  }
  return false;
}

export function readBubbleOriginalText(el, translation) {
  let text = String(el.textContent || '');
  for (const tail of [translation, el.querySelector(':scope > .MessageMeta')]) {
    if (tail?.textContent && el.contains(tail) && text.endsWith(tail.textContent)) text = text.slice(0, -tail.textContent.length);
  }
  return text.trim();
}

export function renderMetaBubbleTranslations(entries, enabled = true, peerJid = readActiveChat()?.peerJid) {
  const root = '[data-pagelet="BizInboxDetailSectionWrapper"]';
  const bubbles = document.querySelectorAll(root + ' div[dir="auto"]');
  let scroll = bubbles[0]?.parentElement;
  while (scroll && !(scroll.scrollHeight > scroll.clientHeight && /auto|scroll/.test(window.getComputedStyle(scroll).overflowY))) {
    scroll = scroll.parentElement;
  }
  const pinned = scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 48;
  const list = Array.isArray(entries) ? entries : [];
  const byId = new Map();
  const byInText = new Map();
  const byOutText = new Map();
  for (const e of list) {
    if (!e) continue;
    if (e.externalMsgId) byId.set(e.externalMsgId, e);
    const body = typeof e.bodyText === 'string' ? e.bodyText.trim() : '';
    if (body) (e.dir === 'out' ? byOutText : byInText).set(body, e);
  }
  const styleFor = darkText => {
    const color = darkText ? '#d1fae5' : '#15803d';
    const line = darkText ? 'rgba(255,255,255,.42)' : 'rgba(11,20,26,.28)';
    return 'display:block;width:100%;box-sizing:border-box;margin-top:5px;padding-top:5px;'
      + 'background-image:repeating-linear-gradient(to right,' + line + ' 0 8px,transparent 8px 14px);'
      + 'background-repeat:no-repeat;background-size:100% 1px;background-position:left top;'
      + 'color:' + color + ';font-size:13px;line-height:1.45;font-weight:400;'
      + 'white-space:pre-wrap;overflow-wrap:anywhere';
  };
  const keep = new Set();
  for (const el of enabled ? bubbles : []) {
    if (el.closest('.tk-inline-tr') || el.closest('[role="textbox"]')) continue;
    const self = isSelfBubble(el);
    let tr = self ? el.lastElementChild : el.nextElementSibling;
    if (!tr?.classList.contains('tk-inline-tr')) tr = null;
    const text = readBubbleOriginalText(el, tr);
    if (!text) continue;
    const darkText = Boolean(isDarkBubble(el));
    const isOutbound = darkText || rightAligned(el);
    const id = el.closest('[data-message-id]')?.getAttribute('data-message-id');
    const entry = id ? byId.get(id) : (isOutbound ? byOutText : byInText).get(text);
    if (!entry?.text) continue;
    const cssText = styleFor(darkText);
    if (!tr) {
      tr = document.createElement('div');
      tr.className = 'tk-inline-tr';
      tr.dir = 'auto';
      tr.style.cssText = cssText;
      const label = document.createElement('span');
      label.className = 'tk-inline-tr-text';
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
        event.stopPropagation();
        if (!event.isTrusted) return;
        const queue = stateForPage().retranslateQueue;
        const {peerJid, externalMsgId} = tr.dataset;
        if (!queue.some(i => i.peerJid === peerJid && i.externalMsgId === externalMsgId)) queue.push({peerJid, externalMsgId});
      });
      tr.appendChild(label);
      tr.appendChild(retry);
      if (self) el.appendChild(tr);
      else el.parentNode.insertBefore(tr, el.nextSibling);
    } else {
      tr.style.cssText = cssText;
    }
    if (tr.firstElementChild.textContent !== entry.text) tr.firstElementChild.textContent = entry.text;
    tr.dataset.peerJid = peerJid || '';
    tr.dataset.externalMsgId = entry.externalMsgId;
    tr.hidden = false;
    keep.add(tr);
    const tq = stateForPage()?.translateQueue;
    if (tq && peerJid) {
      if (entry.externalMsgId) tq.markTranslated(peerJid, entry.externalMsgId);
      tq.markTranslated(peerJid, (isOutbound ? 'out' : 'in') + ':' + text);
    }
  }
  for (const node of document.querySelectorAll(root + ' .tk-inline-tr')) {
    if (!keep.has(node)) node.hidden = true;
  }
  if (pinned) scroll.scrollTop = scroll.scrollHeight;
}

export function findMetaScrollContainer(detail, bubbles = []) {
  let scroll = bubbles[0]?.parentElement || detail;
  while (scroll && !(scroll.scrollHeight > scroll.clientHeight && /auto|scroll/.test(window.getComputedStyle(scroll).overflowY))) {
    scroll = scroll.parentElement;
  }
  return scroll || null;
}

export function scanMetaViewportBubbles(detail, peerJid) {
  const bubbles = detail?.querySelectorAll ? Array.from(detail.querySelectorAll('div[dir="auto"]')) : [];
  const scrollEl = findMetaScrollContainer(detail, bubbles);
  let viewport = null;
  if (scrollEl && typeof scrollEl.getBoundingClientRect === 'function') {
    const r = scrollEl.getBoundingClientRect();
    const top = Number.isFinite(r?.top) ? r.top : NaN;
    const bottom = Number.isFinite(r?.bottom) ? r.bottom : (Number.isFinite(top) && Number.isFinite(r?.height) ? top + r.height : NaN);
    if (Number.isFinite(top) && Number.isFinite(bottom) && bottom > top) viewport = {top, bottom};
  }
  if (!viewport && detail && typeof detail.getBoundingClientRect === 'function') {
    const r = detail.getBoundingClientRect();
    const top = Number.isFinite(r?.top) ? r.top : NaN;
    const bottom = Number.isFinite(r?.bottom) ? r.bottom : (Number.isFinite(top) && Number.isFinite(r?.height) ? top + r.height : NaN);
    if (Number.isFinite(top) && Number.isFinite(bottom) && bottom > top) viewport = {top, bottom};
  }
  const items = [];
  for (let i = 0; i < bubbles.length; i++) {
    const el = bubbles[i];
    if (el.closest?.('.tk-inline-tr') || el.closest?.('[role="textbox"]')) continue;
    const self = isSelfBubble(el);
    let tr = self ? el.lastElementChild : el.nextElementSibling;
    if (!tr?.classList?.contains('tk-inline-tr')) tr = null;
    const bodyText = readBubbleOriginalText(el, tr);
    if (!bodyText) continue;
    const darkText = Boolean(isDarkBubble(el));
    const dir = (darkText || rightAligned(el)) ? 'out' : 'in';
    const externalMsgId = el.closest?.('[data-message-id]')?.getAttribute?.('data-message-id') || '';
    const key = externalMsgId || (dir + ':' + bodyText);
    const translated = Boolean(tr && !tr.hidden && tr.firstElementChild?.textContent?.trim());
    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const top = Number.isFinite(rect?.top) ? rect.top : NaN;
    const bottom = Number.isFinite(rect?.bottom) ? rect.bottom : (Number.isFinite(top) && Number.isFinite(rect?.height) ? top + rect.height : NaN);
    items.push({key, externalMsgId, threadKey: peerJid || '', dir, bodyText, translated, top, bottom, orderIndex: i});
  }
  return {scrollEl, viewport, items};
}

export function ensureMetaTranslateQueue(state) {
  if (!state.translateQueue) {
    state.translateQueue = createMetaTranslateQueue({
      setTimeout: state.setTimeout,
      clearTimeout: state.clearTimeout,
      executor: async () => {
        state.syncRevision++;
        return {ok: true};
      },
    });
  }
  return state.translateQueue;
}

export function syncMetaViewportTranslation(state, peerJid, options = {}) {
  const fromScroll = Boolean(options?.fromScroll);
  const queue = ensureMetaTranslateQueue(state);
  const nextPeer = String(peerJid || '');
  if (nextPeer !== state.activeTranslatePeer) {
    state.activeTranslatePeer = nextPeer;
    queue.switchThread(nextPeer);
  }
  if (!nextPeer) {
    if (state.translateScrollEl && state.translateScrollHandler) {
      state.translateScrollEl.removeEventListener?.('scroll', state.translateScrollHandler);
      state.translateScrollEl = null;
      state.translateScrollHandler = null;
    }
    return {liveCount: 0, historyCount: 0};
  }
  const detail = document.querySelector?.('[data-pagelet="BizInboxDetailSectionWrapper"]');
  if (!detail) return {liveCount: 0, historyCount: 0};
  const {scrollEl, viewport, items} = scanMetaViewportBubbles(detail, nextPeer);
  if (scrollEl !== state.translateScrollEl) {
    if (state.translateScrollEl && state.translateScrollHandler) {
      state.translateScrollEl.removeEventListener?.('scroll', state.translateScrollHandler);
    }
    state.translateScrollEl = scrollEl || null;
    state.translateScrollHandler = null;
    if (scrollEl && typeof scrollEl.addEventListener === 'function') {
      state.translateScrollHandler = () => {
        queue.scheduleScrollRescan(() => {
          const activePeer = readActiveChat()?.peerJid || '';
          if (activePeer) syncMetaViewportTranslation(state, activePeer, {fromScroll: true});
        });
      };
      scrollEl.addEventListener('scroll', state.translateScrollHandler, {passive: true});
    }
  }
  for (const item of items) {
    if (item.translated) queue.markTranslated(nextPeer, item.key);
  }
  const scrollable = Boolean(scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight);
  const nearBottom = !scrollable || (scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= 160);
  if (!queue.isThreadHydrated(nextPeer) || fromScroll || !nearBottom) {
    const res = queue.enqueueViewportBatch(nextPeer, items, viewport, {priority: 'history'});
    return {liveCount: 0, historyCount: res.enqueued.length};
  }
  let liveCount = 0;
  const historyCandidates = [];
  for (const item of items) {
    if (item.translated) continue;
    const priority = queue.classifyPriority(nextPeer, item.key);
    if (priority === 'live') {
      const res = queue.enqueue({...item, threadKey: nextPeer, priority: 'live'});
      if (res.enqueued) liveCount++;
    } else {
      historyCandidates.push(item);
    }
  }
  const historyRes = queue.enqueueViewportBatch(nextPeer, historyCandidates, viewport, {
    priority: 'history',
    markSeenHistory: false,
  });
  return {liveCount, historyCount: historyRes.enqueued.length};
}

function openSuggestions(box) {
  for (const attr of ['aria-controls', 'aria-activedescendant']) {
    const id = box.getAttribute(attr);
    const node = id && document.getElementById(id);
    if (!node || node.hidden || node.getAttribute('aria-hidden') === 'true'
      || (attr === 'aria-controls' && node.getAttribute('role') !== 'listbox' && !node.querySelector('[role="listbox"]'))) continue;
    const css = window.getComputedStyle(node);
    if (css.display !== 'none' && css.visibility !== 'hidden' && node.getClientRects().length) return true;
  }
  return false;
}

function positionPreview(state, box) {
  if (!state.bar || !box) return;
  const rect = ancestor(box, 5).getBoundingClientRect();
  Object.assign(state.bar.style, {left: rect.left + 'px', width: rect.width + 'px', bottom: window.innerHeight - rect.top + 6 + 'px'});
}

function dismissPreview(state) {
  state.bar?.remove();
  state.bar = state.preview = state.edit = null;
}

function renderPreview(state, payload) {
  if (!payload.visible) return dismissPreview(state);
  const box = findMetaComposer();
  if (!box || !sameChat(payload) || readMetaComposerText(box) !== payload.sourceText
    || payload.draftRevision !== state.draftRevision || !state.config.enabled || state.bypassed || state.edit) return;
  dismissPreview(state);
  const bar = state.bar = document.createElement('div');
  state.preview = payload;
  bar.setAttribute('data-tk-floating-bar', '1');
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  bar.style.cssText = 'position:fixed;z-index:2147483646;box-sizing:border-box;padding:10px 14px;border:1px solid #1d4ed8;'
    + 'border-radius:10px;display:flex;gap:10px;align-items:center;font-size:14px;line-height:1.5;'
    + (dark ? 'background:#202c33;color:#fff' : 'background:#ffffff;color:#202c33');
  const button = (label, action) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'cursor:pointer;color:inherit;border:0;background:none;white-space:nowrap';
    b.addEventListener('click', event => {
      if (event.isTrusted && state.preview === payload && sameChat(payload)) action();
    });
    bar.appendChild(b);
    return b;
  };
  const label = document.createElement('span');
  label.textContent = payload.targetLangLabel;
  bar.appendChild(label);
  const text = button(payload.status === 'ready' ? payload.translatedText : payload.status === 'error' ? '翻译失败' : '翻译中…', () => {
    if (payload.status !== 'ready' || state.edit) return;
    const edit = state.edit = document.createElement('textarea');
    edit.value = text.textContent;
    edit.style.cssText = 'flex:1;min-width:0;background:inherit;color:inherit;border:1px solid #1d4ed8';
    text.hidden = true;
    bar.insertBefore(edit, text);
    const finish = save => {
      if (state.edit !== edit) return;
      if (save && edit.value.trim()) text.textContent = payload.translatedText = edit.value.trim();
      state.edit = null;
      edit.remove();
      text.hidden = false;
    };
    edit.addEventListener('blur', () => finish(true));
    edit.addEventListener('keydown', event => {
      if (!event.isTrusted || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!edit.value.trim()) return;
        finish(true);
        if (sameChat(payload) && findMetaComposer() === box && readMetaComposerText(box) === payload.sourceText) state.submit(box);
      }
    });
    edit.focus();
  });
  text.style.cssText += ';flex:1;white-space:pre-wrap;overflow-wrap:anywhere;text-align:left;max-height:140px;overflow:auto';
  if (payload.status === 'error') button('重试', () => { state.retryNonce++; });
  button('发原文', () => {
    state.bypassed = true;
    dismissPreview(state);
    box.focus();
  });
  document.body.appendChild(bar);
  positionPreview(state, box);
}

export function installMetaWatcher(state) {
  if (state.outbox) return;
  state.draftRevision = state.retryNonce = 0;
  state.config ??= {enabled: false};
  state.outbox = createMetaOutbox(state, {metaContext, readActiveChat, currentPageDb, moduleReady, firstRow, queryRows, i64ToString,
    i64ToFloat, sameChat, findMetaComposer, readMetaComposerText, writeMetaComposer, writeVerified,
    isMetaCommentBox, findMetaSendButton, findMetaSendButtonByPosition});
  function observeDraft(box, chat) {
    const text = readMetaComposerText(box);
    const key = JSON.stringify([chat?.waJid, chat?.peerJid, text]);
    if (state.key !== key || state.box !== box) {
      state.key = key;
      state.box = box;
      state.draftRevision++;
      state.lastInput = Date.now();
      state.bypassed = false;
      dismissPreview(state);
    }
    return text;
  }
  state.observeDraft = observeDraft;
  state.submit = (box, event) => {
    const ctx = metaContext();
    const active = readActiveChat(ctx);
    const chat = active || {waJid: ctx.waJid, pageId: ctx.pageId, peerJid: ''};
    const source = observeDraft(box, chat);
    const translate = state.config.enabled && !state.bypassed && /\p{Script=Han}/u.test(source);
    const pending = state.outbox.pending(chat);
    if (!source || (!translate && !pending)) return false;
    event?.preventDefault();
    event?.stopImmediatePropagation();
    if (pending?.some(job => !job.direct && job.box === box)) return true;
    const identified = active ? sameChat(active)
      : ctx.waState === 'ready' && (isMetaCommentBox(box) || !!metaComposerState(box).props);
    if (!identified || state.composing || (translate && [...source].length > 4000)) {
      const note = document.createElement('div');
      note.setAttribute('data-tk-outbox', '1');
      note.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;background:#fff;color:#202c33;padding:12px';
      note.textContent = '未发送，请确认会话、输入状态和消息长度';
      document.body.appendChild(note);
      state.setTimeout(() => note.remove(), 3500);
      return true;
    }
    const ready = state.preview?.status === 'ready'
      && state.preview.sourceText === source
      && state.preview.waJid === chat.waJid
      && state.preview.peerJid === chat.peerJid
      && state.preview.translatedText;
    state.outbox.submit(chat, box, source, translate, translate ? ready || '' : source);
    observeDraft(box, chat);
    dismissPreview(state);
    state.bypassed = false;
    return true;
  };
  let interceptedBurst = false;
  function shouldInterceptSend(box) {
    const ctx = metaContext();
    const active = readActiveChat(ctx);
    const chat = active || {waJid: ctx.waJid, pageId: ctx.pageId, peerJid: ''};
    const source = readMetaComposerText(box);
    if (!source) return false;
    const translate = state.config.enabled && !state.bypassed && /\p{Script=Han}/u.test(source);
    return translate || Boolean(state.outbox.pending(chat));
  }
  function gate(event) {
    if (!event.isTrusted) return;
    const targetEl = event.target?.closest ? event.target : event.target?.parentElement;
    if (targetEl?.closest?.('[data-tk-floating-bar], [data-tk-outbox]')) return;
    const key = event.type === 'keydown';
    if (key && (event.isComposing || event.keyCode === 229 || !['Enter', ' '].includes(event.key))) return;
    if (!key && event.type !== 'pointerdown') {
      if (!(event.detail >= 2)) {
        if (event.type === 'mousedown') interceptedBurst = false;
      } else if (interceptedBurst) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }
    const box = findMetaComposer();
    if (!box) return;
    if (key && event.target && box.contains(event.target)) {
      if (event.key !== 'Enter' || event.shiftKey || openSuggestions(box)) return;
      state.composing = false;
      state.submit(box, event);
      return;
    }
    const button = targetEl?.closest?.('[role="button"]');
    if (!button || !shouldInterceptSend(box)) return;
    if (button !== (findMetaSendButton(box) || findMetaSendButtonByPosition(box))) return;
    if (event.type === 'click' || key) {
      if (state.submit(box, event)) interceptedBurst = true;
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  for (const type of ['keydown', 'pointerdown', 'mousedown', 'mouseup', 'click']) document.addEventListener(type, gate, true);
  for (const type of ['compositionstart', 'compositionend', 'input']) {
    document.addEventListener(type, event => {
      const box = findMetaComposer();
      if (!box?.contains(event.target)) return;
      state.composing = type === 'compositionstart' || !!event.isComposing;
      observeDraft(box, readActiveChat());
    }, true);
  }
}

function peekMeta(state, options) {
  redirectMetaBusinessHome();
  const ctx = metaContext();
  const activeChat = readActiveChat(ctx);
  const box = ctx.waState === 'ready' ? findMetaComposer() : undefined;
  const composerText = state.observeDraft?.(box, activeChat || {waJid: ctx.waJid, peerJid: ''}) || '';
  positionPreview(state, box);
  const current = ctx.waState === 'ready' && currentPageDb(ctx.pageId);
  checkMetaTransport(state, current, options);
  if (state.pageId !== ctx.pageId || state.accountName !== ctx.accountName || state.db !== current?.db) {
    state.syncRevision++;
    Object.assign(state, {pageId: ctx.pageId, accountName: ctx.accountName, db: current?.db});
  }
  const detail = document.querySelector('[data-pagelet="BizInboxDetailSectionWrapper"]');
  if (detail !== state.detail && typeof MutationObserver !== 'undefined') {
    state.observer?.disconnect();
    state.detail = detail;
    if (detail) {
      state.observer = new MutationObserver(records => {
        if (!records.some(r => !r.target.parentElement?.closest('[role="textbox"], .tk-inline-tr')
          && !r.target.closest?.('[role="textbox"], .tk-inline-tr')
          && !r.addedNodes[0]?.classList?.contains('tk-inline-tr'))) return;
        const peer = readActiveChat()?.peerJid || '';
        if (peer) syncMetaViewportTranslation(state, peer);
        else state.syncRevision++;
      });
      state.observer.observe(detail, {childList: true, subtree: true, characterData: true});
    }
  }
  if (ctx.waState === 'ready') syncMetaViewportTranslation(state, activeChat?.peerJid || '');
  return {...ctx, activeChat, composerText, isComposing: !!state.composing, bypassed: !!state.bypassed,
    draftRevision: state.draftRevision, inputAge: Date.now() - (state.lastInput || Date.now()), retryNonce: state.retryNonce,
    syncRevision: state.syncRevision, outgoing: state.outbox?.peek(ctx.waJid) || [], retranslateRequests: state.retranslateQueue.splice(0),
    metaLayoutUpdate: state.layout?.takePendingUpdate?.() ?? null};
}

function runAction(action, data) {
  const state = stateForPage();
  if (action === 'peek' || action === 'boot') state.background = !!data?.background;
  if (data?.sendConfig) {
    const {enabled, targetLang, tone} = data.sendConfig;
    if (state.config && (enabled !== state.config.enabled || targetLang !== state.config.targetLang || tone !== state.config.tone)) {
      dismissPreview(state);
      state.draftRevision++;
    }
    state.config = data.sendConfig;
  }
  if (location.hostname === 'business.facebook.com') {
    installMetaWatcher(state);
    if (!state.layout) state.layout = createMetaLayoutController();
    if (data?.metaLayout) state.layout.setPrefs(data.metaLayout, {authoritative: action === 'boot'});
  }
  switch (action) {
    case 'boot':
      state.layout?.sync(true);
      return metaContext();
    case 'peek':
      state.layout?.sync(false);
      return peekMeta(state, data);
    case 'setMetaLayout':
      return state.layout ? state.layout.setPrefs(data, {authoritative: true}) : null;
    case 'read': return readMeta();
    case 'media': return readMeta(data);
    case 'verifyFill':
      if (!sameChat(data)) return {ok: false, reason: '当前会话已切换'};
      return verifyFillComposer(...data.args);
    case 'fill': return fillMetaComposer(data);
    case 'render':
      if (data.peerJid && !sameChat(data)) return {ok: false, reason: '当前会话已切换'};
      return renderMetaBubbleTranslations(...data.args);
    case 'floatingBar': return renderPreview(state, data);
    case 'outgoingResult': return state.outbox?.result(data);
    case 'hasOutgoing': return state.outbox?.hasOutgoing() || false;
    case 'translateQueueStats': return state.translateQueue?.getStats() ?? null;
    case 'translateRateLimited':
      ensureMetaTranslateQueue(state).notifyRateLimited(data || {});
      return state.translateQueue.getStats();
    default: throw new Error('操作无效');
  }
}

const watchInstalled = new WeakSet();
const helpers = [stateForPage, redirectMetaBusinessHome, bootMetaPage, reactProperty, readCurrentPage, metaConnectionState, metaContext, moduleFinished,
  moduleReady, i64ToString, i64ToFloat, currentPageDb, threadTitles, readActiveChat, sameChat, queryRows, firstRow, imageUrl,
  readImage, archiveMessage, readMeta, ancestor, buttonsNear, buttonName, isMetaCommentBox, findMetaComposer, findMetaSendButton,
  findMetaSendButtonByPosition, readMetaComposerText, writeMetaComposer, writeVerified, verifyFillComposer, fillMetaComposer, checkMetaTransport,
  isSelfBubble, isDarkBubble, rightAligned, readBubbleOriginalText, renderMetaBubbleTranslations,
  findMetaScrollContainer, scanMetaViewportBubbles, ensureMetaTranslateQueue, syncMetaViewportTranslation,
  metaTranslateKey, selectViewportTranslateCandidates, createMetaTranslateQueue, metaComposerState,
  canDirectSendMeta, createMetaOutbox, clampMetaListWidthInPage, isMetaInboxPage, scoreMetaRightSidebar,
  scoreMetaConversationList, findMetaLayoutTargets, createMetaLayoutController, openSuggestions, positionPreview, dismissPreview,
  renderPreview, installMetaWatcher, peekMeta, runAction].join('\n');

export async function runMeta(page, action, data) {
  const frame = page.mainFrame;
  if (page.isDestroyed() || !isMetaMainFrameUrl(frame.url)) throw new Error('Meta Business 尚未就绪');
  const origin = new URL(frame.url).origin;
  if (action === 'probe' || (action === 'peek' && data?.background)) {
    const probe = [stateForPage, reactProperty, readCurrentPage, metaConnectionState, metaContext].join('\n');
    return frame.executeJavaScript('location.origin === ' + JSON.stringify(origin) + ' ? (() => {' + probe
      + '\nconst {waState, waJid, pageId} = metaContext(); return {waState, waJid, pageId, syncRevision: stateForPage()?.syncRevision};})() : null', false);
  }
  if (origin !== metaOrigin && !['boot', 'read', 'peek', 'hasOutgoing'].includes(action)) throw new Error('请先登录 Meta Business');
  const guard = 'location.origin === ' + JSON.stringify(origin);
  const args = '(' + JSON.stringify(action) + ',' + JSON.stringify(data) + ')';
  if (watchInstalled.has(frame)) {
    const fast = 'const w = window[Symbol.for("TradeKit.meta.v1")]; return w?.run ? w.run' + args + ' : "__tk_meta_boot__";';
    const result = await frame.executeJavaScript(guard + ' ? (() => {' + fast + '})() : null', false);
    if (result !== '__tk_meta_boot__') return result;
  }
  const boot = 'const metaLoginPopupPrefix = ' + JSON.stringify(metaLoginPopupPrefix)
    + ', metaMainHosts = ' + JSON.stringify(metaMainHosts) + ';\n' + helpers
    + '\nbootMetaPage(' + Boolean(data?.background || action !== 'boot' && action !== 'peek') + '); stateForPage().run = runAction; return runAction' + args;
  const result = await frame.executeJavaScript(guard + ' ? (() => {' + boot + '})() : null', false);
  watchInstalled.add(frame);
  return result;
}
