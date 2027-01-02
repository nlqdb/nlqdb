// Apply → verify → auto-revert for an attached Postgres (`GLOBAL-043` items 4
// and 7, Tier 3): the loop's last three steps on one proposal. The caller
// (the doors, a later item-1a slice) records the outcome in the ledger.
//
// Verify re-reads the proposal's own fingerprint over a window after the
// apply and compares its p95 estimate with the one the proposal was made on.
// More than 10 %, 0.1 ms and twice its sampling error worse reverts — always,
// whoever approved the apply; the inverse is the one stored on the proposal,
// never re-derived.

import { buildVetted, vettedCodeOnly } from "./dba-app-code.ts";
import { OWNS_AUTOVACUUM } from "./dba-observe-postgres-autovacuum.ts";
import { isRebuildVetted } from "./dba-observe-postgres-unused.ts";
import type { FingerprintWindow } from "./dba-observe-postgres-workload.ts";
import type {
  AutovacuumProposal,
  CreateIndexProposal,
  DropIndexProposal,
  Proposal,
  RetypeColumnProposal,
  TextedEvidence,
  WorkloadEvidence,
} from "./dba-proposal.ts";
import { withDbaSpan } from "./dba-span.ts";
import type { PostgresQueryFn } from "./postgres.ts";
import { quoteIdent } from "./render-byo-postgres.ts";

// `GLOBAL-043` item 7's regression bound (after > before × 1.1 reverts).
export const REGRESSION_BOUND = 1.1;
// ...and by more than this: a sub-0.1 ms statement's p95 estimate jitters by
// tens of µs window to window (an A/A pair of windows reverted 34 of 40 on
// the ratio alone), while the scan a lost index forces costs more.
const NOISE_FLOOR_MS = 0.1;
// ...and by more than this many standard errors of the two estimates: a
// 10-call window of a 2 ms scan swings its p95 estimate past 10 % on
// sampling alone (an A/A pair reverted 1–5 of 40 on the bounds above).
const SAMPLING_Z = 2;

type Estimate = { calls: number; meanMs: number; p95EstimateMs: number };

// Pure: the sampling variance of a p95 estimate mean + 1.65σ over n calls:
// σ²/n from the mean, plus 1.65² × Var(σ̂) ≈ 1.65² (κ−1)σ²/4n from σ itself.
// κ = 9 (an exponential tail): one slow call in ten triples a window's σ while
// its mean barely moves, which normal-theory κ = 3 reads as a regression.
const variance = ({ calls, meanMs, p95EstimateMs }: Estimate) => {
  const sd = (p95EstimateMs - meanMs) / 1.65;
  return (sd ** 2 * (1 + 1.65 ** 2 * 2)) / calls;
};

// Pure: whether a Postgres p95 estimate regressed past item 7's bound, the
// noise floor and its own sampling error, weighed by both windows' calls.
const regressed = (before: Estimate, after: Estimate) => {
  const worse = after.p95EstimateMs - before.p95EstimateMs;
  return (
    after.p95EstimateMs > before.p95EstimateMs * REGRESSION_BOUND &&
    worse > NOISE_FLOOR_MS &&
    worse > SAMPLING_Z * Math.sqrt(variance(before) + variance(after))
  );
};

// Nothing to compare: a catalog-tier proposal names no query, or the window
// never ran it. Kept, and claims no delta.
type Unmeasured = { verdict: "unmeasured"; reason: string };

export type PostgresVerification =
  | { verdict: "keep" | "revert"; fingerprint: string; beforeP95Ms: number; afterP95Ms: number }
  // A retyped statement running under half its expected calls: they fail (`failingStatement`).
  | { verdict: "revert"; fingerprint: string; expectedCalls: number; afterCalls: number }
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
    verdict: regressed(target, now) ? "revert" : "keep",
    fingerprint: target.fingerprint,
    beforeP95Ms: target.p95EstimateMs,
    afterP95Ms: now.p95EstimateMs,
  };
}

// Pure: the verdict on a table-level change from the fingerprints of its table
// that ran in both windows: any `guard` fingerprint that `regressed`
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
  const worst = guarded.filter((r) => regressed(r.b, r.a)).sort((x, y) => ratio(y) - ratio(x))[0];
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

