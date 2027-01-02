import { describe, expect, it } from "vitest";
import { vettedCodeOnly } from "../src/dba-app-code.ts";
import {
  applyProposal,
  autovacuumProposal,
  createIndexProposal,
  dropIndexProposal,
  type FingerprintWindow,
  judgeApplied,
  judgeDropped,
  judgeRetyped,
  judgeTuned,
  retypeColumnProposal,
  verifyApplied,
} from "../src/index.ts";
import type { PostgresQueryFn } from "../src/postgres.ts";

const proposal = (p95EstimateMs?: number) =>
  createIndexProposal({
    tier: p95EstimateMs === undefined ? 0 : 1,
    schema: "app",
    table: "posts",
    columns: ["title"],
    reason: "test",
    evidence: {
      rowEstimate: 1000,
      tableBytes: 8192,
      ...(p95EstimateMs === undefined
        ? {}
        : { workload: { fingerprint: "42", calls: 10, meanMs: p95EstimateMs, p95EstimateMs } }),
    },
  });

const window = (fingerprint: string, p95EstimateMs: number, calls = 10): FingerprintWindow => ({
  fingerprint,
  query: "SELECT 1",
  calls,
  totalMs: 10,
  meanMs: p95EstimateMs,
  p95EstimateMs,
  rows: 10,
});

// Records every statement; throws `fail` on the first one when given.
const recorder = (fail?: Error) => {
  const ran: string[] = [];
  const query: PostgresQueryFn = async (sql) => {
    // A build's statistics check (`buildVetted`) passes, unrecorded.
    if (sql.startsWith("SELECT NOT EXISTS")) return { rows: [{ ok: true }], rowCount: 1 };
    ran.push(sql);
    if (fail && ran.length === 1) throw fail;
    return { rows: [], rowCount: 0 };
  };
  return { ran, query };
};

describe("judgeApplied", () => {
  it("keeps up to 10 % worse and reverts past it", () => {
    expect(judgeApplied(proposal(2), [window("42", 0.1)])).toMatchObject({
      verdict: "keep",
      beforeP95Ms: 2,
      afterP95Ms: 0.1,
    });
    expect(judgeApplied(proposal(2), [window("42", 2.2)]).verdict).toBe("keep");
    expect(judgeApplied(proposal(2), [window("42", 2.21)]).verdict).toBe("revert");
  });

  it("reads a slip of 0.1 ms or less as jitter, however large its ratio", () => {
    expect(judgeApplied(proposal(0.036), [window("42", 0.045)]).verdict).toBe("keep");
    expect(judgeApplied(proposal(0.02), [window("42", 0.12)]).verdict).toBe("keep");
    expect(judgeApplied(proposal(0.02), [window("42", 0.121)]).verdict).toBe("revert");
  });

  it("weighs the slip against its sampling error: one slow call in ten is noise, the same shift over hundreds is not", () => {
    // The A/A pair `scripts/verify-aa.ts` reverted: a 2 ms scan, 10 calls a
    // window, its mean 1.80 → 1.92 ms while one slow call tripled σ.
    const scan = (calls: number, meanMs: number, p95EstimateMs: number) => ({
      fingerprint: "42",
      calls,
      meanMs,
      p95EstimateMs,
    });
    const at = (calls: number) => {
      const p = proposal(1.973);
      return judgeApplied(
        { ...p, evidence: { ...p.evidence, workload: scan(calls, 1.799, 1.973) } },
        [{ ...window("42", 2.478, calls), meanMs: 1.92 }],
      ).verdict;
    };
    expect(at(10)).toBe("keep");
    expect(at(300)).toBe("revert");
  });

  it("claims no delta without a fingerprint to compare", () => {
    expect(judgeApplied(proposal(), [window("42", 9)]).verdict).toBe("unmeasured");
    expect(judgeApplied(proposal(2), [window("7", 9)]).verdict).toBe("unmeasured");
  });
});

describe("verifyApplied", () => {
  it("runs the stored inverse on a regression, and nothing otherwise", async () => {
    const p = proposal(2);
    const regressed = recorder();
    await verifyApplied(regressed.query, p, [window("42", 5)]);
    expect(regressed.ran).toEqual([p.inverse]);
    const kept = recorder();
    await verifyApplied(kept.query, p, [window("42", 1)]);
    expect(kept.ran).toEqual([]);
  });
});

