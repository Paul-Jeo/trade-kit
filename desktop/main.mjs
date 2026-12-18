import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync, renameSync, rm, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  normalizeDesktopBounds, normalizeDesktopPlatform, isSameOriginUrl, normalizeSendTranslateConfig, normalizeWhatsAppZoom,
} from '../src/chat-desktop-bridge.ts';
import {CHAT_TARGET_LANGUAGES, DEFAULT_CHAT_PLATFORM, isMetaKey, isZaloKey} from '../src/chat-types.ts';
import {loadConfig} from './config.mjs';
import {
  guardPage, guardSession, isMetaRememberableUrl, META_DARK_CSS, metaEntryUrl, partitionForSlot,
  registerHandlers, securePreferences, waOrigin, zaloLoginOrigin, zaloOrigin,
} from './boundaries.mjs';
import {LocalQueue, chatClient} from './local-queue.mjs';
import {runWhatsApp} from './wa-adapter.mjs';
import {runZalo} from './zalo-adapter.mjs';
import {runMeta} from './meta-adapter.mjs';

function runPlatform(ctx, action, data) {
  if (ctx.platform === 'meta') return runMeta(ctx.page, action, data);
  if (ctx.platform === 'zalo') return runZalo(ctx.page, action, data);
  return runWhatsApp(ctx.page, action, data);
}

async function findThread(request, accountId, peerJid, cache) {
  for (let offset = 0; ; offset += 200) {
    const {threads, hasMore} = await request('threads?accountId=' + encodeURIComponent(accountId) + '&limit=200&offset=' + offset);
    if (cache) {
      for (const thread of threads) {
        if (thread.waAccountId === accountId && thread.peerJid && thread.id) {
          cache.set(thread.peerJid, {id: thread.id, detectedLang: thread.detectedLang || ''});
        }
      }
    }
    const match = threads.find(t => t.waAccountId === accountId && t.peerJid === peerJid);
    if (match || !hasMore) return match;
  }
}

function incomingMessages(peerJid, snapshot) {
  return snapshot.messages.filter(m => m.peerJid === peerJid && m.dir === 'in'
    && !m.deletedAt && /\p{L}/u.test(m.bodyText) && !/\p{Script=Han}/u.test(m.bodyText)
    && [...m.bodyText].length <= 4000);
}

function bubbleEntry({peerJid, externalMsgId, bodyText}, text) {
  if (isMetaKey(peerJid)) return {externalMsgId, bodyText, text};
  return {dataId: 'false_' + peerJid + '_' + externalMsgId, externalMsgId, text};
}

export function cachedBubbleEntries(queue, peerJid, snapshot) {
  const entries = [];
  for (const msg of incomingMessages(peerJid, snapshot)) {
    const hit = queue.getTranslation(msg);
    if (hit) entries.push(bubbleEntry(msg, hit.translatedText));
  }
  return entries;
}

function cachedDetectedLang(queue, peerJid, snapshot) {
  for (const msg of incomingMessages(peerJid, snapshot).reverse()) {
    const lang = queue.getTranslation(msg)?.sourceLang;
    if (lang) return lang;
  }
  return '';
}

export async function translateActive(request, chat, snapshot, enabled, options = {}) {
  const {threadId, peerJid} = chat;
  const {queue, forceMsgIds = new Set(), concurrency = 4} = options;
  const incoming = new Map();
  const pendingRetries = new Map();
  const entries = [];
  const languages = new Map();
  const candidates = incomingMessages(peerJid, snapshot);
  function add(msg, result) {
    entries.push(bubbleEntry(msg, result.translatedText));
    if (result.sourceLang) languages.set(msg.externalMsgId, result.sourceLang);
  }
  for (const msg of candidates) {
    const hit = queue?.getTranslation(msg);
    if (forceMsgIds.has(msg.externalMsgId)) pendingRetries.set(msg.externalMsgId, hit);
    else if (hit) {
      add(msg, hit);
      continue;
    }
    incoming.set(msg.externalMsgId, msg);
  }
  const work = [];
  if (incoming.size && enabled()) {
    const {messages} = await request('threads/' + encodeURIComponent(threadId) + '/messages?limit=60');
    let remaining = 8;
    for (const msg of messages.reverse()) {
      const local = incoming.get(msg.externalMsgId);
      if (!enabled()) break;
      if (!local || msg.threadId !== threadId || msg.direction !== 'in' || msg.deletedAt || local.bodyText !== msg.bodyText) continue;
      const force = pendingRetries.has(msg.externalMsgId);
      if (msg.translatedLang === 'zh' && msg.translatedText?.trim()) {
        if (!force) {
          queue?.putTranslation(local, msg);
          add(local, msg);
          continue;
        }
        if (!pendingRetries.get(msg.externalMsgId)) pendingRetries.set(msg.externalMsgId, msg);
      }
      if (force || remaining > 0) {
        if (!force) remaining--;
        work.push({local, messageId: msg.id, force});
      }
    }
  }
  let lastTranslateError;
  if (work.length && entries.length && enabled()) options.onUpdate?.([...entries]);
  async function worker() {
    while (work.length && enabled()) {
      const {local, messageId, force} = work.shift();
      try {
        const result = await request('translate', {mode: 'message', messageId, targetLang: 'zh', ...(force ? {force} : {})});
        if (!enabled() || !result.translatedText?.trim()) continue;
        queue?.putTranslation(local, result);
        add(local, result);
        if (force) pendingRetries.delete(local.externalMsgId);
        options.onUpdate?.([...entries]);
      } catch (error) {
        lastTranslateError = error;
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(work.length, Math.max(1, concurrency))}, worker));
  for (const [id, previous] of pendingRetries) {
    if (previous) add(incoming.get(id), previous);
  }
  if (!entries.length && lastTranslateError) throw lastTranslateError;
  if (pendingRetries.size && enabled()) options.onForceFailure?.();
  const latest = candidates.reverse().find(msg => languages.has(msg.externalMsgId));
  if (latest && enabled()) chat.detectedLang = languages.get(latest.externalMsgId);
  return entries;
}

