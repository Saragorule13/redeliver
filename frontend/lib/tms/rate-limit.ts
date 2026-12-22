export interface RateLimiter {
  acquire(): Promise<void>;
  penalize(waitMs: number): void;
}

export interface TokenBucketOptions {
  capacity: number;
  refillPerMinute: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class TokenBucketRateLimiter implements RateLimiter {
  private tokens: number;
  private lastRefill: number;
  private blockedUntil = 0;
  private readonly capacity: number;
  private readonly refillPerMinute: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: TokenBucketOptions) {
    this.capacity = opts.capacity;
    this.refillPerMinute = opts.refillPerMinute;
    this.now = opts.now ?? (() => Date.now());
    this.sleep =
      opts.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.tokens = opts.capacity;
    this.lastRefill = this.now();
  }

  async acquire(): Promise<void> {
    while (true) {
      const now = this.now();

      if (now < this.blockedUntil) {
        await this.sleep(this.blockedUntil - now);
        continue;
      }

      this.refill(now);

      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }

      const waitMs = Math.ceil(
        ((1 - this.tokens) / this.refillPerMinute) * 60_000,
      );
      await this.sleep(Math.max(waitMs, 1));
    }
  }

  penalize(waitMs: number): void {
    this.blockedUntil = Math.max(
      this.blockedUntil,
      this.now() + Math.max(0, waitMs),
    );
  }

  private refill(now: number): void {
    const elapsed = Math.max(0, now - this.lastRefill);
    this.lastRefill = now;
    this.tokens = Math.min(
      this.capacity,
      this.tokens + (elapsed / 60_000) * this.refillPerMinute,
    );
  }
}

const sharedLimiters = new Map<string, RateLimiter>();

export function getSharedRateLimiter(
  apiKey: string,
  requestsPerMinute = 28,
): RateLimiter {
  let limiter = sharedLimiters.get(apiKey);
  if (!limiter) {
    limiter = new TokenBucketRateLimiter({
      capacity: requestsPerMinute,
      refillPerMinute: requestsPerMinute,
    });
    sharedLimiters.set(apiKey, limiter);
  }
  return limiter;
}

export function resetSharedRateLimiters(): void {
  sharedLimiters.clear();
}
