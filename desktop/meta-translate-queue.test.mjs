import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {metaOrigin} from './boundaries.mjs';
import {runMeta} from './meta-adapter.mjs';
import {
  createMetaTranslateQueue,
  metaTranslateKey,
  selectViewportTranslateCandidates,
} from './meta-translate-queue.mjs';

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function createFakeClock(startMs = Date.UTC(2026, 9, 1, 12, 0, 0)) {
  let current = startMs;
  let nextId = 1;
  const timers = new Map();
  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextId++;
    const delay = Math.max(0, Number(ms) || 0);
    timers.set(id, {at: current + delay, fn});
    return id;
  };
  const clearTimeoutFn = id => {
    timers.delete(id);
  };
  const advance = async ms => {
    await flushMicrotasks();
    const target = current + Math.max(0, ms);
    for (;;) {
      let earliestId = null;
      let earliest = null;
      for (const [id, entry] of timers) {
        if (entry.at <= target && (!earliest || entry.at < earliest.at)) {
          earliest = entry;
          earliestId = id;
        }
      }
      if (!earliest) break;
      timers.delete(earliestId);
      current = earliest.at;
      earliest.fn();
      await flushMicrotasks();
    }
    current = target;
    await flushMicrotasks();
  };
  return {
    now: () => current,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    advance,
    pendingTimers: () => timers.size,
  };
}

test('burst of 150 historical messages dispatches only viewport/adjacent items newest-first under pacing ceiling', async () => {
  const clock = createFakeClock();
  const dispatched = [];
  let activeHistory = 0;
  let maxObservedHistory = 0;

  // 150 messages stacked vertically (each 50px tall: top = i * 50, bottom = (i + 1) * 50).
  // Viewport shows the bottom 10 messages: y in [7000, 7500], overscan = 100px -> y in [6900, 7600] (indices 138..149 = 12 messages).
  const items = Array.from({length: 150}, (_, i) => ({
    key: `msg-${i}`,
    threadKey: 'meta:page_100',
    top: i * 50,
    bottom: (i + 1) * 50,
    timestampMs: 1_770_000_000_000 + i * 1000,
    orderIndex: i,
    translated: false,
  }));
  const viewport = {top: 7000, bottom: 7500};

  const queue = createMetaTranslateQueue({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    maxConcurrent: 2,
    historyConcurrency: 1,
    historyMinIntervalMs: 1500,
    overscanPx: 100,
    executor: async (item, ctx) => {
      activeHistory++;
      maxObservedHistory = Math.max(maxObservedHistory, activeHistory);
      dispatched.push({key: item.key, priority: ctx.priority, at: clock.now()});
      await new Promise(resolve => clock.setTimeout(resolve, 50));
      activeHistory--;
      return {ok: true, translatedText: '译:' + item.key};
    },
  });

  queue.switchThread('meta:page_100');
  const batch = queue.enqueueViewportBatch('meta:page_100', items, viewport, {priority: 'history'});
  assert.equal(batch.considered, 150);
  // Only visible + 100px overscan (indices 138..149 = 12 items), NOT all 150 historical messages!
  assert.equal(batch.selected, 12);
  assert.equal(batch.enqueued.length, 12);

  await flushMicrotasks();
  // Immediate burst check: only 1 history request dispatched at t=0, newest/bottom-most first!
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].key, 'msg-149');
  assert.equal(dispatched[0].priority, 'history');

  // Advance 1499ms -> still paced, no second history dispatch yet
  await clock.advance(1499);
  assert.equal(dispatched.length, 1);

  // Advance 1ms (t=1500ms) -> second newest visible message dispatches
  await clock.advance(1);
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].key, 'msg-148');

  // Drain all 12 visible messages smoothly
  await clock.advance(20_000);
  assert.equal(dispatched.length, 12);
  assert.equal(maxObservedHistory, 1);
  assert.deepEqual(
    dispatched.map(d => d.key),
    Array.from({length: 12}, (_, idx) => `msg-${149 - idx}`),
  );
  // Verify pacing spacing never violated historyMinIntervalMs (at most 40/min, far under 120/min)
  for (let i = 1; i < dispatched.length; i++) {
    assert.ok(dispatched[i].at - dispatched[i - 1].at >= 1500);
  }
  assert.equal(queue.getStats().dispatchedHistory, 12);
  assert.equal(queue.getStats().queuedHistory, 0);
  queue.dispose();
});

