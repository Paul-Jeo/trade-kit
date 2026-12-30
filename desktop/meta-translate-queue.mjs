// Pure, framework-free Meta Business translation priority queue and viewport pacing scheduler.
// All exported functions stay self-contained (no module-scope closures) so desktop/meta-adapter.mjs
// can serialize and inject them directly into the Meta Business page context via runMeta().

export function metaTranslateKey(threadKey, messageKey) {
  const thread = String(threadKey ?? '').trim();
  const msg = String(messageKey ?? '').trim();
  if (!msg) return '';
  return thread + '\u0000' + msg;
}

export function selectViewportTranslateCandidates(items, viewport, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const overscanPx = Number.isFinite(options?.overscanPx) && options.overscanPx >= 0 ? options.overscanPx : 160;
  const maxBatch = Number.isInteger(options?.maxBatch) && options.maxBatch > 0 ? options.maxBatch : Infinity;
  const hasViewport = Boolean(
    viewport
    && Number.isFinite(viewport.top)
    && Number.isFinite(viewport.bottom)
    && viewport.bottom > viewport.top,
  );
  const viewTop = hasViewport ? viewport.top - overscanPx : -Infinity;
  const viewBottom = hasViewport ? viewport.bottom + overscanPx : Infinity;

  const visible = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const key = String(item.key ?? item.externalMsgId ?? '').trim();
    if (!key || item.translated === true) continue;
    if (item.inViewport === false) continue;

    let itemTop = Number.isFinite(item.top) ? item.top : NaN;
    let itemBottom = Number.isFinite(item.bottom)
      ? item.bottom
      : (Number.isFinite(itemTop) && Number.isFinite(item.height) ? itemTop + item.height : NaN);

    if (hasViewport && item.inViewport !== true && Number.isFinite(itemTop) && Number.isFinite(itemBottom)) {
      if (itemBottom <= viewTop || itemTop >= viewBottom) continue;
    }

    visible.push({item, key, itemBottom, idx: i});
  }

  visible.sort((a, b) => {
    const aBottom = a.itemBottom;
    const bBottom = b.itemBottom;
    if (Number.isFinite(aBottom) && Number.isFinite(bBottom) && aBottom !== bBottom) {
      return bBottom - aBottom;
    }
    const aTs = Number.isFinite(a.item.timestampMs) ? a.item.timestampMs : NaN;
    const bTs = Number.isFinite(b.item.timestampMs) ? b.item.timestampMs : NaN;
    if (Number.isFinite(aTs) && Number.isFinite(bTs) && aTs !== bTs) {
      return bTs - aTs;
    }
    const aOrder = Number.isFinite(a.item.orderIndex) ? a.item.orderIndex : NaN;
    const bOrder = Number.isFinite(b.item.orderIndex) ? b.item.orderIndex : NaN;
    if (Number.isFinite(aOrder) && Number.isFinite(bOrder) && aOrder !== bOrder) {
      return bOrder - aOrder;
    }
    return b.idx - a.idx;
  });

  const out = [];
  for (let i = 0; i < visible.length && out.length < maxBatch; i++) {
    out.push(visible[i].item);
  }
  return out;
}

