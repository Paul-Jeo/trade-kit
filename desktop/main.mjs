import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync, renameSync, rm, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  normalizeDesktopBounds, isSameOriginUrl, normalizeSendTranslateConfig, normalizeWhatsAppZoom,
} from '../src/chat-desktop-bridge.ts';
import {CHAT_TARGET_LANGUAGES} from '../src/chat-types.ts';
import {loadConfig} from './config.mjs';
import {guardPage, guardSession, partitionForSlot, registerHandlers, securePreferences, waOrigin} from './boundaries.mjs';
import {LocalQueue, chatClient} from './local-queue.mjs';
import {runWhatsApp} from './wa-adapter.mjs';

async function findThread(request, accountId, peerJid) {
  for (let offset = 0; ; offset += 200) {
    const {threads, hasMore} = await request('threads?accountId=' + encodeURIComponent(accountId) + '&limit=200&offset=' + offset);
    const match = threads.find(t => t.waAccountId === accountId && t.peerJid === peerJid);
    if (match || !hasMore) return match;
  }
}

function incomingMessages(peerJid, snapshot) {
  return snapshot.messages.filter(m => m.peerJid === peerJid && m.dir === 'in'
    && !m.deletedAt && /\p{L}/u.test(m.bodyText) && !/\p{Script=Han}/u.test(m.bodyText)
    && [...m.bodyText].length <= 4000);
}

