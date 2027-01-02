// The two verbs (`GLOBAL-043` item 5): `apply` and `reject` on one proposal
// the attach door recorded. Each records who decided and when on the proposal's
// ledger row; a reject also records the reason given. Every door (API, CLI,
// MCP, web) calls this one function.
//
// A verb flips the row out of `proposed` with a compare-and-set before it
// touches the user's DB, so two concurrent applies run the DDL once. A failed
// apply puts the row back to `proposed`: `applyProposal` has already tried to
// clear any half-built index (a dropped socket can leave one behind).
// Repeating the verb that decided a row returns that row (`SK-IDEMP-004`); the
// other verb is refused.
//
// On a D1 the DDL runs over the REST client (`applyD1Proposal`) with the
// sealed token triple; no counters are kept: Cloudflare keeps the query
// insights, so verify reads the hours after the apply (`verifyD1Applied`) —
// a `drop_index` re-read on its table's texts from the window it was proposed in.
//
// A Postgres apply also keeps the cumulative counters of the fingerprints its
// verify judges (`verify_from`, by fingerprint: a `create_index`'s one, a
// `drop_index`'s, `tune_autovacuum`'s or `retype_column`'s table reads and
// writes — a retype's matched again by text, `judgeRetyped`); `verifyDue`
// (the `dba_verify` job) diffs them against a fresh read once the window has
// passed — the p95 re-read and auto-revert, `verifyApplied`.

import {
  applyD1Proposal,
  applyProposal,
  type D1Proposal,
  type D1Target,
  d1RestBatch,
  isD1ProposalDdl,
  judgeApplied,
  judgeD1Applied,
  type PostgresQueryFn,
  type Proposal,
  readD1QueryInsights,
  type StatementCounters,
  snapshotPostgresStatements,
  statementWindow,
  type Verification,
  validateByoConnection,
  verifyApplied,
  verifyD1Applied,
  verifyFailing,
} from "@nlqdb/db";
import type { ConnectByoDeps } from "./db-connect/connect.ts";
import { openSecret } from "./secret-envelope.ts";

export type DecideDeps = Pick<
  ConnectByoDeps,
  "resolve" | "kek" | "d1" | "buildPostgresQuery" | "buildD1Batch" | "readD1Insights"
>;

export type DecideArgs = { id: number; tenantId: string; decidedBy: string } & (
  | { verb: "apply" }
  | { verb: "reject"; reason: string | null }
);

export type DecidedProposal = {
  id: number;
  dbId: string;
  status: "applied" | "rejected";
  decidedBy: string;
  decidedAt: number;
  rejectReason: string | null;
};

export type DecideResult =
  | { ok: true; proposal: DecidedProposal; replayed: boolean }
  | { ok: false; code: "proposal_not_found" | "sealing_unconfigured" }
  | { ok: false; code: "apply_failed"; cause: unknown }
  | { ok: false; code: "proposal_decided"; status: "applied" | "rejected" | "reverted" };

// `SK-HDC-010`'s bound for index DDL; `CONCURRENTLY` can't run in a
// transaction, so it is set on the session before the build.
const INDEX_DDL_TIMEOUT = "SET statement_timeout = '600s'";

type Row = {
  id: number;
  dbId: string;
  engine: string;
  status: "proposed" | "applied" | "rejected" | "reverted";
  proposal: string;
  blob: string | null;
  decidedBy: string | null;
  decidedAt: number | null;
  rejectReason: string | null;
};

function readRow(d1: D1Database, id: number, tenantId: string): Promise<Row | null> {
  return d1
    .prepare(
      "SELECT c.id, c.database_id AS dbId, d.engine, c.status, c.proposal, d.connection_blob AS blob, c.decided_by AS decidedBy, c.decided_at AS decidedAt, c.reject_reason AS rejectReason FROM dba_changes c JOIN databases d ON d.id = c.database_id WHERE c.id = ? AND d.tenant_id = ? AND c.proposal IS NOT NULL",
    )
    .bind(id, tenantId)
    .first<Row>();
}

function decided(row: Row): DecidedProposal {
  return {
    id: row.id,
    dbId: row.dbId,
    status: row.status as DecidedProposal["status"],
    decidedBy: row.decidedBy ?? "",
    decidedAt: row.decidedAt ?? 0,
    rejectReason: row.rejectReason,
  };
}

