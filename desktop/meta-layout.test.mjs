import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {
  DEFAULT_META_LAYOUT_PREFS,
  META_CHAT_MIN_WIDTH,
  META_LIST_MAX_WIDTH,
  META_LIST_MIN_WIDTH,
  clampMetaListWidth,
  mergeMetaLayoutPrefs,
  normalizeMetaLayoutPrefs,
} from '../src/chat-desktop-bridge.ts';
import {metaOrigin} from './boundaries.mjs';
import {loadConfig} from './config.mjs';
import {start} from './main.mjs';
import {runMeta} from './meta-adapter.mjs';
import {
  clampMetaListWidthInPage,
  createMetaLayoutController,
  findMetaLayoutTargets,
  isMetaInboxPage,
  readMetaLayoutPrefs,
  scoreMetaConversationList,
  scoreMetaRightSidebar,
  writeMetaLayoutPrefs,
} from './meta-layout.mjs';

function makeTempDir(t, prefix) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 4, retryDelay: 50}));
  return dir;
}

// ===== Minimal Mock DOM for Meta Business Suite Inbox =====

class MockStyle {
  constructor() {
    this._props = new Map();
    this.display = '';
    this.left = '';
    this.top = '';
    this.height = '';
    this.cssText = '';
  }
  setProperty(name, value) {
    this._props.set(name, String(value));
  }
  getPropertyValue(name) {
    return this._props.get(name) ?? '';
  }
  removeProperty(name) {
    this._props.delete(name);
  }
}