test('debounced scroll rescan translates scrolled-into-view messages on demand and deduplicates already translated items', async () => {
  const clock = createFakeClock();
  const dispatched = [];
  const items = Array.from({length: 20}, (_, i) => ({
    key: `m-${i}`,
    top: i * 100,
    bottom: (i + 1) * 100,
    orderIndex: i,
  }));

  const queue = createMetaTranslateQueue({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    historyMinIntervalMs: 500,
    scrollDebounceMs: 250,
    overscanPx: 0,
    executor: async item => {
      dispatched.push(item.key);
      return {ok: true};
    },
  });

  queue.switchThread('t1');
  // Initial bottom viewport: [1800, 2000] -> m-19, m-18 (m-17 touches edge 1800)
  queue.enqueueViewportBatch('t1', items, {top: 1801, bottom: 2000}, {priority: 'history'});
  await clock.advance(2000);
  assert.deepEqual(dispatched, ['m-19', 'm-18']);

  // Rapid scroll events coalesce into a single debounced scan
  let scanCalls = 0;
  for (let step = 0; step < 5; step++) {
    queue.scheduleScrollRescan(() => {
      scanCalls++;
      queue.enqueueViewportBatch('t1', items, {top: 1501, bottom: 1850}, {priority: 'history', markSeenHistory: false});
    });
    await clock.advance(100);
  }
  assert.equal(scanCalls, 0);
  await clock.advance(250);
  assert.equal(scanCalls, 1);

  await clock.advance(3000);
  // m-18 was already translated and deduplicated; newly visible m-17, m-16, m-15 translate newest-first
  assert.deepEqual(dispatched, ['m-19', 'm-18', 'm-17', 'm-16', 'm-15']);
  assert.ok(queue.getStats().dedupedCount >= 1);
  queue.dispose();
});

test('live incoming message jumps ahead of queued historical messages and promotes queued history items', async () => {
  const clock = createFakeClock();
  const order = [];
  let releaseFirstHistory;

  const queue = createMetaTranslateQueue({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    maxConcurrent: 2,
    historyConcurrency: 1,
    historyMinIntervalMs: 1200,
    executor: async (item, ctx) => {
      order.push(`${ctx.priority}:${item.key}`);
      if (item.key === 'h-3') {
        await new Promise(resolve => { releaseFirstHistory = resolve; });
      }
      return {ok: true};
    },
  });

  queue.switchThread('t1');
  queue.hydrateThread('t1', ['h-1', 'h-2', 'h-3']);
  assert.equal(queue.classifyPriority('t1', 'h-1'), 'history');
  assert.equal(queue.classifyPriority('t1', 'live-new'), 'live');

  queue.enqueue({threadKey: 't1', key: 'h-3', priority: 'history'});
  queue.enqueue({threadKey: 't1', key: 'h-2', priority: 'history'});
  queue.enqueue({threadKey: 't1', key: 'h-1', priority: 'history'});
  await flushMicrotasks();
  // h-3 is in flight, h-2 and h-1 wait in history queue
  assert.deepEqual(order, ['history:h-3']);

  // Brand-new live message arrives while h-3 is in flight -> uses spare concurrency slot immediately!
  const liveRes = queue.enqueue({threadKey: 't1', key: 'live-new', priority: 'live'});
  // Also promote h-1 from history -> live!
  const promotedRes = queue.enqueue({threadKey: 't1', key: 'h-1', priority: 'live'});
  assert.equal(promotedRes.promoted, true);
  await flushMicrotasks();
  await liveRes.promise;
  await promotedRes.promise;
  // Both live messages ran BEFORE queued history h-2!
  assert.deepEqual(order, ['history:h-3', 'live:live-new', 'live:h-1']);

  releaseFirstHistory();
  await clock.advance(2000);
  assert.deepEqual(order, ['history:h-3', 'live:live-new', 'live:h-1', 'history:h-2']);
  queue.dispose();
});

