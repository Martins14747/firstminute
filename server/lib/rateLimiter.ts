interface RateLimitBucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  readonly windowMs: number;
  private buckets = new Map<string, RateLimitBucket>();

  constructor({ windowMs }: { windowMs: number }) {
    this.windowMs = windowMs;
  }

  consume(ip: string, scope: string, limit: number, now = Date.now()) {
    const key = `${ip}:${scope}`;
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (!bucket && this.buckets.size >= 10000) {
        this.prune(now);
        if (this.buckets.size >= 10000) {
          const oldest = this.buckets.keys().next().value;
          if (oldest !== undefined) this.buckets.delete(oldest);
        }
      }
      bucket = { count: 0, resetAt: now + this.windowMs };
      this.buckets.set(key, bucket);
    }

    if (bucket.count >= limit) {
      return { allowed: false, retryAfterMs: bucket.resetAt - now };
    }
    bucket.count += 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  prune(now = Date.now()): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}
