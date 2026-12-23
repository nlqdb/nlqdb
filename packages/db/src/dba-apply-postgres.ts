// Apply → verify → auto-revert for an attached Postgres (`GLOBAL-043` items 4
// and 7, Tier 3): the loop's last three steps on one proposal. The caller
// (the doors, a later item-1a slice) records the outcome in the ledger.
//
// Verify re-reads the proposal's own fingerprint over a window after the
// apply and compares its p95 estimate with the one the proposal was made on.
// More than 10 % worse reverts — always, whoever approved the apply; the
// inverse is the one stored on the proposal, never re-derived.

import { OWNS_AUTOVACUUM } from "./dba-observe-postgres-autovacuum.ts";
import type { FingerprintWindow } from "./dba-observe-postgres-workload.ts";
import type {
  AutovacuumProposal,
  CreateIndexProposal,
  DropIndexProposal,
  Proposal,
  WorkloadEvidence,
} from "./dba-proposal.ts";
import { withDbaSpan } from "./dba-span.ts";
import type { PostgresQueryFn } from "./postgres.ts";

// `GLOBAL-043` item 7's regression bound (after > before × 1.1 reverts).
export const REGRESSION_BOUND = 1.1;

// Nothing to compare: a catalog-tier proposal names no query, or the window
// never ran it. Kept, and claims no delta.
type Unmeasured = { verdict: "unmeasured"; reason: string };

export type PostgresVerification =
  | { verdict: "keep" | "revert"; fingerprint: string; beforeP95Ms: number; afterP95Ms: number }
  | Unmeasured;

// A D1 query text: its analytics keep no percentile, so mean time and rows
// read per run (`judgeD1Applied`).
export type D1Verification =
  | {
      verdict: "keep" | "revert";
      query: string;
      beforeMeanMs: number;
      afterMeanMs: number;
      beforeRowsRead: number;
      afterRowsRead: number;
      // A drop's write: the rows written per run it saved (`judgeD1Dropped`).
      beforeRowsWritten?: number;
      afterRowsWritten?: number;
    }
  | Unmeasured;

export type Verification = PostgresVerification | D1Verification;

// Pure: the verdict for an applied proposal over the window after its apply.
export function judgeApplied(
  proposal: CreateIndexProposal,
  after: FingerprintWindow[],
): PostgresVerification {
  const target = proposal.evidence.workload;
  if (!target) return { verdict: "unmeasured", reason: "no fingerprint (catalog tier)" };
  const now = after.find((w) => w.fingerprint === target.fingerprint);
  if (!now) return { verdict: "unmeasured", reason: "fingerprint did not run in the window" };
  return {
    verdict: now.p95EstimateMs > target.p95EstimateMs * REGRESSION_BOUND ? "revert" : "keep",
    fingerprint: target.fingerprint,
    beforeP95Ms: target.p95EstimateMs,
    afterP95Ms: now.p95EstimateMs,
  };
}

// The proposals the Postgres loop applies: the ledger's union and the kinds
// still proven by direct call before they join it.
export type PostgresProposal = Proposal | AutovacuumProposal;

// Pure: the verdict on a table-level change from the fingerprints of its table
// that ran in both windows: any `guard` fingerprint more than 10 % slower
// reverts (the worst one is reported); otherwise it is kept on its heaviest
// `gain` fingerprint — what the change was for — or, with none rerun, its
// heaviest guard.
function judgeOnTable(
  guard: WorkloadEvidence[],
  gain: WorkloadEvidence[],
  after: FingerprintWindow[],
): PostgresVerification {
  const now = new Map(after.map((w) => [w.fingerprint, w]));
  // Each fingerprint that reran, heaviest first in the window after.
  const rerun = (side: WorkloadEvidence[]) =>
    side
      .flatMap((b) => {
        const a = now.get(b.fingerprint);
        return a ? [{ b, a }] : [];
      })
      .sort((x, y) => y.a.calls - x.a.calls);
  const guarded = rerun(guard);
  const ratio = ({ a, b }: (typeof guarded)[number]) => a.p95EstimateMs / b.p95EstimateMs;
  const worst = guarded
    .filter((r) => r.a.p95EstimateMs > r.b.p95EstimateMs * REGRESSION_BOUND)
    .sort((x, y) => ratio(y) - ratio(x))[0];
  const shown = worst ?? rerun(gain)[0] ?? guarded[0];
  if (!shown) {
    return { verdict: "unmeasured", reason: "no fingerprint of its table ran in both windows" };
  }
  return {
    verdict: worst ? "revert" : "keep",
    fingerprint: shown.b.fingerprint,
    beforeP95Ms: shown.b.p95EstimateMs,
    afterP95Ms: shown.a.p95EstimateMs,
  };
}

// Pure: a `drop_index` verdict. Its reads guard — the index may have served
// one the window missed — and its writes are the upkeep it saved.
export function judgeDropped(
  proposal: DropIndexProposal,
  after: FingerprintWindow[],
): PostgresVerification {
  const { reads, writes } = proposal.evidence;
  return judgeOnTable(reads, writes, after);
}

