import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {normalizeDesktopBounds, isSameOriginUrl} from '../src/chat-desktop-bridge.ts';
import {loadConfig} from './config.mjs';
import {guardPage, guardSession, partitionForSlot, registerHandlers, securePreferences, waOrigin} from './boundaries.mjs';
import {LocalQueue, chatClient} from './local-queue.mjs';
import {runWhatsApp} from './wa-adapter.mjs';

async function findThread(request, accountId, peerJid) {
  for (let offset = 0; ; offset += 200) {
    const {threads, hasMore} = await request('threads?accountId=' + encodeURIComponent(accountId) + '&limit=200&offset=' + offset);
    const match = threads.find(t => t.waAccountId === accountId && t.peerJid === peerJid);
    if (match || !hasMore) return match?.id;
  }
}

export async function translateActive(request, chat, snapshot, enabled) {
  const {threadId, peerJid} = chat;
  const incoming = new Map(snapshot.messages.filter(m => m.peerJid === peerJid && m.dir === 'in'
    && !m.deletedAt && /\p{L}/u.test(m.bodyText) && !/\p{Script=Han}/u.test(m.bodyText)
    && [...m.bodyText].length <= 4000).map(m => [m.externalMsgId, m.bodyText]));
  if (!incoming.size) return [];
  const {messages} = await request('threads/' + encodeURIComponent(threadId) + '/messages?limit=60');
  const entries = [];
  let remaining = 4;
  let lastTranslateError = null;
  for (const msg of messages.reverse()) {
    if (!enabled()) break;
    if (msg.threadId !== threadId || msg.direction !== 'in' || msg.deletedAt
      || !incoming.has(msg.externalMsgId) || incoming.get(msg.externalMsgId) !== msg.bodyText) continue;
    let text = msg.translatedLang === 'zh' && msg.translatedText;
    if (!text) {
      if (!remaining) continue;
      remaining--;
      try {
        const response = await request('translate', {mode: 'message', messageId: msg.id, targetLang: 'zh'});
        text = response.translatedText;
      } catch (error) {
        lastTranslateError = error;
        continue;
      }
    }
    if (text) entries.push({dataId: 'false_' + peerJid + '_' + msg.externalMsgId, externalMsgId: msg.externalMsgId, text});
  }
  if (!entries.length && lastTranslateError) throw lastTranslateError;
  return entries;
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

async function start({app, session, BrowserWindow, WebContentsView, ipcMain}) {
  const config = loadConfig();
  await app.whenReady();
  const root = app.getPath('userData');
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
    current.visible = Boolean(layout?.visible === true && rect);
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

  async function poll(ctx) {
    const {page, status, request, controller} = ctx;
    const snapshot = await runWhatsApp(page, 'read');
    if (current !== ctx) return;
    const {waState, waJid, activeChat} = snapshot;
    if (waState !== 'ready' || waJid !== status.waJid) {
      ctx.queue?.close();
      ctx.queue = null;
      setChat(ctx, null);
      update(ctx, {...emptyStatus(status.slot, slots), waState, waJid: waJid || ''});
    }
    if (waState !== 'ready') return;
    ctx.queue ??= new LocalQueue(root, config.tradeKitOrigin, status.slot, waJid);
    if (ctx.chat?.peerJid !== activeChat?.peerJid) setChat(ctx, activeChat);
    const account = await syncSnapshot(snapshot, ctx.queue, request, async source => {
      controller.signal.throwIfAborted();
      const bytes = await runWhatsApp(page, 'media', source);
      return bytes instanceof ArrayBuffer ? Buffer.from(bytes) : null;
    }, accountStatus => {
      const lastError = accountStatus === 'pending' ? '待管理员审批' : accountStatus === 'disabled' ? '账号已停用' : '';
      if (lastError && status.accountStatus !== accountStatus) broadcast('syncNotice', lastError);
      update(ctx, {accountStatus, lastError});
    });
    if (current !== ctx || !account) return;
    update(ctx, {lastSyncAt: new Date().toISOString(), lastError: ''});
    if (!activeChat || activeChat.isGroup) return;
    const threadId = ctx.chat?.threadId ?? await findThread(request, account.id, activeChat.peerJid);
    if (!threadId || current !== ctx) return;
    setChat(ctx, {...activeChat, threadId});
    if (!autoTranslate) return;
    const enabled = () => autoTranslate && current === ctx;
    const entries = await translateActive(request, ctx.chat, snapshot, enabled);
    if (enabled()) await runWhatsApp(page, 'render', {waJid, peerJid: activeChat.peerJid, args: [entries]});
  }

  async function refresh() {
    const ctx = current;
    if (!ctx.running && !ctx.page.isLoadingMainFrame()) {
      ctx.running = poll(ctx).catch(error => {
        if (ctx !== current) return;
        if (ctx.status.lastError !== error.message) broadcast('syncNotice', error.message);
        update(ctx, {lastError: error.message, ...(error.status ? {accountStatus: 'unknown'} : {})});
      }).finally(() => { ctx.running = null; });
    }
    await ctx.running;
    return current?.status;
  }

  function detach() {
    if (!current) return;
    const ctx = current;
    current = null;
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
    current = ctx;
    guardPage(page, waOrigin, () => ctx === current && ctx.visible && win.isVisible());
    win.contentView.addChildView(view);
    resize();
    setChat(ctx, null);
    update(ctx, {});
    const failed = () => {
      setChat(ctx, null);
      update(ctx, {waState: 'error', lastError: 'WhatsApp 加载失败，请重试'});
    };
    page.on('render-process-gone', failed);
    page.on('did-finish-load', () => { if (current === ctx) void refresh(); });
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
        return await runWhatsApp(page, 'fill', {waJid: chat.waJid, peerJid: chat.peerJid, args: [input.text]});
      } catch {
        return {ok: false, reason: '无法填入，请检查当前会话'};
      }
    },
    async setAutoTranslate(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('请检查翻译开关');
      autoTranslate = enabled;
      if (!enabled && current.status.waState === 'ready') await runWhatsApp(current.page, 'render', {args: [[], false]});
      if (enabled) await refresh();
    },
  });
  const timer = setInterval(refresh, 3000);
  win.once('closed', () => {
    clearInterval(timer);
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
