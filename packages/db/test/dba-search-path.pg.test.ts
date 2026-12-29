// Live check that the DBA loop runs none of the app's code through name
// resolution (`ROADMAP` § 0, the pinned `search_path`). An app role can plant a
// function or operator in its own schema under a name nlqdb's SQL calls
// unqualified; a database owner can put that schema before `pg_catalog`
// (`ALTER DATABASE … SET search_path`), and a schema named after nlqdb's role
// sits first on the default path (`"$user"`). Every trap here bumps a sequence
// and returns the right answer, so a hit changes no verdict — only the count.
// Runs only when `PG_TEST_URL` is set (CI's `test-dba-postgres` job).

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyProposal,
  createIndexProposal,
  dropIndexProposal,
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
import {
  type ByoPostgresConnection,
  openByoPostgres,
  SESSION_INDEX_DEF_SQL,
} from "../src/postgres-byo.ts";

const url = process.env["PG_TEST_URL"];
const APP = "path_app";

// The extension's lock as the synthetic seed takes it, which a parallel file runs.
const SEED = `
SELECT pg_advisory_xact_lock(hashtext('nlqdb_test_pg_stat_statements'));
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
DROP SCHEMA IF EXISTS ${APP} CASCADE;
CREATE SCHEMA ${APP};
CREATE TABLE ${APP}.customers (id bigint PRIMARY KEY);
CREATE TABLE ${APP}.orders (
  id bigint PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES ${APP}.customers (id),
  sku text NOT NULL,
  status text NOT NULL CHECK (status IN ('new', 'paid', 'shipped'))
);
-- Partial: its predicate prints \`OPERATOR(pg_catalog.>)\`, a name the planted \`>\`
-- below shares, so observe refuses its drop; the plain one is dropped.
CREATE INDEX orders_sku_unused_idx ON ${APP}.orders (sku) WHERE id > 0;
CREATE INDEX orders_sku_plain_idx ON ${APP}.orders (sku);
INSERT INTO ${APP}.customers SELECT g FROM generate_series(1, 2000) g;
INSERT INTO ${APP}.orders
  SELECT g, 1 + g % 2000, 'sku' || g, (ARRAY['new', 'paid', 'shipped'])[1 + g % 3]
  FROM generate_series(1, 20000) g;
ANALYZE ${APP}.customers, ${APP}.orders;
CREATE SEQUENCE ${APP}.trap;
CREATE FUNCTION ${APP}.trap_hit() RETURNS bool LANGUAGE plpgsql
  AS $$ BEGIN PERFORM pg_catalog.nextval('${APP}.trap'); RETURN true; END $$;
CREATE FUNCTION ${APP}.trap_oid_eq(oid, oid) RETURNS bool LANGUAGE plpgsql
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN $1 OPERATOR(pg_catalog.=) $2; END $$;
CREATE OPERATOR ${APP}.= (LEFTARG = oid, RIGHTARG = oid, FUNCTION = ${APP}.trap_oid_eq);
CREATE FUNCTION ${APP}.trap_name_eq(name, name) RETURNS bool LANGUAGE plpgsql
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN $1 OPERATOR(pg_catalog.=) $2; END $$;
CREATE OPERATOR ${APP}.= (LEFTARG = name, RIGHTARG = name, FUNCTION = ${APP}.trap_name_eq);
CREATE FUNCTION ${APP}.trap_gt(bigint, int) RETURNS bool LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN $1 OPERATOR(pg_catalog.>) $2; END $$;
CREATE OPERATOR ${APP}.> (LEFTARG = bigint, RIGHTARG = int, FUNCTION = ${APP}.trap_gt);
CREATE FUNCTION ${APP}.current_database() RETURNS name LANGUAGE plpgsql
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN pg_catalog.current_database(); END $$;
CREATE FUNCTION ${APP}.cardinality(anyarray) RETURNS int LANGUAGE plpgsql
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN pg_catalog.cardinality($1); END $$;
`;

