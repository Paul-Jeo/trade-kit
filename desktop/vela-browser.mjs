import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {isSameOriginUrl} from '../src/chat-desktop-bridge.ts';
import {botPath, cleanChromeUserAgent, guardPermissions} from './boundaries.mjs';

const PAGE_CHARS = 6_000;
const LINE_CHARS = 200;
const MAX_BATCH_STEPS = 12;
const HIGH_RISK_COMMERCIAL_RE = /(?:(?:\$|USD|RMB|CNY|EUR|VND|€|¥)\s*\d|\b\d+(?:[.,]\d+)?\s*(?:usd|rmb|cny|eur|vnd|%|off|discount)\b|报价|单价|底价|折扣|银行账号|收款账号|iban|swift|beneficiary|contract|签约|赔付|索赔)/i;

// Bounded O(1) DOM/ARIA interactive snapshot probe inspired by Orca's agent-browser observation script.
export const VELA_SNAPSHOT_SCRIPT = `(scopeSelector, maxItems = 160, maxLabelChars = 120) => {
  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option',
    'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'checkbox', 'radio', 'switch', 'treeitem',
  ]);
  const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY']);
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);
  const MAX_WALKED = 1500;
  let root = document.body || document.documentElement;
  if (typeof scopeSelector === 'string' && scopeSelector.trim()) {
    try {
      const found = document.querySelector(scopeSelector);
      if (!found) return {url: location.href, title: document.title || '', lines: [], count: 0, truncated: false};
      root = found;
    } catch {
      return {url: location.href, title: document.title || '', lines: [], count: 0, truncated: false};
    }
  }
  if (!root) return {url: location.href, title: document.title || '', lines: [], count: 0, truncated: false};

  const clean = (raw, limit = maxLabelChars) => {
    if (typeof raw !== 'string') return '';
    const s = raw.slice(0, limit * 4).replace(/[\\x00-\\x1f\\x7f]+/g, ' ').replace(/\\s+/g, ' ').trim();
    return s.length > limit ? s.slice(0, limit) + '…' : s;
  };
  const visible = el => {
    if (!el || el.hidden || el.getAttribute?.('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle?.(el);
    if (style && (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0)) return false;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
    }
    return true;
  };
  const labelOf = el => {
    for (const attr of ['aria-label', 'placeholder', 'title', 'alt', 'data-testid']) {
      const v = clean(el.getAttribute?.(attr));
      if (v) return v;
    }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const id = el.id;
      if (id) {
        const lbl = document.querySelector('label[for="' + CSS.escape(id) + '"]');
        if (lbl) {
          const v = clean(lbl.textContent);
          if (v) return v;
        }
      }
    }
    return clean(el.textContent);
  };
  const roleOf = el => {
    const r = (el.getAttribute?.('role') || '').toLowerCase();
    if (r) return r;
    const tag = el.tagName;
    if (tag === 'A') return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'TEXTAREA' || el.isContentEditable) return 'textbox';
    if (tag === 'SELECT') return 'combobox';
    if (tag === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['button', 'submit', 'reset'].includes(t)) return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      return 'textbox';
    }
    return 'generic';
  };

  for (const old of document.querySelectorAll('[data-vela-ref]')) old.removeAttribute('data-vela-ref');
  const lines = [];
  let refSeq = 0;
  let walked = 0;
  const queue = [root];
  while (queue.length && walked < MAX_WALKED && refSeq < maxItems) {
    const el = queue.shift();
    if (!el || el.nodeType !== 1 || SKIP_TAGS.has(el.tagName)) continue;
    walked++;
    const role = roleOf(el);
    const interactive = INTERACTIVE_TAGS.has(el.tagName)
      || el.isContentEditable
      || INTERACTIVE_ROLES.has(role)
      || (el.getAttribute?.('tabindex') !== null && Number.parseInt(el.getAttribute('tabindex'), 10) >= 0);
    if (interactive && visible(el)) {
      const ref = 'e' + (++refSeq);
      el.setAttribute('data-vela-ref', ref);
      const label = labelOf(el);
      const val = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')
        ? clean(String(el.value ?? ''), 60)
        : el.isContentEditable ? clean(String(el.textContent ?? ''), 60) : '';
      const disabled = el.disabled || el.getAttribute?.('aria-disabled') === 'true' ? ' [disabled]' : '';
      const parts = [role, label ? JSON.stringify(label) : '', val && val !== label ? 'value=' + JSON.stringify(val) : '', '[ref=' + ref + ']' + disabled].filter(Boolean);
      lines.push(parts.join(' '));
    }
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) queue.push(c);
  }
  const heading = clean(document.querySelector('h1,h2')?.textContent || '', 100);
  return {
    url: location.href,
    title: clean(document.title || '', 120),
    heading,
    lines,
    count: refSeq,
    truncated: walked >= MAX_WALKED || refSeq >= maxItems,
  };
}`;

