// Unit tests for `openByoPostgres` — the BYO Postgres postgres.js connection
// (`SK-DBCONN-002`). No live Postgres in the unit env, so the postgres.js `sql`
// tag is injected via the `driver` seam (`SK-DB-006` style): a fake that
// records the SQL / params it received and returns row arrays carrying
// postgres.js's `.count`. Proves the `$1`-parameterised introspection query
// maps to `sql.unsafe(text, params)`, the bounded runner wraps
// `SET LOCAL statement_timeout` + the user SQL in one transaction, results map
// to `{ rows, rowCount }`, and the socket is always closed.

import { describe, expect, it, vi } from "vitest";
import { openByoPostgres } from "../src/index.ts";
import { SESSION_INDEX_DEF_SQL } from "../src/postgres-byo.ts";
import type { Row } from "../src/types.ts";

// Set first in each query()'s transaction (`postgres-byo.ts`).
const PIN = "SELECT pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true)";

type Recorded = { text: string; params?: unknown[]; opts?: { simple: boolean } };

// A postgres.js-shaped `sql` fake. `unsafe`/tx.`unsafe` resolve to a row array
// with a `.count` property, exactly like a postgres.js `Result`.
function fakeDriver(rowsFor?: (text: string) => Row[]) {
  const calls: Recorded[] = [];
  const modes: (string | undefined)[] = [];
  let ended = false;
  const result = (rows: Row[]) => Object.assign([...rows], { count: rows.length });
  const unsafe = async (text: string, params?: unknown[], opts?: { simple: boolean }) => {
    calls.push({ text, params, ...(opts ? { opts } : {}) });
    return result(rowsFor ? rowsFor(text) : []);
  };
  const sql = {
    unsafe,
    begin: async <T>(
      ...args:
        | [(tx: { unsafe: typeof unsafe }) => Promise<T>]
        | [string, (tx: { unsafe: typeof unsafe }) => Promise<T>]
    ) => {
      modes.push(args.length === 2 ? args[0] : undefined);
      const cb = args.length === 2 ? args[1] : args[0];
      return cb({ unsafe });
    },
    end: async () => {
      ended = true;
    },
  };
  return {
    driver: () => sql as never,
    calls,
    modes,
    wasEnded: () => ended,
  };
}

describe("openByoPostgres", () => {
  it("query() pins the search path, then sends the $1-parameterised text + params, in one transaction", async () => {
    const fake = fakeDriver((text) =>
      text.includes("SELECT one") ? [{ table_name: "t", column_name: "c" }] : [],
    );
    const conn = openByoPostgres("postgres://u:p@byo.example.com:5432/shop", {
      driver: fake.driver,
    });

    const out = await conn.query("SELECT one WHERE n = $1", ["public"]);
    expect(out.rows).toEqual([{ table_name: "t", column_name: "c" }]);
    expect(out.rowCount).toBe(1);
    expect(fake.modes).toEqual([undefined]);
    expect(fake.calls).toEqual([
      { text: PIN, params: undefined },
      { text: "SELECT one WHERE n = $1", params: ["public"] },
    ]);
  });

  it("query() defaults missing params to an empty array (never undefined)", async () => {
    const fake = fakeDriver();
    const conn = openByoPostgres("postgres://u:p@byo.example.com/shop", { driver: fake.driver });
    await conn.query("SELECT 1", []);
    expect(fake.calls[1]?.params).toEqual([]);
  });

  it("query() plans an app statement on the session's own path, and runs what a transaction refuses bare", async () => {
    const fake = fakeDriver();
    const conn = openByoPostgres("postgres://u:p@byo.example.com/shop", { driver: fake.driver });
    const bare = [
      "EXPLAIN (GENERIC_PLAN, VERBOSE, FORMAT JSON) SELECT id FROM posts WHERE title = $1",
      SESSION_INDEX_DEF_SQL,
      'CREATE INDEX CONCURRENTLY "nlqdb_posts_title" ON "app"."posts" ("title")',
      'DROP INDEX CONCURRENTLY IF EXISTS "app"."nlqdb_posts_title"',
      'VACUUM "app"."orders"',
    ];
    for (const text of bare) await conn.query(text, []);
    expect(fake.modes).toEqual([]);
    expect(fake.calls).toEqual(bare.map((text) => ({ text, params: [] })));
  });

  it("query() pre-flight aborts on an already-aborted signal — no query issued", async () => {
    const fake = fakeDriver();
    const conn = openByoPostgres("postgres://u:p@byo.example.com/shop", { driver: fake.driver });
    await expect(conn.query("SELECT 1", [], AbortSignal.abort())).rejects.toThrow();
    expect(fake.calls).toHaveLength(0);
  });

  it("runBounded() sets SET LOCAL statement_timeout then the user SQL in one transaction", async () => {
    const fake = fakeDriver((text) => (text.startsWith("SELECT *") ? [{ id: 1 }, { id: 2 }] : []));
    const conn = openByoPostgres("postgres://u:p@byo.example.com/shop", { driver: fake.driver });

    const out = await conn.runBounded("SELECT * FROM t", "10s");
    expect(fake.calls.map((c) => c.text)).toEqual([
      "SET LOCAL statement_timeout = '10s'",
      "SELECT * FROM t",
    ]);
    expect(out.rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(out.rowCount).toBe(2);
    // The user statement goes over the extended protocol, so Postgres itself
    // refuses a chained second statement (`SK-SQLAL-009`).
    expect(fake.calls[1]?.opts).toEqual({ simple: false });
  });

  it("readOnly: each query() is its own BEGIN READ ONLY transaction, path pinned, on query()'s own protocol", async () => {
    const fake = fakeDriver();
    const conn = openByoPostgres("postgres://u:p@byo.example.com/shop", {
      driver: fake.driver,
      readOnly: true,
    });
    await conn.query("SELECT 1", []);
    await conn.query("SELECT $1", [2]);
    expect(fake.modes).toEqual(["read only", "read only"]);
    expect(fake.calls).toEqual([
      { text: PIN, params: undefined },
      { text: "SELECT 1", params: [] },
      { text: PIN, params: undefined },
      { text: "SELECT $1", params: [2] },
    ]);
    // Tier 1's EXPLAIN of an app statement: read-only still, on the app's path.
    await conn.query("EXPLAIN (GENERIC_PLAN) SELECT $1", []);
    expect(fake.modes).toHaveLength(3);
    expect(fake.calls.at(-1)).toEqual({ text: "EXPLAIN (GENERIC_PLAN) SELECT $1", params: [] });
    await expect(conn.query("SELECT 1; COMMIT; DELETE FROM t", [])).rejects.toThrow(/`;`/);
    expect(fake.calls).toHaveLength(5);
  });

  it("close() ends the underlying connection", async () => {
    const fake = fakeDriver();
    const conn = openByoPostgres("postgres://u:p@byo.example.com/shop", { driver: fake.driver });
    await conn.close();
    expect(fake.wasEnded()).toBe(true);
  });

  it("close() swallows an end() failure (never turns a good query into an error)", async () => {
    const badSql = {
      unsafe: async () => Object.assign([] as Row[], { count: 0 }),
      begin: vi.fn(),
      end: async () => {
        throw new Error("socket already gone");
      },
    };
    const conn = openByoPostgres("postgres://u:p@byo.example.com/shop", {
      driver: () => badSql as never,
    });
    await expect(conn.close()).resolves.toBeUndefined();
  });
});