describe("applyProposal", () => {
  it("clears a failed build's invalid index with the inverse, then rethrows", async () => {
    const p = proposal(2);
    const { ran, query } = recorder(Object.assign(new Error("deadlock"), { code: "40P01" }));
    await expect(applyProposal(query, p)).rejects.toThrow("deadlock");
    expect(ran).toEqual([p.ddl, p.inverse]);
  });

  it("never drops an index under a name it didn't create", async () => {
    const p = proposal(2);
    const { ran, query } = recorder(Object.assign(new Error("exists"), { code: "42P07" }));
    await expect(applyProposal(query, p)).rejects.toThrow("exists");
    expect(ran).toEqual([p.ddl]);
  });
});

const seen = (fingerprint: string, p95EstimateMs: number) => ({
  fingerprint,
  calls: 10,
  meanMs: p95EstimateMs,
  p95EstimateMs,
});

const drop = (reads: ReturnType<typeof seen>[], writes: ReturnType<typeof seen>[]) =>
  dropIndexProposal({
    schema: "app",
    table: "posts",
    index: "posts_region_idx",
    columns: ["region"],
    indexDef:
      "CREATE INDEX posts_region_idx ON app.posts USING btree (region) WHERE (region <> ''::text)",
    reason: "test",
    evidence: { rowEstimate: 1000, tableBytes: 8192, indexBytes: 4096, reads, writes },
  });

describe("dropIndexProposal", () => {
  it("drops the app's own index by name and rebuilds its exact definition concurrently", () => {
    const p = drop([], []);
    expect(p.ddl).toBe('DROP INDEX CONCURRENTLY "app"."posts_region_idx"');
    expect(p.inverse).toBe(
      "CREATE INDEX CONCURRENTLY posts_region_idx ON app.posts USING btree (region) WHERE (region <> ''::text)",
    );
  });

  it("refuses a definition it can't rebuild as a plain index", () => {
    expect(() =>
      dropIndexProposal({
        ...drop([], []),
        indexDef: "CREATE UNIQUE INDEX u ON app.posts USING btree (id)",
      }),
    ).toThrow("not a plain index");
  });
});

describe("judgeDropped", () => {
  it("keeps on the heaviest rerun write, reads held within 10 %", () => {
    const p = drop([seen("r", 2)], [seen("w1", 1), seen("w2", 1)]);
    const after = [window("r", 2.2), window("w1", 0.8, 5), window("w2", 0.9, 50)];
    expect(judgeDropped(p, after)).toEqual({
      verdict: "keep",
      fingerprint: "w2",
      beforeP95Ms: 1,
      afterP95Ms: 0.9,
    });
  });

  it("reverts on the worst read past 10 %, whatever the writes gained", () => {
    const p = drop([seen("r1", 2), seen("r2", 2)], [seen("w", 1)]);
    const after = [window("r1", 2.3), window("r2", 6), window("w", 0.1)];
    expect(judgeDropped(p, after)).toMatchObject({ verdict: "revert", fingerprint: "r2" });
  });

  it("keeps on a read when no write reran, and claims nothing when nothing did", () => {
    expect(judgeDropped(drop([seen("r", 2)], [seen("w", 1)]), [window("r", 2)])).toMatchObject({
      verdict: "keep",
      fingerprint: "r",
    });
    expect(judgeDropped(drop([seen("r", 2)], []), [window("x", 9)]).verdict).toBe("unmeasured");
  });
});

describe("applyProposal on a drop", () => {
  it("rethrows a failed drop without rebuilding the index it didn't drop", async () => {
    const p = drop([], []);
    const { ran, query } = recorder(Object.assign(new Error("deadlock"), { code: "40P01" }));
    await expect(applyProposal(query, p)).rejects.toThrow("deadlock");
    expect(ran).toEqual([p.ddl]);
  });
});

