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
- [ ] Retype / enum proposals — propose an enum for a text column its CHECK already closes to a fixed set (the writes it accepts don't change), with the column's own type, default and CHECK as the inverse, judged on its table's reads and writes. Number: retypes kept on a synthetic DB 0 → 1 with its table size, then the jobs, D1 n/a (no enum), then the spike read-only. Postgres done on the synthetic DB by direct call (run 364): `observeClosedTextColumns` proposed `orders.status` (4 labels of ~28 bytes, 200,000 rows), the retype took the table 18.6 → 12.8 MB and its `GROUP BY status` p95 est. ≈ 18.1 → 13.7 ms, verify kept it (10 of 10 local runs) and restored the text column on an injected read regression. Postgres is the statement gate (run 365): `judgeEnumRetype` prepares every window statement naming the table against an empty temp twin with the column as the enum, in one `DO` block that always raises its verdict (all of it rolls back), and refuses on any error, an enum array in the result, a statement still reaching the real table or one holding a string literal (unsent) — on an 81-statement corpus wrong verdicts 11 → 0 (unsafe passes 2 → 0, both literal-form cases a real window shows as `$1`; wrong refusals 9 → 0) against the old regex gate, which is deleted. Through the jobs on a synthetic Postgres (run 373): `retype_column` is in the ledger union, the `dba_observe` job proposes it, the verb's DDL check runs its `DO` block and inverse only as a byte-for-byte re-render of the proposal's checked fields, and the `dba_verify` job — matching the retyped statements' new queryids by text, comments aside — kept `orders` (18.6 → 12.8 MB, `GROUP BY status` p95 est. 19.5 → 13.8 ms) and restored `parcels` on an injected read regression, no caller; verify records `unmeasured`, not a revert, when the owner has since changed the default or built on the enum or column (a view, a function or column of the enum type, a constraint, trigger or expression / partial index), put app code on the table or given a constraint the CHECK's name. Verify sees the statements the enum makes fail (run 374): a failed statement leaves no `pg_stat_statements` row, so `failingStatement` expects the calls of each statement in the proposal's evidence (its table's 20 heaviest reads and 20 heaviest writes) at the others' pace and restores the column when one runs at under half of it (with no pace to read, when one stops entirely) — on a synthetic Postgres a table whose app sends its status typed `varchar` (JDBC's default) failed all 40 by-status reads after the retype: kept before, restored now (`afterCalls` 0 of ≈ 29 expected), 7 of 7 local runs. Next: the spike read-only step, which needs the judge's writable connection (temp objects only) settled first — on the spike's read-only one it refuses. Verify judges only statements that can name the column, at a median pace (run 377): on a 22-case corpus of traffic shifts and enum failures, wrong verdicts 8 → 0 (all were false reverts: a dominant statement tripling, a statement not naming the column stopping; every failure still restores). Verify restores a failing retype at 24 h, not 72 h (run 378): the `dba_verify` job checks a Postgres retype for failing statements each hourly tick from one observe window after its apply (the window after then covers a day's traffic, as the evidence did) and restores the column at the first one; the p95 judgement still waits the full 72 h. Left: a weekly statement naming the column that the window after misses reads as failing; and a failing statement still stays broken up to 24 h before the restore. Verify watches the light statements too (run 379): past its table's 20 heaviest reads and writes, the observer keeps up to 100 more that can name the column as `watched` evidence, so a failing by-status read 23rd by time is restored (kept before); the p95 judgement still reads the 20 heaviest. An even count of other statements no longer paces by the mean of its two middles (run 380): a statement fails under half the lower middle's pace and the upper one gates the ≥ 20 calls, so with two others a dominant lookup's 4× or 10× rise no longer restores a healthy retype — corpus wrong verdicts 2 → 0 of 27, every failure still restored.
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

- [ ] Content: one `/blog` post on a measured DBA result — the spike's applied index (p95 est. 65.2 → 39.7 ms on its 30 h window to 12-29, 21.2 ms cumulative since the apply (3.1×), judged keep by the loop — not the 33× of its 227.9 h re-read, which did not hold; the database anonymised — no host, schema or table names) — so the blog's newest posts match the attach-first product; step 3 syndicates it. Number: `/blog` posts on the DBA product (0), then its GSC impressions ≥ 14 d later ⛔ see blocked-by-human.md (spike pass or fail — a pass makes the measured delta publishable as one worth paying for)
- [ ] Brand: from 2026-12-24, re-read `docs.nlqdb.com/cli/` (title `nlq — CLI reference`; Crawled – not indexed, last crawl still 09-30 on 12-10, so run 311's install commands are unseen) and `nlq`'s position (74.6, 52 impr, 11-10→12-08). Run 336 gave it followed links from nlqdb.com 1 → 4 (the three attach-first `/solve` pages); `gsc-pull.ts` now inspects it with those pages. Indexed and `nlq` top 3 deletes the box, else the next brand input
- [ ] Referring domains: every free listing and README backlink an agent can file (MCP registries, awesome-lists, GitHub topics) — number: referring domains, DR4. Run 299 audit: of the live listings, GitHub, RubyGems and Glama link `nlqdb.com` `nofollow` (no DR); docs.rs is the one followed link; Smithery's page 404s though its registry entry is live. The rest are account-walled, other-repo PRs or 🔒 public-copy-gated (`blocked-by-human.md`). Run 301: pkg.go.dev (the `cli` module, unlisted) renders README links `nofollow` too — no agent-fileable followed listing is left ⛔ see blocked-by-human.md (mcp.directory, Anthropic connector)
- [ ] `/` and docs copy to attach-first ⛔ see blocked-by-human.md (🔒 public-copy switch)