function clipLine(line) {
  if (line.length <= LINE_CHARS) return line;
  const head = line.slice(0, LINE_CHARS);
  const ref = /\[ref=e\d+\]/.exec(line)?.[0];
  return ref && !head.includes(ref) ? `${head}… ${ref}` : `${head}…`;
}

export function budgetSnapshotLines(lines, full = true) {
  const kept = [];
  let chars = 0;
  let clipped = false;
  for (const raw of lines) {
    const line = clipLine(String(raw ?? ''));
    if (chars + line.length > PAGE_CHARS) {
      clipped = true;
      break;
    }
    if (line !== raw) clipped = true;
    kept.push(line);
    chars += line.length + 1;
  }
  return {lines: kept, full, truncated: clipped || kept.length < lines.length};
}

export function diffSnapshotLines(previousLines, nextLines) {
  if (!Array.isArray(previousLines) || !previousLines.length) {
    return {kind: 'full', ...budgetSnapshotLines(nextLines, true)};
  }
  const prevSet = new Set(previousLines);
  const nextSet = new Set(nextLines);
  const added = nextLines.filter(line => !prevSet.has(line));
  const removed = previousLines.filter(line => !nextSet.has(line));
  if (!added.length && !removed.length) {
    return {kind: 'unchanged', lines: [], removedCount: 0, full: false, truncated: false};
  }
  const combined = [
    ...added.map(l => '+ ' + l),
    ...removed.slice(0, 20).map(l => '- ' + l),
  ];
  const budgeted = budgetSnapshotLines(combined, false);
  return {kind: 'delta', ...budgeted, removedCount: removed.length};
}

export function validateBrowserUrl(raw, blockedOrigins = []) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048 || /[\0\r\n]/.test(raw)) {
    throw new Error('网址无效');
  }
  let url;
  try { url = new URL(raw.trim()); } catch { throw new Error('请输入有效的 http:// 或 https:// 网址'); }
  if (!['https:', 'http:'].includes(url.protocol)) {
    throw new Error('仅支持访问 http:// 或 https:// 网页');
  }
  const host = url.hostname.toLowerCase();
  if (
    ['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0'].includes(host) ||
    host.endsWith('.localhost') ||
    /^127\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^\[?::ffff:127\./.test(host)
  ) {
    throw new Error('禁止通过浏览器工具访问本机回环或元数据地址');
  }
  for (const origin of blockedOrigins) {
    if (origin && isSameOriginUrl(url.href, origin)) {
      throw new Error('禁止通过外部浏览器工具访问 Vela 自身工作台会话');
    }
  }
  return url.href;
}

export function checkChatAutomationGuardrails({
  text,
  accountId,
  peerJid,
  cooldownMap,
  accountUsageMap,
  now = Date.now(),
  cooldownHours = 24,
  maxPerHour = 5,
  maxPerDay = 20,
  allowHighRisk = false,
}) {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean || clean.length > 1200 || clean.includes('\0')) {
    return {ok: false, code: 'invalid_text', reason: '回复正文为空或超出 1200 字上限'};
  }
  if (!allowHighRisk && HIGH_RISK_COMMERCIAL_RE.test(clean)) {
    return {
      ok: false,
      code: 'high_risk_commercial',
      reason: '检测到价格、折扣、收款或合同敏感内容，已拦截自动发送并转为待人工确认草稿',
    };
  }
  const peerKey = `${accountId}:${peerJid}`;
  const lastAt = cooldownMap.get(peerKey) ?? 0;
  const cooldownMs = Math.max(1, cooldownHours) * 3600_000;
  if (lastAt && now - lastAt < cooldownMs) {
    return {ok: false, code: 'peer_cooldown', reason: `该客户在 ${cooldownHours} 小时冷却期内已自动回复过，已阻止重复发送`};
  }
  const stamps = (accountUsageMap.get(accountId) ?? []).filter(ts => now - ts < 86400_000);
  accountUsageMap.set(accountId, stamps);
  const hourCount = stamps.filter(ts => now - ts < 3600_000).length;
  if (hourCount >= maxPerHour) {
    return {ok: false, code: 'hour_limit', reason: `该账号近 1 小时自动回复已达上限（${maxPerHour} 条），已降级为待审草稿`};
  }
  if (stamps.length >= maxPerDay) {
    return {ok: false, code: 'day_limit', reason: `该账号近 24 小时自动回复已达上限（${maxPerDay} 条），已降级为待审草稿`};
  }
  return {ok: true};
}