export function createMetaTranslateQueue(options = {}) {
  const maxConcurrent = Number.isInteger(options.maxConcurrent) && options.maxConcurrent >= 1 ? options.maxConcurrent : 2;
  const historyConcurrency = Number.isInteger(options.historyConcurrency) && options.historyConcurrency >= 1
    ? Math.min(options.historyConcurrency, maxConcurrent) : 1;
  const historyMinIntervalMs = Number.isFinite(options.historyMinIntervalMs) && options.historyMinIntervalMs >= 0
    ? options.historyMinIntervalMs : 1200;
  const liveMinIntervalMs = Number.isFinite(options.liveMinIntervalMs) && options.liveMinIntervalMs >= 0
    ? options.liveMinIntervalMs : 0;
  const scrollDebounceMs = Number.isFinite(options.scrollDebounceMs) && options.scrollDebounceMs >= 0
    ? options.scrollDebounceMs : 250;
  const baseBackoffMs = Number.isFinite(options.baseBackoffMs) && options.baseBackoffMs >= 100
    ? options.baseBackoffMs : 2000;
  const maxBackoffMs = Number.isFinite(options.maxBackoffMs) && options.maxBackoffMs >= baseBackoffMs
    ? options.maxBackoffMs : 60000;
  const maxHistory429Retries = Number.isInteger(options.maxHistory429Retries) && options.maxHistory429Retries >= 0
    ? options.maxHistory429Retries : 3;
  const maxLive429Retries = Number.isInteger(options.maxLive429Retries) && options.maxLive429Retries >= 0
    ? options.maxLive429Retries : 2;
  const overscanPx = Number.isFinite(options.overscanPx) && options.overscanPx >= 0 ? options.overscanPx : 160;
  const maxTranslatedCache = Number.isInteger(options.maxTranslatedCache) && options.maxTranslatedCache >= 100
    ? options.maxTranslatedCache : 4000;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const scheduleTimer = typeof options.setTimeout === 'function'
    ? options.setTimeout : (fn, ms) => globalThis.setTimeout(fn, ms);
  const cancelTimer = typeof options.clearTimeout === 'function'
    ? options.clearTimeout : id => globalThis.clearTimeout(id);
  const executor = typeof options.executor === 'function' ? options.executor : async () => ({ok: true});
  const onResult = typeof options.onResult === 'function' ? options.onResult : null;
  const onRateLimited = typeof options.onRateLimited === 'function' ? options.onRateLimited : null;
  const onError = typeof options.onError === 'function' ? options.onError : null;

  let activeThreadKey = '';
  let liveQueue = [];
  let historyQueue = [];
  const queuedByKey = new Map();
  const inFlightByKey = new Map();
  const translatedKeys = new Set();
  const hydratedByThread = new Map();

  let inFlightLive = 0;
  let inFlightHistory = 0;
  let lastLiveDispatchAt = -Infinity;
  let lastHistoryDispatchAt = -Infinity;
  let historyPausedUntil = 0;
  let livePausedUntil = 0;
  let consecutiveHistory429 = 0;
  let consecutiveLive429 = 0;
  let drainScheduled = false;
  let drainTimer = null;
  let scrollTimer = null;
  let disposed = false;

  const metrics = {
    enqueuedLive: 0,
    enqueuedHistory: 0,
    dispatchedLive: 0,
    dispatchedHistory: 0,
    dedupedCount: 0,
    droppedStaleCount: 0,
    rateLimitedHistory: 0,
    rateLimitedLive: 0,
  };

  function rememberTranslated(fullKey) {
    if (!fullKey) return;
    if (translatedKeys.has(fullKey)) translatedKeys.delete(fullKey);
    translatedKeys.add(fullKey);
    while (translatedKeys.size > maxTranslatedCache) {
      translatedKeys.delete(translatedKeys.values().next().value);
    }
  }

  function resolveDeferred(entry, value) {
    if (entry.settled) return;
    entry.settled = true;
    entry.resolve(value);
  }

  function removeFromQueueList(list, entry) {
    const idx = list.indexOf(entry);
    if (idx >= 0) list.splice(idx, 1);
  }

  function clearDrainTimer() {
    if (drainTimer !== null) {
      cancelTimer(drainTimer);
      drainTimer = null;
    }
  }

  function clearScrollTimer() {
    if (scrollTimer !== null) {
      cancelTimer(scrollTimer);
      scrollTimer = null;
    }
  }

  function wake() {
    if (disposed || drainScheduled) return;
    drainScheduled = true;
    Promise.resolve().then(() => {
      drainScheduled = false;
      if (!disposed) drain();
    });
  }

  function scheduleWakeAt(targetTime) {
    if (disposed || !Number.isFinite(targetTime)) return;
    const delay = Math.max(0, Math.min(targetTime - now(), 2147483647));
    clearDrainTimer();
    drainTimer = scheduleTimer(() => {
      drainTimer = null;
      if (!disposed) drain();
    }, delay);
  }

  function applyRateLimitBackoff(priority, retryAfterSec) {
    const currentNow = now();
    const isHistory = priority !== 'live';
    const failures = isHistory ? ++consecutiveHistory429 : ++consecutiveLive429;
    if (isHistory) metrics.rateLimitedHistory++;
    else metrics.rateLimitedLive++;

    let waitMs;
    if (typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec) && retryAfterSec >= 0) {
      waitMs = Math.round(retryAfterSec * 1000);
    } else {
      waitMs = Math.min(maxBackoffMs, baseBackoffMs * (2 ** Math.min(failures - 1, 6)));
    }
    const until = currentNow + waitMs;
    if (isHistory) historyPausedUntil = Math.max(historyPausedUntil, until);
    else livePausedUntil = Math.max(livePausedUntil, until);
    return waitMs;
  }

  function dispatchEntry(entry) {
    const priority = entry.priority;
    const isHistory = priority === 'history';
    const currentNow = now();
    queuedByKey.delete(entry.fullKey);

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const flight = {entry, controller, priority, threadKey: entry.threadKey};
    inFlightByKey.set(entry.fullKey, flight);

    if (isHistory) {
      inFlightHistory++;
      lastHistoryDispatchAt = currentNow;
      metrics.dispatchedHistory++;
    } else {
      inFlightLive++;
      lastLiveDispatchAt = currentNow;
      metrics.dispatchedLive++;
    }

    const attempt = entry.attempt;
    Promise.resolve()
      .then(() => executor(
        {...entry.item, threadKey: entry.threadKey, key: entry.key, priority},
        {signal: controller?.signal, priority, attempt},
      ))
      .then(result => {
        if (result && result.status === 429) {
          throw result;
        }
        rememberTranslated(entry.fullKey);
        if (isHistory) {
          if (now() >= historyPausedUntil) consecutiveHistory429 = 0;
        } else if (now() >= livePausedUntil) {
          consecutiveLive429 = 0;
        }
        if (onResult) {
          try { onResult(result, entry.item); } catch {}
        }
        resolveDeferred(entry, result);
      })
      .catch(error => {
        if (controller?.signal?.aborted || error?.name === 'AbortError') {
          resolveDeferred(entry, {ok: false, aborted: true});
          return;
        }
        if (error?.status === 429 || error?.rateLimited === true) {
          const waitMs = applyRateLimitBackoff(priority, error.retryAfterSec);
          if (onRateLimited) {
            try {
              onRateLimited({priority, retryAfterMs: waitMs, key: entry.key, threadKey: entry.threadKey, error});
            } catch {}
          }
          const maxRetries = isHistory ? maxHistory429Retries : maxLive429Retries;
          const staleHistory = isHistory && activeThreadKey && entry.threadKey !== activeThreadKey;
          if (!disposed && !staleHistory && entry.attempt < maxRetries && !translatedKeys.has(entry.fullKey)) {
            entry.attempt++;
            queuedByKey.set(entry.fullKey, entry);
            if (isHistory) historyQueue.unshift(entry);
            else liveQueue.unshift(entry);
            return;
          }
          resolveDeferred(entry, {ok: false, rateLimited: true, retryAfterMs: waitMs});
          return;
        }
        if (onError) {
          try { onError(error, entry.item); } catch {}
        }
        resolveDeferred(entry, {ok: false, error});
      })
      .finally(() => {
        if (inFlightByKey.get(entry.fullKey) === flight) inFlightByKey.delete(entry.fullKey);
        if (isHistory) inFlightHistory = Math.max(0, inFlightHistory - 1);
        else inFlightLive = Math.max(0, inFlightLive - 1);
        wake();
      });
  }

  function drain() {
    clearDrainTimer();
    let nextWakeAt = Infinity;
    const currentNow = now();

    // 1. Live messages always preempt history and are never blocked by history backoff.
    while (inFlightLive + inFlightHistory < maxConcurrent && liveQueue.length > 0) {
      const liveReadyAt = Math.max(livePausedUntil, liveMinIntervalMs > 0 ? lastLiveDispatchAt + liveMinIntervalMs : 0);
      if (liveReadyAt > currentNow) {
        nextWakeAt = Math.min(nextWakeAt, liveReadyAt);
        break;
      }
      const next = liveQueue.shift();
      if (!next || translatedKeys.has(next.fullKey)) {
        if (next) {
          queuedByKey.delete(next.fullKey);
          resolveDeferred(next, {ok: true, deduped: true});
        }
        continue;
      }
      dispatchEntry(next);
    }

    // 2. History backfill is paced and concurrency-bounded separately from live traffic.
    while (
      inFlightLive + inFlightHistory < maxConcurrent
      && inFlightHistory < historyConcurrency
      && historyQueue.length > 0
    ) {
      const next = historyQueue[0];
      if (!next) {
        historyQueue.shift();
        continue;
      }
      if ((activeThreadKey && next.threadKey !== activeThreadKey) || translatedKeys.has(next.fullKey)) {
        historyQueue.shift();
        queuedByKey.delete(next.fullKey);
        if (translatedKeys.has(next.fullKey)) {
          resolveDeferred(next, {ok: true, deduped: true});
        } else {
          metrics.droppedStaleCount++;
          resolveDeferred(next, {ok: false, cancelled: true, reason: 'stale_thread'});
        }
        continue;
      }
      const historyReadyAt = Math.max(
        historyPausedUntil,
        historyMinIntervalMs > 0 ? lastHistoryDispatchAt + historyMinIntervalMs : 0,
      );
      if (historyReadyAt > currentNow) {
        nextWakeAt = Math.min(nextWakeAt, historyReadyAt);
        break;
      }
      historyQueue.shift();
      dispatchEntry(next);
    }

    if (nextWakeAt < Infinity && (liveQueue.length > 0 || historyQueue.length > 0)) {
      scheduleWakeAt(nextWakeAt);
    }
  }

  function hydrateThread(threadKey, initialKeys = []) {
    const tKey = String(threadKey ?? '').trim();
    if (!tKey) return;
    let seen = hydratedByThread.get(tKey);
    if (!seen) {
      seen = new Set();
      hydratedByThread.set(tKey, seen);
    }
    for (const raw of Array.isArray(initialKeys) ? initialKeys : []) {
      const key = String(raw ?? '').trim();
      if (key) seen.add(key);
    }
  }

  function isThreadHydrated(threadKey) {
    const tKey = String(threadKey ?? '').trim();
    return Boolean(tKey && hydratedByThread.has(tKey));
  }

  function classifyPriority(threadKey, messageKey) {
    const tKey = String(threadKey ?? '').trim();
    const key = String(messageKey ?? '').trim();
    if (!tKey || !key) return 'history';
    const seen = hydratedByThread.get(tKey);
    if (!seen) return 'history';
    if (seen.has(key)) return 'history';
    seen.add(key);
    return 'live';
  }

  function switchThread(nextThreadKey) {
    const normalized = String(nextThreadKey ?? '').trim();
    clearScrollTimer();
    const previous = activeThreadKey;
    activeThreadKey = normalized;
    if (previous === normalized && !historyQueue.length) return 0;

    let dropped = 0;
    const keptHistory = [];
    for (const entry of historyQueue) {
      if (entry.threadKey !== normalized) {
        queuedByKey.delete(entry.fullKey);
        metrics.droppedStaleCount++;
        dropped++;
        resolveDeferred(entry, {ok: false, cancelled: true, reason: 'thread_switched'});
      } else {
        keptHistory.push(entry);
      }
    }
    historyQueue = keptHistory;

    for (const flight of inFlightByKey.values()) {
      if (flight.priority === 'history' && flight.threadKey !== normalized) {
        flight.controller?.abort();
      }
    }
    wake();
    return dropped;
  }

  function markTranslated(threadKey, messageKey) {
    const fullKey = metaTranslateKey(threadKey, messageKey);
    if (!fullKey) return;
    rememberTranslated(fullKey);
    const existing = queuedByKey.get(fullKey);
    if (existing) {
      queuedByKey.delete(fullKey);
      removeFromQueueList(existing.priority === 'live' ? liveQueue : historyQueue, existing);
      resolveDeferred(existing, {ok: true, deduped: true});
    }
  }

  function enqueue(item) {
    if (disposed || !item || typeof item !== 'object') {
      return {enqueued: false, reason: 'invalid'};
    }
    const threadKey = String(item.threadKey ?? activeThreadKey ?? '').trim();
    const key = String(item.key ?? item.externalMsgId ?? '').trim();
    const priority = item.priority === 'live' ? 'live' : 'history';
    const fullKey = metaTranslateKey(threadKey, key);
    if (!fullKey) return {enqueued: false, reason: 'invalid'};

    if (priority === 'history' && activeThreadKey && threadKey && threadKey !== activeThreadKey) {
      metrics.droppedStaleCount++;
      return {enqueued: false, reason: 'stale_thread'};
    }
    if (translatedKeys.has(fullKey) || inFlightByKey.has(fullKey)) {
      metrics.dedupedCount++;
      return {enqueued: false, reason: 'duplicate'};
    }
    const existing = queuedByKey.get(fullKey);
    if (existing) {
      if (priority === 'live' && existing.priority === 'history') {
        removeFromQueueList(historyQueue, existing);
        existing.priority = 'live';
        existing.item = {...existing.item, ...item, priority: 'live'};
        liveQueue.push(existing);
        metrics.enqueuedLive++;
        wake();
        return {enqueued: true, promoted: true, priority: 'live', promise: existing.promise};
      }
      metrics.dedupedCount++;
      return {enqueued: false, reason: 'duplicate', promise: existing.promise};
    }

    let resolve;
    const promise = new Promise(r => { resolve = r; });
    const entry = {
      threadKey,
      key,
      fullKey,
      priority,
      item: {...item, threadKey, key, priority},
      attempt: 0,
      settled: false,
      resolve,
      promise,
    };
    queuedByKey.set(fullKey, entry);
    if (priority === 'live') {
      liveQueue.push(entry);
      metrics.enqueuedLive++;
    } else {
      historyQueue.push(entry);
      metrics.enqueuedHistory++;
    }
    wake();
    return {enqueued: true, priority, promise};
  }

  function enqueueViewportBatch(threadKey, items, viewport, batchOptions = {}) {
    const tKey = String(threadKey ?? activeThreadKey ?? '').trim();
    const list = Array.isArray(items) ? items : [];
    if (batchOptions.markSeenHistory !== false && tKey) {
      hydrateThread(tKey, list.map(i => i?.key ?? i?.externalMsgId));
    }
    const selected = selectViewportTranslateCandidates(list, viewport, {
      overscanPx: batchOptions.overscanPx ?? overscanPx,
      maxBatch: batchOptions.maxBatch,
    });
    const priority = batchOptions.priority === 'live' ? 'live' : 'history';
    const enqueued = [];
    for (const item of selected) {
      const res = enqueue({...item, threadKey: tKey, priority});
      if (res.enqueued) enqueued.push({key: String(item.key ?? item.externalMsgId), promise: res.promise});
    }
    return {considered: list.length, selected: selected.length, enqueued};
  }

  function scheduleScrollRescan(scanFn, delayMs = scrollDebounceMs) {
    if (disposed || typeof scanFn !== 'function') return;
    clearScrollTimer();
    const wait = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : scrollDebounceMs;
    scrollTimer = scheduleTimer(() => {
      scrollTimer = null;
      if (disposed) return;
      try { scanFn(); } catch {}
    }, wait);
  }

  function notifyRateLimited({priority = 'history', retryAfterSec} = {}) {
    const waitMs = applyRateLimitBackoff(priority, retryAfterSec);
    if (onRateLimited) {
      try { onRateLimited({priority, retryAfterMs: waitMs}); } catch {}
    }
    wake();
    return waitMs;
  }

  function isTranslated(threadKey, messageKey) {
    return translatedKeys.has(metaTranslateKey(threadKey, messageKey));
  }

  function isInFlight(threadKey, messageKey) {
    return inFlightByKey.has(metaTranslateKey(threadKey, messageKey));
  }

  function isQueued(threadKey, messageKey) {
    return queuedByKey.has(metaTranslateKey(threadKey, messageKey));
  }

  function getStats() {
    const currentNow = now();
    return {
      activeThreadKey,
      queuedLive: liveQueue.length,
      queuedHistory: historyQueue.length,
      inFlightLive,
      inFlightHistory,
      historyPausedUntil: historyPausedUntil > currentNow ? historyPausedUntil : 0,
      livePausedUntil: livePausedUntil > currentNow ? livePausedUntil : 0,
      consecutiveHistory429,
      consecutiveLive429,
      translatedCount: translatedKeys.size,
      ...metrics,
    };
  }

  function clear() {
    clearDrainTimer();
    clearScrollTimer();
    for (const entry of [...liveQueue, ...historyQueue]) {
      queuedByKey.delete(entry.fullKey);
      resolveDeferred(entry, {ok: false, cancelled: true, reason: 'cleared'});
    }
    liveQueue = [];
    historyQueue = [];
    for (const flight of inFlightByKey.values()) {
      flight.controller?.abort();
    }
  }

  function dispose() {
    disposed = true;
    clear();
  }

  return {
    enqueue,
    enqueueViewportBatch,
    switchThread,
    hydrateThread,
    isThreadHydrated,
    classifyPriority,
    markTranslated,
    isTranslated,
    isInFlight,
    isQueued,
    scheduleScrollRescan,
    notifyRateLimited,
    getStats,
    clear,
    dispose,
  };
}