// Pure: a `tune_autovacuum` verdict. The extra vacuum work can slow reads and
// writes alike, so both guard; the reads, no longer wading through dead rows,
// are the gain.
export function judgeTuned(
  proposal: AutovacuumProposal,
  after: FingerprintWindow[],
): PostgresVerification {
  const { reads, writes } = proposal.evidence;
  return judgeOnTable([...reads, ...writes], reads, after);
}

// Runs the proposal's DDL. A failed `CONCURRENTLY` build leaves an invalid
// index under the proposal's name, so its inverse clears it before the error
// is rethrown — except when the name was already taken (42P07): that index
// isn't this apply's to drop. A failed drop is only rethrown: the index is
// still there (at worst marked invalid, which a retried drop clears), so
// building it again would fail on its taken name.
export function applyProposal(query: PostgresQueryFn, proposal: PostgresProposal): Promise<void> {
  return withDbaSpan("db.apply", `apply_${proposal.kind}`, proposal.schema, async () => {
    if (proposal.kind === "tune_autovacuum") await assertNoOwnAutovacuum(query, proposal);
    try {
      await query(proposal.ddl, []);
    } catch (err) {
      const taken = (err as { code?: unknown }).code === "42P07";
      if (proposal.kind === "create_index" && !taken) await query(proposal.inverse, []);
      throw err;
    }
  });
}

// A tune's `RESET` is its exact inverse only while the table has no setting
// of its own; the owner may have set one since the observe window.
const OWNS_AUTOVACUUM_SQL = `
SELECT 1 FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname = $2 AND ${OWNS_AUTOVACUUM}`;

async function assertNoOwnAutovacuum(query: PostgresQueryFn, proposal: AutovacuumProposal) {
  const { rows } = await query(OWNS_AUTOVACUUM_SQL, [proposal.schema, proposal.table]);
  if (rows.length) {
    throw new Error(
      `${proposal.schema}.${proposal.table} has its own autovacuum setting now; not applied, so the owner's choice stands.`,
    );
  }
}

// After the apply the owner may have set the scale factor by hand; `RESET`
// would erase their value, not nlqdb's.
const STILL_TUNED_SQL = `
SELECT 1 FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname = $2 AND c.reloptions @> ARRAY[$3::text]`;

async function assertStillTuned(query: PostgresQueryFn, proposal: AutovacuumProposal) {
  const own = `autovacuum_vacuum_scale_factor=${proposal.scaleFactor.to}`;
  const { rows } = await query(STILL_TUNED_SQL, [proposal.schema, proposal.table, own]);
  if (!rows.length) {
    throw new Error(
      `${proposal.schema}.${proposal.table}'s autovacuum scale factor changed since the tune; not reset, so the owner's choice stands.`,
    );
  }
}

// Judges an applied proposal and, on a regression, runs its inverse before
// returning — the revert is part of verify, so no caller can skip it. A drop's
// inverse is a `CONCURRENTLY` rebuild: one that fails past its catalog entry
// leaves an invalid index under the name, so its drop clears it before the
// error is rethrown — else the `dba_verify` job's retry would hit the taken
// name (42P07) forever. Only an index the catalog marks invalid is dropped: a
// rebuild that failed before its name check (a lock timeout, a lost
// connection) may find a valid index the app made since, never nlqdb's to
// drop. A 42P07 is an index nlqdb didn't build — invalid too while the app's
// own `CONCURRENTLY` build runs: never dropped.
export function verifyApplied(
  query: PostgresQueryFn,
  proposal: PostgresProposal,
  after: FingerprintWindow[],
): Promise<PostgresVerification> {
  return withDbaSpan("db.verify", `verify_${proposal.kind}`, proposal.schema, async (span) => {
    const v =
      proposal.kind === "drop_index"
        ? judgeDropped(proposal, after)
        : proposal.kind === "tune_autovacuum"
          ? judgeTuned(proposal, after)
          : judgeApplied(proposal, after);
    span.setAttribute("nlqdb.dba.verdict", v.verdict);
    if (v.verdict !== "revert") return v;
    if (proposal.kind === "tune_autovacuum") await assertStillTuned(query, proposal);
    try {
      await query(proposal.inverse, []);
    } catch (err) {
      const taken = (err as { code?: unknown }).code === "42P07";
      if (proposal.kind === "drop_index" && !taken) {
        await clearInvalidIndex(query, proposal).catch(() => {});
      }
      throw err;
    }
    return v;
  });
}

// A failed rebuild's leftover: the index under the drop's name, if the catalog
// marks it invalid. None (the build failed before its catalog entry) or a
// valid one is left as it is.
const INVALID_INDEX_SQL = `
SELECT 1 FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname = $2 AND NOT i.indisvalid`;

async function clearInvalidIndex(query: PostgresQueryFn, proposal: DropIndexProposal) {
  const { rows } = await query(INVALID_INDEX_SQL, [proposal.schema, proposal.index]);
  if (rows.length) await query(proposal.ddl, []);
}