// Pure: a `retype_column` verdict. The enum's casts and comparisons touch
// reads and writes alike, so both guard; the reads, scanning a smaller table,
// are the gain. A statement on the column has a new queryid after the retype,
// so the window after is matched to the proposal's fingerprints by text. A
// statement the enum makes fail first reverts (`failingStatement`).
export function judgeRetyped(
  proposal: RetypeColumnProposal,
  after: FingerprintWindow[],
): PostgresVerification {
  // A row stored before run 379 carries no `watched`.
  const { reads, writes, watched = [] } = proposal.evidence;
  const failing = failingStatement(proposal.column, [...reads, ...writes, ...watched], after);
  if (failing) return { verdict: "revert", ...failing };
  const before = new Map([...reads, ...writes].map((e) => [statementKey(e.query), e.fingerprint]));
  const matched = after.map((w) => ({
    ...w,
    fingerprint: before.get(statementKey(w.query)) ?? w.fingerprint,
  }));
  return judgeOnTable([...reads, ...writes], reads, matched);
}

// `pg_stat_statements` keeps the first text it saw for a queryid, comments and
// all (sqlcommenter's per-request trace id), so a retyped statement's new
// queryid can carry other comments than its old one did. A quoted token is
// kept whole, so a `--` inside `"rate--usd"` can't cut two statements to one key.
const statementKey = (query: string) =>
  query
    .replace(/("[^"]*"|'[^']*')|\/\*[\s\S]*?\*\/|--[^\n]*/g, (m, quoted) => quoted ?? " ")
    .replace(/\s+/g, " ")
    .trim();

// Calls a statement must be expected to make in the window after before its
// absence means anything; fewer is traffic noise.
const MIN_EXPECTED_CALLS = 20;
// A statement making less than this share of its expected calls is failing.
const FAILING_SHARE = 0.5;

// Pure: whether a statement can name `column`, so the enum can make it fail:
// its text names the column (quoted exactly, or unquoted as Postgres folds
// it), or it writes every column by position (`INSERT` with no column list,
// `MERGE … THEN INSERT` with none, `COPY … FROM`). A name with uppercase can
// only be named quoted; one with any other character outside `[A-Za-z0-9_$]`
// (non-ASCII, whose folding this doesn't model, included) counts as named. A
// quoted name is kept whole, so a `'` inside one can't open a literal that
// hides the column. A parenthesized query after the table (`INSERT INTO t
// (SELECT …)`) is no column list.
export function namesColumn(query: string, column: string): boolean {
  const text = statementKey(query).replace(
    /("(?:[^"]|"")*")|'(?:[^']|'')*'/g,
    (m, quoted) => quoted ?? "''",
  );
  if (text.includes(`"${column.replaceAll('"', '""')}"`)) return true;
  if (WRITES_BY_POSITION.test(text)) return true;
  if (!/^[a-z_][a-z0-9_$]*$/.test(column)) return !/^[\w$]+$/.test(column);
  const word = `(?:^|[^\\w$"])${column.replaceAll("$", "\\$")}(?:$|[^\\w$"])`;
  return new RegExp(word, "i").test(text);
}

const NAME = `(?:"(?:[^"]|"")*"|[\\w$]+)`;
const QUALIFIED = `${NAME}(?:\\.${NAME})*`;
const WRITES_BY_POSITION = new RegExp(
  `\\binsert into ${QUALIFIED}(?: as ${NAME})?(?![\\w$."])(?! ?\\((?! ?(?:select|with|values|table)\\b)| as )|\\bthen insert (?!\\()|\\bcopy ${QUALIFIED} from\\b`,
  "i",
);

// Pure: the lower and upper middle values (one value twice for an odd count).
const middles = (xs: number[]): [number, number] => {
  const s = [...xs].sort((a, b) => a - b);
  return [s[(s.length - 1) >> 1] as number, s[s.length >> 1] as number];
};