export function resolveDraftTargetLang(config, detectedLang) {
  const lang = config.targetLang === 'follow' ? detectedLang : config.targetLang;
  return lang !== 'zh' && Object.hasOwn(CHAT_TARGET_LANGUAGES, lang) ? lang : 'en';
}

export function resolveDraftDebounceMs() {
  return 200;
}

function draftKey(waJid, peerJid, threadId, targetLang, tone, text) {
  return JSON.stringify([waJid, peerJid, threadId, targetLang, tone, text]);
}

export class DraftTranslateController {
  constructor(request, push) {
    this.request = request;
    this.push = push;
    this.cache = new Map();
    this.retryNonce = 0;
  }

  cancel() {
    clearTimeout(this.timer);
    this.timer = null;
    this.controller?.abort();
    this.controller = null;
    this.active = null;
    this.key = null;
  }

  takePending(job) {
    if (this.active?.key !== draftKey(job.waJid, job.peerJid, job.threadId, job.targetLang, job.tone, job.sourceText)) return;
    const result = this.active.result;
    this.controller = null;
    this.active = null;
    this.key = null;
    return result;
  }

  getCache(key) {
    if (!this.cache.has(key)) return null;
    const translatedText = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, translatedText);
    return translatedText;
  }

  setCache(key, text) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean || clean.length > 16000) return;
    this.cache.delete(key);
    this.cache.set(key, clean);
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value);
  }

  takeCached(job) {
    const translatedText = this.getCache(draftKey(job.waJid, job.peerJid, job.threadId, job.targetLang, job.tone, job.sourceText));
    return translatedText ? {translatedText} : undefined;
  }

  remember(job, translatedText) {
    this.setCache(draftKey(job.waJid, job.peerJid, job.threadId, job.targetLang, job.tone, job.sourceText), translatedText);
  }

  update(peek, config, chat, immediate = false) {
    const {waJid, composerText: text, isComposing, bypassed, retryNonce = 0, draftRevision} = peek;
    const peerJid = peek.activeChat?.peerJid;
    const retry = retryNonce !== this.retryNonce;
    this.retryNonce = retryNonce;
    if (!config.enabled || !waJid || !peerJid || bypassed || !text || !/\p{Script=Han}/u.test(text) || [...text].length > 4000) {
      if (this.key) this.push({visible: false});
      this.cancel();
      return;
    }
    if (isComposing) {
      if (this.controller || this.timer) this.cancel();
      return;
    }
    const targetLang = resolveDraftTargetLang(config, chat?.detectedLang);
    const {tone} = config;
    const cacheKey = draftKey(waJid, peerJid, chat?.threadId, targetLang, tone, text);
    const key = JSON.stringify([peerJid, cacheKey, draftRevision]);
    const urgent = retry || immediate;
    if (key === this.key && !retry && !(urgent && this.timer)) return;
    this.cancel();
    this.key = key;
    const base = {visible: true, waJid, peerJid, sourceText: text, targetLangLabel: CHAT_TARGET_LANGUAGES[targetLang], draftRevision};
    const cachedText = !retry ? this.getCache(cacheKey) : null;
    if (cachedText) {
      this.push({...base, status: 'ready', translatedText: cachedText, latencyMs: 0});
      return;
    }
    const run = async () => {
      this.timer = null;
      const controller = this.controller = new AbortController();
      const {signal} = controller;
      this.push({...base, status: 'loading'});
      const started = Date.now();
      try {
        const pending = this.request('translate', {
          mode: 'draft', text, targetLang, tone, includeBackTranslation: false,
          ...(chat?.threadId ? {threadId: chat.threadId} : {}),
        }, signal);
        this.active = {key: cacheKey, result: pending};
        const result = await pending;
        if (signal.aborted || this.controller !== controller) return;
        const translatedText = result.translatedText?.trim();
        if (!translatedText || translatedText.length > 16000) throw new Error('译文无效');
        this.setCache(cacheKey, translatedText);
        const latencyMs = Number.isFinite(result.latencyMs) ? result.latencyMs : Date.now() - started;
        this.push({...base, status: 'ready', translatedText, latencyMs});
      } catch {
        if (!signal.aborted && this.controller === controller) this.push({...base, status: 'error', error: '翻译失败，请重试'});
      } finally {
        if (this.controller === controller) {
          this.controller = null;
          this.active = null;
        }
      }
    };
    if (urgent) void run();
    else this.timer = setTimeout(run, Math.max(0, resolveDraftDebounceMs() - (peek.inputAge || 0)));
  }
}

