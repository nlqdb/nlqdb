import { describe, expect, it } from "vitest";
import { type FingerprintWindow, observeUnusedIndexes } from "../src/index.ts";
import type { PostgresQueryFn } from "../src/postgres.ts";

// One droppable index on `calls`, unscanned since the snapshot.
const query: PostgresQueryFn = async () => ({
  rows: [
    {
      oid: "42",
      index_name: "calls_region_idx",
      table_name: "calls",
      scans: 3,
      index_def: "CREATE INDEX calls_region_idx ON app.calls USING btree (region)",
      index_bytes: 8192,
      row_estimate: 1000,
      table_bytes: 65536,
      columns: '["region"]',
    },
  ],
});

const seen = (fingerprint: string, sql: string): FingerprintWindow => ({
  fingerprint,
  query: sql,
  calls: 10,
  totalMs: 10,
  meanMs: 1,
  p95EstimateMs: 2,
  rows: 10,
});

describe("observeUnusedIndexes", () => {
  it("judges a drop on the app's reads and writes of its table, not utility or catalog statements", async () => {
    const [p, ...rest] = await observeUnusedIndexes(query, "app", new Map([["42", 3]]), [
      seen("w", "INSERT INTO app.calls (region) VALUES ($1)"),
      seen("r", "SELECT id FROM app.calls WHERE tenant_id = $1"),
      // An ORM's leading tag, kept by `pg_stat_statements`.
      seen("tagged", "/* app:report */ select count(*) FROM app.calls WHERE day = $1"),
      seen("analyze", "ANALYZE app.calls"),
      seen("copy", "COPY app.calls FROM STDIN"),
      // nlqdb's own snapshot names `calls` as a column.
      seen("own", "SELECT s.calls FROM pg_stat_statements s"),
    ]);
    expect(rest).toEqual([]);
    expect(p?.evidence.writes.map((w) => w.fingerprint)).toEqual(["w"]);
    expect(p?.evidence.reads.map((r) => r.fingerprint)).toEqual(["r", "tagged"]);
  });

  it("proposes nothing for an index scanned in the window or on a table only utility statements named", async () => {
    expect(
      await observeUnusedIndexes(query, "app", new Map([["42", 2]]), [
        seen("w", "INSERT INTO app.calls (region) VALUES ($1)"),
      ]),
    ).toEqual([]);
    expect(
      await observeUnusedIndexes(query, "app", new Map([["42", 3]]), [
        seen("analyze", "ANALYZE app.calls"),
        seen("own", "SELECT s.calls FROM pg_stat_statements s"),
      ]),
    ).toEqual([]);
  });
});
