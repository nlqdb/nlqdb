import { describe, expect, it } from "vitest";
import {
  checkLabels,
  ENUM_JUDGE,
  type FingerprintWindow,
  judgeEnumRetype,
  judgeRetyped,
  MAX_TABLE_BYTES,
  MIN_AVG_WIDTH,
  observeClosedTextColumns,
} from "../src/index.ts";
import type { PostgresQueryFn } from "../src/postgres.ts";

const seen = (fingerprint: string, sql: string): FingerprintWindow => ({
  fingerprint,
  query: sql,
  calls: 10,
  totalMs: 10,
  meanMs: 1,
  p95EstimateMs: 2,
  rows: 10,
});

describe("checkLabels", () => {
  it("reads the set from a text or a varchar column's IN check, quotes unescaped", () => {
    expect(
      checkLabels("CHECK ((status = ANY (ARRAY['open'::text, 'it''s'::text])))", "status"),
    ).toEqual(["open", "it's"]);
    expect(
      checkLabels(
        "CHECK (((kind)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[])))",
        "kind",
      ),
    ).toEqual(["a", "b"]);
    expect(checkLabels(`CHECK (("Kind" = ANY (ARRAY['a'::text])))`, `"Kind"`)).toEqual(["a"]);
  });

  it("refuses any other check: another column, a range, a call, an empty, too-long or backslashed label", () => {
    const def = "CHECK ((status = ANY (ARRAY['open'::text])))";
    expect(checkLabels(def, "state")).toBeNull();
    expect(checkLabels("CHECK ((length(status) < 10))", "status")).toBeNull();
    expect(checkLabels("CHECK ((lower(status) = ANY (ARRAY['a'::text])))", "status")).toBeNull();
    expect(
      checkLabels("CHECK ((status = ANY (ARRAY['a'::text, upper('b'::text)])))", "status"),
    ).toBeNull();
    expect(checkLabels("CHECK ((status = ANY (ARRAY[''::text])))", "status")).toBeNull();
    expect(
      checkLabels(String.raw`CHECK ((status = ANY (ARRAY['a\b'::text])))`, "status"),
    ).toBeNull();
    expect(
      checkLabels(`CHECK ((status = ANY (ARRAY['${"x".repeat(64)}'::text])))`, "status"),
    ).toBeNull();
  });
});