export async function syncSnapshot(snapshot, queue, request, readMedia, update, cachedAccount = null) {
  const {waJid} = snapshot;
  const meta = isMetaKey(waJid);
  const label = snapshot.accountName?.trim() || '';
  const displayPhone = meta || isZaloKey(waJid) || waJid.endsWith('@lid') ? '' : waJid.split('@')[0];
  let account = cachedAccount && cachedAccount.waJid === waJid && cachedAccount.status === 'active' && cachedAccount.id
    && (!meta || !label || cachedAccount.label === label)
    ? cachedAccount : null;
  if (!account) {
    try {
      ({account} = await request('accounts/register', {waJid, displayPhone, ...(meta || label ? {label} : {})}));
    } catch (error) {
      if (!error.status || error.status >= 500) {
        queue.enqueue(snapshot);
        await queue.cacheMedia(readMedia);
      }
      throw error;
    }
    if (account.waJid !== waJid) throw new Error('账号不匹配');
    update(account.status);
    if (account.status !== 'active') return;
  }
  queue.enqueue(snapshot);
  await queue.cacheMedia(readMedia);
  await queue.replay(account, request);
  return account;
}

function emptyStatus(slot, slots, platform) {
  return {
    slot, slots, platform, accountName: '', pageId: '', canGoBack: false, canGoForward: false,
    waState: 'loading', waJid: '', accountStatus: 'unregistered',
    pendingQueue: 0, pendingMedia: 0, lastSyncAt: null, lastError: '',
  };
}