class MockElement {
  constructor(tagName, {attrs = {}, text = '', rect = {left: 0, top: 0, width: 0, height: 0}, css = {}, lexical = false} = {}) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.id = attrs.id || '';
    this.className = attrs.class || '';
    this._text = text;
    this._rect = rect;
    this.css = css;
    this.style = new MockStyle();
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.hidden = false;
    this.title = '';
    if (lexical) this.__lexicalEditor = {getEditorState: () => ({toJSON: () => ({root: {children: []}})})};
  }

  get childNodes() {
    return this.children;
  }

  get firstElementChild() {
    return this.children[0] ?? null;
  }

  get nextElementSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
  }

  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur._isRoot) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get textContent() {
    if (!this.children.length) return this._text;
    return this._text + this.children.map(c => c.textContent).join('');
  }

  set textContent(value) {
    this._text = String(value ?? '');
    this.children = [];
  }

  get classList() {
    const getSet = () => new Set(String(this.className || '').split(/\s+/).filter(Boolean));
    return {
      contains: cls => getSet().has(cls),
      add: cls => {
        const s = getSet();
        s.add(cls);
        this.className = [...s].join(' ');
      },
      remove: cls => {
        const s = getSet();
        s.delete(cls);
        this.className = [...s].join(' ');
      },
    };
  }

  appendChild(child) {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  getAttribute(name) {
    if (name === 'id' && this.id) return this.id;
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }

  setAttribute(name, value) {
    const str = String(value);
    if (name === 'id') this.id = str;
    this.attrs.set(name, str);
  }

  removeAttribute(name) {
    if (name === 'id') this.id = '';
    this.attrs.delete(name);
  }

  getBoundingClientRect() {
    if (this.attrs.get('data-vela-meta-hidden-right') === '1') {
      return {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0};
    }
    const widthVar = this.attrs.get('data-vela-meta-list-col') === '1'
      ? parseFloat(this.style.getPropertyValue('--vela-meta-list-width'))
      : NaN;
    const width = Number.isFinite(widthVar) ? widthVar : this._rect.width;
    const left = this._rect.left;
    const top = this._rect.top;
    const height = this._rect.height;
    return {left, top, width, height, right: left + width, bottom: top + height};
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatch(type, event = {}) {
    const ev = {type, preventDefault() { this.defaultPrevented = true; }, defaultPrevented: false, ...event};
    for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
    return ev;
  }

  setPointerCapture(id) {
    this._capturedPointer = id;
  }

  releasePointerCapture() {
    this._capturedPointer = null;
  }

  matchesSingle(selector) {
    const sel = selector.trim();
    if (!sel) return false;
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    const tagMatch = /^([a-z0-9]+)/i.exec(sel);
    if (tagMatch && this.tagName !== tagMatch[1].toUpperCase()) return false;
    for (const attrMatch of sel.matchAll(/\[([^=\]*~]+)(?:(\*?=)"([^"]*)"(\s+i)?)?\]/g)) {
      const [, attrName, op, expected, caseFlag] = attrMatch;
      const actual = this.getAttribute(attrName);
      if (actual === null) return false;
      if (!op) continue;
      const lhs = caseFlag ? actual.toLowerCase() : actual;
      const rhs = caseFlag ? expected.toLowerCase() : expected;
      if (op === '=' && lhs !== rhs) return false;
      if (op === '*=' && !lhs.includes(rhs)) return false;
    }
    return true;
  }

  querySelectorAll(selector) {
    const parts = selector.split(',').map(s => s.trim()).filter(Boolean);
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (parts.some(p => child.matchesSingle(p))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createMockMetaEnv({
  url = 'https://business.facebook.com/latest/inbox/all?asset_id=1001',
  locale = 'zh',
  nestedRightSidebar = false,
  containerWidth = 960,
  listWidth = 310,
  rightWidth = 270,
  includeLoginForm = false,
  emptyInbox = false,
} = {}) {
  const html = new MockElement('html');
  html._isRoot = true;
  const head = new MockElement('head');
  const body = new MockElement('body');
  html.appendChild(head);
  html.appendChild(body);

  const navWidth = 56;
  const chatWidth = containerWidth - listWidth - rightWidth;

  let navCol = null;
  let inboxRow = null;
  let listCol = null;
  let chatCol = null;
  let detailWrapper = null;
  let rightSidebar = null;
  let composer = null;

  if (includeLoginForm) {
    const form = new MockElement('form', {attrs: {id: 'login_form', action: '/login'}});
    form.appendChild(new MockElement('input', {attrs: {type: 'password'}}));
    body.appendChild(form);
  } else if (!emptyInbox) {
    const shell = new MockElement('div', {rect: {left: 0, top: 0, width: navWidth + containerWidth, height: 820}});
    navCol = new MockElement('nav', {rect: {left: 0, top: 0, width: navWidth, height: 820}, text: 'Inbox Posts Insights'});
    inboxRow = new MockElement('div', {rect: {left: navWidth, top: 0, width: containerWidth, height: 820}});

    listCol = new MockElement('div', {
      rect: {left: navWidth, top: 0, width: listWidth, height: 820},
      attrs: {'aria-label': locale === 'zh' ? '收件箱对话列表' : 'Inbox conversations'},
    });
    listCol.appendChild(new MockElement('input', {
      attrs: {type: 'search', placeholder: locale === 'zh' ? '搜索消息' : 'Search messages'},
    }));
    const listBox = new MockElement('div', {attrs: {role: 'list'}});
    listBox.appendChild(new MockElement('div', {attrs: {role: 'listitem'}, text: 'Alice'}));
    listBox.appendChild(new MockElement('div', {attrs: {role: 'listitem'}, text: 'Bob'}));
    listCol.appendChild(listBox);

    const makeRightSidebar = () => {
      const col = new MockElement('div', {
        rect: {left: navWidth + listWidth + chatWidth, top: 0, width: rightWidth, height: 820},
      });
      const labels = locale === 'zh'
        ? ['关于', '查看个人主页', 'Facebook 个人主页', '成效', '数据分享', '潜客阶段', '标签']
        : ['About', 'View profile', 'Facebook profile', 'Activity', 'Data sharing', 'Lead stage', 'Labels'];
      for (const lbl of labels) {
        col.appendChild(new MockElement('div', {text: lbl}));
      }
      return col;
    };

    const makeChatPane = (width) => {
      const pane = new MockElement('div', {
        rect: {left: navWidth + listWidth, top: 0, width, height: 820},
      });
      const header = new MockElement('div', {
        attrs: {'data-pagelet': 'BizInboxDetailViewHeaderSectionWrapper'},
        rect: {left: navWidth + listWidth, top: 0, width, height: 56},
        text: 'Alice',
      });
      composer = new MockElement('div', {
        attrs: {role: 'textbox', contenteditable: 'true'},
        rect: {left: navWidth + listWidth + 16, top: 750, width: width - 32, height: 44},
        lexical: true,
      });
      pane.appendChild(header);
      pane.appendChild(composer);
      return pane;
    };

    if (nestedRightSidebar) {
      detailWrapper = new MockElement('div', {
        attrs: {'data-pagelet': 'BizInboxDetailSectionWrapper'},
        rect: {left: navWidth + listWidth, top: 0, width: chatWidth + rightWidth, height: 820},
      });
      chatCol = makeChatPane(chatWidth);
      rightSidebar = makeRightSidebar();
      detailWrapper.appendChild(chatCol);
      detailWrapper.appendChild(rightSidebar);
      inboxRow.appendChild(listCol);
      inboxRow.appendChild(detailWrapper);
    } else {
      detailWrapper = makeChatPane(chatWidth);
      detailWrapper.setAttribute('data-pagelet', 'BizInboxDetailSectionWrapper');
      chatCol = detailWrapper;
      rightSidebar = makeRightSidebar();
      inboxRow.appendChild(listCol);
      inboxRow.appendChild(detailWrapper);
      inboxRow.appendChild(rightSidebar);
    }

    shell.appendChild(navCol);
    shell.appendChild(inboxRow);
    body.appendChild(shell);
  }

  const parsed = new URL(url);
  const location = {
    href: parsed.href,
    origin: parsed.origin,
    hostname: parsed.hostname,
    pathname: parsed.pathname,
    search: parsed.search,
  };

  const doc = {
    documentElement: html,
    head,
    body,
    cookie: 'c_user=777',
    hidden: false,
    activeElement: null,
    createElement: tag => new MockElement(tag),
    getElementById: id => html.querySelector('#' + id),
    querySelector: sel => html.querySelector(sel),
    querySelectorAll: sel => html.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
    hasFocus: () => true,
  };

  const winListeners = new Map();
  const timers = [];
  const win = {
    document: doc,
    location,
    innerHeight: 820,
    getComputedStyle: el => el.css || {},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(winListeners.get(type) || [])]) fn({type, ...event});
    },
    setTimeout(fn, ms) {
      const entry = {fn, ms, cleared: false};
      timers.push(entry);
      return entry;
    },
    clearTimeout(entry) {
      if (entry) entry.cleared = true;
    },
    flushTimers() {
      const batch = timers.splice(0);
      for (const item of batch) {
        if (!item.cleared) item.fn();
      }
    },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe() {}
      disconnect() {}
    },
  };

  return {doc, win, location, html, head, body, navCol, inboxRow, listCol, chatCol, detailWrapper, rightSidebar, composer};
}

