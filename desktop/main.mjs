import {createHash, randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, rm, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {
  mergeMetaLayoutPrefs, normalizeDesktopBounds, normalizeDesktopPlatform, isSameOriginUrl, normalizeSendTranslateConfig, normalizeWhatsAppZoom,
} from '../src/chat-desktop-bridge.ts';
import {BOT_PASSTHROUGH_ERROR_METHODS, BOT_RUNNER_IPC_METHODS} from '../src/bot-desktop-bridge.ts';
import {CHAT_TARGET_LANGUAGES, DEFAULT_CHAT_PLATFORM, isMetaKey, isZaloKey} from '../src/chat-types.ts';
import {startLocalServer} from './local-server.mjs';
import {loadConfig, workbenchIdentity} from './config.mjs';
import {
  botDirectory, chatViewPreferences, guardPage, guardSession, isMetaRememberableUrl, META_DARK_CSS, metaEntryUrl, memberNamespace, partitionForSlot, scopedPartitionForSlot,
  registerHandlers, securePreferences, waOrigin, zaloLoginOrigin, zaloOrigin,
} from './boundaries.mjs';
import {LocalQueue, chatClient, readSession} from './local-queue.mjs';
import {runWhatsApp} from './wa-adapter.mjs';
import {runZalo} from './zalo-adapter.mjs';
import {runMeta} from './meta-adapter.mjs';
import {readMetaLayoutPrefs, writeMetaLayoutPrefs} from './meta-layout.mjs';
import {BotScheduler} from './bot-scheduler.mjs';
import {BotBusyError, cleanBotRuns, CodexRunner} from './bot-runner.mjs';
import {TranslationScheduler} from './translation-queue.mjs';
import {VelaBrowserManager} from './vela-browser.mjs';
import {SlotRecoveryError, cleanupSlotStorage, countQueuedSlotWork, removeSlotFromStore, slotQueueDirs, trackSlotQueueDir} from './slot-manager.mjs';
import {createTrayHotkeyController, parseUnreadCountFromTitle, sanitizeSlotMetadata} from './tray-hotkey.mjs';
import {
  createZaloRecoveryTracker,
  resolveSlotAccountLabel,
  shouldIgnoreZaloLoadFailure,
  shouldSyncAccountLabel,
} from './zalo-recovery.mjs';

function runPlatform(ctx, action, data) {
  if (ctx.platform === 'meta') return runMeta(ctx.page, action, data);
  if (ctx.platform === 'zalo') return runZalo(ctx.page, action, data);
  return runWhatsApp(ctx.page, action, data);
}

export async function findThread(request, accountId, peerJid, cache) {
  try {
    const {thread} = await request('threads/lookup?' + new URLSearchParams({accountId, peerJid}));
    if (thread?.id) cache?.set(peerJid, {id: thread.id, detectedLang: thread.detectedLang || ''});
    return thread;
  } catch (error) {
    if (error.status !== 404) throw error;
  }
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

function translatableMessages(peerJid, snapshot) {
  return snapshot.messages.filter(m => m.peerJid === peerJid && (m.dir === 'in' || m.dir === 'out')
    && !m.deletedAt && /\p{L}/u.test(m.bodyText) && !/\p{Script=Han}/u.test(m.bodyText)
    && [...m.bodyText].length <= 4000);
}

function incomingMessages(peerJid, snapshot) {
  return translatableMessages(peerJid, snapshot).filter(m => m.dir === 'in');
}

function bubbleEntry({peerJid, dir, externalMsgId, bodyText}, text) {
  if (isMetaKey(peerJid)) return dir === 'out' ? {externalMsgId, dir: 'out', bodyText, text} : {externalMsgId, bodyText, text};
  const prefix = dir === 'out' ? 'true_' : 'false_';
  const base = {dataId: prefix + peerJid + '_' + externalMsgId, externalMsgId, text};
  if (isZaloKey(peerJid)) return {...base, dir, bodyText};
  return dir === 'out' ? {...base, dir: 'out'} : base;
}

export function cachedBubbleEntries(queue, peerJid, snapshot) {
  const entries = [];
  for (const msg of translatableMessages(peerJid, snapshot)) {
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
  const {
    queue,
    forceMsgIds = new Set(),
    concurrency = 4,
    scheduler,
    memberId = '',
    accountId = '',
    scopeKey = '',
    visibleMsgIds,
    requestWithSignal,
    onRateLimited,
  } = options;
  const pending = new Map();
  const pendingRetries = new Map();
  const entries = [];
  const languages = new Map();
  const candidates = translatableMessages(peerJid, snapshot);
  const keyOf = (dir, externalMsgId) => dir + ':' + externalMsgId;
  function add(msg, result) {
    entries.push(bubbleEntry(msg, result.translatedText));
    if (msg.dir === 'in' && result.sourceLang && result.sourceLang !== 'und' && result.sourceLang !== 'auto') {
      languages.set(msg.externalMsgId, result.sourceLang);
    }
  }
  for (const msg of candidates) {
    const key = keyOf(msg.dir, msg.externalMsgId);
    const hit = queue?.getTranslation(msg);
    if (forceMsgIds.has(msg.externalMsgId)) pendingRetries.set(key, hit);
    else if (hit) {
      add(msg, hit);
      continue;
    }
    pending.set(key, msg);
  }
  const work = [];
  if (pending.size && enabled()) {
    const {messages} = await request('threads/' + encodeURIComponent(threadId) + '/messages?limit=60');
    let remaining = 8;
    for (const msg of messages.reverse()) {
      const key = keyOf(msg.direction, msg.externalMsgId);
      const local = pending.get(key);
      if (!enabled()) break;
      if (!local || msg.threadId !== threadId || (msg.direction !== 'in' && msg.direction !== 'out')
        || msg.deletedAt || local.bodyText !== msg.bodyText) continue;
      const force = pendingRetries.has(key);
      if (msg.translatedLang === 'zh' && msg.translatedText?.trim()) {
        if (!force) {
          queue?.putTranslation(local, msg);
          add(local, msg);
          continue;
        }
        if (!pendingRetries.get(key)) pendingRetries.set(key, msg);
      }
      if (force || remaining > 0) {
        if (!force) remaining--;
        work.push({local, key, messageId: msg.id, force});
      }
    }
  }
  let lastTranslateError;
  if (work.length && entries.length && enabled()) options.onUpdate?.([...entries]);
  const callTranslate = async ({local, messageId, force}) => {
    const trigger = force ? 'manual' : 'auto';
    const payload = {mode: 'message', messageId, targetLang: 'zh', trigger, ...(force ? {force} : {})};
    if (!scheduler) return request('translate', payload);
    const textDigest = createHash('sha256').update(local.bodyText).digest('hex');
    const priority = force ? 'manual' : (visibleMsgIds?.has(local.externalMsgId) ? 'visible' : 'latestInbound');
    const result = await scheduler.schedule({
      memberId,
      accountId,
      threadId,
      messageId,
      direction: local.dir,
      textDigest,
      targetLang: 'zh',
      scopeKey,
      poolKey: trigger,
      priority,
    }, signal => (requestWithSignal ?? request)('translate', payload, signal));
    if (!result && scheduler.stats(trigger).cooldownUntil > Date.now()) onRateLimited?.();
    return result;
  };
  async function worker() {
    while (work.length && enabled()) {
      const item = work.shift();
      const {local, key, force} = item;
      try {
        const result = await callTranslate(item);
        if (!result || !enabled() || !result.translatedText?.trim()) continue;
        queue?.putTranslation(local, result);
        add(local, result);
        if (force) pendingRetries.delete(key);
        options.onUpdate?.([...entries]);
      } catch (error) {
        lastTranslateError = error;
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(work.length, Math.max(1, concurrency))}, worker));
  for (const [key, previous] of pendingRetries) {
    if (previous) add(pending.get(key), previous);
  }
  if (!entries.length && lastTranslateError) throw lastTranslateError;
  if (pendingRetries.size && enabled()) options.onForceFailure?.();
  const latest = candidates.filter(m => m.dir === 'in').reverse().find(msg => languages.has(msg.externalMsgId));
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

async function registerAccount(snapshot, request, cachedAccount, slotAlias = '', slotCompanyId = '', lastSyncedMetaKey = '') {
  const {waJid} = snapshot;
  const meta = isMetaKey(waJid);
  const cleanAlias = typeof slotAlias === 'string' ? slotAlias.trim() : '';
  const hasCustomAlias = Boolean(cleanAlias);
  const label = resolveSlotAccountLabel({alias: cleanAlias, accountName: snapshot.accountName});
  const displayPhone = meta || isZaloKey(waJid) || waJid.endsWith('@lid') ? '' : waJid.split('@')[0];
  const cleanCompanyId = typeof slotCompanyId === 'string' ? slotCompanyId.trim() : '';
  const metaKey = `${waJid}|${label}|${cleanCompanyId}`;
  const alreadySyncedMeta = Boolean(lastSyncedMetaKey && lastSyncedMetaKey === metaKey);
  const needsCompanySync = !alreadySyncedMeta && Boolean(cleanCompanyId && (!cachedAccount || cachedAccount.companyId !== cleanCompanyId));
  const needsLabelSync = !alreadySyncedMeta && shouldSyncAccountLabel({cachedAccount, label, isMeta: meta, hasCustomAlias});
  let account = cachedAccount && cachedAccount.waJid === waJid && cachedAccount.status === 'active' && cachedAccount.id
    && !needsLabelSync && !needsCompanySync
    ? cachedAccount : null;
  if (!account) {
    ({account} = await request('accounts/register', {
      waJid,
      displayPhone,
      ...(meta || label ? {label} : {}),
      ...(cleanCompanyId ? {companyId: cleanCompanyId} : {}),
    }));
  }
  if (account.waJid !== waJid || typeof account.id !== 'string' || !account.id) throw new Error('账号不匹配');
  return account;
}

export function classifyObservation(previous, snapshot, visible, now) {
  const continuous = previous && previous.waJid === snapshot.waJid && previous.pageId === snapshot.pageId;
  if (!continuous) return 'history';
  if (now - previous.at > 30000) return 'reconcile';
  return visible && previous.visible ? 'realtime' : 'history';
}

export async function syncSnapshot(snapshot, queue, request, readMedia, update, cachedAccount = null) {
  const account = await registerAccount(snapshot, request, cachedAccount);
  update(account.status);
  if (account.status !== 'active') return;
  await storeSnapshot(snapshot, queue, request, readMedia, account);
  return account;
}

async function storeSnapshot(snapshot, queue, request, readMedia, account) {
  if (queue.memberId && (account.memberId !== queue.memberId || queue.waJid !== snapshot.waJid)) {
    throw new Error('账号不匹配');
  }
  queue.enqueue(snapshot);
  await queue.cacheMedia(readMedia);
  await queue.replay(account, request);
}

function emptyStatus(slot, slots, platform, alias = '') {
  return {
    slot, slots, platform, accountName: '', ...(alias ? {alias} : {}), pageId: '', canGoBack: false, canGoForward: false,
    waState: 'loading', waJid: '', accountStatus: 'unregistered',
    pendingQueue: 0, pendingMedia: 0, unreadCount: 0, lastSyncAt: null, lastError: '', slotRecovery: null,
    autoTranslateSkipReason: null,
  };
}

function overlay(theme) {
  const dark = theme === 'dark';
  return {color: dark ? '#141922' : '#f7f8fa', symbolColor: dark ? '#e6edf3' : '#213044', height: 36};
}

export function windowOptions(platform) {
  const windows = platform === 'win32';
  return {
    title: 'Vela', icon: join(import.meta.dirname, 'assets', windows ? 'icon.ico' : 'icon.png'),
    ...(windows ? {titleBarStyle: 'hidden', titleBarOverlay: overlay('light')}
      : platform === 'darwin' ? {titleBarStyle: 'hiddenInset', trafficLightPosition: {x: 14, y: 10}} : {}),
  };
}

export function setupWindow(app, win, Menu, platform) {
  const focus = () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  app.on?.('second-instance', focus);
  if (platform === 'darwin') {
    app.on?.('activate', focus);
    Menu?.setApplicationMenu?.(Menu.buildFromTemplate?.([
      {label: 'Vela', submenu: [
        {role: 'about', label: '关于 Vela'}, {type: 'separator'}, {role: 'hide'}, {role: 'hideOthers'},
        {role: 'unhide'}, {type: 'separator'}, {role: 'quit', accelerator: 'Cmd+Q'},
      ]},
      {label: '编辑', submenu: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].map(role => ({role}))},
      {role: 'viewMenu'}, {role: 'windowMenu'},
    ]));
  } else win.setMenuBarVisibility?.(false);
  return theme => {
    if (theme !== 'light' && theme !== 'dark') throw new Error('窗口主题无效');
    if (platform === 'win32') win.setTitleBarOverlay?.(overlay(theme));
  };
}

/**
 * Disables HTTP/3 QUIC (UDP:443) before Chromium initializes networking so mobile
 * hotspots and local TUN proxies that drop UDP:443 fall back cleanly to TCP instead
 * of stalling embedded webviews (Meta / WhatsApp / Zalo).
 * Set `VELA_ALLOW_QUIC=1` to explicitly opt out and re-enable QUIC.
 */
export function applyDesktopNetworkSwitches(appLike, env = process.env) {
  const allowQuic = /^(?:1|true|yes|on)$/i.test(String(env?.VELA_ALLOW_QUIC ?? '').trim());
  if (allowQuic) return {quicDisabled: false};
  if (!appLike?.commandLine?.hasSwitch?.('disable-quic')) {
    appLike?.commandLine?.appendSwitch?.('disable-quic');
  }
  return {quicDisabled: true};
}

export async function start(electron, config = {...loadConfig(), autoPrewarmBoundSlots: true},
  createRunner = options => new CodexRunner(options), launch = startLocalServer) {
  const {app, dialog} = electron;
  applyDesktopNetworkSwitches(app);
  await app.whenReady();
  const root = app.getPath('userData');
  if (!config.standalone) return openWindow(electron, config, createRunner, root, () => app.quit());

  let win, quitting = false, closed = false;
  const pending = launch(root);
  async function quit() {
    if (quitting) return;
    quitting = true;
    try {
      const server = await pending;
      await server.stop();
    } catch (error) {
      dialog.showErrorBox('Vela 本地服务关闭失败', error.message);
    } finally {
      closed = true;
      app.quit();
    }
  }
  const beforeQuit = event => {
    if (closed) return;
    event.preventDefault();
    if (win && !win.isDestroyed()) win.close();
    else void quit();
  };
  app.on?.('before-quit', beforeQuit);
  try {
    const server = await pending;
    if (quitting) return;
    const url = new URL(server.origin);
    await openWindow(electron, {...config, serverUrl: url.href, tradeKitOrigin: url.origin, tradeKitHost: url.hostname},
      createRunner, root, quit, window => { win = window; });
  } catch (error) {
    app.removeListener?.('before-quit', beforeQuit);
    const server = await pending.catch(() => null);
    await server?.stop();
    throw error;
  }
}

async function openWindow({app, session, BrowserWindow, Menu, Tray, nativeImage, globalShortcut, WebContentsView, ipcMain, dialog, powerMonitor, safeStorage, Notification, shell: electronShell},
  config, createRunner, root, quit, onWindow) {
  const prefsFile = join(root, 'ui-prefs.json');
  let waZoom = config.waZoom;
  try {
    waZoom = normalizeWhatsAppZoom(JSON.parse(readFileSync(prefsFile, 'utf8')).waZoom) ?? config.waZoom;
  } catch {
    // Missing or damaged preferences use the startup zoom.
  }
  let metaLayoutPrefs = readMetaLayoutPrefs(prefsFile);
  let sendTranslateConfig = {enabled: config.sendTranslate, targetLang: 'follow', tone: 'standard'};
  let slotFiles, metaUrlFile;
  const slotsByPlatform = {};
  const activeSlotByPlatform = {};
  let slotAliases = {};
  let slotCompanyIds = {};
  const viewsByKey = new Map();
  const viewKey = (platform, slot) => platform + ':' + slot;
  const slotAliasFor = (platform, slot) => slotAliases[viewKey(platform, slot)] || '';
  const slotCompanyIdFor = (platform, slot) => slotCompanyIds[viewKey(platform, slot)] || '';
  const maxLiveViews = Math.max(1, config.maxLiveViews ?? 10);
  const maxPrewarmViews = config.maxPrewarmViews ?? 4;
  const autoPrewarm = config.autoPrewarmBoundSlots ?? (config.prewarmPlatforms === undefined);
  function activeViewForPlatform(platform) {
    const slots = slotsByPlatform[platform];
    const selectedSlot = activeSlotByPlatform[platform];
    const selected = (!slots || slots.includes(selectedSlot))
      ? viewsByKey.get(viewKey(platform, selectedSlot))
      : undefined;
    if (selected && !selected.page.isDestroyed()) return selected;
    return [...viewsByKey.values()].find(ctx => ctx.platform === platform && !ctx.page.isDestroyed()
      && (!slots || slots.includes(ctx.status.slot)));
  }

  function slotsSnapshot() {
    const out = {};
    for (const [platform, list] of Object.entries(slotsByPlatform)) {
      if (Array.isArray(list) && list.length > 0) out[platform] = [...list];
    }
    return out;
  }

  function liveViews() {
    return [...viewsByKey.values()].filter(ctx => !ctx.page.isDestroyed()).map(ctx => {
      const {platform, slot, waState, waJid, accountName, unreadCount} = ctx.status;
      const alias = slotAliasFor(platform, slot);
      return {platform, slot, waState, warm: Boolean(ctx.loaded || ['ready', 'qr', 'login'].includes(waState)),
        active: ctx === current, waJid, accountName, ...(alias ? {alias} : {}), ...(unreadCount ? {unreadCount} : {})};
    });
  }
  let activePlatform = DEFAULT_CHAT_PLATFORM;
  let metaUrls = {};
  let identity = null;
  let generation = 0;
  let botGeneration = 0, bot, scheduler;
  const translationScheduler = new TranslationScheduler({concurrency: 2, debounceMs: 500});
  let lastRateLimitNoticeAt = 0;
  const notifyRateLimited = () => {
    const now = Date.now();
    if (now - lastRateLimitNoticeAt < 30_000) return;
    lastRateLimitNoticeAt = now;
    broadcast('syncNotice', '翻译请求较多，已暂停片刻，稍后自动继续');
  };
  const translationScope = (ctx, peerJid = ctx.chat?.peerJid) =>
    `${ctx.identity?.memberId ?? ''}:${ctx.platform}:${ctx.status?.slot ?? ''}:${peerJid ?? ''}`;
  const cancelCtxTranslations = ctx => {
    if (!ctx?.translationScopes) return;
    for (const scope of ctx.translationScopes) translationScheduler.cancelScope(scope);
    ctx.translationScopes.clear();
  };
  const powerBlocks = new Set();
  if (existsSync(join(root, 'bot-runs')) || existsSync(join(root, 'bots'))) {
    try { await cleanBotRuns(root); }
    catch { powerBlocks.add('cleanup'); }
  }
  function resetBot(reason) {
    botGeneration++;
    scheduler?.dispose(reason);
    scheduler = null;
    bot?.dispose();
    bot = null;
  }
  let switchSeq = 0;
  let switchRequest = 0;
  const creating = new Map();
  let prewarmTimer, probeTimer, probing;
  let foregroundSwitches = 0;
  let sessionController = new AbortController();
  let verifying;
  let switching = Promise.resolve();

  function loadSlots(owner) {
    const dir = join(root, memberNamespace(owner));
    mkdirSync(dir, {recursive: true});
    slotFiles = {whatsapp: join(dir, 'slots.json'), zalo: join(dir, 'zalo-slots.json'), meta: join(dir, 'meta-slots.json')};
    for (const [platform, file] of Object.entries(slotFiles)) {
      const slots = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : ['primary'];
      slots.forEach(slot => partitionForSlot(slot, platform));
      slotsByPlatform[platform] = slots;
      activeSlotByPlatform[platform] = slots[0];
    }
    metaUrlFile = join(dir, 'meta-last-urls.json');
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
  }
  const tradeKitSession = session.fromPartition('persist:tradekit');
  await guardSession(tradeKitSession, {
    ...config, sessionGeneration: () => generation, onSessionChange: resetSession,
    onAccountChange(id) {
      if ([...viewsByKey.values()].some(ctx => ctx.account?.id === id || ctx.boundAccount === id)) resetSession();
    },
  });
  const win = new BrowserWindow({
    ...windowOptions(process.platform),
    width: 1440, height: 940, autoHideMenuBar: true,
    webPreferences: {...securePreferences, session: tradeKitSession, preload: join(import.meta.dirname, 'preload.cjs')},
  });
  onWindow?.(win);
  const setWindowTheme = setupWindow(app, win, Menu, process.platform);
  let forceQuit = false;
  const markForceQuit = () => { forceQuit = true; };
  app.on?.('before-quit', markForceQuit);
  const trayController = createTrayHotkeyController({
    app,
    win,
    Tray,
    Menu,
    nativeImage,
    globalShortcut,
    platform: process.platform,
    prefsFile,
    iconPath: join(import.meta.dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    onNavigateSlot: payload => broadcast('trayNavigateSlot', payload),
    onQuit: () => {
      forceQuit = true;
      if (!win.isDestroyed()) win.close();
      else void quit();
    },
  });
  win.on?.('show', () => trayController.refreshMenu());
  win.on?.('hide', () => trayController.refreshMenu());
  function refreshTrayUnread() {
    const entries = [...viewsByKey.values()]
      .filter(ctx => !ctx.page.isDestroyed())
      .map(ctx => ({
        platform: ctx.platform,
        slot: ctx.status.slot,
        unreadCount: ctx.status.waState === 'ready' ? (ctx.status.unreadCount ?? 0) : 0,
        accountName: ctx.status.accountName || '',
        waJid: ctx.status.waJid || '',
      }));
    trayController.updateUnread(entries);
  }
  const shell = win.webContents;
  tradeKitSession.webRequest.onCompleted?.(({statusCode, url}) => {
    if (statusCode === 401 && isSameOriginUrl(url, config.tradeKitOrigin) && new URL(url).pathname.startsWith('/api/')) {
      resetBot();
    }
  });
  const powerListeners = ['suspend', 'resume', 'lock-screen', 'unlock-screen'].map(event => {
    const listener = () => {
      if (event === 'resume') powerBlocks.delete('suspend');
      else if (event === 'unlock-screen') powerBlocks.delete('lock-screen');
      else powerBlocks.add(event);
      resetBot('sleeping');
      if (!powerBlocks.size && identity) void authenticated(ensureRunner).catch(() => {});
    };
    powerMonitor?.on(event, listener);
    return [event, listener];
  });
  guardPage(shell, config.tradeKitOrigin, () => win.isVisible());
  let current;
  let blockedStatus = null;
  let suspended = false;
  let layout;
  let shellLayout = null;
  let layoutRevision = 0;
  let autoTranslate = config.autoTranslate;

  function broadcast(channel, value) {
    if (!shell.isDestroyed() && isSameOriginUrl(shell.mainFrame.url, config.tradeKitOrigin)) {
      shell.send('tk:' + channel, value);
    }
  }

  function idleStatus() {
    return {...emptyStatus('primary', ['primary'], DEFAULT_CHAT_PLATFORM), waState: 'idle',
      generation, switchSeq, revision: 0, activeChat: null, liveViews: []};
  }

  function resetSession() {
    resetBot();
    generation++;
    switchSeq++;
    switchRequest++;
    clearTimeout(prewarmTimer);
    clearTimeout(probeTimer);
    creating.clear();
    foregroundSwitches = 0;
    layoutRevision++;
    layout = null;
    for (const ctx of viewsByKey.values()) {
      cancelCtxTranslations(ctx);
      ctx.visible = false;
      ctx.view.setVisible(false);
      for (const child of ctx.childWindows) if (!child.isDestroyed()) child.hide?.();
    }
    identity = null;
    sessionController.abort();
    sessionController = new AbortController();
    verifying = null;
    switching = Promise.resolve();
    for (const ctx of viewsByKey.values()) void dispose(ctx);
    activePlatform = DEFAULT_CHAT_PLATFORM;
    blockedStatus = null;
    metaUrls = {};
    slotFiles = metaUrlFile = null;
    for (const platform of Object.keys(slotsByPlatform)) {
      delete slotsByPlatform[platform];
      delete activeSlotByPlatform[platform];
    }
    sendTranslateConfig = {enabled: config.sendTranslate, targetLang: 'follow', tone: 'standard'};
    autoTranslate = config.autoTranslate;
    broadcast('activeChat', null);
    broadcast('status', idleStatus());
  }

  function checkGeneration(expected) {
    if (generation !== expected || win.isDestroyed()) throw new Error('工作台登录已变更');
  }

  function ensureRunner() {
    if (!identity || powerBlocks.size || win.isDestroyed()) throw new Error('本机智能体不可用');
    if (bot) return;
    const expected = botGeneration;
    const send = (channel, data) => {
      if (expected === botGeneration && !win.isDestroyed()) broadcast(channel, data);
    };
    const browser = BrowserWindow && session ? new VelaBrowserManager({
      BrowserWindow,
      Menu,
      session,
      partition: 'persist:vela-browser-' + memberNamespace(identity),
      blockedOrigins: [config.tradeKitOrigin],
      getSystemIdleTime: () => powerMonitor?.getSystemIdleTime?.() ?? 0,
      chatBridge: {
        async sendNativeInLoggedInView({accountId, platform, waJid, peerJid, text, allowAutoSwitchChat,
          idleThresholdSeconds, getSystemIdleTime, canSend, recheck, releaseSignal}) {
          if (platform !== 'whatsapp') {
            return {
              ok: false,
              code: 'platform_manual_only',
              deliveryStatus: 'not_sent',
              reason: '当前仅 WhatsApp 前台视图支持全原生浏览器输入与发后核对；Zalo/Meta 请在聊天页人工确认发送',
            };
          }
          const ctx = [...viewsByKey.values()].find(v => !v.page.isDestroyed() && v.platform === platform
            && v.account?.id === accountId && v.account?.status === 'active' && v.owner === waJid);
          if (!ctx) {
            return {
              ok: false,
              code: 'view_unavailable',
              deliveryStatus: 'not_sent',
              reason: '未找到对应已登录的 WhatsApp 视图，未执行发送；请先在「聊天 → WhatsApp」打开该账号',
            };
          }
          if (ctx.nativeReply) return {ok: false, code: 'busy', deliveryStatus: 'not_sent', reason: '该账号正在发送消息'};
          ctx.nativeReply = true;
          releaseSignal.addEventListener('abort', () => { ctx.nativeReply = false; }, {once: true});
          const ready = () => expected === botGeneration && !powerBlocks.size && !ctx.page.isDestroyed() &&
            !ctx.page.isLoadingMainFrame() && ctx.owner === waJid && ctx.account?.id === accountId &&
            ctx.account.status === 'active' && (allowAutoSwitchChat || (foreground(ctx) && ctx.visible));
          const idle = () => canSend() && (!idleThresholdSeconds || getSystemIdleTime() >= idleThresholdSeconds);
          const active = {ok: false, code: 'user_active', deliveryStatus: 'not_sent', retryable: true,
            reason: '业务员正在操作电脑，暂缓自动发送'};
          if (!ready()) {
            return {
              ok: false,
              code: 'view_not_visible',
              deliveryStatus: 'not_sent',
              reason: 'WhatsApp 聊天视图当前不在前台，未执行发送；请切到聊天页打开对应客户后再操作，或改用回复草稿提案提交人工核对',
            };
          }
          if (allowAutoSwitchChat) {
            if (!idle()) return active;
            const opened = await runWhatsApp(ctx.page, 'openChat', {waJid, peerJid});
            if (!opened?.ok) return {...opened, ok: false, deliveryStatus: 'not_sent'};
            const live = await runWhatsApp(ctx.page, 'activeChat');
            if (!idle()) return active;
            if (!ready() || live?.waJid !== waJid || live.activeChat?.peerJid !== peerJid) {
              return {ok: false, code: 'switch_failed', deliveryStatus: 'not_sent', reason: '切换后会话不匹配'};
            }
            observeChat(ctx, live);
          }
          if (ctx.chat?.waJid !== waJid || ctx.chat?.peerJid !== peerJid) {
            return {
              ok: false,
              code: 'chat_mismatch',
              deliveryStatus: 'not_sent',
              reason: '当前打开的会话与目标客户不一致，为防发错人已中止发送；请先在聊天页切到目标客户会话',
            };
          }
          if (typeof ctx.page.insertText !== 'function' || typeof ctx.page.sendInputEvent !== 'function') {
            return {
              ok: false,
              code: 'native_input_unavailable',
              deliveryStatus: 'not_sent',
              reason: '当前窗口不支持全原生浏览器输入与按键发送，未执行发送，请人工在聊天页回复',
            };
          }
          const target = {platform, slot: ctx.status.slot, pageId: ctx.status.pageId, waJid, peerJid};
          const account = await verifyAccount(ctx, ctx.status);
          if (account.status !== 'active' || account.id !== accountId || ctx.chat?.peerJid !== peerJid) {
            return {ok: false, code: 'account_changed', deliveryStatus: 'not_sent', reason: '账号或会话状态已变更，未执行发送'};
          }
          if (recheck && !await recheck()) {
            return {ok: false, code: 'stale_draft', deliveryStatus: 'not_sent', reason: '发送前草稿、活动记录或授权已变化'};
          }
          const data = {...target, args: [text]};
          if (!ready() || !idle()) return active;
          ctx.page.focus?.();
          const prepared = await runPlatform(ctx, 'prepareFill', data);
          if (!prepared?.ok) {
            return {
              ok: false,
              code: 'composer_busy',
              deliveryStatus: 'not_sent',
              reason: prepared?.reason || '输入框已有草稿或不可用，未执行发送',
            };
          }
          if (!ready() || !idle() || ctx.chat?.peerJid !== peerJid) return active;
          await ctx.page.insertText(text);
          const verified = await runPlatform(ctx, 'verifyFill', {...data, nativeReply: true});
          if (!verified?.ok || ctx.chat?.peerJid !== peerJid || ctx.owner !== waJid) {
            return {
              ok: false,
              code: 'verify_failed',
              deliveryStatus: 'not_sent',
              reason: '发送前输入框校验未通过，未触发发送以免发错内容',
            };
          }
          if (!ready() || !idle()) return active;
          ctx.page.sendInputEvent({type: 'keyDown', keyCode: 'Return'});
          ctx.page.sendInputEvent({type: 'keyUp', keyCode: 'Return'});
          let cleared = false;
          let stillFilled = false;
          for (let attempt = 0; attempt < 4; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 250));
            if (ctx.page.isDestroyed() || ctx.chat?.peerJid !== peerJid || ctx.owner !== waJid) {
              return {
                ok: false,
                code: 'delivery_unknown',
                deliveryStatus: 'unknown',
                reason: '已派发回车按键，但随后会话状态变更，无法确认是否已发出；请到 WhatsApp 窗口人工核对，系统不会自动重试',
              };
            }
            const emptyCheck = await runPlatform(ctx, 'prepareFill', data).catch(() => null);
            if (emptyCheck?.ok) {
              cleared = true;
              break;
            }
            const filledCheck = await runPlatform(ctx, 'verifyFill', data).catch(() => null);
            stillFilled = Boolean(filledCheck?.ok);
          }
          if (cleared) {
            return {ok: true, deliveryStatus: 'confirmed', sentAt: new Date().toISOString()};
          }
          return {
            ok: false,
            code: stillFilled ? 'send_not_confirmed' : 'delivery_unknown',
            deliveryStatus: stillFilled ? 'dispatched_unconfirmed' : 'unknown',
            reason: stillFilled
              ? '已填入并派发回车，但输入框仍保留原文字，未确认发出；请到 WhatsApp 窗口人工核对，系统不会自动重试'
              : '已派发回车按键，但未能确认发出结果；请到 WhatsApp 窗口人工核对，系统不会自动重试',
          };
        },
      },
    }) : null;
    let botHomeRoot;
    if (process.versions.electron) {
      try {
        const velaRoot = botDirectory(homedir(), '.vela');
        botHomeRoot = config.standalone
          ? velaRoot
          : botDirectory(botDirectory(velaRoot, 'members'), memberNamespace(identity).slice(0, 12));
      } catch {
        botHomeRoot = undefined;
      }
    }
    const onWorkspaceMutated = event => send('botWorkspaceMutated', event);
    bot = createRunner({
      root, botHomeRoot, identity, storage: safeStorage, generation: expected, send,
      openExternal: url => electronShell?.openExternal?.(url),
      openPath: path => electronShell?.openPath?.(path),
      coreSession: {session: tradeKitSession, origin: config.tradeKitOrigin},
      ensureDeviceBound: () => scheduler?.bindServerDevice?.(),
      onWorkspaceMutated,
      browser,
      openFileDialog: options => dialog?.showOpenDialog?.(win, options),
    });
    scheduler = new BotScheduler({runner: bot, session: tradeKitSession, origin: config.tradeKitOrigin, send,
      onWorkspaceMutated,
      verify: () => verifySession(identity?.generation), Notification,
      onNotificationClick: async payload => {
        if (expected !== botGeneration || powerBlocks.size || win.isDestroyed()) return;
        await verifySession(identity?.generation);
        if (expected !== botGeneration || powerBlocks.size || win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        send('botNotificationClick', payload);
      }});
  }

  function verifySession(expected = generation) {
    checkGeneration(expected);
    if (verifying) return verifying;
    verifying = readSession(tradeKitSession, config.tradeKitOrigin, sessionController.signal).then(session => {
      checkGeneration(expected);
      const next = workbenchIdentity(config.tradeKitOrigin, session, generation);
      if (identity && (identity.memberId !== next.memberId || identity.workspaceId !== next.workspaceId
        || identity.role !== next.role)) throw Object.assign(new Error('工作台登录已变更'), {authInvalid: true});
      if (!identity) {
        loadSlots(next);
        identity = next;
        if (!powerBlocks.size && existsSync(join(root, 'bots'))) ensureRunner();
      }
      return identity;
    }).catch(error => {
      if (generation === expected && (error?.authInvalid === true || error?.status === 401 || error?.status === 403)) {
        resetSession();
      }
      throw error;
    }).finally(() => {
      if (generation === expected) verifying = null;
    });
    return verifying;
  }

  function checkView(ctx) {
    checkGeneration(ctx.identity.generation);
    ctx.controller.signal.throwIfAborted();
    if (ctx.identity !== identity || viewsByKey.get(ctx.key) !== ctx) throw new Error('请重新打开聊天');
  }

  function viewRequest(ctx, signal = ctx.controller.signal) {
    const request = chatClient(tradeKitSession, config.tradeKitOrigin, signal);
    return async (...args) => {
      checkView(ctx);
      try {
        const result = await request(...args);
        checkView(ctx);
        return result;
      } catch (error) {
        if (ctx.identity === identity && !signal.aborted) {
          if (error.status === 401 || error.status === 403) resetSession();
          else if (args[0] === 'accounts/register' && error.status === 409) {
            throw new SlotRecoveryError(
              'conflict_409',
              ctx.platform,
              ctx.status.slot,
              error.message || '该账号已绑定到其他成员，请解除绑定并重新登录',
            );
          }
        }
        throw error;
      }
    };
  }

  async function verifyAccount(ctx, snapshot, reuse = false) {
    const cached = reuse && Date.now() - ctx.accountVerifiedAt < 10000 ? ctx.account : null;
    const slotAlias = slotAliasFor(ctx.platform, ctx.status.slot);
    const slotCompanyId = slotCompanyIdFor(ctx.platform, ctx.status.slot);
    const account = await registerAccount(
      snapshot,
      ctx.request,
      cached,
      slotAlias,
      slotCompanyId,
      ctx.lastSyncedMetaKey || '',
    );
    checkView(ctx);
    if (ctx.owner !== account.waJid) throw new Error('聊天账号已切换');
    if (account.memberId !== ctx.identity.memberId || !['active', 'pending'].includes(account.status)) {
      throw new SlotRecoveryError(
        'account_disabled',
        ctx.platform,
        ctx.status.slot,
        '该账号已停用或已转派，请解除绑定并重新登录',
      );
    }
    if (ctx.boundAccount !== account.id) {
      writeFileSync(ctx.bindingFile, account.id);
      ctx.boundAccount = account.id;
      ctx.bindingVerifiedAt = undefined;
    }
    if (account !== cached) {
      ctx.accountVerifiedAt = Date.now();
      ctx.bindingVerifiedAt ??= ctx.accountVerifiedAt;
    }
    const syncedLabel = resolveSlotAccountLabel({alias: slotAlias, accountName: snapshot.accountName});
    ctx.lastSyncedMetaKey = `${account.waJid}|${syncedLabel}|${slotCompanyId.trim()}`;
    ctx.account = account;
    const lastError = account.status === 'pending' ? '待管理员审批' : '';
    if (ctx === current && lastError && ctx.status.accountStatus !== account.status) broadcast('syncNotice', lastError);
    update(ctx, {accountStatus: account.status, lastError, slotRecovery: null});
    return account;
  }

  function resize() {
    if (!current) return;
    const [width, height] = win.getContentSize();
    const zoom = shell.getZoomFactor();
    const rect = normalizeDesktopBounds(layout?.bounds, {width: Math.floor(width / zoom), height: Math.floor(height / zoom)});
    const wasVisible = current.visible;
    current.visible = Boolean(layout?.visible === true && rect);
    if (!current.visible) {
      if (current.observation) current.observation.visible = false;
      pauseDrafts(current);
    }
    if (current.visible) {
      current.view.setBounds({
        x: Math.floor(rect.x * zoom), y: Math.floor(rect.y * zoom),
        width: Math.floor(rect.width * zoom), height: Math.floor(rect.height * zoom),
      });
    }
    current.view.setVisible(current.visible);
    if (current.platform === 'zalo' && wasVisible !== current.visible) {
      void runPlatform(current, 'backgroundHidden', !foreground(current)).catch(() => {});
    }
    if (!current.visible && current.page.isFocused()) shell.focus();
    if (!wasVisible && current.loaded && isCurrent(current)) void tick(current);
  }

  function update(ctx, fields) {
    const prevUnread = ctx.status.unreadCount ?? 0;
    const prevState = ctx.status.waState;
    const prevName = ctx.status.accountName ?? '';
    const nextState = fields.waState ?? ctx.status.waState;
    const clearUnread = nextState !== 'ready' && fields.unreadCount === undefined ? {unreadCount: 0} : {};
    ctx.status = {...ctx.status, ...ctx.queue?.counts(), ...fields, ...clearUnread, revision: (ctx.status.revision ?? 0) + 1};
    if (
      (ctx.status.unreadCount ?? 0) !== prevUnread ||
      ctx.status.waState !== prevState ||
      (ctx.status.accountName ?? '') !== prevName
    ) {
      refreshTrayUnread();
    }
    if (!current || viewsByKey.get(ctx.key) !== ctx) return;
    const revision = current.status.revision + (ctx === current ? 0 : 1);
    current.status = {...current.status, revision, liveViews: liveViews(), slotsByPlatform: slotsSnapshot()};
    broadcast('status', current.status);
  }

  function setChat(ctx, chat) {
    const prevPeer = ctx.chat?.peerJid;
    const {platform, slot, generation, switchSeq, revision = 0} = ctx.status;
    ctx.chat = chat ? {...chat, platform, slot, generation, switchSeq, revision: revision + 1} : null;
    if (prevPeer && prevPeer !== ctx.chat?.peerJid) {
      const prevScope = translationScope(ctx, prevPeer);
      translationScheduler.cancelScope(prevScope);
      ctx.translationScopes?.delete(prevScope);
    }
    update(ctx, {activeChat: ctx.chat});
    if (ctx === current) broadcast('activeChat', ctx.chat);
  }

  function applyZoom(page) {
    if (page && !page.isDestroyed()) page.setZoomFactor(waZoom);
  }

  function syncSkipReason(ctx, reason) {
    const next = autoTranslate ? (reason ?? null) : null;
    if ((ctx.status.autoTranslateSkipReason ?? null) !== next) {
      update(ctx, {autoTranslateSkipReason: next});
    }
  }

  function observeChat(ctx, snapshot) {
    const {activeChat, waJid = ''} = snapshot;
    const immediateSkip = ctx.platform === 'zalo'
      ? (activeChat?.isGroup
        ? 'group_chat'
        : (!activeChat && snapshot.activeChatSkipReason === 'unsupported_chat')
          ? 'unsupported_chat'
          : !activeChat
            ? null
            : undefined)
      : undefined;
    if (ctx.chat?.waJid === activeChat?.waJid && ctx.chat?.peerJid === activeChat?.peerJid && ctx.owner === waJid) {
      if (ctx.platform === 'meta' && activeChat?.peerName && ctx.chat.peerName !== activeChat.peerName) {
        setChat(ctx, {...ctx.chat, peerName: activeChat.peerName});
      }
      if (immediateSkip !== undefined) syncSkipReason(ctx, immediateSkip);
      return false;
    }
    if (ctx.owner !== waJid) {
      ctx.bindingVerifiedAt = undefined;
      ctx.drafts.cache.clear();
      ctx.threadsByPeer.clear();
      ctx.account = null;
    }
    ctx.owner = waJid;
    ctx.drafts.cancel();
    ctx.forceTranslateIds.clear();
    const cached = activeChat && !activeChat.isGroup ? ctx.threadsByPeer.get(activeChat.peerJid) : null;
    setChat(ctx, cached ? {...activeChat, threadId: cached.id, detectedLang: cached.detectedLang} : activeChat ?? null);
    if (immediateSkip !== undefined) syncSkipReason(ctx, immediateSkip);
    else if (ctx.status.autoTranslateSkipReason) syncSkipReason(ctx, null);
    return true;
  }

  async function renderCached(ctx, snapshot) {
    const {activeChat, waJid} = snapshot;
    checkView(ctx);
    if (ctx.account?.status !== 'active' || ctx.account.waJid !== waJid || !autoTranslate || !activeChat || activeChat.isGroup || ctx.queue?.waJid !== waJid) return;
    const {peerJid} = activeChat;
    const entries = cachedBubbleEntries(ctx.queue, peerJid, snapshot);
    if (ctx.chat && !ctx.chat.detectedLang && ctx.chat.peerJid === peerJid) {
      const lang = cachedDetectedLang(ctx.queue, peerJid, snapshot);
      if (lang) ctx.chat.detectedLang = lang;
    }
    if (entries.length) await runPlatform(ctx, 'render', {waJid, peerJid, args: [entries]});
  }

  async function poll(ctx, force) {
    const seq = ctx.status.switchSeq;
    const selected = () => isCurrent(ctx) && ctx.status.switchSeq === seq;
    await verifySession(ctx.identity.generation);
    checkView(ctx);
    if (!selected()) return;
    const {platform, status, request, controller, forceTranslateIds: forceMsgIds, chat: requestedChat} = ctx;
    ctx.forceTranslateIds = new Set();
    const observedAt = Date.now();
    const startedVisible = foreground(ctx);
    if (platform === 'zalo' && !ctx.page.isDestroyed() && !ctx.page.isLoadingMainFrame() && ctx.page.mainFrame?.url === 'about:blank') {
      if (evaluateZaloRecovery(ctx, {
        waState: 'loading',
        pageHealth: {
          origin: 'about:blank', readyState: 'complete', visibleTextLength: 0, rootChildCount: 0,
          hasQr: false, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: false,
        },
      })) return;
      return;
    }
    const snapshot = await runPlatform(ctx, 'read');
    if (!selected() || ctx.nativeReply || !snapshot) return;
    if (platform === 'zalo' && evaluateZaloRecovery(ctx, snapshot)) return;
    const {waState, waJid, activeChat} = snapshot;
    if (waState !== 'ready' || status.waState !== 'ready' || waJid !== status.waJid) {
      ctx.observation = null;
      ctx.bindingVerifiedAt = undefined;
      ctx.queue?.close();
      ctx.queue = null;
      ctx.account = null;
      ctx.threadsByPeer.clear();
      if (ctx.chat && ctx.chat.waJid !== waJid) setChat(ctx, null);
      update(ctx, {
        ...emptyStatus(status.slot, status.slots, platform, slotAliasFor(platform, status.slot)),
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
    const account = await verifyAccount(ctx, snapshot, !force && !forceMsgIds.size);
    if (!selected() || account.status !== 'active' || ctx.owner !== waJid) return;
    if (!ctx.queue) {
      ctx.queue = new LocalQueue(root, ctx.identity, status.slot, waJid, platform);
      trackSlotQueueDir(root, ctx.identity, platform, status.slot, ctx.queue.dir);
    }
    await renderCached(ctx, snapshot);
    if (!selected() || ctx.owner !== waJid) return;
    const visible = startedVisible && foreground(ctx);
    snapshot.syncSource = classifyObservation(ctx.observation, snapshot, visible, observedAt);
    snapshot.realtimeSince = Math.floor((ctx.observation?.at ?? observedAt) / 1000) * 1000;
    ctx.observation = {at: observedAt, waJid, pageId: snapshot.pageId, visible};
    await storeSnapshot(snapshot, ctx.queue, request, async source => {
      controller.signal.throwIfAborted();
      if (!selected()) throw new DOMException('会话已切换', 'AbortError');
      const bytes = await runPlatform(ctx, 'media', source);
      checkView(ctx);
      return bytes instanceof ArrayBuffer ? Buffer.from(bytes) : null;
    }, account);
    if (!selected() || ctx.owner !== waJid) return;
    const lastError = ctx.queue.hasQuarantined() ? '部分消息或附件未同步，点击“立即同步”重试' : '';
    update(ctx, {lastSyncAt: new Date().toISOString(), lastError});
    const logZaloSkip = (reason, detail = {}) => {
      if (platform !== 'zalo') return;
      const sig = `${reason}:${activeChat?.peerJid ?? ''}`;
      if (ctx.lastZaloSkipSig === sig) return;
      ctx.lastZaloSkipSig = sig;
      console.info('[zalo-translate] skip', {reason, slot: status.slot, ...detail});
    };
    if (!activeChat) {
      const skip = platform === 'zalo' && snapshot.activeChatSkipReason === 'unsupported_chat'
        ? 'unsupported_chat'
        : null;
      syncSkipReason(ctx, skip);
      logZaloSkip(skip ?? 'no_active_chat');
      return;
    }
    if (activeChat.isGroup) {
      if (platform === 'zalo') syncSkipReason(ctx, 'group_chat');
      logZaloSkip('group_chat');
      return;
    }
    const active = () => selected() && ctx.owner === waJid && ctx.chat?.peerJid === activeChat.peerJid;
    if (!active()) return;
    if (!ctx.chat.threadId) {
      const thread = await findThread(request, account.id, activeChat.peerJid, ctx.threadsByPeer);
      if (!thread || !active()) {
        if (!thread) {
          if (platform === 'zalo') syncSkipReason(ctx, 'syncing_thread');
          logZaloSkip('thread_not_found');
        }
        return;
      }
      setChat(ctx, {...activeChat, threadId: thread.id, detectedLang: thread.detectedLang || ctx.chat.detectedLang});
    }
    if (!autoTranslate) {
      syncSkipReason(ctx, null);
      logZaloSkip('auto_translate_disabled');
      return;
    }
    syncSkipReason(ctx, null);
    ctx.lastZaloSkipSig = null;
    const enabled = () => autoTranslate && active();
    if (requestedChat?.waJid !== waJid || requestedChat.peerJid !== activeChat.peerJid) forceMsgIds.clear();
    const scopeKey = translationScope(ctx, activeChat.peerJid);
    ctx.translationScopes ??= new Set();
    ctx.translationScopes.add(scopeKey);
    const entries = await translateActive(request, ctx.chat, snapshot, enabled, {
      queue: ctx.queue,
      forceMsgIds,
      concurrency: 2,
      scheduler: translationScheduler,
      memberId: ctx.identity.memberId,
      accountId: account.id,
      scopeKey,
      requestWithSignal: (path, body, signal) => viewRequest(ctx, AbortSignal.any([signal, controller.signal]))(path, body),
      onRateLimited: notifyRateLimited,
      onForceFailure: () => broadcast('syncNotice', '消息重译失败，请稍后重试'),
      onUpdate: partial => {
        if (enabled()) void runPlatform(ctx, 'render', {waJid, peerJid: activeChat.peerJid, args: [partial]}).catch(() => {});
      },
    });
    if (ctx.chat?.threadId && active()) {
      ctx.threadsByPeer.set(activeChat.peerJid, {id: ctx.chat.threadId, detectedLang: ctx.chat.detectedLang || ''});
    }
    if (enabled()) {
      const renderStats = await runPlatform(ctx, 'render', {waJid, peerJid: activeChat.peerJid, args: [entries]});
      if (platform === 'zalo' && entries.length > 0 && renderStats && renderStats.matchedById + renderStats.matchedByText === 0) {
        console.warn('[zalo-translate] render_unmatched', {
          slot: status.slot,
          entries: entries.length,
          totalBubbles: renderStats.totalBubbles,
          unmatched: renderStats.unmatched,
        });
      }
    }
  }

  async function refresh(force = false) {
    const ctx = current;
    if (!ctx || ctx.nativeReply || !isCurrent(ctx) || ctx.page.isLoadingMainFrame()) return ctx?.status;
    if (ctx.probe) {
      await ctx.probe;
      if (!isCurrent(ctx)) return ctx.status;
    }
    const waited = Boolean(ctx.running);
    if (waited) {
      ctx.refreshPending = true;
      if (force) ctx.refreshVerify = true;
    } else {
      ctx.lastPoll = Date.now();
      ctx.refreshPending = false;
      const seq = ctx.status.switchSeq;
      ctx.running = poll(ctx, force || ctx.refreshVerify).catch(error => {
        if (!isCurrent(ctx) || seq !== ctx.status.switchSeq) return;
        if (error instanceof SlotRecoveryError) {
          enterSlotRecovery(error.platform, error.slot, error, ctx);
          return;
        }
        if (error.status === 429) {
          notifyRateLimited();
          return;
        }
        if (error.status) {
          ctx.account = null;
          if (error.status === 404 && ctx.chat?.peerJid) {
            ctx.threadsByPeer.delete(ctx.chat.peerJid);
            delete ctx.chat.threadId;
          }
        }
        if (ctx.status.lastError !== error.message) broadcast('syncNotice', error.message);
        update(ctx, {lastError: error.message, ...(error.status ? {accountStatus: 'unknown'} : {})});
      }).finally(() => {
        ctx.running = null;
        if (isCurrent(ctx) && ctx.refreshPending) void refresh();
      });
      ctx.refreshVerify = false;
    }
    await ctx.running;
    if (waited && current === ctx && ctx.running) await ctx.running;
    return current?.status ?? blockedStatus;
  }

  async function clearNativeAndSubmit(ctx, req) {
    const {page} = ctx;
    if (!req || !foreground(ctx) || !sendTranslateConfig.enabled
      || ctx.owner !== req.waJid || ctx.chat?.peerJid !== req.peerJid
      || typeof page.selectAll !== 'function') return;
    const prep = await runWhatsApp(page, 'prepareClear', req).catch(() => null);
    if (!prep?.ok || !foreground(ctx) || ctx.owner !== req.waJid || ctx.chat?.peerJid !== req.peerJid) return;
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
    if (outcome?.outgoing?.length && foreground(ctx)) {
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
        checkView(ctx);
        translatedText = result.translatedText;
        if (!cached) ctx.drafts.remember(job, translatedText);
      }
    } catch {
      // The original stays on the page for an explicit retry.
    }
    if (!foreground(ctx)) return;
    if (!sendTranslateConfig.enabled || ctx.owner !== job.waJid) translatedText = '';
    await runPlatform(ctx, 'outgoingResult', {id: job.id, translatedText}).catch(() => {});
  }

  async function heartbeat(ctx, immediate = false) {
    if (!foreground(ctx) || ctx.probe || ctx.nativeReply) return;
    const seq = ctx.status.switchSeq;
    const config = sendTranslateConfig;
    const lang = resolveDraftTargetLang(config, ctx.chat?.detectedLang);
    const sendConfig = {...config, enabled: config.enabled && ctx.account?.status === 'active',
      targetLangLabel: CHAT_TARGET_LANGUAGES[lang], resolvedLang: lang,
      waJid: ctx.owner, peerJid: ctx.chat?.peerJid, threadId: ctx.chat?.threadId};
    const nativeCommit = typeof ctx.page.selectAll === 'function';
    if (ctx.platform === 'zalo' && !ctx.page.isDestroyed() && !ctx.page.isLoadingMainFrame() && ctx.page.mainFrame?.url === 'about:blank') {
      evaluateZaloRecovery(ctx, {
        waState: 'loading',
        pageHealth: {
          origin: 'about:blank', readyState: 'complete', visibleTextLength: 0, rootChildCount: 0,
          hasQr: false, hasLoginForm: false, hasChatUi: false, hasLoadingIndicator: false, hasKickedNotice: false,
        },
      });
      return;
    }
    const peek = await runPlatform(ctx, 'peek', {
      sendConfig,
      nativeCommit,
      ...ctx.transport,
      ...(ctx.platform === 'meta' ? {metaLayout: metaLayoutPrefs} : {}),
    });
    if (!peek || !foreground(ctx) || ctx.nativeReply || seq !== ctx.status.switchSeq) return;
    if (ctx.platform === 'zalo' && evaluateZaloRecovery(ctx, peek)) return;
    if (ctx.platform === 'meta' && peek.metaLayoutUpdate && typeof peek.metaLayoutUpdate === 'object') {
      try {
        updateMetaLayoutPrefs(peek.metaLayoutUpdate, {sourceCtx: ctx});
      } catch {
        // Ignore malformed layout update from Meta page.
      }
    }
    const approved = ctx.account?.status === 'active' && ctx.account.waJid === peek.waJid;
    for (const job of approved ? peek.outgoing || [] : []) {
      if (job.waJid === peek.waJid) void translateOutgoing(ctx, job);
    }
    const switched = config === sendTranslateConfig && observeChat(ctx, peek);
    const edited = !switched && ctx.draftRevision !== undefined && peek.draftRevision !== ctx.draftRevision;
    ctx.draftRevision = peek.draftRevision;
    if (switched) ctx.nextActivity = 0;
    if (approved && edited && peek.composerText && ctx.chat?.threadId && Date.now() >= (ctx.nextActivity ?? 0)) {
      ctx.nextActivity = Date.now() + 1500;
      void ctx.request('threads/' + ctx.chat.threadId + '/activity', {kind: 'typing'})
        .catch(() => broadcast('syncNotice', '未能暂停会话提醒，请检查网络'));
    }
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
    if (approved && ctx.platform === 'whatsapp' && peek.clearRequest && !switched) {
      await clearNativeAndSubmit(ctx, peek.clearRequest);
      return;
    }
    if (approved) ctx.drafts.update(peek, config, ctx.chat, immediate);
    const elapsed = Date.now() - ctx.lastPoll;
    const syncRev = peek.syncRevision ?? peek.revision;
    if (switched || queuedRetry || elapsed >= 10000 ||
      ((ctx.syncRevision !== syncRev || ctx.waState !== peek.waState) && elapsed >= 100)) {
      ctx.syncRevision = syncRev;
      ctx.waState = peek.waState;
      if (current === ctx) void refresh(elapsed >= 10000);
    }
  }

  function isCurrent(ctx) {
    return current === ctx && !ctx.page.isDestroyed() && !win.isDestroyed();
  }

  function foreground(ctx) {
    return !suspended && isCurrent(ctx) && ctx.visible && win.isVisible() && !win.isMinimized() && win.isFocused();
  }

  function pauseDrafts(ctx) {
    clearTimeout(ctx.wakeTimer);
    ctx.wakeTimer = null;
    ctx.drafts.cancel();
  }

  function pause(ctx) {
    clearTimeout(ctx.timer);
    ctx.timer = null;
    pauseDrafts(ctx);
  }

  function wakeSoon(ctx, ms = 12) {
    if (!foreground(ctx) || ctx.wakeTimer) return;
    ctx.wakeTimer = setTimeout(() => {
      ctx.wakeTimer = null;
      if (current === ctx && !ctx.page.isDestroyed() && !ctx.page.isLoadingMainFrame()) void tick(ctx);
    }, ms);
  }

  async function tick(ctx) {
    if (!isCurrent(ctx)) return;
    if (ctx.ticking) {
      ctx.tickPending = true;
      return;
    }
    clearTimeout(ctx.timer);
    ctx.timer = null;
    ctx.ticking = true;
    ctx.tickPending = false;
    try {
      if (!ctx.page.isLoadingMainFrame()) {
        if (foreground(ctx)) await heartbeat(ctx);
        else if (Date.now() - ctx.lastPoll >= 10000) void refresh(true);
      }
    } catch {
      if (isCurrent(ctx) && Date.now() - ctx.lastPoll >= 10000) void refresh();
    } finally {
      ctx.ticking = false;
      if (isCurrent(ctx)) {
        clearTimeout(ctx.timer);
        if (ctx.tickPending && foreground(ctx)) {
          ctx.tickPending = false;
          ctx.timer = setTimeout(() => void tick(ctx), 10);
        } else {
          ctx.tickPending = false;
          const shown = win.isVisible() && !win.isMinimized() && ctx.visible;
          const delay = foreground(ctx) ? 80 : shown ? 350 : 1500;
          ctx.timer = setTimeout(() => void tick(ctx), delay);
        }
      }
    }
  }

  async function dispose(ctx) {
    if (viewsByKey.get(ctx.key) === ctx) viewsByKey.delete(ctx.key);
    refreshTrayUnread();
    if (current === ctx) current = null;
    pause(ctx);
    cancelCtxTranslations(ctx);
    ctx.visible = false;
    ctx.view.setVisible(false);
    if (ctx.platform === 'zalo') void runZalo(ctx.page, 'backgroundHidden', true).catch(() => {});
    ctx.controller.abort();
    for (const child of ctx.childWindows) {
      if (!child.isDestroyed()) child.destroy();
    }
    if (!win.isDestroyed()) win.contentView.removeChildView(ctx.view);
    if (!ctx.page.isDestroyed()) ctx.page.close({waitForBeforeUnload: false});
    if (ctx.running) await ctx.running;
    ctx.queue?.close();
    ctx.queue = null;
    ctx.drafts.cache.clear();
    ctx.threadsByPeer.clear();
    ctx.forceTranslateIds.clear();
    ctx.chat = ctx.account = ctx.owner = null;
    ctx.status = idleStatus();
  }

  async function hasOutgoing(ctx) {
    if (!ctx) return (await Promise.all([...viewsByKey.values()].map(hasOutgoing))).some(Boolean);
    if (!ctx.activated || ctx.page.isDestroyed() || ctx.status.waState === 'error') return false;
    const metaUnready = ctx.platform === 'meta' && !ctx.owner && ['loading', 'login'].includes(ctx.status.waState);
    if (ctx.page.isLoadingMainFrame()) return !metaUnready;
    return runPlatform(ctx, 'hasOutgoing').catch(() => !metaUnready);
  }

  // Work that exists only in the slot's local storage and is deleted together with it: messages
  // read from the page but not uploaded yet, and unsent text or failed sends still in the page.
  async function pendingSlotWork(platform, slot, existing) {
    const unsynced = countQueuedSlotWork(slotQueueDirs(root, identity, platform, slot, existing?.queue?.dir));
    if (unsynced) return `该账号还有 ${unsynced} 项消息或附件没同步到服务器`;
    if (existing && existing.status.waState === 'ready' && existing.owner && await hasOutgoing(existing)) {
      return '该账号还有消息没发出去，或有发送失败的记录';
    }
    return '';
  }

  function activate(ctx) {
    checkView(ctx);
    const old = current;
    if (old && old !== ctx) {
      pause(old);
      if (old.observation) old.observation.visible = false;
      old.visible = false;
      old.view.setVisible(false);
      for (const child of old.childWindows) if (!child.isDestroyed()) child.destroy();
      if (old.platform === 'zalo') void runPlatform(old, 'backgroundHidden', true).catch(() => {});
    }
    current = ctx;
    blockedStatus = null;
    ctx.activated = true;
    ctx.lastActivatedAt = Date.now();
    activePlatform = ctx.platform;
    activeSlotByPlatform[ctx.platform] = ctx.status.slot;
    ctx.status = {...ctx.status, generation, switchSeq: ++switchSeq, revision: 0};
    if (layout?.visible) {
      layout = {...layout, platform: ctx.platform};
      shellLayout = layout;
    }
    setChat(ctx, ctx.chat);
    resize();
    scheduleBackground();
    if (viewsByKey.size > maxLiveViews) void trimPool();
    return ctx.status;
  }

  async function trimPool() {
    const candidates = [...viewsByKey.values()].filter(ctx => ctx !== current)
      .sort((a, b) => a.lastActivatedAt - b.lastActivatedAt || (a.status.switchSeq ?? 0) - (b.status.switchSeq ?? 0));
    for (const ctx of candidates) {
      if (viewsByKey.size <= maxLiveViews) break;
      const seq = ctx.status.switchSeq;
      if (ctx === current || await hasOutgoing(ctx)) continue;
      if (ctx === current || ctx.status.switchSeq !== seq || viewsByKey.get(ctx.key) !== ctx
        || viewsByKey.size <= maxLiveViews) continue;
      await dispose(ctx);
      if (current) update(current, {});
    }
  }

  function enterSlotRecovery(platform, slot, error, existingCtx = null, foregroundSwitch = true) {
    const recovery = {
      reason: error.code,
      message: error.message || '账号绑定异常，请解除绑定并重新登录',
      slot,
      platform,
    };
    const ctx = existingCtx ?? viewsByKey.get(viewKey(platform, slot)) ?? null;
    const accountStatus = error.code === 'account_disabled' || error.code === 'binding_mismatch' ? 'disabled' : 'unknown';
    const shouldReplaceCurrent = foregroundSwitch || !current || current === ctx
      || (activePlatform === platform && activeSlotByPlatform[platform] === slot);
    if (ctx && viewsByKey.get(ctx.key) === ctx) {
      void dispose(ctx);
    }
    if (!shouldReplaceCurrent && current) {
      update(current, {});
      return current.status;
    }
    if (current) {
      pause(current);
      if (current.observation) current.observation.visible = false;
      current.visible = false;
      current.view.setVisible(false);
      for (const child of current.childWindows) if (!child.isDestroyed()) child.destroy();
      current = null;
    }
    activePlatform = platform;
    activeSlotByPlatform[platform] = slot;
    const slots = [...(slotsByPlatform[platform] ?? [slot])];
    blockedStatus = {
      ...emptyStatus(slot, slots, platform),
      waState: 'error',
      accountStatus,
      lastError: recovery.message,
      slotRecovery: recovery,
      generation,
      switchSeq: ++switchSeq,
      revision: 1,
      activeChat: null,
      liveViews: liveViews(),
      slotsByPlatform: slotsSnapshot(),
    };
    broadcast('activeChat', null);
    broadcast('status', blockedStatus);
    broadcast('syncNotice', recovery.message);
    return blockedStatus;
  }

  function revalidate(ctx) {
    if (ctx.rechecking) return;
    const {boundAccount, owner} = ctx;
    ctx.rechecking = Promise.resolve().then(async () => {
      await verifySession(ctx.identity.generation);
      checkView(ctx);
      if (boundAccount !== ctx.boundAccount) return;
      if (boundAccount) await verifyBinding(ctx.identity, ctx.platform, boundAccount, false, ctx);
      if (owner !== ctx.owner) return;
      if (ctx.status.waState === 'ready' && ctx.status.waJid) await verifyAccount(ctx, ctx.status);
      ctx.bindingVerifiedAt = Date.now();
    }).catch(error => {
      if (viewsByKey.get(ctx.key) !== ctx) return;
      if (error instanceof SlotRecoveryError) {
        enterSlotRecovery(error.platform, error.slot, error, ctx, ctx === current);
        return;
      }
      if ([401, 403].includes(error.status)) return resetSession();
      if (boundAccount !== ctx.boundAccount || owner !== ctx.owner) return;
      ctx.account = null;
      ctx.bindingVerifiedAt = undefined;
      update(ctx, {lastError: error.message, accountStatus: 'unknown'});
    }).finally(() => { ctx.rechecking = null; });
  }

  function reusable(ctx) {
    return ctx && !ctx.page.isDestroyed() && ctx.status.waState !== 'error';
  }

  function switchPlatform(raw, request = switchRequest) {
    const platform = normalizeDesktopPlatform(raw);
    if (!platform) throw new Error('平台无效');
    const slots = slotsByPlatform[platform] ?? ['primary'];
    const target = activeViewForPlatform(platform);
    const candidate = target?.status.slot ?? activeSlotByPlatform[platform];
    const slot = slots.includes(candidate) ? candidate : (slots[0] ?? 'primary');
    if (activeSlotByPlatform[platform] !== slot) activeSlotByPlatform[platform] = slot;
    return switchSlot(slot, false, platform, request);
  }

  async function switchSlot(slot, add = false, platform = activePlatform, request = switchRequest) {
    if (typeof slot !== 'string') throw new Error('请选择已有账号分区');
    const target = !add && viewsByKey.get(viewKey(platform, slot));
    if (reusable(target)) {
      const stale = !target.activated || target.bindingVerifiedAt === undefined || Date.now() - target.bindingVerifiedAt >= 30000;
      // A hidden page still navigating has no usable content. Recheck before its first exposure.
      if (!target.activated && !target.loaded && target.boundAccount) {
        try {
          await verifyBinding(target.identity, platform, target.boundAccount, false, target);
        } catch (error) {
          if (error instanceof SlotRecoveryError) {
            return enterSlotRecovery(error.platform, error.slot, error, target);
          }
          throw error;
        }
        target.bindingVerifiedAt = Date.now();
        if (request !== switchRequest) return current?.status;
        return activate(target);
      }
      const status = current === target ? target.status : activate(target);
      if (stale) revalidate(target);
      return status;
    }
    let ctx;
    try {
      ctx = await createHidden(platform, slot, add);
    } catch (error) {
      if (error instanceof SlotRecoveryError) {
        if (request !== switchRequest) return current?.status ?? blockedStatus ?? idleStatus();
        return enterSlotRecovery(error.platform, error.slot, error);
      }
      throw error;
    }
    checkView(ctx);
    if (request !== switchRequest) {
      update(ctx, {});
      if (viewsByKey.size > maxLiveViews) void trimPool();
      return current?.status;
    }
    return activate(ctx);
  }

  function createHidden(platform, slot, add = false, prewarm = false) {
    const key = viewKey(platform, slot);
    if (creating.has(key)) return creating.get(key);
    const task = buildView(platform, slot, add, prewarm).finally(() => {
      if (creating.get(key) === task) creating.delete(key);
    });
    creating.set(key, task);
    return task;
  }

  async function verifyBinding(owner, platform, boundAccount, prewarm = false, ctx, slotHint = null) {
    const request = chatClient(tradeKitSession, owner.origin, sessionController.signal);
    const {accounts} = await request('accounts?platform=' + platform);
    checkGeneration(owner.generation);
    if (ctx) {
      checkView(ctx);
      if (ctx.boundAccount !== boundAccount) throw new Error('聊天账号已切换');
    }
    const account = accounts.find(a => a.id === boundAccount && a.memberId === owner.memberId);
    if (account?.status === 'active' || (!prewarm && account?.status === 'pending')) return;
    const slot = ctx?.status.slot ?? slotHint ?? activeSlotByPlatform[platform] ?? 'primary';
    if (prewarm) throw new Error('账号已停用或已转派，请联系管理员');
    throw new SlotRecoveryError('binding_mismatch', platform, slot, '该分区绑定的账号已停用或已转派，请解除绑定并重新登录');
  }

  function applyZaloRecoveryDecision(ctx, decision) {
    if (viewsByKey.get(ctx.key) !== ctx) return false;
    if (decision.action === 'reload' && !ctx.page.isDestroyed()) {
      ctx.loaded = false;
      ctx.observation = null;
      clearTimeout(ctx.timer);
      ctx.drafts.cancel();
      setChat(ctx, null);
      update(ctx, {waState: 'loading', lastError: ''});
      if (ctx === current && decision.notice) broadcast('syncNotice', decision.notice);
      void ctx.page.loadURL(decision.targetUrl || zaloOrigin).catch(error => {
        if (error?.code !== 'ERR_ABORTED') handleZaloProcessFailure(ctx, 'did-fail-load');
      });
      return true;
    }
    if (decision.action === 'exhausted') {
      ctx.loaded = false;
      ctx.bindingVerifiedAt = undefined;
      clearTimeout(ctx.timer);
      ctx.drafts.cancel();
      setChat(ctx, null);
      const message = decision.message || 'Zalo 页面多次异常，请点击「刷新页面」或「重新扫码」';
      update(ctx, {waState: 'error', lastError: message});
      if (ctx === current) broadcast('syncNotice', message);
      return true;
    }
    return false;
  }

  function evaluateZaloRecovery(ctx, snapshot) {
    if (ctx.platform !== 'zalo' || !ctx.zaloRecovery || viewsByKey.get(ctx.key) !== ctx) return false;
    const decision = ctx.zaloRecovery.evaluateObservation(snapshot);
    return applyZaloRecoveryDecision(ctx, decision);
  }

  function handleZaloProcessFailure(ctx, kind) {
    if (ctx.platform !== 'zalo' || !ctx.zaloRecovery || viewsByKey.get(ctx.key) !== ctx) return;
    const decision = ctx.zaloRecovery.evaluateProcessFailure(kind);
    if (applyZaloRecoveryDecision(ctx, decision)) return;
    ctx.loaded = false;
    ctx.bindingVerifiedAt = undefined;
    clearTimeout(ctx.timer);
    ctx.drafts.cancel();
    setChat(ctx, null);
    const message = decision.action === 'cooldown'
      ? 'Zalo 页面连接中断，请点击「刷新页面」或「重新扫码」'
      : (decision.message || 'Zalo 加载失败，请点击「刷新页面」或「重新扫码」');
    update(ctx, {waState: 'error', lastError: message});
    if (ctx === current) broadcast('syncNotice', message);
  }

  async function buildView(platform, slot, add, prewarm) {
    const owner = identity;
    const slots = slotsByPlatform[platform];
    if (!add && !slots.includes(slot)) throw new Error('请选择已有账号分区');
    const meta = platform === 'meta';
    const zalo = platform === 'zalo';
    const partition = scopedPartitionForSlot(owner, slot, platform);
    const bindingFile = join(root, memberNamespace(owner), platform + '-' + slot + '.account');
    const boundAccount = existsSync(bindingFile) ? readFileSync(bindingFile, 'utf8') : null;
    const key = viewKey(platform, slot);
    if (prewarm && (!boundAccount || viewsByKey.has(key))) throw new Error('没有可预热的账号');
    if (boundAccount !== null) await verifyBinding(owner, platform, boundAccount, prewarm, null, slot);
    const ses = session.fromPartition(partition);
    await guardSession(ses, {platform});
    checkGeneration(owner.generation);
    const previous = viewsByKey.get(key);
    if (previous) {
      if (reusable(previous)) return previous;
      if (await hasOutgoing(previous)) throw new Error('还有消息待处理，请先完成发送或删除失败记录');
      checkGeneration(owner.generation);
      await dispose(previous);
      checkGeneration(owner.generation);
    }
    if (add) {
      writeFileSync(slotFiles[platform], JSON.stringify([...slots, slot]));
      slots.push(slot);
    }
    const view = new WebContentsView({webPreferences: {...chatViewPreferences, session: ses}});
    view.setVisible(false);
    const page = view.webContents;
    const controller = new AbortController();
    const ctx = {
      key, platform, view, page, lastActivatedAt: 0, bindingVerifiedAt: Date.now(), childWindows: new Set(), controller, chat: null,
      status: emptyStatus(slot, slots, platform, slotAliasFor(platform, slot)),
      identity: owner, bindingFile, boundAccount, visible: false,
      transport: meta ? {observeMs: config.metaObserveMs, cooldownMs: config.metaCooldownMs} : undefined,
      zaloRecovery: zalo ? createZaloRecoveryTracker(config.zaloRecovery) : null,
    };
    ctx.request = viewRequest(ctx);
    ctx.forceTranslateIds = new Set();
    ctx.threadsByPeer = new Map();
    ctx.account = null;
    ctx.lastPoll = 0;
    ctx.drafts = new DraftTranslateController(
      (path, body, signal) => viewRequest(ctx, AbortSignal.any([signal, controller.signal]))(path, body),
      payload => {
        if (foreground(ctx)) void runPlatform(ctx, 'floatingBar', payload).catch(() => ctx.drafts.cancel());
      },
    );
    viewsByKey.set(key, ctx);
    applyZoom(page);
    guardPage(page, meta ? {platform, session: ses, onChildWindow(child) {
      if (current !== ctx || !ctx.visible) return child.destroy();
      ctx.childWindows.add(child);
      child.once('closed', () => ctx.childWindows.delete(child));
    }} : zalo ? {platform: 'zalo', session: ses} : waOrigin, () => ctx === current && ctx.visible && win.isVisible());
    win.contentView.addChildView(view);
    const failed = () => {
      if (viewsByKey.get(key) !== ctx) return;
      ctx.loaded = false;
      ctx.bindingVerifiedAt = undefined;
      clearTimeout(ctx.timer);
      ctx.drafts.cancel();
      setChat(ctx, null);
      const label = meta ? 'Meta Business' : zalo ? 'Zalo' : 'WhatsApp';
      update(ctx, {waState: 'error', lastError: label + ' 加载失败，请重试'});
    };
    page.on('render-process-gone', () => {
      if (zalo && viewsByKey.get(key) === ctx && !page.isDestroyed()) {
        handleZaloProcessFailure(ctx, 'render-process-gone');
        return;
      }
      failed();
    });
    page.on('destroyed', failed);
    if (zalo) {
      page.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
        if (viewsByKey.get(key) !== ctx || shouldIgnoreZaloLoadFailure({errorCode, errorDescription, isMainFrame})) return;
        handleZaloProcessFailure(ctx, 'did-fail-load');
      });
      page.on('unresponsive', () => {
        if (viewsByKey.get(key) !== ctx) return;
        handleZaloProcessFailure(ctx, 'unresponsive');
      });
      page.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (viewsByKey.get(key) !== ctx || isInPlace || !isMainFrame) return;
        ctx.zaloRecovery?.noteNavigationStart();
      });
    }
    page.on('dom-ready', () => {
      if (viewsByKey.get(key) !== ctx) return;
      applyZoom(page);
      if (zalo) void runZalo(page, 'boot').catch(() => {});
      if (meta) {
        void page.insertCSS?.(META_DARK_CSS, {cssOrigin: 'user'})?.catch(() => {});
        void runMeta(page, 'boot', {
          sendConfig: sendTranslateConfig,
          background: !foreground(ctx),
          metaLayout: metaLayoutPrefs,
        }).catch(() => {});
      }
    });
    if (meta) {
      const remember = (_event, url = page.getURL(), isMainFrame = true) => {
        if (viewsByKey.get(key) !== ctx || !isMainFrame) return;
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
    const syncTitleUnread = title => {
      if (viewsByKey.get(key) !== ctx) return;
      const unreadCount = parseUnreadCountFromTitle(title);
      if ((ctx.status.unreadCount ?? 0) !== unreadCount) {
        update(ctx, {unreadCount});
      }
    };
    page.on('page-title-updated', (_event, title) => syncTitleUnread(title));
    page.on('did-finish-load', () => {
      ctx.observation = null;
      if (viewsByKey.get(key) !== ctx) return;
      ctx.loaded = true;
      syncTitleUnread(page.getTitle?.());
      update(ctx, {});
      if (zalo && !foreground(ctx)) void runZalo(page, 'backgroundHidden', true).catch(() => {});
      if (!isCurrent(ctx)) return;
      applyZoom(page);
      ctx.drafts.cancel();
      void refresh(true);
      void tick(ctx);
    });
    void page.loadURL(meta ? metaUrls[slot] ?? metaEntryUrl : zalo ? zaloOrigin : waOrigin).catch(error => {
      if (error?.code !== 'ERR_ABORTED') {
        if (zalo && viewsByKey.get(key) === ctx) handleZaloProcessFailure(ctx, 'did-fail-load');
        else failed();
      }
    });
    return ctx;
  }

  function scheduleBackground() {
    clearTimeout(prewarmTimer);
    clearTimeout(probeTimer);
    const owner = identity;
    const seq = switchSeq;
    const canStart = () => owner === identity && seq === switchSeq && !foregroundSwitches && current && foreground(current);
    const failed = error => {
      if (owner === identity && [401, 403].includes(error.status)) resetSession();
    };
    const platforms = config.prewarmPlatforms?.length ? config.prewarmPlatforms
      : autoPrewarm ? Object.keys(slotsByPlatform) : [];
    if (platforms.length && maxPrewarmViews > 0) {
      const stagger = config.prewarmStaggerMs ?? 1800;
      const attempted = new Set();
      const prewarm = async () => {
        if (!canStart() || viewsByKey.size >= maxLiveViews
          || [...viewsByKey.values()].filter(ctx => !ctx.activated).length >= maxPrewarmViews) return;
        const dir = join(root, memberNamespace(owner));
        for (const platform of platforms) {
          const selected = activeSlotByPlatform[platform];
          const slots = config.autoPrewarmBoundSlots === false ? [selected]
            : [selected, ...slotsByPlatform[platform].filter(slot => slot !== selected)];
          const slot = slots.find(slot => {
            const key = viewKey(platform, slot);
            return !attempted.has(key) && !viewsByKey.has(key) && !creating.has(key)
              && existsSync(join(dir, platform + '-' + slot + '.account'));
          });
          if (!slot) continue;
          attempted.add(viewKey(platform, slot));
          try {
            await verifySession(owner.generation);
            if (!canStart()) return;
            const ctx = await createHidden(platform, slot, false, true);
            if (!ctx.activated && !foregroundSwitches && owner === identity) update(ctx, {});
            if (viewsByKey.size > maxLiveViews) void trimPool();
          } catch (error) {
            failed(error);
          }
          if (canStart()) prewarmTimer = setTimeout(prewarm, stagger);
          break;
        }
      };
      prewarmTimer = setTimeout(prewarm, config.prewarmDelayMs ?? (autoPrewarm ? stagger : 10000));
    }
    if (config.backgroundProbe) {
      const run = async () => {
        if (owner !== identity || seq !== switchSeq) return;
        probeTimer = setTimeout(run, config.probeIntervalMs ?? 30000);
        if (!canStart() || probing) return;
        const candidates = [...viewsByKey.values()].filter(ctx => ctx !== current && ctx.boundAccount
          && !ctx.visible && !ctx.running && !ctx.ticking && !ctx.page.isDestroyed() && !ctx.page.isLoadingMainFrame());
        const ctx = candidates.sort((a, b) => (a.lastProbe ?? 0) - (b.lastProbe ?? 0))[0];
        if (!ctx) return;
        probing = ctx;
        try {
          await verifySession(owner.generation);
          if (!canStart() || ctx === current || viewsByKey.get(ctx.key) !== ctx || ctx.running || ctx.ticking) return;
          ctx.lastProbe = Date.now();
          ctx.probe = runPlatform(ctx, 'probe').catch(() => null);
          const result = await ctx.probe;
          if (result && ctx !== current && viewsByKey.get(ctx.key) === ctx && ctx.owner
            && (result.waState !== 'ready' || result.waJid !== ctx.owner || result.pageId !== undefined && result.pageId !== ctx.status.pageId)) {
            ctx.bindingVerifiedAt = undefined;
            ctx.account = null;
            setChat(ctx, null);
            update(ctx, {waState: result.waState === 'ready' ? 'loading' : result.waState,
              accountStatus: 'unknown', waJid: '', accountName: ''});
          }
        } catch (error) {
          failed(error);
        } finally {
          ctx.probe = null;
          probing = null;
        }
      };
      probeTimer = setTimeout(run, config.probeIntervalMs ?? 30000);
    }
  }

  shell.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) {
      shellLayout = null;
      resetSession();
    }
  });
  win.on('resize', resize);
  function suspend() {
    suspended = true;
    if (!current) return;
    if (current.observation) current.observation.visible = false;
    pauseDrafts(current);
    if (current.platform === 'zalo') void runZalo(current.page, 'backgroundHidden', true).catch(() => {});
  }
  function resume() {
    suspended = false;
    if (!current || !foreground(current)) return;
    if (current.platform === 'zalo') void runZalo(current.page, 'backgroundHidden', false).catch(() => {});
    if (current.loaded) void tick(current);
  }
  win.on('minimize', suspend);
  win.on('blur', suspend);
  win.on('hide', suspend);
  win.on('focus', resume);
  win.on('restore', resume);

  function serializeSwitch(action) {
    foregroundSwitches++;
    const expected = generation;
    const next = switching.then(() => {
      checkGeneration(expected);
      return action();
    }).finally(() => { if (generation === expected) foregroundSwitches--; });
    switching = next.catch(() => {});
    return next;
  }

  const actions = {
    async setWhatsAppLayout(value, revision) {
      if (revision !== layoutRevision) return;
      const platform = normalizeDesktopPlatform(value?.platform);
      if (platform && platform !== activePlatform) {
        // The first layout can arrive while the new partition is still initializing.
        await switching;
        if (revision !== layoutRevision || platform !== activePlatform || !current) return;
      }
      if (!current && value?.visible) await serializeSwitch(() => switchPlatform(activePlatform));
      if (revision !== layoutRevision || !current) return;
      if (!current.visible && current.status.waState === 'ready') {
        const target = current;
        try {
          await verifyAccount(target, target.status);
        } catch (error) {
          if (error instanceof SlotRecoveryError) {
            enterSlotRecovery(error.platform, error.slot, error, target, revision === layoutRevision && current === target);
            return;
          }
          throw error;
        }
        if (revision !== layoutRevision || current !== target) return;
      }
      layout = value;
      shellLayout = value;
      resize();
      broadcast('activeChat', current.chat);
    },
    async refreshSync() {
      if (!current) {
        const target = normalizeDesktopPlatform(shellLayout?.platform) || activePlatform;
        const status = await serializeSwitch(() => switchPlatform(target));
        if (!layout && shellLayout?.visible && (!shellLayout.platform || shellLayout.platform === activePlatform)) {
          layout = shellLayout;
          resize();
          broadcast('activeChat', current?.chat ?? null);
        }
        return status;
      }
      if (current.status.waState === 'error') return serializeSwitch(() => switchSlot(current.status.slot));
      if (current.queue?.hasQuarantined()) current.queue.retryQuarantined();
      return refresh(true);
    },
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
      if (!ctx) throw new Error('请先打开聊天');
      const {page, chat, platform, status} = ctx;
      const {slot, pageId, switchSeq: seq, generation: sessionId} = status;
      const failure = {ok: false, reason: '请确认当前账号、会话和输入框内容'};
      const target = {platform, slot, pageId, waJid: chat?.waJid, peerJid: chat?.peerJid};
      const matches = () => foreground(ctx) && ctx.visible && !page.isLoadingMainFrame() && ctx.chat === chat
        && ctx.owner === chat.waJid && ctx.status.waJid === chat.waJid && ctx.status.pageId === pageId
        && ctx.status.slot === slot && ctx.status.platform === platform && ctx.status.switchSeq === seq
        && ctx.status.generation === sessionId && generation === sessionId && chat.switchSeq === seq
        && chat.generation === sessionId && ctx.status.waState === 'ready';
      if (!chat || !matches() || typeof input?.text !== 'string' || !input.text.trim()
        || Object.entries(target).some(([key, value]) => input[key] !== undefined && input[key] !== value)) return failure;
      const validDraft = () => input.draftRevision === undefined || input.draftRevision === ctx.draftRevision;
      try {
        const account = await verifyAccount(ctx, status);
        const authorized = () => matches() && account.status === 'active' && ctx.account?.status === 'active'
          && ctx.account.id === account.id && ctx.status.accountStatus === 'active';
        if (!authorized() || !validDraft()) return failure;
        const data = {...target, args: [input.text]};
        if (platform === 'whatsapp' && typeof page.insertText === 'function') {
          page.focus?.();
          const prepared = await runPlatform(ctx, 'prepareFill', data);
          if (!prepared?.ok) return prepared || failure;
          if (!authorized() || !validDraft()) return failure;
          await page.insertText(input.text);
        } else {
          const filled = await runPlatform(ctx, 'fill', data);
          if (!filled?.ok) return filled || failure;
        }
        if (!authorized()) return failure;
        const confirmed = await verifyAccount(ctx, ctx.status);
        if (confirmed.id !== account.id || !authorized()) return failure;
        const verified = await runPlatform(ctx, 'verifyFill', data);
        return authorized() && verified ? verified : failure;
      } catch {
        return {ok: false, reason: '无法填入，请检查当前会话'};
      }
    },
    setWhatsAppZoom(input) {
      const zoom = normalizeWhatsAppZoom(input);
      if (zoom === null) throw new Error('缩放比例无效');
      waZoom = zoom;
      for (const ctx of viewsByKey.values()) applyZoom(ctx.page);
      let existing = {};
      if (existsSync(prefsFile)) {
        try {
          const parsed = JSON.parse(readFileSync(prefsFile, 'utf8'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
        } catch {
          existing = {};
        }
      }
      const tempFile = prefsFile + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(tempFile, JSON.stringify({...existing, waZoom}), {flag: 'wx'});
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
        await Promise.all([...viewsByKey.values()].map(async ctx => {
          cancelCtxTranslations(ctx);
          ctx.forceTranslateIds.clear();
          if (ctx.status.autoTranslateSkipReason) update(ctx, {autoTranslateSkipReason: null});
          if (ctx.status.waState === 'ready') await runPlatform(ctx, 'render', {args: [[], false]});
        }));
      }
      if (enabled) await refresh();
    },
  };

  async function authenticated(action, value, revision) {
    const expected = generation;
    await verifySession(expected);
    checkGeneration(expected);
    try {
      const result = await action(value, revision);
      checkGeneration(expected);
      return result;
    } catch (error) {
      if ((error.status === 401 || error.status === 403) && expected === generation) resetSession();
      throw error;
    }
  }

  function requestView(platform, slot, add = false) {
    const request = ++switchRequest;
    const target = slot === undefined ? activeViewForPlatform(platform)
      : typeof slot === 'string' && viewsByKey.get(viewKey(platform, slot));
    if (!add && reusable(target) && (target.activated || target.loaded)) {
      return switchSlot(target.status.slot, false, platform, request);
    }
    return serializeSwitch(() => authenticated(() => {
      if (request !== switchRequest) return current?.status;
      return slot === undefined ? switchPlatform(platform, request) : switchSlot(slot, add, platform, request);
    }));
  }

  function parseSlotInput(raw, allowEmptySlot = false) {
    const platform = raw && typeof raw === 'object' && raw.platform !== undefined
      ? normalizeDesktopPlatform(raw.platform)
      : activePlatform;
    if (!platform) throw new Error('平台无效');
    const rawSlot = typeof raw === 'string' ? raw : raw?.slot;
    const slot = typeof rawSlot === 'string' && rawSlot.trim()
      ? rawSlot.trim()
      : (allowEmptySlot ? (activeSlotByPlatform[platform] ?? 'primary') : '');
    if (!slot) throw new Error('请选择已有账号分区');
    return {platform, slot};
  }

  function removeSlotAction(raw) {
    const request = ++switchRequest;
    return serializeSwitch(() => authenticated(async () => {
      const {platform, slot} = parseSlotInput(raw, false);
      const owner = identity;
      const slots = slotsByPlatform[platform];
      if (!Array.isArray(slots) || !slots.includes(slot)) throw new Error('未找到该账号分区');
      if (slot === 'primary') throw new Error('主账号不可删除，请使用退出并清空本机登录态');
      const key = viewKey(platform, slot);
      const existing = viewsByKey.get(key);
      const pending = await pendingSlotWork(platform, slot, existing);
      if (pending) throw new Error(`${pending}，请先点“立即同步”或完成发送，再删除该分区`);
      const wasActive = (current && current.key === key)
        || (blockedStatus && blockedStatus.platform === platform && blockedStatus.slot === slot)
        || (activePlatform === platform && activeSlotByPlatform[platform] === slot);
      const activeQueueDir = existing?.queue?.dir;
      if (existing) await dispose(existing);
      await cleanupSlotStorage({
        root, owner, platform, slot, session, metaUrls, metaUrlFile, activeQueueDir,
      });
      const remaining = removeSlotFromStore({slotsByPlatform, slotFiles, platform, slot});
      for (const ctx of viewsByKey.values()) {
        if (ctx.platform === platform) ctx.status = {...ctx.status, slots: [...remaining]};
      }
      if (blockedStatus && blockedStatus.platform === platform && blockedStatus.slot === slot) {
        blockedStatus = null;
      }
      if (activeSlotByPlatform[platform] === slot || !remaining.includes(activeSlotByPlatform[platform])) {
        activeSlotByPlatform[platform] = remaining[0];
      }
      if (wasActive) {
        return switchSlot(remaining[0], false, platform, request);
      }
      if (current) {
        update(current, current.platform === platform ? {slots: [...remaining]} : {});
      } else if (blockedStatus) {
        blockedStatus = {
          ...blockedStatus,
          ...(blockedStatus.platform === platform ? {slots: [...remaining]} : {}),
          revision: (blockedStatus.revision ?? 0) + 1,
          liveViews: liveViews(),
          slotsByPlatform: slotsSnapshot(),
        };
        broadcast('status', blockedStatus);
      }
      refreshTrayUnread();
      return current?.status ?? blockedStatus ?? idleStatus();
    }));
  }

  function reloadSlotAction(raw) {
    const request = ++switchRequest;
    return serializeSwitch(() => authenticated(async () => {
      const {platform, slot} = parseSlotInput(raw, true);
      const slots = slotsByPlatform[platform];
      if (!Array.isArray(slots) || !slots.includes(slot)) throw new Error('未找到该账号分区');
      const key = viewKey(platform, slot);
      const existing = viewsByKey.get(key);
      if (!existing || existing.page.isDestroyed()) {
        if (platform === activePlatform) return switchSlot(slot, false, platform, request);
        return current?.status ?? blockedStatus ?? idleStatus();
      }
      existing.zaloRecovery?.resetForManualAction();
      existing.loaded = false;
      existing.observation = null;
      clearTimeout(existing.timer);
      existing.drafts.cancel();
      setChat(existing, null);
      update(existing, {waState: 'loading', lastError: '', slotRecovery: null});
      if (platform === 'zalo') {
        void existing.page.loadURL(zaloOrigin).catch(error => {
          if (error?.code !== 'ERR_ABORTED' && viewsByKey.get(key) === existing) {
            handleZaloProcessFailure(existing, 'did-fail-load');
          }
        });
      } else if (typeof existing.page.reload === 'function') {
        existing.page.reload();
      } else {
        void existing.page.loadURL(platform === 'meta' ? (metaUrls[slot] ?? metaEntryUrl) : waOrigin).catch(() => {});
      }
      return current?.status ?? blockedStatus ?? idleStatus();
    }));
  }

  function resetSlotAction(raw) {
    const request = ++switchRequest;
    return serializeSwitch(() => authenticated(async () => {
      const {platform, slot} = parseSlotInput(raw, true);
      const owner = identity;
      const slots = slotsByPlatform[platform];
      if (!Array.isArray(slots) || !slots.includes(slot)) throw new Error('未找到该账号分区');
      const key = viewKey(platform, slot);
      const existing = viewsByKey.get(key);
      const activeQueueDir = existing?.queue?.dir;
      const pending = await pendingSlotWork(platform, slot, existing);
      if (pending) {
        const choice = await dialog.showMessageBox(win, {
          type: 'warning', buttons: ['返回处理', '仍然清除并解除绑定'], defaultId: 0, cancelId: 0,
          message: '还有内容没同步到服务器',
          detail: `${pending}，解除绑定会把它们一并清除，清空后找不回来。想保留，请先点“立即同步”，同步完成后再操作。`,
        });
        if (choice.response !== 1) throw new Error('已取消清除本机数据');
      }
      if (existing) await dispose(existing);
      if (blockedStatus && blockedStatus.platform === platform && blockedStatus.slot === slot) {
        blockedStatus = null;
      }
      await cleanupSlotStorage({
        root, owner, platform, slot, session, metaUrls, metaUrlFile, activeQueueDir,
      });
      if (platform === activePlatform) {
        return switchSlot(slot, false, platform, request);
      }
      if (current) {
        update(current, {});
      } else if (blockedStatus) {
        blockedStatus = {
          ...blockedStatus,
          revision: (blockedStatus.revision ?? 0) + 1,
          liveViews: liveViews(),
          slotsByPlatform: slotsSnapshot(),
        };
        broadcast('status', blockedStatus);
      }
      refreshTrayUnread();
      return current?.status ?? blockedStatus ?? idleStatus();
    }));
  }

  function pushMetaLayoutToViews(excludeCtx = null) {
    for (const ctx of viewsByKey.values()) {
      if (ctx === excludeCtx || ctx.platform !== 'meta' || ctx.page.isDestroyed()) continue;
      void runMeta(ctx.page, 'setMetaLayout', metaLayoutPrefs).catch(() => {});
    }
  }

  function updateMetaLayoutPrefs(patch, {sourceCtx = null} = {}) {
    const next = mergeMetaLayoutPrefs(metaLayoutPrefs, patch);
    if (!next) throw new Error('Meta 布局设置无效');
    const changed = next.hideRightSidebar !== metaLayoutPrefs.hideRightSidebar
      || next.listWidthPx !== metaLayoutPrefs.listWidthPx;
    metaLayoutPrefs = next;
    if (changed) {
      try {
        writeMetaLayoutPrefs(prefsFile, metaLayoutPrefs);
      } catch {
        broadcast('syncNotice', 'Meta 布局已生效，未能保存到本机');
      }
      broadcast('metaLayoutPrefs', {...metaLayoutPrefs});
    }
    if (changed || !sourceCtx) pushMetaLayoutToViews(sourceCtx);
    return {...metaLayoutPrefs};
  }

  const handlers = {
    setWindowTheme,
    getAppInfo: () => ({name: 'Vela', platform: process.platform, standalone: Boolean(config.standalone),
      serverOrigin: config.tradeKitOrigin}),
    getDesktopPrefs: () => trayController.getPrefs(),
    saveDesktopPrefs: patch => trayController.savePrefs(patch),
    getMetaLayoutPrefs: () => ({...metaLayoutPrefs}),
    setMetaLayoutPrefs: patch => updateMetaLayoutPrefs(patch),
    syncSlotMetadata: input => {
      trayController.updateSlotMetadata(input);
      const {aliases, companyIds} = sanitizeSlotMetadata(input);
      slotAliases = aliases;
      slotCompanyIds = companyIds;
      let changedAny = false;
      for (const ctx of viewsByKey.values()) {
        if (ctx.page.isDestroyed()) continue;
        const nextAlias = slotAliasFor(ctx.platform, ctx.status.slot);
        const nextCompanyId = slotCompanyIdFor(ctx.platform, ctx.status.slot);
        if ((ctx.status.alias || '') !== nextAlias) {
          ctx.status = {...ctx.status, alias: nextAlias || undefined};
          changedAny = true;
        }
        const desiredLabel = resolveSlotAccountLabel({alias: nextAlias, accountName: ctx.status.accountName || ''});
        const desiredMetaKey = ctx.account?.waJid ? `${ctx.account.waJid}|${desiredLabel}|${nextCompanyId}` : '';
        const metaChanged = Boolean(desiredMetaKey && desiredMetaKey !== ctx.lastSyncedMetaKey);
        const labelNeedsSync = metaChanged && Boolean(nextAlias) && ctx.status.waState === 'ready' && ctx.account
          && shouldSyncAccountLabel({cachedAccount: ctx.account, label: nextAlias, isMeta: ctx.platform === 'meta', hasCustomAlias: true});
        const companyNeedsSync = metaChanged && Boolean(nextCompanyId && ctx.status.waState === 'ready' && ctx.account && ctx.account.companyId !== nextCompanyId);
        if (labelNeedsSync || companyNeedsSync) {
          ctx.accountVerifiedAt = 0;
          if (ctx === current) void refresh(true);
        }
      }
      if (changedAny && current && viewsByKey.get(current.key) === current) {
        const currentAlias = slotAliasFor(current.platform, current.status.slot);
        update(current, {alias: currentAlias || undefined});
      }
    },
    switchPlatform: raw => requestView(normalizeDesktopPlatform(raw)),
    switchSlot: raw => {
      if (raw && typeof raw === 'object') {
        const {platform, slot} = parseSlotInput(raw, false);
        return requestView(platform, slot);
      }
      return requestView(activePlatform, raw ?? null);
    },
    addSlot: () => requestView(activePlatform, randomUUID(), true),
    removeSlot: raw => removeSlotAction(raw),
    resetSlot: raw => resetSlotAction(raw),
    reloadSlot: raw => reloadSlotAction(raw),
    getStatus: () => current?.status ?? blockedStatus ?? idleStatus(),
    resetSession: () => {
      shellLayout = null;
      resetSession();
      refreshTrayUnread();
    },
  };
  const schedulerMethods = [
    'bindServerDevice', 'savePolicyWithDevice', 'saveGrantsWithDevice', 'saveTakeoverWithDevice',
    'triggerOwnRun', 'getSchedulerStatus', 'setSchedulerPaused', 'runBotTidyUpNow',
    'sendReplyDraftNow', 'getAutoSendStatus', 'setAutoSendPaused',
  ];
  const runnerMethods = [...BOT_RUNNER_IPC_METHODS];
  for (const method of [...runnerMethods, ...schedulerMethods]) {
    const name = 'bot' + method[0].toUpperCase() + method.slice(1);
    handlers[name] = async value => {
      const expected = botGeneration;
      const valid = () => expected === botGeneration && !powerBlocks.size && !win.isDestroyed();
      try {
        return await authenticated(async () => {
          if (!valid()) throw new Error();
          ensureRunner();
          if (method === 'revokeDevice') scheduler.stop('cancelled');
          if (method === 'cancelRun') scheduler.cancelActiveRun(value);
          const target = schedulerMethods.includes(method) ? scheduler : bot;
          if (typeof target?.[method] !== 'function') throw new Error('本机暂不支持该操作');
          const result = await target[method](value);
          if (!valid()) throw new Error();
          return result;
        });
      } catch (error) {
        if (error instanceof BotBusyError) throw error;
        if (error instanceof Error && error.message && BOT_PASSTHROUGH_ERROR_METHODS.has(method)) {
          throw error;
        }
        throw new Error('本机智能体不可用，请检查登录和设备状态后重试');
      }
    };
  }
  for (const [name, action] of Object.entries(actions)) {
    handlers[name] = value => {
      if (name === 'setWhatsAppLayout') {
        if (!value?.visible) {
          if (!value?.platform || value.platform === shellLayout?.platform) shellLayout = null;
          if (!value?.platform || value.platform === activePlatform) {
            layoutRevision++;
            layout = null;
            resize();
          }
          return;
        }
        return authenticated(action, value, ++layoutRevision);
      }
      return authenticated(action, value);
    };
  }
  registerHandlers(ipcMain, shell, config.tradeKitOrigin, handlers);

  const cookieChanged = (_event, cookie) => {
    if (cookie.name === 'trade_kit_session') resetSession();
  };
  tradeKitSession.cookies?.on('changed', cookieChanged);
  shell.on('render-process-gone', () => {
    shellLayout = null;
    resetSession();
  });
  let checkingClose = false;
  let canClose = false;
  win.on('close', async event => {
    if (canClose) return;
    if (trayController.shouldMinimizeOnClose(forceQuit)) {
      event.preventDefault();
      win.hide();
      trayController.refreshMenu();
      return;
    }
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
    app.removeListener?.('before-quit', markForceQuit);
    trayController.dispose();
    for (const [event, listener] of powerListeners) powerMonitor?.removeListener(event, listener);
    tradeKitSession.webRequest.onCompleted?.(null);
    tradeKitSession.cookies?.removeListener('changed', cookieChanged);
    resetSession();
    void quit();
  });
  await shell.loadURL(config.serverUrl);
  if (existsSync(join(root, 'bots'))) void authenticated(ensureRunner).catch(() => {});
}

if (process.versions.electron) {
  const electron = await import('electron');
  applyDesktopNetworkSwitches(electron.app);
  if (electron.app.requestSingleInstanceLock()) void start(electron).catch(error => {
    electron.dialog.showErrorBox('Vela 启动失败', error.message);
    electron.app.quit();
  });
  else electron.app.quit();
}
