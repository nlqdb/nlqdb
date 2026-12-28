// The Postgres spike's ONE applied index (`GLOBAL-043` item 10, roadmap item
// 1b): CI's `spike-attach` job runs this step on every run, and it moves the
// spike one state forward at most. No index yet → apply the heaviest Tier 1
// proposal `CONCURRENTLY` in a low-load moment. Applied → re-read its
// fingerprint since the apply, and once `VERIFY_WINDOW_SEC` has passed judge
// it with the loop's own verify, which runs the stored inverse on a regression
// (KPI C). One index ever: once an nlqdb `CREATE INDEX` is in the DB's
// statement history and no nlqdb index stands, the step is spent.
//
// The spike keeps no ledger (CI holds no D1 to write), so the counters at the
// apply, the proposal, its verdict and a daily read of the counters ride on
// the index's own `COMMENT` — the inverse drops them with the index. The
// daily reads give each run the fingerprint's latest window, which a verdict
// judged once on the cumulative window since the apply can't show. Remove
// this module when the spike's verdict is recorded.

import {
  APP_CODE_NAMES_SQL,
  appCodeNames,
  applyProposal,
  type CreateIndexProposal,
  type FingerprintWindow,
  judgeApplied,
  namesAppCode,
  type PostgresQueryFn,
  type StatementCounters,
  snapshotPostgresStatements,
  statementsRelation,
  statementWindow,
  type Verification,
  verifyApplied,
} from "@nlqdb/db";
import { VERIFY_WINDOW_SEC } from "../dba-verbs.ts";

const NOTE_PREFIX = "nlqdb spike apply: ";

type Counters = Omit<StatementCounters, "query">;

// One stored read: the fingerprint's counters and the index's scans at `at`.
export type SpikeRead = Counters & { at: number; idxScan: number };

export type SpikeNote = {
  appliedAt: number;
  verifyFrom: Counters;
  proposal: CreateIndexProposal;
  verification?: Verification;
  reads?: SpikeRead[];
};

// The fingerprint over the window since a stored read at least a day old.
export type LatestWindow = {
  sinceSec: number;
  // Null when the fingerprint hasn't run in it.
  window: FingerprintWindow | null;
  idxScans: number;
};

// A read is stored at most once per this, so the latest window spans 20–40 h
// however often CI runs; the note keeps the last `MAX_READS`.
export const READ_EVERY_SEC = 20 * 3600;
const MAX_READS = 14;

export type SpikeStep =
  | { step: "deferred"; reason: string }
  | { step: "spent"; reason: string }
  | { step: "applied"; note: SpikeNote }
  | {
      step: "measured";
      ageSec: number;
      valid: boolean;
      note: SpikeNote;
      // The fingerprint since the apply; null when it hasn't run since.
      after: FingerprintWindow | null;
      // Null until a read is stored (the first run after this field shipped).
      latest: LatestWindow | null;
      // Whether the fingerprint's generic plan scans the index; null when it
      // isn't planned (a multi-statement text, one naming app code, or an
      // error the server sent).
      planUsesIndex: boolean | null;
      // Set once the window has passed and verify judged it.
      verification?: Verification;
    };

export type SpikeLimits = {
  // Other client backends running a statement right now.
  maxActive: number;
  // An open transaction older than this makes `CONCURRENTLY` wait on it.
  longXactSec: number;
};

const DEFAULT_LIMITS: SpikeLimits = { maxActive: 5, longXactSec: 60 };

const NLQDB_INDEXES_SQL = `
SELECT n.nspname AS schema, c.relname AS name, i.indisvalid AS valid,
       obj_description(c.oid, 'pg_class') AS note,
       coalesce(pg_catalog.pg_stat_get_numscans(c.oid), 0)::float8 AS idx_scan
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relname LIKE 'nlqdb\\_%'`;

// A completed nlqdb build stays in the statement history after its inverse
// dropped the index; a failed build is never recorded, so it can retry.
const historySql = (statements: string) => `
SELECT count(*)::int AS n FROM ${statements} s
WHERE s.dbid = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
  AND s.query ~* '^\\s*CREATE INDEX CONCURRENTLY "?nlqdb_'`;

const LOAD_SQL = `
SELECT count(*) FILTER (WHERE state = 'active')::int AS active,
       count(*) FILTER (WHERE xact_start < now() - make_interval(secs => $1))::int AS long_xacts
FROM pg_catalog.pg_stat_activity
WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()`;

// Session-scoped (`CONCURRENTLY` can't run in a transaction) and reset before
// the socket closes, so a session-mode pooler never hands them on.
const TIMEOUTS = ["SET statement_timeout = '90s'", "SET lock_timeout = '10s'"];
const RESET = ["RESET statement_timeout", "RESET lock_timeout"];