// ===== 1. Default Preferences & Persistence Round-Trip =====

test('Meta layout preferences default to hideRightSidebar=true, listWidthPx=null and round-trip safely alongside other ui-prefs keys', t => {
  const dir = makeTempDir(t, 'vela-meta-layout-prefs-');
  const prefsFile = join(dir, 'ui-prefs.json');

  assert.deepEqual(readMetaLayoutPrefs(prefsFile), DEFAULT_META_LAYOUT_PREFS);
  assert.deepEqual(readMetaLayoutPrefs(prefsFile), {hideRightSidebar: true, listWidthPx: null});

  // Pre-existing keys in ui-prefs.json must survive writeMetaLayoutPrefs.
  writeFileSync(prefsFile, JSON.stringify({
    waZoom: 0.9,
    desktopShellPrefs: {minimizeToTrayOnClose: true, bossHotkeyEnabled: false, bossHotkey: ''},
  }));

  const saved = writeMetaLayoutPrefs(prefsFile, {hideRightSidebar: false, listWidthPx: 265.4});
  assert.deepEqual(saved, {hideRightSidebar: false, listWidthPx: 265});
  assert.deepEqual(readMetaLayoutPrefs(prefsFile), {hideRightSidebar: false, listWidthPx: 265});

  const raw = JSON.parse(readFileSync(prefsFile, 'utf8'));
  assert.equal(raw.waZoom, 0.9);
  assert.equal(raw.desktopShellPrefs.minimizeToTrayOnClose, true);
  assert.deepEqual(raw.metaLayout, {hideRightSidebar: false, listWidthPx: 265});

  // Corrupted file degrades cleanly to defaults.
  writeFileSync(prefsFile, '{broken-json');
  assert.deepEqual(readMetaLayoutPrefs(prefsFile), {hideRightSidebar: true, listWidthPx: null});
});

