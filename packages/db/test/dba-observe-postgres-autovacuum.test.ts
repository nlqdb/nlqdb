import { describe, expect, it } from "vitest";
import { type FingerprintWindow, observeAutovacuumLag } from "../src/index.ts";
import type { PostgresQueryFn } from "../src/postgres.ts";

// The catalog read answers these tables; the SQL itself filters out a server
// with autovacuum off or already at 0.02, and tables the owner tuned.
const tables = (...rows: { table_name: string; live: number; dead: number }[]) => {
  const params: unknown[][] = [];
  const query: PostgresQueryFn = async (_sql, p) => {
    params.push(p);
    const full = rows.map((r) => ({
      ...r,
      row_estimate: r.live,
      table_bytes: 8192,
      server_scale: 0.2,
    }));
    return { rows: full, rowCount: full.length };
  };
  return { params, query };
};

const seen = (fingerprint: string, sql: string): FingerprintWindow => ({
  fingerprint,
  query: sql,
  calls: 10,
  totalMs: 10,
  meanMs: 1,
  p95EstimateMs: 2,
  rows: 10,
});

const window = [
  seen("w", "UPDATE app.jobs SET attempts = attempts + $1 WHERE id = $2"),
  seen("r", "SELECT count(*) FROM app.jobs WHERE attempts = $1"),
  seen("w2", "DELETE FROM app.queue WHERE id = $1"),
];

describe("observeAutovacuumLag", () => {
  it("proposes 0.02 for a table ≥ 10 % and ≥ 1,000 rows dead, judged on its own reads and writes", async () => {
    const { params, query } = tables({ table_name: "jobs", live: 18_000, dead: 2_000 });
    const [p, ...rest] = await observeAutovacuumLag(query, "app", window);
    expect(params).toEqual([["app", 0.02]]);
    expect(rest).toEqual([]);
    expect(p).toMatchObject({
      kind: "tune_autovacuum",
      table: "jobs",
      scaleFactor: { from: 0.2, to: 0.02 },
      evidence: { liveRows: 18_000, deadRows: 2_000 },
    });
    expect(p?.evidence.reads.map((r) => r.fingerprint)).toEqual(["r"]);
    expect(p?.evidence.writes.map((w) => w.fingerprint)).toEqual(["w"]);
    expect(p?.reason).toMatch(/^10 % of the rows in jobs are dead .* waits for 20 % .* at 2 %/);
  });

  it("proposes nothing under either bound, or for a table the window never touched", async () => {
    const { query } = tables(
      { table_name: "jobs", live: 19_000, dead: 1_000 }, // 5 % dead
      { table_name: "queue", live: 100, dead: 900 }, // 90 % dead, but 900 rows
      { table_name: "audit", live: 1_000, dead: 5_000 }, // no fingerprint
    );
    expect(await observeAutovacuumLag(query, "app", window)).toEqual([]);
  });
});