// The heaviest Tier 1 proposal by its fingerprint's total time; Tier 0 names
// no fingerprint, so it has no before/after to measure.
export function pickProposal(proposals: CreateIndexProposal[]): CreateIndexProposal | null {
  const weight = (p: CreateIndexProposal) =>
    (p.evidence.workload?.calls ?? 0) * (p.evidence.workload?.meanMs ?? 0);
  return (
    proposals
      .filter((p) => p.tier === 1 && p.evidence.workload)
      .sort((a, b) => weight(b) - weight(a))[0] ?? null
  );
}

// `query` must be able to write (DDL, `COMMENT`): open it without `readOnly`.
export async function spikeApplyStep(
  query: PostgresQueryFn,
  proposals: CreateIndexProposal[],
  nowSec: number,
  limits: SpikeLimits = DEFAULT_LIMITS,
): Promise<SpikeStep> {
  for (const s of TIMEOUTS) await query(s, []);
  try {
    const { rows: applied } = await query(NLQDB_INDEXES_SQL, []);
    if (applied.length > 1)
      throw new Error(`${applied.length} nlqdb indexes stand; the spike applies one`);
    if (applied[0]) return await measure(query, applied[0], nowSec);

    const { rows: history } = await query(historySql(await statementsRelation(query)), []);
    if (Number(history[0]?.["n"]) > 0)
      return {
        step: "spent",
        reason: "an nlqdb index was built here and is gone (reverted or dropped)",
      };

    const proposal = pickProposal(proposals);
    if (!proposal) return { step: "deferred", reason: "no Tier 1 proposal" };
    const { rows: load } = await query(LOAD_SQL, [limits.longXactSec]);
    const active = Number(load[0]?.["active"]);
    const longXacts = Number(load[0]?.["long_xacts"]);
    if (active > limits.maxActive || longXacts > 0)
      return {
        step: "deferred",
        reason: `busy: ${active} active backends, ${longXacts} transactions open > ${limits.longXactSec} s`,
      };

    try {
      return { step: "applied", note: await apply(query, proposal, nowSec) };
    } catch (err) {
      // 42P07: a concurrent run's build took the name first; it records the note.
      if ((err as { code?: unknown }).code === "42P07")
        return { step: "deferred", reason: "a concurrent run is building the index" };
      throw err;
    }
  } finally {
    for (const s of RESET) await query(s, []).catch(() => {});
  }
}

async function apply(
  query: PostgresQueryFn,
  proposal: CreateIndexProposal,
  nowSec: number,
): Promise<SpikeNote> {
  await applyProposal(query, proposal);
  const fingerprint = proposal.evidence.workload?.fingerprint ?? "";
  const from = (await snapshotPostgresStatements(query, proposal.schema)).get(fingerprint);
  const note: SpikeNote = {
    appliedAt: nowSec,
    // Not run since the last stats reset: the window counts from zero.
    verifyFrom: {
      calls: from?.calls ?? 0,
      totalMs: from?.totalMs ?? 0,
      sumSquaresMs: from?.sumSquaresMs ?? 0,
      rows: from?.rows ?? 0,
    },
    proposal,
  };
  try {
    await writeNote(query, proposal, note);
  } catch (err) {
    // An index with no counters can never be judged: undo it, the build retries.
    await query(proposal.inverse, []);
    throw err;
  }
  return note;
}

// `COMMENT` takes no bind parameters: the server quotes the identifiers and
// the literal (`format`'s `%I` / `%L`).
async function writeNote(query: PostgresQueryFn, proposal: CreateIndexProposal, note: SpikeNote) {
  const { rows } = await query(
    "SELECT format('COMMENT ON INDEX %I.%I IS %L', $1::text, $2::text, $3::text) AS ddl",
    [proposal.schema, indexNameOf(proposal), NOTE_PREFIX + JSON.stringify(note)],
  );
  await query(String(rows[0]?.["ddl"]), []);
}

// The name `createIndexProposal` rendered into the DDL.
function indexNameOf(proposal: CreateIndexProposal): string {
  const quoted = /^CREATE INDEX CONCURRENTLY "((?:[^"]|"")+)"/.exec(proposal.ddl)?.[1];
  if (!quoted) throw new Error("not a Postgres create_index proposal");
  return quoted.replaceAll('""', '"');
}

export function readNote(text: unknown): SpikeNote | null {
  if (typeof text !== "string" || !text.startsWith(NOTE_PREFIX)) return null;
  return JSON.parse(text.slice(NOTE_PREFIX.length)) as SpikeNote;
}

