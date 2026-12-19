import type { IncomingMessage, ServerResponse } from "node:http";
import { ApiError } from "../api-error.ts";

export class BusyError extends ApiError {
  constructor() {
    super(503, "当前处理的内容较多，请稍后重试");
  }
}

export class InFlightBudget {
  private used = 0;
  private readonly limit: number;

  constructor(limit = 96 * 1024 * 1024) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Invalid byte limit");
    this.limit = limit;
  }

  lease() {
    let reserved = 0;
    return {
      reserve: (size: number) => {
        if (size <= reserved) return;
        if (size - reserved > this.limit - this.used) throw new BusyError();
        this.used += size - reserved;
        reserved = size;
      },
      release: () => {
        this.used -= reserved;
        reserved = 0;
      },
    };
  }
}

export const bodyBudget = new InFlightBudget();

export class ConcurrencyGate {
  private active = 0;
  private readonly waiting = new Set<() => void>();
  private readonly concurrency: number;
  private readonly queueLimit: number;
  private readonly timeoutMs: number;

  constructor(concurrency: number, queueLimit = 0, timeoutMs = 2000) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 ||
        !Number.isSafeInteger(queueLimit) || queueLimit < 0 ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new RangeError("Invalid gate limits");
    this.concurrency = concurrency;
    this.queueLimit = queueLimit;
    this.timeoutMs = timeoutMs;
  }

  async acquire(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.active < this.concurrency) this.active++;
    else {
      if (this.waiting.size >= this.queueLimit) throw new BusyError();
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          this.waiting.delete(grant);
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        };
        const grant = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(signal?.reason); };
        const timer = setTimeout(() => { cleanup(); reject(new BusyError()); }, this.timeoutMs);
        this.waiting.add(grant);
        signal?.addEventListener("abort", abort, {once: true});
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.values().next().value;
      if (next) next();
      else this.active--;
    };
  }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal) {
    const release = await this.acquire(signal);
    try {
      signal?.throwIfAborted();
      return await work();
    } finally {
      release();
    }
  }
}

export function requestAbort(req: IncomingMessage, res: ServerResponse) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.once("aborted", abort);
  res.once("close", abort);
  if (req.aborted || res.destroyed) abort();
  return {
    signal: controller.signal,
    dispose() {
      req.off("aborted", abort);
      res.off("close", abort);
    },
  };
}