// Pure: the statement on the retyped table whose calls now fail, or null. A failed
// statement leaves no `pg_stat_statements` row, so the enum's failures — a
// value outside the set, a string a client sends typed as varchar (JDBC's
// default; there is no `enum = varchar` operator) — show only as calls
// missing from the window after. Only a statement that can name the column
// is judged (`namesColumn`): another one stopping is traffic. Its calls are
// expected at its table's pace, the median before → after ratio of its other
// statements with enough calls to read, so one dominant statement's traffic
// shift can't swing it — and never below the share of all its other
// statements' calls that held (each capped at its before, so a rise can't
// lift it; rare ones count, weighted by their calls), so statements the enum
// makes fail together can't pace each other down. An even count has two
// middles, and their mean would be half the dominant one's shift: it fails
// under half the lower middle's pace, and the upper one decides whether its
// calls are enough to read (a dominant statement's drop can't hide a
// failure, nor its rise fake one). With no pace to
// read (it is the table's only statement, or all of them stopped), only a
// statement gone entirely counts — the window after (≥ 24 h, `verifyFailing`)
// is never shorter than the observe window. Same text, summed: a client's parameter types
// split one text across queryids.
function failingStatement(
  column: string,
  guard: TextedEvidence[],
  after: FingerprintWindow[],
): { fingerprint: string; expectedCalls: number; afterCalls: number } | null {
  const texts = new Map<
    string,
    { fingerprint: string; named: boolean; before: number; after: number }
  >();
  for (const e of guard) {
    const key = statementKey(e.query);
    const t = texts.get(key) ?? {
      fingerprint: e.fingerprint,
      named: namesColumn(e.query, column),
      before: 0,
      after: 0,
    };
    texts.set(key, { ...t, before: t.before + e.calls });
  }
  for (const w of after) {
    const t = texts.get(statementKey(w.query));
    if (t) t.after += w.calls;
  }
  const all = [...texts.values()];
  let worst: { fingerprint: string; expectedCalls: number; afterCalls: number } | null = null;
  for (const t of all) {
    if (!t.named) continue;
    const others = all.filter((o) => o !== t && o.before > 0);
    const read = others.filter((o) => o.before >= MIN_EXPECTED_CALLS);
    const before = others.reduce((n, o) => n + o.before, 0);
    const held = others.reduce((n, o) => n + Math.min(o.after, o.before), 0);
    const floor = before ? held / before : 0;
    const [low, high] = read.length ? middles(read.map((o) => o.after / o.before)) : [0, 0];
    const pace = Math.max(low, floor);
    const readable = Math.max(high, floor);
    if ((readable > 0 ? t.before * readable : t.before) < MIN_EXPECTED_CALLS) continue;
    const expectedCalls = pace > 0 ? t.before * pace : t.before;
    const fails = pace > 0 ? t.after < expectedCalls * FAILING_SHARE : t.after === 0;
    if (!fails) continue;
    const share = t.after / expectedCalls;
    if (!worst || share < worst.afterCalls / worst.expectedCalls) {
      worst = { fingerprint: t.fingerprint, expectedCalls, afterCalls: t.after };
    }
  }
  return worst;
}

// Runs the proposal's DDL. A failed `CONCURRENTLY` build leaves an invalid
// index under the proposal's name, so its inverse clears it before the error
// is rethrown — except when the name was already taken (42P07): that index
// isn't this apply's to drop. A failed drop is only rethrown: the index is
// still there (at worst marked invalid, which a retried drop clears), so
// building it again would fail on its taken name.
export function applyProposal(query: PostgresQueryFn, proposal: Proposal): Promise<void> {
  return withDbaSpan("db.apply", `apply_${proposal.kind}`, proposal.schema, async () => {
    if (proposal.kind === "tune_autovacuum") await assertNoOwnAutovacuum(query, proposal);
    if (proposal.kind === "create_index") await assertBuildVetted(query, proposal);
    try {
      await query(proposal.ddl, []);
    } catch (err) {
      const taken = (err as { code?: unknown }).code === "42P07";
      if (proposal.kind === "create_index" && !taken) await query(proposal.inverse, []);
      throw err;
    }
    if (proposal.kind === "retype_column") await revacuum(query, proposal);
  });
}