function bubbleEntry({peerJid, externalMsgId}, text) {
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
  async function worker() {
    while (work.length && enabled()) {
      const {local, messageId, force} = work.shift();
      try {
        const result = await request('translate', {mode: 'message', messageId, targetLang: 'zh', ...(force ? {force} : {})});
        if (!enabled() || !result.translatedText?.trim()) continue;
        queue?.putTranslation(local, result);
        add(local, result);
        if (force) pendingRetries.delete(local.externalMsgId);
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

export function resolveDraftDebounceMs(text) {
  return /[。？！?!]\s*$/u.test(String(text ?? '')) ? 450 : 850;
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
    this.key = null;
  }

  update(peek, config, chat, immediate = false) {
    const {waJid, composerText: text, isComposing, bypassed, urgentSend, retryNonce = 0, draftRevision} = peek;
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
    const cacheKey = JSON.stringify([waJid, targetLang, tone, text]);
    const key = JSON.stringify([peerJid, cacheKey, draftRevision]);
    const urgent = urgentSend || retry || immediate;
    if (key === this.key && !retry && !(urgent && this.timer)) return;
    this.cancel();
    this.key = key;
    const base = {visible: true, waJid, peerJid, sourceText: text, targetLangLabel: CHAT_TARGET_LANGUAGES[targetLang], draftRevision};
    if (!retry && this.cache.has(cacheKey)) {
      const translatedText = this.cache.get(cacheKey);
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, translatedText);
      this.push({...base, status: 'ready', translatedText, latencyMs: 0});
      return;
    }
    const run = async () => {
      this.timer = null;
      const controller = this.controller = new AbortController();
      const {signal} = controller;
      this.push({...base, status: 'loading'});
      const started = Date.now();
      try {
        const result = await this.request('translate', {
          mode: 'draft', text, targetLang, tone, includeBackTranslation: false,
          ...(chat?.threadId ? {threadId: chat.threadId} : {}),
        }, signal);
        if (signal.aborted) return;
        const translatedText = result.translatedText?.trim();
        if (!translatedText || translatedText.length > 16000) throw new Error('译文无效');
        this.cache.delete(cacheKey);
        this.cache.set(cacheKey, translatedText);
        if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value);
        const latencyMs = Number.isFinite(result.latencyMs) ? result.latencyMs : Date.now() - started;
        this.push({...base, status: 'ready', translatedText, latencyMs});
      } catch {
        if (!signal.aborted) this.push({...base, status: 'error', error: '翻译失败，请重试'});
      } finally {
        if (!signal.aborted) this.controller = null;
      }
    };
    if (urgent) void run();
    else this.timer = setTimeout(run, resolveDraftDebounceMs(text));
  }
}

export async function syncSnapshot(snapshot, queue, request, readMedia, update) {
  const {waJid} = snapshot;
  const displayPhone = waJid.endsWith('@lid') ? '' : waJid.split('@')[0];
  let account;
  try {
    ({account} = await request('accounts/register', {waJid, displayPhone}));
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
  queue.enqueue(snapshot);
  await queue.cacheMedia(readMedia);
  await queue.replay(account, request);
  return account;
}

function emptyStatus(slot, slots) {
  return {
    slot, slots, waState: 'loading', waJid: '', accountStatus: 'unregistered',
    pendingQueue: 0, pendingMedia: 0, lastSyncAt: null, lastError: '',
  };
}

export async function start({app, session, BrowserWindow, WebContentsView, ipcMain}, config = loadConfig()) {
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
  const slotFile = join(root, 'slots.json');
  const slots = existsSync(slotFile) ? JSON.parse(readFileSync(slotFile, 'utf8')) : ['primary'];
  slots.forEach(partitionForSlot);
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
    if (!current.visible && current.page.isFocused()) shell.focus();
  }

  function update(ctx, fields) {
    if (ctx !== current) return;
    Object.assign(ctx.status, ctx.queue?.counts(), fields);
    broadcast('status', ctx.status);
  }

  function setChat(ctx, chat) {
    if (ctx !== current) return;
    ctx.chat = chat;
    broadcast('activeChat', chat);
  }

  function applyZoom(page) {
    if (page && !page.isDestroyed()) page.setZoomFactor(waZoom);
  }

  function observeChat(ctx, snapshot) {
    const {activeChat, waJid = ''} = snapshot;
    if (ctx.chat?.waJid === activeChat?.waJid && ctx.chat?.peerJid === activeChat?.peerJid && ctx.owner === waJid) return false;
    if (ctx.owner !== waJid) ctx.drafts.cache.clear();
    ctx.owner = waJid;
    ctx.drafts.cancel();
    ctx.forceTranslateIds.clear();
    setChat(ctx, activeChat ?? null);
    return true;
  }

  async function renderCached(ctx, snapshot) {
    const {activeChat, waJid} = snapshot;
    if (!autoTranslate || !activeChat || activeChat.isGroup || ctx.queue?.waJid !== waJid) return;
    const {peerJid} = activeChat;
    const entries = cachedBubbleEntries(ctx.queue, peerJid, snapshot);
    if (entries.length) await runWhatsApp(ctx.page, 'render', {waJid, peerJid, args: [entries]});
  }

  async function poll(ctx) {
    const {page, status, request, controller, forceTranslateIds: forceMsgIds, chat: requestedChat} = ctx;
    ctx.forceTranslateIds = new Set();
    const snapshot = await runWhatsApp(page, 'read');
    if (current !== ctx || !snapshot) return;
    const {waState, waJid, activeChat} = snapshot;
    if (waState !== 'ready' || waJid !== status.waJid) {
      ctx.queue?.close();
      ctx.queue = null;
      update(ctx, {...emptyStatus(status.slot, slots), waState, waJid: waJid || ''});
    }
    observeChat(ctx, snapshot);
    if (waState !== 'ready') return;
    ctx.queue ??= new LocalQueue(root, config.tradeKitOrigin, status.slot, waJid);
    await renderCached(ctx, snapshot);
    if (current !== ctx || ctx.owner !== waJid) return;
    const account = await syncSnapshot(snapshot, ctx.queue, request, async source => {
      controller.signal.throwIfAborted();
      const bytes = await runWhatsApp(page, 'media', source);
      return bytes instanceof ArrayBuffer ? Buffer.from(bytes) : null;
    }, accountStatus => {
      const lastError = accountStatus === 'pending' ? '待管理员审批' : accountStatus === 'disabled' ? '账号已停用' : '';
      if (lastError && status.accountStatus !== accountStatus) broadcast('syncNotice', lastError);
      update(ctx, {accountStatus, lastError});
    });
    if (current !== ctx || ctx.owner !== waJid || !account) return;
    update(ctx, {lastSyncAt: new Date().toISOString(), lastError: ''});
    if (!activeChat || activeChat.isGroup) return;
    const active = () => current === ctx && ctx.owner === waJid && ctx.chat?.peerJid === activeChat.peerJid;
    if (!active()) return;
    if (!ctx.chat.threadId) {
      const thread = await findThread(request, account.id, activeChat.peerJid);
      if (!thread || !active()) return;
      setChat(ctx, {...activeChat, threadId: thread.id, detectedLang: thread.detectedLang});
    }
    if (!autoTranslate) return;
    const enabled = () => autoTranslate && active();
    if (requestedChat?.waJid !== waJid || requestedChat.peerJid !== activeChat.peerJid) forceMsgIds.clear();
    const entries = await translateActive(request, ctx.chat, snapshot, enabled, {
      queue: ctx.queue, forceMsgIds,
      onForceFailure: () => broadcast('syncNotice', '消息重译失败，请稍后重试'),
    });
    if (enabled()) await runWhatsApp(page, 'render', {waJid, peerJid: activeChat.peerJid, args: [entries]});
  }

  async function refresh() {
    const ctx = current;
    if (!ctx || ctx.page.isDestroyed() || ctx.page.isLoadingMainFrame()) return ctx?.status;
    if (ctx.running) {
      ctx.refreshPending = true;
    } else {
      ctx.lastPoll = Date.now();
      ctx.refreshPending = false;
      ctx.running = poll(ctx).catch(error => {
        if (ctx !== current) return;
        if (ctx.status.lastError !== error.message) broadcast('syncNotice', error.message);
        update(ctx, {lastError: error.message, ...(error.status ? {accountStatus: 'unknown'} : {})});
      }).finally(() => {
        ctx.running = null;
        if (current === ctx && ctx.refreshPending) void refresh();
      });
    }
    await ctx.running;
    return current?.status;
  }

  async function commitNativeSend(ctx, req) {
    const {page} = ctx;
    if (!req || current !== ctx || !ctx.visible || !sendTranslateConfig.enabled
      || ctx.owner !== req.waJid || ctx.chat?.peerJid !== req.peerJid
      || typeof page.insertText !== 'function' || typeof page.selectAll !== 'function') return;
    ctx.drafts.cancel();
    const prep = await runWhatsApp(page, 'prepareReplace', req);
    if (!prep?.ok || current !== ctx) return;
    try {
      page.focus?.();
      page.selectAll();
      await new Promise(resolve => setTimeout(resolve, 35));
      if (current !== ctx || !ctx.visible || !sendTranslateConfig.enabled
        || ctx.owner !== req.waJid || ctx.chat?.peerJid !== req.peerJid) return;
      await page.insertText(req.finalText);
      const outcome = await runWhatsApp(page, 'confirmSend', {...req, seq: prep.seq, revision: prep.revision});
      if (outcome?.readyForReturn && !outcome.sent && current === ctx && ctx.visible
        && sendTranslateConfig.enabled && ctx.owner === req.waJid && ctx.chat?.peerJid === req.peerJid
        && typeof page.sendInputEvent === 'function') {
        page.sendInputEvent({type: 'keyDown', keyCode: 'Return'});
        page.sendInputEvent({type: 'keyUp', keyCode: 'Return'});
      }
    } finally {
      if (!page.isDestroyed()) await runWhatsApp(page, 'finishReplace', prep.seq).catch(() => {});
    }
  }

  async function heartbeat(ctx, immediate = false) {
    const config = sendTranslateConfig;
    const lang = resolveDraftTargetLang(config, ctx.chat?.detectedLang);
    const sendConfig = {...config, targetLangLabel: CHAT_TARGET_LANGUAGES[lang]};
    const nativeCommit = typeof ctx.page.insertText === 'function' && typeof ctx.page.selectAll === 'function';
    const peek = await runWhatsApp(ctx.page, 'peek', {sendConfig, nativeCommit});
    if (!peek || current !== ctx) return;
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
    if (peek.commitRequest && !switched) {
      await commitNativeSend(ctx, peek.commitRequest);
      return;
    }
    ctx.drafts.update(peek, config, ctx.chat, immediate);
    const elapsed = Date.now() - ctx.lastPoll;
    if (switched || queuedRetry || elapsed >= 10000 ||
      ((ctx.revision !== peek.revision || ctx.waState !== peek.waState) && elapsed >= 300)) {
      ctx.revision = peek.revision;
      ctx.waState = peek.waState;
      if (switched && ctx.running && autoTranslate && ctx.queue?.waJid === peek.waJid) {
        const snapshot = await runWhatsApp(ctx.page, 'read');
        if (current === ctx && snapshot) await renderCached(ctx, snapshot);
      }
      if (current === ctx) void refresh();
    }
  }

  async function tick(ctx) {
    clearTimeout(ctx.timer);
    ctx.timer = null;
    try {
      if (!ctx.page.isLoadingMainFrame()) await heartbeat(ctx);
    } catch {
      if (current === ctx && Date.now() - ctx.lastPoll >= 10000) void refresh();
    } finally {
      if (current === ctx) {
        clearTimeout(ctx.timer);
        const fast = win.isVisible() && win.isFocused() && !win.isMinimized() && ctx.visible;
        ctx.timer = setTimeout(() => void tick(ctx), fast ? 150 : 1500);
      }
    }
  }

  function detach() {
    if (!current) return;
    const ctx = current;
    current = null;
    clearTimeout(ctx.timer);
    ctx.drafts.cancel();
    ctx.controller.abort();
    if (!win.isDestroyed()) win.contentView.removeChildView(ctx.view);
    if (!ctx.page.isDestroyed()) ctx.page.close({waitForBeforeUnload: false});
    if (ctx.running) void ctx.running.finally(() => ctx.queue?.close());
    else ctx.queue?.close();
  }

  async function switchSlot(slot) {
    if (!slots.includes(slot)) throw new Error('请选择已有账号分区');
    const ses = session.fromPartition(partitionForSlot(slot));
    await guardSession(ses);
    detach();
    const view = new WebContentsView({webPreferences: {...securePreferences, session: ses}});
    view.setVisible(false);
    const page = view.webContents;
    const controller = new AbortController();
    const ctx = {view, page, controller, status: emptyStatus(slot, slots), request: chatClient(tradeKitSession,
      config.tradeKitOrigin, controller.signal)};
    ctx.forceTranslateIds = new Set();
    ctx.lastPoll = 0;
    ctx.drafts = new DraftTranslateController(
      (path, body, signal) => chatClient(tradeKitSession, config.tradeKitOrigin, signal)(path, body),
      payload => {
        if (current === ctx) void runWhatsApp(page, 'floatingBar', payload).catch(() => ctx.drafts.cancel());
      },
    );
    current = ctx;
    applyZoom(page);
    guardPage(page, waOrigin, () => ctx === current && ctx.visible && win.isVisible());
    win.contentView.addChildView(view);
    resize();
    setChat(ctx, null);
    update(ctx, {});
    const failed = () => {
      clearTimeout(ctx.timer);
      ctx.drafts.cancel();
      setChat(ctx, null);
      update(ctx, {waState: 'error', lastError: 'WhatsApp 加载失败，请重试'});
    };
    page.on('render-process-gone', failed);
    page.on('dom-ready', () => applyZoom(page));
    page.on('did-finish-load', () => {
      if (current !== ctx) return;
      applyZoom(page);
      ctx.drafts.cancel();
      void refresh();
      void tick(ctx);
    });
    void page.loadURL(waOrigin).catch(failed);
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
  await switchSlot(slots[0]);
  registerHandlers(ipcMain, shell, config.tradeKitOrigin, {
    setWhatsAppLayout(value) {
      layout = value;
      resize();
      broadcast('activeChat', current.chat);
    },
    getStatus: () => current.status,
    refreshSync: () => current.status.waState === 'error' ? switchSlot(current.status.slot) : refresh(),
    switchSlot,
    addSlot() {
      const slot = randomUUID();
      writeFileSync(slotFile, JSON.stringify([...slots, slot]));
      slots.push(slot);
      return switchSlot(slot);
    },
    async fillComposer(input) {
      const {page, chat, visible} = current;
      if (!visible || !chat || typeof input?.text !== 'string' || (input.peerJid !== undefined && input.peerJid !== chat.peerJid)) {
        return {ok: false, reason: '请确认当前 WhatsApp 会话'};
      }
      try {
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
      applyZoom(current?.page);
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
        current.forceTranslateIds.clear();
        if (current.status.waState === 'ready') await runWhatsApp(current.page, 'render', {args: [[], false]});
      }
      if (enabled) await refresh();
    },
  });
  win.once('closed', () => {
    detach();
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
