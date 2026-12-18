// A Resend rate cap answers the sign-in caller 429 with Retry-After, not 5xx.
import { EmailRateLimitedError } from "@nlqdb/email";
import { APIError } from "better-auth/api";
import { describe, expect, it } from "vitest";
import { magicLinkSendError } from "../src/auth/magic-link-send-error.ts";

describe("magicLinkSendError", () => {
  it("maps a Resend rate cap to a 429 APIError carrying Retry-After", () => {
    const mapped = magicLinkSendError(new EmailRateLimitedError(2), 1_000_000);
    expect(mapped).toBeInstanceOf(APIError);
    const err = mapped as APIError;
    expect(err.statusCode).toBe(429);
    expect(err.headers).toEqual({ "Retry-After": "2" });
    // The registry envelope, same as the per-IP 429 on this route.
    expect(err.body).toEqual({
      error: {
        code: "rate_limited",
        message: "You're going faster than this tier allows.",
        action: "Wait a moment, then retry.",
        retryable: true,
        params: { resetAt: 1002 },
      },
    });
  });

  it("passes every other failure through, so outages still 5xx", () => {
    const outage = new Error("resend send failed: HTTP 500");
    expect(magicLinkSendError(outage)).toBe(outage);
  });
});
