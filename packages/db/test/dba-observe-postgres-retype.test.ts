import { describe, expect, it } from "vitest";
import {
  checkLabels,
  enumSafe,
  type FingerprintWindow,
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

describe("enumSafe", () => {
  const safe = (...sql: string[]) =>
    enumSafe(
      sql.map((q, i) => seen(String(i), q)),
      "orders",
      "status",
    );

  it("allows comparing with a parameter, a literal or itself (by its table, an alias or EXCLUDED), listing, grouping and counting", () => {
    expect(
      safe(
        "SELECT id, status FROM orders WHERE status = $1 AND amount > $2",
        "SELECT count(*) FROM orders WHERE status IN ($1, $2, $3)",
        "SELECT * FROM orders WHERE status <> $1 OR status IS NULL ORDER BY status DESC, id",
        "SELECT status, count(status) FROM orders GROUP BY status",
        'INSERT INTO "app"."orders" ("id", "status") VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status',
        "UPDATE orders SET status = $1 WHERE id = $2 RETURNING status",
        "SELECT o.id FROM orders o WHERE o.status = ANY ($1)",
        "SELECT 1 FROM app.orders AS a JOIN orders b ON a.status = b.status WHERE a.status IN ($1 /*, ... */)",
        "SELECT 1 FROM orders o JOIN shipments s ON s.order_id = o.id WHERE s.status = $1",
        "SELECT lower(status) FROM users",
      ),
    ).toBe(true);
  });

  it("refuses text the enum can't stand in for: a text cast, a text column (another table's same-named one too), a function, an operator, INSERT … SELECT", () => {
    expect(safe("SELECT 1 FROM orders WHERE status = $1::text")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE status = ANY ($1::text[])")).toBe(false);
    expect(safe("SELECT 1 FROM orders o JOIN labels l ON l.name = o.status")).toBe(false);
    expect(safe("SELECT 1 FROM orders o JOIN labels l ON o.status = l.name")).toBe(false);
    expect(safe("SELECT lower(status) FROM orders")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE coalesce(status, note) = $1")).toBe(false);
    expect(safe("SELECT 1 FROM orders o JOIN order_history h ON h.status = o.status")).toBe(false);
    expect(safe("SELECT 1 FROM orders o JOIN order_history h ON o.status = h.status")).toBe(false);
    expect(
      safe("UPDATE orders SET status = h.status FROM order_history h WHERE h.id = orders.id"),
    ).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE status IN ($1, $2::text)")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE note < status")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE status LIKE $1")).toBe(false);
    expect(safe("SELECT status || $1 FROM orders")).toBe(false);
    expect(safe("INSERT INTO orders (id, status) SELECT id, label FROM staging")).toBe(false);
    expect(safe("INSERT INTO orders SELECT * FROM staging")).toBe(false);
  });

  it("refuses what makes text beside the comparison: a tighter operator, a CASE branch, a set operation, a subquery or row its value flows out of", () => {
    expect(safe("SELECT 1 FROM orders WHERE status = $1 || $2")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE $1 || $2 = status")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE status = $1 LIKE $2")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE $1 ILIKE status")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE note BETWEEN status AND $1")).toBe(false);
    expect(safe("SELECT CASE WHEN id > $1 THEN note ELSE status END FROM orders")).toBe(false);
    expect(safe("SELECT CASE note WHEN status THEN 1 END FROM orders")).toBe(false);
    expect(safe("SELECT status FROM orders UNION SELECT label FROM labels")).toBe(false);
    expect(safe("SELECT 1 FROM labels WHERE label IN (SELECT status FROM orders)")).toBe(false);
    expect(
      safe("SELECT 1 FROM labels WHERE label = (SELECT status FROM orders WHERE id = $1)"),
    ).toBe(false);
    expect(
      safe(
        "WITH s AS (SELECT status AS st FROM orders) SELECT 1 FROM s JOIN labels l ON l.label = s.st",
      ),
    ).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE (status, id) IN (SELECT label, id FROM l)")).toBe(
      false,
    );
    expect(safe("SELECT 1 FROM orders JOIN history USING (status)")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE note IN (status, $1)")).toBe(false);
    expect(safe("SELECT 1 FROM orders o, labels l WHERE l.label = o . status")).toBe(false);
    expect(safe("SELECT strpos(')', status) FROM orders")).toBe(false);
  });

  it("refuses what gives the column text without comparing it: an insert's value, a reused parameter, a whole-row match, a subquery's same-named column", () => {
    expect(safe("INSERT INTO orders (id, status) VALUES ($1, lower($2))")).toBe(false);
    expect(safe("INSERT INTO orders (id, status) VALUES ($1, $2), ($3, $4::text)")).toBe(false);
    expect(safe("INSERT INTO orders VALUES ($1, $2::text, $3)")).toBe(false);
    expect(
      safe("WITH s AS (SELECT $1::text AS st) INSERT INTO orders (status) SELECT st FROM s"),
    ).toBe(false);
    expect(safe("/* app */ INSERT INTO orders (id, status) SELECT $1, $2::text")).toBe(false);
    expect(safe("INSERT INTO orders TABLE staging")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE ($1::text IS NULL OR status = $1)")).toBe(false);
    expect(safe("INSERT INTO orders (status, note) VALUES ($1, $1)")).toBe(false);
    expect(safe("SELECT * FROM orders UNION ALL SELECT * FROM orders_archive")).toBe(false);
    expect(safe("SELECT * FROM orders NATURAL JOIN orders_archive")).toBe(false);
    expect(
      safe("SELECT 1 FROM orders o WHERE EXISTS (SELECT 1 FROM history WHERE status = o.status)"),
    ).toBe(false);
    expect(safe("SELECT x.count(status) FROM orders")).toBe(false);
  });

  it("reads quoted names, nested comments and strings as Postgres does, and refuses what it can't read", () => {
    expect(safe(`SELECT coalesce("note (old)", status) FROM orders`)).toBe(false);
    expect(safe(`SELECT "it's", upper(status), "x'y" FROM orders`)).toBe(false);
    expect(safe(`SELECT "a--b", upper(status) FROM orders`)).toBe(false);
    expect(safe("SELECT /* /* */ ' */ upper(status) /* /* */ ' */ FROM orders")).toBe(false);
    expect(safe(`SELECT lower(U&"st!0061tus" UESCAPE '!') FROM orders`)).toBe(false);
    expect(safe("SELECT $$'$$, upper(status), $$'$$ FROM orders")).toBe(false);
    expect(safe("SELECT 1 FROM orders WHERE status = E'a\\'b'")).toBe(false);
    expect(
      safe(
        `SELECT "my status" FROM orders WHERE status = $1 /* it's /* nested */ ok */`,
        "INSERT INTO orders (id, status) VALUES ($1, DEFAULT), ($2, NULL), ($3, 'shipped')",
        "INSERT INTO orders DEFAULT VALUES",
        "INSERT INTO orders (id, note) VALUES ($1, lower($2))",
      ),
    ).toBe(true);
  });

  it("reads schema-qualified names, comments and a window's partition as what they are", () => {
    expect(
      safe(
        'SELECT "public"."orders"."id", "public"."orders"."status" FROM "public"."orders" WHERE ("public"."orders"."status" = $1) LIMIT $2 OFFSET $3',
        "SELECT 1 FROM x WHERE id IN (SELECT id FROM orders WHERE $1 = status)",
        "SELECT status, count(*) OVER (PARTITION BY status) FROM orders",
        "SELECT 1 FROM orders WHERE status = $1 -- or || note",
        "SELECT CASE WHEN status = $1 THEN $2 ELSE $3 END FROM orders",
      ),
    ).toBe(true);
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
  const db = (...rows: Record<string, unknown>[]) => {
    const params: unknown[][] = [];
    const query: PostgresQueryFn = async (sql, p) => {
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