// A retype rewrites its table without its visibility map, so every
// index-only scan on it fetches the heap until a vacuum marks the pages
// all-visible again — and a rewrite leaves no dead rows to trigger one.
// `VACUUM` can't run in the `DO` block's transaction, and takes no lock the
// app's queries wait on; a failure only leaves that to autovacuum, so the
// change it follows still stands.
async function revacuum(query: PostgresQueryFn, proposal: RetypeColumnProposal) {
  const table = `${quoteIdent(proposal.schema)}.${quoteIdent(proposal.table)}`;
  await query(`VACUUM ${table}`, []).catch(() => {});
}

// The app may have added a statistics object calling its code since observe;
// the build would run it (`buildVetted`).
const BUILD_VETTED_SQL = `SELECT ${buildVetted("$1::pg_catalog.text::pg_catalog.regclass::pg_catalog.oid")} AS ok`;

async function assertBuildVetted(query: PostgresQueryFn, proposal: CreateIndexProposal) {
  const table = `${quoteIdent(proposal.schema)}.${quoteIdent(proposal.table)}`;
  const { rows } = await query(BUILD_VETTED_SQL, [table]);
  if (rows[0]?.["ok"] !== true) {
    throw new Error(
      `A statistics object on ${proposal.schema}.${proposal.table} calls code outside pg_catalog and extensions, which building an index would run; not applied.`,
    );
  }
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

async function isStillTuned(query: PostgresQueryFn, proposal: AutovacuumProposal) {
  const own = `autovacuum_vacuum_scale_factor=${proposal.scaleFactor.to}`;
  const { rows } = await query(STILL_TUNED_SQL, [proposal.schema, proposal.table, own]);
  return rows.length > 0;
}

// After the apply the owner may have retyped the column again, grown or
// renamed nlqdb's enum's values (with the CHECK gone, `ALTER TYPE … ADD VALUE`
// is how a new status lands), changed the column's default, or built on the
// enum or the column — a view, a function or a column of the enum type, a
// constraint, trigger or expression index on the column. The inverse would
// then cast their type, restore a CHECK that rejects their value, overwrite
// their default, or fail on their object every hour. What may depend on
// either is what the apply left: the column, the enum's array type, the
// default nlqdb set, and the plain btree / hash indexes the observer allows.
// The inverse's own guard (`vettedCodeOnly`) and its `ADD CONSTRAINT` must
// pass too: app code added to the table since, or a constraint the owner
// gave the CHECK's name, would fail it every hour, each time after it locked
// the table.
const STILL_RETYPED_SQL = `
SELECT 1 FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
WHERE n.nspname = $1 AND c.relname = $2 AND a.attname = $3
  AND t.typname = $4 AND t.typnamespace = n.oid AND NOT a.attisdropped
  AND ARRAY(SELECT e.enumlabel::pg_catalog.text FROM pg_catalog.pg_enum e
            WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder)
    = ARRAY(SELECT l FROM pg_catalog.json_array_elements_text($5::pg_catalog.text::pg_catalog.json)
            WITH ORDINALITY AS j(l, i) ORDER BY i)
  AND pg_catalog.pg_get_expr(d.adbin, d.adrelid) IS NOT DISTINCT FROM
      CASE WHEN $6::pg_catalog.text IS NOT NULL
        THEN pg_catalog.format('%L::%s', $6::pg_catalog.text, t.oid::pg_catalog.regtype) END
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_depend dep
    WHERE ((dep.refclassid = 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid AND dep.refobjid = t.oid)
        OR (dep.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid
            AND dep.refobjid = c.oid AND dep.refobjsubid = a.attnum))
      AND NOT (dep.classid = 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid
               AND dep.objid = c.oid AND dep.objsubid = a.attnum)
      AND NOT (dep.classid = 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid AND dep.objid = t.typarray)
      AND NOT (dep.classid = 'pg_catalog.pg_attrdef'::pg_catalog.regclass::pg_catalog.oid
               AND dep.objid IS NOT DISTINCT FROM d.oid)
      AND NOT (dep.classid = 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
        JOIN pg_catalog.pg_am am ON am.oid = ic.relam
        WHERE i.indexrelid = dep.objid AND i.indrelid = c.oid
          AND i.indexprs IS NULL AND i.indpred IS NULL AND am.amname IN ('btree', 'hash'))))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conrelid = c.oid AND k.conname = $7)
  AND ${vettedCodeOnly("c.oid", { column: "a.attnum" })}`;

async function isStillRetyped(query: PostgresQueryFn, proposal: RetypeColumnProposal) {
  const { schema, table, column, to, labels, columnDefault, check } = proposal;
  const label = columnDefault?.label ?? null;
  const params = [schema, table, column, to, JSON.stringify(labels), label, check.name];
  const { rows } = await query(STILL_RETYPED_SQL, params);
  return rows.length > 0;
}

// Whether nlqdb's change is still in place, and safe, to undo; a verdict that
// says why not, if it isn't.
async function stillOurs(query: PostgresQueryFn, proposal: Proposal): Promise<Unmeasured | null> {
  if (proposal.kind === "tune_autovacuum" && !(await isStillTuned(query, proposal))) {
    return {
      verdict: "unmeasured",
      reason: `its table ran slower, but ${proposal.table}'s autovacuum scale factor was changed since the tune; not reset, so the owner's setting stands`,
    };
  }
  if (proposal.kind === "drop_index" && !(await isRebuildVetted(query, proposal))) {
    return {
      verdict: "unmeasured",
      reason: `its table ran slower, but code outside pg_catalog and extensions now shares a name with ${proposal.index}'s definition (a function, operator, operator class, type or cast), a statistics object on its table calls such code, or a column it names changed type, which its rebuild could run; not rebuilt`,
    };
  }
  if (proposal.kind === "retype_column" && !(await isStillRetyped(query, proposal))) {
    return {
      verdict: "unmeasured",
      reason: `its table ran slower or one of its statements ran under half its expected calls, but since the apply ${proposal.table}.${proposal.column} was retyped, its default or its enum's values changed, something new depends on the column or the enum (a view, function, column, constraint, trigger or expression index), the table now holds code the restore's rewrite would run, or a constraint took the CHECK's name; not restored, so the owner's change stands`,
    };
  }
  return null;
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
  proposal: Proposal,
  after: FingerprintWindow[],
): Promise<PostgresVerification> {
  return withDbaSpan("db.verify", `verify_${proposal.kind}`, proposal.schema, async (span) => {
    const v =
      proposal.kind === "drop_index"
        ? judgeDropped(proposal, after)
        : proposal.kind === "tune_autovacuum"
          ? judgeTuned(proposal, after)
          : proposal.kind === "retype_column"
            ? judgeRetyped(proposal, after)
            : judgeApplied(proposal, after);
    span.setAttribute("nlqdb.dba.verdict", v.verdict);
    return v.verdict === "revert" ? revert(query, proposal, v) : v;
  });
}

// A retype whose statements the enum makes fail breaks the app's requests, so
// it is not left for the window's end: from the first tick past one observe
// window (the after window then covers a day's traffic, as the evidence did)
// a failing statement restores the column. Null: nothing failing yet — the
// full window judges it.
export function verifyFailing(
  query: PostgresQueryFn,
  proposal: RetypeColumnProposal,
  after: FingerprintWindow[],
): Promise<PostgresVerification | null> {
  return withDbaSpan("db.verify", "verify_failing", proposal.schema, async (span) => {
    const { reads, writes, watched = [] } = proposal.evidence;
    const failing = failingStatement(proposal.column, [...reads, ...writes, ...watched], after);
    span.setAttribute("nlqdb.dba.verdict", failing ? "revert" : "pending");
    return failing ? revert(query, proposal, { verdict: "revert", ...failing }) : null;
  });
}

async function revert(
  query: PostgresQueryFn,
  proposal: Proposal,
  v: PostgresVerification,
): Promise<PostgresVerification> {
  // A verdict, not a throw: the `dba_verify` job would retry a throw hourly
  // forever, and nothing of nlqdb's is left to undo.
  const gone = await stillOurs(query, proposal);
  if (gone) return gone;
  try {
    await query(proposal.inverse, []);
    if (proposal.kind === "retype_column") await revacuum(query, proposal);
  } catch (err) {
    const taken = (err as { code?: unknown }).code === "42P07";
    if (proposal.kind === "drop_index" && !taken) {
      await clearInvalidIndex(query, proposal).catch(() => {});
    }
    throw err;
  }
  return v;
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
