# Roadmap

The task queue for `GLOBAL-043`
([attach-first](decisions/GLOBAL-043-attach-first-autonomous-dba.md)). Order is
priority; one box is one merged PR; a done box is deleted (git holds it). The
scheduled run takes the first open, unblocked, unclaimed box
([`/daily`](../.claude/commands/daily.md) step 2). Each box moves a step of
[`END_GOAL.md`](END_GOAL.md) and names its number: KPIs A–C and the love gate
are defined in `GLOBAL-043` item 9.

## 0 — Fix-first

Agent-found defects on kept surfaces. Number: the scorecard row each names.

- [ ] Read a kept change on its latest window, not cumulative since the apply: CI's `spike-attach` job reads the index's fingerprint only since 11-09 ("p95 est. 20.2 ms, keep" on 12-26), while the diff of its last reads gives mean 8.81 ms / p95 est. ≈ 41 ms for 12-24→12-26 against 7.706 / 65.2 ms before. Store each read's counters (calls, total, σ) where the next run finds them, print the window since the previous read and whether the fingerprint's plan still uses the index (`idx_scan` on it, the plan of its statement). Number: kept changes read on a latest window 0 → 1 (the spike index).
- [ ] Re-check a drop's revert before it rebuilds: the inverse is the `CREATE INDEX CONCURRENTLY` text `pg_get_indexdef` gave at observe time, run on the session's unpinned `search_path` with no re-check, so an operator or implicit cast the app adds after the drop (an exact-type `<>` in a `"$user"` schema, a database-level `search_path`) binds in the rebuild and runs per row — as the table's owner, which Postgres runs index builds as, not as nlqdb (run 368's review: 100 trap hits on 100 rows). Re-run `vettedCodeOnly`'s test on the table's columns before the rebuild and pin the path for the `CONCURRENTLY` statement. Number: app-code paths in a revert 1 → 0.
- [ ] Scope Tier 1's app-code filter to the schema a name resolves in: `APP_CODE_NAMES_SQL` (`dba-app-code.ts`) returns bare `relname`s database-wide and `namesAppCode` matches any identifier, so one schema's `orders` with an app-function index stops Tier 1 planning every other schema's `orders` statement, schema-qualified ones included. That is lost index proposals on schema-per-tenant or `archive.orders`-style databases, and it turned `main`'s CI red when two test files shared a database (#1390). Return `nspname` with each name and skip only a reference that is unqualified or qualified to that schema. Seed two schemas' `orders` in one `.pg` test. Number: Tier 1 window statements wrongly skipped as app code on that seed, 1 → 0 (KPI B).

## 1b — Real-traffic proof

Postgres spike (market proof, `SPIKE_PG_URL`, `GLOBAL-043` item 10) and the
D1 attach on the real rateme12 (dogfood, `RATEME12_D1_TOKEN`,
[`002`](history/dogfood-iterations/002-rateme12-attach.md)). Number: KPI A on
attach; KPI B = one applied index with its before/after p95 (D1: and rows
read).

- [ ] rateme12: apply one D1 proposal, record p95 and rows read before/after — KPI B on a real D1 ⛔ see blocked-by-human.md (re-gate recruiting). Run 294: Tier 1 plans joins / subqueries too and judges 62.4 % of the 24 h rows read by plan (was 0.1 %) — 0 proposals: 45.7 % already index-served, 16.6 % one whole-table count; the rest is one-table aggregates (17.3 %) and one clipped text (16.9 %). No missing index until the workload changes (the CI job's funnel shows when it does); a Tier 0 apply verifies `unmeasured` (no query text)

## 2 — Deletion PR series

Only after the spike passes. One subsystem per PR, deletion-only, CI green.
Number: LOC removed, KPIs A–C unchanged.

- [ ] The hosted / infer path: `insert()` + widen (`apps/api/src/insert/**`), `db-create/**` provisioning and compile-write-ddl, tenant roles
- [ ] The NL-specific `/v1/ask` machinery ⛔ see blocked-by-human.md (which pieces)
- [ ] `tools/eval` (BIRD / Spider)
- [ ] Anonymous mode
- [ ] Agent-memory and expert-knowledge rails
- [ ] ICP-mining, GTM metrics, PMF survey
- [ ] Other-language SDKs and framework wrappers

## 3 — Playbook proposal kinds

Postgres and D1 each. Number: KPI B per kind, KPI C held at 100 %. Not
gated on the spike: `GLOBAL-043` item 10 gates only deletion. Each kind
starts on a synthetic DB (the 1a pattern), then the attached real ones.

- [ ] Unused-index drops — propose a drop for an index no observed query uses (Postgres `idx_scan = 0` over the observe window, not unique / PK / constraint-backing; D1 an index no sampled query plan touches), apply it with its `CREATE INDEX` inverse, judge it on the write fingerprints (Postgres p95; D1 rows written per insert) and revert on a read regression. Number: drops kept on a synthetic DB 0 → 1, then rateme12. Postgres done on the synthetic DB (runs 355–356): the `dba_observe` job proposes drops, the verb applies them, the `dba_verify` job kept 1 and reverted 2 on an injected read regression, no caller. D1 done on a synthetic local D1 (runs 357–358): the `dba_observe` job proposes drops from the plans of every sampled text, the verb applies them, the `dba_verify` job kept 1 (rows written per insert 3 → 2) and reverted 1 on an injected read regression, no caller. rateme12 read (run 359, CI's `rateme12-attach` job prints it each run over 24 h and 7 d): 0 drops — its one plan-unused, droppable index sits on a table no sampled text writes (the heaviest 100 texts), so there is no upkeep to save and `observeD1UnusedIndexes` now skips it as it skips an unnamed table. Spike Postgres read (run 360, CI's `spike-attach` job prints it each run, read-only, window = since the stats reset, 119.3 d): **1 drop proposed** — a 1-column, 32 kB index on a ≈ 170-row table, 0 scans in 119 d (or since its build) while 8 write fingerprints (8,394 calls over `pg_stat_statements`' 110 d) kept it up; 6 droppable, 1 unscanned. Applying it is a write past `GLOBAL-043` item 10's one index ⛔ see blocked-by-human.md (spike drop and tune)
- [ ] Bloat / autovacuum — propose a per-table `autovacuum_vacuum_scale_factor` for a table whose dead rows pile up under the server's trigger, `RESET` as the inverse, judged on its table's reads and writes. Number: tunes kept on a synthetic DB 0 → 1 with its dead share, then the jobs, D1 n/a (no vacuum daemon), then the spike read-only. Postgres done on the synthetic DB (runs 361–362): the `dba_observe` job proposes a tune for each lagging table it read or wrote, the verb applies it through the DDL check (`ALTER TABLE … SET`/`RESET (autovacuum_vacuum_scale_factor)` only), autovacuum took the dead share 13.9 % → 0.0 %, and the `dba_verify` job kept 1 and reset 1 on an injected read regression, no caller; a reset that finds the owner's own scale factor records an `unmeasured` verdict. Spike Postgres read (run 363, CI's `spike-attach` job prints it each run, read-only): **1 tune proposed** — a ≈ 19,900-row, 7 MB table 13.5 % dead under the default 0.2 trigger, 3 read and 3 write fingerprints; 1 of 16 tables with rows lags. Applying it is a write past `GLOBAL-043` item 10's one index ⛔ see blocked-by-human.md (spike drop and tune)
- [ ] Retype / enum proposals — propose an enum for a text column its CHECK already closes to a fixed set (the writes it accepts don't change), with the column's own type, default and CHECK as the inverse, judged on its table's reads and writes. Number: retypes kept on a synthetic DB 0 → 1 with its table size, then the jobs, D1 n/a (no enum), then the spike read-only. Postgres done on the synthetic DB by direct call (run 364): `observeClosedTextColumns` proposed `orders.status` (4 labels of ~28 bytes, 200,000 rows), the retype took the table 18.6 → 12.8 MB and its `GROUP BY status` p95 est. ≈ 18.1 → 13.7 ms, verify kept it (10 of 10 local runs) and restored the text column on an injected read regression. Postgres is the statement gate (run 365): `judgeEnumRetype` prepares every window statement naming the table against an empty temp twin with the column as the enum, in one `DO` block that always raises its verdict (all of it rolls back), and refuses on any error, an enum array in the result, a statement still reaching the real table or one holding a string literal (unsent) — on an 81-statement corpus wrong verdicts 11 → 0 (unsafe passes 2 → 0, both literal-form cases a real window shows as `$1`; wrong refusals 9 → 0) against the old regex gate, which is deleted. Next: the ledger union, the DDL check and the `dba_observe` / `dba_verify` jobs — verify there must match the window after by statement text (a retype gives each statement on the column a new queryid), and must see the statements the enum makes fail (a value outside the set, or a parameter typed `varchar` as JDBC sends it), which leave no `pg_stat_statements` row; and verify must refuse to revert (unmeasured, not retried) when the owner has since hung objects on the enum or column (a view, a function or column of the enum type) or changed the column's default, as it already does for an added enum value. The judge needs a writable connection (temp objects only): on the spike's read-only one it refuses, so the spike read-only step needs that settled first
- [ ] Partitioning at size thresholds
- [ ] Retention crons
- [ ] Sharding / engine placement

## Sequencing rationale

1a needs no secret, so it runs first and builds every instrument 1b
measures with. A 1b track starts once its secret is set and 1a's boxes for
its engine are merged, then outranks 1a; the two 1b tracks may alternate. The
spike is the market proof: its pass is the only thing that unlocks deletion,
because deleting before a measured delta would discard the fallback with no
evidence the bet works. Deletion goes in `GLOBAL-043`'s list order (largest
surface first), and the playbook follows `GLOBAL-043` item 8's order, so each
kind reuses the loop the previous one proved.

## Content & acquisition

Founder steers 2026-11-07 (SEO) and 2026-12-04 (all content and acquisition,
`GLOBAL-043` amendments): runs whenever no box above is open and unblocked;
`/daily` step 3's dev.to pass runs every worker run regardless. Goal by 2027-05-07: **1,000 Google clicks /
28 d** (GSC `sc-domain:nlqdb.com`; 22 on 11-07) and **DR4 ≥ 20** for
`nlqdb.com` (0). Number per box: its direct input, then GSC clicks /
impressions / position re-read ≥ 14 d later (`bun scripts/gsc-pull.ts`,
`bun scripts/ahrefs-dr.ts`).

- [ ] Content: one `/blog` post on a measured DBA result — the spike's applied index (p95 est. 65.2 → 2.0 ms, 33× at its 227.9 h due-date re-read, judged keep by the loop; the database anonymised — no host, schema or table names) — so the blog's newest posts match the attach-first product; step 3 syndicates it. Number: `/blog` posts on the DBA product (0), then its GSC impressions ≥ 14 d later ⛔ see blocked-by-human.md (spike pass or fail — a pass makes the 33× publishable as a delta worth paying for)
- [ ] Brand: from 2026-12-24, re-read `docs.nlqdb.com/cli/` (title `nlq — CLI reference`; Crawled – not indexed, last crawl still 09-30 on 12-10, so run 311's install commands are unseen) and `nlq`'s position (74.6, 52 impr, 11-10→12-08). Run 336 gave it followed links from nlqdb.com 1 → 4 (the three attach-first `/solve` pages); `gsc-pull.ts` now inspects it with those pages. Indexed and `nlq` top 3 deletes the box, else the next brand input
- [ ] Referring domains: every free listing and README backlink an agent can file (MCP registries, awesome-lists, GitHub topics) — number: referring domains, DR4. Run 299 audit: of the live listings, GitHub, RubyGems and Glama link `nlqdb.com` `nofollow` (no DR); docs.rs is the one followed link; Smithery's page 404s though its registry entry is live. The rest are account-walled, other-repo PRs or 🔒 public-copy-gated (`blocked-by-human.md`). Run 301: pkg.go.dev (the `cli` module, unlisted) renders README links `nofollow` too — no agent-fileable followed listing is left ⛔ see blocked-by-human.md (mcp.directory, Anthropic connector)
- [ ] `/` and docs copy to attach-first ⛔ see blocked-by-human.md (🔒 public-copy switch)