describe("verifyApplied on a drop", () => {
  const p = drop([seen("r", 2)], []);
  const regressed = [window("r", 5)];
  // Throws `code` on the rebuild, the revert's first statement; the catalog
  // read answers whether an invalid index sits under the name.
  // The rebuild check answers `vetted` first, and isn't recorded.
  const failing = (code: string, invalid: boolean) => {
    const ran: string[] = [];
    const query: PostgresQueryFn = async (sql, params) => {
      if (sql.includes("AS ok")) return { rows: [{ ok: true }], rowCount: 1 };
      ran.push(sql.includes("indisvalid") ? `invalid?${JSON.stringify(params)}` : sql);
      if (ran.length === 1) throw Object.assign(new Error("rebuild"), { code });
      const rows = sql.includes("indisvalid") && invalid ? [{ "?column?": 1 }] : [];
      return { rows, rowCount: rows.length };
    };
    return { ran, query };
  };
  const check = 'invalid?["app","posts_region_idx"]';

  it("clears a failed rebuild's invalid index so a retry can build it, then rethrows", async () => {
    const { ran, query } = failing("57014", true);
    await expect(verifyApplied(query, p, regressed)).rejects.toThrow("rebuild");
    expect(ran).toEqual([p.inverse, check, p.ddl]);
  });

  it("never drops a valid index under the name: the app's, made since the drop", async () => {
    const { ran, query } = failing("55P03", false);
    await expect(verifyApplied(query, p, regressed)).rejects.toThrow("rebuild");
    expect(ran).toEqual([p.inverse, check]);
  });

  it("rebuilds nothing once app code shares a name with its definition", async () => {
    const ran: string[] = [];
    const query: PostgresQueryFn = async (sql) => {
      ran.push(sql);
      return { rows: sql.includes("AS ok") ? [{ ok: false }] : [], rowCount: 1 };
    };
    const v = await verifyApplied(query, p, regressed);
    expect(v.verdict).toBe("unmeasured");
    expect(ran).not.toContain(p.inverse);
  });

  it("never drops an index under a name it didn't rebuild", async () => {
    const { ran, query } = failing("42P07", true);
    await expect(verifyApplied(query, p, regressed)).rejects.toThrow("rebuild");
    expect(ran).toEqual([p.inverse]);
  });
});

const tune = (reads: ReturnType<typeof seen>[], writes: ReturnType<typeof seen>[]) =>
  autovacuumProposal({
    schema: "app",
    table: "jobs",
    scaleFactor: { from: 0.2, to: 0.02 },
    reason: "test",
    evidence: { rowEstimate: 1000, tableBytes: 8192, liveRows: 900, deadRows: 100, reads, writes },
  });

describe("autovacuumProposal", () => {
  it("sets the table's own scale factor, and resets it to the server's", () => {
    const p = tune([], []);
    expect(p.ddl).toBe('ALTER TABLE "app"."jobs" SET (autovacuum_vacuum_scale_factor = 0.02)');
    expect(p.inverse).toBe('ALTER TABLE "app"."jobs" RESET (autovacuum_vacuum_scale_factor)');
  });
});

describe("judgeTuned", () => {
  it("keeps on the heaviest rerun read, reads and writes held within 10 %", () => {
    const p = tune([seen("r1", 2), seen("r2", 2)], [seen("w", 1)]);
    const after = [window("r1", 1.5, 5), window("r2", 1.8, 50), window("w", 1.1)];
    expect(judgeTuned(p, after)).toEqual({
      verdict: "keep",
      fingerprint: "r2",
      beforeP95Ms: 2,
      afterP95Ms: 1.8,
    });
  });

  it("keeps when a fast write only jitters past 10 %: 0.016 → 0.048 ms", () => {
    const p = tune([seen("r", 2)], [seen("w", 0.016)]);
    expect(judgeTuned(p, [window("r", 2), window("w", 0.048)]).verdict).toBe("keep");
  });

  it("reverts on a write past 10 % — the extra vacuum work lands on writes too", () => {
    const p = tune([seen("r", 2)], [seen("w", 1)]);
    expect(judgeTuned(p, [window("r", 1), window("w", 1.2)])).toMatchObject({
      verdict: "revert",
      fingerprint: "w",
    });
  });

  it("claims nothing when no fingerprint of its table reran", () => {
    expect(judgeTuned(tune([seen("r", 2)], []), [window("x", 9)]).verdict).toBe("unmeasured");
  });
});

describe("verifyApplied on a tune", () => {
  // Answers the still-tuned check with a row while `tuned`, then records.
  const db = (tuned: boolean) => {
    const ran: string[] = [];
    const query: PostgresQueryFn = async (sql, params) => {
      ran.push(sql);
      const hit = tuned && params.length === 3;
      return { rows: hit ? [{ "?column?": 1 }] : [], rowCount: hit ? 1 : 0 };
    };
    return { ran, query };
  };

  it("resets the table on a regression, and runs nothing otherwise", async () => {
    const p = tune([seen("r", 2)], []);
    const regressed = db(true);
    expect((await verifyApplied(regressed.query, p, [window("r", 5)])).verdict).toBe("revert");
    expect(regressed.ran.at(-1)).toBe(p.inverse);
    const kept = db(true);
    await verifyApplied(kept.query, p, [window("r", 2)]);
    expect(kept.ran).toEqual([]);
  });

  it("resets nothing when the owner has changed the scale factor since the tune, and says so as a verdict the job records", async () => {
    const p = tune([seen("r", 2)], []);
    const changed = db(false);
    const v = await verifyApplied(changed.query, p, [window("r", 5)]);
    expect(v).toMatchObject({ verdict: "unmeasured", reason: /changed since the tune/ });
    expect(changed.ran).not.toContain(p.inverse);
  });
});

