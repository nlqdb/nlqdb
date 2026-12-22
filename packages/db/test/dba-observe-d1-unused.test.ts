// Playbook kind 1 on a local D1 (`GLOBAL-043` item 8): observe the indexes no
// sampled plan names, drop one, and judge it on a window re-measured from D1's
// own per-statement `rows_read` / `rows_written` — keep on the writes it
// saves, revert on a read that scans.

import { createTestTelemetry, type TestTelemetry } from "@nlqdb/otel/test";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyD1Proposal,
  type D1QueryInsight,
  dropD1IndexProposal,
  isD1ProposalDdl,
  judgeD1Dropped,
  observeD1UnusedIndexes,
  verifyD1Applied,
} from "../src/index.ts";
import { localD1 } from "./fixtures/local-d1.ts";

const d1 = localD1();
let telemetry: TestTelemetry;
afterAll(() => d1.dispose());
beforeEach(() => {
  telemetry = createTestTelemetry();
});
afterEach(() => telemetry.reset());

const SCHEMA = `
CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE);
CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), region TEXT, title TEXT, body TEXT);
CREATE INDEX posts_user_idx ON posts (user_id);
CREATE INDEX posts_title_idx ON posts (title);
CREATE INDEX posts_region_idx ON posts (region);
create index if not exists posts_region_title_idx on posts (region, title collate nocase);
CREATE INDEX posts_eu_body_idx ON posts (body) WHERE region = 'eu';
CREATE INDEX posts_lower_title_idx ON posts (lower(title));
CREATE TABLE audit (id INTEGER PRIMARY KEY, kind TEXT);
CREATE INDEX audit_kind_idx ON audit (kind);
CREATE TABLE logs (id INTEGER PRIMARY KEY, level TEXT);
CREATE INDEX logs_level_idx ON logs (level);
CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);
CREATE INDEX notes_body_idx ON notes (body);
CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT);
CREATE INDEX tags_name_idx ON tags (name);
CREATE VIEW tag_names AS SELECT name FROM tags;
CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT);
CREATE INDEX people_name_idx ON people (name);
CREATE TABLE flags (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE INDEX flags_name_idx ON flags (name);
CREATE TABLE words (id INTEGER PRIMARY KEY, word TEXT);
CREATE TABLE banned (id INTEGER PRIMARY KEY, word TEXT);
CREATE INDEX banned_word_idx ON banned (word);
INSERT INTO users (email) VALUES ('a@x'), ('b@x'), ('c@x');
INSERT INTO posts (user_id, region, title, body) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) SELECT 1 + i % 3, 'eu', 't' || i, 'b' FROM n;
`;

type Fetch = typeof fetch;
let seq = 0;
// D1 analytics record the text with its values stripped to `?`; each run here
// binds fresh literals and the window keeps D1's own per-run meta.
async function measure(fetchFn: Fetch, text: string, sql: (k: number) => string, runs = 10) {
  let read = 0;
  let written = 0;
  for (let r = 0; r < runs; r++) {
    const res = await fetchFn("x", {
      method: "POST",
      body: JSON.stringify({ batch: [{ sql: sql(++seq) }] }),
    });
    const { result } = (await res.json()) as {
      result: { meta: { rows_read: number; rows_written: number } }[];
    };
    read += result[0]?.meta.rows_read ?? 0;
    written += result[0]?.meta.rows_written ?? 0;
  }
  return {
    query: text,
    calls: runs,
    meanMs: 0,
    rowsRead: read / runs,
    rowsReturned: 0,
    rowsWritten: written / runs,
    totalRowsRead: read,
  } satisfies D1QueryInsight;
}

const INSERT = "INSERT INTO posts (user_id, region, title, body) VALUES (?, ?, ?, ?)";
const READ = "SELECT id, body FROM posts WHERE title = ?";
const window = (fetchFn: Fetch) =>
  Promise.all([
    measure(
      fetchFn,
      INSERT,
      (k) => `INSERT INTO posts (user_id, region, title, body) VALUES (1, 'us', 'n${k}', 'b')`,
    ),
    measure(fetchFn, READ, (k) => `SELECT id, body FROM posts WHERE title = 't${k}'`),
  ]);
