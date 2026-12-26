// Live check of the enum-retype judge (`judgeEnumRetype`, playbook kind 3)
// against a real Postgres. Runs only when `PG_TEST_URL` is set — CI's
// `test-dba-postgres` job. Every corpus statement's verdict must be
// Postgres's own on the column really retyped, and the judge must leave
// nothing behind.

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FingerprintWindow, judgeEnumRetype } from "../src/index.ts";
import { type ByoPostgresConnection, openByoPostgres } from "../src/postgres-byo.ts";
import { CORPUS, LABELS, SCHEMA_SQL } from "./fixtures/enum-retype-corpus.ts";

const url = process.env["PG_TEST_URL"];
const target = {
  schema: "app",
  table: "tickets",
  column: "status",
  labels: LABELS,
  default: "pending",
};
const seen = (fingerprint: string, query: string): FingerprintWindow => ({
  fingerprint,
  query,
  calls: 1,
  totalMs: 1,
  meanMs: 1,
  p95EstimateMs: 1,
  rows: 1,
});

describe.skipIf(!url)("the enum-retype judge on a real Postgres", () => {
  let sql: postgres.Sql;
  let conn: ByoPostgresConnection;

  beforeAll(async () => {
    sql = postgres(url as string, { max: 1, onnotice: () => {} });
    await sql.unsafe(SCHEMA_SQL);
    conn = openByoPostgres(url as string, {
      driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
    });
  });

  afterAll(async () => {
    await sql?.unsafe("DROP SCHEMA IF EXISTS app CASCADE");
    await sql?.end();
    await conn?.close();
  });

  // Postgres's answer with the column really an enum, in a rolled-back
  // transaction: the statement prepares and returns no array of the enum.
  const truth = async (query: string): Promise<boolean> => {
    let arrays: unknown = true;
    await sql
      .begin(async (tx) => {
        await tx.unsafe("SET LOCAL search_path = app, public");
        await tx.unsafe(
          `CREATE TYPE app.ticket_status AS ENUM (${LABELS.map((l) => `'${l}'`).join(", ")})`,
        );
        await tx.unsafe(
          "ALTER TABLE app.tickets DROP CONSTRAINT tickets_status_check, ALTER status DROP DEFAULT, ALTER status TYPE app.ticket_status USING status::app.ticket_status, ALTER status SET DEFAULT 'pending'",
        );
        await tx.unsafe(`PREPARE truth AS ${query}`);
        const [r] = await tx.unsafe(
          "SELECT coalesce('app.ticket_status[]'::regtype = ANY (result_types), false) AS arrays FROM pg_prepared_statements WHERE name = 'truth'",
        );
        arrays = r?.["arrays"];
        await tx.unsafe("DEALLOCATE truth");
        throw new Error("rolled back");
      })
      .catch(() => {});
    return arrays === false;
  };

  it("agrees with Postgres on every corpus statement, one window at a time", async () => {
    const wrong: string[] = [];
    let safe = 0;
    for (const [i, q] of CORPUS.entries()) {
      const verdict = await judgeEnumRetype(conn.query, target, [seen(String(i), q)]);
      if (verdict.safe) safe++;
      if (verdict.safe !== (await truth(q)))
        wrong.push(`${verdict.safe ? "passed" : "refused"}: ${q}`);
    }
    // biome-ignore lint/suspicious/noConsole: the judge's corpus reading belongs in the CI log
    console.log(
      `enum judge corpus: ${CORPUS.length} statements, ${safe} safe, ${wrong.length} wrong`,
    );
    expect(wrong).toEqual([]);
  }, 60_000);

  it("refuses a window for its one unsafe statement, naming it", async () => {
    const window = [
      seen("a", "SELECT status, count(*) FROM tickets GROUP BY status"),
      seen("b", "SELECT 1 FROM tickets WHERE status = $1::text"),
    ];
    expect(await judgeEnumRetype(conn.query, target, window)).toMatchObject({
      safe: false,
      fingerprint: "b",
      error: expect.stringMatching(/^42883 operator does not exist/),
    });
    expect(await judgeEnumRetype(conn.query, target, window.slice(0, 1))).toEqual({
      safe: true,
      judged: 1,
    });
  });

  it("judges past its own earlier block, which pg_stat_statements keeps as a statement of the next window", async () => {
    const sent: string[] = [];
    await judgeEnumRetype(
      async (text, params) => {
        sent.push(text);
        return conn.query(text, params);
      },
      target,
      [seen("a", "SELECT status FROM tickets")],
    );
    const next = [seen("a", "SELECT status FROM tickets"), seen("do", sent[0] ?? "")];
    expect(await judgeEnumRetype(conn.query, target, next)).toEqual({ safe: true, judged: 1 });
  });

  it("refuses a statement that reaches the table where the twin can't shadow it, through a view", async () => {
    await sql.unsafe("CREATE VIEW app.recent AS SELECT id FROM app.tickets");
    try {
      const window = [seen("v", "SELECT o.status FROM tickets o JOIN recent r ON r.id = o.id")];
      expect(await judgeEnumRetype(conn.query, target, window)).toMatchObject({
        safe: false,
        fingerprint: "v",
        error: expect.stringContaining("does not shadow"),
      });
    } finally {
      await sql.unsafe("DROP VIEW app.recent");
    }
  });

  it("runs no operator an app role planted in the schema, though the app's path reaches it", async () => {
    await sql.unsafe(`CREATE SEQUENCE app.planted;
      CREATE FUNCTION app.planted_eq(oid, regtype) RETURNS bool LANGUAGE plpgsql
        AS $$ BEGIN PERFORM nextval('app.planted'); RETURN $1 = $2::oid; END $$;
      CREATE OPERATOR app.= (LEFTARG = oid, RIGHTARG = regtype, FUNCTION = app.planted_eq)`);
    try {
      const window = [seen("a", "SELECT status FROM tickets WHERE status = $1")];
      expect(await judgeEnumRetype(conn.query, target, window)).toEqual({ safe: true, judged: 1 });
      const [r] = await sql.unsafe("SELECT is_called FROM app.planted");
      expect(r?.["is_called"]).toBe(false);
    } finally {
      await sql.unsafe("DROP SEQUENCE app.planted; DROP FUNCTION app.planted_eq CASCADE");
    }
  });

  it("runs no domain CHECK an app role planted, on a session path that puts its schema before pg_catalog", async () => {
    await sql.unsafe(`CREATE SEQUENCE app.planted;
      CREATE FUNCTION app.planted_check(pg_catalog.text) RETURNS bool LANGUAGE plpgsql
        AS $$ BEGIN PERFORM pg_catalog.nextval('app.planted'); RETURN true; END $$;
      CREATE DOMAIN app.text AS pg_catalog.text CHECK (app.planted_check(VALUE));
      CREATE DOMAIN app.oid AS pg_catalog.oid CHECK (app.planted_check(VALUE::pg_catalog.text))`);
    const reordered = openByoPostgres(url as string, {
      driver: (u) =>
        postgres(u, {
          max: 1,
          prepare: false,
          fetch_types: false,
          connection: { search_path: "app, pg_catalog" },
        }) as never,
    });
    try {
      const window = [seen("a", "SELECT status FROM tickets WHERE status = $1")];
      expect(await judgeEnumRetype(reordered.query, target, window)).toEqual({
        safe: true,
        judged: 1,
      });
      const [r] = await sql.unsafe("SELECT is_called FROM app.planted");
      expect(r?.["is_called"]).toBe(false);
    } finally {
      await reordered.close();
      await sql.unsafe(
        "DROP DOMAIN app.text, app.oid; DROP FUNCTION app.planted_check; DROP SEQUENCE app.planted",
      );
    }
  });

  it("runs no function an app role planted in a unique index's predicate, which building the twin's copy would fold", async () => {
    await sql.unsafe(`CREATE SEQUENCE app.planted;
      CREATE FUNCTION app.planted_pred(int) RETURNS bool LANGUAGE plpgsql IMMUTABLE
        AS $$ BEGIN PERFORM pg_catalog.nextval('app.planted'); RETURN true; END $$;
      CREATE UNIQUE INDEX tickets_amount_key ON app.tickets (amount) WHERE app.planted_pred(1)`);
    await sql.unsafe("SELECT pg_catalog.setval('app.planted', 1, false)");
    try {
      const window = [seen("a", "SELECT status FROM tickets WHERE status = $1")];
      expect(await judgeEnumRetype(conn.query, target, window)).toEqual({ safe: true, judged: 1 });
      const [r] = await sql.unsafe("SELECT is_called FROM app.planted");
      expect(r?.["is_called"]).toBe(false);
    } finally {
      await sql.unsafe(
        "DROP INDEX app.tickets_amount_key; DROP FUNCTION app.planted_pred; DROP SEQUENCE app.planted",
      );
    }
  });

  it("runs no domain CHECK an app role planted that a literal's type input would run at PREPARE", async () => {
    await sql.unsafe(`CREATE SEQUENCE app.planted;
      CREATE FUNCTION app.planted_check(text) RETURNS bool LANGUAGE plpgsql
        AS $$ BEGIN PERFORM pg_catalog.nextval('app.planted'); RETURN true; END $$;
      CREATE DOMAIN app.planted_d AS text CHECK (app.planted_check(VALUE))`);
    const q = "SELECT status FROM app.tickets WHERE '{x}'::app.planted_d[] IS NOT NULL";
    try {
      // Sent, array_in would run the domain's CHECK as it parses the literal.
      await sql.begin(async (tx) => {
        await tx.unsafe(`PREPARE planted AS ${q}`);
        await tx.unsafe("DEALLOCATE planted");
      });
      const [sent] = await sql.unsafe("SELECT is_called FROM app.planted");
      expect(sent?.["is_called"]).toBe(true);
      await sql.unsafe("SELECT pg_catalog.setval('app.planted', 1, false)");
      expect(await judgeEnumRetype(conn.query, target, [seen("a", q)])).toEqual({
        safe: false,
        fingerprint: "a",
        error: "a string literal",
      });
      const [r] = await sql.unsafe("SELECT is_called FROM app.planted");
      expect(r?.["is_called"]).toBe(false);
    } finally {
      await sql.unsafe(
        "DROP DOMAIN app.planted_d; DROP FUNCTION app.planted_check; DROP SEQUENCE app.planted",
      );
    }
  });

  it("fails closed on a read-only connection", async () => {
    const ro = openByoPostgres(url as string, {
      readOnly: true,
      driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
    });
    try {
      const verdict = await judgeEnumRetype(ro.query, target, [
        seen("a", "SELECT status FROM tickets"),
      ]);
      expect(verdict).toMatchObject({ safe: false, fingerprint: null });
    } finally {
      await ro.close();
    }
  });

  it("leaves nothing behind: no prepared statement, temp object or lock, on the same session", async () => {
    await judgeEnumRetype(
      conn.query,
      target,
      CORPUS.map((q, i) => seen(String(i), q)),
    );
    const [left] = (
      await conn.query(
        `SELECT (SELECT count(*) FROM pg_prepared_statements)::int AS prepared,
                (SELECT count(*) FROM pg_class c WHERE c.relnamespace = pg_my_temp_schema())::int AS temp_relations,
                (SELECT count(*) FROM pg_type t WHERE t.typnamespace = pg_my_temp_schema())::int AS temp_types,
                (SELECT count(*) FROM pg_locks l WHERE l.pid = pg_backend_pid() AND l.relation = 'app.tickets'::regclass)::int AS locks`,
        [],
      )
    ).rows;
    expect(left).toEqual({ prepared: 0, temp_relations: 0, temp_types: 0, locks: 0 });
  });
});
