// The Postgres spike's attach (`GLOBAL-043` item 10, roadmap item 1b): the
// attach door on the founder-picked real-traffic Postgres, read-only. Runs only
// when `SPIKE_ATTACH_URL` is set: CI's `spike-attach` job maps the
// `SPIKE_PG_URL` secret to it, so a shell that merely holds the secret keeps
// `bun run test` offline. The ledger is an in-memory copy of the api's D1, so
// nothing is recorded in production, and the attach writes nothing to the
// spike DB — introspection, Tier 0's catalog reads, one `pg_stat_statements` read and
// `EXPLAIN` (no ANALYZE) for Tier 1. The secret's role can write, so every
// statement also runs in a server-side READ ONLY transaction. Playbook kind 1
// reads here too: the drops `observeUnusedIndexes` would propose for an index
// with 0 scans since the database's stats reset, its table's writes read from
// `pg_stat_statements` (whose own reset may differ; both are logged). Kind 2
// too: the tables `observeAutovacuumLag` would tune and their dead shares. The one write is
// the second case's: with `SPIKE_APPLY=1` it runs `spike-apply.ts`, which
// applies the spike's ONE index and measures it after (`GLOBAL-043` item 10),
// storing a daily read of its counters on the index's comment.
//
// It prints KPI A on a real DB (connection string → proposals in the ledger)
// and whether Tier 1 can read the workload under the secret's role. CI logs are
// public: only counts and timings are printed, never a table, column or query.

import { promises as dns } from "node:dns";
import {
  type CreateIndexProposal,
  MIN_DEAD_ROWS,
  MIN_DEAD_SHARE,
  newTier1Funnel,
  observeAutovacuumLag,
  observePostgresWorkload,
  observeUnusedIndexes,
  openByoPostgres,
  snapshotIndexScans,
  snapshotPostgresStatements,
  statementsRelation,
  statementWindow,
} from "@nlqdb/db";
import { describe, expect, it } from "vitest";
import { connectByoDb } from "./connect.ts";
import { spikeApplyStep } from "./spike-apply.ts";
import { sqliteD1 } from "./test-sqlite-d1.ts";

const url = process.env["SPIKE_ATTACH_URL"];
const applyOn = process.env["SPIKE_APPLY"] === "1";
// The first case's Tier 1 proposals, the second case's input.
let tier1: CreateIndexProposal[] = [];

// Schemas a managed host (Supabase, Neon, RDS) or an extension owns: the
// statements naming only these are the host's, never the app's.
const HOST_SCHEMAS = new Set([
  "auth",
  "storage",
  "realtime",
  "_realtime",
  "_analytics",
  "supabase_functions",
  "supabase_migrations",
  "extensions",
  "graphql",
  "graphql_public",
  "vault",
  "pgsodium",
  "pgsodium_masks",
  "net",
  "cron",
  "pgbouncer",
  "pg_catalog",
  "information_schema",
]);

const USER_RELATIONS_SQL = `
SELECT n.nspname, c.relname FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm')
  AND (n.nspname = 'pg_catalog' OR n.nspname NOT LIKE 'pg\\_%')`;

// The system catalogs: a fingerprint naming only these is a catalog read.
const CATALOG_SCHEMAS = new Set(["pg_catalog", "information_schema"]);

// The app's own functions: a PostgREST RPC fingerprint names one, and the
// filters it runs are nested statements the toplevel snapshot leaves out.
const PUBLIC_FUNCTIONS_SQL = `
SELECT DISTINCT p.proname FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'`;

const nestedSql = (statements: string) => `
SELECT count(*)::int AS n, coalesce(sum(s.total_exec_time), 0)::float8 AS ms
FROM ${statements} s
WHERE s.dbid = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
  AND NOT s.toplevel`;

const IDENTS = /[A-Za-z_][\w$]*|"(?:[^"]|"")+"/g;
const identName = (id: string) =>
  id.startsWith('"') ? id.slice(1, -1).replaceAll('""', '"') : id.toLowerCase();