export async function decideProposal(deps: DecideDeps, args: DecideArgs): Promise<DecideResult> {
  const row = await readRow(deps.d1, args.id, args.tenantId);
  if (!row) return { ok: false, code: "proposal_not_found" };
  const target = args.verb === "apply" ? "applied" : "rejected";
  if (row.status === target) return { ok: true, proposal: decided(row), replayed: true };
  if (row.status !== "proposed") return { ok: false, code: "proposal_decided", status: row.status };
  if (args.verb === "apply" && !deps.kek) return { ok: false, code: "sealing_unconfigured" };
  const proposal = JSON.parse(row.proposal) as Proposal;
  if (args.verb === "apply") await validate(row.id, proposal, row.engine);

  const claim = await deps.d1
    .prepare(
      "UPDATE dba_changes SET status = ?, decided_by = ?, decided_at = unixepoch(), reject_reason = ? WHERE id = ? AND status = 'proposed'",
    )
    .bind(target, args.decidedBy, args.verb === "reject" ? args.reason : null, args.id)
    .run();
  if (!claim.meta.changes) {
    // Another call decided it between the read and the claim.
    const now = await readRow(deps.d1, args.id, args.tenantId);
    if (now?.status === target) return { ok: true, proposal: decided(now), replayed: true };
    return {
      ok: false,
      code: "proposal_decided",
      status: now?.status === "applied" || now?.status === "reverted" ? now.status : "rejected",
    };
  }

  if (args.verb === "apply") {
    let from: VerifyFrom | null;
    try {
      from = await applyOn(deps, row, proposal);
    } catch (cause) {
      await deps.d1
        .prepare(
          "UPDATE dba_changes SET status = 'proposed', decided_by = NULL, decided_at = NULL WHERE id = ? AND status = 'applied'",
        )
        .bind(args.id)
        .run();
      return { ok: false, code: "apply_failed", cause };
    }
    // After the catch: the index is built, so a D1 blip here must not return
    // the row to `proposed`. Without it, verify judges the row unmeasured.
    if (from) {
      await deps.d1
        .prepare("UPDATE dba_changes SET verify_from = ? WHERE id = ?")
        .bind(JSON.stringify(from), args.id)
        .run()
        .catch(() => {});
    }
  }
  const now = await readRow(deps.d1, args.id, args.tenantId);
  return now
    ? { ok: true, proposal: decided(now), replayed: false }
    : { ok: false, code: "proposal_not_found" };
}

// `GLOBAL-043` item 7: only a proposal kind's own verbs run under the owner role.
async function validate(id: number, proposal: Proposal, engine: string): Promise<void> {
  if (engine === "d1") {
    d1Proposal(id, proposal);
    return;
  }
  const { validateProposalDdl } = await import("./ask/sql-validate-ddl.ts");
  const v = validateProposalDdl(proposal);
  if (!v.ok) throw new Error(`proposal ${id} failed the DDL validator: ${v.reason}`);
}

function d1Proposal(id: number, proposal: Proposal): D1Proposal {
  if (!isD1ProposalDdl(proposal)) throw new Error(`proposal ${id} failed the D1 DDL check`);
  return proposal;
}

// Opens the sealed URL, re-guards its host (`GLOBAL-035`, DNS may have moved
// since attach) and hands `fn` a socket closed in `finally`. Also the
// `dba_observe` job's way in (`dba-observe.ts`).
export async function onAttached<T>(
  deps: DecideDeps,
  row: { dbId: string; blob: string | null },
  fn: (query: PostgresQueryFn) => Promise<T>,
): Promise<T> {
  if (!row.blob) throw new Error("attached row has no connection_blob");
  const url = await openSecret(row.blob, {
    kek: deps.kek as string,
    context: `dbconn:${row.dbId}`,
  });
  const v = await validateByoConnection("postgres", url, deps.resolve);
  if (!v.ok) throw new Error(v.message);
  const conn = deps.buildPostgresQuery(url);
  try {
    await conn.query(INDEX_DDL_TIMEOUT, []);
    return await fn(conn.query);
  } finally {
    await conn.close();
  }
}