// ===== 2. Clamping, Normalization & Merging =====

test('clampMetaListWidth & mergeMetaLayoutPrefs enforce min/max bounds and 280px chat floor', () => {
  assert.equal(META_LIST_MIN_WIDTH, 200);
  assert.equal(META_LIST_MAX_WIDTH, 460);
  assert.equal(META_CHAT_MIN_WIDTH, 280);

  // Standard viewport clamping
  assert.equal(clampMetaListWidth(120, 960), 200);
  assert.equal(clampMetaListWidth(260.4, 960), 260);
  assert.equal(clampMetaListWidth(600, 960), 460);
  assert.equal(clampMetaListWidthInPage(120, 960), 200);
  assert.equal(clampMetaListWidthInPage(600, 960), 460);

  // Narrow viewport: containerWidth = 520 => max allowed = 520 - 280 = 240 (chat pane retains >= 280px)
  assert.equal(clampMetaListWidth(360, 520), 240);
  assert.equal(clampMetaListWidthInPage(360, 520), 240);

  // Very narrow viewport: containerWidth = 440 => max allowed = 160 (chat still gets 280px)
  assert.equal(clampMetaListWidth(300, 440), 160);
  // Ultra-narrow viewport: containerWidth = 360 => 360 - 280 = 80 < 120 => silently skip custom width
  assert.equal(clampMetaListWidth(220, 360), null);
  assert.equal(clampMetaListWidthInPage(220, 360), null);

  // Invalid inputs
  assert.equal(clampMetaListWidth(NaN, 960), null);
  assert.equal(clampMetaListWidth('250', 960), null);
  assert.deepEqual(normalizeMetaLayoutPrefs(null), {hideRightSidebar: true, listWidthPx: null});
  assert.deepEqual(normalizeMetaLayoutPrefs({hideRightSidebar: false, listWidthPx: 999}), {hideRightSidebar: false, listWidthPx: 460});

  // Merge validation
  const base = {hideRightSidebar: true, listWidthPx: null};
  assert.deepEqual(mergeMetaLayoutPrefs(base, {hideRightSidebar: false}), {hideRightSidebar: false, listWidthPx: null});
  assert.deepEqual(mergeMetaLayoutPrefs(base, {listWidthPx: 280}), {hideRightSidebar: true, listWidthPx: 280});
  assert.deepEqual(mergeMetaLayoutPrefs({hideRightSidebar: false, listWidthPx: 280}, {listWidthPx: null}), {hideRightSidebar: false, listWidthPx: null});
  assert.equal(mergeMetaLayoutPrefs(base, {}), null);
  assert.equal(mergeMetaLayoutPrefs(base, {hideRightSidebar: 'yes'}), null);
  assert.equal(mergeMetaLayoutPrefs(base, {listWidthPx: -50}), null);
  assert.equal(mergeMetaLayoutPrefs(base, {listWidthPx: '300'}), null);
});

// ===== 3. Right Sidebar Detection, Default Hide & Lossless Restore (ZH + EN, 3-col & nested) =====

