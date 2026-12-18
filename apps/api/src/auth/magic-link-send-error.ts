// What a failed magic-link send answers. Resend's rate cap only trips on a
// burst of sends — one client flooding sign-in, never a person signing in —
// so it is the caller's 429, not our 5xx (row 12; 2026-12-17: 32 × 500 from
// two 2 s bursts). No retry here: retrying a flood sends the flood twice.
import { EmailRateLimitedError } from "@nlqdb/email";
import { APIError } from "better-auth/api";

export function magicLinkSendError(err: unknown): unknown {
  if (!(err instanceof EmailRateLimitedError)) return err;
  return new APIError(
    "TOO_MANY_REQUESTS",
    { code: "rate_limited", message: "Too many sign-in emails right now — try again shortly." },
    { "Retry-After": String(err.retryAfterSeconds) },
  );
}
