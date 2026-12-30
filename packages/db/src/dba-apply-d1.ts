// Apply on an attached D1 (`GLOBAL-043` items 4 and 7) — the D1 twin of
// `applyProposal`. The DDL rides one REST request, and D1 runs a request's
// statements as one transaction, so a failed build leaves nothing behind and
// no inverse runs (Postgres's half-built `CONCURRENTLY` index has no D1 twin).
// `PRAGMA optimize` rides the same request so the planner has stats for the
// new index (`002-rateme12-attach.md` §2).
//
// The D1 validator (`isD1ProposalDdl`) needs no parser — libpg_query, the
// Postgres validator, can't parse SQLite: a `create_index` row runs only when
// its DDL and inverse are exactly what `createD1IndexProposal` renders, and a
// `drop_index` only when its inverse is the one `CREATE INDEX` of that index,
// on a table that is not SQLite's or D1's own. A `tune_autovacuum` or a
// `retype_column` never passes: SQLite has no vacuum daemon and no enum.

import type { D1BatchFn, D1QueryInsight } from "./d1/rest.ts";
import { type D1Verification, REGRESSION_BOUND } from "./dba-apply-postgres.ts";
import {
  type CreateIndexProposal,
  createD1IndexProposal,
  type D1QueryEvidence,
  type DropIndexProposal,
  type Proposal,
} from "./dba-proposal.ts";
import { withDbaSpan } from "./dba-span.ts";
import { quoteIdent } from "./render-byo-postgres.ts";

// The verbs' gate. A `create_index` is a re-render of its own (table,
// columns). A `drop_index` re-renders its drop from the index name; its
// inverse is the index's stored `sqlite_master.sql`, which SQLite keeps as
// `CREATE INDEX <name> ON <table> (…)` with the name and table as written
// (no schema, no `IF NOT EXISTS`), so it must be exactly that one statement:
// the same index, on the same table, nothing past it (`isOneTail`).
export function isD1ProposalDdl(p: Proposal): p is D1Proposal {
  if (p.kind === "tune_autovacuum" || p.kind === "retype_column") return false;
  if (p.schema !== "main" || p.columns.length === 0) return false;
  if (INTERNAL.test(p.table)) return false;
  if (p.kind === "drop_index") {
    if (INTERNAL.test(p.index)) return false;
    return p.ddl === `DROP INDEX ${quoteIdent(p.index)}` && isIndexSql(p.inverse, p.index, p.table);
  }
  const want = createD1IndexProposal(p);
  return p.ddl === want.ddl && p.inverse === want.inverse;
}

// The kinds a D1 can take.
export type D1Proposal = CreateIndexProposal | DropIndexProposal;

const INTERNAL = /^(sqlite_|_cf_)/i;
// One SQLite identifier as written: "x", `x`, [x] or bare.
const IDENT = String.raw`(?:"((?:[^"]|"")*)"|\`((?:[^\`]|\`\`)*)\`|\[([^\]]*)\]|([A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*))`;
// SQLite's own whitespace only: it reads U+00A0 and the like as identifier
// characters, so `\s` would split a token SQLite doesn't.
const WS = "[ \\t\\n\\f\\r]";
const INDEX_SQL = new RegExp(
  `^CREATE INDEX ${IDENT}${WS}+ON${WS}+${IDENT}${WS}*(\\([\\s\\S]*)$`,
  "i",
);
const unquote = (m: RegExpExecArray, at: number) =>
  m[at] !== undefined
    ? m[at].replaceAll('""', '"')
    : m[at + 1] !== undefined
      ? m[at + 1]?.replaceAll("``", "`")
      : (m[at + 2] ?? m[at + 3]);

function isIndexSql(sql: string, index: string, table: string): boolean {
  const m = INDEX_SQL.exec(sql);
  // SQLite stops reading at a NUL, which no stored `sqlite_master.sql` holds.
  if (!m || sql.includes("\0")) return false;
  // SQLite folds only ASCII case, quoted or not: `toLowerCase` would match
  // the Kelvin sign to `k`, a different table to SQLite.
  const fold = (x: string) => x.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const same = (a: string | undefined, b: string) => a !== undefined && fold(a) === fold(b);
  if (!same(unquote(m, 1), index) || !same(unquote(m, 5), table)) return false;
  // Checked as written and as NFKC: a layer that normalizes would turn a
  // lookalike (U+037E, U+FF1B, U+FF07) into a real `;` or quote.
  const rest = m[9] ?? "";
  return isOneTail(rest) && isOneTail(rest.normalize("NFKC"));
}