// The relation after FROM / JOIN / UPDATE (its last dotted part); `call` is set
// when it is a function, as in `FROM unnest(` or `extract(epoch FROM now())`.
const FROM_RELATION =
  /\b(?:FROM|JOIN|UPDATE)\s+(?:(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)\s*\.\s*)?("(?:[^"]|"")+"|[A-Za-z_][\w$]*)(\s*\()?/gi;
const LEADING_NOISE = /^(?:\s+|--[^\n]*\n|\/\*[\s\S]*?\*\/|\()*/;

// Why a fingerprint isn't a public-schema Tier 1 candidate (or that it is), as a bucket name
// safe for a public log: its leading SQL keyword, or which schemas it names.
// `relationsBySchema` maps a relation name to the schemas holding it.
function skipBucket(
  query: string,
  relationsBySchema: Map<string, Set<string>>,
  publicFunctions: Set<string>,
): string {
  const verb = /^[A-Za-z]+/.exec(query.replace(LEADING_NOISE, ""))?.[0]?.toUpperCase() ?? "?";
  if (!/^(SELECT|UPDATE|DELETE|WITH)$/.test(verb)) return `verb:${verb}`;
  // Tier 1 skips a statement behind a leading comment or `(` whatever it names,
  // so its bucket says what it would have read.
  const prefix = /^\s*(SELECT|UPDATE|DELETE|WITH)\b/i.test(query) ? "" : "prefixed:";
  return prefix + readBucket(query, relationsBySchema, publicFunctions);
}

function readBucket(
  query: string,
  relationsBySchema: Map<string, Set<string>>,
  publicFunctions: Set<string>,
): string {
  if (query.includes(";")) return "multi-statement";
  const schemas = new Set<string>();
  for (const [id] of query.matchAll(IDENTS))
    for (const s of relationsBySchema.get(identName(id)) ?? []) schemas.add(s);
  if (schemas.has("public")) return "public-candidate";
  if ([...schemas].some((s) => !HOST_SCHEMAS.has(s))) return "names-other-app-schema";
  if ([...schemas].some((s) => !CATALOG_SCHEMAS.has(s))) return "names-host-schema-only";
  if (schemas.size > 0) return "names-catalog-only";
  const calls = [...query.matchAll(/("(?:[^"]|"")+"|[A-Za-z_][\w$]*)\s*\(/g)].map(([, id]) =>
    identName(id ?? ""),
  );
  if (calls.some((f) => f && publicFunctions.has(f))) return "calls-public-function";
  // A relation read here that the catalog doesn't hold (gone, temporary) can't take an index.
  const ctes = new Set(
    [
      ...query.matchAll(
        /("(?:[^"]|"")+"|[A-Za-z_][\w$]*)\s+AS\s+(?:NOT\s+)?(?:MATERIALIZED\s*)?\(/gi,
      ),
    ].map(([, id]) => identName(id ?? "")),
  );
  const reads = [...query.matchAll(FROM_RELATION)].filter(
    ([, id, call]) => !call && !ctes.has(identName(id ?? "")),
  );
  return reads.length > 0 ? "reads-unknown-relation" : "reads-no-relation";
}

// The BYO transport, each statement its own `BEGIN READ ONLY` transaction, so a
// write anywhere in the attach path fails on the server instead of landing.
const openReadOnly = (raw: string) => openByoPostgres(raw, { readOnly: true });

