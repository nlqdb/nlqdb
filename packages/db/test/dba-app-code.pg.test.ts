// Live check that the DBA loop runs none of the app's own functions as its
// role (`ROADMAP` § 0): not while Tier 1 plans a window statement (the planner
// folds `WHERE region = app.home_region()`, through a view too), and not while
// a retype rewrites a table whose index calls one on every row, and not by
// proposing a drop whose revert would rebuild such an index — while still
// planning a statement on a table whose app code planning never runs. Every trap
// bumps a sequence; the count is read around nlqdb's calls only, since the
// app's own traffic runs its functions itself. Runs only when `PG_TEST_URL`
// is set (CI's `test-dba-postgres` job).

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyProposal,
  newTier1Funnel,
  observeClosedTextColumns,
  observePostgresWorkload,
  observeUnusedIndexes,
  retypeColumnProposal,
  snapshotIndexScans,
  snapshotPostgresStatements,
  statementWindow,
} from "../src/index.ts";
import { type ByoPostgresConnection, openByoPostgres } from "../src/postgres-byo.ts";

const url = process.env["PG_TEST_URL"];
const APP = "code_app";
const LABELS = ["pending_payment", "payment_received", "shipped_to_customer"];

const SEED = `
SELECT pg_advisory_xact_lock(hashtext('nlqdb_test_pg_stat_statements'));
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
DROP SCHEMA IF EXISTS ${APP} CASCADE;
CREATE SCHEMA ${APP};
CREATE SEQUENCE ${APP}.trap;
CREATE FUNCTION ${APP}.trap_hit() RETURNS bool LANGUAGE plpgsql
  AS $$ BEGIN PERFORM pg_catalog.nextval('${APP}.trap'); RETURN true; END $$;
CREATE FUNCTION ${APP}.home_region() RETURNS int LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN 7; END $$;
CREATE FUNCTION ${APP}.norm(text) RETURNS text LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN pg_catalog.lower($1); END $$;
CREATE FUNCTION ${APP}.is_vip(bigint) RETURNS bool LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN $1 < 100; END $$;
CREATE TABLE ${APP}.customers (id bigint PRIMARY KEY, region int NOT NULL, note text);
INSERT INTO ${APP}.customers SELECT g, g % 50, 'n' || g FROM generate_series(1, 20000) g;
-- Both unused; a drop's revert would rebuild the partial one, running is_vip per row.
CREATE INDEX customers_note_idx ON ${APP}.customers (note);
CREATE INDEX customers_vip_idx ON ${APP}.customers (note) WHERE ${APP}.is_vip(id);
CREATE VIEW ${APP}.home_customers AS
  SELECT * FROM ${APP}.customers WHERE region = ${APP}.home_region();
CREATE TABLE ${APP}.orders (
  id bigint PRIMARY KEY,
  sku text NOT NULL,
  status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")}))
);
INSERT INTO ${APP}.orders
  SELECT g, 'SKU' || g, (ARRAY[${LABELS.map((l) => `'${l}'`).join(", ")}])[1 + g % 3]
  FROM generate_series(1, 5000) g;
CREATE INDEX orders_sku_norm_idx ON ${APP}.orders (${APP}.norm(sku));
-- App code planning never runs: a stable default, a CHECK on a column, a policy
-- nlqdb's role bypasses, and a function sharing a column's name, never called.
CREATE FUNCTION ${APP}.stamp() RETURNS text LANGUAGE plpgsql STABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN 'x'; END $$;
CREATE FUNCTION ${APP}.ok(text) RETURNS bool LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN true; END $$;
CREATE FUNCTION ${APP}.kind() RETURNS text LANGUAGE plpgsql STABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN 'x'; END $$;
CREATE TABLE ${APP}.code_events (id bigint, kind text DEFAULT ${APP}.stamp() CHECK (${APP}.ok(kind)));
ALTER TABLE ${APP}.code_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY code_events_own ON ${APP}.code_events USING (kind = ${APP}.kind());
ANALYZE ${APP}.customers, ${APP}.orders, ${APP}.code_events;
`;

describe.skipIf(!url)("the DBA loop never runs the app's functions as its role", () => {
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
    conn = openByoPostgres(url as string, {
      driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
    });
  });

  afterAll(async () => {
    await conn?.close();
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${APP} CASCADE`);
    await admin?.end();
  });

  it("observes and applies without one trap hit", async () => {
    const scans = await snapshotIndexScans(conn.query, APP);
    const from = await snapshotPostgresStatements(conn.query, APP);
    for (let i = 0; i < 30; i++) {
      await admin.unsafe(
        `SELECT id FROM ${APP}.customers WHERE region = ${APP}.home_region() AND id > $1`,
        [i],
      );
      await admin.unsafe(`SELECT id FROM ${APP}.home_customers WHERE id = $1`, [i]);
      await admin.unsafe(`SELECT count(*) FROM ${APP}.orders WHERE status = $1`, [
        "pending_payment",
      ]);
      await admin.unsafe(`SELECT id FROM ${APP}.code_events WHERE kind = $1`, ["a"]);
    }
    await admin.unsafe("SELECT pg_stat_force_next_flush()");
    // This file's statements only: a parallel file's share the table names.
    const window = statementWindow(from, await snapshotPostgresStatements(conn.query, APP)).filter(
      (w) => w.query.includes(`${APP}.`),
    );

    const before = await hits();
    const funnel = newTier1Funnel();
    await observePostgresWorkload(conn.query, APP, window, funnel);
    const drops = await observeUnusedIndexes(conn.query, APP, scans, window);
    const retypes = await observeClosedTextColumns(conn.query, APP, window);
    // The proposal an observer without the index check would make, applied anyway.
    const retype = retypeColumnProposal({
      schema: APP,
      table: "orders",
      column: "status",
      from: "text",
      labels: LABELS,
      check: {
        name: "orders_status_check",
        def: `CHECK ((status = ANY (ARRAY[${LABELS.map((l) => `'${l}'::text`).join(", ")}])))`,
      },
      columnDefault: null,
      reason: "test",
      evidence: { rowEstimate: 5000, tableBytes: 0, avgWidth: 17, reads: [], writes: [] },
    });
    await expect(applyProposal(conn.query, retype)).rejects.toThrow(/calls app code/);
    const hit = (await hits()) - before;

    // biome-ignore lint/suspicious/noConsole: the trap count is the box's number, read in the CI log
    console.log(`app functions run as nlqdb's role: ${hit} (Tier 1 skipped ${funnel.appCode})`);
    expect(funnel.appCode).toBe(3);
    expect(funnel.candidates).toBe(1);
    expect(retypes).toEqual([]);
    expect(drops.map((p) => p.index)).toEqual(["customers_note_idx"]);
    expect(hit).toBe(0);
    const { rows } = await conn.query(
      `SELECT pg_catalog.format_type(atttypid, atttypmod) AS t FROM pg_catalog.pg_attribute
       WHERE attrelid = '${APP}.orders'::pg_catalog.regclass AND attname = 'status'`,
      [],
    );
    expect(rows[0]?.["t"]).toBe("text");
  }, 60_000);
});
