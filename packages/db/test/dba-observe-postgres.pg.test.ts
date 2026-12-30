// Live check of the Tier 0 observer against a real Postgres seeded with the
// synthetic app schema (`GLOBAL-043` roadmap item 1a). Runs only when
// `PG_TEST_URL` is set — CI's `test-dba-postgres` job starts Postgres 16 with
// `pg_stat_statements` preloaded; the unit env has no Postgres and skips it.
// It also prints KPI A on the synthetic DB (attach → first proposal, in ms),
// the Tier 1 hot fingerprints' p95 estimate before / after their index (KPI B)
// and the injected regression's auto-revert (KPI C); then the same for playbook
// kind 1, unused-index drops, kind 2, autovacuum tunes, and kind 3, enum
// retypes.

import { readFileSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyProposal,
  type FingerprintWindow,
  newTier1Funnel,
  observeAutovacuumLag,
  observeClosedTextColumns,
  observePostgresCatalog,
  observePostgresWorkload,
  observeUnusedIndexes,
  snapshotIndexScans,
  snapshotPostgresStatements,
  statementWindow,
  verifyApplied,
} from "../src/index.ts";
import { type ByoPostgresConnection, openByoPostgres } from "../src/postgres-byo.ts";

const url = process.env["PG_TEST_URL"];
const SCHEMA = "dba_synth";