test('switching threads immediately drops stale queued history items and aborts stale in-flight history', async () => {
  const clock = createFakeClock();
  const dispatched = [];
  let staleAborted = false;

  const queue = createMetaTranslateQueue({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    maxConcurrent: 2,
    historyConcurrency: 1,
    historyMinIntervalMs: 1000,
    executor: async (item, ctx) => {
      dispatched.push(`${item.threadKey}:${item.key}`);
      if (item.threadKey === 'thread-A' && item.key === 'a-1') {
        await new Promise((_, reject) => {
          ctx.signal?.addEventListener('abort', () => {
            staleAborted = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          }, {once: true});
        });
      }
      return {ok: true};
    },
  });

  queue.switchThread('thread-A');
  const p1 = queue.enqueue({threadKey: 'thread-A', key: 'a-1', priority: 'history'}).promise;
  const p2 = queue.enqueue({threadKey: 'thread-A', key: 'a-2', priority: 'history'}).promise;
  const p3 = queue.enqueue({threadKey: 'thread-A', key: 'a-3', priority: 'history'}).promise;
  await flushMicrotasks();
  assert.deepEqual(dispatched, ['thread-A:a-1']);

  // Switch to thread-B: a-2 and a-3 are dropped immediately, a-1 is aborted!
  const dropped = queue.switchThread('thread-B');
  assert.equal(dropped, 2);
  assert.equal(staleAborted, true);
  assert.deepEqual(await p1, {ok: false, aborted: true});
  assert.deepEqual(await p2, {ok: false, cancelled: true, reason: 'thread_switched'});
  assert.deepEqual(await p3, {ok: false, cancelled: true, reason: 'thread_switched'});

  // Stale thread-A history enqueued late is also rejected cleanly
  const late = queue.enqueue({threadKey: 'thread-A', key: 'a-4', priority: 'history'});
  assert.equal(late.enqueued, false);
  assert.equal(late.reason, 'stale_thread');

  // New thread-B message dispatches after pacing window cleanly
  const b1 = queue.enqueue({threadKey: 'thread-B', key: 'b-1', priority: 'history'});
  await clock.advance(1000);
  assert.deepEqual(await b1.promise, {ok: true});
  assert.deepEqual(dispatched, ['thread-A:a-1', 'thread-B:b-1']);
  assert.ok(queue.getStats().droppedStaleCount >= 3);
  queue.dispose();
});

test('429 pauses history with Retry-After and exponential backoff without throwing or starving live messages', async () => {
  const clock = createFakeClock();
  const calls = [];
  const rateLimitEvents = [];
  let historyAttempts = 0;

  const queue = createMetaTranslateQueue({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    maxConcurrent: 2,
    historyConcurrency: 1,
    historyMinIntervalMs: 500,
    baseBackoffMs: 2000,
    maxBackoffMs: 16000,
    maxHistory429Retries: 3,
    onRateLimited: info => rateLimitEvents.push(info),
    executor: async (item, ctx) => {
      calls.push({key: item.key, priority: ctx.priority, at: clock.now(), attempt: ctx.attempt});
      if (ctx.priority === 'history') {
        historyAttempts++;
        if (historyAttempts === 1) {
          throw Object.assign(new Error('Too many history requests'), {status: 429, retryAfterSec: 5});
        }
        if (historyAttempts === 2) {
          throw Object.assign(new Error('Still busy'), {status: 429});
        }
      }
      return {ok: true, translatedText: 'ok:' + item.key};
    },
  });

  queue.switchThread('t1');
  const h1 = queue.enqueue({threadKey: 't1', key: 'h-1', priority: 'history'});
  const h2 = queue.enqueue({threadKey: 't1', key: 'h-2', priority: 'history'});
  await flushMicrotasks();

  // Attempt 1 hit 429 with Retry-After: 5s -> history paused for 5000ms, no throw!
  assert.equal(rateLimitEvents.length, 1);
  assert.equal(rateLimitEvents[0].retryAfterMs, 5000);
  assert.equal(queue.getStats().historyPausedUntil, clock.now() + 5000);

  // While history is paused for 5s, a live message arrives and succeeds IMMEDIATELY!
  const live = queue.enqueue({threadKey: 't1', key: 'live-1', priority: 'live'});
  await flushMicrotasks();
  assert.deepEqual(await live.promise, {ok: true, translatedText: 'ok:live-1'});
  assert.equal(calls.filter(c => c.priority === 'live').length, 1);

  // At +4999ms history is still paused
  await clock.advance(4999);
  assert.equal(historyAttempts, 1);

  // At +5000ms history retries h-1, gets second 429 without Retry-After -> exponential backoff 2000 * 2^(2-1) = 4000ms
  await clock.advance(1);
  assert.equal(historyAttempts, 2);
  assert.equal(rateLimitEvents.length, 2);
  assert.equal(rateLimitEvents[1].retryAfterMs, 4000);

  // At +3999ms still paused; at +4000ms recovers cleanly and drains h-1 then h-2!
  await clock.advance(3999);
  assert.equal(historyAttempts, 2);
  await clock.advance(1);
  assert.deepEqual(await h1.promise, {ok: true, translatedText: 'ok:h-1'});
  assert.equal(queue.getStats().consecutiveHistory429, 0);

  await clock.advance(600);
  assert.deepEqual(await h2.promise, {ok: true, translatedText: 'ok:h-2'});
  queue.dispose();
});

