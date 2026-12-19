// Better Auth singleton (docs/architecture.md §4.1, §4.3, RUNBOOK §5/§5b).
//
// Provider creds switch on `env.NODE_ENV`:
//   production   → OAUTH_GITHUB_*       (prod GitHub App, prod Google client)
//   canary       → OAUTH_GITHUB_*       (canary GitHub App, canary Google client —
//                                        same env var slots as prod, since each
//                                        worker has its own secret store; see
//                                        `SK-AUTH-008` + `SK-AUTH-017`)
//   development  → OAUTH_GITHUB_*_DEV   (localhost-callback dev App)
//
// Session caching: cookie cache (5min HMAC) → KV secondaryStorage → D1.
// Revocation set in KV on session.delete.after; middleware short-circuits
// any cookie-cached session whose row is gone (≤2s revocation guarantee).

import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_FROM, magicLinkEmail, makeEmailSender, welcomeEmail } from "@nlqdb/email";
import { trace } from "@opentelemetry/api";
import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { magicLink } from "better-auth/plugins";
import { D1Dialect } from "kysely-d1";
import { recordAnonAdoption } from "./anon-adopt.ts";
import { makeAclRetarget } from "./anon-adopt-regrant.ts";
import { buildClearCookie, readStashCookie, verifyAnonStash } from "./anon-stash.ts";
import { rememberMagicLinkRecipient } from "./auth/failure-report.ts";
import { magicLinkSendError } from "./auth/magic-link-send-error.ts";
import { hashEmail, makeMagicLinkThrottle } from "./auth/magic-link-throttle.ts";
import { sinkEmail } from "./auth/mock-email-sink.ts";
import { captureVerifyUrl } from "./auth/mock-idp.ts";
import { notify } from "./email-notify.ts";
import { buildEventEmitter } from "./events-emitter.ts";

// `isDev` is the localhost gate — only the literal `development` value
// (set in `apps/api/.dev.vars` for `wrangler dev`) takes the dev path.
// `production` and `canary` (`SK-AUTH-017`) both flow through the
// HTTPS / `__Secure` cookie path; `canary` overrides the prod
// hostnames via `BETTER_AUTH_URL`. Tests run with `NODE_ENV=test`
// (vitest.config.ts) and inherit the dev path so they don't accidentally
// reach for the prod cookie attributes when the test harness has no TLS.
const isDev = env.NODE_ENV !== "production" && env.NODE_ENV !== "canary";

const githubClientId = isDev ? env.OAUTH_GITHUB_CLIENT_ID_DEV : env.OAUTH_GITHUB_CLIENT_ID;
const githubClientSecret = isDev
  ? env.OAUTH_GITHUB_CLIENT_SECRET_DEV
  : env.OAUTH_GITHUB_CLIENT_SECRET;

const KV_MIN_TTL_SECONDS = 60;
const COOKIE_CACHE_MAX_AGE_SECONDS = 5 * 60;
export const REVOCATION_KEY_PREFIX = "revoked-session:";
const REVOCATION_TTL_SECONDS = COOKIE_CACHE_MAX_AGE_SECONDS + 60;

// Magic-link windows. 10 min is the 2026 industry default (Linear,
// Vercel) — short enough that a leaked link is mostly stale, long
// enough to survive a tab-switch.
const MAGIC_LINK_TTL_SECONDS = 10 * 60;

// Magic-link emails anchor on the API host so verify is same-origin
// and the host-only session cookie lands. `BETTER_AUTH_URL` (set by
// canary, `SK-AUTH-017`) wins so the email link points at the canary
// worker, not the prod hostname.
const WEB_ORIGIN_DEFAULT =
  env.BETTER_AUTH_URL ?? (isDev ? "http://localhost:4321" : "https://app.nlqdb.com");
const webOrigin = env.MAGIC_LINK_WEB_ORIGIN ?? WEB_ORIGIN_DEFAULT;
const MAGIC_LINK_DEFAULT_REDIRECT = `${webOrigin}/app`;
const magicLinkRedirect = env.MAGIC_LINK_REDIRECT_URL ?? MAGIC_LINK_DEFAULT_REDIRECT;

const sendEmail = makeEmailSender({
  apiKey: env.RESEND_API_KEY,
  from: env.RESEND_FROM ?? DEFAULT_FROM,
});

