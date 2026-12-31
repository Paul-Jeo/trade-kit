export class IdempotencyGuard {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, number>();

  constructor(options?: {maxEntries?: number; ttlMs?: number}) {
    this.maxEntries = Math.max(16, Math.floor(options?.maxEntries ?? 2048));
    this.ttlMs = Math.max(1000, Math.floor(options?.ttlMs ?? 10 * 60_000));
  }

  private pruneExpired(now: number): void {
    let scanned = 0;
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt > now) {
        if (++scanned >= 32) break;
        continue;
      }
      this.entries.delete(key);
    }
  }

  tryAcquire(key: string, now = Date.now()): boolean {
    const normalized = key.trim();
    if (!normalized) return false;
    this.pruneExpired(now);
    const existing = this.entries.get(normalized);
    if (existing !== undefined && existing > now) {
      // Touch for LRU ordering
      this.entries.delete(normalized);
      this.entries.set(normalized, existing);
      return false;
    }
    this.entries.delete(normalized);
    this.entries.set(normalized, now + this.ttlMs);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return true;
  }

  has(key: string, now = Date.now()): boolean {
    const existing = this.entries.get(key.trim());
    return existing !== undefined && existing > now;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
