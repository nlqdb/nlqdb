// Live check of the attach door (`GLOBAL-043` item 6) on the seeded synthetic
// Postgres: `connectByoDb` validates, introspects, observes Tier 0, seals and
// records the DB row with its proposals, on the production BYO transport minus
// TLS, then the verbs, the `dba_observe` job's Tier 1 proposals and the
// `dba_verify` job's verify after the window. Runs only when `PG_TEST_URL` is
// set (CI's `test-dba-postgres` job); it prints KPI A through the door
// (connection string in → proposals in the ledger, in ms), the observe, and
// KPIs B and C as the job judged them. The last case needs no Postgres.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createIndexProposal, openByoPostgres, type Proposal } from "@nlqdb/db";
import { describe, expect, it, vi } from "vitest";
import { listProposals, proposalStatement } from "../dba-changes.ts";
import { observeDue } from "../dba-observe.ts";
import {
  decideProposal,
  judgedFingerprints,
  OBSERVE_WINDOW_SEC,
  VERIFY_WINDOW_SEC,
  verifyDue,
} from "../dba-verbs.ts";
import { connectByoDb } from "./connect.ts";
import { BYO_SECRET_REF_SENTINEL } from "./constants.ts";
import { sqliteD1 } from "./test-sqlite-d1.ts";

// The api never depends on a Postgres driver (`GLOBAL-021`, lockfile guard);
// test-time setup borrows the owner's copy, `@nlqdb/db`'s `postgres`.
type Sql = {
  unsafe: (q: string, params?: unknown[]) => Promise<unknown>;
  // A parameter sent with its type's oid, as a typed driver (JDBC) sends it.
  typed: (value: unknown, oid: number) => unknown;
  end: () => Promise<void>;
};
const postgres = createRequire(new URL("../../../../packages/db/package.json", import.meta.url))(
  "postgres",
) as (url: string, opts: Record<string, unknown>) => Sql;

const url = process.env["PG_TEST_URL"];
const DB = "attach_synth";