describe("judgeEnumRetype", () => {
  const target = {
    schema: "app",
    table: "orders",
    column: "status",
    labels: ["a", "b"],
    default: "a",
  };
  // Records the judge's one statement and answers with `error`, as Postgres
  // raises the verdict that ends the block.
  const judge = (error: Error) => {
    const sent: string[] = [];
    const query: PostgresQueryFn = async (sql) => {
      sent.push(sql);
      throw error;
    };
    return { sent, query };
  };

  it("sends one DO block carrying the statements naming the table as data, maintenance and DDL left out", async () => {
    const { sent, query } = judge(new Error(`${ENUM_JUDGE} {"safe":true,"judged":2}`));
    const window = [
      seen("1", 'SELECT status FROM "app"."orders" WHERE status = $1'),
      seen("2", "UPDATE orders SET status = $1 WHERE \"x$y;z\" = $2 /* it's $$; */ -- ';"),
      seen("3", "SELECT 1 FROM users"),
      seen("4", "VACUUM ANALYZE app.orders"),
      seen("5", "CREATE INDEX ON app.orders (id)"),
      seen("6", "DO $j$ BEGIN PERFORM 1 FROM orders; END $j$"),
    ];
    expect(await judgeEnumRetype(query, target, window)).toEqual({ safe: true, judged: 2 });
    expect(sent).toHaveLength(1);
    const block = sent[0] ?? "";
    expect(block).toMatch(/^DO \$nlqdb_\w+_do\$/);
    const [, tag] = /:= \$(nlqdb_\w+)\$/.exec(block) ?? [];
    const payload = JSON.parse(block.split(`$${tag}$`)[1] ?? "");
    expect(payload).toMatchObject({ ...target });
    // Qualified spellings reach the temp twin; the rest are left as they are.
    expect(payload.statements).toEqual([
      { fingerprint: "1", twin: 'SELECT status FROM pg_temp."orders" WHERE status = $1' },
      { fingerprint: "2", twin: window[1]?.query },
    ]);
  });

  it("refuses a text chaining a second statement unsent, since EXECUTE would run it", async () => {
    const { sent, query } = judge(new Error(`${ENUM_JUDGE} {"safe":true,"judged":1}`));
    const window = [
      seen("1", "SELECT status FROM orders;"),
      seen("2", "SELECT status FROM orders; DROP TABLE orders"),
    ];
    expect(await judgeEnumRetype(query, target, window)).toEqual({
      safe: false,
      fingerprint: "2",
      error: "more than one statement",
    });
    expect(await judgeEnumRetype(query, target, [seen("3", 'SELECT "status FROM orders')])).toEqual(
      {
        safe: false,
        fingerprint: "3",
        error: "an unclosed quoted name",
      },
    );
    expect(sent).toHaveLength(0);
  });

  it("refuses a text holding a string literal unsent, since PREPARE runs a type's input on it", async () => {
    for (const q of [
      "SELECT status FROM orders WHERE tags = '{x}'",
      "SELECT status FROM orders WHERE tags = $$x$$",
      "SELECT status FROM orders WHERE \"a/*b\" = 'x' -- */",
      "SELECT status FROM orders /* /* */ */ 'x'",
      "SELECT status FROM orders WHERE note = E'x'",
    ]) {
      const { sent, query } = judge(new Error(`${ENUM_JUDGE} {"safe":true,"judged":1}`));
      expect(await judgeEnumRetype(query, target, [seen("1", q)])).toEqual({
        safe: false,
        fingerprint: "1",
        error: "a string literal",
      });
      expect(sent).toHaveLength(0);
    }
  });

  it("returns Postgres's refusal, and fails closed on any other error", async () => {
    const refused = `${ENUM_JUDGE} {"safe":false,"fingerprint":"1","error":"42883 operator does not exist"}`;
    expect(await judgeEnumRetype(judge(new Error(refused)).query, target, [])).toEqual({
      safe: false,
      fingerprint: "1",
      error: "42883 operator does not exist",
    });
    const readOnly = new Error("cannot execute CREATE TYPE in a read-only transaction");
    expect(await judgeEnumRetype(judge(readOnly).query, target, [])).toEqual({
      safe: false,
      fingerprint: null,
      error: readOnly.message,
    });
  });
});

describe("observeClosedTextColumns", () => {
  const candidate = {
    table_name: "orders",
    column_name: "status",
    column_ident: "status",
    column_type: "text",
    check_name: "orders_status_check",
    check_def:
      "CHECK ((status = ANY (ARRAY['shipped'::text, 'awaiting_payment'::text, 'cancelled'::text])))",
    default_expr: "'awaiting_payment'::text",
    avg_width: 12,
    row_estimate: 100_000,
    table_bytes: 8_000_000,
  };
  // The catalog read answers these candidates; the collation sort answers the
  // labels sorted (as the database's default collation would).
  // The judge refuses any window holding a LIKE on the column.
  const db = (...rows: Record<string, unknown>[]) => {
    const params: unknown[][] = [];
    const query: PostgresQueryFn = async (sql, p) => {
      if (sql.startsWith("DO ")) {
        const safe = !sql.includes("LIKE");
        throw new Error(
          `${ENUM_JUDGE} ${JSON.stringify(safe ? { safe, judged: 1 } : { safe, fingerprint: "l", error: "42883" })}`,
        );
      }
      params.push(p);
      if (sql.includes("json_array_elements_text")) {
        const sorted = (JSON.parse(String(p[0])) as string[]).sort().map((l) => ({ l }));
        return { rows: sorted, rowCount: sorted.length };
      }
      return { rows, rowCount: rows.length };
    };
    return { params, query };
  };
  const window = [
    seen("r", "SELECT status, count(*) FROM app.orders GROUP BY status"),
    seen("w", "UPDATE app.orders SET status = $1 WHERE id = $2"),
  ];

  it("proposes the enum in collation order, judged on its table's reads and writes, the text kept for verify", async () => {
    const { params, query } = db(candidate);
    const [p, ...rest] = await observeClosedTextColumns(query, "app", window);
    expect(params[0]).toEqual(["app", MIN_AVG_WIDTH, MAX_TABLE_BYTES]);
    expect(rest).toEqual([]);
    expect(p).toMatchObject({
      kind: "retype_column",
      table: "orders",
      column: "status",
      from: "text",
      labels: ["awaiting_payment", "cancelled", "shipped"],
      evidence: { avgWidth: 12, rowEstimate: 100_000 },
    });
    expect(p?.evidence.reads).toMatchObject([{ fingerprint: "r", query: window[0]?.query }]);
    expect(p?.evidence.writes).toMatchObject([{ fingerprint: "w", query: window[1]?.query }]);
    expect(p?.ddl).toContain(`SET DEFAULT 'awaiting_payment'::"app"."${p?.to}"`);
    expect(p?.reason).toMatch(/^orders\.status holds one of the 3 values .* sheds about 781 kB/);
  });

  it("proposes nothing for a default outside the set, an unread table, or an unsafe use", async () => {
    const outside = db({ ...candidate, default_expr: "'lost'::text" });
    expect(await observeClosedTextColumns(outside.query, "app", window)).toEqual([]);
    const unread = db(candidate);
    expect(
      await observeClosedTextColumns(unread.query, "app", [window[1] as FingerprintWindow]),
    ).toEqual([]);
    const unsafe = db(candidate);
    const like = [...window, seen("l", "SELECT id FROM app.orders WHERE status LIKE $1")];
    expect(await observeClosedTextColumns(unsafe.query, "app", like)).toEqual([]);
  });
});