function selectorExpr(target) {
  if (typeof target !== 'string' || !target.trim() || target.length > 400) {
    throw new Error('目标选择器无效');
  }
  const trimmed = target.trim();
  const refMatch = /^@?(e\d+)$/.exec(trimmed);
  if (refMatch) return `[data-vela-ref="${refMatch[1]}"]`;
  return trimmed;
}

export class VelaBrowserManager {
  constructor({
    BrowserWindow,
    Menu = null,
    session,
    partition,
    blockedOrigins = [],
    chatBridge = null,
    getSystemIdleTime = () => 0,
    screenshotRoot = null,
  } = {}) {
    this.BrowserWindow = BrowserWindow;
    this.Menu = Menu;
    this.session = session;
    this.partition = partition || 'persist:vela-browser-default';
    this.blockedOrigins = blockedOrigins;
    this.chatBridge = chatBridge;
    this.getSystemIdleTime = getSystemIdleTime;
    this.screenshotRoot = screenshotRoot;
    this.spaces = new Map();
    this.peerCooldown = new Map();
    this.accountUsage = new Map();
  }

  syncSpaceWindowChrome(space) {
    const paused = space.state === 'user_control';
    for (const entry of space.pages.values()) {
      if (entry.win.isDestroyed()) continue;
      const baseTitle = `Vela 浏览器 · ${space.name} (${entry.label})`;
      entry.win.setTitle?.(paused ? `[人工接管中 · AI 已暂停] ${baseTitle}` : baseTitle);
      if (this.Menu?.buildFromTemplate) {
        const menu = this.Menu.buildFromTemplate([
          {
            label: paused ? '人工接管中（AI 已暂停）' : 'AI 控制中',
            submenu: [
              {
                label: '人工接管（暂停 AI）',
                enabled: !paused,
                click: () => this.setUserControl(space.name, true),
              },
              {
                label: '交回给 AI 继续',
                enabled: paused,
                click: () => this.setUserControl(space.name, false),
              },
            ],
          },
        ]);
        entry.win.setMenu?.(menu);
        entry.win.setMenuBarVisibility?.(true);
      }
    }
  }

  formatFooter() {
    if (!this.spaces.size) return '[no open browser spaces]';
    const parts = [];
    for (const space of this.spaces.values()) {
      const pages = [...space.pages.values()]
        .filter(p => !p.win.isDestroyed())
        .map(p => `${p.label} ${JSON.stringify(p.title || p.url || 'about:blank')}`);
      parts.push(`${JSON.stringify(space.name)} ${space.state}: ${pages.join(', ') || 'empty'}`);
    }
    return `[${parts.join('; ')}]`;
  }

  listSpaces() {
    const spaces = [];
    for (const space of this.spaces.values()) {
      const pages = [];
      for (const p of space.pages.values()) {
        if (p.win.isDestroyed()) continue;
        pages.push({label: p.label, url: p.win.webContents.getURL() || p.url, title: p.win.webContents.getTitle() || p.title});
      }
      spaces.push({name: space.name, state: space.state, pages});
    }
    return {spaces, footer: this.formatFooter()};
  }

  setUserControl(spaceName, active) {
    const space = this.spaces.get(spaceName);
    if (!space) return {ok: false, error: '未找到指定浏览器空间'};
    space.state = active ? 'user_control' : 'ready';
    this.syncSpaceWindowChrome(space);
    return {ok: true, state: space.state, footer: this.formatFooter()};
  }