// No `;`, comment or parameter outside a quoted token: a parameter's
// `$v(…)` form swallows a quote, which would hide a `;` from this strip. A `$`
// inside a name (`price$usd`) is SQLite identifier text, not a parameter; each
// quoted token strips to a space so `x"q"$v` can't pass as one name.
function isOneTail(sql: string): boolean {
  const bare = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g, " ");
  return !/[;@#:]|(?<![\w$\u0080-\uffff])\$|--|\/\*/.test(bare);
}

// A drop needs no `PRAGMA optimize`: no plan gains an index to cost.
export function applyD1Proposal(batch: D1BatchFn, proposal: D1Proposal): Promise<void> {
  return withDbaSpan(
    "db.apply",
    `apply_${proposal.kind}`,
    proposal.schema,
    async () => {
      await batch(
        proposal.kind === "drop_index" ? [proposal.ddl] : [proposal.ddl, "PRAGMA optimize"],
      );
    },
    "sqlite",
  );
}

// Pure: the verdict for an applied D1 proposal over the query insights after
// its apply. D1 keeps no percentile, so its mean time stands in for p95; rows
// read per run is what D1 bills, so an index that reads more is a regression
// too. Either > 10 % worse reverts.
export function judgeD1Applied(
  proposal: CreateIndexProposal,
  after: D1QueryInsight[],
): D1Verification {
  const target = proposal.evidence.d1Workload;
  if (!target) return { verdict: "unmeasured", reason: "no query text (catalog tier)" };
  const now = after.find((i) => i.query === target.query);
  if (!now) return { verdict: "unmeasured", reason: "query did not run in the window" };
  const worse =
    now.meanMs > target.meanMs * REGRESSION_BOUND ||
    now.rowsRead > target.rowsRead * REGRESSION_BOUND;
  return {
    verdict: worse ? "revert" : "keep",
    query: target.query,
    beforeMeanMs: target.meanMs,
    afterMeanMs: now.meanMs,
    beforeRowsRead: target.rowsRead,
    afterRowsRead: now.rowsRead,
  };
}

// Pure: a D1 `drop_index` verdict — `judgeDropped`'s twin on query texts. Any
// read of its table that reran reading more than 10 % more rows per run
// reverts (the worst is reported): a lost index shows as a scan, in the rows
// D1 bills, where mean time carries the platform's jitter. Otherwise it is
// kept on its heaviest write — the rows written per run it saved — or, with
// no write rerun, its heaviest read.
export function judgeD1Dropped(
  proposal: DropIndexProposal,
  after: D1QueryInsight[],
): D1Verification {
  const now = new Map(after.map((i) => [i.query, i]));
  const rerun = (side: D1QueryEvidence[] = []) =>
    side
      .flatMap((b) => {
        const a = now.get(b.query);
        return a ? [{ b, a }] : [];
      })
      .sort((x, y) => y.a.calls - x.a.calls);
  const reads = rerun(proposal.evidence.d1Workload?.reads);
  const ratio = ({ a, b }: (typeof reads)[number]) => a.rowsRead / Math.max(b.rowsRead, 1);
  const worst = reads
    .filter((r) => r.a.rowsRead > r.b.rowsRead * REGRESSION_BOUND)
    .sort((x, y) => ratio(y) - ratio(x))[0];
  const shown = worst ?? rerun(proposal.evidence.d1Workload?.writes)[0] ?? reads[0];
  if (!shown) return { verdict: "unmeasured", reason: "no query on its table ran in both windows" };
  return {
    verdict: worst ? "revert" : "keep",
    query: shown.b.query,
    beforeMeanMs: shown.b.meanMs,
    afterMeanMs: shown.a.meanMs,
    beforeRowsRead: shown.b.rowsRead,
    afterRowsRead: shown.a.rowsRead,
    beforeRowsWritten: shown.b.rowsWritten,
    afterRowsWritten: shown.a.rowsWritten,
  };
}

// The D1 twin of `verifyApplied`: judges, and on a regression runs the stored
// inverse before returning, so no caller can skip the revert. A drop's revert
// rebuilds the index and re-runs `PRAGMA optimize` in the same transaction,
// so the planner costs it again.
export function verifyD1Applied(
  batch: D1BatchFn,
  proposal: D1Proposal,
  after: D1QueryInsight[],
): Promise<D1Verification> {
  return withDbaSpan(
    "db.verify",
    `verify_${proposal.kind}`,
    proposal.schema,
    async (span) => {
      const drop = proposal.kind === "drop_index";
      const v = drop ? judgeD1Dropped(proposal, after) : judgeD1Applied(proposal, after);
      span.setAttribute("nlqdb.dba.verdict", v.verdict);
      if (v.verdict === "revert") {
        await batch(drop ? [proposal.inverse, "PRAGMA optimize"] : [proposal.inverse]);
      }
      return v;
    },
    "sqlite",
  );
}