for (const locale of ['zh', 'en']) {
  for (const nestedRightSidebar of [false, true]) {
    test(`Right sidebar hidden by default and losslessly restored (${locale}, nested=${nestedRightSidebar})`, () => {
      const env = createMockMetaEnv({locale, nestedRightSidebar});
      const ctrl = createMetaLayoutController({doc: env.doc, win: env.win, loc: env.location});

      const found = ctrl.sync(true);
      assert.equal(found.rightSidebar, env.rightSidebar);
      assert.equal(found.listCol, env.listCol);
      assert.notEqual(found.rightSidebar, env.chatCol);
      assert.notEqual(found.listCol, env.navCol);

      // Default hideRightSidebar=true marks attribute & injects style without removing DOM node
      assert.equal(env.rightSidebar.getAttribute('data-vela-meta-hidden-right'), '1');
      assert.equal(env.rightSidebar.isConnected, true);
      const style = env.doc.getElementById('vela-meta-layout-style');
      assert.ok(style);
      assert.match(style.textContent, /\[data-vela-meta-hidden-right="1"\]\{display:none !important;\}/);

      // Repeated sync while hidden keeps tracking the hidden right sidebar safely
      const resync = ctrl.sync(true);
      assert.equal(resync.rightSidebar, env.rightSidebar);
      assert.equal(env.rightSidebar.getAttribute('data-vela-meta-hidden-right'), '1');

      // Toggling hideRightSidebar=false immediately and losslessly restores right sidebar
      ctrl.setPrefs({hideRightSidebar: false}, {authoritative: true});
      assert.equal(env.rightSidebar.getAttribute('data-vela-meta-hidden-right'), null);
      assert.equal(env.rightSidebar.isConnected, true);

      // Toggling back on hides it again
      ctrl.setPrefs({hideRightSidebar: true}, {authoritative: true});
      assert.equal(env.rightSidebar.getAttribute('data-vela-meta-hidden-right'), '1');

      ctrl.dispose();
    });
  }
}

// ===== 4. Draggable Resizer, Clamping, Jitter Guard, Double-Click Reset & Window Resize =====

test('Conversation list resizer drags smoothly with clamping, commits on pointerup, and resets on dblclick', () => {
  const env = createMockMetaEnv({locale: 'zh', containerWidth: 900, listWidth: 310, rightWidth: 260});
  const committed = [];
  const ctrl = createMetaLayoutController({
    doc: env.doc,
    win: env.win,
    loc: env.location,
    onCommitWidth: width => committed.push(width),
  });

  ctrl.sync(true);
  const resizer = ctrl.getResizer();
  assert.ok(resizer);
  assert.equal(resizer.getAttribute('data-vela-meta-resizer'), '1');
  assert.equal(resizer.getAttribute('role'), 'separator');
  assert.equal(resizer.style.left, `${56 + 310 - 3}px`);

  // Tiny jitter (<2px) should not commit a drag
  resizer.dispatch('pointerdown', {button: 0, clientX: 366, pointerId: 1});
  env.win.dispatch('pointermove', {clientX: 367});
  env.win.dispatch('pointerup', {clientX: 367});
  assert.deepEqual(committed, []);
  assert.equal(env.listCol.getAttribute('data-vela-meta-list-col'), null);

  // Drag left past minWidth => clamped to 200px
  resizer.dispatch('pointerdown', {button: 0, clientX: 366, pointerId: 2});
  assert.equal(resizer.getAttribute('data-dragging'), '1');
  assert.equal(env.html.getAttribute('data-vela-meta-resizing'), '1');
  env.win.dispatch('pointermove', {clientX: 166});
  assert.equal(env.listCol.getAttribute('data-vela-meta-list-col'), '1');
  assert.equal(env.listCol.style.getPropertyValue('--vela-meta-list-width'), '200px');
  env.win.dispatch('pointerup', {clientX: 166});
  assert.equal(resizer.getAttribute('data-dragging'), null);
  assert.equal(env.html.getAttribute('data-vela-meta-resizing'), null);
  assert.deepEqual(committed, [200]);
  assert.deepEqual(ctrl.takePendingUpdate(), {listWidthPx: 200});
  assert.equal(ctrl.takePendingUpdate(), null);

  // Drag right past maxWidth => clamped to 460px
  resizer.dispatch('pointerdown', {button: 0, clientX: 256, pointerId: 3});
  env.win.dispatch('pointermove', {clientX: 800});
  env.win.dispatch('pointerup', {clientX: 800});
  assert.equal(env.listCol.style.getPropertyValue('--vela-meta-list-width'), '460px');
  assert.deepEqual(committed, [200, 460]);

  // Narrow viewport window resize re-clamps rendered width to keep chat >= 280px without mutating saved 460px
  env.inboxRow._rect.width = 560; // max allowed = 560 - 280 = 280
  env.win.dispatch('resize');
  env.win.flushTimers();
  assert.equal(env.listCol.style.getPropertyValue('--vela-meta-list-width'), '280px');
  assert.equal(ctrl.getPrefs().listWidthPx, 460);

  // Restore wide viewport => saved 460px comes back
  env.inboxRow._rect.width = 900;
  env.win.dispatch('resize');
  env.win.flushTimers();
  assert.equal(env.listCol.style.getPropertyValue('--vela-meta-list-width'), '460px');

  // Double-click resets list width to null and removes forced CSS override
  resizer.dispatch('dblclick');
  assert.equal(env.listCol.getAttribute('data-vela-meta-list-col'), null);
  assert.equal(env.listCol.style.getPropertyValue('--vela-meta-list-width'), '');
  assert.deepEqual(committed, [200, 460, null]);
  assert.deepEqual(ctrl.takePendingUpdate(), {listWidthPx: null});

  ctrl.dispose();
  assert.equal(env.doc.querySelector('[data-vela-meta-resizer="1"]'), null);
});

