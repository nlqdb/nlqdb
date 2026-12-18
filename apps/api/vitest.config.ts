import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

const here = path.dirname(fileURLToPath(import.meta.url));

// Two projects so iterating on a single unit-test file doesn't pay
// the Miniflare-boot cost (>30s of `setup` per file).
//
//   unit        — pure functions with stubbed deps. Runs in node.
//                 Files: orchestrate, plan-cache, sql-validate,
//                 middleware, first-query.
//   integration — needs real D1 / KV / SELF. Runs inside Workers
//                 runtime via Miniflare. Files: health, auth, ask,
//                 rate-limit.
//
// Total runtime today: 30-45s for the integration suite, 1-2s for
// units. Single-file vitest invocations short-circuit to one project.
export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(here, "migrations"));
  return {
    test: {
      projects: [
        {
          extends: true,
          resolve: {
            alias: {
              "libpg-query/wasm/libpg-query.wasm": path.resolve(
                here,
                "test/libpg-query-wasm-shim.ts",
              ),
            },
          },
          test: {
            name: "unit",
            include: [
              "test/http.test.ts",
              "test/byollm.test.ts",
              "test/premium.test.ts",
              "test/secret-envelope.test.ts",
              "test/orchestrate.test.ts",
              "test/plan-normalize.test.ts",
              "test/diag.test.ts",
              "test/plan-cache.test.ts",
              "test/sql-validate.test.ts",
              "test/middleware.test.ts",
              "test/principal.test.ts",
              "test/api-keys.test.ts",
              "test/turnstile.test.ts",
              "test/anon-rate-limit.test.ts",
              "test/auth-rate-limit.test.ts",
              "test/anon-create-gate.test.ts",
              "test/anon-global-cap.test.ts",
              "test/first-query.test.ts",
              "test/stripe-webhook.test.ts",
              "test/stripe-webhook-order.test.ts",
              "test/stripe-checkout.test.ts",
              "test/stripe-portal.test.ts",
              "test/stripe-plan-switch.test.ts",
              "test/billing-status.test.ts",
              "test/chat-orchestrate.test.ts",
              "test/email.test.ts",
              "test/email-notify.test.ts",
              "test/first-error-email.test.ts",
              "test/internal-alert.test.ts",
              "test/auth-failure-report.test.ts",
              "test/magic-link-send-error.test.ts",
              "test/events-emitter.test.ts",
              "test/demo.test.ts",
              "test/chat-demo-shortcut.test.ts",
              "test/icp-scrape.test.ts",
              "test/icp-score.test.ts",
              "test/icp-cluster.test.ts",
              "test/kv-throttle.test.ts",
              "test/anon-adopt.test.ts",
              "test/anon-stash.test.ts",
              "test/databases-list.test.ts",
              "test/db-sweep.test.ts",
              "test/events-feature.test.ts",
              "test/mock-email-sink.test.ts",
              "test/oauth-mcp-bridge.test.ts",
              "test/workload-analyser/*.test.ts",
              "src/admin/gate.test.ts",
              "src/synthetic-ua.test.ts",
              "src/https-enforce.test.ts",
              "src/marketing-mirror.test.ts",
              "src/databases/list.test.ts",
              "src/db-registry.test.ts",
              "src/db-connect/**/*.test.ts",
              "src/db-create/**/*.test.ts",
              "src/ask/sql-validate-ddl.test.ts",
              "src/grant-status.test.ts",
              "src/grant-role.test.ts",
              "src/grant-provision.test.ts",
              "src/grant-provision-exec.test.ts",
              "src/grant-exec.test.ts",
              "src/grant-read.test.ts",
              "src/grant-resolve.test.ts",
              "src/grant-orchestrate.test.ts",
              "src/grant-ask-io.test.ts",
              "src/grant-ask.test.ts",
              "src/grant-scoping.integration.test.ts",
              "src/grant-revocation.integration.test.ts",
              "src/ask/grant-scope.test.ts",
              "src/ask/route-ask.test.ts",
              "src/ask/route-granted-ask.test.ts",
              "src/ask/prelude.test.ts",
              "src/ask/recent-tables.test.ts",
              "src/ask/retry.test.ts",
              "src/ask/diff.test.ts",
              "src/ask/write-constraint.test.ts",
              "src/ask/exec-classify.test.ts",
              "src/ask/demand-signal.test.ts",
              "src/ask/destructive-clarify.test.ts",
              "src/ask/constraint-clarify.test.ts",
              "src/ask/extend.test.ts",
              "src/ask/frontier-router.test.ts",
              "src/ask/orchestrate.test.ts",
              "src/ask/schema-mismatch.test.ts",
              "src/ask/summarize-gate.test.ts",
              "src/ask/memory-exec-steps.test.ts",
              "src/run/orchestrate.test.ts",
              "src/insert/*.test.ts",
              "src/memory/expire.test.ts",
              "src/scheduled/jobs.test.ts",
              "src/db-sweep/role-reap.test.ts",
              "src/memory/remember.test.ts",
              "src/pack-runner/**/*.test.ts",
            ],
          },
        },
        {
          extends: true,
          plugins: [
            cloudflareTest({
              // `main` makes the worker run in the same isolate as
              // the tests so vi.mock of modules imported by the
              // worker entrypoint propagates through SELF.fetch (per
              // Cloudflare docs). Worker-module mocking is still
              // partially broken upstream — `cloudflare/workers-sdk
              // #10201` — see auth.test.ts coverage trade-off.
              main: "./src/index.ts",
              singleWorker: true,
              isolatedStorage: true,
              wrangler: { configPath: "./wrangler.toml" },
              miniflare: {
                bindings: {
                  NODE_ENV: "test",
                  BETTER_AUTH_SECRET:
                    "test-better-auth-secret-placeholder-please-do-not-use-in-prod",
                  OAUTH_GITHUB_CLIENT_ID: "test-gh-prod-id",
                  OAUTH_GITHUB_CLIENT_SECRET: "test-gh-prod-secret",
                  OAUTH_GITHUB_CLIENT_ID_DEV: "test-gh-dev-id",
                  OAUTH_GITHUB_CLIENT_SECRET_DEV: "test-gh-dev-secret",
                  GOOGLE_CLIENT_ID: "test-google-id",
                  GOOGLE_CLIENT_SECRET: "test-google-secret",
                  // Tawk Secure Mode key (SK-WEB-025) — /api/tawk/identity HMACs
                  // the session email with it. Inert for every other route.
                  TAWK_TO_API_KEY: "test-tawk-secret-key",
                  TEST_MIGRATIONS: migrations,
                },
              },
            }),
          ],
          test: {
            name: "integration",
            include: [
              "test/health.test.ts",
              "test/auth.test.ts",
              "test/ask.test.ts",
              "test/cors.test.ts",
              "test/rate-limit.test.ts",
              "test/magic-link.test.ts",
              "test/tawk-identity.test.ts",
              "test/errors-web.test.ts",
              "test/keys-mint.test.ts",
              "test/grants.test.ts",
              "test/grant-usage.test.ts",
              "test/grant-usage-route.test.ts",
              "test/byollm-account.test.ts",
              "test/byollm-endpoints.test.ts",
              "test/premium-interest.test.ts",
              "test/pivot-interest.test.ts",
              "test/pmf-survey.test.ts",
              "test/models.test.ts",
              "test/databases-delete.test.ts",
              "test/databases-create.test.ts",
              "test/pack-import-auth.test.ts",
              "test/db-connect.test.ts",
              "test/ask-dispatch.test.ts",
              "test/exec-acl-heal.test.ts",
              "test/libpg-query-workerd.test.ts",
              "test/first10.test.ts",
              "test/run.test.ts",
              "test/insert.test.ts",
              "test/admin-metrics.test.ts",
              "test/dba-changes.test.ts",
            ],
            setupFiles: ["./test/apply-migrations.ts"],
          },
        },
      ],
    },
  };
});
