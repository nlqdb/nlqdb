// Per-email magic-link send throttle. Closes the gap left by the per-IP
// edge limiter (SK-RL-008): one attacker, many target inboxes.
//
// Counted on D1's atomic UPSERT-with-RETURNING (`ask/rate-limit.ts`), not
// KV: KV's read-then-write let every request of a concurrent burst read the
// same count, so a scanner sent ~23 links to one address past the cap
// (run 352). Keyed by SHA-256(email lowercased) so plaintext addresses never
// reach storage. A D1 error fails open — the per-IP limiter still applies.

import { SpanStatusCode, trace } from "@opentelemetry/api";
import { makeRateLimiter } from "../ask/rate-limit.ts";

export type MagicLinkThrottleConfig = {
  max: number;
  windowSeconds: number;
};

export type MagicLinkThrottle = {
  tryConsume(emailHash: string): Promise<boolean>;
  rollback(emailHash: string): Promise<void>;
};

const PREFIX = "mlt:";

export function makeMagicLinkThrottle(
  db: D1Database,
  config: MagicLinkThrottleConfig,
): MagicLinkThrottle {
  const limiter = makeRateLimiter(db, { limit: config.max, windowSeconds: config.windowSeconds });
  return {
    tryConsume: (emailHash) =>
      trace.getTracer("@nlqdb/api").startActiveSpan("nlqdb.ratelimit.check", async (span) => {
        try {
          return (await limiter.check(`${PREFIX}${emailHash}`)).allowed;
        } catch (err) {
          span.recordException(err as Error);
          span.setStatus({ code: SpanStatusCode.ERROR });
          return true;
        } finally {
          span.end();
        }
      }),
    rollback: (emailHash) =>
      trace.getTracer("@nlqdb/api").startActiveSpan("nlqdb.ratelimit.release", async (span) => {
        try {
          await limiter.release(`${PREFIX}${emailHash}`);
        } catch (err) {
          // Best-effort: worst case the user spends one slot they shouldn't.
          span.recordException(err as Error);
          span.setStatus({ code: SpanStatusCode.ERROR });
        } finally {
          span.end();
        }
      }),
  };
}

export async function hashEmail(email: string): Promise<string> {
  const data = new TextEncoder().encode(email.trim().toLowerCase());
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