const blindTexts: D1QueryInsight[] = [
  // Doesn't prepare (a column gone since recorded): audit can't be judged.
  {
    query: "SELECT gone FROM audit WHERE kind = ?",
    calls: 5,
    meanMs: 0,
    rowsRead: 1,
    rowsReturned: 1,
    rowsWritten: 0,
    totalRowsRead: 5,
  },
  // Clipped by the analytics: logs can't be judged.
  {
    query: `SELECT id FROM logs WHERE ${"level = ? OR ".repeat(400)}level = ?`.padEnd(4095, " "),
    calls: 5,
    meanMs: 0,
    rowsRead: 1,
    rowsReturned: 1,
    rowsWritten: 0,
    totalRowsRead: 5,
  },
  // A bound prefix pattern searches the index; the NULL-bound plan scans.
  {
    query: "SELECT id FROM people WHERE name GLOB ?",
    calls: 5,
    meanMs: 0,
    rowsRead: 1,
    rowsReturned: 1,
    rowsWritten: 0,
    totalRowsRead: 5,
  },
  // On a NOT NULL column `IS NULL` folds to false and scans; a bound value
  // searches the index.
  {
    query: "SELECT id FROM flags WHERE name IS ?",
    calls: 5,
    meanMs: 0,
    rowsRead: 1,
    rowsReturned: 1,
    rowsWritten: 0,
    totalRowsRead: 5,
  },
  // The IN probes banned's index: its plan row reads `USING INDEX … FOR
  // IN-OPERATOR`.
  {
    query: "SELECT id FROM words WHERE word NOT IN (SELECT word FROM banned)",
    calls: 5,
    meanMs: 0,
    rowsRead: 1,
    rowsReturned: 1,
    rowsWritten: 0,
    totalRowsRead: 5,
  },
  // Read, never written: notes' unused index costs no upkeep to save.
  {
    query: "SELECT id FROM notes WHERE id = ?",
    calls: 5,
    meanMs: 0,
    rowsRead: 1,
    rowsReturned: 1,
    rowsWritten: 0,
    totalRowsRead: 5,
  },
  {
    query: "INSERT INTO tags (name) VALUES (?)",
    calls: 5,
    meanMs: 0,
    rowsRead: 0,
    rowsReturned: 0,
    rowsWritten: 2,
    totalRowsRead: 0,
  },
];

const indexSql = async (batch: (s: string[]) => Promise<Record<string, unknown>[][]>) =>
  Object.fromEntries(
    (
      (
        await batch([
          "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL",
        ])
      )[0] ?? []
    ).map((r) => [r["name"], r["sql"]]),
  );