// ===== 5. Defensive Graceful Fallback on Login / Non-Inbox / Unfamiliar DOM =====

test('Defensive fallback never hides chat/composer or throws on login, settings, empty or unfamiliar DOMs', () => {
  // Login page
  const login = createMockMetaEnv({url: 'https://business.facebook.com/login', includeLoginForm: true});
  assert.equal(isMetaInboxPage(login.doc, login.location), false);
  const loginCtrl = createMetaLayoutController({doc: login.doc, win: login.win, loc: login.location});
  assert.doesNotThrow(() => loginCtrl.sync(true));
  assert.equal(loginCtrl.getResizer(), null);
  assert.equal(login.doc.querySelector('[data-vela-meta-hidden-right="1"]'), null);
  loginCtrl.dispose();

  // Empty inbox DOM
  const empty = createMockMetaEnv({emptyInbox: true});
  assert.deepEqual(findMetaLayoutTargets(empty.doc, empty.win), {
    splitRow: null, listCol: null, chatCol: null, rightSidebar: null,
  });
  const emptyCtrl = createMetaLayoutController({doc: empty.doc, win: empty.win, loc: empty.location});
  assert.doesNotThrow(() => emptyCtrl.sync(true));
  assert.equal(emptyCtrl.getResizer(), null);
  emptyCtrl.dispose();

  // Unfamiliar DOM: sibling without right-sidebar labels must NOT be hidden
  const weird = createMockMetaEnv({locale: 'zh'});
  weird.rightSidebar.textContent = 'Random unrelated dashboard widget';
  assert.equal(scoreMetaRightSidebar(weird.rightSidebar), 0);
  assert.equal(scoreMetaConversationList(weird.chatCol), 0);
  assert.equal(scoreMetaRightSidebar(weird.chatCol), 0);
  const weirdCtrl = createMetaLayoutController({doc: weird.doc, win: weird.win, loc: weird.location});
  weirdCtrl.sync(true);
  assert.equal(weird.rightSidebar.getAttribute('data-vela-meta-hidden-right'), null);
  assert.equal(weird.chatCol.getAttribute('data-vela-meta-hidden-right'), null);

  // Navigating away from inbox cleans up resizer & hidden attributes cleanly
  const navEnv = createMockMetaEnv({locale: 'en'});
  const navCtrl = createMetaLayoutController({doc: navEnv.doc, win: navEnv.win, loc: navEnv.location});
  navCtrl.sync(true);
  assert.ok(navCtrl.getResizer());
  assert.equal(navEnv.rightSidebar.getAttribute('data-vela-meta-hidden-right'), '1');
  navEnv.location.pathname = '/latest/settings/account';
  navEnv.location.href = 'https://business.facebook.com/latest/settings/account';
  navEnv.detailWrapper.remove();
  navCtrl.sync(true);
  assert.equal(navCtrl.getResizer(), null);
  assert.equal(navEnv.rightSidebar.getAttribute('data-vela-meta-hidden-right'), null);
  navCtrl.dispose();
  weirdCtrl.dispose();
});