describe.skipIf(!url)("the Postgres observers on the seeded synthetic DB", () => {
  let conn: ByoPostgresConnection;
  // The test's own server settings: `ALTER SYSTEM` can't run in the
  // transaction nlqdb's connection gives each statement.
  let admin: ReturnType<typeof postgres>;

  beforeAll(async () => {
    admin = postgres(url as string, { max: 1, onnotice: () => {} });
    const seed = postgres(url as string, { max: 1, onnotice: () => {} });
    await seed.unsafe(
      readFileSync(new URL("./fixtures/dba-synthetic-seed.sql", import.meta.url), "utf8"),
    );
    await seed.end();
    // The production BYO transport, minus TLS (the CI Postgres is local).
    conn = openByoPostgres(url as string, {
      driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
    });
  });

  afterAll(async () => {
    await conn?.close();
    await admin?.end();
  });

  it("proposes exactly the unindexed FKs, within KPI A's 5 min, and apply / inverse round-trip", async () => {
    const attachedAt = performance.now();
    const proposals = await observePostgresCatalog(conn.query, SCHEMA);
    const kpiAMs = performance.now() - attachedAt;
    // biome-ignore lint/suspicious/noConsole: the KPI A reading belongs in the CI log
    console.log(`KPI A (synthetic, Tier 0): attach → first proposal ${kpiAMs.toFixed(1)} ms`);

    // comments.user_id is indexed; posts' partial index, deployments' (region)
    // index and memberships' INCLUDE and BRIN indexes don't cover their FKs;
    // partitioned events is skipped. So five proposals, largest first.
    expect(proposals.map((p) => `${p.table}(${p.columns.join(",")})`)).toEqual([
      "comments(post_id)",
      "posts(author_id)",
      "deployments(tenant_id,region)",
      "memberships(tenant_id,region)",
      "memberships(user_id)",
    ]);
    expect(kpiAMs).toBeLessThan(5 * 60_000);

    // Every DDL and inverse is valid Postgres: applying all clears the
    // findings, and running every inverse brings them back.
    for (const p of proposals) await conn.query(p.ddl, []);
    expect(await observePostgresCatalog(conn.query, SCHEMA)).toEqual([]);
    // A taken name fails loud rather than no-op under an inverse it doesn't own.
    await expect(conn.query(proposals[0]?.ddl as string, [])).rejects.toThrow(/already exists/);
    for (const p of proposals) await conn.query(p.inverse, []);
    expect(await observePostgresCatalog(conn.query, SCHEMA)).toHaveLength(5);
    // The inverses dropped only nlqdb's indexes, never the app's own.
    const { rows } = await conn.query(
      "SELECT 1 FROM pg_catalog.pg_indexes WHERE schemaname = $1 AND indexname = 'posts_author_id_idx'",
      [SCHEMA],
    );
    expect(rows).toHaveLength(1);
  });

  // The synthetic app's workload: four hot lookups on unindexed columns (the
  // third an ORM's `IN` list, planned as `= ANY (ARRAY[…])`, the fourth a
  // 3-day `BETWEEN`), and five decoys an index on the column wouldn't help — a
  // filter keeping 25 % of its table, a lookup already served by
  // comments_user_id_idx, a bigint compared as text, a one-sided range under
  // a count (its rows unmeasured), and a `BETWEEN` the generic plan guesses
  // keeps 0.5 % but the app passes ~90 % of the table.
  const HOT = [
    "SELECT id FROM dba_synth.posts WHERE title = $1",
    "SELECT id FROM dba_synth.users WHERE email = $1",
    "SELECT id FROM dba_synth.posts WHERE author_id IN ($1, $2, $3)",
    "SELECT id FROM dba_synth.posts WHERE published_at BETWEEN $1 AND $2",
  ];
  const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + (n % 362))).toISOString().slice(0, 10);
  async function runWorkload(): Promise<FingerprintWindow[]> {
    const before = await snapshotPostgresStatements(conn.query, SCHEMA);
    for (let i = 0; i < 300; i++) {
      await conn.query(HOT[0] as string, [`post ${1 + ((i * 37) % 20000)}`]);
      await conn.query(HOT[1] as string, [`u${1 + ((i * 7) % 2000)}@example.com`]);
      await conn.query(HOT[2] as string, [
        1 + (i % 2000),
        1 + ((i * 7) % 2000),
        1 + ((i * 13) % 2000),
      ]);
      await conn.query(HOT[3] as string, [day(i * 11), day(i * 11 + 2)]);
      await conn.query("SELECT count(*) FROM dba_synth.posts WHERE published_at > $1", [
        day(i * 11),
      ]);
      await conn.query("SELECT count(*) FROM dba_synth.memberships WHERE region = $1", [
        `r${i % 4}`,
      ]);
      await conn.query("SELECT body FROM dba_synth.comments WHERE user_id = $1", [1 + (i % 2000)]);
      await conn.query("SELECT body FROM dba_synth.comments WHERE post_id BETWEEN $1 AND $2", [
        1 + (i % 2000),
        18000 + (i % 2000),
      ]);
      await conn.query("SELECT at FROM dba_synth.events WHERE user_id = $1", [1 + (i % 2000)]);
      await conn.query("SELECT id FROM dba_synth.posts WHERE author_id::text = $1", [
        String(1 + (i % 2000)),
      ]);
    }
    return statementWindow(before, await snapshotPostgresStatements(conn.query, SCHEMA));
  }
  const hot = (window: FingerprintWindow[], sql: string) =>
    window.find((w) => w.query === sql) as FingerprintWindow;

  it("proposes an index for each hot seq-scanned lookup; applied, verify keeps it on its p95 cut", async () => {
    await conn.query("SELECT public.pg_stat_statements_reset()", []);
    const before = await runWorkload();
    const funnel = newTier1Funnel();
    const proposals = await observePostgresWorkload(conn.query, SCHEMA, before, funnel);
    // The selective lookup on partitioned events waits for the parent's index.
    expect(funnel.partitions).toBe(1);
    // The three ranges are read: the `count(*)` one is left unjudged, and the
    // wide `BETWEEN` judged on its measured rows per call, not the plan's 0.5 %.
    expect(funnel.rangeScans).toBe(3);
    expect(funnel.unjudgedRanges).toBe(1);
    const wide = funnel.unselectivePct.find((pct) => pct > 80);
    // biome-ignore lint/suspicious/noConsole: the range's measured share belongs in the CI log
    console.log(`Tier 1 (synthetic): wide parameter-bound BETWEEN judged at ${wide} % of comments`);
    expect(wide).toBeDefined();
    // Heaviest first, so the order follows the run's timings: compare as a set.
    expect(proposals.map((p) => `${p.table}(${p.columns.join(",")}) t${p.tier}`).sort()).toEqual([
      "posts(author_id) t1",
      "posts(published_at) t1",
      "posts(title) t1",
      "users(email) t1",
    ]);
    // The spike's read-only transport plans the same `$1` fingerprints.
    const ro = openByoPostgres(url as string, {
      driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
      readOnly: true,
    });
    try {
      const roProposals = await observePostgresWorkload(ro.query, SCHEMA, before);
      expect(roProposals.map((p) => p.ddl)).toEqual(proposals.map((p) => p.ddl));
    } finally {
      await ro.close();
    }
    expect(proposals.find((p) => p.columns[0] === "title")?.evidence.workload).toMatchObject({
      fingerprint: hot(before, HOT[0] as string).fingerprint,
      calls: 300,
    });

    for (const p of proposals) await applyProposal(conn.query, p);
    const after = await runWorkload();
    let kept = 0;
    for (const p of proposals) {
      const v = await verifyApplied(conn.query, p, after);
      // biome-ignore lint/suspicious/noConsole: the KPI B reading belongs in the CI log
      console.log(`KPI B (synthetic) ${p.table}(${p.columns}): ${JSON.stringify(v)}`);
      expect(v.verdict).toBe("keep");
      if (v.verdict === "keep") expect(v.afterP95Ms).toBeLessThan(v.beforeP95Ms);
      kept++;
    }
    // biome-ignore lint/suspicious/noConsole: the KPI B reading belongs in the CI log
    console.log(`KPI B (synthetic): ${kept}/${proposals.length} applied and kept on a p95 cut`);
    // Served now: the next window proposes nothing.
    expect(await observePostgresWorkload(conn.query, SCHEMA, after)).toEqual([]);
    for (const p of proposals) await conn.query(p.inverse, []);
  }, 30_000);

  it("auto-reverts an apply whose fingerprint regressed in the verify window", async () => {
    await conn.query("SELECT public.pg_stat_statements_reset()", []);
    const proposal = (await observePostgresWorkload(conn.query, SCHEMA, await runWorkload())).find(
      (p) => p.table === "posts" && p.columns[0] === "title",
    );
    if (!proposal) throw new Error("no proposal to apply");
    await applyProposal(conn.query, proposal);
    // The regression is injected, not caused by the index: JIT forced on every
    // statement adds compile time to each run of the fingerprint. Verify judges
    // the counters, never the cause — the same as a production regression.
    const { rows: jit } = await conn.query("SELECT pg_jit_available() AS ok", []);
    expect(jit[0]?.["ok"]).toBe(true);
    for (const knob of ["jit_above_cost", "jit_inline_above_cost", "jit_optimize_above_cost"]) {
      await conn.query(`SET ${knob} = 0`, []);
    }
    const from = await snapshotPostgresStatements(conn.query, SCHEMA);
    for (let i = 0; i < 30; i++) await conn.query(HOT[0] as string, [`post ${1 + i * 37}`]);
    const after = statementWindow(from, await snapshotPostgresStatements(conn.query, SCHEMA));
    await conn.query("RESET ALL", []);
    const v = await verifyApplied(conn.query, proposal, after);
    // biome-ignore lint/suspicious/noConsole: the KPI C reading belongs in the CI log
    console.log(`KPI C (synthetic, injected regression): ${JSON.stringify(v)}`);
    expect(v.verdict).toBe("revert");
    // The inverse ran: the index is gone and the finding is back.
    const { rows } = await conn.query(
      "SELECT 1 FROM pg_catalog.pg_indexes WHERE schemaname = $1 AND indexname LIKE 'nlqdb_%'",
      [SCHEMA],
    );
    expect(rows).toEqual([]);
    // biome-ignore lint/suspicious/noConsole: the KPI C reading belongs in the CI log
    console.log("KPI C (synthetic): 1/1 regressions auto-reverted");
  }, 30_000);

  // Playbook kind 1 (`GLOBAL-043` item 8). The window's app writes deployments
  // and memberships and reads posts by published_at (its hash index serves
  // that); no other non-constraint index is scanned. comments_user_id_idx
  // covers an FK, so it is never proposed, used or not; an index on a table
  // the window didn't touch isn't either — verify could judge nothing.
  it("proposes a drop for each index unused over the window; dropped, verify keeps it; a read regression rebuilds it", async () => {
    await conn.query("SELECT public.pg_stat_statements_reset()", []);
    let nextId = 100_000;
    const INSERT = "INSERT INTO dba_synth.deployments (id, tenant_id, region) VALUES ($1, $2, $3)";
    const READ = "SELECT id FROM dba_synth.posts WHERE published_at = $1";
    const flush = () => conn.query("SELECT pg_stat_force_next_flush()", []);
    const runWindow = async (writes: number, reads: number) => {
      for (let i = 0; i < writes; i++) {
        const tenant = 1 + (i % 100);
        await conn.query(INSERT, [nextId++, tenant, `r${tenant % 4}`]);
      }
      for (let i = 0; i < reads; i++) await conn.query(READ, [`2026-0${1 + (i % 9)}-15`]);
      await flush();
    };
    const window = async (run: () => Promise<void>) => {
      const from = await snapshotPostgresStatements(conn.query, SCHEMA);
      await run();
      return statementWindow(from, await snapshotPostgresStatements(conn.query, SCHEMA));
    };

    await flush();
    const scansBefore = await snapshotIndexScans(conn.query, SCHEMA);
    const MEMBER =
      "INSERT INTO dba_synth.memberships (user_id, tenant_id, region) VALUES ($1, $2, $3)";
    // Without memberships' writes, its two indexes sit on an untouched table.
    const quiet = await window(() => runWindow(30, 10));
    expect(
      (await observeUnusedIndexes(conn.query, SCHEMA, scansBefore, quiet)).map((p) => p.table),
    ).not.toContain("memberships");
    const before = await window(async () => {
      await runWindow(300, 100);
      for (let i = 0; i < 50; i++) await conn.query(MEMBER, [1 + i, 1, "r1"]);
      await flush();
    });
    const proposals = await observeUnusedIndexes(conn.query, SCHEMA, scansBefore, before);
    expect(proposals.map((p) => `${p.table}.${p.index}(${p.columns})`).sort()).toEqual([
      "deployments.deployments_region_only_idx(region)",
      "memberships.memberships_tenant_incl_region_idx(tenant_id)",
      "memberships.memberships_user_brin_idx(user_id)",
      "posts.posts_author_id_idx(author_id)",
    ]);
    const region = proposals.find((p) => p.index === "deployments_region_only_idx");
    const author = proposals.find((p) => p.index === "posts_author_id_idx");
    if (!region || !author) throw new Error("no proposal to apply");
    expect(region.evidence.writes.map((w) => w.calls)).toEqual([300]);
    expect(region.evidence.reads).toEqual([]);
    expect(author.evidence.reads.map((r) => r.calls)).toEqual([100]);

    const exists = async (index: string) =>
      (
        await conn.query(
          "SELECT 1 FROM pg_catalog.pg_indexes i JOIN pg_catalog.pg_class c ON c.relname = i.indexname JOIN pg_catalog.pg_index x ON x.indexrelid = c.oid WHERE i.schemaname = $1 AND i.indexname = $2 AND x.indisvalid",
          [SCHEMA, index],
        )
      ).rows.length === 1;

    // Kept: dropped, and the same writes ran after without it.
    await applyProposal(conn.query, region);
    expect(await exists(region.index)).toBe(false);
    const v = await verifyApplied(conn.query, region, await window(() => runWindow(300, 0)));
    // biome-ignore lint/suspicious/noConsole: the KPI B reading belongs in the CI log
    console.log(`KPI B (synthetic, drop_index) ${region.index}: ${JSON.stringify(v)}`);
    expect(v.verdict).toBe("keep");
    expect(await exists(region.index)).toBe(false);
    // biome-ignore lint/suspicious/noConsole: the KPI B reading belongs in the CI log
    console.log("KPI B (synthetic, drop_index): 1/1 unused-index drops applied and kept");

    // Reverted: a read of its table regressed after the drop — injected, JIT
    // forced on its runs, as in the create_index KPI C case above.
    await applyProposal(conn.query, author);
    expect(await exists(author.index)).toBe(false);
    for (const knob of ["jit_above_cost", "jit_inline_above_cost", "jit_optimize_above_cost"]) {
      await conn.query(`SET ${knob} = 0`, []);
    }
    const regressed = await window(() => runWindow(0, 30));
    await conn.query("RESET ALL", []);
    const r = await verifyApplied(conn.query, author, regressed);
    // biome-ignore lint/suspicious/noConsole: the KPI C reading belongs in the CI log
    console.log(`KPI C (synthetic, drop_index, injected regression): ${JSON.stringify(r)}`);
    expect(r.verdict).toBe("revert");
    // The stored inverse rebuilt the app's own index, partial predicate included.
    expect(await exists(author.index)).toBe(true);
    const { rows } = await conn.query(
      "SELECT indexdef FROM pg_catalog.pg_indexes WHERE schemaname = $1 AND indexname = $2",
      [SCHEMA, author.index],
    );
    expect(String(rows[0]?.["indexdef"])).toContain("WHERE (author_id > 1000)");

    await conn.query(region.inverse, []);
    await conn.query("DELETE FROM dba_synth.deployments WHERE id >= 100000", []);
    await conn.query("DELETE FROM dba_synth.memberships WHERE tenant_id = 1 AND user_id <= 50", []);
  }, 60_000);

  // Playbook kind 2 (`GLOBAL-043` item 8). A queue table's updates leave 13 %
  // of it dead — under the default trigger (50 + 0.2 × 20,000 rows), so
  // autovacuum never comes. The daemon's naptime drops to 1 s for this case
  // only, so the tune's effect lands inside the test. Its reads count a key
  // range through the primary key: index-only once vacuum marks the updated
  // pages all-visible, a heap fetch per row until then.
  it("proposes an autovacuum tune for a table whose dead rows pile up under the trigger; tuned, autovacuum clears them and verify keeps it; a regression resets it", async () => {
    const JOBS = "dba_synth.jobs";
    const UPDATE = `UPDATE ${JOBS} SET attempts = attempts + 1 WHERE id BETWEEN $1 AND $2`;
    const READ = `SELECT count(*) FROM ${JOBS} WHERE id <= $1`;
    const flush = () => conn.query("SELECT pg_stat_force_next_flush()", []);
    const stats = async () => {
      const { rows } = await conn.query(
        "SELECT n_live_tup::float8 AS live, n_dead_tup::float8 AS dead, autovacuum_count::float8 AS runs FROM pg_catalog.pg_stat_all_tables WHERE schemaname = $1 AND relname = 'jobs'",
        [SCHEMA],
      );
      const r = rows[0] ?? {};
      return { live: Number(r["live"]), dead: Number(r["dead"]), runs: Number(r["runs"]) };
    };
    const deadShare = ({ live, dead }: { live: number; dead: number }) =>
      `${((100 * dead) / (live + dead)).toFixed(1)} %`;
    const runWindow = async (updates: number) => {
      for (let i = 0; i < updates; i++) await conn.query(UPDATE, [i * 100 + 1, i * 100 + 100]);
      for (let i = 0; i < 100; i++) await conn.query(READ, [4500 - (i % 3)]);
      await flush();
    };
    const window = async (run: () => Promise<void>) => {
      const start = await snapshotPostgresStatements(conn.query, SCHEMA);
      await run();
      return statementWindow(start, await snapshotPostgresStatements(conn.query, SCHEMA));
    };
    const reloptions = async () =>
      (
        await conn.query(
          "SELECT c.reloptions::text AS o FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = 'jobs'",
          [SCHEMA],
        )
      ).rows[0]?.["o"] ?? null;

    await conn.query(
      `CREATE TABLE ${JOBS} (id bigint PRIMARY KEY, attempts int NOT NULL DEFAULT 0)`,
      [],
    );
    await conn.query(`INSERT INTO ${JOBS} (id) SELECT g FROM generate_series(1, 20000) g`, []);
    await flush();
    await conn.query(`VACUUM ANALYZE ${JOBS}`, []);
    await flush();
    await admin.unsafe("ALTER SYSTEM SET autovacuum_naptime = 1");
    await admin.unsafe("SELECT pg_reload_conf()");
    try {
      await conn.query("SELECT public.pg_stat_statements_reset()", []);
      const before = await window(() => runWindow(45));
      // A full naptime passes: the default trigger still leaves the dead rows.
      await new Promise((r) => setTimeout(r, 2_000));
      const lagging = await stats();
      expect(lagging.runs).toBe(0);
      const proposals = await observeAutovacuumLag(conn.query, SCHEMA, before);
      expect(proposals.map((p) => p.table)).toEqual(["jobs"]);
      const [tune] = proposals;
      if (!tune) throw new Error("no proposal to apply");
      expect(tune.evidence.deadRows).toBeGreaterThanOrEqual(1000);
      expect(tune.evidence.writes.map((w) => w.calls)).toEqual([45]);
      expect(tune.evidence.reads.map((r) => r.calls)).toEqual([100]);

      // Kept: tuned, autovacuum clears the dead rows, the same workload reruns.
      await applyProposal(conn.query, tune);
      expect(await reloptions()).toBe("{autovacuum_vacuum_scale_factor=0.02}");
      for (let i = 0; i < 60 && (await stats()).runs === 0; i++) {
        await new Promise((r) => setTimeout(r, 500));
      }
      const tuned = await stats();
      expect(tuned.runs).toBeGreaterThan(0);
      // biome-ignore lint/suspicious/noConsole: the kind-2 reading belongs in the CI log
      console.log(
        `KPI B (synthetic, tune_autovacuum) jobs dead share: ${deadShare(lagging)} → ${deadShare(tuned)} (autovacuum runs ${lagging.runs} → ${tuned.runs})`,
      );
      // The reads rerun alone: an update in the window would land a 1 s-naptime
      // vacuum inside it — a cost a 72 h window amortises.
      const v = await verifyApplied(conn.query, tune, await window(() => runWindow(0)));
      // biome-ignore lint/suspicious/noConsole: the KPI B reading belongs in the CI log
      console.log(`KPI B (synthetic, tune_autovacuum) jobs: ${JSON.stringify(v)}`);
      expect(v.verdict).toBe("keep");
      expect(await reloptions()).toBe("{autovacuum_vacuum_scale_factor=0.02}");

      // Reverted: a read of its table regressed — injected, JIT forced on its
      // runs, as in the index cases above. The stored inverse resets the table.
      for (const knob of ["jit_above_cost", "jit_inline_above_cost", "jit_optimize_above_cost"]) {
        await conn.query(`SET ${knob} = 0`, []);
      }
      const regressed = await window(async () => {
        for (let i = 0; i < 30; i++) await conn.query(READ, [4500 - (i % 3)]);
        await flush();
      });
      await conn.query("RESET ALL", []);
      const r = await verifyApplied(conn.query, tune, regressed);
      // biome-ignore lint/suspicious/noConsole: the KPI C reading belongs in the CI log
      console.log(`KPI C (synthetic, tune_autovacuum, injected regression): ${JSON.stringify(r)}`);
      expect(r.verdict).toBe("revert");
      expect(await reloptions()).toBe(null);
    } finally {
      await admin.unsafe("ALTER SYSTEM RESET autovacuum_naptime");
      await admin.unsafe("SELECT pg_reload_conf()");
      await conn.query(`DROP TABLE IF EXISTS ${JOBS}`, []);
    }
  }, 90_000);

  // Playbook kind 3 (`GLOBAL-043` item 8). An orders table stores one of four
  // ~28-byte status labels its CHECK allows on each of 200,000 rows, unindexed;
  // its dashboard reads scan the whole table by status. As an enum the column
  // is 4 bytes, so those scans read a smaller table.
  it("proposes an enum for a text column its CHECK closes; retyped, its whole-table read speeds up and verify keeps it; a regression restores the text column", async () => {
    const ORDERS = "dba_synth.orders";
    // Closed the same way, but each column's index has an operator class the
    // enum can't take (text_pattern_ops; bpchar_ops, default only for
    // char(n)): the retype would fail rebuilding it, so neither is proposed.
    const PARCELS = "dba_synth.parcels";
    const LABELS = [
      "shipped_to_customer_address",
      "awaiting_payment_confirmation",
      "payment_confirmed_and_queued",
      "cancelled_by_customer_request",
    ];
    const GROUPED = `SELECT status, count(*) FROM ${ORDERS} GROUP BY status`;
    const ONE = `SELECT count(*) FROM ${ORDERS} WHERE status = $1`;
    const UPDATE = `UPDATE ${ORDERS} SET status = $1 WHERE id = $2`;
    const runWindow = async (grouped: number, one: number, updates: number) => {
      for (let i = 0; i < grouped; i++) await conn.query(GROUPED, []);
      for (let i = 0; i < grouped; i++) await conn.query(`SELECT count(*) FROM ${PARCELS}`, []);
      for (let i = 0; i < one; i++) await conn.query(ONE, [LABELS[i % 4]]);
      for (let i = 0; i < updates; i++) await conn.query(UPDATE, [LABELS[i % 4], i * 7 + 1]);
    };
    const window = async (run: () => Promise<void>) => {
      const start = await snapshotPostgresStatements(conn.query, SCHEMA);
      await run();
      return statementWindow(start, await snapshotPostgresStatements(conn.query, SCHEMA));
    };
    const column = async () =>
      (
        await conn.query(
          `SELECT pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
                  pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS def,
                  (SELECT count(*) FROM pg_catalog.pg_constraint k WHERE k.conrelid = a.attrelid AND k.contype = 'c')::int AS checks,
                  (SELECT count(*) FROM pg_catalog.pg_index i WHERE i.indrelid = a.attrelid)::int AS indexes,
                  pg_catalog.pg_total_relation_size(a.attrelid)::float8 AS bytes
           FROM pg_catalog.pg_attribute a
           LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
           WHERE a.attrelid = '${ORDERS}'::regclass AND a.attname = 'status'`,
          [],
        )
      ).rows[0] ?? {};
    const mb = (bytes: unknown) => `${(Number(bytes) / 1024 / 1024).toFixed(1)} MB`;

    await conn.query(
      `CREATE TABLE ${ORDERS} (
         id bigint PRIMARY KEY,
         status text NOT NULL DEFAULT 'awaiting_payment_confirmation'
           CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")})),
         amount int NOT NULL DEFAULT 0
       )`,
      [],
    );
    await conn.query(
      `INSERT INTO ${ORDERS} (id, status, amount)
       SELECT g, (ARRAY[${LABELS.map((l) => `'${l}'`).join(", ")}])[1 + g % 4], g % 100
       FROM generate_series(1, 200000) g`,
      [],
    );
    await conn.query(`VACUUM ANALYZE ${ORDERS}`, []);
    await conn.query(
      `CREATE TABLE ${PARCELS} (status text CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")})), bin text CHECK (bin IN (${LABELS.map((l) => `'${l}'`).join(", ")})))`,
      [],
    );
    await conn.query(`CREATE INDEX ON ${PARCELS} (status text_pattern_ops)`, []);
    await conn.query(`CREATE INDEX ON ${PARCELS} USING hash (bin bpchar_ops)`, []);
    await conn.query(
      `INSERT INTO ${PARCELS} SELECT l, l FROM (SELECT (ARRAY[${LABELS.map((l) => `'${l}'`).join(", ")}])[1 + g % 4] AS l FROM generate_series(1, 1000) g) s`,
      [],
    );
    await conn.query(`ANALYZE ${PARCELS}`, []);
    let enumType: string | null = null;
    // Serial scans in both windows: a parallel worker's start-up jitter on a
    // 2-core runner is the size of the gain, and its p95 would revert on it.
    await conn.query("SET max_parallel_workers_per_gather = 0", []);
    try {
      await conn.query("SELECT public.pg_stat_statements_reset()", []);
      // 15 writes: too few to be expected in a window after (`MIN_EXPECTED_CALLS`),
      // so the windows below leave them out — a sub-0.1 ms write's p95 is noise.
      const before = await window(() => runWindow(40, 20, 15));
      const proposals = await observeClosedTextColumns(conn.query, SCHEMA, before);
      expect(proposals.map((p) => `${p.table}.${p.column}`)).toEqual(["orders.status"]);
      const [retype] = proposals;
      if (!retype) throw new Error("no proposal to apply");
      // In collation order, so ORDER BY status returns what it did as text.
      expect(retype.labels).toEqual([...LABELS].sort());
      expect(retype.evidence.reads.map((r) => r.calls)).toEqual([40, 20]);
      expect(retype.evidence.writes.map((w) => w.calls)).toEqual([15]);
      const text = await column();

      // Kept: retyped, the same reads rerun.
      await applyProposal(conn.query, retype);
      const enumed = await column();
      enumType = `${SCHEMA}.${retype.to}`;
      expect(enumed["type"]).toBe(enumType);
      expect(enumed["def"]).toBe(`'awaiting_payment_confirmation'::${enumType}`);
      expect(enumed["checks"]).toBe(0);
      expect(enumed["indexes"]).toBe(1);
      // The writes it accepts are the CHECK's: the default lands, a stray value fails.
      await conn.query(`INSERT INTO ${ORDERS} (id) VALUES (900001)`, []);
      await expect(
        conn.query(`INSERT INTO ${ORDERS} (id, status) VALUES (900002, 'lost')`, []),
      ).rejects.toThrow(/invalid input value for enum/);
      await conn.query(`DELETE FROM ${ORDERS} WHERE id = 900001`, []);
      // biome-ignore lint/suspicious/noConsole: the kind-3 reading belongs in the CI log
      console.log(
        `KPI B (synthetic, retype_column) orders: ${mb(text["bytes"])} → ${mb(enumed["bytes"])}`,
      );
      const v = await verifyApplied(conn.query, retype, await window(() => runWindow(40, 20, 0)));
      // biome-ignore lint/suspicious/noConsole: the KPI B reading belongs in the CI log
      console.log(`KPI B (synthetic, retype_column) orders.status: ${JSON.stringify(v)}`);
      expect(v).toMatchObject({ verdict: "keep", fingerprint: before[0]?.fingerprint });
      if (v.verdict !== "keep" || !("afterP95Ms" in v)) throw new Error("not measured");
      expect(v.afterP95Ms).toBeLessThan(v.beforeP95Ms);
      expect((await column())["type"]).toBe(enumType);

      // Reverted: a read of its table regressed — injected, JIT forced on its
      // runs, as in the cases above. The stored inverse restores the column.
      for (const knob of ["jit_above_cost", "jit_inline_above_cost", "jit_optimize_above_cost"]) {
        await conn.query(`SET ${knob} = 0`, []);
      }
      const regressed = await window(() => runWindow(40, 20, 0));
      await conn.query("RESET ALL", []);
      await conn.query("SET max_parallel_workers_per_gather = 0", []);
      const r = await verifyApplied(conn.query, retype, regressed);
      // biome-ignore lint/suspicious/noConsole: the KPI C reading belongs in the CI log
      console.log(`KPI C (synthetic, retype_column, injected regression): ${JSON.stringify(r)}`);
      expect(r.verdict).toBe("revert");
      const restored = await column();
      expect({ ...restored, bytes: 0 }).toEqual({ ...text, bytes: 0 });
      const { rows } = await conn.query(
        "SELECT 1 FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1 AND t.typname = $2",
        [SCHEMA, retype.to],
      );
      expect(rows).toEqual([]);

      // Not restored: since the apply the owner built on the enum or the
      // column, set their own default, put app code on the table or gave a
      // constraint the CHECK's name — the inverse would fail on their object
      // every hour, or overwrite their default. Once it is gone, the
      // regression restores the text column again.
      await applyProposal(conn.query, retype);
      await conn.query(
        `CREATE FUNCTION ${SCHEMA}.same_id(bigint) RETURNS bigint IMMUTABLE LANGUAGE sql AS 'SELECT $1'`,
        [],
      );
      const ownerChanges: [string, string][] = [
        [
          `CREATE VIEW ${SCHEMA}.open_orders AS SELECT id, status FROM ${ORDERS}`,
          `DROP VIEW ${SCHEMA}.open_orders`,
        ],
        [
          `CREATE FUNCTION ${SCHEMA}.first_status() RETURNS ${enumType} LANGUAGE sql AS 'SELECT NULL::${enumType}'`,
          `DROP FUNCTION ${SCHEMA}.first_status()`,
        ],
        [`CREATE TABLE ${SCHEMA}.order_log (status ${enumType})`, `DROP TABLE ${SCHEMA}.order_log`],
        [
          `CREATE INDEX orders_shipped ON ${ORDERS} (id) WHERE status = 'shipped_to_customer_address'`,
          `DROP INDEX ${SCHEMA}.orders_shipped`,
        ],
        [
          `ALTER TABLE ${ORDERS} ALTER COLUMN status SET DEFAULT 'payment_confirmed_and_queued'`,
          `ALTER TABLE ${ORDERS} ALTER COLUMN status SET DEFAULT 'awaiting_payment_confirmation'`,
        ],
        [
          `ALTER TABLE ${ORDERS} ALTER COLUMN status DROP DEFAULT`,
          `ALTER TABLE ${ORDERS} ALTER COLUMN status SET DEFAULT 'awaiting_payment_confirmation'`,
        ],
        [
          `CREATE INDEX orders_same_id ON ${ORDERS} (${SCHEMA}.same_id(id::bigint))`,
          `DROP INDEX ${SCHEMA}.orders_same_id`,
        ],
        [
          `ALTER TABLE ${ORDERS} ADD CONSTRAINT ${retype.check.name} CHECK (id > 0)`,
          `ALTER TABLE ${ORDERS} DROP CONSTRAINT ${retype.check.name}`,
        ],
      ];
      for (const [change, undo] of ownerChanges) {
        await conn.query(change, []);
        const held = await verifyApplied(conn.query, retype, regressed);
        expect({ change, verdict: held.verdict }).toEqual({ change, verdict: "unmeasured" });
        expect((await column())["type"]).toBe(enumType);
        await conn.query(undo, []);
      }
      await conn.query(`DROP FUNCTION ${SCHEMA}.same_id(bigint)`, []);
      // A plain index the owner added since is rebuilt by the inverse: still ours.
      await conn.query(`CREATE INDEX orders_status_plain ON ${ORDERS} (status)`, []);
      expect((await verifyApplied(conn.query, retype, regressed)).verdict).toBe("revert");
      expect((await column())["type"]).toBe("text");
      await conn.query(`DROP INDEX ${SCHEMA}.orders_status_plain`, []);

      // Not restored: the owner grew the enum since the apply — with the
      // CHECK gone, a new status lands that way — and the CHECK the inverse
      // restores would reject it.
      await applyProposal(conn.query, retype);
      await conn.query(`ALTER TYPE ${enumType} ADD VALUE 'returned_to_warehouse'`, []);
      expect((await verifyApplied(conn.query, retype, regressed)).verdict).toBe("unmeasured");
      expect((await column())["type"]).toBe(enumType);
    } finally {
      await conn.query("RESET ALL", []);
      await conn.query(`DROP TABLE IF EXISTS ${ORDERS}, ${PARCELS}`, []);
      if (enumType) await conn.query(`DROP TYPE IF EXISTS ${enumType}`, []);
    }
  }, 90_000);
});