describe("observeClosedTextColumns past the heaviest statements", () => {
  const query: PostgresQueryFn = async (sql, p) => {
    if (sql.startsWith("DO "))
      throw new Error(`${ENUM_JUDGE} ${JSON.stringify({ safe: true, judged: 1 })}`);
    if (sql.includes("json_array_elements_text")) {
      const sorted = (JSON.parse(String(p[0])) as string[]).sort().map((l) => ({ l }));
      return { rows: sorted, rowCount: sorted.length };
    }
    const rows = [
      {
        table_name: "orders",
        column_name: "status",
        column_ident: "status",
        column_type: "text",
        check_name: "orders_status_check",
        check_def: "CHECK ((status = ANY (ARRAY['open'::text, 'done'::text])))",
        default_expr: null,
        avg_width: 12,
        row_estimate: 100_000,
        table_bytes: 8_000_000,
      },
    ];
    return { rows, rowCount: rows.length };
  };
  const ran = (fingerprint: string, sql: string, calls: number, totalMs: number) => ({
    ...seen(fingerprint, sql),
    calls,
    totalMs,
  });
  // 22 heavy reads that never name the column, then two light ones — one on
  // the column, one not — past the 20 heaviest.
  const heavy = Array.from({ length: 22 }, (_, i) =>
    ran(`h${i}`, `SELECT * FROM app.orders WHERE id = $1 AND shard = ${i}`, 100, 1000 - i),
  );
  const BY_STATUS = "SELECT id FROM app.orders WHERE status = $1";
  const observed = [
    ...heavy,
    ran("s", BY_STATUS, 30, 30),
    ran("t", "SELECT id FROM app.orders WHERE total > $1", 30, 20),
  ];

  it("keeps watching a light statement on the column, so verify restores it when the enum makes it fail", async () => {
    const [p] = await observeClosedTextColumns(query, "app", observed);
    if (!p) throw new Error("no proposal");
    expect(p.evidence.reads).toHaveLength(20);
    expect(p.evidence.watched).toEqual([
      { fingerprint: "s", query: BY_STATUS, calls: 30, meanMs: 1, p95EstimateMs: 2 },
    ]);
    // After the retype the light by-status read (a JDBC varchar parameter) fails.
    const after = observed
      .filter((w) => w.fingerprint !== "s")
      .map((w) => ({ ...w, fingerprint: `${w.fingerprint}2` }));
    expect(judgeRetyped(p, after)).toMatchObject({ verdict: "revert", fingerprint: "s" });
    // Judged on the 20 heaviest alone, as before, it was kept.
    const unwatched = { ...p, evidence: { ...p.evidence, watched: [] } };
    expect(judgeRetyped(unwatched, after).verdict).not.toBe("revert");
    // A row stored before `watched` existed is judged the same way.
    const { watched: _, ...stored } = p.evidence;
    const old = { ...p, evidence: stored } as typeof p;
    expect(judgeRetyped(old, after).verdict).not.toBe("revert");
  });
});
