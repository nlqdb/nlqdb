import { describe, expect, it } from "vitest";
import {
  applyProposal,
  autovacuumProposal,
  createIndexProposal,
  dropIndexProposal,
  type FingerprintWindow,
  judgeApplied,
  judgeDropped,
  judgeTuned,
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
        : { workload: { fingerprint: "42", calls: 10, meanMs: 1, p95EstimateMs } }),
    },
  });

const window = (fingerprint: string, p95EstimateMs: number, calls = 10): FingerprintWindow => ({
  fingerprint,
  query: "SELECT 1",
  calls,
  totalMs: 10,
  meanMs: 1,
  p95EstimateMs,
  rows: 10,
});

// Records every statement; throws `fail` on the first one when given.
const recorder = (fail?: Error) => {
  const ran: string[] = [];
  const query: PostgresQueryFn = async (sql) => {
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
  meanMs: 1,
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
  const failing = (code: string, invalid: boolean) => {
    const ran: string[] = [];
    const query: PostgresQueryFn = async (sql, params) => {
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
