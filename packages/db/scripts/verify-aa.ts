// Verify's false-revert rate, A/A: the same workload over two windows with
// nothing changed between them, judged as a table-level change — every revert
// is false (KPI C's precision). Needs a Postgres with pg_stat_statements
// preloaded; it writes only to its own `aa` schema.
//   PG_TEST_URL=postgres://… bun packages/db/scripts/verify-aa.ts [trials]
import postgres from "postgres";
import {
  autovacuumProposal,
  type FingerprintWindow,
  judgeTuned,
  snapshotPostgresStatements,
  statementWindow,
} from "../src/index.ts";

const url = process.env["PG_TEST_URL"];
if (!url) throw new Error("set PG_TEST_URL");
const trials = Number(process.argv[2] ?? 40);
const sql = postgres(url, { max: 1, onnotice: () => {} });
const query = async (text: string, params: unknown[]) => ({
  rows: (await sql.unsafe(text, params as never[])) as unknown as Record<string, unknown>[],
});

await sql.unsafe(`
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
DROP SCHEMA IF EXISTS aa CASCADE; CREATE SCHEMA aa;
CREATE TABLE aa.orders (id serial PRIMARY KEY, status text NOT NULL, amount int NOT NULL);
INSERT INTO aa.orders (status, amount)
  SELECT (ARRAY['new','paid','shipped','done'])[1 + g % 4], g FROM generate_series(1, 20000) g;
CREATE TABLE aa.tiny (id int PRIMARY KEY, v text);
INSERT INTO aa.tiny SELECT g, 'x' FROM generate_series(1, 50) g;
ANALYZE aa.orders; ANALYZE aa.tiny;`);

// Sub-0.05 ms lookups and writes beside one ≈ 2 ms scan.
const READS = [
  "SELECT * FROM aa.orders WHERE id = $1",
  "SELECT status, count(*) FROM aa.orders WHERE amount > $1 GROUP BY status",
  "SELECT v FROM aa.tiny WHERE id = $1",
];
const WRITES = [
  "UPDATE aa.orders SET amount = amount + 1 WHERE id = $1",
  "INSERT INTO aa.orders (status, amount) VALUES ($1, $2)",
  "UPDATE aa.tiny SET v = $2 WHERE id = $1",
];
const [r0, r1, r2] = READS as [string, string, string];
const [w0, w1, w2] = WRITES as [string, string, string];
async function workload() {
  for (let i = 0; i < 60; i++) {
    await sql.unsafe(r0, [1 + ((i * 37) % 20000)]);
    if (i % 6 === 0) await sql.unsafe(r1, [i * 100]);
    await sql.unsafe(r2, [1 + (i % 50)]);
    await sql.unsafe(w0, [1 + ((i * 53) % 20000)]);
    await sql.unsafe(w1, ["new", i]);
    await sql.unsafe(w2, [1 + (i % 50), `v${i}`]);
  }
}

const evidence = (side: string[], ws: FingerprintWindow[]) =>
  ws
    .filter((w) => side.includes(w.query.trim()))
    .map(({ fingerprint, query, calls, meanMs, p95EstimateMs }) => ({
      fingerprint,
      query,
      calls,
      meanMs,
      p95EstimateMs,
    }));

const reverts: string[] = [];
for (let t = 0; t < trials; t++) {
  const s0 = await snapshotPostgresStatements(query, "aa");
  await workload();
  const s1 = await snapshotPostgresStatements(query, "aa");
  await workload();
  const s2 = await snapshotPostgresStatements(query, "aa");
  const before = statementWindow(s0, s1);
  const proposal = autovacuumProposal({
    schema: "aa",
    table: "orders",
    scaleFactor: { from: 0.2, to: 0.02 },
    reason: "A/A",
    evidence: {
      rowEstimate: 20000,
      tableBytes: 0,
      liveRows: 20000,
      deadRows: 0,
      reads: evidence(READS, before),
      writes: evidence(WRITES, before),
    },
  });
  const v = judgeTuned(proposal, statementWindow(s1, s2));
  if (v.verdict === "revert" && "beforeP95Ms" in v) {
    const q = before.find((w) => w.fingerprint === v.fingerprint)?.query;
    reverts.push(`${v.beforeP95Ms.toFixed(3)} → ${v.afterP95Ms.toFixed(3)} ms  ${q}`);
  }
}
process.stdout.write(`A/A false reverts: ${reverts.length}/${trials}\n`);
for (const r of reverts) process.stdout.write(`  ${r}\n`);
await sql.end();