describe("applyProposal on a tune", () => {
  it("sets the scale factor once the table is checked for a setting of its own", async () => {
    const p = tune([], []);
    const r = recorder();
    await applyProposal(r.query, p);
    expect(r.ran).toHaveLength(2);
    expect(r.ran[1]).toBe(p.ddl);
  });

  it("applies nothing when the owner has set one since the observe window", async () => {
    const p = tune([], []);
    const ran: string[] = [];
    const query: PostgresQueryFn = async (sql) => {
      ran.push(sql);
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    };
    await expect(applyProposal(query, p)).rejects.toThrow(/own autovacuum setting/);
    expect(ran).not.toContain(p.ddl);
  });
});

const retype = (reads: [string, string, number][], writes: [string, string, number][] = []) =>
  retypeColumnProposal({
    schema: "app",
    table: "orders",
    column: "status",
    from: "character varying(32)",
    labels: ["done", "it's", "open"],
    check: {
      name: "orders_status_check",
      def: "CHECK (((status)::text = ANY ((ARRAY['open'::character varying, 'done'::character varying, 'it''s'::character varying])::text[])))",
    },
    columnDefault: { expr: "'open'::character varying", label: "open" },
    reason: "test",
    evidence: {
      rowEstimate: 1000,
      tableBytes: 8192,
      avgWidth: 12,
      reads: reads.map(([fingerprint, query, p95EstimateMs]) => ({
        fingerprint,
        query,
        calls: 10,
        meanMs: p95EstimateMs,
        p95EstimateMs,
      })),
      writes: writes.map(([fingerprint, query, p95EstimateMs]) => ({
        fingerprint,
        query,
        calls: 10,
        meanMs: p95EstimateMs,
        p95EstimateMs,
      })),
      watched: [],
    },
  });