// ===== 6. End-to-End runMeta Injection & Serialization Test =====

test('runMeta injects layout controller, hides right sidebar on boot, toggles via setMetaLayout, and reports drag commits via peek', async () => {
  const env = createMockMetaEnv({locale: 'zh'});
  env.win.performance = {getEntriesByType: () => []};
  env.win.sessionStorage = {getItem: () => null, setItem() {}, removeItem() {}};
  env.win.open = () => null;
  env.win.require = () => { throw new Error('no module'); };

  const context = {
    window: env.win,
    document: env.doc,
    location: env.location,
    URL,
    URLSearchParams,
    Event,
    AbortController,
    setTimeout: env.win.setTimeout.bind(env.win),
    clearTimeout: env.win.clearTimeout.bind(env.win),
    MutationObserver: env.win.MutationObserver,
  };
  env.win.window = env.win;

  const page = {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    mainFrame: {
      url: env.location.href,
      executeJavaScript: script => runInNewContext(script, context),
    },
  };

  await runMeta(page, 'boot', {metaLayout: {hideRightSidebar: true, listWidthPx: null}});
  assert.equal(env.rightSidebar.getAttribute('data-vela-meta-hidden-right'), '1');
  const resizer = env.doc.querySelector('[data-vela-meta-resizer="1"]');
  assert.ok(resizer);

  // Toggle right sidebar visible via setMetaLayout action
  const expanded = await runMeta(page, 'setMetaLayout', {hideRightSidebar: false, listWidthPx: null});
  assert.deepEqual({...expanded}, {hideRightSidebar: false, listWidthPx: null});
  assert.equal(env.rightSidebar.getAttribute('data-vela-meta-hidden-right'), null);

  // Drag resizer inside page and verify peek drains metaLayoutUpdate cleanly
  resizer.dispatch('pointerdown', {button: 0, clientX: 366, pointerId: 9});
  env.win.dispatch('pointermove', {clientX: 306});
  env.win.dispatch('pointerup', {clientX: 306});

  const peek1 = await runMeta(page, 'peek', {metaLayout: {hideRightSidebar: false, listWidthPx: null}});
  assert.deepEqual({...peek1.metaLayoutUpdate}, {listWidthPx: 250});
  const peek2 = await runMeta(page, 'peek', {metaLayout: {hideRightSidebar: false, listWidthPx: 250}});
  assert.equal(peek2.metaLayoutUpdate, null);
  assert.equal(env.listCol.style.getPropertyValue('--vela-meta-list-width'), '250px');
});

// ===== 7. Preload + IPC Main-Process Wiring Verification =====

test('preload exposes getMetaLayoutPrefs, setMetaLayoutPrefs and onMetaLayoutPrefs over tk:* IPC channels', async () => {
  const invoked = [];
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: (channel, arg) => {
      invoked.push([channel, arg]);
      return Promise.resolve({hideRightSidebar: false, listWidthPx: 240});
    },
  });
  let bridge;
  const contextBridge = {
    exposeInMainWorld(key, value) {
      if (key === 'tradeKitDesktop') bridge = value;
    },
  };
  const preloadSrc = readFileSync(join(import.meta.dirname, 'preload.cjs'), 'utf8');
  runInNewContext(preloadSrc, {
    process: {isMainFrame: true, platform: process.platform},
    require: () => ({ipcRenderer, contextBridge}),
  });

  assert.equal(typeof bridge.getMetaLayoutPrefs, 'function');
  assert.equal(typeof bridge.setMetaLayoutPrefs, 'function');
  assert.equal(typeof bridge.onMetaLayoutPrefs, 'function');

  await bridge.getMetaLayoutPrefs();
  await bridge.setMetaLayoutPrefs({hideRightSidebar: false});
  assert.deepEqual(invoked, [
    ['tk:getMetaLayoutPrefs', undefined],
    ['tk:setMetaLayoutPrefs', {hideRightSidebar: false}],
  ]);

  const received = [];
  const off = bridge.onMetaLayoutPrefs(prefs => received.push(prefs));
  ipcRenderer.emit('tk:metaLayoutPrefs', {}, {hideRightSidebar: true, listWidthPx: 260});
  assert.deepEqual(received, [{hideRightSidebar: true, listWidthPx: 260}]);
  off();
  ipcRenderer.emit('tk:metaLayoutPrefs', {}, {hideRightSidebar: false, listWidthPx: null});
  assert.equal(received.length, 1);
  assert.equal(metaOrigin, 'https://business.facebook.com');
});

