# Decisions Log — `GLOBAL-NNN`

Cross-cutting decisions that need the five-field record
(`docs/END_GOAL.md` states principles directly, with no ID). Each
`GLOBAL-NNN` is a self-contained file under
[`docs/decisions/`](./decisions/) — that is the canonical text. **This
file is the index.**

When you change a GLOBAL, edit only its file under `docs/decisions/`
(one place). Features under `docs/features/` reference the GLOBAL by ID;
they don't duplicate the body. If a change affects how a feature
applies the rule, update that feature's `## GLOBALs governing this
feature` commentary in the same PR
(see [`docs/feature-conventions.md`](./feature-conventions.md) §5).

Every block follows
[`docs/feature-conventions.md`](./feature-conventions.md) §4 — the five
fields, core values cited by name from
[`docs/architecture.md`](./architecture.md) §0.

To find every feature affected by a GLOBAL:

```bash
grep -rn 'GLOBAL-007' docs/features/
```

## Index

| ID | Title | Primary surface(s) | Status |
|----|-------|---------------------|--------|
| [GLOBAL-001](./decisions/GLOBAL-001-sdk-only-http-client.md) | SDK is the only HTTP client | every surface | active |
| [GLOBAL-002](./decisions/GLOBAL-002-behavior-parity.md) | Behavior parity across surfaces | every surface | active |
| [GLOBAL-003](./decisions/GLOBAL-003-all-surfaces-one-pr.md) | New capabilities ship to all surfaces in one PR | every surface | active |
| [GLOBAL-004](./decisions/GLOBAL-004-logical-schema-evolves.md) | The logical schema is inferred and evolves in both directions; physical layout reshapes freely | schema-widening, plan-cache, db-adapter, multi-engine-adapter, engine-migration | superseded in part by [GLOBAL-043](./decisions/GLOBAL-043-attach-first-autonomous-dba.md) |
| [GLOBAL-005](./decisions/GLOBAL-005-idempotency-key.md) | Every mutation accepts `Idempotency-Key` | every mutating endpoint | active |
| [GLOBAL-006](./decisions/GLOBAL-006-plan-cache-content-addressing.md) | Plans content-addressed by `(schema_hash, query_hash)` | plan-cache, ask-pipeline | active |
| [GLOBAL-007](./decisions/GLOBAL-007-no-login-wall.md) | No login wall before first value; no access gate, ever | auth, web-app, cli, ask-pipeline | active |
| [GLOBAL-008](./decisions/GLOBAL-008-one-better-auth-identity.md) | One Better Auth identity across all surfaces | auth, cli, mcp, web-app | active |
| [GLOBAL-009](./decisions/GLOBAL-009-silent-token-refresh.md) | Tokens refresh silently — never surface a 401 | auth, sdk, cli, mcp | active |
| [GLOBAL-010](./decisions/GLOBAL-010-keychain-credentials.md) | Credentials live in OS keychain; `NLQDB_API_KEY` is the CI escape hatch | cli, mcp, api-keys | active |
| [GLOBAL-011](./decisions/GLOBAL-011-honest-latency.md) | Honest latency — show the live trace; never spinner-lie | web-app, ask-pipeline, observability | active |
| [GLOBAL-012](./decisions/GLOBAL-012-one-sentence-errors.md) | Errors are one sentence with the next action | every surface | active |
| [GLOBAL-013](./decisions/GLOBAL-013-free-tier-bundle-budget.md) | $0/month for the free tier; Workers free-tier bundle ≤ 3 MiB compressed | every package | active |
| [GLOBAL-014](./decisions/GLOBAL-014-otel-on-external-calls.md) | OTel span on every external call (DB, LLM, HTTP, queue) | observability, every surface | active |
| [GLOBAL-015](./decisions/GLOBAL-015-power-user-escape-hatch.md) | Power users always have an escape hatch (raw SQL/Mongo/connection string) | db-adapter, ask-pipeline, cli | active |
| [GLOBAL-016](./decisions/GLOBAL-016-mature-packages-no-rc.md) | Reach for small mature packages before DIY; hard-pass on RC on the critical path | every package — baseline | active |
| [GLOBAL-017](./decisions/GLOBAL-017-one-way-to-do-things.md) | One way to do each thing — `/v1/ask` is the single NL entry; one REST resource per control-plane object; no aliases | every surface | active |
| [GLOBAL-018](./decisions/GLOBAL-018-instant-revocation.md) | Revocation is instant and visible across devices | auth, api-keys | active |
| [GLOBAL-019](./decisions/GLOBAL-019-apache2-open-source-core.md) | Free + Open Source core (FSL-1.1-ALv2, source-available, auto-converts to Apache-2.0); Cloud is convenience, not a moat | every package — baseline | active |
| [GLOBAL-020](./decisions/GLOBAL-020-zero-config-first-60s.md) | No "pick a region", no config files in the first 60s | web-app, cli, ask-pipeline | active |
| [GLOBAL-021](./decisions/GLOBAL-021-external-system-ownership.md) | Each external system has one canonical owning module | every package — baseline | active |
| [GLOBAL-022](./decisions/GLOBAL-022-recoverable-failures-retry-to-success.md) | Recoverable failures retry to success — never surface a fixable error | sdk, ask-pipeline, llm-router, idempotency, observability | active |
| [GLOBAL-023](./decisions/GLOBAL-023-trust-ux-baseline.md) | Trust UX baseline — diff preview, visible SQL trace, refuse-on-low-confidence | ask-pipeline, web-app, cli, elements, mcp-server | active |
| [GLOBAL-024](./decisions/GLOBAL-024-demand-signal-telemetry.md) | Demand-signal telemetry on every "not yet" path | every surface, events-pipeline | active |
| [GLOBAL-025](./decisions/GLOBAL-025-north-star.md) | North-star: engine quality (the attached autonomous DBA, KPIs A–C in GLOBAL-043), onboarding, UX, performance — explicit KPIs | every feature | active |
| [GLOBAL-026](./decisions/GLOBAL-026-llm-strategy-byollm-hosted-premium.md) | LLM strategy: free chain forever, BYOLLM for everyone, hosted premium on paid (flat sub + included request allowance + soft-meter overage, 0% markup) | llm-router, premium-tier, stripe-billing, api-keys, sdk | active |
| [GLOBAL-028](./decisions/GLOBAL-028-acquisition-progress-tracker.md) | `docs/research/automated-icp-validation-plan.md` is the canonical acquisition progress tracker (with its mirror); all updates are agent-ran | icp-mining, web-app | active |
| [GLOBAL-029](./decisions/GLOBAL-029-acquisition-verification-tracker.md) | `docs/research/automated-icp-validation-plan-verification.md` mirrors the impl plan; tracks per-flow walkthrough-by-agent status | icp-mining, web-app | active |
| [GLOBAL-030](./decisions/GLOBAL-030-evidence-grade-acquisition-tracker-edits.md) | Evidence-grade acquisition tracker edits require verification artifacts, synced mirrors, and self-review | icp-mining, web-app | active |
| [GLOBAL-031](./decisions/GLOBAL-031-byo-secret-envelope.md) | One AES-256-GCM at-rest envelope (`secret-envelope.ts`) + one Workers-held KEK for every bring-your-own secret — BYOLLM keys and BYO Postgres/ClickHouse URLs; AAD-bound to owner, fail-loud on missing KEK | premium-tier, db-adapter, multi-engine-adapter, api-keys | active |
| [GLOBAL-032](./decisions/GLOBAL-032-top-5-user-flows-canonical.md) | The canonical user flows in the acquisition tracker (FLOW-001/002/003/005); each must have at least one agent-runnable end-to-end walker that ran against the deployed surface within the last seven days | icp-mining, stranger-test, web-app, mcp-server | active |
| [GLOBAL-033](./decisions/GLOBAL-033-resolution-defaults.md) | Resolution defaults — close open questions from the documented values via a default ladder; escalate only genuine money/strategy/legal bets; parked items rewritten as "Parked until `<trigger>`" | every feature | active |
| [GLOBAL-034](./decisions/GLOBAL-034-analytics-stack.md) | Analytics stack — Cloudflare Web Analytics for public pageviews (free, no SDK, no cookie banner); PostHog for product analytics (server-side events sink + client SDK on `/app` only), marketing stays SDK-free; Plausible dropped | web-app, comparison-pages, solve-pages, blog, docs-site, events-pipeline | active |
| [GLOBAL-035](./decisions/GLOBAL-035-byo-egress-guard.md) | One shared egress guard (`packages/db/src/egress-guard.ts`) for every BYO outbound DB connection host — literal IPs in loopback / private / link-local / CGNAT / this-host / multicast / reserved ranges (incl. the IPv4-mapped/-compatible/6to4/NAT64 IPv6 forms and decimal/hex/octal encodings) rejected fail-loud; DNS names flagged for a connect-time resolve-then-recheck | db-adapter, multi-engine-adapter | active |
| [GLOBAL-037](./decisions/GLOBAL-037-schema-only-llm-egress.md) | LLM egress is three enumerated lanes (amended 2026-08-07, founder-approved): planning = schema-only (cell-values never; `value-retrieval` stays unbuilt); narration = returned rows, disclosed + opt-out, skipped by default on knowledge/granted paths once EK-09 ships; interview/extraction = founder-approved authoring carve-out (own tenant only, `INV-EKP-037`). No new lane, no widening, without the founder | ask-pipeline, quality-eval, expert-knowledge-platform | active |
| [GLOBAL-038](./decisions/GLOBAL-038-gtm-pmf-instrumentation.md) | GTM/PMF instrumentation is first-class — one canonical acquisition metric set (real-strangers split) computed from D1, admin-gated `GET /v1/admin/metrics` + daily `gtm_snapshots`, rendered at `/app/admin/`; amends GLOBAL-025's growth-NSM rejection in part. Instrument only — the operating focus lives in GLOBAL-043 | gtm-metrics, web-app, onboarding | active |
| [GLOBAL-039](./decisions/GLOBAL-039-https-only-hsts.md) | Production hosts are https-only — dynamic workers 301 http→https + stamp HSTS (`max-age=31536000; includeSubDomains`, no `preload`); static-asset surfaces ship the same header via `_headers`; dev/preview hosts exempt; every new public host wires one of the two mechanisms in its creating PR | web-app, docs-site, mcp-server | active |
| [GLOBAL-040](./decisions/GLOBAL-040-guided-turn-not-dead-end.md) | Ambiguity and low confidence resolve as a guided one-click `clarify_required` turn, never a dead-end error — one contract for routing/destructive/missing-reference/low-confidence; a below-floor plan is still never silently executed, but its outcome is a continuation not a typed failure; `low_confidence` folds into the clarify rail. Replaces GLOBAL-023 rule (3) "refuse rather than guess" → "clarify rather than guess" | trust-ux, ask-pipeline, premium-tier | active |
| [GLOBAL-041](./decisions/GLOBAL-041-autonomous-dba.md) | nlqdb is an autonomous DBA — no data modeling by the developer: schema inferred from inserts/reads, evolved in both directions (versioned + previewed), continuously optimized (stats, plans, indexes, layout, engine placement), shown in a dashboard with 1-click apply/undo; NL→SQL is the interface, not the product; structured writes inferred deterministically (no LLM on the write path), LLM judgement async as proposals. Three engine KPIs (first-insert inference, evolution-without-user-action, optimizer yield), the Phase A/B/C build order and gates, Phase A measured on rateme12's writes; acquisition paused except ~10 founder-recruited builders after the rateme12 cutover, Show HN on the love gate, depth only (supersedes GLOBAL-038's operating focus); BIRD/Spider = regression alarm; premium tier stays, DBA pricing after Phase B | every feature | superseded by [GLOBAL-043](./decisions/GLOBAL-043-attach-first-autonomous-dba.md) |
| [GLOBAL-042](./decisions/GLOBAL-042-dogfood-iteration-loop.md) | The agent builds a real product on nlqdb through the public surfaces only (first target: rateme12), nlqdb creating and optimizing the schema from scratch — the real schema is never an input; success = as good as or better than the real one; each iteration ends with a retro in `docs/history/dogfood-iterations/` then full cleanup before the next; rethinking GLOBALs/SK-IDs is expected. Drives and measures GLOBAL-041 Phase A | every feature, /daily | goal + iteration 001 superseded by GLOBAL-043; the loop stays |
| [GLOBAL-043](./decisions/GLOBAL-043-attach-first-autonomous-dba.md) | Attach-first: the autonomous DBA attaches to the database a team already has (Postgres primary; D1 engine #2 and the live rateme12 dogfood) and runs one deterministic loop — observe → propose → apply → verify → revert — never on the request path, no LLM in any hot path; one proposal object with `apply`/`reject` on web, CLI, API and MCP, the ledger naming who decided, auto-apply off by default, auto-revert always on; four onboarding doors; KPIs A (time-to-first-proposal) / B (applied with measured p95 gain) / C (regressions auto-reverted); 2-week Postgres spike gates the deletion series. Supersedes GLOBAL-041 items 1–2 + phases + KPIs 1–2 and GLOBAL-042's migrate goal. Amended 2026-11-07: the organic-search (SEO) lane is un-paused — 1,000 Google clicks / 28 d and DR4 ≥ 20 by 2027-05-07; `/solve`, `/vs`, `/blog` leave the deletion series. Amended 2026-12-04: all content and acquisition work resumes (EK stays paused) | every feature, /daily | active |

## Adding a new GLOBAL

1. Pick the next `GLOBAL-NNN` (sticky; never renumber).
2. Create `docs/decisions/GLOBAL-NNN-<slug>.md` with the five-field
   block. Slug is kebab-case, derived from the title.
3. Add a row to the index above.
4. For each affected feature, add a one-line reference under its
   `## GLOBALs governing this feature` section. Add nested
   commentary only when the GLOBAL has a feature-specific
   implication worth calling out.
5. Per `CLAUDE.md` P3, `GLOBAL-NNN` lands **before** any code that
   depends on it.