describe("retypeColumnProposal", () => {
  it("renders one atomic DO block each way: the enum in, then the column's own type, default and CHECK back", () => {
    const p = retype([]);
    expect(p.to).toMatch(/^nlqdb_orders_status_[0-9a-f]{8}$/);
    const to = `"app"."${p.to}"`;
    // Each way first refuses a table holding unvetted code, under the lock.
    const oid = `'"app"."orders"'::pg_catalog.regclass::pg_catalog.oid`;
    const guard = [
      `LOCK TABLE "app"."orders" IN ACCESS EXCLUSIVE MODE;`,
      `IF NOT ${vettedCodeOnly(oid, { column: `(SELECT a.attnum FROM pg_catalog.pg_attribute a WHERE a.attrelid = ${oid} AND a.attname = 'status')` })} THEN`,
      "RAISE EXCEPTION USING MESSAGE = 'app.orders holds code outside pg_catalog and extensions (a function, operator class or type in an index, statistic, constraint or column), or an extension''s function or operator, an app type or a whole row on status, which its rewrite or ANALYZE could run on every row; not retyped';",
      "END IF;",
    ];
    expect(p.ddl).toBe(
      [
        "DO $nlqdb$ BEGIN",
        "SET LOCAL lock_timeout = '3s';",
        ...guard,
        `CREATE TYPE ${to} AS ENUM ('done', 'it''s', 'open');`,
        `ALTER TABLE "app"."orders" DROP CONSTRAINT "orders_status_check", ALTER COLUMN "status" DROP DEFAULT, ALTER COLUMN "status" TYPE ${to} USING "status"::text::${to}, ALTER COLUMN "status" SET DEFAULT 'open'::${to};`,
        `ANALYZE "app"."orders" ("status");`,
        "END $nlqdb$",
      ].join("\n"),
    );
    expect(p.inverse).toBe(
      [
        "DO $nlqdb$ BEGIN",
        "SET LOCAL lock_timeout = '3s';",
        ...guard,
        `ALTER TABLE "app"."orders" ALTER COLUMN "status" DROP DEFAULT, ALTER COLUMN "status" TYPE character varying(32) USING "status"::text, ALTER COLUMN "status" SET DEFAULT 'open'::character varying, ADD CONSTRAINT "orders_status_check" CHECK (((status)::text = ANY ((ARRAY['open'::character varying, 'done'::character varying, 'it''s'::character varying])::text[])));`,
        `DROP TYPE ${to};`,
        `ANALYZE "app"."orders" ("status");`,
        "END $nlqdb$",
      ].join("\n"),
    );
  });

  it("refuses a column that isn't text", () => {
    expect(() =>
      retypeColumnProposal({
        ...retype([]),
        from: "integer",
        check: { name: "c", def: "" },
        columnDefault: null,
      }),
    ).toThrow(/not a text column/);
  });

  it("quotes its DO block with a tag no name or label holds", () => {
    const { ddl, inverse } = retypeColumnProposal({
      ...retype([]),
      table: "o$nlqdb$rders",
      labels: ["a$nlqdb_1$b"],
      check: { name: "c", def: "" },
      columnDefault: null,
    });
    expect(ddl).toMatch(/^DO \$nlqdb_2\$ BEGIN\n[\s\S]*\nEND \$nlqdb_2\$$/);
    expect(inverse).toMatch(/^DO \$nlqdb_1\$ BEGIN\n[\s\S]*\nEND \$nlqdb_1\$$/);
  });

  it("spells a name holding a backslash E'…', so it reads alike whatever standard_conforming_strings is", () => {
    const p = { ...retype([]), table: "o\\'rders" };
    const { ddl } = retypeColumnProposal(p);
    expect(ddl).toContain(`E'"app"."o\\\\''rders"'::pg_catalog.regclass`);
    expect(ddl).toContain("RAISE EXCEPTION USING MESSAGE = E'app.o\\\\''rders holds");
    expect(ddl).toContain(`a.attname = 'status'`);
  });

  it("holds no backslash its names don't, so its guard reads alike whatever standard_conforming_strings is", () => {
    const { ddl, inverse } = retypeColumnProposal(retype([]));
    expect(ddl).not.toContain("\\");
    expect(inverse).not.toContain("\\");
  });
});

describe("judgeRetyped", () => {
  const GROUPED = "SELECT status, count(*) FROM app.orders GROUP BY status";
  const UPDATE = "UPDATE app.orders SET status = $1 WHERE id = $2";
  const texted = (fingerprint: string, query: string, p95: number): FingerprintWindow => ({
    ...window(fingerprint, p95),
    query,
  });

  it("finds each statement again by its text: the retype gave it a new queryid", () => {
    const p = retype([["r", GROUPED, 18]], [["w", UPDATE, 1]]);
    expect(judgeRetyped(p, [texted("r2", GROUPED, 13.5), texted("w2", UPDATE, 1)])).toEqual({
      verdict: "keep",
      fingerprint: "r",
      beforeP95Ms: 18,
      afterP95Ms: 13.5,
    });
  });

  it("reverts on a read or a write more than 10 % slower", () => {
    const p = retype([["r", GROUPED, 18]], [["w", UPDATE, 1]]);
    expect(judgeRetyped(p, [texted("r2", GROUPED, 13), texted("w2", UPDATE, 1.2)])).toMatchObject({
      verdict: "revert",
      fingerprint: "w",
    });
    expect(judgeRetyped(p, [texted("x", "SELECT 2", 1)]).verdict).toBe("unmeasured");
  });
});

