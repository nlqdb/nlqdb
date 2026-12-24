---
name: engine-migration
description: Phase 3 reshape loop — intra-engine Pipe creation today; cross-engine PG ↔ ClickHouse / Redis migration deferred.
when-to-load:
  globs:
    - apps/api/src/workload-analyser/**
    - packages/db/src/clickhouse-tinybird/pipe-management.ts
    - packages/db/**
  topics: [engine-migration, workload-analyser, phase-3]
---

# Feature: Engine Migration

**One-liner:** Reshape loop — daily workload analyser creates Tinybird Pipes for hot ClickHouse fingerprints and writes advisory audit rows for hot Postgres ones; cross-engine migration still planned.
**Status:** partial — intra-engine reshape live (`SK-MIGRATE-001..006`); the attach loop is `GLOBAL-043` roadmap item 1 — its Postgres Tier 0 observer (unindexed FKs) and Tier 1 observer (`pg_stat_statements` windows → selective seq-scanned equality filters, with at most one range column as the index's last key (a selective one on a partition waits for its parent's index; a parameter-bound range is judged on its fingerprint's measured rows per call, not the generic plan's fixed guess), with a mean + 1.65 σ p95 estimate per fingerprint) ship as `create_index` proposals with inverses; `applyProposal` / `verifyApplied` (`packages/db/src/dba-apply-postgres.ts`) apply one, re-read its fingerprint and run its stored inverse when its p95 est. is > 10 % worse. The API door (`POST /v1/attach`, an alias of `/v1/db/connect` that defaults to Postgres) observes Tier 0 on the connect socket and writes the DB row and its proposals to the ledger in one D1 batch. `POST /v1/proposals/:id/apply|reject` decide one: a compare-and-set flips the row first, `decided_by` names the principal, a failed apply returns it to `proposed` (migration `0040`); the DDL and inverse must pass `validateProposalDdl` (`GLOBAL-043` item 7) before any socket opens. Apply builds inside the request until it is queued for a low-load window (`END_GOAL.md` row 4). Verify runs after the window: apply keeps its fingerprint's counters (`verify_from`, migration `0041`), and the hourly `dba_verify` job (`verifyDue`) diffs them once 72 h have passed, records the verdict (`verification`) and marks a reverted row `reverted`. Tier 1 runs on a schedule: the hourly `dba_observe` job (`observeDue`, `apps/api/src/dba-observe.ts`) keeps each attached DB's counters (`observe_from`, migration `0042`), diffs them once 24 h have passed and records the window's proposals, skipping any DDL already in the ledger, so a reject or revert is never re-proposed. All four doors reach it: API, CLI, MCP and web (`/app/connect` → Apply / Reject in `/app/dba`). D1: the API door (and `@nlqdb/sdk` `attach()`) takes `{engine:"d1", account_id, database_id, token}`; Tier 0 (`observeD1Catalog`), the schema read and apply (`applyD1Proposal`: the DDL + `PRAGMA optimize` in one request, checked by re-render, `isD1ProposalDdl`) go over REST (`d1RestBatch`). Tier 1 (`observeD1Workload`) turns `readD1QueryInsights` (GraphQL `d1QueriesAdaptiveGroups`) into proposals in `dba_observe` from its first tick (Cloudflare keeps the insights; `observe_from` holds the next window's start hour); a join or subquery is planned too: each `SCAN` of an app table, or search through an automatic index D1 builds per run, is keyed by that automatic index's key, else the text's equalities on that alias (on values with no `OR`, else its join keys; a key holding the rowid is already covered); where each text leaves it — an aggregate, a text the analytics clipped at 4,095 characters, an index already serving it, a scan with no equality key — is counted per stage (`D1Tier1Funnel`): texts on the span, texts and rows read in the rateme12 CI log. D1 verify: `dba_verify` re-reads the insights from the first full hour after the apply and `verifyD1Applied` (`packages/db/src/dba-apply-d1.ts`) runs the stored inverse when the query's mean time or rows read per run is > 10 % worse (D1 keeps no percentile). Playbook kind 1 (unused-index drops, `GLOBAL-043` item 8) runs through the same jobs and verbs on both engines: `dba_observe` also records `drop_index` proposals (Postgres `observeUnusedIndexes`, D1 `observeD1UnusedIndexes` from the window texts' plans), each with its `CREATE INDEX` inverse — on a D1 the index's stored `sqlite_master.sql`, which `isD1ProposalDdl` passes only as one `CREATE INDEX` of that index on its table with no `;` or comment outside a quoted token — and `dba_verify` keeps a drop on its table's writes (a D1's rows written per run) and rebuilds it on a read regression; all four doors attach a D1: the API, the CLI (`nlq attach --database-id`), MCP (`nlqdb_connect_database` with `engine:"d1"`, `account_id`, `database_id`, `token`) and web (`/app/connect` with engine "Cloudflare D1", deep link `?engine=d1`: token + account id + database id, first proposals → `/app/dba`); `GET /v1/databases` lists a D1 as `postgres` until `Engine` widens to `d1`. Playbook kind 2 (autovacuum tunes, Postgres only) runs through the jobs and verbs on a synthetic Postgres: `observeAutovacuumLag` (`packages/db/src/dba-observe-postgres-autovacuum.ts`) proposes `tune_autovacuum` — the table's own `autovacuum_vacuum_scale_factor = 0.02`, inverse `RESET` — for a table the window touched with ≥ 10 % and ≥ 1,000 rows dead and no scale factor or `autovacuum_enabled` of its own (`applyProposal` re-checks that), and `verifyApplied` resets it when any read or write of its table is > 10 % worse (`judgeTuned`) — only while the table is still at 0.02, so `RESET` never erases a value the owner set since (a reset that finds one records an `unmeasured` verdict instead of throwing). The `dba_observe` job proposes it beside the index kinds, the apply verb's DDL check admits only `ALTER TABLE <schema>.<table> SET (autovacuum_vacuum_scale_factor = <0–1>)` with the `RESET` of that one parameter on the same table, and the `dba_verify` job judges it on its table's fingerprints. CI's `spike-attach` job runs `observeAutovacuumLag` read-only on the spike Postgres and logs counts only.
**Owners (code):** `apps/api/src/workload-analyser/**`, `packages/db/src/clickhouse-tinybird/pipe-management.ts`, `apps/api/migrations/0008_workload_analyser_audit.sql`
**Cross-refs:** `multi-engine-adapter/FEATURE.md` `SK-MULTIENG-003` (the rule this feature operationalises) · `events-pipeline/FEATURE.md` `SK-EVENTS-009` (the `query_log` Data Source the analyser reads) · `plan-cache/FEATURE.md` `SK-PLAN-002` (cache key must outlive reshape) · `GLOBAL-043` (roadmap + exit gate) · `docs/performance.md §3.1` (`nlqdb.workload_analyser.*` spans)

## Touchpoints — read this feature before editing

- `apps/api/src/workload-analyser/**` (cron, analyser, policy, wiring)
- `packages/db/src/clickhouse-tinybird/pipe-management.ts` (Tinybird Pipes management API owner per `GLOBAL-021`)
- `apps/api/src/scheduled/jobs.ts` — the `workload_analyser`, `dba_observe` and `dba_verify` rows (SK-HDC-023 owns the trigger); `apps/api/src/dba-verbs.ts` — the verbs and verify; `apps/api/src/dba-observe.ts` — the scheduled Tier 1 observer
- `apps/api/migrations/0008_workload_analyser_audit.sql`
- `packages/db/src/dba-*.ts`, `packages/db/src/d1/rest.ts` — the engine-agnostic `Proposal`, the per-engine observers, the D1 REST client; CI's `test-dba-postgres` job seeds `packages/db/test/fixtures/dba-synthetic-seed.sql`, D1 tests run on miniflare.
- `apps/api/src/dba-changes.ts`, `apps/web/src/pages/app/dba.astro`, `apps/web/src/components/dba/**` — the change ledger and `/app/dba`, with Apply / Reject on each proposal. Parity (`GLOBAL-003`): SDK (`listChanges`, `attach`, `applyProposal`, `rejectProposal`), CLI (`nlq attach` / `proposals` / `apply` / `reject`), MCP (`nlqdb_list_proposals` / `nlqdb_apply_proposal` / `nlqdb_reject_proposal`), web (`/app/connect` → `/app/dba`). Gap: per-category auto-apply and agent limits in `/app/dba` (`END_GOAL.md` row 7). MCP attach needs an `sk_live_` key: `sk_mcp_` decides proposals but gets `connect_requires_account` (`SK-APIKEYS-015`) — open against `END_GOAL.md` row 8.

## Decisions

### SK-MIGRATE-001 — Daily 04:00 UTC cron; all tiers in scope (no per-tier gating in v1)

- **Decision:** The workload analyser runs once per day at 04:00 UTC as a scheduled job on `apps/api`. Every ClickHouse-backed and Postgres-backed user DB is in scope regardless of tier (Free, Hobby, Pro).
- **Core value:** Simple, Bullet-proof, Honest latency
- **Why:** One schedule means one set of dashboards, spans, and runbook. 04:00 UTC sits in the cross-region quiet window between US and EU traffic peaks. Tier-gating the analyser would force two code paths and two performance stories — premature given Tinybird Free's write budget already absorbs Phase 1's reshape volume.
- **Consequence in code:** The `workload_analyser` row in `apps/api/src/scheduled/jobs.ts` (`when: at(4)`) calls `runWorkloadAnalyser`; it ack-and-skips without `TINYBIRD_TOKEN`. Tier checks (`databases.tier`, `users.tier`) do not appear in `apps/api/src/workload-analyser/**`. Reviewers reject any tier gate added inside the analyser hot path — adding one is a new SK-MIGRATE supersession block.
- **Alternatives rejected:**
  - Hourly cadence — burns Tinybird Free's 1k reads/day budget chasing high-frequency churn that the sustained-window in `SK-MIGRATE-002` already filters out.
  - Free-tier opt-out — Free is where the architecture-is-hidden thesis pays off; gating analysis there leaves the headline feature half-implemented.
  - On-demand reshape (run when a query is hot) — couples request latency to the cron path; defeats `Honest latency`.

### SK-MIGRATE-002 — Promotion thresholds: ≥25 calls AND p99 ≥500ms AND ≥1 distinct UTC-day across a 7-day window

- **Decision:** A `(db_id, schema_hash, query_hash)` fingerprint is promoted to a reshape proposal only when **all three** thresholds are met across the trailing 7 days of `query_log` rows: call count ≥25, p99 `orchestrator_ms` ≥500, distinct UTC-day count ≥1. Thresholds are pinned constants in `apps/api/src/workload-analyser/policy.ts`. The "distinct users ≥1" recommendation is operationalised as distinct UTC-day count because `query_log` carries `db_id` + `ts` but no `user_id` (the W4 contract is anonymised by design — see `events-pipeline/FEATURE.md` `SK-EVENTS-009`); within a single `db_id` the row stream is one tenant by construction, so day-spread is the closest available proxy for "this is a real workload, not a single self-loop".
- **Core value:** Bullet-proof, Honest latency, Free
- **Why:** A 7-day window survives one-shot batch jobs and aligns with the `query_log` Data Source's daily partitioning (90-day TTL). ≥25 calls is above the long-tail noise floor where chance fluctuations dominate. The p99 floor (≥500ms) targets queries where a Pipe materialisation actually changes user-perceived latency — sub-500ms tails don't pay back the cron's complexity. The conjunctive (`AND`) combiner beats `OR`: any single signal can fire on a backfill / load-test / forgotten dashboard, but all three together is a real workload pattern.
- **Consequence in code:** `policy.ts` exports the four named constants (`WINDOW_DAYS=7`, `MIN_CALLS=25`, `MIN_P99_MS=500`, `MIN_DISTINCT_DAYS=1`). `analyseQueryLog(rows, policy)` is a pure function — no `Date.now()`, no environment access, no I/O — so unit tests pin behaviour against fixed-frame fixtures. Changing a threshold = a code edit + a new SK-MIGRATE supersession block; reviewers reject env-var knobs.
- **Alternatives rejected:**
  - OR'd combiner (any of the three) — hot-cold conflation; one-shot loads trip it.
  - Higher call floor (e.g. ≥100/day) — locks out Phase-1 traffic shapes where 25 calls/week is "real".

### SK-MIGRATE-003 — The analyser proposes for every engine, including Postgres DDL; proposals land in a dashboard and apply in one click with undo

- **Decision:** The workload analyser emits typed proposals for every engine — `create_index`, `drop_index`, `tune_autovacuum`, `retype_column`, `drop_column`, `rename_column`, `move_to_engine`, `clickhouse_pipe_create` — each carrying its reasoning, expected impact (affected fingerprints, predicted p95 delta) and its **recorded inverse**. Proposals land in the optimizer dashboard; apply is one click, undo is the inverse, both under `SK-HDC-010` timeouts with an `Idempotency-Key` (`GLOBAL-005`) and an OTel span (`GLOBAL-014`). Logical proposals bump `schema_hash` (`SK-SCHEMA-009`); physical ones never do. Auto-apply is an **opt-in policy added later**, defaulting to physical, non-destructive proposals only.
- **Core value:** Bullet-proof, Honest latency, Effortless UX
- **Why:** An advisor tab nobody reads is what every DB host already ships (`GLOBAL-043`); the value is in acting — previewed and undoable. Recording the inverse before apply is what makes Postgres DDL from an automated path safe.
- **Consequence in code:** `proposal.kind` is the discriminant of one typed union compiled by one DDL compiler (mirrors `compile-ddl.ts`); adding a kind = a union member, a compiler arm and an inverse. The first Postgres kind is `create_index` (replacing the empty advisory audit row the v1 cron wrote). Reviewers reject any apply path without a recorded inverse. KPI B (`GLOBAL-043`) is measured from the applied-history table.
- **Alternatives rejected:**
  - Advisory-only Postgres (the v1 rule) — surfaced nothing anyone acted on.
  - Auto-apply everything from the cron — destructive logical changes need the one-click gate until the KPI-3 regression floor is proven.

### SK-MIGRATE-004 — `schema_hash` is invariant across reshape; tests assert before/after byte-equality

- **Decision:** Pipe creation MUST NOT change the logical schema or bump `schema_hash`. The cron records the DB's `schema_hash` before each reshape and asserts equality after the reshape lands. Any divergence aborts the reshape and surfaces in the audit row's `reasoning`.
- **Core value:** Bullet-proof, Fast
- **Why:** This is the operationalisation of `GLOBAL-004` and `SK-MULTIENG-003` for the analyser. Bumping `schema_hash` on physical reshape would invalidate every cached plan whose key contains it (`GLOBAL-006`) — every analyser tick would force the LLM to replan every cached query. The whole reason the analyser is permitted to mutate physical layout is that it doesn't touch the logical surface; if a future Pipe SQL ever references a wider field set than the existing logical schema, the reshape is wrong and aborts.
- **Consequence in code:** `apps/api/src/workload-analyser/cron.ts` re-reads the DB's `schema_hash` from D1 after every successful Pipe creation. A mismatch records `reasoning="schema_hash_drift_aborted"` and rolls back the Pipe (best-effort `dropPipe`). Tests in `apps/api/test/workload-analyser/` assert byte-equality of `schema_hash` across the reshape — a failed assertion is a reviewer-blocker, not a flake.
- **Alternatives rejected:**
  - Bump `schema_hash` and call the reshape "logical too" — destroys the plan-cache, defeats the analyser thesis.
  - Skip the equality check (trust the Pipe creation) — would let a silent semantic drift through; the assertion is cheap and catches bugs in the Pipe SQL builder.
  - Per-engine `schema_hash` rules — fragments `GLOBAL-004`, harder to audit.

### SK-MIGRATE-005 — Audit row per reshape; `/v1/ask` surfaces a one-line `pipe_advisory` when within 24h

- **Decision:** Every reshape (every `proposal.kind` — `clickhouse_pipe_create`, `create_index`, …) writes one row to D1's `workload_analyser_runs` table with full before/after snapshots and a one-sentence `reasoning`. When `/v1/ask` resolves a `(db_id, query_hash)` for which an audit row was written within the last 24h, the response carries a `pipe_advisory` field — surfaces render it as one line in the trace ("pipe: <name> (created Nh ago)").
- **Core value:** Honest latency, Effortless UX
- **Why:** The audit table is the operational source of truth (operators query it directly). The `/v1/ask` field is a forward-compat hook so the user-visible signal lands the day read-path routing through Pipes does; if we waited to wire the trace until routing existed, every later worksheet would have to revisit `/v1/ask`. **Caveat:** in v1 Pipe creation does not change the read path — the trace line advertises a Pipe that was created but isn't yet on the hot path.
- **Consequence in code:** `OrchestrateDeps.lookupPipeAdvisory?(dbId, queryHash) → Promise<PipeAdvisory | null>` — orchestrate calls it once after `queryHash` lands and folds the result onto `AskResult.pipe_advisory` when non-null. SSE mode emits a `pipe_advisory` event before `plan_pending`. Tests stub the dep; production wires it to a D1 query against `workload_analyser_runs` with a 24h window. The single extra D1 read per `/v1/ask` is counted in `docs/performance.md §2.1` headroom (D1 warm read p99 ≈ 30ms).
- **Alternatives rejected:**
  - Defer the trace until routing lands — every later PR has to relitigate the orchestrator surface; one small forward-compat field is cheaper.
  - Surface via OTel only (no user-visible field) — operators see it, users don't; the architecture-is-hidden thesis is about the user signal.

### SK-MIGRATE-006 — Best-effort with per-day idempotency; failures log + roll back the partial Pipe; next cron retries

- **Decision:** Pipe-create failures roll back any partial Tinybird state (best-effort `dropPipe`), record the failure on the audit row's `reasoning`, increment the failures OTel counter, and the analyser moves on to the next proposal. Idempotency is enforced at the audit-row level: a UNIQUE INDEX on `(db_id, query_hash, run_date)` guarantees a re-run within the same UTC day is a no-op. Tomorrow's cron retries any failed proposal.
- **Core value:** Bullet-proof, Honest latency, Simple
- **Why:** Tinybird's Pipe API is mostly idempotent on the create path (a duplicate POST returns the existing Pipe), but partial failures (network mid-create, 5xx after the server-side commit) leave ambiguous state. Best-effort rollback narrows the window where a half-created Pipe sits in the workspace. Per-day idempotency on the audit row prevents the analyser from spamming the table on repeated proposals for the same fingerprint within a single day; cross-day retries are the recovery path. Continuing past a single failure (rather than aborting the whole cron) prevents one wedged DB from blocking analyses for every other DB.
- **Consequence in code:** Each proposal runs inside `try { create } catch { dropPipe-best-effort; auditRow(reasoning=err.code); failuresCounter++ }`. The cron's outer loop swallows per-DB and per-proposal errors. Migration `0008_workload_analyser_audit.sql` adds `CREATE UNIQUE INDEX idx_workload_runs_unique ON workload_analyser_runs (db_id, query_hash, run_date)`. `INSERT … ON CONFLICT DO NOTHING` is the audit-write shape — no UPSERT (same-day re-run is a no-op, not a refresh).
- **Alternatives rejected:**
  - Abort the whole cron on first failure — one bad DB poisons the rest.
  - Retry inside the cron — ties up the cron's wall-clock and produces the same wedged state if the upstream is genuinely down. Tomorrow is always a better retry boundary.
  - Cross-day idempotency — would suppress recovery from a transient day-1 failure; per-day is the right grain.

## GLOBALs governing this feature

Canonical text in [`docs/decisions/`](../../decisions/) (one file per GLOBAL; index in [`docs/decisions.md`](../../decisions.md)). The list below names the rules that constrain this feature; any feature-local commentary is nested under the rule.

- **GLOBAL-043** — Attach-first: the autonomous DBA acts on the database a team already has; this feature owns the loop's proposals, apply / revert and KPIs A–C.
- **GLOBAL-004** — The logical schema is inferred and evolves in both directions; physical layout reshapes freely.
  - *In this feature:* `SK-MIGRATE-004` is the assertion that the cron honours the rule on every Pipe creation — `schema_hash` is re-read after the reshape and equality is asserted. Drift aborts the reshape.
- **GLOBAL-006** — Plans content-addressed by `(schema_hash, query_hash)`.
  - *In this feature:* Pipe creation MUST NOT bump `schema_hash`; the analyser is the only writer of physical reshape under the cache-key invariant.
- **GLOBAL-013** — $0/month free tier; ≤ 3 MiB Workers bundle.
  - *In this feature:* one Tinybird read per DB-day on the free tier (≤ 1k reads/day budget); pipe-management adds zero new dependencies (plain `fetch` + the existing OTel wrapper).
- **GLOBAL-014** — OTel span on every external call.
  - *In this feature:* every Tinybird Pipes-management call emits a `db.query` span (`db.system=other_sql`, `db.operation.name ∈ {PIPE_CREATE, PIPE_DROP, PIPE_GET}`); the cron emits `nlqdb.workload_analyser.run` (parent) and `nlqdb.workload_analyser.reshape` (per proposal).
- **GLOBAL-021** — Each external system has one canonical owning module.
  - *In this feature:* all Tinybird HTTP — read of `query_log` and Pipes management — flows through `packages/db/src/clickhouse-tinybird/`. The analyser imports typed methods (`createPipe` / `dropPipe` / `getPipe` / the existing `createTinybirdAdapter`); no `fetch(...tinybird...)` call sits in `apps/api/src/workload-analyser/`.

## Open questions / known unknowns

- **Cross-engine migration mechanism — Parked until the first PG→ClickHouse dual-run slice** (`GLOBAL-033`, speculative-scope → never design a migration mechanism before the migration pair is built). One slice decides the whole mechanism together as `SK-MIGRATE` blocks: shadow-write location + backfill throttle + dual-read sampling %, divergence recipient + rollback contract (rewind vs freeze), atomic-cutover routing-pointer store + flip consistency, schema/index/constraint translation (FK/NOT NULL/CHECK landing-site on engines that lack them natively), cross-engine schema widening (`GLOBAL-004` is PG-shaped today), and idempotency-store consistency under cutover. Redis / Mongo pairs defer further. Enumerating each fork on spec is the bug `GLOBAL-033` names; they resolve in that slice. Verification (held-out benchmark, chaos, restore-drill cadence) is the `docs/phase-plan.md §5` exit gate, not a per-fork question.
- **Read-path routing through Pipes (intra-engine) — Parked until the next SK-MIGRATE read-path slice.** v1 creates Pipes but `/v1/ask` does not route through them; that slice picks up adapter-side Pipe lookup by `(schema_hash, query_hash)`, the dispatch decision (always-Pipe / A-B / flag), and the cold-Pipe deletion trigger + inactivity threshold.

## Source pointers

- `docs/phase-plan.md §5` and §7 — Migration Orchestrator design, engine-selection heuristics, Phase-2 exit criteria, Phase-3 slice list, risks
- `infrastructure/tinybird/datasources/query_log.datasource` — read schema the analyser consumes