test('selectViewportTranslateCandidates handles empty/invalid inputs and preserves metaTranslateKey hygiene', () => {
  assert.equal(metaTranslateKey('t1', ''), '');
  assert.notEqual(metaTranslateKey('t1', 'm1'), metaTranslateKey('t2', 'm1'));
  assert.deepEqual(selectViewportTranslateCandidates(null, null), []);
  const selected = selectViewportTranslateCandidates([
    {key: 'done', top: 100, bottom: 150, translated: true},
    {key: 'off-top', top: -500, bottom: -450},
    {key: 'visible-older', top: 100, bottom: 150},
    {key: 'visible-newer', top: 200, bottom: 260},
    {key: 'off-bottom', top: 1000, bottom: 1050},
  ], {top: 0, bottom: 400}, {overscanPx: 50});
  assert.deepEqual(selected.map(x => x.key), ['visible-newer', 'visible-older']);
});

test('meta-adapter wires MetaTranslateQueue in page context for viewport hydration, live arrival, thread switch and 429 pause', async () => {
  const clock = createFakeClock();
  const pageId = '222';
  let activeThreadFbid = '333';
  const metaOwner = 'meta:111';
  const peerA = 'meta:' + pageId + '_333';
  const peerB = 'meta:' + pageId + '_444';

  class FakeEl {
    constructor(tag, {attrs = {}, text = '', rect = {top: 0, bottom: 50, height: 50, width: 300, left: 0}, css = {}} = {}) {
      this.tagName = tag.toUpperCase();
      this.attrs = new Map(Object.entries(attrs));
      this.textContent = text;
      this._rect = rect;
      this.css = css;
      this.children = [];
      this.parentElement = null;
      this.style = {cssText: ''};
      this.dataset = {};
      this.hidden = false;
      this.className = '';
      this.events = new Map();
      this.scrollHeight = 2000;
      this.clientHeight = 500;
      this.scrollTop = 1500;
    }
    get firstElementChild() { return this.children[0] ?? null; }
    get lastElementChild() { return this.children[this.children.length - 1] ?? null; }
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
    }
    get parentNode() { return this.parentElement; }
    get classList() {
      const has = cls => String(this.className || '').split(/\s+/).includes(cls);
      return {contains: has};
    }
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      child.parentElement = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    getAttribute(name) { return this.attrs.get(name) ?? null; }
    setAttribute(name, value) { this.attrs.set(name, String(value)); }
    contains(node) { return node === this || this.children.some(c => c.contains(node)); }
    closest(selector) {
      if (selector === '[data-message-id]' && this.attrs.has('data-message-id')) return this;
      if (selector === '.tk-inline-tr' && this.classList.contains('tk-inline-tr')) return this;
      if (selector === '[role="textbox"]' && this.attrs.get('role') === 'textbox') return this;
      return this.parentElement?.closest(selector) ?? null;
    }
    querySelector() { return null; }
    querySelectorAll(selector) {
      if (selector.includes('div[dir="auto"]')) {
        const out = [];
        const walk = node => {
          for (const c of node.children) {
            if (c.attrs.get('dir') === 'auto') out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      }
      if (selector.includes('.tk-inline-tr')) {
        const out = [];
        const walk = node => {
          for (const c of node.children) {
            if (c.classList.contains('tk-inline-tr')) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      }
      return [];
    }
    getBoundingClientRect() { return this._rect; }
    addEventListener(type, fn) { this.events.set(type, fn); }
    removeEventListener(type, fn) { if (this.events.get(type) === fn) this.events.delete(type); }
    dispatchScroll() { this.events.get('scroll')?.({type: 'scroll'}); }
  }

  const body = new FakeEl('body');
  const header = new FakeEl('div');
  const identity = {pageID: pageId, get threadFBID() { return activeThreadFbid; }};
  header.__reactPropsX = {identity};
  const detail = new FakeEl('div', {rect: {top: 0, bottom: 500, height: 500, width: 600, left: 0}});
  const scrollBox = new FakeEl('div', {
    rect: {top: 0, bottom: 500, height: 500, width: 600, left: 0},
    css: {overflowY: 'auto'},
  });
  detail.appendChild(scrollBox);
  body.appendChild(detail);

  // Add 30 historical bubbles: 0..24 off-screen above (top < -200), 25..29 visible in [0, 500]
  const bubbles = [];
  for (let i = 0; i < 30; i++) {
    const top = (i - 25) * 100;
    const b = new FakeEl('div', {
      attrs: {'dir': 'auto', 'data-message-id': 'hist-' + i},
      text: 'Hello history ' + i,
      rect: {top, bottom: top + 80, height: 80, width: 300, left: 20},
      css: {backgroundColor: 'rgb(255, 255, 255)', borderRadius: '8px', color: 'rgb(20, 20, 20)'},
    });
    bubbles.push(b);
    scrollBox.appendChild(b);
  }

  const selectorEl = {__reactPropsX: {children: {props: {value: {currentScope: {scope_id: pageId, scope_name: 'Page'}}}}}};
  let mutationCb = null;
  class FakeMutationObserver {
    constructor(cb) { mutationCb = cb; }
    observe() {}
    disconnect() {}
  }

  const document = {
    body,
    hidden: false,
    activeElement: null,
    cookie: 'c_user=111',
    hasFocus: () => true,
    createElement: tag => new FakeEl(tag),
    querySelector: sel => {
      if (sel.includes('BizInboxDetailViewHeaderSectionWrapper')) return header;
      if (sel.includes('BizInboxDetailSectionWrapper')) return detail;
      return null;
    },
    querySelectorAll: sel => {
      if (sel.includes('BizKitPresenceSelector')) return [selectorEl];
      if (sel.includes('BizInboxDetailSectionWrapper')) return detail.querySelectorAll(sel);
      return [];
    },
    addEventListener() {},
  };

  const location = new URL(metaOrigin + '/latest/inbox/all?asset_id=' + pageId);
  const window = {
    document,
    location,
    innerHeight: 500,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    open: () => null,
    getComputedStyle: el => el?.css || {},
    MutationObserver: FakeMutationObserver,
    sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
  };
  const context = {
    window, document, location, URL, URLSearchParams, Event, AbortController,
    MutationObserver: FakeMutationObserver,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    Date: {now: clock.now},
  };
  const page = {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    mainFrame: {
      url: location.href,
      executeJavaScript: script => runInNewContext(script, context),
    },
  };

  // 1. Initial peek hydrates thread A and enqueues ONLY visible + adjacent bubbles (NOT all 30!)
  const firstPeek = await runMeta(page, 'peek', {sendConfig: {enabled: true, waJid: metaOwner, peerJid: peerA}});
  assert.equal(firstPeek.activeChat.peerJid, peerA);
  await flushMicrotasks();
  const initialStats = await runMeta(page, 'translateQueueStats');
  // 25..29 in [0, 500] + 23..24 within 160px overscan (-200..-120 -> bottom -120 >= -160; -100..-20) = 7 items total
  assert.ok(initialStats.enqueuedHistory > 0 && initialStats.enqueuedHistory <= 8, JSON.stringify(initialStats));
  assert.equal(initialStats.dispatchedHistory, 1);

  // 2. Render marks translated items for deduplication
  await runMeta(page, 'render', {
    waJid: metaOwner,
    peerJid: peerA,
    args: [[{externalMsgId: 'hist-29', bodyText: 'Hello history 29', text: '你好 29'}], true, peerA],
  });

  // 3. Notify 429 on history -> pauses history, then a new live bubble arrives and preempts immediately!
  const pausedStats = await runMeta(page, 'translateRateLimited', {priority: 'history', retryAfterSec: 10});
  assert.ok(pausedStats.historyPausedUntil > clock.now());

  const liveBubble = new FakeEl('div', {
    attrs: {'dir': 'auto', 'data-message-id': 'live-msg-1'},
    text: 'Brand new customer inquiry',
    rect: {top: 420, bottom: 490, height: 70, width: 300, left: 20},
    css: {backgroundColor: 'rgb(255, 255, 255)', borderRadius: '8px', color: 'rgb(20, 20, 20)'},
  });
  scrollBox.appendChild(liveBubble);
  mutationCb?.([{target: scrollBox, addedNodes: [liveBubble]}]);
  await flushMicrotasks();
  const afterLive = await runMeta(page, 'translateQueueStats');
  assert.equal(afterLive.dispatchedLive, 1);

  // 4. Switching Meta thread drops stale queued history items from thread A
  activeThreadFbid = '444';
  await runMeta(page, 'peek', {sendConfig: {enabled: true, waJid: metaOwner, peerJid: peerB}});
  await flushMicrotasks();
  const afterSwitch = await runMeta(page, 'translateQueueStats');
  assert.equal(afterSwitch.activeThreadKey, peerB);
  assert.ok(afterSwitch.droppedStaleCount > 0);
});