describe.skipIf(!url)("the attach door on the spike Postgres, then its one index", () => {
  it("records Tier 0 proposals within KPI A's 5 min and reads the workload Tier 1 plans from", async () => {
    const spikeUrl = url as string;
    const deps = {
      resolve: async (host: string) =>
        (await dns.lookup(host, { all: true, family: 4 })).map((a) => a.address),
      kek: "spike-kek-in-memory-ledger-only-never-persisted",
      d1: sqliteD1(),
      randomSuffix: () => "spike1",
      buildClickhouseQuery: () => async () => ({ rows: [] }),
      buildPostgresQuery: openReadOnly,
    };

    const attachedAt = performance.now();
    const result = await connectByoDb(deps, {
      engine: "postgres",
      connectionUrl: spikeUrl,
      tenantId: "user_spike",
    });
    const kpiAMs = performance.now() - attachedAt;
    if (!result.ok) throw new Error(`attach refused: ${result.status} ${result.message}`);
    // biome-ignore lint/suspicious/noConsole: the KPI A reading belongs in the CI log
    console.log(
      `KPI A (spike, real DB, attach door): connection string → ${result.proposals.length} Tier 0 proposals in the ledger ${kpiAMs.toFixed(1)} ms`,
    );
    expect(kpiAMs).toBeLessThan(5 * 60_000);

    // Tier 1's input: the cumulative counters since the last stats reset,
    // planned as one window. The `dba_observe` job diffs two snapshots instead.
    const conn = openReadOnly(spikeUrl);
    try {
      const snapshot = await snapshotPostgresStatements(conn.query, "public");
      const window = statementWindow(new Map(), snapshot);
      const funnel = newTier1Funnel();
      tier1 = await observePostgresWorkload(conn.query, "public", window, funnel);
      const { rows: version } = await conn.query("SHOW server_version_num", []);
      // biome-ignore lint/suspicious/noConsole: the Tier 1 reading belongs in the CI log
      console.log(
        `Tier 1 (spike, cumulative since the stats reset, server ${version[0]?.["server_version_num"]}): ${snapshot.size} fingerprints readable, ${window.length} with calls, ${funnel.candidates} explainable naming a public relation, ${tier1.length} proposals; funnel ${JSON.stringify(funnel)}`,
      );
      // Each proposal's evidence, counts only (never a name): whether it is
      // worth applying, and the measured share a parameter-bound range read.
      for (const p of tier1) {
        const w = window.find((x) => x.fingerprint === p.evidence.workload?.fingerprint);
        const perCall = w ? w.rows / w.calls : Number.NaN;
        const { rowEstimate } = p.evidence;
        // biome-ignore lint/suspicious/noConsole: the Tier 1 reading belongs in the CI log
        console.log(
          `Tier 1 proposal (spike): ${p.columns.length} key column(s), range ${p.reason.includes("(a range on")}; table ≈ ${rowEstimate} rows / ${p.evidence.tableBytes} B; ${w?.calls} calls, mean ${w?.meanMs.toFixed(3)} ms, p95 est. ${w?.p95EstimateMs.toFixed(3)} ms; ${perCall.toFixed(2)} rows per call (${((100 * perCall) / rowEstimate).toFixed(2)} % of the table)`,
        );
      }

      // Where the fingerprints Tier 1 skips go, weighted by their exec time —
      // the lead after every public filter read unselective (run 280).
      const { rows: rels } = await conn.query(USER_RELATIONS_SQL, []);
      const relationsBySchema = new Map<string, Set<string>>();
      for (const r of rels) {
        const name = String(r["relname"]);
        const set = relationsBySchema.get(name) ?? new Set<string>();
        set.add(String(r["nspname"]));
        relationsBySchema.set(name, set);
      }
      const { rows: fns } = await conn.query(PUBLIC_FUNCTIONS_SQL, []);
      const publicFunctions = new Set(fns.map((r) => String(r["proname"])));
      const totalMs = window.reduce((sum, w) => sum + w.totalMs, 0);
      const buckets = new Map<string, { n: number; ms: number }>();
      const otherSchemas = new Set<string>();
      for (const w of window) {
        const b = skipBucket(w.query, relationsBySchema, publicFunctions);
        const acc = buckets.get(b) ?? { n: 0, ms: 0 };
        acc.n++;
        acc.ms += w.totalMs;
        buckets.set(b, acc);
        if (b.endsWith("names-other-app-schema"))
          for (const [id] of w.query.matchAll(IDENTS))
            for (const s of relationsBySchema.get(identName(id)) ?? [])
              if (s !== "public" && !HOST_SCHEMAS.has(s)) otherSchemas.add(s);
      }
      const share = (ms: number) => `${((100 * ms) / (totalMs || 1)).toFixed(1)} % of exec time`;
      // biome-ignore lint/suspicious/noConsole: the skipped-fingerprint split belongs in the CI log
      console.log(
        `Tier 1 skips (spike): ${[...buckets]
          .sort((a, b) => b[1].ms - a[1].ms)
          .map(([k, v]) => `${k} ${v.n} (${share(v.ms)})`)
          .join(
            ", ",
          )}; non-host schemas other than public with relations ${new Set([...relationsBySchema.values()].flatMap((s) => [...s]).filter((s) => s !== "public" && !HOST_SCHEMAS.has(s))).size}, named by skipped fingerprints ${otherSchemas.size}`,
      );
      const { rows: nested } = await conn.query(
        nestedSql(await statementsRelation(conn.query)),
        [],
      );
      const { rows: track } = await conn.query("SHOW pg_stat_statements.track", []);
      // biome-ignore lint/suspicious/noConsole: the nested-statement count belongs in the CI log
      console.log(
        `Nested statements (spike, pg_stat_statements.track = ${track[0]?.["pg_stat_statements.track"]}): ${nested[0]?.["n"]} fingerprints, ${share(Number(nested[0]?.["ms"]))} relative to the toplevel total; public functions ${publicFunctions.size}`,
      );
      // Tier 1 run on each such schema, numbered, never named.
      let i = 0;
      for (const schema of otherSchemas) {
        const f = newTier1Funnel();
        const p = await observePostgresWorkload(conn.query, schema, window, f);
        // biome-ignore lint/suspicious/noConsole: the per-schema Tier 1 reading belongs in the CI log
        console.log(
          `Tier 1 (spike, other app schema #${++i}): ${p.length} proposals; funnel ${JSON.stringify(f)}`,
        );
      }

      // Playbook kind 1, read-only: the window is cumulative since the stats
      // reset (or the index's build, if later), so "unused" is 0 scans since then. Counts only.
      const scans = await snapshotIndexScans(conn.query, "public");
      const sinceReset = new Map([...scans.keys()].map((oid) => [oid, 0]));
      const drops = await observeUnusedIndexes(conn.query, "public", sinceReset, window);
      // Both resets, since the scans and the writes are cumulative from different ones.
      const { rows: reset } = await conn.query(
        `SELECT extract(epoch FROM now() - d.stats_reset)::float8 AS scans_s,
                (SELECT extract(epoch FROM now() - stats_reset)::float8 FROM ${await statementsRelation(conn.query, "pg_stat_statements_info")}) AS statements_s
         FROM pg_catalog.pg_stat_database d WHERE d.datname = current_database()`,
        [],
      );
      const since = (s: unknown) =>
        s == null ? "never reset" : `reset ${(Number(s) / 86_400).toFixed(1)} d ago`;
      const unscanned = [...scans.values()].filter((n) => n === 0).length;
      // biome-ignore lint/suspicious/noConsole: the playbook kind 1 reading belongs in the CI log
      console.log(
        `Unused-index drops (spike, index scans ${since(reset[0]?.["scans_s"])}, statements ${since(reset[0]?.["statements_s"])}): ${scans.size} droppable, ${unscanned} unscanned, ${drops.length} proposed (an unscanned index on a table no fingerprint names is skipped)`,
      );
      for (const d of drops) {
        const writeCalls = d.evidence.writes.reduce((n, w) => n + w.calls, 0);
        // biome-ignore lint/suspicious/noConsole: the playbook kind 1 reading belongs in the CI log
        console.log(
          `Unused-index drop (spike): ${d.columns.length} key column(s), ${Math.round(d.evidence.indexBytes / 1024)} kB; table ≈ ${d.evidence.rowEstimate} rows; ${d.evidence.writes.length} write fingerprints (${writeCalls} calls), ${d.evidence.reads.length} read fingerprints`,
        );
      }

      // Playbook kind 2, read-only: the tunes `observeAutovacuumLag` would
      // propose now, beside the server's settings. Counts and shares only.
      const tunes = await observeAutovacuumLag(conn.query, "public", window);
      const { rows: av } = await conn.query(
        `SELECT pg_catalog.current_setting('autovacuum') AS on_off,
                pg_catalog.current_setting('autovacuum_vacuum_scale_factor') AS scale,
                pg_catalog.current_setting('autovacuum_vacuum_threshold') AS threshold,
                count(*) FILTER (WHERE s.n_live_tup + s.n_dead_tup > 0)::int AS tables,
                count(*) FILTER (WHERE s.n_dead_tup >= $1::int8
                  AND s.n_dead_tup >= $2::float8 * (s.n_live_tup + s.n_dead_tup))::int AS lagging,
                max(s.n_dead_tup::float8 / NULLIF(s.n_live_tup + s.n_dead_tup, 0))::float8 AS max_share
         FROM pg_catalog.pg_stat_user_tables s WHERE s.schemaname = 'public'`,
        [MIN_DEAD_ROWS, MIN_DEAD_SHARE],
      );
      const pct = (f: number) => `${(100 * f).toFixed(1)} %`;
      const a = av[0] ?? {};
      // biome-ignore lint/suspicious/noConsole: the playbook kind 2 reading belongs in the CI log
      console.log(
        `Autovacuum tunes (spike, autovacuum ${a["on_off"]}, scale factor ${a["scale"]}, threshold ${a["threshold"]}): ${a["tables"]} tables with rows, ${a["lagging"]} ≥ ${100 * MIN_DEAD_SHARE} % and ≥ ${MIN_DEAD_ROWS.toLocaleString("en-US")} dead, max dead share ${pct(Number(a["max_share"] ?? 0))}, ${tunes.length} proposed (a lagging table no fingerprint names, or one with its own setting, is skipped)`,
      );
      for (const t of tunes) {
        const { liveRows, deadRows, tableBytes, reads, writes } = t.evidence;
        // biome-ignore lint/suspicious/noConsole: the playbook kind 2 reading belongs in the CI log
        console.log(
          `Autovacuum tune (spike): dead share ${pct(deadRows / (liveRows + deadRows))} (${deadRows} of ${liveRows + deadRows} rows), ${Math.round(tableBytes / 1024)} kB; ${reads.length} read fingerprints, ${writes.length} write fingerprints`,
        );
      }

      const { rows } = await conn.query("SHOW transaction_read_only", []);
      expect(rows[0]?.["transaction_read_only"]).toBe("on");
    } finally {
      await conn.close();
    }
  }, 120_000);

  // Counts and timings only, as above: the index's name holds its table's.
  it.skipIf(!applyOn)(
    "applies the spike's ONE index, then reads its fingerprint before and after",
    async () => {
      const conn = openByoPostgres(url as string);
      try {
        const step = await spikeApplyStep(conn.query, tier1, Math.floor(Date.now() / 1000));
        const ms = (n: number | undefined) => (n === undefined ? "?" : `${n.toFixed(3)} ms`);
        const line =
          step.step === "deferred" || step.step === "spent"
            ? `${step.step}: ${step.reason}`
            : `${step.step}; before (cumulative to the proposal): ${step.note.proposal.evidence.workload?.calls} calls, mean ${ms(step.note.proposal.evidence.workload?.meanMs)}, p95 est. ${ms(step.note.proposal.evidence.workload?.p95EstimateMs)}${
                step.step === "measured"
                  ? `; index valid ${step.valid}, applied ${(step.ageSec / 3600).toFixed(1)} h ago; since the apply: ${
                      step.after
                        ? `${step.after.calls} calls, mean ${ms(step.after.meanMs)}, p95 est. ${ms(step.after.p95EstimateMs)}, ${(step.after.rows / step.after.calls).toFixed(2)} rows per call`
                        : "0 calls"
                    }; latest window: ${
                      step.latest
                        ? `${(step.latest.sinceSec / 3600).toFixed(1)} h, ${
                            step.latest.window
                              ? `${step.latest.window.calls} calls, mean ${ms(step.latest.window.meanMs)}, p95 est. ${ms(step.latest.window.p95EstimateMs)}`
                              : "0 calls"
                          }, ${step.latest.idxScans} index scans`
                        : "none yet (first read stored)"
                    }; plan uses the index ${step.planUsesIndex ?? "unplanned"}; verdict ${step.verification ? `${step.verification.verdict} (judged once, at the verify)` : "pending (window open)"}`
                  : ""
              }`;
        // biome-ignore lint/suspicious/noConsole: the spike's KPI B / C reading belongs in the CI log
        console.log(`Spike apply: ${line}`);
      } finally {
        await conn.close();
      }
    },
    120_000,
  );
});