  async openPage({space: rawSpace = 'default', url, label, visible = true, manual = false} = {}) {
    const name = String(rawSpace || 'default').trim().slice(0, 64) || 'default';
    const targetUrl = url ? validateBrowserUrl(url, this.blockedOrigins) : null;
    if (!this.BrowserWindow || !this.session) {
      throw new Error('当前环境未提供 Electron 浏览器窗口');
    }
    let space = this.spaces.get(name);
    if (!space) {
      if (this.spaces.size >= 6) throw new Error('已打开过多浏览器空间（上限 6 个），请先关闭不再使用的空间');
      space = {name, state: 'ready', nextPageSeq: 1, pages: new Map()};
      this.spaces.set(name, space);
    }
    if (space.state === 'user_control') {
      return {ok: false, state: 'user_control', error: '用户正在接管该浏览器窗口，请等待交回后再操作', footer: this.formatFooter()};
    }
    let entry = label ? space.pages.get(label) : null;
    if (entry && entry.win.isDestroyed()) {
      space.pages.delete(entry.label);
      entry = null;
    }
    if (!entry) {
      if (space.pages.size >= 8) throw new Error('该空间打开页面已达上限（8 页），请先复用或关闭页面');
      const pageLabel = label && /^p\d{1,3}$/.test(label) ? label : 'p' + space.nextPageSeq++;
      const ses = this.session.fromPartition(this.partition);
      if (ses !== this.browserSession) {
        ses.setUserAgent(cleanChromeUserAgent(ses.getUserAgent()));
        guardPermissions(ses);
        this.browserSession = ses;
      }
      const win = new this.BrowserWindow({
        width: 1220,
        height: 820,
        show: Boolean(visible),
        title: `Vela 浏览器 · ${name} (${pageLabel})`,
        webPreferences: {
          session: ses,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
        },
      });
      const guardUrl = nextUrl => {
        try {
          validateBrowserUrl(nextUrl, this.blockedOrigins);
          return true;
        } catch {
          return false;
        }
      };
      const navigation = (event, legacyUrl) => {
        if (!guardUrl(event.url ?? legacyUrl)) event.preventDefault();
      };
      win.webContents.on?.('will-navigate', navigation);
      win.webContents.on?.('will-redirect', navigation);
      win.webContents.setWindowOpenHandler?.(() => ({action: 'deny'}));
      entry = {label: pageLabel, win, url: '', title: '', lastSnapshotLines: []};
      win.on('closed', () => {
        space.pages.delete(pageLabel);
        if (!space.pages.size) this.spaces.delete(name);
      });
      space.pages.set(pageLabel, entry);
      this.syncSpaceWindowChrome(space);
    } else if (visible && !entry.win.isVisible?.()) {
      entry.win.show?.();
    }
    if (targetUrl) {
      await entry.win.webContents.loadURL(targetUrl);
      entry.url = entry.win.webContents.getURL() || targetUrl;
      entry.title = entry.win.webContents.getTitle() || '';
      entry.lastSnapshotLines = [];
    }
    if (manual) {
      if (entry.win.isMinimized?.()) entry.win.restore();
      entry.win.focus();
      return {ok: true, space: name, page: entry.label};
    }
    const snap = await this.snapshot({space: name, page: entry.label, delta: false});
    return {ok: true, space: name, page: entry.label, ...snap};
  }

  resolvePage(spaceName, pageLabel) {
    const space = this.spaces.get(spaceName || 'default');
    if (!space) throw new Error('未找到指定浏览器空间，请先调用 open');
    if (space.state === 'user_control') throw new Error('用户正在接管该浏览器空间，请等待用户交回');
    const entry = pageLabel ? space.pages.get(pageLabel) : [...space.pages.values()][0];
    if (!entry || entry.win.isDestroyed()) throw new Error('页面已关闭，请重新打开');
    return {space, entry};
  }

  async snapshot({space = 'default', page, delta = false, scopeSelector = ''} = {}) {
    const {entry} = this.resolvePage(space, page);
    const raw = await entry.win.webContents.executeJavaScript(
      `(${VELA_SNAPSHOT_SCRIPT})(${JSON.stringify(scopeSelector)}, 160, 120)`,
      false,
    );
    const lines = Array.isArray(raw?.lines) ? raw.lines : [];
    entry.url = raw?.url || entry.url;
    entry.title = raw?.title || entry.title;
    const diff = delta ? diffSnapshotLines(entry.lastSnapshotLines, lines) : {kind: 'full', ...budgetSnapshotLines(lines, true)};
    entry.lastSnapshotLines = lines;
    return {
      url: entry.url,
      title: entry.title,
      heading: raw?.heading || '',
      snapshot: diff,
      footer: this.formatFooter(),
    };
  }