// Per-email send throttle. The edge limiter (`authRateLimit`, SK-RL-008)
// is per-IP only — one IP can still spray many target inboxes. The
// throttle closes that loophole: 3 sends / 10 min per email address (hashed
// in the D1 bucket key for privacy).
const magicLinkThrottle = makeMagicLinkThrottle(env.DB, { max: 3, windowSeconds: 600 });

// Lets the `/api/auth/*` catch-all thread its request `waitUntil` into Better
// Auth's `databaseHooks`, which are otherwise awaited inline before the signup
// response. The SK-AUTH-021 welcome email hands its send here so it runs AFTER
// the response instead of blocking it — a bare un-awaited promise would be
// cancelled by the Workers runtime once the response returns. Absent (unit
// tests, the oauth-init sub-request) the hook awaits inline, which still
// delivers.
export const authWaitUntil = new AsyncLocalStorage<(p: Promise<unknown>) => void>();

// Fixed-window counter behind `secondaryStorage.increment`, which Better
// Auth's `SecondaryStorage` type requires; its own rate limit, the caller,
// is off (SK-RL-008), so no request path runs it today. The window's end rides
// in metadata so later increments keep it instead of sliding it (KV `put`
// resets expiry). The put uses a relative `expirationTtl`, never an absolute
// `expiration`: KV measures the TTL from its own receipt time, so a second
// boundary crossed in flight can't land it under KV's 60 s floor (that 400
// was a 500 on `/api/auth/get-session`).
export async function kvIncrement(kv: KVNamespace, key: string, ttl: number): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const { value, metadata } = await kv.getWithMetadata<{ exp: number }>(key);
  const live = value !== null && metadata?.exp !== undefined && metadata.exp > now;
  const exp = live ? metadata.exp : now + ttl;
  const count = (live ? Number(value) || 0 : 0) + 1;
  await kv.put(key, String(count), {
    expirationTtl: Math.max(exp - now, KV_MIN_TTL_SECONDS),
    metadata: { exp },
  });
  return count;
}

const kv = env.KV;
const secondaryStorage = {
  get: async (key: string) => kv.get(key),
  set: async (key: string, value: string, ttl?: number) => {
    const expirationTtl = ttl && ttl >= KV_MIN_TTL_SECONDS ? ttl : KV_MIN_TTL_SECONDS;
    await kv.put(key, value, { expirationTtl });
  },
  delete: async (key: string) => kv.delete(key),
  // KV has no atomic primitives: both are read-then-write, the same
  // best-effort semantics Better Auth < 1.7 had over this KV binding.
  getAndDelete: async (key: string) => {
    const value = await kv.get(key);
    if (value !== null) await kv.delete(key);
    return value;
  },
  increment: (key: string, ttl: number) => kvIncrement(kv, key, ttl),
};