// An attached D1's sealed (account, database, token) and its REST client;
// also the `dba_observe` job's way in.
export async function attachedD1(deps: DecideDeps, row: { dbId: string; blob: string | null }) {
  if (!row.blob) throw new Error("attached row has no connection_blob");
  const target = JSON.parse(
    await openSecret(row.blob, { kek: deps.kek as string, context: `dbconn:${row.dbId}` }),
  ) as D1Target;
  return { target, batch: (deps.buildD1Batch ?? d1RestBatch)(target) };
}

// Each judged fingerprint's counters at apply: the start of its verify window.
type VerifyFrom = Record<string, StatementCounters>;

// The fingerprints verify judges the proposal on. A retype's watched ones
// count too: without their counters at apply, a failed one's stale queryid
// would read as calls made after it (`statementWindow`). A row stored before
// run 379 carries no `watched`.
export function judgedFingerprints(proposal: Proposal): string[] {
  if (proposal.kind !== "create_index") {
    const watched = proposal.kind === "retype_column" ? (proposal.evidence.watched ?? []) : [];
    return [...proposal.evidence.reads, ...proposal.evidence.writes, ...watched].map(
      (w) => w.fingerprint,
    );
  }
  const fingerprint = proposal.evidence.workload?.fingerprint;
  return fingerprint ? [fingerprint] : [];
}

// Runs the proposal's DDL, then reads its judged fingerprints' counters. Null
// when it names none (catalog tier), the DB is a D1, or `pg_stat_statements`
// can't be read: the apply stands, verify says unmeasured.
async function applyOn(deps: DecideDeps, row: Row, proposal: Proposal): Promise<VerifyFrom | null> {
  if (row.engine === "d1") {
    await applyD1Proposal((await attachedD1(deps, row)).batch, d1Proposal(row.id, proposal));
    return null;
  }
  return onAttached(deps, row, async (query) => {
    await applyProposal(query, proposal);
    const fingerprints = judgedFingerprints(proposal);
    if (!fingerprints.length) return null;
    const snapshot = await snapshotPostgresStatements(query, proposal.schema).catch(() => null);
    if (!snapshot) return null;
    // Not run since the last stats reset: the window counts from zero.
    const zero = { query: "", calls: 0, totalMs: 0, sumSquaresMs: 0, rows: 0 };
    return Object.fromEntries(
      fingerprints.map((fp) => [fp, { ...(snapshot.get(fp) ?? zero), query: "" }]),
    );
  });
}

// D1 keeps query insights 31 days; a window starts a day inside that.
export const D1_RETENTION_SEC = 30 * 24 * 3600;
// An ISO hour, the unit D1's analytics filter on.
export const isoHour = (sec: number) => `${new Date(sec * 1000).toISOString().slice(0, 13)}:00:00Z`;

// One day: an observe window spans the app's daily cycle.
export const OBSERVE_WINDOW_SEC = 24 * 3600;
// `GLOBAL-043` item 7: 72 h on both engines until the spike measures when each
// engine's counters settle.
export const VERIFY_WINDOW_SEC = 72 * 3600;
// Rows per tick: each opens a socket to a user's DB (Workers' subrequest cap).
const VERIFY_BATCH = 5;

type DueRow = {
  id: number;
  dbId: string;
  engine: string;
  decidedAt: number;
  proposal: string;
  verifyFrom: string | null;
  blob: string | null;
};