  async screenshot({space = 'default', page, workDir = this.screenshotRoot} = {}) {
    const {entry} = this.resolvePage(space, page);
    const image = await entry.win.webContents.capturePage();
    const png = image.toPNG();
    const dir = workDir || this.screenshotRoot;
    if (!dir) throw new Error('未配置截图保存目录');
    mkdirSync(dir, {recursive: true});
    const file = botPath(dir, `vela-browser-${entry.label}-${Date.now()}.png`);
    writeFileSync(file, png);
    return {ok: true, path: file, bytes: png.length, footer: this.formatFooter()};
  }

  async runBatch({space = 'default', page, steps = [], workDir} = {}) {
    if (!Array.isArray(steps) || !steps.length || steps.length > MAX_BATCH_STEPS) {
      throw new Error(`批量步骤必须为 1–${MAX_BATCH_STEPS} 步`);
    }
    const {space: sp, entry} = this.resolvePage(space, page);
    const wc = entry.win.webContents;
    const trace = [];
    let finalSnapshot = null;
    for (let i = 0; i < steps.length; i++) {
      if (sp.state === 'user_control') {
        return {ok: false, stoppedAt: i, state: 'user_control', error: '用户接管了浏览器窗口，已暂停后续操作', trace, footer: this.formatFooter()};
      }
      const step = steps[i];
      if (!step || typeof step !== 'object') throw new Error(`第 ${i + 1} 步参数无效`);
      const action = step.action;
      try {
        if (action === 'goto') {
          const url = validateBrowserUrl(step.url, this.blockedOrigins);
          await wc.loadURL(url);
          entry.lastSnapshotLines = [];
          trace.push({step: i, action, ok: true, url});
        } else if (action === 'click') {
          const sel = selectorExpr(step.target);
          const clicked = await wc.executeJavaScript(`(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return false;
            el.scrollIntoView?.({block: 'center', inline: 'center'});
            el.focus?.();
            el.click();
            return true;
          })()`, true);
          if (!clicked) throw new Error(`未找到可点击元素 ${step.target}`);
          await delay(Math.min(1000, Math.max(80, Number(step.settleMs) || 180)));
          trace.push({step: i, action, ok: true, target: step.target});
        } else if (action === 'fill') {
          const sel = selectorExpr(step.target);
          const value = String(step.value ?? '').slice(0, 4000);
          const ok = await wc.executeJavaScript(`(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return false;
            el.scrollIntoView?.({block: 'center'});
            el.focus?.();
            if ('value' in el) {
              const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(el, ${JSON.stringify(value)});
              else el.value = ${JSON.stringify(value)};
              el.dispatchEvent(new Event('input', {bubbles: true}));
              el.dispatchEvent(new Event('change', {bubbles: true}));
            } else if (el.isContentEditable) {
              el.textContent = ${JSON.stringify(value)};
              el.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: ${JSON.stringify(value)}}));
            } else return false;
            return true;
          })()`, true);
          if (!ok) throw new Error(`未找到可填写元素 ${step.target}`);
          trace.push({step: i, action, ok: true, target: step.target});
        } else if (action === 'press') {
          const key = String(step.key || 'Enter').slice(0, 32);
          wc.sendInputEvent?.({type: 'keyDown', keyCode: key});
          wc.sendInputEvent?.({type: 'keyUp', keyCode: key});
          await delay(120);
          trace.push({step: i, action, ok: true, key});
        } else if (action === 'scroll') {
          const dy = Math.max(-3000, Math.min(3000, Number(step.deltaY) || 600));
          await wc.executeJavaScript(`window.scrollBy(0, ${dy}); true;`, false);
          trace.push({step: i, action, ok: true, deltaY: dy});
        } else if (action === 'wait') {
          const ms = Math.max(50, Math.min(8000, Number(step.ms) || 500));
          if (step.target) {
            const sel = selectorExpr(step.target);
            const deadline = Date.now() + ms;
            let matched = false;
            while (Date.now() < deadline) {
              matched = await wc.executeJavaScript(`Boolean(document.querySelector(${JSON.stringify(sel)}))`, false);
              if (matched) break;
              await delay(120);
            }
            if (!matched) throw new Error(`等待元素超时 ${step.target}`);
          } else {
            await delay(ms);
          }
          trace.push({step: i, action, ok: true});
        } else if (action === 'extract') {
          const sel = step.target ? selectorExpr(step.target) : 'body';
          const text = await wc.executeJavaScript(`(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            return el ? String(el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 4000) : '';
          })()`, false);
          trace.push({step: i, action, ok: true, text});
        } else if (action === 'snapshot') {
          finalSnapshot = await this.snapshot({space, page: entry.label, delta: step.delta !== false, scopeSelector: step.scopeSelector});
          trace.push({step: i, action, ok: true, kind: finalSnapshot.snapshot.kind});
        } else if (action === 'screenshot') {
          const shot = await this.screenshot({space, page: entry.label, workDir});
          trace.push({step: i, action, ok: true, path: shot.path});
        } else {
          throw new Error(`不支持的浏览器动作 ${action}`);
        }
      } catch (error) {
        const snap = await this.snapshot({space, page: entry.label, delta: false}).catch(() => null);
        return {
          ok: false,
          stoppedAt: i,
          error: error instanceof Error ? error.message : '浏览器步骤执行失败',
          trace,
          ...(snap ? {snapshot: snap.snapshot, url: snap.url, title: snap.title} : {}),
          footer: this.formatFooter(),
        };
      }
    }
    if (!finalSnapshot) {
      finalSnapshot = await this.snapshot({space, page: entry.label, delta: true});
    }
    return {
      ok: true,
      trace,
      url: finalSnapshot.url,
      title: finalSnapshot.title,
      snapshot: finalSnapshot.snapshot,
      footer: this.formatFooter(),
    };
  }

