// D1-backed fixed-window rate limiter: `/v1/ask` (bucket policy in
// `principal.ts::rateLimitBucketKey`, `SK-MCP-009`) and the per-email
// magic-link cap (`auth/magic-link-throttle.ts`, `mlt:` keys). Keys are
// opaque `bucketKey` strings; callers keep their prefixes distinct.
//
// D1 not KV: KV's 1k writes/day Free-tier ceiling blows at ~1k requests
// total; D1's 100k/day + atomic UPSERT-with-RETURNING gives 100×
// headroom and removes the KV read-then-write race.

const DEFAULT_LIMIT = 60;
const DEFAULT_WINDOW_SECONDS = 60;

export type RateLimitDecision = {
  allowed: boolean;
  count: number;
  limit: number;
  resetAt: number;
};

export type RateLimitOptions = {
  limit?: number;
  windowSeconds?: number;
};

export type RateLimiter = {
  check(bucketKey: string): Promise<RateLimitDecision>;
};

export type D1RateLimiter = RateLimiter & {
  // Gives back one hit counted in the current window, e.g. when the guarded
  // operation failed downstream. Never below zero.
  release(bucketKey: string): Promise<void>;
};

// Over-limit requests still increment; a conditional UPDATE would need a second SELECT.
const UPSERT_SQL = `
  INSERT INTO rate_limit_buckets (bucket_key, window_start, count)
  VALUES (?, ?, 1)
  ON CONFLICT(bucket_key, window_start)
  DO UPDATE SET count = count + 1
  RETURNING count
`;

const RELEASE_SQL = `
  UPDATE rate_limit_buckets SET count = count - 1
  WHERE bucket_key = ? AND window_start = ? AND count > 0
`;

export function makeRateLimiter(d1: D1Database, opts: RateLimitOptions = {}): D1RateLimiter {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const windowSeconds = opts.windowSeconds ?? DEFAULT_WINDOW_SECONDS;

  const currentWindow = () => Math.floor(Date.now() / 1000 / windowSeconds) * windowSeconds;

  return {
    async check(bucketKey) {
      const windowStart = currentWindow();
      const row = await d1
        .prepare(UPSERT_SQL)
        .bind(bucketKey, windowStart)
        .first<{ count: number }>();
      const count = row?.count ?? 1;
      const resetAt = windowStart + windowSeconds;
      return { allowed: count <= limit, count, limit, resetAt };
    },
    async release(bucketKey) {
      await d1.prepare(RELEASE_SQL).bind(bucketKey, currentWindow()).run();
    },
  };
}