export const auth = betterAuth({
  // `BETTER_AUTH_URL` lets the canary worker (`SK-AUTH-017`) point at
  // `nlqdb-api-canary.omer-hochman.workers.dev` without a parallel
  // Better Auth instance. Better Auth auto-trusts `baseURL` so callback
  // redirects to the canary origin succeed without a separate
  // `trustedOrigins` entry.
  baseURL: env.BETTER_AUTH_URL ?? (isDev ? "http://localhost:8787" : "https://app.nlqdb.com"),
  basePath: "/api/auth",
  secret: env.BETTER_AUTH_SECRET,
  database: {
    dialect: new D1Dialect({ database: env.DB }),
    type: "sqlite",
  },
  secondaryStorage,
  // Off: its counters lived in KV (one write per `/api/auth/*` request),
  // which a scanner turned into a sign-in outage. The per-IP limit runs at
  // the edge instead (`authRateLimit`, SK-RL-008).
  rateLimit: { enabled: false },
  session: {
    cookieCache: {
      enabled: true,
      maxAge: COOKIE_CACHE_MAX_AGE_SECONDS,
    },
  },
  databaseHooks: {
    session: {
      delete: {
        after: async (session) => {
          await kv.put(`${REVOCATION_KEY_PREFIX}${session.token}`, "1", {
            expirationTtl: REVOCATION_TTL_SECONDS,
          });
        },
      },
    },
    // SK-AUTH-021 — one welcome email the first time a user row is
    // created (any sign-in method). `notify()` owns the MOCK_IDP sink,
    // the OTel span, and the swallow, so a slow or failed Resend send can
    // never fail the signup. Fires once per person (not per sign-in), so
    // returning users aren't re-greeted; `idempotencyKey` (GLOBAL-005)
    // collapses any double-fire of the hook. Handed to the request
    // `waitUntil` so the once-per-user signup redirect is never delayed by
    // the send (`authWaitUntil`); inline await is the no-context fallback.
    user: {
      create: {
        after: async (user) => {
          const email = typeof user.email === "string" ? user.email : "";
          if (!email) return;
          const send = notify(env, {
            to: email,
            kind: "welcome",
            message: welcomeEmail(`${webOrigin}/app`),
            idempotencyKey: `welcome:${user.id}`,
          });
          const waitUntil = authWaitUntil.getStore();
          if (waitUntil) waitUntil(send);
          else await send;
        },
      },
    },
  },
  // SK-ANON-012 — adoption hook. On successful sign-in (magic-link
  // verify or OAuth callback), read the `__Secure-anon-bearer`
  // cookie stashed by `/api/auth/anon-stash`, verify the HMAC, and
  // call `recordAnonAdoption()` (SK-ANON-003) to migrate the anon
  // device's DB to the freshly-authed user. The cookie is cleared
  // regardless of outcome — adoption is best-effort; sign-in must
  // succeed even when adoption fails. The `nlqdb.anon.adopt` span
  // captures the outcome for triage.
  hooks: {
    after: createAuthMiddleware(async (ctx) => {
      const isAdoptablePath =
        ctx.path === "/magic-link/verify" || ctx.path.startsWith("/callback/");
      if (!isAdoptablePath) return;

      const newSession = ctx.context.newSession;
      if (!newSession) return;
      const secret = env.BETTER_AUTH_SECRET;
      if (!secret) return;
      const isProd = !isDev;
      const cookieHeader = ctx.headers?.get("cookie") ?? null;
      const signed = readStashCookie(cookieHeader, isProd);
      if (!signed) return;

      // Clear the cookie regardless of adoption outcome — it served
      // its single purpose, and leaving it set just widens the
      // theft window.
      ctx.context.responseHeaders?.append("Set-Cookie", buildClearCookie(isProd));

      const tracer = trace.getTracer("@nlqdb/api");
      await tracer.startActiveSpan("nlqdb.anon.adopt", async (span) => {
        try {
          const bearer = await verifyAnonStash(signed, secret);
          if (!bearer) {
            span.setAttribute("nlqdb.anon.adopt.outcome", "invalid_cookie");
            return;
          }
          span.setAttribute("nlqdb.user.id", newSession.user.id);
          const result = await recordAnonAdoption(
            env.DB,
            newSession.user.id,
            bearer,
            makeAclRetarget(env),
          );
          if (result.ok) {
            span.setAttribute("nlqdb.anon.adopt.outcome", result.adopted ? "adopted" : "replay");
            // SK-EVENTS-014 — "sign-in to keep". Only emitted when a DB
            // actually crossed the auth boundary (`dbId !== null`), so
            // this stays an activation event and never degenerates into
            // the sign-in stream `SK-EVENTS-006` bars.
            if (result.dbId) {
              await buildEventEmitter(env).emit({
                name: "db.adopted",
                userId: newSession.user.id,
                dbId: result.dbId,
                replay: !result.adopted,
              });
            }
          } else {
            span.setAttribute("nlqdb.anon.adopt.outcome", result.reason);
          }
        } catch (err) {
          span.recordException(err as Error);
          span.setAttribute("nlqdb.anon.adopt.outcome", "internal");
        } finally {
          span.end();
        }
      });
    }),
  },
  emailAndPassword: { enabled: false },
  socialProviders: {
    github: { clientId: githubClientId, clientSecret: githubClientSecret },
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
  },
  // Belt-and-braces canary entry — `baseURL` is auto-trusted, so the
  // single-origin canary worker doesn't strictly need this. It exists
  // for future canary surfaces that want to initiate auth flows
  // against this worker (`SK-AUTH-017`).
  trustedOrigins: isDev
    ? ["http://localhost:8787", "http://localhost:4321"]
    : [
        "https://app.nlqdb.com",
        "https://nlqdb.com",
        ...(env.CANARY_ORIGIN ? [env.CANARY_ORIGIN] : []),
      ],
  // No `crossSubDomainCookies` → no `Domain=` → host-only session cookie
  // on `app.nlqdb.com` (`SK-WEB-009`).
  advanced: {
    // D1 schema is owned by `apps/api/migrations`; Better Auth 1.7's init-time
    // introspection runs before they apply in tests and caches the mismatch.
    database: { validateSchema: false },
    // Workers carry the client IP only in Cloudflare's `cf-connecting-ip`
    // (set by the edge, not client-spoofable); Better Auth's default
    // `x-forwarded-for` is absent, which collapsed every visitor into one
    // shared rate-limit bucket per auth path.
    ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    ...(isDev
      ? {}
      : {
          cookiePrefix: "__Secure",
          defaultCookieAttributes: { sameSite: "lax", secure: true, httpOnly: true },
        }),
  },
  plugins: [
    magicLink({
      expiresIn: MAGIC_LINK_TTL_SECONDS,
      allowedAttempts: 1,
      storeToken: "hashed",
      sendMagicLink: async ({ email, url }) => {
        // Mock-IdP escape hatch (SK-AUTH-018). Preview environments
        // run with MOCK_IDP=1 so that PR previews can complete sign-in
        // without a registered OAuth callback or a configured Resend
        // domain. The throttle is bypassed too — preview tests benefit
        // from sending the same address repeatedly. The link itself is
        // the magic-link verify URL exactly as Better Auth would send
        // it; the mock-sign-in handler reads it back from KV and
        // server-side fetches the verify endpoint to mint the cookie.
        if (env.MOCK_IDP === "1") {
          captureVerifyUrl(url);
          await sinkEmail(env.KV, email, "Magic link (mock)", url);
          return;
        }

        // Per-email throttle. When over limit, drop the send silently
        // (Better Auth's verification record is harmless if the email
        // never arrives; the 10-min TTL evicts it). Returning here
        // means the legitimate user retries through the per-IP path.
        //
        // UX gap (intentional, documented for triage):
        //   Better Auth doesn't let `sendMagicLink` thread a result
        //   back to the caller, so the API still responds 200 to
        //   `/sign-in/magic-link`. A user blocked here sees "check
        //   your inbox" and an empty inbox until they re-submit
        //   enough times to also trip the per-IP limit (5/min, 429).
        //   The warning log below carries the hashed email so support
        //   can correlate inbound complaints to per-email throttle
        //   hits without ever logging the plaintext address.
        const emailHash = await hashEmail(email);
        const allowed = await magicLinkThrottle.tryConsume(emailHash);
        if (!allowed) {
          console.warn("magic-link throttle: per-email block", {
            emailHash,
            max: 3,
            windowSeconds: 600,
          });
          return;
        }

        // Prefetch protection. Outlook SafeLinks / Gmail / Defender all
        // GET URLs from emails before the user clicks; Better Auth's
        // verify endpoint consumes the token on GET, so a scanner
        // burns it. We rewrite the email URL to point at our static
        // /auth/continue page that requires a user click to navigate
        // to the actual verify endpoint.
        const continueUrl = buildContinueUrl(url, magicLinkRedirect);
        try {
          await sendEmail({
            to: email,
            ...magicLinkEmail(continueUrl),
          });
          // Best effort and off the response path: a KV blip must not fail or slow a sent sign-in.
          const remember = rememberMagicLinkRecipient(
            env.KV,
            url,
            email,
            MAGIC_LINK_TTL_SECONDS,
          ).catch(() => undefined);
          const waitUntil = authWaitUntil.getStore();
          if (waitUntil) waitUntil(remember);
          else await remember;
        } catch (err) {
          // Resend outage / rate cap / network / config error. Roll back
          // the counter so a single transient failure doesn't burn one of
          // the user's three sends in this window — otherwise a brief
          // Resend hiccup looks identical to abuse from the user's
          // side. Re-throw (a rate cap as 429, the rest as 5xx) so the UI
          // can show "couldn't send, try again" instead of a phantom
          // success.
          await magicLinkThrottle.rollback(emailHash);
          throw magicLinkSendError(err);
        }
      },
    }),
  ],
});

// Wraps Better Auth's `/api/auth/magic-link/verify?token=…&callbackURL=…`
// URL inside our `/auth/continue?next=<encoded>` page. The continue
// page renders a button the user clicks to navigate to `next`; passive
// link-scanners don't trigger that click, so the token survives.
function buildContinueUrl(verifyUrl: string, fallbackCallback: string): string {
  let next = verifyUrl;
  try {
    const parsed = new URL(verifyUrl);
    if (!parsed.searchParams.has("callbackURL")) {
      parsed.searchParams.set("callbackURL", fallbackCallback);
    }
    next = parsed.toString();
  } catch {
    // verifyUrl wasn't a valid URL — pass through unmodified.
  }
  return `${webOrigin}/auth/continue?next=${encodeURIComponent(next)}`;
}