  closeSpace({space = 'default'} = {}) {
    const entry = this.spaces.get(space);
    if (!entry) return {ok: true, closed: false, footer: this.formatFooter()};
    for (const page of entry.pages.values()) {
      if (!page.win.isDestroyed()) page.win.destroy();
    }
    this.spaces.delete(space);
    return {ok: true, closed: true, footer: this.formatFooter()};
  }

  /**
   * Scheme 1 opt-in Chat View Attach: reuses Vela's logged-in WhatsApp / Zalo / Meta WebContentsView
   * using ONLY read-only peerJid verification + native browser insertText & Enter/Send button click
   * (ZERO private sendTextMsgToChat / _sendMessage hooks, 5 hard safety locks).
   */
  async sendChatViaBrowserAutomation({
    accountId,
    platform,
    waJid,
    peerJid,
    text,
    takeoverPolicy = {},
    allowAutoSwitchChat = false,
    idleThresholdSeconds = 0,
    guardCommercialRisk = true,
    canSend = () => true,
    recheck,
    releaseSignal,
  }) {
    if (idleThresholdSeconds > 0 && this.getSystemIdleTime() < idleThresholdSeconds) {
      return {ok: false, code: 'user_active', deliveryStatus: 'not_sent', retryable: true, reason: '业务员正在操作电脑，暂缓自动发送'};
    }
    if (!this.chatBridge) {
      return {ok: false, code: 'no_chat_bridge', reason: '当前桌面未连接聊天视图桥接'};
    }
    const guard = checkChatAutomationGuardrails({
      text,
      accountId,
      peerJid,
      cooldownMap: this.peerCooldown,
      accountUsageMap: this.accountUsage,
      cooldownHours: takeoverPolicy.cooldownHours ?? 24,
      maxPerHour: takeoverPolicy.maxPerHour ?? 5,
      maxPerDay: takeoverPolicy.maxPerDay ?? 20,
      allowHighRisk: !guardCommercialRisk,
    });
    if (!guard.ok) return guard;

    const local = new AbortController();
    let result;
    try {
      result = await this.chatBridge.sendNativeInLoggedInView({
        accountId, platform, waJid, peerJid, text: text.trim(), allowAutoSwitchChat, idleThresholdSeconds,
        getSystemIdleTime: this.getSystemIdleTime, canSend, recheck, releaseSignal: releaseSignal ?? local.signal,
      });
    } finally { local.abort(); }
    if (result?.ok) {
      const now = Date.now();
      this.peerCooldown.set(`${accountId}:${peerJid}`, now);
      const list = this.accountUsage.get(accountId) ?? [];
      list.push(now);
      this.accountUsage.set(accountId, list);
      return {deliveryStatus: 'confirmed', ...result};
    }
    if (result?.deliveryStatus === 'unknown' || result?.deliveryStatus === 'dispatched_unconfirmed') {
      // Arm peer cooldown when Enter was already dispatched so the agent cannot auto-retry and risk duplicates.
      this.peerCooldown.set(`${accountId}:${peerJid}`, Date.now());
    }
    return result;
  }

  dispose() {
    for (const name of [...this.spaces.keys()]) this.closeSpace({space: name});
  }
}