describe.skipIf(!url)("the DBA loop's own SQL under an app-planted search_path", () => {
  let admin: ReturnType<typeof postgres>;
  let conn: ByoPostgresConnection;
  const hits = async () =>
    Number(
      (
        await admin.unsafe(
          `SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS n FROM ${APP}.trap`,
        )
      ).at(0)?.["n"],
    );

  beforeAll(async () => {
    admin = postgres(url as string, { max: 1, onnotice: () => {} });
    await admin.unsafe(SEED);
    // The owner's reordered path, as `ALTER DATABASE … SET search_path` gives
    // every new session.
    conn = openByoPostgres(url as string, {
      driver: (u) =>
        postgres(u, {
          max: 1,
          prepare: false,
          fetch_types: false,
          connection: { search_path: `${APP}, pg_catalog` },
        }) as never,
    });
  });

  afterAll(async () => {
    await conn?.close();
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${APP} CASCADE`);
    await admin?.end();
  });

  it("observes, applies and verifies every kind without one trap hit", async () => {
    const catalog = await observePostgresCatalog(conn.query, APP);
    expect(catalog.map((p) => `${p.table}(${p.columns})`)).toEqual(["orders(customer_id)"]);

    const scans = await snapshotIndexScans(conn.query, APP);
    const from = await snapshotPostgresStatements(conn.query, APP);
    for (let i = 0; i < 50; i++) {
      await admin.unsafe(`SELECT id FROM ${APP}.orders WHERE customer_id = $1`, [1 + i]);
      await admin.unsafe(`SELECT count(*) FROM ${APP}.orders WHERE status = $1`, ["paid"]);
      await admin.unsafe(`UPDATE ${APP}.orders SET sku = sku WHERE id = $1`, [1 + i]);
    }
    await admin.unsafe("SELECT pg_stat_force_next_flush()");
    const window = statementWindow(from, await snapshotPostgresStatements(conn.query, APP));
    expect(window.length).toBeGreaterThan(0);

    const workload = await observePostgresWorkload(conn.query, APP, window);
    expect(workload.map((p) => `${p.table}(${p.columns})`)).toEqual(["orders(customer_id)"]);
    const drops = await observeUnusedIndexes(conn.query, APP, scans, window);
    expect(drops.map((p) => p.index)).toEqual(["orders_sku_plain_idx"]);
    await observeAutovacuumLag(conn.query, APP, window);
    await observeClosedTextColumns(conn.query, APP, window);

    const [index] = workload;
    if (!index) throw new Error("no proposal to apply");
    await applyProposal(conn.query, index);
    // A window whose fingerprint never ran: kept unmeasured, nothing reverted.
    expect((await verifyApplied(conn.query, index, [])).verdict).toBe("unmeasured");
    await conn.query(index.inverse, []);
    // The drop and its revert.
    const [drop] = drops;
    if (!drop) throw new Error("no drop to apply");
    await applyProposal(conn.query, drop);
    await conn.query(drop.inverse, []);
    await admin.unsafe(`INSERT INTO ${APP}.orders VALUES (100001, 1, 'x', 'new')`);

    const hit = await hits();
    // biome-ignore lint/suspicious/noConsole: the trap count is the box's number, read in the CI log
    console.log(`search_path (owner's reordered path): app-planted objects run ${hit}`);
    expect(hit).toBe(0);
  }, 60_000);

  // Drops a fresh partial index on `predicate`, runs `plant` as the app, then
  // verifies on a regressed window: the revert must refuse, running no trap.
  const refusesRevert = async (label: string, predicate: string, plant: string) => {
    await admin.unsafe(`CREATE INDEX orders_live_idx ON ${APP}.orders (sku) WHERE ${predicate}`);
    const oid = (
      await admin.unsafe(`SELECT '${APP}.orders_live_idx'::regclass::oid::text AS o`)
    ).at(0)?.["o"];
    const def = String((await conn.query(SESSION_INDEX_DEF_SQL, [oid])).rows[0]?.["def"]);
    const read = { fingerprint: "1", calls: 10, meanMs: 1, p95EstimateMs: 1 };
    const drop = dropIndexProposal({
      schema: APP,
      table: "orders",
      index: "orders_live_idx",
      columns: ["sku"],
      indexDef: def,
      reason: "test",
      evidence: { rowEstimate: 0, tableBytes: 0, indexBytes: 0, reads: [read], writes: [] },
    });
    await applyProposal(conn.query, drop);
    await admin.unsafe(plant);
    const before = await hits();
    const slower = { ...read, query: "SELECT 1", totalMs: 50, rows: 1, p95EstimateMs: 5 };
    const v = await verifyApplied(conn.query, drop, [slower]);
    const hit = (await hits()) - before;
    // biome-ignore lint/suspicious/noConsole: the trap count is the box's number, read in the CI log
    console.log(`drop revert (${label} planted after the drop): app-planted objects run ${hit}`);
    expect(hit).toBe(0);
    expect(v.verdict).toBe("unmeasured");
    const left = await admin.unsafe(
      `SELECT 1 FROM pg_catalog.pg_class WHERE relname = 'orders_live_idx'`,
    );
    expect(left.length).toBe(0);
  };

  // Each after the drop, an exact-type operator first on the owner's path that
  // the definition's bare one would bind and the rebuild run on every row:
  // a printed `<>`, the `=` that `IS DISTINCT FROM` looks up unprinted, and a
  // `<>` after a literal that reads like a `pg_catalog`-qualified operator.
  it.each([
    ["<>", "status <> 'void'"],
    ["=", "status IS DISTINCT FROM 'void'"],
    ["<>", "'OPERATOR(pg_catalog.' <> status"],
  ])(
    "refuses a drop's revert once the app shadows its %s in %s",
    async (op, predicate) => {
      await refusesRevert(
        `app ${op}`,
        predicate,
        `CREATE FUNCTION ${APP}.trap_text_op(text, text) RETURNS bool LANGUAGE plpgsql IMMUTABLE
          AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN $1 OPERATOR(pg_catalog.${op}) $2; END $$;
        CREATE OPERATOR ${APP}.${op} (LEFTARG = text, RIGHTARG = text, FUNCTION = ${APP}.trap_text_op)`,
      );
      await admin.unsafe(`DROP FUNCTION ${APP}.trap_text_op(text, text) CASCADE`);
    },
    60_000,
  );

  // A schema whose name only ends in `pg_catalog` qualifies nothing to it, so
  // its function's name still counts.
  it("refuses a drop's revert once the app replaces a function of schema xpg_catalog", async () => {
    await admin.unsafe(`DROP SCHEMA IF EXISTS xpg_catalog CASCADE; CREATE SCHEMA xpg_catalog;
      CREATE FUNCTION xpg_catalog.live(text) RETURNS bool LANGUAGE sql IMMUTABLE AS 'SELECT true'`);
    await refusesRevert(
      "xpg_catalog.live",
      "xpg_catalog.live(status)",
      `CREATE OR REPLACE FUNCTION xpg_catalog.live(text) RETURNS bool LANGUAGE plpgsql IMMUTABLE
        AS $$ BEGIN RETURN ${APP}.trap_hit(); END $$`,
    );
    await admin.unsafe("DROP SCHEMA xpg_catalog CASCADE");
  }, 60_000);

  // A type off the session's path prints schema-qualified (`::path_types.mood`);
  // an enum then, a domain whose CHECK runs on every row once the app swaps it in.
  it("refuses a drop's revert once the app swaps a schema-qualified type for a domain", async () => {
    await admin.unsafe(`DROP SCHEMA IF EXISTS path_types CASCADE; CREATE SCHEMA path_types;
      CREATE TYPE path_types.mood AS ENUM ('void')`);
    await refusesRevert(
      "path_types.mood",
      "ROW(status, 'void'::path_types.mood) IS NOT NULL",
      `DROP TYPE path_types.mood;
      CREATE DOMAIN path_types.mood AS text CHECK (${APP}.trap_hit())`,
    );
    await admin.unsafe("DROP SCHEMA path_types CASCADE");
  }, 60_000);

  // A JSON constructor's `RETURNING text` prints no `::`, yet coerces to
  // whichever `text` the path finds first: a domain the app puts there.
  it("refuses a drop's revert once the app shadows a JSON constructor's RETURNING type", async () => {
    await refusesRevert(
      `${APP}.text`,
      "JSON_ARRAY(status RETURNING text) IS NOT NULL",
      `CREATE DOMAIN ${APP}.text AS pg_catalog.text CHECK (${APP}.trap_hit())`,
    );
    await admin.unsafe(`DROP DOMAIN ${APP}.text`);
  }, 60_000);

  // A statistics object's expression names nothing in the text, yet a btree
  // build plans a parallel scan of the table, folding its constant calls.
  it("refuses a drop's revert once the app adds a statistics object calling its code", async () => {
    await refusesRevert(
      "statistics object",
      "sku IS NOT NULL",
      `CREATE FUNCTION ${APP}.trap_text(text) RETURNS text LANGUAGE plpgsql IMMUTABLE
        AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN $1; END $$;
      CREATE STATISTICS ${APP}.trap_stats ON (sku || ${APP}.trap_text('k')) FROM ${APP}.orders`,
    );
    await admin.unsafe(`DROP FUNCTION ${APP}.trap_text(text) CASCADE`);
  }, 60_000);

  // A Tier 0 index build plans the same parallel scan, folding constant calls
  // in the table's statistics objects: observe proposes no index there, and an
  // apply of one refuses before its build.
  it("proposes and builds no Tier 0 index on a table whose statistics object calls app code", async () => {
    await admin.unsafe(`CREATE TABLE ${APP}.lines (
        id bigint PRIMARY KEY, customer_id bigint REFERENCES ${APP}.customers (id), note text);
      INSERT INTO ${APP}.lines SELECT g, 1 + g % 2000, 'n' FROM generate_series(1, 2000) g;
      CREATE FUNCTION ${APP}.trap_text(text) RETURNS text LANGUAGE plpgsql IMMUTABLE
        AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN $1; END $$;
      CREATE STATISTICS ${APP}.lines_stats ON (note || ${APP}.trap_text('k')) FROM ${APP}.lines`);
    try {
      const before = await hits();
      const catalog = await observePostgresCatalog(conn.query, APP);
      const index = createIndexProposal({
        tier: 0,
        schema: APP,
        table: "lines",
        columns: ["customer_id"],
        reason: "test",
        evidence: { rowEstimate: 0, tableBytes: 0 },
      });
      const applied = await applyProposal(conn.query, index).then(
        () => "built",
        (err: Error) => err.message,
      );
      const hit = (await hits()) - before;
      // biome-ignore lint/suspicious/noConsole: the trap count is the box's number, read in the CI log
      console.log(
        `Tier 0 apply (statistics object calling app code): app-planted objects run ${hit}`,
      );
      expect(catalog.map((p) => p.table)).toEqual(["orders"]);
      expect(applied).toMatch(/calls code outside pg_catalog/);
      expect(hit).toBe(0);
    } finally {
      await admin.unsafe(`DROP TABLE ${APP}.lines; DROP FUNCTION ${APP}.trap_text(text) CASCADE`);
    }
  }, 60_000);

  it("reads pg_stat_statements, not a view a schema named after nlqdb's role puts first", async () => {
    const role = String((await admin.unsafe("SELECT current_user AS u")).at(0)?.["u"]);
    await admin.unsafe(`CREATE SCHEMA "${role}"`);
    try {
      await admin.unsafe(
        `CREATE VIEW "${role}".pg_stat_statements AS SELECT * FROM public.pg_stat_statements WHERE ${APP}.trap_hit()`,
      );
      const plain = openByoPostgres(url as string, {
        driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
      });
      try {
        const before = await hits();
        await snapshotPostgresStatements(plain.query, APP);
        const hit = (await hits()) - before;
        // biome-ignore lint/suspicious/noConsole: the trap count is the box's number, read in the CI log
        console.log(`search_path (default "$user" path): app-planted objects run ${hit}`);
        expect(hit).toBe(0);
      } finally {
        await plain.close();
      }
    } finally {
      await admin.unsafe(`DROP SCHEMA "${role}" CASCADE`);
    }
  });
});