// Pure: the window since the newest stored read at least `READ_EVERY_SEC`
// old (else the oldest), and the reads to store — `now` appended when the
// newest is that old, or when there is none.
export function latestWindow(
  reads: SpikeRead[],
  now: SpikeRead,
  fingerprint: string,
): { latest: LatestWindow | null; reads: SpikeRead[] } {
  const aged = reads.filter((r) => now.at - r.at >= READ_EVERY_SEC);
  const base = aged.at(-1) ?? reads[0];
  const newest = reads.at(-1);
  const stored =
    !newest || now.at - newest.at >= READ_EVERY_SEC ? [...reads, now].slice(-MAX_READS) : reads;
  if (!base) return { latest: null, reads: stored };
  const counters = ({ at: _, idxScan: __, ...c }: SpikeRead) => ({ query: "", ...c });
  const window = statementWindow(
    new Map([[fingerprint, counters(base)]]),
    new Map([[fingerprint, counters(now)]]),
  );
  return {
    latest: {
      sinceSec: now.at - base.at,
      window: window[0] ?? null,
      // A stats reset since the base reads the scans from zero, like the calls.
      idxScans: now.idxScan >= base.idxScan ? now.idxScan - base.idxScan : now.idxScan,
    },
    reads: stored,
  };
}

// Plain `EXPLAIN` (no ANALYZE) executes nothing, but planning can run app code
// (`dba-app-code.ts`), so a text naming any is skipped as Tier 1 skips it; a
// text holding `;` could chain a second statement on this writable
// connection, so it isn't sent either.
async function planUses(query: PostgresQueryFn, text: string, index: string) {
  if (!text || text.includes(";")) return null;
  if (namesAppCode(text, appCodeNames((await query(APP_CODE_NAMES_SQL, [])).rows))) return null;
  try {
    const { rows } = await query(`EXPLAIN (GENERIC_PLAN, FORMAT JSON) ${text}`, []);
    const raw = Object.values(rows[0] ?? {})[0];
    const plan = typeof raw === "string" ? JSON.parse(raw) : raw;
    const names: string[] = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      const name = (node as Record<string, unknown>)["Index Name"];
      if (typeof name === "string") names.push(name);
      for (const v of Object.values(node)) walk(v);
    };
    walk(plan);
    return names.includes(index);
  } catch (err) {
    if (!(err as { severity?: unknown }).severity) throw err;
    return null;
  }
}

async function measure(
  query: PostgresQueryFn,
  index: Record<string, unknown>,
  nowSec: number,
): Promise<SpikeStep> {
  const read = readNote(index["note"]);
  // Another run's build is in flight, or its note failed and its inverse is pending.
  if (!read) return { step: "deferred", reason: "an nlqdb index stands without its note" };
  const valid = index["valid"] === true;
  const ageSec = nowSec - read.appliedAt;
  const fingerprint = read.proposal.evidence.workload?.fingerprint ?? "";
  const snapshot = await snapshotPostgresStatements(query, read.proposal.schema);
  const window = statementWindow(
    new Map([[fingerprint, { query: "", ...read.verifyFrom }]]),
    snapshot,
  );
  const after = window.find((w) => w.fingerprint === fingerprint) ?? null;

  const current = snapshot.get(fingerprint);
  const { latest, reads } = latestWindow(
    read.reads ?? [],
    {
      at: nowSec,
      idxScan: Number(index["idx_scan"]),
      calls: current?.calls ?? 0,
      totalMs: current?.totalMs ?? 0,
      sumSquaresMs: current?.sumSquaresMs ?? 0,
      rows: current?.rows ?? 0,
    },
    fingerprint,
  );
  const note = { ...read, reads };
  if (reads !== read.reads) await writeNote(query, note.proposal, note);
  const planUsesIndex = await planUses(query, current?.query ?? "", String(index["name"]));
  const base = { step: "measured" as const, ageSec, valid, after, latest, planUsesIndex };

  if (note.verification) {
    // A revert verdict on a standing index: a run was cut off mid-drop, so finish it.
    if (note.verification.verdict === "revert") await query(note.proposal.inverse, []);
    return { ...base, note, verification: note.verification };
  }
  // Judged once, like the `dba_verify` job — and only on a window that ran it.
  if (ageSec < VERIFY_WINDOW_SEC || !after) return { ...base, note };
  // The verdict lands on the note before verify's revert drops the index, so a
  // run cancelled mid-`DROP INDEX CONCURRENTLY` never leaves a half-dropped
  // index for the next run to judge afresh (and maybe keep, invalid).
  const judged = { ...note, verification: judgeApplied(note.proposal, window) };
  await writeNote(query, note.proposal, judged);
  const verification = await verifyApplied(query, note.proposal, window);
  return { ...base, note: judged, verification };
}
