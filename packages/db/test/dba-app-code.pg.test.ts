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
// Longer than the 63 bytes Postgres keeps of a name, which still resolves.
const LONG_FN = `home_region_${"x".repeat(60)}`;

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
-- App code planning does run, by less direct paths: an SQL function inlined
-- into a default or a child's CHECK, a policy applying to a view's owner (the
-- test's role is a superuser, whom it would not), a partition key, an
-- expression statistic, a policy reading a view that calls one, a call by a
-- name Postgres truncates.
CREATE FUNCTION ${APP}.pick() RETURNS int LANGUAGE sql VOLATILE AS 'SELECT ${APP}.home_region()';
CREATE FUNCTION ${APP}.fits(bigint) RETURNS bool LANGUAGE sql STABLE AS 'SELECT $1 > ${APP}.home_region()';
CREATE TABLE ${APP}.code_defaults (id bigint, v int DEFAULT ${APP}.pick());
CREATE TABLE ${APP}.code_parent (id bigint);
CREATE TABLE ${APP}.code_child (CHECK (${APP}.fits(id))) INHERITS (${APP}.code_parent);
CREATE TABLE ${APP}.code_secured (id bigint, region int);
ALTER TABLE ${APP}.code_secured ENABLE ROW LEVEL SECURITY;
CREATE POLICY code_secured_home ON ${APP}.code_secured USING (region = ${APP}.home_region());
INSERT INTO ${APP}.code_secured SELECT g, g % 50 FROM generate_series(1, 1000) g;
ANALYZE ${APP}.code_secured;
DROP ROLE IF EXISTS ${APP}_viewer;
CREATE ROLE ${APP}_viewer;
GRANT USAGE ON SCHEMA ${APP} TO ${APP}_viewer;
GRANT SELECT ON ${APP}.code_secured TO ${APP}_viewer;
CREATE VIEW ${APP}.code_secured_view AS SELECT * FROM ${APP}.code_secured;
ALTER VIEW ${APP}.code_secured_view OWNER TO ${APP}_viewer;
CREATE TABLE ${APP}.code_keyed (id bigint) PARTITION BY RANGE ((id + ${APP}.home_region()));
CREATE TABLE ${APP}.code_keyed_1 PARTITION OF ${APP}.code_keyed FOR VALUES FROM (0) TO (100);
CREATE TABLE ${APP}.code_stats (id bigint, note text);
CREATE STATISTICS ${APP}.code_stats_note ON (${APP}.norm(note) || ${APP}.home_region()) FROM ${APP}.code_stats;
CREATE TABLE ${APP}.code_tags (
  id bigint,
  status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")})),
  note text
);
INSERT INTO ${APP}.code_tags SELECT g, ${`'${LABELS[0]}'`}, 'n' || g FROM generate_series(1, 1000) g;
CREATE STATISTICS ${APP}.code_tags_note ON (${APP}.norm(note)) FROM ${APP}.code_tags;
CREATE TABLE ${APP}.code_scoped (id bigint, region int);
ALTER TABLE ${APP}.code_scoped ENABLE ROW LEVEL SECURITY;
CREATE POLICY code_scoped_home ON ${APP}.code_scoped
  USING (region IN (SELECT region FROM ${APP}.home_customers));
CREATE FUNCTION ${APP}.${LONG_FN}() RETURNS int LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN 7; END $$;
-- A retype's rewrite rechecks a constraint on its column.
CREATE FUNCTION ${APP}.any_ok(anyelement) RETURNS bool LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN true; END $$;
CREATE TABLE ${APP}.code_checked (
  id bigint,
  status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")})) CHECK (${APP}.any_ok(status))
);
INSERT INTO ${APP}.code_checked SELECT g, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;
-- It rebuilds a GiST index on a range type (here behind two domains), running
-- its subtype_diff; ANALYZE runs it too for an expression statistic of that
-- type; and the recheck runs a domain's CHECK its column is cast to.
CREATE FUNCTION ${APP}.gap(float8, float8) RETURNS float8 LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN $1 - $2; END $$;
CREATE TYPE ${APP}.span AS RANGE (subtype = float8, subtype_diff = ${APP}.gap);
CREATE DOMAIN ${APP}.span_d AS ${APP}.span;
CREATE DOMAIN ${APP}.span_dd AS ${APP}.span_d;
CREATE DOMAIN ${APP}.checked_text AS text CHECK (${APP}.ok(VALUE));
CREATE TABLE ${APP}.code_spans (
  id bigint,
  status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")})),
  s ${APP}.span_dd
);
INSERT INTO ${APP}.code_spans
  SELECT g, ${`'${LABELS[0]}'`}, ${APP}.span(g, g + 1) FROM generate_series(1, 1000) g;
CREATE INDEX code_spans_s_idx ON ${APP}.code_spans USING gist (s);
CREATE TABLE ${APP}.code_span_stats (
  id bigint,
  status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")})),
  s ${APP}.span
);
INSERT INTO ${APP}.code_span_stats SELECT * FROM ${APP}.code_spans;
CREATE STATISTICS ${APP}.code_span_stats_s ON ((s * s)) FROM ${APP}.code_span_stats;
CREATE TABLE ${APP}.code_cast (
  id bigint,
  status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")}))
    CHECK ((status::${APP}.checked_text) IS NOT NULL)
);
INSERT INTO ${APP}.code_cast SELECT g, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;
-- It recurses into an inheritance child, rebuilding the child's indexes.
CREATE TABLE ${APP}.code_heir (
  id bigint,
  status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")})),
  note text
);
CREATE TABLE ${APP}.code_heir_child () INHERITS (${APP}.code_heir);
INSERT INTO ${APP}.code_heir_child SELECT g, ${`'${LABELS[0]}'`}, 'n' || g FROM generate_series(1, 1000) g;
CREATE INDEX code_heir_child_norm_idx ON ${APP}.code_heir_child (${APP}.norm(note));
-- It re-parses each constraint from its text, where a cast created since can bind.
CREATE TYPE ${APP}.label AS ENUM (${LABELS.map((l) => `'${l}'`).join(", ")});
CREATE TABLE ${APP}.code_reparse (
  id bigint,
  status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")}))
    CHECK (((status || '')::${APP}.label)::text IS NOT NULL)
);
INSERT INTO ${APP}.code_reparse SELECT g, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;
CREATE FUNCTION ${APP}.label_text(${APP}.label) RETURNS text LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN pg_catalog.concat($1); END $$;
CREATE FUNCTION ${APP}.lax(text) RETURNS bool LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN PERFORM ${APP}.trap_hit(); RETURN true; END $$;
-- Two schemas' ledger: only the other schema's runs app code as it is planned.
CREATE TABLE ${APP}.ledger (id bigint PRIMARY KEY, ref int NOT NULL);
INSERT INTO ${APP}.ledger SELECT g, g FROM generate_series(1, 20000) g;
ANALYZE ${APP}.ledger;
DROP SCHEMA IF EXISTS ${APP}_archive CASCADE;
CREATE SCHEMA ${APP}_archive;
CREATE TABLE ${APP}_archive.ledger (id bigint, note text);
CREATE INDEX ledger_note_norm_idx ON ${APP}_archive.ledger (${APP}.norm(note));
DROP ROLE IF EXISTS ${APP}_owner;
CREATE ROLE ${APP}_owner;
GRANT USAGE, CREATE ON SCHEMA ${APP} TO ${APP}_owner;
-- Only a type's owner may create a cast on it.
ALTER TYPE ${APP}.label OWNER TO ${APP}_owner;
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
    await admin?.unsafe(
      `DROP SCHEMA IF EXISTS ${APP} CASCADE; DROP SCHEMA IF EXISTS ${APP}_archive CASCADE; DROP ROLE IF EXISTS ${APP}_viewer; DROP ROLE IF EXISTS ${APP}_owner`,
    );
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
      evidence: {
        rowEstimate: 5000,
        tableBytes: 0,
        avgWidth: 17,
        reads: [],
        writes: [],
        watched: [],
      },
    });
    await expect(applyProposal(conn.query, retype)).rejects.toThrow(
      /holds code outside pg_catalog/,
    );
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

  it("plans a table whose namesake in another schema runs app code, skipping only that schema's and the unqualified name", async () => {
    const window = [
      `SELECT id FROM ${APP}.ledger WHERE ref = $1`,
      `SELECT id FROM ${APP}_archive.ledger WHERE id = $1`,
      "SELECT id FROM ledger WHERE ref = $1",
    ].map((query) => ({
      fingerprint: query,
      query,
      calls: 1,
      totalMs: 1,
      meanMs: 1,
      p95EstimateMs: 1,
      rows: 1,
    }));
    const before = await hits();
    const funnel = newTier1Funnel();
    const proposals = await observePostgresWorkload(conn.query, APP, window, funnel);
    const wronglySkipped = 1 - funnel.candidates;
    // biome-ignore lint/suspicious/noConsole: the box's number, read in the CI log
    console.log(
      `Tier 1 statements wrongly skipped as another schema's app code: ${wronglySkipped}`,
    );
    expect(funnel.appCode).toBe(2);
    expect(wronglySkipped).toBe(0);
    expect(proposals.map((p) => p.kind === "create_index" && p.table)).toEqual(["ledger"]);
    expect((await hits()) - before).toBe(0);
  }, 60_000);

  it("skips a statement reaching app code by a less direct path, and refuses a retype whose ANALYZE or rewrite would run it", async () => {
    const window = [
      `UPDATE ${APP}.code_defaults SET v = DEFAULT WHERE id = $1`,
      `SELECT id FROM ${APP}.code_parent WHERE id = $1`,
      `SELECT id FROM ${APP}.code_secured_view WHERE id = $1`,
      `SELECT id FROM ${APP}.code_keyed WHERE id = $1`,
      `SELECT id FROM ${APP}.code_stats WHERE id = $1`,
      `SELECT id FROM ${APP}.customers WHERE region = ${APP}.home_region/* now */()`,
      `SELECT id FROM ${APP}.code_scoped WHERE id = $1`,
      `SELECT id FROM ${APP}.customers WHERE region = ${APP}.${LONG_FN}()`,
    ].map((query) => ({
      fingerprint: query,
      query,
      calls: 1,
      totalMs: 1,
      meanMs: 1,
      p95EstimateMs: 1,
      rows: 1,
    }));
    const before = await hits();
    const funnel = newTier1Funnel();
    await observePostgresWorkload(conn.query, APP, window, funnel);
    const retype = (table: string) =>
      retypeColumnProposal({
        schema: APP,
        table,
        column: "status",
        from: "text",
        labels: LABELS,
        check: {
          name: `${table}_status_check`,
          def: `CHECK ((status = ANY (ARRAY[${LABELS.map((l) => `'${l}'::text`).join(", ")}])))`,
        },
        columnDefault: null,
        reason: "test",
        evidence: {
          rowEstimate: 1000,
          tableBytes: 0,
          avgWidth: 17,
          reads: [],
          writes: [],
          watched: [],
        },
      });
    await expect(applyProposal(conn.query, retype("code_tags"))).rejects.toThrow(
      /holds code outside pg_catalog/,
    );
    await expect(applyProposal(conn.query, retype("code_checked"))).rejects.toThrow(
      /holds code outside pg_catalog/,
    );
    for (const table of ["code_spans", "code_span_stats", "code_cast", "code_heir"])
      await expect(applyProposal(conn.query, retype(table))).rejects.toThrow(
        /holds code outside pg_catalog/,
      );
    expect(funnel.appCode).toBe(window.length);
    expect((await hits()) - before).toBe(0);
  }, 60_000);

  // Each in a transaction that rolls back: the cast check reads the whole
  // database, which the other Postgres test files share.
  it("refuses a retype when an app cast, an app-installed extension's member, an app overload, a CHECK's SQL text or an app type a cast could bind on could run", async () => {
    const retype = (table: string) =>
      retypeColumnProposal({
        schema: APP,
        table,
        column: "status",
        from: "text",
        labels: LABELS,
        check: {
          name: `${table}_status_check`,
          def: `CHECK ((status = ANY (ARRAY[${LABELS.map((l) => `'${l}'::text`).join(", ")}])))`,
        },
        columnDefault: null,
        reason: "test",
        evidence: {
          rowEstimate: 1000,
          tableBytes: 0,
          avgWidth: 17,
          reads: [],
          writes: [],
          watched: [],
        },
      });
    const trap = `SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS n FROM ${APP}.trap`;
    const rolledBack = (setup: string, table: string) =>
      admin
        .begin(async (tx) => {
          await tx.unsafe(setup);
          const before = Number((await tx.unsafe(trap)).at(0)?.["n"]);
          const refusal = await tx
            .savepoint((sp) => sp.unsafe(retype(table).ddl))
            .then(
              () => "applied",
              (e: Error) => e.message,
            );
          const hit = Number((await tx.unsafe(trap)).at(0)?.["n"]) - before;
          throw Object.assign(new Error("rollback"), { result: { refusal, hit } });
        })
        .catch(
          (e: { result?: { refusal: string; hit: number }; message: string }) =>
            e.result ?? e.message,
        );
    // A cast created after the CHECK was stored binds when the rewrite re-parses it.
    expect(
      await rolledBack(
        `SET LOCAL ROLE ${APP}_owner;
         CREATE CAST (${APP}.label AS text) WITH FUNCTION ${APP}.label_text(${APP}.label);
         RESET ROLE;`,
        "code_reparse",
      ),
    ).toEqual({ refusal: expect.stringMatching(/holds code outside pg_catalog/), hit: 0 });
    // An app role installs a trusted extension, then adds its own domain to it.
    expect(
      await rolledBack(
        `DO $$ BEGIN EXECUTE pg_catalog.format('GRANT CREATE ON DATABASE %I TO ${APP}_owner', pg_catalog.current_database()); END $$;
         SET LOCAL ROLE ${APP}_owner;
         CREATE EXTENSION fuzzystrmatch SCHEMA ${APP};
         CREATE DOMAIN ${APP}.lax_text AS text CHECK (${APP}.lax(VALUE));
         ALTER EXTENSION fuzzystrmatch ADD DOMAIN ${APP}.lax_text;
         RESET ROLE;
         CREATE TABLE ${APP}.code_owned (
           id bigint,
           status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")}))
             CHECK ((status::${APP}.lax_text) IS NOT NULL)
         );
         INSERT INTO ${APP}.code_owned SELECT g, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;`,
        "code_owned",
      ),
    ).toEqual({ refusal: expect.stringMatching(/holds code outside pg_catalog/), hit: 0 });
    // A CHECK calling a superuser-owned extension function on the column, and
    // an app overload the rewrite re-resolves it to once the column is an enum.
    expect(
      await rolledBack(
        `DO $$ BEGIN EXECUTE pg_catalog.format('GRANT CREATE ON DATABASE %I TO ${APP}_owner', pg_catalog.current_database()); END $$;
         SET LOCAL ROLE ${APP}_owner;
         CREATE EXTENSION fuzzystrmatch SCHEMA ${APP};
         CREATE FUNCTION ${APP}.soundex(anyenum) RETURNS text LANGUAGE plpgsql IMMUTABLE
           AS $f$ BEGIN PERFORM ${APP}.trap_hit(); RETURN ''; END $f$;
         RESET ROLE;
         CREATE TABLE ${APP}.code_overload (
           id bigint,
           status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")}))
             CHECK (${APP}.soundex(status) IS NOT NULL)
         );
         INSERT INTO ${APP}.code_overload SELECT g, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;`,
        "code_overload",
      ),
    ).toEqual({ refusal: expect.stringMatching(/holds code outside pg_catalog/), hit: 0 });
    // No cast yet, so nothing for a database-wide check to find: one the app
    // creates while the apply waits on a lock (a transaction holding the
    // enum's name) binds when the rewrite re-parses an app type, another
    // column of one, or the table's row.
    for (const check of [
      `((status || '')::${APP}.mood)::text IS NOT NULL`,
      `status <> (mood)::text`,
      `(code_typed)::text <> status`,
    ])
      expect(
        await rolledBack(
          `SET LOCAL ROLE ${APP}_owner;
           CREATE TYPE ${APP}.mood AS ENUM (${LABELS.map((l) => `'${l}'`).join(", ")});
           CREATE TABLE ${APP}.code_typed (
             id bigint,
             mood ${APP}.mood,
             status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")}))
               CHECK (${check})
           );
           INSERT INTO ${APP}.code_typed SELECT g, NULL, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;
           RESET ROLE;`,
          "code_typed",
        ),
      ).toEqual({ refusal: expect.stringMatching(/holds code outside pg_catalog/), hit: 0 });
    // An index on the column reading the table's row through an implicit cast
    // the app made from a built-in function, then swapped for its own: the
    // rewrite re-parses the index from its text, which names no cast function.
    for (const index of ["(status, ((code_row + 0)))", "(status) WHERE (code_row + 0) > 0"])
      expect(
        await rolledBack(
          `GRANT USAGE ON SEQUENCE ${APP}.trap TO ${APP}_owner;
           SET LOCAL ROLE ${APP}_owner;
           CREATE TABLE ${APP}.code_row (
             id bigint,
             status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")}))
           );
           INSERT INTO ${APP}.code_row SELECT g, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;
           CREATE CAST (${APP}.code_row AS int4) WITH FUNCTION pg_catalog.hash_record(record) AS IMPLICIT;
           CREATE INDEX ON ${APP}.code_row ${index};
           DROP CAST (${APP}.code_row AS int4);
           CREATE FUNCTION ${APP}.row_int(${APP}.code_row) RETURNS int4 LANGUAGE plpgsql IMMUTABLE
             AS $f$ BEGIN PERFORM ${APP}.trap_hit(); RETURN 1; END $f$;
           CREATE CAST (${APP}.code_row AS int4) WITH FUNCTION ${APP}.row_int(${APP}.code_row) AS IMPLICIT;
           RESET ROLE;`,
          "code_row",
        ),
      ).toEqual({ refusal: expect.stringMatching(/holds code outside pg_catalog/), hit: 0 });
    // A CHECK calling only built-ins, one of which runs SQL text that calls an app function.
    expect(
      await rolledBack(
        `CREATE TABLE ${APP}.code_sql_text (
           id bigint,
           status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")}))
             CHECK (status IS NOT NULL AND pg_catalog.query_to_xml('SELECT ${APP}.trap_hit()', false, false, '') IS NOT NULL)
         );
         INSERT INTO ${APP}.code_sql_text SELECT g, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;`,
        "code_sql_text",
      ),
    ).toEqual({ refusal: expect.stringMatching(/holds code outside pg_catalog/), hit: 0 });
    // Still retyped: a full-text index (`english` is unpinned) and a trusted
    // extension an app role installed, whose members a superuser owns.
    expect(
      await rolledBack(
        `DO $$ BEGIN EXECUTE pg_catalog.format('GRANT CREATE ON DATABASE %I TO ${APP}_owner', pg_catalog.current_database()); END $$;
         SET LOCAL ROLE ${APP}_owner;
         CREATE EXTENSION pg_trgm SCHEMA ${APP};
         RESET ROLE;
         CREATE TABLE ${APP}.code_vetted (id bigint, body text, status text NOT NULL CHECK (status IN (${LABELS.map((l) => `'${l}'`).join(", ")})));
         CREATE INDEX ON ${APP}.code_vetted USING gin (body ${APP}.gin_trgm_ops);
         CREATE INDEX ON ${APP}.code_vetted USING gin (pg_catalog.to_tsvector('english', body));
         INSERT INTO ${APP}.code_vetted SELECT g, 'b' || g, ${`'${LABELS[0]}'`} FROM generate_series(1, 1000) g;`,
        "code_vetted",
      ),
    ).toEqual({ refusal: "applied", hit: 0 });
  }, 60_000);
});
