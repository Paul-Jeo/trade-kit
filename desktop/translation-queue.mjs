const priorities = ['manual', 'visible', 'latestInbound'];

function identity({memberId, accountId, threadId, messageId, direction, textDigest, targetLang}) {
  const parts = [memberId, accountId, threadId, messageId, direction, textDigest, targetLang];
  if (parts.some(part => typeof part !== 'string' || !part)) throw new TypeError('翻译任务标识不完整');
  return JSON.stringify(parts);
}

export class TranslationScheduler {
  #jobs = new Map();
  #batches = new Map();
  #pools = new Map();
  #metrics = {candidates: 0, dedupHits: 0, upstreamRequests: 0, rateLimited: 0};
  #active = 0;
  #pending = false;
  #timer;
  #concurrency;
  #debounceMs;

  constructor({concurrency = 2, debounceMs = 500} = {}) {
    if (!Number.isInteger(concurrency) || concurrency < 1 || !Number.isFinite(debounceMs) || debounceMs < 0) {
      throw new RangeError('翻译并发数或防抖时间无效');
    }
    this.#concurrency = concurrency;
    this.#debounceMs = debounceMs;
  }

  // run(signal) belongs to the shared translation, not to an individual view.
  schedule(candidate, run) {
    const key = identity(candidate);
    const {scopeKey, poolKey = 'default', priority = 'visible'} = candidate;
    const rank = priorities.indexOf(priority);
    if (rank < 0 || !scopeKey || !poolKey || typeof run !== 'function') throw new TypeError('翻译调度参数无效');
    this.#metrics.candidates++;
    let job = this.#jobs.get(key);
    if (job) {
      this.#metrics.dedupHits++;
    } else {
      job = {key, subscriptions: []};
      this.#jobs.set(key, job);
    }
    const {promise, resolve, reject} = Promise.withResolvers();
    if (rank > 0 && !job.controller && !job.subscriptions.some(sub => sub.scopeKey === scopeKey)) {
      this.#batches.set(scopeKey, Date.now() + this.#debounceMs);
    }
    job.subscriptions.push({scopeKey, poolKey, rank, run, resolve, reject});
    this.#wake();
    return promise;
  }

  cancelScope(scopeKey) {
    this.#batches.delete(scopeKey);
    for (const [key, job] of this.#jobs) {
      job.subscriptions = job.subscriptions.filter(sub => {
        if (sub.scopeKey !== scopeKey) return true;
        sub.resolve(undefined);
        return false;
      });
      if (!job.subscriptions.length) {
        this.#jobs.delete(key);
        job.controller?.abort();
      }
    }
    this.#wake();
  }

  stats(poolKey) {
    let cooldownUntil = 0;
    const now = Date.now();
    for (const [key, pool] of this.#pools) {
      if ((poolKey === undefined || key === poolKey) && pool.until > now) {
        cooldownUntil = Math.max(cooldownUntil, pool.until);
      }
    }
    return {...this.#metrics, cooldownUntil};
  }

  #wake() {
    if (this.#pending) return;
    this.#pending = true;
    queueMicrotask(() => {
      this.#pending = false;
      this.#drain();
    });
  }

  #drain() {
    clearTimeout(this.#timer);
    const now = Date.now();
    for (const [key, until] of this.#batches) if (until <= now) this.#batches.delete(key);
    const ready = [];
    let wakeAt = Infinity;
    for (const job of this.#jobs.values()) {
      if (job.controller) continue;
      const sub = job.subscriptions.reduce((best, next) => next.rank < best.rank ? next : best);
      const until = Math.max(this.#pools.get(sub.poolKey)?.until ?? 0,
        sub.rank === 0 ? 0 : this.#batches.get(sub.scopeKey) ?? 0);
      if (until <= now) ready.push({job, sub});
      else wakeAt = Math.min(wakeAt, until);
    }
    ready.sort((a, b) => a.sub.rank - b.sub.rank);
    for (const {job, sub} of ready) {
      if (this.#active >= this.#concurrency) break;
      if (this.#pools.get(sub.poolKey)?.until > now) continue;
      if (this.#jobs.get(job.key) === job && job.subscriptions.includes(sub)) void this.#execute(job, sub);
    }
    if (wakeAt < Infinity) this.#timer = setTimeout(() => this.#wake(), Math.min(wakeAt - now, 2147483647));
  }

  async #execute(job, {run, poolKey}) {
    this.#active++;
    this.#metrics.upstreamRequests++;
    job.controller = new AbortController();
    try {
      const result = await run(job.controller.signal);
      if (this.#pools.get(poolKey)?.until <= Date.now()) this.#pools.delete(poolKey);
      for (const sub of job.subscriptions) sub.resolve(result);
    } catch (error) {
      if (error?.status === 429) {
        this.#metrics.rateLimited++;
        const previous = this.#pools.get(poolKey);
        const failures = (previous?.failures ?? 0) + 1;
        const seconds = error.retryAfterSec;
        const wait = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000
          : Math.min(60000, 1000 * 2 ** Math.min(failures - 1, 6) + Math.floor(Math.random() * 1000));
        this.#pools.set(poolKey, {failures, until: Math.max(previous?.until ?? 0, Date.now() + wait)});
        for (const sub of job.subscriptions) sub.resolve(undefined);
      } else {
        for (const sub of job.subscriptions) sub.reject(error);
      }
    } finally {
      this.#active--;
      if (this.#jobs.get(job.key) === job) this.#jobs.delete(job.key);
      this.#wake();
    }
  }
}
