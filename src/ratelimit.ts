/** Fixed-window rate limiter kept in memory (one server instance). */
export class RateLimiter {
  private hits = new Map<string, { windowStart: number; count: number }>();

  constructor(private limit: number, private windowMs: number) {}

  /** Returns 0 when allowed, otherwise the milliseconds to wait. */
  take(key: string, now = Date.now()): number {
    if (this.limit <= 0) return 0;
    const h = this.hits.get(key);
    if (!h || now - h.windowStart >= this.windowMs) {
      this.hits.set(key, { windowStart: now, count: 1 });
      if (this.hits.size > 10_000) this.prune(now);
      return 0;
    }
    if (h.count >= this.limit) return this.windowMs - (now - h.windowStart);
    h.count++;
    return 0;
  }

  private prune(now: number) {
    for (const [k, h] of this.hits) if (now - h.windowStart >= this.windowMs) this.hits.delete(k);
  }
}