// The packages/db seed, minus its `dba_synth` schema lines: the door attaches
// `public`, so the synthetic app lives there in a database of its own.
async function seedPublic(adminUrl: string): Promise<string> {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${DB}`);
  await admin.end();
  const target = new URL(adminUrl);
  target.pathname = `/${DB}`;
  const seed = readFileSync(
    new URL("../../../../packages/db/test/fixtures/dba-synthetic-seed.sql", import.meta.url),
    "utf8",
  ).replace(/^.*dba_synth.*$/gm, "");
  const sql = postgres(target.href, { max: 1, onnotice: () => {} });
  await sql.unsafe(seed);
  await sql.end();
  return target.href;
}

describe.skipIf(!url)("the attach door on the seeded synthetic Postgres", () => {
  it("records the five Tier 0 proposals within KPI A's 5 min; the verbs decide them; the observe job proposes Tier 1; verify judges every applied row after its window", async () => {
    const target = await seedPublic(url as string);
    const d1 = sqliteD1();

    const deps = {
      resolve: async () => ["93.184.216.34"],
      kek: "test-kek-this-is-a-high-entropy-string-aaaa",
      d1,
      randomSuffix: () => "syn001",
      buildClickhouseQuery: () => async () => ({ rows: [] }),
      buildPostgresQuery: () =>
        openByoPostgres(target, {
          driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
        }),
    };
    const attachedAt = performance.now();
    const result = await connectByoDb(deps, {
      engine: "postgres",
      connectionUrl: "postgres://app:secret@db.example.com:5432/app",
      tenantId: "user_synth",
    });
    const kpiAMs = performance.now() - attachedAt;
    // biome-ignore lint/suspicious/noConsole: the KPI A reading belongs in the CI log
    console.log(
      `KPI A (synthetic, attach door): connection string → proposals in the ledger ${kpiAMs.toFixed(1)} ms`,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.proposals.map((p) => `${p.table}(${("columns" in p ? p.columns : []).join(",")})`),
    ).toEqual([
      "comments(post_id)",
      "posts(author_id)",
      "deployments(tenant_id,region)",
      "memberships(tenant_id,region)",
      "memberships(user_id)",
    ]);
    expect(result.proposals.map((p) => p.id)).toEqual([1, 2, 3, 4, 5]);
    const { results: ledger } = await d1
      .prepare("SELECT ddl FROM dba_changes ORDER BY id")
      .all<{ ddl: string }>();
    expect(ledger.map((row) => row.ddl)).toEqual(result.proposals.map((p) => p.ddl));
    expect(kpiAMs).toBeLessThan(5 * 60_000);

    // The verbs (`GLOBAL-043` item 5) on the same rows: apply four through the
    // sealed URL, reject the fifth with a reason.
    const decideDeps = deps;
    const [rejected, ...applied] = [...result.proposals].reverse();
    const appliedAt = performance.now();
    for (const p of applied) {
      const r = await decideProposal(decideDeps, {
        id: p.id,
        tenantId: "user_synth",
        decidedBy: "sk_live:synth",
        verb: "apply",
      });
      expect(r).toMatchObject({ ok: true, proposal: { status: "applied" } });
    }
    const applyMs = (performance.now() - appliedAt) / applied.length;
    const r = await decideProposal(decideDeps, {
      id: (rejected as { id: number }).id,
      tenantId: "user_synth",
      decidedBy: "user:user_synth",
      verb: "reject",
      reason: "built offline",
    });
    expect(r).toMatchObject({ ok: true, proposal: { status: "rejected" } });
    // biome-ignore lint/suspicious/noConsole: the verb reading belongs in the CI log
    console.log(
      `Verbs (synthetic, API): ${applied.length} applied (${applyMs.toFixed(1)} ms each), 1 rejected`,
    );

    // The four applied indexes exist and are valid; the rejected one was never built.
    const nameOf = (p: { ddl: string }) => /INDEX CONCURRENTLY "([^"]+)"/.exec(p.ddl)?.[1] ?? "";
    const sql = postgres(target, { max: 1, onnotice: () => {} });
    const built = (await sql.unsafe(
      "SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indisvalid AND c.relname = ANY($1) ORDER BY 1",
      [result.proposals.map(nameOf)],
    )) as unknown as { relname: string }[];
    await sql.end();
    expect(built.map((b) => b.relname)).toEqual(applied.map(nameOf).sort());

    // The `dba_observe` job (`GLOBAL-043` item 7, Tier 1) on the attached DB:
    // its first tick keeps a baseline, the app's two hot lookups and its
    // deployment writes run, and the tick after the window records their
    // proposals — no caller asks: an index for each lookup, and a drop for each
    // index of a touched table no query used (playbook kind 1, item 8). Then
    // verify after the window (items 4 and 7): applied through the verb, every
    // applied row is judged by the `dba_verify` job's `verifyDue`.
    // The app's own traffic, on its own connection and path: nlqdb's pins
    // `pg_catalog` and would not resolve the app's unqualified tables.
    const app = postgres(target, { max: 1, prepare: false, fetch_types: false });
    const HOT = ["SELECT id FROM posts WHERE title = $1", "SELECT id FROM users WHERE email = $1"];
    const run = async (n: number, which: 0 | 1) => {
      for (let i = 0; i < n; i++) {
        await app.unsafe(HOT[which] as string, [
          which === 0 ? `post ${1 + ((i * 37) % 20000)}` : `u${1 + ((i * 7) % 2000)}@example.com`,
        ]);
      }
    };
    let nextDeployment = 100_000;
    const deploy = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const tenant = 1 + (i % 100);
        await app.unsafe("INSERT INTO deployments (id, tenant_id, region) VALUES ($1, $2, $3)", [
          nextDeployment++,
          tenant,
          `r${tenant % 4}`,
        ]);
      }
    };
    // `idx_scan` reaches the view on the backend's next stats flush.
    const flush = () => app.unsafe("SELECT pg_stat_force_next_flush()", []);
    const t0 = 1_000_000_000;
    expect(await observeDue(deps, t0)).toEqual([{ dbId: result.dbId, proposalIds: [] }]);
    await run(300, 0);
    await run(300, 1);
    await deploy(300);
    await flush();
    expect(await observeDue(deps, t0 + OBSERVE_WINDOW_SEC - 1)).toEqual([]); // inside the window
    const observeAt = performance.now();
    const [observed] = await observeDue(deps, t0 + OBSERVE_WINDOW_SEC);
    const observeMs = performance.now() - observeAt;
    const tier1Ids = observed?.proposalIds ?? [];
    const tier1 = await listProposals(d1, result.dbId, "user_synth").then((ps) =>
      ps.filter((p) => tier1Ids.includes(p.id)),
    );
    expect(tier1.map((p) => `${p.kind} ${p.table}(${"columns" in p ? p.columns : []})`)).toEqual([
      "create_index posts(title)",
      "create_index users(email)",
      "drop_index posts(published_at)",
      "drop_index posts(author_id)",
      "drop_index deployments(region)",
    ]);
    // biome-ignore lint/suspicious/noConsole: the observe reading belongs in the CI log
    console.log(
      `Tier 1 observe (synthetic, dba_observe job): ${tier1.length} proposals recorded with no caller, ${observeMs.toFixed(1)} ms for the DB`,
    );
    // The same lookups next window: their DDL is already in the ledger.
    await run(300, 0);
    await flush();
    expect(await observeDue(deps, t0 + 2 * OBSERVE_WINDOW_SEC)).toEqual([
      { dbId: result.dbId, proposalIds: [] },
    ]);
    for (const id of tier1Ids) {
      const r = await decideProposal(deps, {
        id,
        tenantId: "user_synth",
        decidedBy: "sk_mcp:synth",
        verb: "apply",
      });
      expect(r).toMatchObject({ ok: true, proposal: { status: "applied" } });
    }
    const nowSec = Math.floor(Date.now() / 1000);
    expect(await verifyDue(deps, nowSec)).toEqual([]); // inside the window: nothing due

    // The window: users(email) and the deployment writes run as before;
    // posts(title) regresses — injected, JIT forced on its runs (as in
    // packages/db's KPI C test). Verify judges the counters, never the cause:
    // the posts drops revert on that read too, and the deployments one is
    // kept on its writes.
    for (const knob of ["jit_above_cost", "jit_inline_above_cost", "jit_optimize_above_cost"]) {
      await app.unsafe(`SET ${knob} = 0`, []);
    }
    await run(30, 0);
    await app.unsafe("RESET ALL", []);
    await run(300, 1);
    await deploy(300);

    const verifyAt = performance.now();
    const verdicts: Awaited<ReturnType<typeof verifyDue>> = [];
    for (let tick = 0; tick < 3; tick++)
      verdicts.push(...(await verifyDue(deps, nowSec + VERIFY_WINDOW_SEC)));
    const verifyMs = (performance.now() - verifyAt) / verdicts.length;
    await app.end();
    const byId = new Map(verdicts.map((v) => [v.id, v.verification]));
    expect(verdicts).toHaveLength(applied.length + tier1.length);
    for (const p of applied) expect(byId.get(p.id)).toMatchObject({ verdict: "unmeasured" });
    const [title, email, ...drops] = tier1Ids.map((id) => byId.get(id));
    expect(title).toMatchObject({ verdict: "revert" });
    expect(email).toMatchObject({ verdict: "keep" });
    if (email && "afterP95Ms" in email) expect(email.afterP95Ms).toBeLessThan(email.beforeP95Ms);
    expect(drops.map((v) => v?.verdict)).toEqual(["revert", "revert", "keep"]);
    // biome-ignore lint/suspicious/noConsole: the verify reading belongs in the CI log
    console.log(
      `Verify after the window (synthetic, dba_verify job): ${verdicts.length}/${verdicts.length} applied rows judged with no caller (${verifyMs.toFixed(1)} ms each); KPI B ${JSON.stringify(email)}; KPI C 1/1 ${JSON.stringify(title)}`,
    );
    // biome-ignore lint/suspicious/noConsole: the kind-1 reading belongs in the CI log
    console.log(
      `Kind 1 through the jobs (synthetic): 3 drops proposed by dba_observe, applied by the verb; dba_verify kept 1 on its writes ${JSON.stringify(drops[2])} and reverted 2 on the injected read regression ${JSON.stringify(drops[0])}`,
    );

    // The ledger says so; the reverted index is gone from Postgres, the
    // reverted drops' indexes are back, and the kept drop's is gone.
    const { results: rows } = await d1
      .prepare(`SELECT status FROM dba_changes WHERE id IN (${tier1Ids.join(",")}) ORDER BY id`)
      .all<{ status: string }>();
    expect(rows.map((r) => r.status)).toEqual([
      "reverted",
      "applied",
      "reverted",
      "reverted",
      "applied",
    ]);
    const check = postgres(target, { max: 1, onnotice: () => {} });
    const names = tier1.map((p) =>
      p.kind === "drop_index" ? p.index : nameOf(p as { ddl: string }),
    );
    const left = (await check.unsafe(
      "SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indisvalid AND c.relname = ANY($1) ORDER BY 1",
      [names],
    )) as unknown as { relname: string }[];
    await check.end();
    expect(left.map((b) => b.relname)).toEqual(
      [names[1], "posts_author_id_idx", "posts_published_at_hash_idx"].sort(),
    );
  }, 60_000);
});

// Playbook kind 2 (`GLOBAL-043` item 8) through the jobs, on a database of
// its own: two queue tables whose updates leave 13 % of each dead — under the
// default trigger, so autovacuum never comes. The `dba_observe` job proposes a
// tune for each, the verb applies both, autovacuum clears them, and the
// `dba_verify` job keeps `jobs` on its reads and resets `tasks` on an injected
// read regression. The daemon's naptime drops to 1 s for this case only.
describe.skipIf(!url)("autovacuum tunes through the jobs on a synthetic Postgres", () => {
  it("dba_observe proposes a tune per lagging table, the verb applies it, dba_verify keeps one and resets the regressed one", async () => {
    const admin = postgres(url as string, { max: 1, onnotice: () => {} });
    await admin.unsafe("DROP DATABASE IF EXISTS attach_tune WITH (FORCE)");
    await admin.unsafe("CREATE DATABASE attach_tune");
    const target = new URL(url as string);
    target.pathname = "/attach_tune";
    const sql = postgres(target.href, { max: 1, onnotice: () => {} });
    const TABLES = ["jobs", "tasks"] as const;
    for (const t of TABLES) {
      await sql.unsafe(
        `CREATE TABLE ${t} (id bigint PRIMARY KEY, attempts int NOT NULL DEFAULT 0)`,
      );
      await sql.unsafe(`INSERT INTO ${t} (id) SELECT g FROM generate_series(1, 20000) g`);
      // The insert's counts land before VACUUM sets the live rows, not after.
      await sql.unsafe("SELECT pg_stat_force_next_flush()");
      await sql.unsafe(`VACUUM ANALYZE ${t}`);
    }
    await sql.unsafe("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
    const d1 = sqliteD1();
    const deps = {
      resolve: async () => ["93.184.216.34"],
      kek: "test-kek-this-is-a-high-entropy-string-aaaa",
      d1,
      randomSuffix: () => "tune01",
      buildClickhouseQuery: () => async () => ({ rows: [] }),
      buildPostgresQuery: () =>
        openByoPostgres(target.href, {
          driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
        }),
    };
    const attached = await connectByoDb(deps, {
      engine: "postgres",
      connectionUrl: "postgres://app:secret@db.example.com:5432/app",
      tenantId: "user_synth",
    });
    expect(attached.ok).toBe(true);
    if (!attached.ok) return;

    // The app's own traffic, on its own connection and path: nlqdb's pins
    // `pg_catalog` and would not resolve the app's unqualified tables.
    const app = postgres(target.href, { max: 1, prepare: false, fetch_types: false });
    const update = (t: string, n: number) =>
      (async () => {
        for (let i = 0; i < n; i++) {
          await app.unsafe(`UPDATE ${t} SET attempts = attempts + 1 WHERE id BETWEEN $1 AND $2`, [
            i * 100 + 1,
            i * 100 + 100,
          ]);
        }
      })();
    const read = async (t: string, n: number) => {
      for (let i = 0; i < n; i++) {
        await app.unsafe(`SELECT count(*) FROM ${t} WHERE id <= $1`, [4500 - (i % 3)]);
      }
    };
    const flush = () => app.unsafe("SELECT pg_stat_force_next_flush()", []);
    const stats = async () => {
      const r = (await sql.unsafe(
        "SELECT relname, n_live_tup::float8 AS live, n_dead_tup::float8 AS dead, autovacuum_count::float8 AS runs FROM pg_stat_all_tables WHERE schemaname = 'public' ORDER BY relname",
      )) as unknown as { relname: string; live: number; dead: number; runs: number }[];
      return new Map(r.map((x) => [x.relname, x]));
    };
    const share = (x?: { live: number; dead: number }) =>
      x ? `${((100 * x.dead) / (x.live + x.dead)).toFixed(1)} %` : "?";
    const reloptions = async () =>
      (
        (await sql.unsafe(
          "SELECT relname, reloptions::text AS o FROM pg_class WHERE relname = ANY($1) ORDER BY relname",
          [[...TABLES]],
        )) as unknown as { o: string | null }[]
      ).map((r) => r.o);

    await sql.unsafe("ALTER SYSTEM SET autovacuum_naptime = 1");
    await sql.unsafe("SELECT pg_reload_conf()");
    try {
      const t0 = 1_000_000_000;
      expect(await observeDue(deps, t0)).toEqual([{ dbId: attached.dbId, proposalIds: [] }]);
      for (const t of TABLES) {
        await update(t, 45);
        await read(t, 100);
      }
      await flush();
      // A full naptime passes: the default trigger still leaves the dead rows.
      await new Promise((r) => setTimeout(r, 2_000));
      const lagging = await stats();
      expect(TABLES.map((t) => lagging.get(t)?.runs)).toEqual([0, 0]);
      const [observed] = await observeDue(deps, t0 + OBSERVE_WINDOW_SEC);
      const ids = observed?.proposalIds ?? [];
      const tunes = await listProposals(d1, attached.dbId, "user_synth").then((ps) =>
        ps.filter((p) => ids.includes(p.id)),
      );
      expect(tunes.map((p) => `${p.kind} ${p.table}`).sort()).toEqual([
        "tune_autovacuum jobs",
        "tune_autovacuum tasks",
      ]);
      for (const p of tunes) {
        const r = await decideProposal(deps, {
          id: p.id,
          tenantId: "user_synth",
          decidedBy: "sk_mcp:synth",
          verb: "apply",
        });
        expect(r).toMatchObject({ ok: true, proposal: { status: "applied" } });
      }
      expect(await reloptions()).toEqual([
        "{autovacuum_vacuum_scale_factor=0.02}",
        "{autovacuum_vacuum_scale_factor=0.02}",
      ]);
      for (let i = 0; i < 60; i++) {
        const now = await stats();
        if (TABLES.every((t) => (now.get(t)?.runs ?? 0) > 0)) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const tuned = await stats();
      expect(TABLES.map((t) => (tuned.get(t)?.runs ?? 0) > 0)).toEqual([true, true]);

      // The window: the reads rerun alone (an update would land a 1 s-naptime
      // vacuum inside it, a cost a 72 h window amortises); `tasks`' run with
      // JIT forced — the injected regression.
      await read("jobs", 100);
      for (const knob of ["jit_above_cost", "jit_inline_above_cost", "jit_optimize_above_cost"]) {
        await app.unsafe(`SET ${knob} = 0`, []);
      }
      await read("tasks", 30);
      await app.unsafe("RESET ALL", []);
      await flush();
      const nowSec = Math.floor(Date.now() / 1000);
      const verdicts = await verifyDue(deps, nowSec + VERIFY_WINDOW_SEC);
      await app.end();
      const byTable = new Map(
        tunes.map((p) => [p.table, verdicts.find((v) => v.id === p.id)?.verification]),
      );
      const jobs = byTable.get("jobs");
      const tasks = byTable.get("tasks");
      // biome-ignore lint/suspicious/noConsole: the kind-2 reading belongs in the CI log
      console.log(
        `Kind 2 through the jobs (synthetic): 2 tunes proposed by dba_observe, applied by the verb; jobs dead share ${share(lagging.get("jobs"))} → ${share(tuned.get("jobs"))}; dba_verify kept 1 ${JSON.stringify(jobs)} and reset 1 on the injected read regression ${JSON.stringify(tasks)}`,
      );
      expect(jobs).toMatchObject({ verdict: "keep" });
      expect(tasks).toMatchObject({ verdict: "revert" });
      const { results: rows } = await d1
        .prepare(`SELECT table_name AS t, status FROM dba_changes WHERE id IN (${ids.join(",")})`)
        .all<{ t: string; status: string }>();
      expect(Object.fromEntries(rows.map((r) => [r.t, r.status]))).toEqual({
        jobs: "applied",
        tasks: "reverted",
      });
      expect(await reloptions()).toEqual(["{autovacuum_vacuum_scale_factor=0.02}", null]);
    } finally {
      await sql.unsafe("ALTER SYSTEM RESET autovacuum_naptime");
      await sql.unsafe("SELECT pg_reload_conf()");
      await sql.end();
      await admin.unsafe("DROP DATABASE IF EXISTS attach_tune WITH (FORCE)");
      await admin.end();
    }
  }, 90_000);
});

// Playbook kind 3 (`GLOBAL-043` item 8) through the jobs, on a database of
// its own: two tables each store one of four ~28-byte labels their CHECK
// allows on 200,000 rows, read whole by status. The `dba_observe` job proposes
// an enum for each (Postgres judging every window statement on it), the verb
// applies both through the DDL check, and the `dba_verify` job — matching the
// statements' new queryids to the proposal's by text — keeps `orders` on its
// smaller table's reads, restores `parcels`' text column on an injected
// read regression, and restores `tickets`' when its app — a client that sends
// strings typed varchar, as JDBC does — has every by-status read fail on the
// enum, which leaves no `pg_stat_statements` row to time. No caller asks.
describe.skipIf(!url)("enum retypes through the jobs on a synthetic Postgres", () => {
  it("dba_observe proposes a retype per closed text column, the verb applies it, dba_verify keeps one and restores the regressed one and the failing one", async () => {
    const admin = postgres(url as string, { max: 1, onnotice: () => {} });
    await admin.unsafe("DROP DATABASE IF EXISTS attach_retype WITH (FORCE)");
    await admin.unsafe("CREATE DATABASE attach_retype");
    const target = new URL(url as string);
    target.pathname = "/attach_retype";
    const sql = postgres(target.href, { max: 1, onnotice: () => {} });
    const TABLES = ["orders", "parcels", "tickets"] as const;
    const LABELS = [
      "shipped_to_customer_address",
      "awaiting_payment_confirmation",
      "payment_confirmed_and_queued",
      "cancelled_by_customer_request",
    ];
    const list = LABELS.map((l) => `'${l}'`).join(", ");
    for (const t of TABLES) {
      await sql.unsafe(
        `CREATE TABLE ${t} (id bigint PRIMARY KEY, status text NOT NULL DEFAULT '${LABELS[1]}' CHECK (status IN (${list})), amount int NOT NULL DEFAULT 0)`,
      );
      await sql.unsafe(
        `INSERT INTO ${t} (id, status, amount) SELECT g, (ARRAY[${list}])[1 + g % 4], g % 100 FROM generate_series(1, 200000) g`,
      );
      await sql.unsafe(`VACUUM ANALYZE ${t}`);
    }
    await sql.unsafe("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
    const d1 = sqliteD1();
    const deps = {
      resolve: async () => ["93.184.216.34"],
      kek: "test-kek-this-is-a-high-entropy-string-aaaa",
      d1,
      randomSuffix: () => "retype1",
      buildClickhouseQuery: () => async () => ({ rows: [] }),
      buildPostgresQuery: () =>
        openByoPostgres(target.href, {
          driver: (u) => postgres(u, { max: 1, prepare: false, fetch_types: false }) as never,
        }),
    };
    const attached = await connectByoDb(deps, {
      engine: "postgres",
      connectionUrl: "postgres://app:secret@db.example.com:5432/app",
      tenantId: "user_synth",
    });
    expect(attached.ok).toBe(true);
    if (!attached.ok) return;

    // The app's own traffic, on its own connection and path (nlqdb's pins `pg_catalog`).
    const app = postgres(target.href, { max: 1, prepare: false, fetch_types: false });
    const read = async (t: string, n: number) => {
      for (let i = 0; i < n; i++) {
        await app.unsafe(`SELECT status, count(*) FROM ${t} GROUP BY status`, []);
      }
    };
    const update = async (t: string, n: number) => {
      for (let i = 0; i < n; i++) {
        await app.unsafe(`UPDATE ${t} SET status = $1 WHERE id = $2`, [LABELS[i % 4], i * 7 + 1]);
      }
    };
    // `tickets`' app sends its status typed varchar (oid 1043): fine on text,
    // no `enum = varchar` operator after the retype.
    const BY_STATUS = "SELECT count(*) FROM tickets WHERE status = $1";
    const byStatus = async (n: number) => {
      let failed = 0;
      for (let i = 0; i < n; i++) {
        await app
          .unsafe(BY_STATUS, [app.typed(LABELS[i % 4] as string, 1043)])
          .catch(() => failed++);
      }
      return failed;
    };
    const column = async () =>
      (
        (await sql.unsafe(
          "SELECT c.relname, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type, pg_catalog.pg_total_relation_size(c.oid)::float8 AS bytes FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid WHERE c.relname = ANY($1) AND a.attname = 'status' ORDER BY c.relname",
          [[...TABLES]],
        )) as unknown as { relname: string; type: string; bytes: number }[]
      ).map((r) => ({ ...r, mb: (r.bytes / 1024 / 1024).toFixed(1) }));

    // Serial scans in both windows: a parallel worker's start-up jitter on a
    // 2-core runner is the size of the gain.
    await app.unsafe("SET max_parallel_workers_per_gather = 0", []);
    try {
      const t0 = 1_000_000_000;
      expect(await observeDue(deps, t0)).toEqual([{ dbId: attached.dbId, proposalIds: [] }]);
      // 15 updates: too few to be expected in the window after
      // (`MIN_EXPECTED_CALLS`), so it leaves them out — a sub-0.1 ms write's
      // p95 is noise.
      for (const t of TABLES) {
        await read(t, 40);
        await update(t, 15);
      }
      expect(await byStatus(40)).toBe(0);
      const [observed] = await observeDue(deps, t0 + OBSERVE_WINDOW_SEC);
      const ids = observed?.proposalIds ?? [];
      const retypes = await listProposals(d1, attached.dbId, "user_synth").then((ps) =>
        ps.filter((p) => ids.includes(p.id) && p.kind === "retype_column"),
      );
      expect(retypes.map((p) => `${p.table}.${"column" in p ? p.column : ""}`).sort()).toEqual([
        "orders.status",
        "parcels.status",
        "tickets.status",
      ]);
      const text = await column();
      for (const p of retypes) {
        const r = await decideProposal(deps, {
          id: p.id,
          tenantId: "user_synth",
          decidedBy: "sk_mcp:synth",
          verb: "apply",
        });
        expect(r).toMatchObject({ ok: true, proposal: { status: "applied" } });
      }
      const enumed = await column();
      expect(enumed.map((c) => c.type.startsWith("nlqdb_"))).toEqual([true, true, true]);

      // The window: the reads rerun; `parcels`' with JIT forced — the injected
      // regression — and every one of `tickets`' by-status reads fails.
      await read("orders", 40);
      await read("tickets", 40);
      expect(await byStatus(40)).toBe(40);
      for (const knob of ["jit_above_cost", "jit_inline_above_cost", "jit_optimize_above_cost"]) {
        await app.unsafe(`SET ${knob} = 0`, []);
      }
      await read("parcels", 40);
      await app.unsafe("RESET ALL", []);
      const applied = await d1
        .prepare("SELECT max(decided_at) AS at FROM dba_changes WHERE kind = 'retype_column'")
        .first<{ at: number }>();
      const nowSec = applied?.at ?? 0;
      // The first tick past one observe window judges only failing
      // statements: `tickets` is restored then, not 72 h in; the others wait.
      const early = await verifyDue(deps, nowSec + OBSERVE_WINDOW_SEC - 1);
      const first = await verifyDue(deps, nowSec + OBSERVE_WINDOW_SEC);
      const verdicts = [...first, ...(await verifyDue(deps, nowSec + VERIFY_WINDOW_SEC))];
      const restoredAfterH = (OBSERVE_WINDOW_SEC / 3600).toFixed(0);
      const byTable = new Map(
        retypes.map((p) => [p.table, verdicts.find((v) => v.id === p.id)?.verification]),
      );
      expect(early).toEqual([]);
      expect(first.map((v) => byTable.get("tickets") === v.verification)).toEqual([true]);
      const orders = byTable.get("orders");
      const parcels = byTable.get("parcels");
      const tickets = byTable.get("tickets");
      // biome-ignore lint/suspicious/noConsole: the kind-3 reading belongs in the CI log
      console.log(
        `Kind 3 through the jobs (synthetic): 3 retypes proposed by dba_observe, applied by the verb; orders ${text[0]?.mb} → ${enumed[0]?.mb} MB; dba_verify kept 1 ${JSON.stringify(orders)}, restored 1 on the injected read regression ${JSON.stringify(parcels)} and 1 whose varchar-typed reads all failed, ${restoredAfterH} h after its apply (was 72 h) ${JSON.stringify(tickets)}`,
      );
      expect(orders).toMatchObject({ verdict: "keep" });
      expect(parcels).toMatchObject({ verdict: "revert" });
      expect(tickets).toMatchObject({ verdict: "revert", afterCalls: 0 });
      const { results: rows } = await d1
        .prepare(
          `SELECT table_name AS t, status FROM dba_changes WHERE id IN (${ids.join(",")}) AND kind = 'retype_column'`,
        )
        .all<{ t: string; status: string }>();
      expect(Object.fromEntries(rows.map((r) => [r.t, r.status]))).toEqual({
        orders: "applied",
        parcels: "reverted",
        tickets: "reverted",
      });
      expect((await column()).map((c) => c.type)).toEqual([enumed[0]?.type, "text", "text"]);
      // Restored, the app's reads run again.
      expect(await byStatus(4)).toBe(0);
    } finally {
      await app.end();
      await sql.end();
      await admin.unsafe("DROP DATABASE IF EXISTS attach_retype WITH (FORCE)");
      await admin.end();
    }
  }, 90_000);
});

describe("judgedFingerprints", () => {
  it("keeps a retype's watched statements' counters at apply, so a failed one's stale queryid reads no calls after it", () => {
    const e = (fingerprint: string) => ({
      fingerprint,
      query: `SELECT ${fingerprint}`,
      calls: 1,
      meanMs: 1,
      p95EstimateMs: 1,
    });
    const retype = {
      kind: "retype_column",
      evidence: { reads: [e("r")], writes: [e("w")], watched: [e("s")] },
    } as unknown as Proposal;
    expect(judgedFingerprints(retype)).toEqual(["r", "w", "s"]);
    // A row stored before `watched` existed.
    const stored = { kind: "retype_column", evidence: { reads: [e("r")], writes: [] } };
    expect(judgedFingerprints(stored as unknown as Proposal)).toEqual(["r"]);
  });
});

describe("verifyDue on rows it can't reach", () => {
  it("tries the untried rows before retrying a failed one, so failures never hold the batch", async () => {
    const d1 = sqliteD1();
    await d1
      .prepare(
        "INSERT INTO databases (id, tenant_id, engine, connection_secret_ref, connection_blob, schema_hash, schema_text, synthetic, created_at, updated_at, last_queried_at) VALUES ('db_gone', 'user_synth', 'postgres', 'byo', NULL, 'h', '', 0, 0, 0, 0)",
      )
      .run();
    const p = createIndexProposal({
      tier: 1,
      schema: "public",
      table: "posts",
      columns: ["title"],
      reason: "r",
      evidence: {
        rowEstimate: 1,
        tableBytes: 1,
        workload: { fingerprint: "1", calls: 1, meanMs: 1, p95EstimateMs: 1 },
      },
    });
    for (let i = 0; i < 6; i++) await proposalStatement(d1, "db_gone", p).run();
    await d1
      .prepare("UPDATE dba_changes SET status = 'applied', decided_at = 0, verify_from = '{}'")
      .run();
    const deps = {
      resolve: async () => [],
      kek: "test-kek-this-is-a-high-entropy-string-aaaa",
      d1,
      randomSuffix: () => "x",
      buildClickhouseQuery: () => async () => ({ rows: [] }),
      buildPostgresQuery: () => {
        throw new Error("unreachable");
      },
    };
    const tried = async () =>
      (
        await d1
          .prepare("SELECT verify_tried_at AS t FROM dba_changes ORDER BY id")
          .all<{ t: number | null }>()
      ).results.map((r) => r.t);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await verifyDue(deps, VERIFY_WINDOW_SEC + 1)).toEqual([]);
    expect(await tried()).toEqual([...Array(5).fill(VERIFY_WINDOW_SEC + 1), null]);
    expect(await verifyDue(deps, VERIFY_WINDOW_SEC + 2)).toEqual([]);
    expect((await tried())[5]).toBe(VERIFY_WINDOW_SEC + 2);
    quiet.mockRestore();
  });
});

describe("observeDue on DBs it can't read", () => {
  it("keeps no baseline for a failed DB, tries the untried one next tick, and holds off the rest for a window", async () => {
    const d1 = sqliteD1();
    for (let i = 0; i < 6; i++) {
      await d1
        .prepare(
          "INSERT INTO databases (id, tenant_id, engine, connection_secret_ref, connection_blob, schema_hash, schema_text, synthetic, created_at, updated_at, last_queried_at) VALUES (?, 'user_synth', 'postgres', ?, 'not-a-sealed-blob', 'h', '', 0, 0, 0, 0)",
        )
        .bind(`db_${i}`, BYO_SECRET_REF_SENTINEL)
        .run();
    }
    const deps = {
      resolve: async () => [],
      kek: "test-kek-this-is-a-high-entropy-string-aaaa",
      d1,
      buildPostgresQuery: () => {
        throw new Error("unreachable");
      },
    };
    const rows = async () =>
      (
        await d1
          .prepare("SELECT observed_at AS t, observe_from AS b FROM databases ORDER BY id")
          .all<{ t: number | null; b: string | null }>()
      ).results;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const t0 = OBSERVE_WINDOW_SEC;
    expect(await observeDue(deps, t0)).toEqual([]);
    expect((await rows()).map((r) => r.t)).toEqual([...Array(5).fill(t0), null]);
    expect(await observeDue(deps, t0 + 1)).toEqual([]);
    expect((await rows()).map((r) => r.t)).toEqual([...Array(5).fill(t0), t0 + 1]);
    expect(await observeDue(deps, t0 + 2)).toEqual([]); // the failed five wait a window
    expect((await rows()).every((r) => r.b === null)).toBe(true);
    // No KEK: nothing is tried, so no DB is pushed back.
    expect(await observeDue({ ...deps, kek: undefined }, t0 + OBSERVE_WINDOW_SEC)).toEqual([]);
    expect((await rows())[0]?.t).toBe(t0);
    quiet.mockRestore();
  });
});