describe("judgeRetyped on statements the enum makes fail", () => {
  const GROUPED = "SELECT status, count(*) FROM app.orders GROUP BY status";
  const BY_STATUS = "SELECT id FROM app.orders WHERE status = $1";
  const UPDATE = "UPDATE app.orders SET status = $1 WHERE id = $2";
  // Each statement ran 100 times in the observe window.
  const p = (() => {
    const base = retype(
      [
        ["r", GROUPED, 18],
        ["s", BY_STATUS, 1],
      ],
      [["w", UPDATE, 1]],
    );
    const hundred = (e: (typeof base.evidence.reads)[number]) => ({ ...e, calls: 100 });
    return {
      ...base,
      evidence: {
        ...base.evidence,
        reads: base.evidence.reads.map(hundred),
        writes: base.evidence.writes.map(hundred),
      },
    };
  })();
  const ran = (fingerprint: string, query: string, calls: number): FingerprintWindow => ({
    ...window(fingerprint, 1, calls),
    query,
  });

  it("restores the column when a statement stops running: a JDBC client's varchar parameter fails on the enum", () => {
    const after = [ran("r2", GROUPED, 300), ran("w2", UPDATE, 290)];
    expect(judgeRetyped(p, after)).toEqual({
      verdict: "revert",
      fingerprint: "s",
      expectedCalls: 290,
      afterCalls: 0,
    });
  });

  it("restores it when a statement runs at under half its table's pace: values outside the set now fail", () => {
    const after = [ran("r2", GROUPED, 300), ran("s2", BY_STATUS, 100), ran("w2", UPDATE, 300)];
    expect(judgeRetyped(p, after)).toMatchObject({ verdict: "revert", fingerprint: "s" });
  });

  it("keeps it when the whole table slowed down alike, or a text split across queryids", () => {
    const quiet = [ran("r2", GROUPED, 40), ran("s2", BY_STATUS, 35), ran("w2", UPDATE, 45)];
    expect(judgeRetyped(p, quiet).verdict).toBe("keep");
    const split = [
      ran("r2", GROUPED, 300),
      ran("s2", BY_STATUS, 140),
      ran("s3", BY_STATUS, 150),
      ran("w2", UPDATE, 300),
    ];
    expect(judgeRetyped(p, split).verdict).toBe("keep");
  });

  it("keeps it when the new queryid's first text carries another request's comment", () => {
    const after = [
      ran("r2", GROUPED, 300),
      ran("s2", `/* traceparent='00-ab-01' */ ${BY_STATUS}`, 290),
      ran("w2", `${UPDATE} -- action:checkout`, 300),
    ];
    expect(judgeRetyped(p, after).verdict).toBe("keep");
  });

  it("reads a `--` inside a quoted name as part of the name, not a comment", () => {
    const USD = 'SELECT "rate--usd" FROM app.orders WHERE status = $1';
    const EUR = 'SELECT "rate--eur" FROM app.orders WHERE id = $1';
    const quoted = retype(
      [
        ["u", USD, 1],
        ["e", EUR, 1],
      ],
      [],
    );
    const q = {
      ...quoted,
      evidence: {
        ...quoted.evidence,
        reads: quoted.evidence.reads.map((e) => ({ ...e, calls: 100 })),
      },
    };
    expect(judgeRetyped(q, [ran("e2", EUR, 300)])).toMatchObject({
      verdict: "revert",
      fingerprint: "u",
      afterCalls: 0,
    });
  });

  it("restores it when every statement of its table stopped, with no pace left to read", () => {
    expect(judgeRetyped(p, [ran("x", "SELECT 2", 500)])).toMatchObject({
      verdict: "revert",
      expectedCalls: 100,
      afterCalls: 0,
    });
  });

  it("restores it when two quiet statements fail beside a busy one: the failing pair can't pace each other down", () => {
    const base = retype(
      [["s", BY_STATUS, 1]],
      [
        ["w", UPDATE, 1],
        ["i", "INSERT INTO app.orders (id, status) VALUES ($1, $2)", 1],
      ],
    );
    const quiet = {
      ...base,
      evidence: {
        ...base.evidence,
        reads: base.evidence.reads.map((e) => ({ ...e, calls: 1000 })),
        writes: base.evidence.writes.map((e) => ({ ...e, calls: 35 })),
      },
    };
    expect(judgeRetyped(quiet, [ran("s2", BY_STATUS, 1000)])).toMatchObject({
      verdict: "revert",
      afterCalls: 0,
    });
  });

  it("restores it when every quiet statement naming the column falls to a third beside a busy one that holds", () => {
    const INSERT = "INSERT INTO app.orders (id, status) VALUES ($1, $2)";
    const GROUPED = "SELECT status, count(*) FROM app.orders GROUP BY status";
    const base = retype(
      [
        ["s", BY_STATUS, 1],
        ["g", GROUPED, 1],
      ],
      [
        ["w", UPDATE, 1],
        ["i", INSERT, 1],
      ],
    );
    const calls = <E extends { fingerprint: string }>(e: E) => ({
      ...e,
      calls: e.fingerprint === "s" ? 1000 : 100,
    });
    const busy = {
      ...base,
      evidence: {
        ...base.evidence,
        reads: base.evidence.reads.map(calls),
        writes: base.evidence.writes.map(calls),
      },
    };
    const after = [
      ran("s2", BY_STATUS, 1000),
      ran("g2", GROUPED, 30),
      ran("w2", UPDATE, 30),
      ran("i2", INSERT, 30),
    ];
    expect(judgeRetyped(busy, after)).toMatchObject({ verdict: "revert", afterCalls: 30 });
  });

  it("reads too few calls as noise: 10 before, none after, stays unmeasured", () => {
    const few = retype([["r", GROUPED, 18]]);
    expect(judgeRetyped(few, []).verdict).toBe("unmeasured");
  });
});