test('main process IPC persists metaLayoutPrefs in ui-prefs.json, broadcasts updates, and preserves waZoom', async t => {
  const root = makeTempDir(t, 'vela-meta-main-ipc-');
  const origin = 'https://trade.example';
  const handlers = {};
  const events = [];
  const makeSession = () => Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {},
    setCertificateVerifyProc() {},
    setProxy: async () => {},
    getUserAgent: () => 'Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36',
    setUserAgent() {},
    webRequest: {onBeforeRequest() {}, onHeadersReceived() {}, onErrorOccurred() {}, onCompleted() {}},
    cookies: Object.assign(new EventEmitter(), {get: async () => []}),
    fetch: async () => new Response(JSON.stringify({openAccess: false, workspaceId: 'ws1', user: {id: 'u1', role: 'member'}}), {
      status: 200,
      headers: {'content-type': 'application/json'},
    }),
  });
  const sessions = new Map();
  const getSession = part => {
    if (!sessions.has(part)) sessions.set(part, makeSession());
    return sessions.get(part);
  };
  const shell = Object.assign(new EventEmitter(), {
    session: getSession('persist:tradekit'),
    mainFrame: {url: origin + '/chat'},
    setWindowOpenHandler() {},
    isDestroyed: () => false,
    getZoomFactor: () => 1,
    focus() {},
    send: (ch, data) => events.push([ch, data]),
    async loadURL() {},
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: shell,
    contentView: {addChildView() {}, removeChildView() {}},
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true,
    isMinimized: () => false,
    getContentSize: () => [1280, 800],
  });
  t.after(() => win.emit('closed'));

  await start({
    app: {async whenReady() {}, getPath: () => root, quit() {}},
    session: {fromPartition: getSession},
    BrowserWindow: function () { return win; },
    dialog: {async showMessageBox() { return {response: 1}; }},
    WebContentsView: function () { return {webContents: Object.assign(new EventEmitter(), {isDestroyed: () => false, close() {}}), setBounds() {}, setVisible() {}}; },
    ipcMain: {handle: (name, fn) => { handlers[name] = fn; }},
  }, loadConfig([], {LOCALAPPDATA: root, TRADEKIT_SERVER_URL: origin, TRADEKIT_PREWARM_PLATFORMS: ''}));

  const ipc = (name, arg) => handlers['tk:' + name]({sender: shell, senderFrame: shell.mainFrame}, arg);

  assert.deepEqual(await ipc('getMetaLayoutPrefs'), {hideRightSidebar: true, listWidthPx: null});

  const updated = await ipc('setMetaLayoutPrefs', {hideRightSidebar: false, listWidthPx: 275});
  assert.deepEqual(updated, {hideRightSidebar: false, listWidthPx: 275});
  assert.deepEqual(events.filter(([ch]) => ch === 'tk:metaLayoutPrefs').at(-1)?.[1], {hideRightSidebar: false, listWidthPx: 275});

  // Changing WhatsApp zoom must NOT wipe saved metaLayout in ui-prefs.json
  await ipc('setWhatsAppZoom', 1.05);
  const disk = JSON.parse(readFileSync(join(root, 'ui-prefs.json'), 'utf8'));
  assert.equal(disk.waZoom, 1.05);
  assert.deepEqual(disk.metaLayout, {hideRightSidebar: false, listWidthPx: 275});

  // Invalid patch is rejected cleanly
  assert.throws(() => ipc('setMetaLayoutPrefs', {listWidthPx: -10}), /Meta 布局设置无效/);
});