export async function start({app, session, BrowserWindow, WebContentsView, ipcMain, dialog}, config = loadConfig()) {
  await app.whenReady();
  const root = app.getPath('userData');
  const prefsFile = join(root, 'ui-prefs.json');
  let waZoom = config.waZoom;
  try {
    waZoom = normalizeWhatsAppZoom(JSON.parse(readFileSync(prefsFile, 'utf8')).waZoom) ?? config.waZoom;
  } catch {
    // Missing or damaged preferences use the startup zoom.
  }
  let sendTranslateConfig = {enabled: config.sendTranslate, targetLang: 'follow', tone: 'standard'};
  const slotFiles = {whatsapp: join(root, 'slots.json'), zalo: join(root, 'zalo-slots.json'), meta: join(root, 'meta-slots.json')};
  const slotsByPlatform = {};
  const activeSlotByPlatform = {};
  const viewsByPlatform = new Map();
  let activePlatform = DEFAULT_CHAT_PLATFORM;
  for (const [platform, file] of Object.entries(slotFiles)) {
    const slots = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : ['primary'];
    slots.forEach(slot => partitionForSlot(slot, platform));
    slotsByPlatform[platform] = slots;
    activeSlotByPlatform[platform] = slots[0];
  }
  const metaUrlFile = join(root, 'meta-last-urls.json');
  const metaUrls = {};
  if (existsSync(metaUrlFile)) {
    try {
      const saved = JSON.parse(readFileSync(metaUrlFile, 'utf8'));
      for (const slot of slotsByPlatform.meta) {
        if (isMetaRememberableUrl(saved?.[slot])) metaUrls[slot] = saved[slot];
      }
    } catch {
      // A damaged history file should not prevent login.
    }
  }
  const tradeKitSession = session.fromPartition('persist:tradekit');
  await guardSession(tradeKitSession, config);
  const win = new BrowserWindow({
    width: 1440, height: 940, autoHideMenuBar: true,
    webPreferences: {...securePreferences, session: tradeKitSession, preload: join(import.meta.dirname, 'preload.cjs')},
  });
  const shell = win.webContents;
  guardPage(shell, config.tradeKitOrigin, () => win.isVisible());
  let current;
  let layout;
  let autoTranslate = config.autoTranslate;

  function broadcast(channel, value) {
    if (!shell.isDestroyed() && isSameOriginUrl(shell.mainFrame.url, config.tradeKitOrigin)) {
      shell.send('tk:' + channel, value);
    }
  }

  function resize() {
    if (!current) return;
    const [width, height] = win.getContentSize();
    const zoom = shell.getZoomFactor();
    const rect = normalizeDesktopBounds(layout?.bounds, {width: Math.floor(width / zoom), height: Math.floor(height / zoom)});
    const wasVisible = current.visible;
    current.visible = Boolean(layout?.visible === true && rect);
    if (!wasVisible && current.visible && current.timer) void tick(current);
    if (current.visible) {
      current.view.setBounds({
        x: Math.floor(rect.x * zoom), y: Math.floor(rect.y * zoom),
        width: Math.floor(rect.width * zoom), height: Math.floor(rect.height * zoom),
      });
    }
    current.view.setVisible(current.visible);
    if (current.platform === 'zalo' && wasVisible !== current.visible) {
      void runPlatform(current, 'backgroundHidden', !current.visible).catch(() => {});
    }
    if (!current.visible && current.page.isFocused()) shell.focus();
  }

  function update(ctx, fields) {
    Object.assign(ctx.status, ctx.queue?.counts(), fields);
    if (ctx === current) broadcast('status', ctx.status);
  }

  function setChat(ctx, chat) {
    ctx.chat = chat ? {platform: ctx.platform, ...chat} : null;
    if (ctx === current) broadcast('activeChat', ctx.chat);
  }

  function applyZoom(page) {
    if (page && !page.isDestroyed()) page.setZoomFactor(waZoom);
  }

  function observeChat(ctx, snapshot) {
    const {activeChat, waJid = ''} = snapshot;
    if (ctx.chat?.waJid === activeChat?.waJid && ctx.chat?.peerJid === activeChat?.peerJid && ctx.owner === waJid) {
      if (ctx.platform === 'meta' && activeChat?.peerName && ctx.chat.peerName !== activeChat.peerName) {
        setChat(ctx, {...ctx.chat, peerName: activeChat.peerName});
      }
      return false;
    }
    if (ctx.owner !== waJid) {
      ctx.drafts.cache.clear();
      ctx.threadsByPeer.clear();
      ctx.account = null;
      ctx.accountVerifiedAt = 0;
    }
    ctx.owner = waJid;
    ctx.drafts.cancel();
    ctx.forceTranslateIds.clear();
    const cached = activeChat && !activeChat.isGroup ? ctx.threadsByPeer.get(activeChat.peerJid) : null;
    setChat(ctx, cached ? {...activeChat, threadId: cached.id, detectedLang: cached.detectedLang} : activeChat ?? null);
    return true;
  }

  async function renderCached(ctx, snapshot) {
    const {activeChat, waJid} = snapshot;
    if (!autoTranslate || !activeChat || activeChat.isGroup || ctx.queue?.waJid !== waJid) return;
    const {peerJid} = activeChat;
    const entries = cachedBubbleEntries(ctx.queue, peerJid, snapshot);
    if (ctx.chat && !ctx.chat.detectedLang && ctx.chat.peerJid === peerJid) {
      const lang = cachedDetectedLang(ctx.queue, peerJid, snapshot);
      if (lang) ctx.chat.detectedLang = lang;
    }
    if (entries.length) await runPlatform(ctx, 'render', {waJid, peerJid, args: [entries]});
  }

  async function poll(ctx, verifyAccount = false) {
    const {platform, status, request, controller, forceTranslateIds: forceMsgIds, chat: requestedChat} = ctx;
    ctx.forceTranslateIds = new Set();
    const snapshot = await runPlatform(ctx, 'read');
    if (current !== ctx || !snapshot) return;
    const {waState, waJid, activeChat} = snapshot;
    if (waState !== 'ready' || status.waState !== 'ready' || waJid !== status.waJid) {
      ctx.queue?.close();
      ctx.queue = null;
      ctx.account = null;
      ctx.accountVerifiedAt = 0;
      ctx.threadsByPeer.clear();
      update(ctx, {
        ...emptyStatus(status.slot, status.slots, platform),
        ...(platform === 'meta' ? {canGoBack: status.canGoBack, canGoForward: status.canGoForward} : {}),
        waState, waJid: waJid || '',
      });
    }
    if (platform === 'meta') {
      update(ctx, {accountName: snapshot.accountName || '', pageId: snapshot.pageId || ''});
    }
    observeChat(ctx, snapshot);
    if (waState !== 'ready') return;
    if (platform !== 'meta' && snapshot.accountName && status.accountName !== snapshot.accountName) {
      update(ctx, {accountName: snapshot.accountName});
    }
    const queueSlot = platform === 'whatsapp' ? status.slot : platform + ':' + status.slot;
    ctx.queue ??= new LocalQueue(root, config.tradeKitOrigin, queueSlot, waJid);
    await renderCached(ctx, snapshot);
    if (current !== ctx || ctx.owner !== waJid) return;
    const reusableAccount = !verifyAccount && !forceMsgIds.size && ctx.account?.waJid === waJid
      && ctx.account.status === 'active' && Date.now() - ctx.accountVerifiedAt < 10000
      ? ctx.account : null;
    const account = await syncSnapshot(snapshot, ctx.queue, request, async source => {
      controller.signal.throwIfAborted();
      const bytes = await runPlatform(ctx, 'media', source);
      return bytes instanceof ArrayBuffer ? Buffer.from(bytes) : null;
    }, accountStatus => {
      const lastError = accountStatus === 'pending' ? '待管理员审批' : accountStatus === 'disabled' ? '账号已停用' : '';
      if (ctx === current && lastError && status.accountStatus !== accountStatus) broadcast('syncNotice', lastError);
      update(ctx, {accountStatus, lastError});
    }, reusableAccount);
    if (current !== ctx || ctx.owner !== waJid || !account) return;
    if (account !== reusableAccount) {
      ctx.account = account;
      ctx.accountVerifiedAt = Date.now();
    }
    update(ctx, {lastSyncAt: new Date().toISOString(), lastError: ''});
    if (!activeChat || activeChat.isGroup) return;
    const active = () => current === ctx && ctx.owner === waJid && ctx.chat?.peerJid === activeChat.peerJid;
    if (!active()) return;
    if (!ctx.chat.threadId) {
      const thread = await findThread(request, account.id, activeChat.peerJid, ctx.threadsByPeer);
      if (!thread || !active()) return;
      setChat(ctx, {...activeChat, threadId: thread.id, detectedLang: thread.detectedLang || ctx.chat.detectedLang});
    }
    if (!autoTranslate) return;
    const enabled = () => autoTranslate && active();
    if (requestedChat?.waJid !== waJid || requestedChat.peerJid !== activeChat.peerJid) forceMsgIds.clear();
    const entries = await translateActive(request, ctx.chat, snapshot, enabled, {
      queue: ctx.queue, forceMsgIds,
      onForceFailure: () => broadcast('syncNotice', '消息重译失败，请稍后重试'),
      onUpdate: partial => {
        if (enabled()) void runPlatform(ctx, 'render', {waJid, peerJid: activeChat.peerJid, args: [partial]}).catch(() => {});
      },
    });
    if (ctx.chat?.threadId && active()) {
      ctx.threadsByPeer.set(activeChat.peerJid, {id: ctx.chat.threadId, detectedLang: ctx.chat.detectedLang || ''});
    }
    if (enabled()) await runPlatform(ctx, 'render', {waJid, peerJid: activeChat.peerJid, args: [entries]});
  }

  async function refresh(verifyAccount = false) {
    const ctx = current;
    if (!ctx || ctx.page.isDestroyed() || ctx.page.isLoadingMainFrame()) return ctx?.status;
    const waited = Boolean(ctx.running);
    if (waited) {
      ctx.refreshPending = true;
      if (verifyAccount) ctx.refreshVerify = true;
    } else {
      ctx.lastPoll = Date.now();
      ctx.refreshPending = false;
      const shouldVerify = verifyAccount || Boolean(ctx.refreshVerify);
      ctx.refreshVerify = false;
      ctx.running = poll(ctx, shouldVerify).catch(error => {
        if (ctx !== current) return;
        if (error.status) {
          ctx.account = null;
          ctx.accountVerifiedAt = 0;
          if (error.status === 404 && ctx.chat?.peerJid) {
            ctx.threadsByPeer.delete(ctx.chat.peerJid);
            delete ctx.chat.threadId;
          }
        }
        if (ctx.status.lastError !== error.message) broadcast('syncNotice', error.message);
        update(ctx, {lastError: error.message, ...(error.status ? {accountStatus: 'unknown'} : {})});
      }).finally(() => {
        ctx.running = null;
        if (current === ctx && ctx.refreshPending) void refresh(Boolean(ctx.refreshVerify));
      });
    }
    await ctx.running;
    if (waited && current === ctx && ctx.running) await ctx.running;
    return current?.status;
  }

  async function clearNativeAndSubmit(ctx, req) {
    const {page} = ctx;
    if (!req || current !== ctx || !ctx.visible || !sendTranslateConfig.enabled
      || ctx.owner !== req.waJid || ctx.chat?.peerJid !== req.peerJid
      || typeof page.selectAll !== 'function') return;
    const prep = await runWhatsApp(page, 'prepareClear', req).catch(() => null);
    if (!prep?.ok || current !== ctx) return;
    if (!prep.alreadyEmpty) {
      page.focus?.();
      page.selectAll();
      if (typeof page.delete === 'function') page.delete();
      else if (typeof page.sendInputEvent === 'function') {
        page.sendInputEvent({type: 'keyDown', keyCode: 'Backspace'});
        page.sendInputEvent({type: 'keyUp', keyCode: 'Backspace'});
      }
    }
    const outcome = await runWhatsApp(page, 'confirmClear', req).catch(() => null);
    if (outcome?.outgoing?.length && current === ctx) {
      for (const job of outcome.outgoing) {
        if (job.waJid === req.waJid) void translateOutgoing(ctx, job);
      }
    }
  }

  async function translateOutgoing(ctx, job) {
    let translatedText = '';
    try {
      if (sendTranslateConfig.enabled && typeof job.sourceText === 'string' && job.sourceText.length <= 16000
        && Object.hasOwn(CHAT_TARGET_LANGUAGES, job.targetLang) && job.targetLang !== 'zh') {
        const cached = ctx.drafts.takeCached(job);
        const result = cached ?? await (ctx.drafts.takePending(job) ?? ctx.request('translate', {
          mode: 'draft', text: job.sourceText, targetLang: job.targetLang, tone: job.tone,
          includeBackTranslation: false, ...(job.threadId ? {threadId: job.threadId} : {}),
        }));
        translatedText = result.translatedText;
        if (!cached) ctx.drafts.remember(job, translatedText);
      }
    } catch {
      // The original stays on the page for an explicit retry.
    }
    if (viewsByPlatform.get(ctx.platform) !== ctx || ctx.page.isDestroyed()) return;
    if (!sendTranslateConfig.enabled || ctx.owner !== job.waJid) translatedText = '';
    await runPlatform(ctx, 'outgoingResult', {id: job.id, translatedText}).catch(() => {});
  }

  async function heartbeat(ctx, immediate = false) {
    const config = sendTranslateConfig;
    const lang = resolveDraftTargetLang(config, ctx.chat?.detectedLang);
    const sendConfig = {...config, targetLangLabel: CHAT_TARGET_LANGUAGES[lang], resolvedLang: lang,
      waJid: ctx.owner, peerJid: ctx.chat?.peerJid, threadId: ctx.chat?.threadId};
    const nativeCommit = typeof ctx.page.selectAll === 'function';
    const peek = await runPlatform(ctx, 'peek', {sendConfig, nativeCommit});
    if (!peek || viewsByPlatform.get(ctx.platform) !== ctx) return;
    for (const job of peek.outgoing || []) {
      if (job.waJid === peek.waJid) void translateOutgoing(ctx, job);
    }
    if (current !== ctx) return;
    const switched = config === sendTranslateConfig && observeChat(ctx, peek);
    let queuedRetry = false;
    for (const item of peek.retranslateRequests) {
      if (!autoTranslate || peek.waJid !== ctx.owner || item.peerJid !== ctx.chat?.peerJid
        || ctx.forceTranslateIds.has(item.externalMsgId)) continue;
      ctx.forceTranslateIds.add(item.externalMsgId);
      queuedRetry = true;
    }
    if (config !== sendTranslateConfig) {
      if (queuedRetry) void refresh();
      return;
    }
    if (ctx.platform === 'whatsapp' && peek.clearRequest && !switched) {
      await clearNativeAndSubmit(ctx, peek.clearRequest);
      return;
    }
    ctx.drafts.update(peek, config, ctx.chat, immediate);
    const elapsed = Date.now() - ctx.lastPoll;
    const syncRev = peek.syncRevision ?? peek.revision;
    if (switched || queuedRetry || elapsed >= 10000 ||
      ((ctx.syncRevision !== syncRev || ctx.waState !== peek.waState) && elapsed >= 100)) {
      ctx.syncRevision = syncRev;
      ctx.waState = peek.waState;
      if (switched && ctx.running && autoTranslate && ctx.queue?.waJid === peek.waJid) {
        const snapshot = await runPlatform(ctx, 'read');
        if (current === ctx && snapshot) await renderCached(ctx, snapshot);
      }
      if (current === ctx) void refresh(elapsed >= 10000);
    }
  }

  function wakeSoon(ctx, ms = 12) {
    if (current !== ctx || ctx.wakeTimer) return;
    ctx.wakeTimer = setTimeout(() => {
      ctx.wakeTimer = null;
      if (current === ctx && !ctx.page.isDestroyed() && !ctx.page.isLoadingMainFrame()) void tick(ctx);
    }, ms);
  }

  async function tick(ctx) {
    if (ctx.ticking) {
      ctx.tickPending = true;
      return;
    }
    clearTimeout(ctx.timer);
    ctx.timer = null;
    ctx.ticking = true;
    ctx.tickPending = false;
    try {
      if (!ctx.page.isLoadingMainFrame()) await heartbeat(ctx);
    } catch {
      if (current === ctx && Date.now() - ctx.lastPoll >= 10000) void refresh(true);
    } finally {
      ctx.ticking = false;
      if (current === ctx) {
        clearTimeout(ctx.timer);
        if (ctx.tickPending) {
          ctx.tickPending = false;
          ctx.timer = setTimeout(() => void tick(ctx), 10);
        } else {
          const shown = win.isVisible() && !win.isMinimized() && ctx.visible;
          const delay = shown ? (win.isFocused() ? 80 : 350) : 1500;
          ctx.timer = setTimeout(() => void tick(ctx), delay);
        }
      }
    }
  }

  function detach(ctx) {
    viewsByPlatform.delete(ctx.platform);
    if (current === ctx) current = null;
    clearTimeout(ctx.timer);
    clearTimeout(ctx.wakeTimer);
    ctx.drafts.cancel();
    ctx.controller.abort();
    for (const child of ctx.childWindows) {
      if (!child.isDestroyed()) child.destroy();
    }
    if (!win.isDestroyed()) win.contentView.removeChildView(ctx.view);
    if (!ctx.page.isDestroyed()) ctx.page.close({waitForBeforeUnload: false});
    if (ctx.running) void ctx.running.finally(() => ctx.queue?.close());
    else ctx.queue?.close();
  }

  async function hasOutgoing(ctx) {
    if (!ctx) return (await Promise.all([...viewsByPlatform.values()].map(hasOutgoing))).some(Boolean);
    if (ctx.page.isDestroyed() || ctx.status.waState === 'error') return false;
    const metaUnready = ctx.platform === 'meta' && !ctx.owner && ['loading', 'login'].includes(ctx.status.waState);
    if (ctx.page.isLoadingMainFrame()) return !metaUnready;
    return runPlatform(ctx, 'hasOutgoing').catch(() => !metaUnready);
  }

  function activate(ctx) {
    const old = current;
    if (old && old !== ctx) {
      clearTimeout(old.timer);
      clearTimeout(old.wakeTimer);
      old.timer = old.wakeTimer = null;
      old.visible = false;
      old.view.setVisible(false);
      old.drafts.cancel();
      if (old.platform === 'zalo') void runPlatform(old, 'backgroundHidden', true).catch(() => {});
    }
    current = ctx;
    activePlatform = ctx.platform;
    resize();
    broadcast('status', ctx.status);
    broadcast('activeChat', ctx.chat);
    return ctx.status;
  }

  async function switchPlatform(raw) {
    const platform = normalizeDesktopPlatform(raw);
    if (!platform) throw new Error('平台无效');
    const target = viewsByPlatform.get(platform);
    if (!target || target.page.isDestroyed()) return switchSlot(activeSlotByPlatform[platform], false, platform);
    if (current !== target) {
      activate(target);
      target.lastPoll = 0;
      void tick(target);
    }
    return target.status;
  }

  async function switchSlot(slot, add = false, platform = activePlatform) {
    const slots = slotsByPlatform[platform];
    if (!add && !slots.includes(slot)) throw new Error('请选择已有账号分区');
    const meta = platform === 'meta';
    const zalo = platform === 'zalo';
    const ses = platform === 'whatsapp'
      ? session.fromPartition(partitionForSlot(slot))
      : session.fromPartition(partitionForSlot(slot, platform));
    await guardSession(ses, {platform});
    const previous = viewsByPlatform.get(platform);
    if (previous && await hasOutgoing(previous)) {
      throw new Error('还有消息待处理，请先完成发送或删除失败记录');
    }
    if (win.isDestroyed()) throw new Error('窗口已关闭');
    if (add) {
      writeFileSync(slotFiles[platform], JSON.stringify([...slots, slot]));
      slots.push(slot);
    }
    if (previous) detach(previous);
    const view = new WebContentsView({webPreferences: {...securePreferences, session: ses}});
    view.setVisible(false);
    const page = view.webContents;
    const controller = new AbortController();
    const ctx = {
      platform, view, page, childWindows: new Set(), controller, chat: null,
      status: emptyStatus(slot, slots, platform),
      request: chatClient(tradeKitSession, config.tradeKitOrigin, controller.signal),
    };
    ctx.forceTranslateIds = new Set();
    ctx.threadsByPeer = new Map();
    ctx.account = null;
    ctx.accountVerifiedAt = 0;
    ctx.lastPoll = 0;
    ctx.drafts = new DraftTranslateController(
      (path, body, signal) => chatClient(tradeKitSession, config.tradeKitOrigin, signal)(path, body),
      payload => {
        if (current === ctx) void runPlatform(ctx, 'floatingBar', payload).catch(() => ctx.drafts.cancel());
      },
    );
    viewsByPlatform.set(platform, ctx);
    activeSlotByPlatform[platform] = slot;
    applyZoom(page);
    guardPage(page, meta ? {platform, session: ses, onChildWindow(child) {
      ctx.childWindows.add(child);
      child.once('closed', () => ctx.childWindows.delete(child));
    }} : zalo ? [zaloOrigin, zaloLoginOrigin] : waOrigin, () => ctx === current && ctx.visible && win.isVisible());
    win.contentView.addChildView(view);
    activate(ctx);
    const failed = () => {
      if (viewsByPlatform.get(platform) !== ctx) return;
      clearTimeout(ctx.timer);
      ctx.drafts.cancel();
      setChat(ctx, null);
      const label = meta ? 'Meta Business' : zalo ? 'Zalo' : 'WhatsApp';
      update(ctx, {waState: 'error', lastError: label + ' 加载失败，请重试'});
    };
    page.on('render-process-gone', failed);
    page.on('dom-ready', () => {
      applyZoom(page);
      if (zalo) void runZalo(page, 'boot').catch(() => {});
      if (meta && viewsByPlatform.get(platform) === ctx) {
        void page.insertCSS?.(META_DARK_CSS, {cssOrigin: 'user'})?.catch(() => {});
        void runMeta(page, 'boot', {sendConfig: sendTranslateConfig}).catch(() => {});
      }
    });
    if (meta) {
      const remember = (_event, url = page.getURL(), isMainFrame = true) => {
        if (viewsByPlatform.get(platform) !== ctx || !isMainFrame) return;
        const history = page.navigationHistory ?? page;
        update(ctx, {canGoBack: !!history.canGoBack?.(), canGoForward: !!history.canGoForward?.()});
        if (isMetaRememberableUrl(url) && metaUrls[slot] !== url) {
          metaUrls[slot] = url;
          try {
            writeFileSync(metaUrlFile, JSON.stringify(metaUrls));
          } catch {
            broadcast('syncNotice', '未能保存上次访问的主页');
          }
        }
      };
      page.on('did-navigate', (event, url) => remember(event, url));
      page.on('did-navigate-in-page', remember);
      page.on('did-finish-load', remember);
    }
    page.on('before-input-event', (_event, input) => {
      if (input?.type === 'keyDown' && input.key === 'Enter' && !input.shift && !input.control && !input.alt && !input.meta) {
        wakeSoon(ctx, 12);
      }
    });
    page.on('did-finish-load', () => {
      if (zalo && !ctx.visible) void runZalo(page, 'backgroundHidden', true).catch(() => {});
      if (current !== ctx) return;
      applyZoom(page);
      ctx.drafts.cancel();
      void refresh(true);
      void tick(ctx);
    });
    void page.loadURL(meta ? metaUrls[slot] ?? metaEntryUrl : zalo ? zaloOrigin : waOrigin).catch(error => {
      if (!meta || error?.code !== 'ERR_ABORTED') failed();
    });
    return ctx.status;
  }

  shell.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) {
      layout = null;
      resize();
    }
  });
  win.on('resize', resize);
  win.on('focus', () => {
    if (current?.visible && current.timer) void tick(current);
  });
  await switchSlot(activeSlotByPlatform[activePlatform]);
  let switching = Promise.resolve();
  function serializeSwitch(action) {
    const next = switching.then(action);
    switching = next.catch(() => {});
    return next;
  }
  registerHandlers(ipcMain, shell, config.tradeKitOrigin, {
    async setWhatsAppLayout(value) {
      const platform = normalizeDesktopPlatform(value?.platform);
      if (platform && platform !== activePlatform) {
        // The first layout can arrive while the new partition is still initializing.
        await switching;
        if (platform !== activePlatform || !current) return;
      }
      layout = value;
      resize();
      broadcast('activeChat', current.chat);
    },
    getStatus: () => current.status,
    refreshSync: () => current.status.waState === 'error' ? serializeSwitch(() => switchSlot(current.status.slot)) : refresh(true),
    switchPlatform: raw => serializeSwitch(() => switchPlatform(raw)),
    switchSlot: slot => serializeSwitch(() => switchSlot(slot)),
    addSlot: () => serializeSwitch(() => switchSlot(randomUUID(), true)),
    navigateHistory(direction) {
      if (direction !== 'back' && direction !== 'forward') throw new Error('导航方向无效');
      if (current?.platform !== 'meta' || current.page.isDestroyed()) return;
      const {page} = current;
      const method = direction === 'back' ? 'goBack' : 'goForward';
      if (page.navigationHistory?.[method]) page.navigationHistory[method]();
      else page[method]?.();
    },
    async fillComposer(input) {
      const ctx = current;
      const {page, chat, visible} = ctx;
      if (!visible || !chat || typeof input?.text !== 'string' || (input.peerJid !== undefined && input.peerJid !== chat.peerJid)) {
        const label = ctx.platform === 'meta' ? 'Meta Business' : ctx.platform === 'zalo' ? 'Zalo' : 'WhatsApp';
        return {ok: false, reason: '请确认当前 ' + label + ' 会话'};
      }
      try {
        if (ctx.platform === 'meta') {
          return await runMeta(page, 'fill', {waJid: chat.waJid, peerJid: chat.peerJid, args: [input.text]});
        }
        if (ctx.platform === 'zalo') {
          return await runZalo(page, 'fill', {waJid: chat.waJid, peerJid: chat.peerJid, args: [input.text]});
        }
        if (typeof page.insertText === 'function') {
          const prepared = await runWhatsApp(page, 'prepareFill', {waJid: chat.waJid, peerJid: chat.peerJid, args: [input.text]});
          if (!prepared?.ok) return prepared || {ok: false, reason: '无法填入，请检查当前会话'};
          page.focus?.();
          await page.insertText(input.text);
          return await runWhatsApp(page, 'verifyFill', {waJid: chat.waJid, peerJid: chat.peerJid});
        }
        return await runWhatsApp(page, 'fill', {waJid: chat.waJid, peerJid: chat.peerJid, args: [input.text]});
      } catch {
        return {ok: false, reason: '无法填入，请检查当前会话'};
      }
    },
    setWhatsAppZoom(input) {
      const zoom = normalizeWhatsAppZoom(input);
      if (zoom === null) throw new Error('缩放比例无效');
      waZoom = zoom;
      for (const ctx of viewsByPlatform.values()) applyZoom(ctx.page);
      const tempFile = prefsFile + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(tempFile, JSON.stringify({waZoom}), {flag: 'wx'});
        renameSync(tempFile, prefsFile);
      } catch {
        rm(tempFile, {force: true}, () => {});
        broadcast('syncNotice', '当前缩放已生效，未能保存到本机');
      }
    },
    async setSendTranslateConfig(input) {
      const next = normalizeSendTranslateConfig(input);
      if (!next) throw new Error('翻译设置无效');
      const changed = next.enabled !== sendTranslateConfig.enabled || next.targetLang !== sendTranslateConfig.targetLang
        || next.tone !== sendTranslateConfig.tone;
      if (changed) {
        sendTranslateConfig = next;
        current?.drafts.cancel();
      }
      if (current?.status.waState === 'ready') await heartbeat(current, changed);
    },
    async setAutoTranslate(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('请检查翻译开关');
      autoTranslate = enabled;
      if (!enabled) {
        await Promise.all([...viewsByPlatform.values()].map(async ctx => {
          ctx.forceTranslateIds.clear();
          if (ctx.status.waState === 'ready') await runPlatform(ctx, 'render', {args: [[], false]});
        }));
      }
      if (enabled) await refresh();
    },
  });
  let checkingClose = false;
  let canClose = false;
  win.on('close', async event => {
    if (canClose) return;
    event.preventDefault();
    if (checkingClose) return;
    checkingClose = true;
    try {
      if (await hasOutgoing()) {
        const choice = await dialog.showMessageBox(win, {
          type: 'warning', buttons: ['返回聊天', '仍然退出'], defaultId: 0, cancelId: 0,
          message: '还有消息待处理', detail: '退出后，未发出的文字和失败记录不会保留。',
        });
        if (choice.response !== 1) return;
      }
      canClose = true;
      if (!win.isDestroyed()) win.close();
    } finally {
      canClose = false;
      checkingClose = false;
    }
  });
  win.once('closed', () => {
    for (const ctx of viewsByPlatform.values()) detach(ctx);
    app.quit();
  });
  await shell.loadURL(config.serverUrl);
}

if (process.versions.electron) {
  const electron = await import('electron');
  if (electron.app.requestSingleInstanceLock()) void start(electron).catch(error => {
    electron.dialog.showErrorBox('Trade Kit 启动失败', error.message);
    electron.app.quit();
  });
  else electron.app.quit();
}