// Judges each applied proposal whose window has passed and records the
// verdict; a regression has already been reverted by `verifyApplied` (on a D1,
// `verifyD1Applied`) when its row turns `reverted`. A Postgres retype is also
// checked each tick from one observe window after its apply for statements
// the enum makes fail (`verifyFailing`): one restores it then, instead of
// leaving the app's requests failing to the window's end; none leaves it due.
// A row whose DB can't be reached, or whose early check found nothing, stays
// due behind the rows not yet tried (`verify_tried_at`), so it never holds
// the batch.
export async function verifyDue(
  deps: DecideDeps,
  nowSec: number,
): Promise<{ id: number; verification: Verification }[]> {
  const windowEnd = nowSec - VERIFY_WINDOW_SEC;
  const { results } = await deps.d1
    .prepare(
      "SELECT c.id, c.database_id AS dbId, d.engine, c.decided_at AS decidedAt, c.proposal, c.verify_from AS verifyFrom, d.connection_blob AS blob FROM dba_changes c JOIN databases d ON d.id = c.database_id WHERE c.status = 'applied' AND c.proposal IS NOT NULL AND c.verified_at IS NULL AND (c.decided_at <= ? OR (c.kind = 'retype_column' AND d.engine = 'postgres' AND c.decided_at <= ?)) ORDER BY COALESCE(c.verify_tried_at, 0), c.decided_at, c.id LIMIT ?",
    )
    .bind(windowEnd, nowSec - OBSERVE_WINDOW_SEC, VERIFY_BATCH)
    .all<DueRow>();
  const verified: { id: number; verification: Verification }[] = [];
  for (const row of results) {
    try {
      const verification =
        row.engine === "d1"
          ? await verifyD1Row(deps, row, nowSec)
          : await verifyRow(deps, row, row.decidedAt > windowEnd);
      if (!verification) {
        await deps.d1
          .prepare("UPDATE dba_changes SET verify_tried_at = ? WHERE id = ?")
          .bind(nowSec, row.id)
          .run();
        continue;
      }
      await deps.d1
        .prepare(
          "UPDATE dba_changes SET verification = ?, verified_at = unixepoch(), status = ? WHERE id = ? AND verified_at IS NULL",
        )
        .bind(
          JSON.stringify(verification),
          verification.verdict === "revert" ? "reverted" : "applied",
          row.id,
        )
        .run();
      verified.push({ id: row.id, verification });
    } catch (err) {
      await deps.d1
        .prepare("UPDATE dba_changes SET verify_tried_at = ? WHERE id = ?")
        .bind(nowSec, row.id)
        .run()
        .catch(() => {});
      console.error(
        JSON.stringify({
          msg: "dba_verify_failed",
          id: row.id,
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  return verified;
}

// `early`: inside the window, so only a retype's failing statements are judged.
async function verifyRow(
  deps: DecideDeps,
  row: DueRow,
  early: boolean,
): Promise<Verification | null> {
  const proposal = JSON.parse(row.proposal) as Proposal;
  if (early && proposal.kind !== "retype_column") return null;
  const fingerprints = judgedFingerprints(proposal);
  if (proposal.kind === "create_index" && !fingerprints.length) return judgeApplied(proposal, []);
  if (!row.verifyFrom) {
    return { verdict: "unmeasured", reason: "no counters kept at apply" };
  }
  if (!deps.kek) throw new Error("sealing unconfigured");
  await validate(row.id, proposal, "postgres");
  const kept = JSON.parse(row.verifyFrom) as VerifyFrom | StatementCounters;
  // A `create_index` applied before `verify_from` was keyed kept its one
  // fingerprint's counters bare, some before `rows` was counted (read as 0;
  // verify judges p95 only).
  const from = ("calls" in kept ? { [fingerprints[0] as string]: kept } : kept) as VerifyFrom;
  const before = new Map(
    Object.entries(from).map(([fp, c]): [string, StatementCounters] => [
      fp,
      { ...c, rows: c.rows ?? 0 },
    ]),
  );
  return onAttached(deps, row, async (query) => {
    const window = statementWindow(
      before,
      await snapshotPostgresStatements(query, proposal.schema),
    );
    return early && proposal.kind === "retype_column"
      ? verifyFailing(query, proposal, window)
      : verifyApplied(query, proposal, window);
  });
}

// The insights from the first full hour after the apply to this one: the
// apply's own hour mixes unindexed runs in. A row kept due past D1's retention
// (its DB unreachable) reads from the oldest hour D1 still keeps. A Tier 0 row
// names no query text, so it is judged without a request.
async function verifyD1Row(deps: DecideDeps, row: DueRow, nowSec: number): Promise<Verification> {
  const proposal = JSON.parse(row.proposal) as Proposal;
  if (proposal.kind === "create_index" && !proposal.evidence.d1Workload) {
    return judgeD1Applied(proposal, []);
  }
  if (!deps.kek) throw new Error("sealing unconfigured");
  const d1 = d1Proposal(row.id, proposal);
  const { target, batch } = await attachedD1(deps, row);
  const since = Math.max(row.decidedAt + 3600, nowSec - D1_RETENTION_SEC);
  const window = { since: isoHour(since), until: isoHour(nowSec) };
  const insights = await (deps.readD1Insights ?? readD1QueryInsights)(target, window);
  return verifyD1Applied(batch, d1, insights);
}
