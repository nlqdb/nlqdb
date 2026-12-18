// What a failed magic-link send answers. Resend's rate cap only trips on a
// burst of sends — one client flooding sign-in, never a person signing in —
// so it is the caller's 429, not our 5xx (row 12). No retry here: retrying a
// flood sends the flood twice. The body is the registry's `rate_limited`
// envelope, the same one the per-IP limiter answers on this route (SK-ERR-001).
import { EmailRateLimitedError } from "@nlqdb/email";
import { APIError } from "better-auth/api";
import { errorEnvelope } from "../error-envelope.ts";

export function magicLinkSendError(err: unknown, nowMs = Date.now()): unknown {
  if (!(err instanceof EmailRateLimitedError)) return err;
  const resetAt = Math.floor(nowMs / 1000) + err.retryAfterSeconds;
  return new APIError("TOO_MANY_REQUESTS", errorEnvelope({ code: "rate_limited", resetAt }).body, {
    "Retry-After": String(err.retryAfterSeconds),
  });
}