describe("observeD1UnusedIndexes → apply → verify on a local D1", () => {
  it("drops the indexes no plan names; keeps on rows written per insert, reverts on a read that scans", async () => {
    const { batch, fetchFn } = await d1.open(SCHEMA);
    const before = await window(fetchFn);
    const proposals = await observeD1UnusedIndexes(batch, [...before, ...blindTexts]);

    // Not the FK's index, the one the read uses, one an IN probes, the
    // expression index, the partial one (its use hangs on bound values), a
    // table a blind text names (a `GLOB ?` and an `IS ?` among them), one no
    // text writes, or one a view reads.
    expect(proposals.map((p) => [p.table, p.index, p.columns])).toEqual([
      ["posts", "posts_region_idx", ["region"]],
      ["posts", "posts_region_title_idx", ["region", "title"]],
    ]);
    const original = await indexSql(batch);
    const [region, composite] = proposals as [(typeof proposals)[0], (typeof proposals)[0]];
    expect(region.ddl).toBe('DROP INDEX "posts_region_idx"');
    expect(composite.inverse).toBe(original["posts_region_title_idx"]);
    expect(composite.evidence.d1Workload?.writes.map((w) => w.query)).toEqual([INSERT]);
    // The clipped logs text guards posts too: its cut can hide a posts read.
    expect(composite.evidence.d1Workload?.reads.map((w) => w.query)).toEqual([
      READ,
      blindTexts[1]?.query,
    ]);
    // The verbs' check passes the observer's own drops — the composite's
    // inverse is SQLite's stored text, lower-case `on` and collation kept.
    expect(isD1ProposalDdl(region)).toBe(true);
    expect(isD1ProposalDdl(composite)).toBe(true);

    // Kept: the insert writes one row fewer per run, the read is unchanged.
    await applyD1Proposal(batch, region);
    const kept = await verifyD1Applied(batch, region, await window(fetchFn));
    expect(kept).toMatchObject({ verdict: "keep", query: INSERT });
    if (kept.verdict === "unmeasured") throw new Error("unmeasured");
    expect(kept.afterRowsWritten).toBe((kept.beforeRowsWritten ?? 0) - 1);
    // biome-ignore lint/suspicious/noConsole: the KPI B reading belongs in the CI log
    console.log(
      `D1 drop kept: rows written per insert ${kept.beforeRowsWritten} → ${kept.afterRowsWritten}`,
    );

    // Reverted: the app drops the read's own index after the apply (an
    // injected regression), so the read scans; verify rebuilds the drop's.
    await applyD1Proposal(batch, composite);
    await batch(["DROP INDEX posts_title_idx"]);
    const reverted = await verifyD1Applied(batch, composite, await window(fetchFn));
    expect(reverted).toMatchObject({ verdict: "revert", query: READ });
    if (reverted.verdict === "unmeasured") throw new Error("unmeasured");
    expect(reverted.afterRowsRead).toBeGreaterThan(reverted.beforeRowsRead * 100);
    // biome-ignore lint/suspicious/noConsole: the KPI C reading belongs in the CI log
    console.log(
      `D1 drop reverted: read rows per run ${reverted.beforeRowsRead} → ${reverted.afterRowsRead}`,
    );

    const now = await indexSql(batch);
    expect(now["posts_region_title_idx"]).toBe(original["posts_region_title_idx"]);
    expect(now["posts_region_idx"]).toBeUndefined();
    const spans = telemetry.spanExporter
      .getFinishedSpans()
      .filter((s) => s.name === "db.verify")
      .map((s) => s.attributes["nlqdb.dba.verdict"]);
    expect(spans).toEqual(["keep", "revert"]);
  });
});

describe("judgeD1Dropped", () => {
  const drop = dropD1IndexProposal({
    table: "posts",
    index: "posts_region_idx",
    columns: ["region"],
    indexSql: "CREATE INDEX posts_region_idx ON posts (region)",
    reason: "test",
    evidence: {
      rowEstimate: 0,
      tableBytes: 0,
      indexBytes: 0,
      reads: [],
      writes: [],
      d1Workload: {
        reads: [{ query: READ, calls: 9, meanMs: 1, rowsRead: 1, rowsWritten: 0 }],
        writes: [{ query: INSERT, calls: 9, meanMs: 1, rowsRead: 0, rowsWritten: 6 }],
      },
    },
  });
  const at = (
    query: string,
    rowsRead: number,
    rowsWritten: number,
    meanMs = 1,
  ): D1QueryInsight => ({
    query,
    calls: 9,
    meanMs,
    rowsRead,
    rowsReturned: 0,
    rowsWritten,
    totalRowsRead: rowsRead * 9,
  });

  it("ignores mean-time jitter; a read reading > 10 % more rows reverts", () => {
    expect(judgeD1Dropped(drop, [at(READ, 1, 0, 5), at(INSERT, 0, 5)]).verdict).toBe("keep");
    expect(judgeD1Dropped(drop, [at(READ, 1.2, 0), at(INSERT, 0, 5)]).verdict).toBe("revert");
  });

  it("keeps on its heaviest read when no write reran; claims nothing when neither did", () => {
    expect(judgeD1Dropped(drop, [at(READ, 1, 0)])).toMatchObject({ verdict: "keep", query: READ });
    expect(judgeD1Dropped(drop, [])).toEqual({
      verdict: "unmeasured",
      reason: "no query on its table ran in both windows",
    });
  });

  it("rejects an inverse that isn't a plain index", () => {
    expect(() =>
      dropD1IndexProposal({ ...drop, indexSql: "CREATE UNIQUE INDEX u ON posts (region)" }),
    ).toThrow("not a plain index");
  });
});