// Traffic a retype's verify can't tell from failure unless it judges only
// statements that can name the column, at a median pace: each case is its
// table's statements' calls before → after the apply, and whether one fails.
describe("judgeRetyped's failing-statement corpus", () => {
  const BY_ID = "SELECT * FROM app.orders WHERE id = $1";
  const GROUPED = "SELECT status, count(*) FROM app.orders GROUP BY status";
  const BY_STATUS = "SELECT id FROM app.orders WHERE status = $1";
  const SHOUTED = 'SELECT id FROM app.orders WHERE "status" = $1';
  const UPPER = "SELECT id FROM app.orders WHERE STATUS = $1";
  const UPDATE = "UPDATE app.orders SET status = $1 WHERE id = $2";
  const TOTAL = "UPDATE app.orders SET total = $1 WHERE id = $2";
  const PURGE = "DELETE FROM app.orders WHERE created_at < $1";
  const INSERT_BY_NAME = "INSERT INTO app.orders (id, total) VALUES ($1, $2)";
  const INSERT_BY_POSITION = "INSERT INTO app.orders VALUES ($1, $2, $3)";
  const LITERAL = "SELECT id FROM app.orders WHERE note = 'status'";
  const QUOTE_IN_NAME = `SELECT "o'k" FROM app.orders WHERE status = $1 AND "x'y" = $2`;
  const INSERT_ALIASED = "INSERT INTO app.orders AS o (id, total) VALUES ($1, $2)";
  const INSERT_SELECT = "INSERT INTO app.orders (SELECT * FROM app.staged_orders)";
  type Case = [
    name: string,
    calls: [query: string, before: number, after: number][],
    fails: boolean,
  ];
  const CASES: Case[] = [
    [
      "steady traffic",
      [
        [BY_ID, 1000, 1000],
        [GROUPED, 100, 100],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "the dominant lookup triples",
      [
        [BY_ID, 1000, 3000],
        [GROUPED, 100, 100],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "the dominant lookup triples, two others",
      [
        [BY_ID, 1000, 3000],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "the dominant lookup quadruples, two others",
      [
        [BY_ID, 1000, 4000],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "the dominant lookup grows 10×, two others",
      [
        [BY_ID, 1000, 10000],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "the dominant lookup drops 10×, two others",
      [
        [BY_ID, 1000, 100],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "a varchar parameter fails while the dominant lookup drops 10×, two others",
      [
        [BY_ID, 1000, 100],
        [BY_STATUS, 100, 0],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "a varchar parameter fails while the dominant lookup quadruples, two others",
      [
        [BY_ID, 1000, 4000],
        [BY_STATUS, 100, 0],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "a lookup on id stops (a cache in front)",
      [
        [BY_ID, 1000, 0],
        [GROUPED, 100, 100],
        [BY_STATUS, 100, 100],
      ],
      false,
    ],
    [
      "the weekday purge job stops over a weekend",
      [
        [PURGE, 300, 0],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "a write to another column stops",
      [
        [TOTAL, 400, 0],
        [BY_STATUS, 100, 90],
        [UPDATE, 100, 110],
      ],
      false,
    ],
    [
      "an insert naming other columns stops",
      [
        [INSERT_BY_NAME, 200, 0],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "a literal holding the column's name stops",
      [
        [LITERAL, 200, 0],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "the whole table halves",
      [
        [BY_ID, 1000, 500],
        [GROUPED, 100, 50],
        [BY_STATUS, 100, 45],
        [UPDATE, 100, 55],
      ],
      false,
    ],
    [
      "a varchar parameter fails",
      [
        [BY_ID, 1000, 1000],
        [GROUPED, 100, 100],
        [BY_STATUS, 100, 0],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "a varchar parameter fails while the dominant lookup drops 10×",
      [
        [BY_ID, 1000, 100],
        [GROUPED, 100, 100],
        [BY_STATUS, 100, 0],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "values outside the set fail: a third of the calls run",
      [
        [BY_ID, 1000, 1000],
        [BY_STATUS, 100, 30],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "two of three statements fail",
      [
        [GROUPED, 100, 100],
        [BY_STATUS, 100, 0],
        [UPDATE, 100, 0],
      ],
      true,
    ],
    [
      "every statement fails",
      [
        [BY_STATUS, 100, 0],
        [UPDATE, 100, 0],
      ],
      true,
    ],
    [
      "an insert by position fails",
      [
        [INSERT_BY_POSITION, 200, 0],
        [GROUPED, 100, 100],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "a quoted column fails",
      [
        [SHOUTED, 100, 0],
        [GROUPED, 100, 100],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "an unquoted uppercase column fails",
      [
        [UPPER, 100, 0],
        [GROUPED, 100, 100],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "every statement naming the column falls to a third",
      [
        [BY_ID, 1000, 1000],
        [GROUPED, 100, 30],
        [BY_STATUS, 100, 30],
        [UPDATE, 100, 30],
      ],
      true,
    ],
    [
      "a column beside a quoted name holding a quote fails",
      [
        [QUOTE_IN_NAME, 100, 0],
        [GROUPED, 100, 100],
        [UPDATE, 100, 100],
      ],
      true,
    ],
    [
      "an aliased insert naming other columns stops",
      [
        [INSERT_ALIASED, 200, 0],
        [BY_STATUS, 100, 100],
        [UPDATE, 100, 100],
      ],
      false,
    ],
    [
      "values outside the set fail beside rare statements: a third of the calls run",
      [
        [BY_STATUS, 1000, 330],
        [BY_ID, 15, 15],
        [UPDATE, 15, 15],
        [PURGE, 15, 15],
      ],
      true,
    ],
    [
      "an insert of a parenthesized query fails",
      [
        [INSERT_SELECT, 200, 0],
        [GROUPED, 100, 100],
        [UPDATE, 100, 100],
      ],
      true,
    ],
  ];

  it.each(CASES)("%s", (_, calls, fails) => {
    const base = retype([]);
    const p = {
      ...base,
      evidence: {
        ...base.evidence,
        reads: calls.map(([query, before], i) => ({
          fingerprint: `q${i}`,
          query,
          calls: before,
          meanMs: 1,
          p95EstimateMs: 1,
        })),
      },
    };
    const after = calls.map(([query, , n], i) => ({ ...window(`a${i}`, 1, n), query }));
    expect(judgeRetyped(p, after).verdict === "revert").toBe(fails);
  });
});

describe("verifyApplied on a retype", () => {
  const GROUPED = "SELECT status, count(*) FROM app.orders GROUP BY status";
  const p = retype([["r", GROUPED, 2]]);
  const regressed = [{ ...window("r2", 5), query: GROUPED }];
  // The catalog read answers whether the column still has nlqdb's enum.
  const db = (retyped: boolean) => {
    const ran: string[] = [];
    const query: PostgresQueryFn = async (sql) => {
      const read = !sql.startsWith("DO ") && sql.includes("pg_attribute");
      ran.push(read ? "retyped?" : sql);
      const rows = read && retyped ? [{ "?column?": 1 }] : [];
      return { rows, rowCount: rows.length };
    };
    return { ran, query };
  };

  it("restores the column, then vacuums the rewritten table", async () => {
    const { ran, query } = db(true);
    expect((await verifyApplied(query, p, regressed)).verdict).toBe("revert");
    expect(ran).toEqual(["retyped?", p.inverse, 'VACUUM "app"."orders"']);
  });

  it("leaves a column the owner retyped since the apply", async () => {
    const { ran, query } = db(false);
    expect(await verifyApplied(query, p, regressed)).toMatchObject({
      verdict: "unmeasured",
      reason: expect.stringMatching(
        /since the apply orders.status was retyped, its default or its enum.s values changed/,
      ),
    });
    expect(ran).toEqual(["retyped?"]);
  });
});

describe("applyProposal on a retype", () => {
  it("vacuums after the DO block; a failed vacuum leaves the applied retype standing", async () => {
    const p = retype([]);
    const ran: string[] = [];
    const query: PostgresQueryFn = async (sql) => {
      ran.push(sql);
      if (sql.startsWith("VACUUM")) throw new Error("canceled");
      return { rows: [], rowCount: 0 };
    };
    await applyProposal(query, p);
    expect(ran).toEqual([p.ddl, 'VACUUM "app"."orders"']);
  });
});
