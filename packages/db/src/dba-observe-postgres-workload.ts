// Tier 1 (workload) observer for an attached Postgres (`GLOBAL-043` item 7):
// the app's own hot fingerprints from `pg_stat_statements`, turned into
// `create_index` proposals. Needs `pg_read_all_stats` and the extension
// installed in the attached database; Tier 0 (`dba-observe-postgres.ts`) works
// without either.
//
// `pg_stat_statements` counters are cumulative, so a window is the diff of two
// snapshots. They keep no percentiles: the window p95 is estimated as
// mean + 1.65 σ from the diffed counters and labelled an estimate (`GLOBAL-043`
// item 7). The same window, re-read after an apply, is what verify compares.
// Its rows per call stand in for a parameter-bound range's selectivity, which
// the generic plan can only guess.
//
// A fingerprint yields a proposal when its plan (`EXPLAIN (GENERIC_PLAN)` on
// the normalized text, Postgres 16+ — never executed) seq-scans a table of the
// attached schema with a selective AND of equality (or `= ANY`) filters, plus
// at most one range-filtered column, and no valid btree / hash index already
// leads with those columns (the range column last). Only
// fingerprints naming a relation of the attached schema are planned: on a
// managed host the heaviest statements are often the host's own (auth,
// storage, realtime, its dashboard), and they would spend the per-observe
// EXPLAIN budget on tables nlqdb never proposes for.

import { APP_CODE_NAMES_SQL, type AppCodeNames, appCodeNames } from "./dba-app-code.ts";
import { type CreateIndexProposal, createIndexProposal } from "./dba-proposal.ts";
import { withDbaSpan, withObserveSpan } from "./dba-span.ts";
import type { PostgresQueryFn } from "./postgres.ts";
import { quoteIdent } from "./render-byo-postgres.ts";

// The cumulative counters of one fingerprint (`queryid`), in ms.
export type StatementCounters = {
  query: string;
  calls: number;
  totalMs: number;
  // Σ t² — `pg_stat_statements` keeps population σ, so Σ t² = n (σ² + mean²).
  sumSquaresMs: number;
  // Rows returned or affected.
  rows: number;
};

export type StatementSnapshot = Map<string, StatementCounters>;

// One fingerprint over a window between two snapshots.
export type FingerprintWindow = {
  fingerprint: string;
  query: string;
  calls: number;
  totalMs: number;
  meanMs: number;
  p95EstimateMs: number;
  rows: number;
};

// Top-level statements of the attached database only: other databases on the
// cluster and statements nested in functions aren't this app's fingerprints.
const snapshotSql = (statements: string) => `
SELECT s.queryid::text AS fingerprint,
       s.query,
       s.calls::float8 AS calls,
       s.total_exec_time::float8 AS total_ms,
       s.stddev_exec_time::float8 AS stddev_ms,
       s.rows::float8 AS rows
FROM ${statements} s
WHERE s.dbid = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
  AND s.toplevel AND s.queryid IS NOT NULL`;

// A `pg_stat_statements` view (or `_info`) by its extension's schema, never by
// the path: a schema first on it (`"$user"`, the owner's) could hold one of that name.
const STATEMENTS_SCHEMA_SQL = `
SELECT n.nspname FROM pg_catalog.pg_extension e
JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
WHERE e.extname = 'pg_stat_statements'`;

export async function statementsRelation(
  query: PostgresQueryFn,
  view: "pg_stat_statements" | "pg_stat_statements_info" = "pg_stat_statements",
): Promise<string> {
  const { rows } = await query(STATEMENTS_SCHEMA_SQL, []);
  const schema = rows[0]?.["nspname"];
  if (typeof schema !== "string") {
    throw new Error("pg_stat_statements is not installed in this database");
  }
  return `${quoteIdent(schema)}.${view}`;
}

// One read of every fingerprint's counters — an observe window's ends, and a
// verify window's — under the loop's span (`GLOBAL-014`).
export function snapshotPostgresStatements(
  query: PostgresQueryFn,
  schema: string,
): Promise<StatementSnapshot> {
  return withDbaSpan("db.observe", "snapshot_statements", schema, async () => {
    const { rows } = await query(snapshotSql(await statementsRelation(query)), []);
    const snapshot: StatementSnapshot = new Map();
    for (const row of rows) {
      const calls = Number(row["calls"]);
      const totalMs = Number(row["total_ms"]);
      const mean = calls > 0 ? totalMs / calls : 0;
      const prev = snapshot.get(String(row["fingerprint"]));
      const counters = {
        query: String(row["query"]),
        calls,
        totalMs,
        sumSquaresMs: calls * (Number(row["stddev_ms"]) ** 2 + mean ** 2),
        rows: Number(row["rows"]),
      };
      // One queryid can repeat per role: sum them, the fingerprint is the query.
      snapshot.set(
        String(row["fingerprint"]),
        prev
          ? {
              query: prev.query,
              calls: prev.calls + calls,
              totalMs: prev.totalMs + totalMs,
              sumSquaresMs: prev.sumSquaresMs + counters.sumSquaresMs,
              rows: prev.rows + counters.rows,
            }
          : counters,
      );
    }
    return snapshot;
  });
}

// The fingerprints that ran between `before` and `after`, most total time
// first. A fingerprint missing from `before`, or whose counters went backwards
// (a stats reset or eviction), counts from zero.
export function statementWindow(
  before: StatementSnapshot,
  after: StatementSnapshot,
): FingerprintWindow[] {
  const windows: FingerprintWindow[] = [];
  for (const [fingerprint, a] of after) {
    const b = before.get(fingerprint);
    // Rows too: a reset the calls outgrew would read 0 rows per call, a range selective on nothing.
    const reset = !b || b.calls > a.calls || b.rows > a.rows;
    const base = reset ? { calls: 0, totalMs: 0, sumSquaresMs: 0, rows: 0 } : b;
    const calls = a.calls - base.calls;
    if (calls <= 0) continue;
    const totalMs = a.totalMs - base.totalMs;
    const meanMs = totalMs / calls;
    const variance = Math.max((a.sumSquaresMs - base.sumSquaresMs) / calls - meanMs ** 2, 0);
    windows.push({
      fingerprint,
      query: a.query,
      calls,
      totalMs,
      meanMs,
      p95EstimateMs: meanMs + 1.65 * Math.sqrt(variance),
      rows: a.rows - base.rows,
    });
  }
  return windows.sort((x, y) => y.totalMs - x.totalMs);
}

// Bounds the EXPLAIN round-trips per observe to the window's heaviest
// fingerprints — where an index pays back the most. Sized to plan a whole
// app's explainable fingerprints (the spike's: 32) in one observe.
const MAX_FINGERPRINTS = 50;
// A filter keeping more than this share of a table's rows is better
// served by the scan than by an index.
const MAX_SELECTIVITY = 0.05;

// Only single statements that can carry a WHERE; EXPLAIN without ANALYZE plans
// a write without running it.
const EXPLAINABLE = /^\s*(SELECT|UPDATE|DELETE|WITH)\b/i;

// Postgres takes any non-ASCII character as an identifier letter.
const IDENT = String.raw`(?:[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|"(?:[^"]|"")+")`;
const IDENTS = new RegExp(IDENT, "g");
const unquote = (ident: string): string =>
  ident.startsWith('"') ? ident.slice(1, -1).replaceAll('""', '"') : ident;

// An identifier as Postgres folds it: unquoted, or only its ASCII letters to
// lower case (Postgres keeps `Ë`; `toLowerCase` would not), then cut to the
// 63 bytes it keeps of a longer one (whole characters), which still resolves.
const fold = (id: string) =>
  truncate(id.startsWith('"') ? unquote(id) : id.replace(/[A-Z]+/g, (s) => s.toLowerCase()));
const utf8 = new TextEncoder();
function truncate(name: string): string {
  if (utf8.encode(name).length <= 63) return name;
  let bytes = 0;
  let cut = "";
  for (const ch of name) {
    bytes += utf8.encode(ch).length;
    if (bytes > 63) break;
    cut += ch;
  }
  return cut;
}

// Every identifier a statement names, folded: a superset of the relations it
// reads or writes.
export const namedRelations = (sql: string): string[] =>
  [...sql.matchAll(IDENTS)].map(([id]) => fold(id));

// The relations of `schema` a fingerprint can scan: tables, partitioned
// tables, views and materialized views (a view's plan scans its base tables).
const RELATIONS_SQL = `
SELECT c.relname FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm')`;

// A dotted chain of identifiers (`schema.table.column`), read for the part
// before each name. Only in a statement with no comment, literal or dollar
// quote, which could fake a qualifier (`-- public.` then a newline); in one
// holding any, every name reads unqualified, which can only skip more.
const CHAINS = new RegExp(String.raw`${IDENT}(?:\s*\.\s*${IDENT})*`, "g");
const UNREADABLE_QUALIFIER = /--|\/\*|'|\$(?!\d)/;

// Each identifier `sql` names, folded, with the folded name it is qualified
// by (undefined: unqualified, or unreadable).
function qualifiedNames(sql: string): { id: string; qualifier: string | undefined }[] {
  const readable = !UNREADABLE_QUALIFIER.test(sql);
  return [...sql.matchAll(CHAINS)].flatMap(([chain]) =>
    namedRelations(chain).map((id, i, parts) => ({
      id,
      qualifier: readable && i > 0 ? parts[i - 1] : undefined,
    })),
  );
}

const OPERATOR_RUNS = /[+\-*/<>=~!@#%^&|`?]+/g;
// A comment may stand between a function's name and its `(`; one that follows
// a name counts as a call.
const CALLS = new RegExp(String.raw`(${IDENT})\s*(?:\(|/\*|--)`, "g");
// `U&"…"` spells an identifier in escapes; a statement holding one is not planned.
const UNICODE_IDENT = /U&"/i;

// Whether planning `sql` could run app code (`dba-app-code.ts`): it names one
// of `app`'s names, or one of its relations unqualified (the session's path
// may resolve it to any schema) or qualified to that relation's schema, calls
// one of its functions, or holds one of its operators within a run of
// operator characters and names a relation that operator binds on. Comments
// and literals read as text, so they can only skip more.
export function namesAppCode(sql: string, app: AppCodeNames): boolean {
  if (UNICODE_IDENT.test(sql)) return true;
  const names = qualifiedNames(sql);
  const tainted = ({ id, qualifier }: (typeof names)[number]) => {
    if (app.names.has(id)) return true;
    const schemas = app.relations.get(id);
    return schemas !== undefined && (qualifier === undefined || schemas.has(qualifier));
  };
  if (names.some(tainted)) return true;
  const named = new Set(names.map(({ id }) => id));
  if ([...sql.matchAll(CALLS)].some(([, id = ""]) => app.calls.has(fold(id)))) return true;
  const runs = [...sql.matchAll(OPERATOR_RUNS)].map(([run]) => run);
  return app.operators.some(
    ({ op, rel }) => (rel === null || named.has(rel)) && runs.some((run) => run.includes(op)),
  );
}

// The window's fingerprints Tier 1 plans, heaviest first: explainable single
// statements that name a relation of `schema` (an unquoted identifier folded
// to lower case, as Postgres does) and no app code. A name shared with
// another schema's table costs one EXPLAIN; the plan's schema check then
// drops it.
async function tier1Candidates(
  query: PostgresQueryFn,
  schema: string,
  window: FingerprintWindow[],
  funnel: Tier1Funnel,
): Promise<FingerprintWindow[]> {
  const { rows } = await query(RELATIONS_SQL, [schema]);
  const relations = new Set(rows.map((r) => String(r["relname"])));
  const namesRelation = (sql: string) => namedRelations(sql).some((id) => relations.has(id));
  const named = window.filter(
    (w) => EXPLAINABLE.test(w.query) && !w.query.includes(";") && namesRelation(w.query),
  );
  if (named.length === 0) return named;
  const app = appCodeNames((await query(APP_CODE_NAMES_SQL, [])).rows);
  const planned = named.filter((w) => !namesAppCode(w.query, app));
  funnel.appCode = named.length - planned.length;
  return planned;
}

const SCALAR = String.raw`(?:\$\d+|\(\$\d+\)::[^()]+?|'(?:[^']|'')*'(?:::[\w ]+)?|-?\d+(?:\.\d+)?)`;
// `= ANY (array)`: an `IN` list or PostgREST's `in` filter, planned as
// `ANY ($1)`, `ANY (ARRAY[$1, $2])`, `ANY ((ARRAY[$1, $2])::text[])` or a
// constant `ANY ('{…}'::type[])`. A btree on the column serves it like an
// equality, and the generic plan's `Plan Rows` already assumes its length.
// The elements are parameters or constants only: a column or a function call
// in the list (`ARRAY[u.b]`) is not a lookup an index on the column serves.
const ELEMENT = String.raw`(?:\$\d+|\(\$\d+\)::[^()\],]+|'(?:[^']|'')*'(?:::[\w ]+)?|-?\d+(?:\.\d+)?)`;
const ELEMENTS = String.raw`ARRAY\[${ELEMENT}(?:, ${ELEMENT})*\]`;
const ARRAY = String.raw`ANY \((?:\$\d+|${ELEMENTS}|\(${ELEMENTS}\)::[\w ]+\[\]|'(?:[^']|'')*'::[\w ]+\[\])\)`;
// One `(alias.column = value)` term of a VERBOSE plan's Filter. A varchar
// column (Rails' and Django's string) plans relabelled as
// `((alias.column)::text = value)`, which a plain index on it still serves;
// the table check confirms that column really is varchar.
const EQUALITY_TERM = new RegExp(
  String.raw`\((?:${IDENT}\.(${IDENT})|\(${IDENT}\.(${IDENT})\)::text) = (?:${ARRAY}|${SCALAR})\)`,
  "g",
);

type PlanNode = {
  "Node Type"?: string;
  "Relation Name"?: string;
  Schema?: string;
  "Plan Rows"?: number;
  "Parallel Aware"?: boolean;
  "Workers Planned"?: number;
  Filter?: string;
  "One-Time Filter"?: string;
  "Conflict Resolution"?: string;
  Plans?: PlanNode[];
};

// One `(alias.column op value)` range term: `<`, `>`, `<=`, `>=` against a
// parameter, a constant, or the clock (`now() - '7 days'::interval`), which the
// planner folds to a value when it estimates. `BETWEEN` plans as two of them on
// one column. A btree on (equality columns…, range column) serves the AND of
// them as one index range, so `Plan Rows` is the share that index reads — but
// on a parameter bound it is the planner's fixed guess (1/3 one-sided, 0.5 %
// two-sided, whatever range the app passes), so such a scan is judged on the
// fingerprint's measured rows per call instead (`rowsReachResult`).
const CLOCK = String.raw`(?:now\(\)|CURRENT_DATE|CURRENT_TIMESTAMP|LOCALTIMESTAMP)`;
const RANGE_TERM = new RegExp(
  String.raw`\((?:${IDENT}\.(${IDENT})|\(${IDENT}\.(${IDENT})\)::text) (?:<|>|<=|>=) (?:${SCALAR}|${CLOCK}|\(${CLOCK} [-+] ${SCALAR}\))\)`,
  "g",
);

type SeqScanFilter = {
  table: string;
  // The index's key columns: the equality columns, then the range column.
  columns: string[];
  // The column a range term filters, last in `columns`; null with none.
  rangeColumn: string | null;
  // The columns the filter compares as `(column)::text`.
  textCast: string[];
  // A range term bounded by a parameter: `Plan Rows` is a guess.
  paramRange: boolean;
  planRows: number;
  // Every row the scan keeps is a row the statement returns or writes: only
  // row-preserving single-child nodes above it (no join, limit or aggregate),
  // so `pg_stat_statements.rows` per call is the scan's measured row count.
  rowsReachResult: boolean;
};

type ReadFilter = Omit<SeqScanFilter, "table" | "planRows" | "rowsReachResult">;

// The filter as one index range, or null: only an AND of equalities (`= ANY`
// included) and range terms on one column. With any other term (an OR,
// `<> ALL`, a pattern, a second range column) `Plan Rows` would credit the
// index columns with selectivity they don't have alone.
function readFilter(filter: string): ReadFilter | null {
  const rest = filter
    .replace(EQUALITY_TERM, "")
    .replace(RANGE_TERM, "")
    .replace(/\bAND\b|[()\s]/g, "");
  if (rest !== "") return null;
  const column = (m: RegExpMatchArray) => unquote((m[1] ?? m[2]) as string);
  const equalities = [...filter.matchAll(EQUALITY_TERM)];
  const ranges = [...filter.matchAll(RANGE_TERM)];
  const rangeColumns = [...new Set(ranges.map(column))];
  if (rangeColumns.length > 1) return null;
  const eqColumns = [...new Set(equalities.map(column))];
  const rangeColumn = rangeColumns.find((c) => !eqColumns.includes(c)) ?? null;
  const columns = rangeColumn ? [...eqColumns, rangeColumn] : eqColumns;
  if (columns.length === 0) return null;
  const textCast = [...equalities, ...ranges]
    .filter((m) => m[2])
    .map((m) => unquote(m[2] as string));
  const paramRange = ranges.some((m) => /\$\d+/.test(m[0]));
  return { columns, rangeColumn, textCast: [...new Set(textCast)], paramRange };
}

// Nodes that pass every row of their one child through, reordered at most.
const ROW_PRESERVING = new Set([
  "Gather",
  "Gather Merge",
  "Sort",
  "Incremental Sort",
  "Result",
  "ModifyTable",
]);

// The plan's seq scans on `schema` whose filter Tier 1 reads (`readFilter`).
function seqScanFilters(
  node: PlanNode,
  schema: string,
  out: SeqScanFilter[] = [],
  workers = 0,
  reachesResult = true,
) {
  const filter = node.Filter;
  const planWorkers = node["Workers Planned"] ?? workers;
  if (
    node["Node Type"] === "Seq Scan" &&
    node.Schema === schema &&
    node["Relation Name"] &&
    filter
  ) {
    const read = readFilter(filter);
    // A parallel scan's `Plan Rows` is per process: scale it back by Postgres'
    // own divisor (costsize.c `get_parallel_divisor`, leader participating).
    const divisor = node["Parallel Aware"] ? planWorkers + Math.max(0, 1 - 0.3 * planWorkers) : 1;
    if (read) {
      out.push({
        table: node["Relation Name"],
        ...read,
        planRows: (node["Plan Rows"] ?? 0) * divisor,
        rowsReachResult: reachesResult && !node.Plans?.length,
      });
    }
  }
  const children = node.Plans ?? [];
  // A filter, one-time or not, or an `ON CONFLICT` can drop rows the scan kept.
  const passes =
    reachesResult &&
    children.length === 1 &&
    ROW_PRESERVING.has(node["Node Type"] ?? "") &&
    !node.Filter &&
    !node["One-Time Filter"] &&
    !node["Conflict Resolution"];
  for (const child of children) seqScanFilters(child, schema, out, planWorkers, passes);
  return out;
}

// The table's size, whether every column exists (a `::text`-compared one as
// varchar), and whether a valid,
// non-partial btree / hash index's first n key columns are exactly the n
// columns (in any order) — the same coverage rule as Tier 0's FK check — with
// the range column ($5, if any) the nth of a btree: an index leading with the
// range column reads every row in the range, and a hash index serves no range.
const TABLE_CHECK_SQL = `
WITH cols AS (SELECT json_array_elements_text($3::text::json) AS name)
SELECT GREATEST(c.reltuples, 0)::float8 AS row_estimate,
       pg_catalog.pg_total_relation_size(c.oid)::float8 AS table_bytes,
       (SELECT count(*) FROM pg_catalog.pg_attribute a
         WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
           AND a.attname IN (SELECT name FROM cols)
           AND (a.attname NOT IN (SELECT json_array_elements_text($4::text::json))
                OR a.atttypid = 'pg_catalog.varchar'::pg_catalog.regtype))::int AS known_columns,
       CASE WHEN EXISTS (
         SELECT 1 FROM pg_catalog.pg_index i
         JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
         JOIN pg_catalog.pg_am am ON am.oid = ic.relam
         WHERE i.indrelid = c.oid AND i.indisvalid AND i.indpred IS NULL
           AND am.amname IN ('btree', 'hash')
           AND i.indnkeyatts >= (SELECT count(*) FROM cols)
           AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
                  FROM unnest((i.indkey::int2[])[0:(SELECT count(*) FROM cols)::int - 1]) AS k(attnum)
                  JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum)
             = (SELECT array_agg(name ORDER BY name) FROM cols)
           AND ($5::text IS NULL OR am.amname = 'btree' AND $5::text = (
                 SELECT a.attname::text FROM pg_catalog.pg_attribute a
                  WHERE a.attrelid = c.oid
                    AND a.attnum = (i.indkey::int2[])[(SELECT count(*) FROM cols)::int - 1]))
       ) THEN 1 ELSE 0 END AS covered,
       c.relispartition AS is_partition
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'r'`;

// Whether `p`'s index serves `scan` as the table check reads an existing one:
// its first n keys are the scan's n columns, in any order, the range column nth.
const serves = (p: CreateIndexProposal, scan: SeqScanFilter) => {
  const lead = p.columns.slice(0, scan.columns.length);
  return (
    p.table === scan.table &&
    lead.length === scan.columns.length &&
    scan.columns.every((c) => lead.includes(c)) &&
    (scan.rangeColumn === null || lead.at(-1) === scan.rangeColumn)
  );
};

// Where each planned fingerprint dropped out, counted per observe and set on
// the span; the spike's CI log prints it (counts only, never a query).
export type Tier1Funnel = {
  // Candidates before the per-observe cap; those past it wait for a later observe.
  candidates: number;
  // Not planned: the statement names app code, which planning would run.
  appCode: number;
  planned: number;
  unplanned: number;
  // The SQLSTATE each unplanned fingerprint failed with.
  unplannedCodes: string[];
  // Seq scan nodes on the attached schema that filter rows, and those whose
  // filter Tier 1 reads: an AND of equalities, with at most one range column
  // (`rangeScans` of them have one).
  filteredScans: number;
  readScans: number;
  rangeScans: number;
  // The shape of each filtered scan Tier 1 doesn't read:
  // `or`, `range`, `pattern` (LIKE / regex) or `other`.
  unreadShapes: string[];
  // Not a plain table of the schema (a materialized view, or dropped since
  // the plan).
  notTable: number;
  covered: number;
  unknownColumns: number;
  unanalyzed: number;
  // A parameter-bound range whose rows the statement doesn't return as is (an
  // aggregate, a join, a limit): its selectivity is unmeasured, so no proposal.
  unjudgedRanges: number;
  unselective: number;
  // Each unselective scan's share of its table's rows, in whole % (measured
  // per call on a parameter-bound range, else the plan's estimate), and that
  // table's row estimate.
  unselectivePct: number[];
  unselectiveRows: number[];
  // A selective, unindexed lookup on one partition: the index belongs on the
  // partitioned parent (built per partition, then attached), a multi-statement
  // apply the loop doesn't run yet.
  partitions: number;
};

export const newTier1Funnel = (): Tier1Funnel => ({
  candidates: 0,
  appCode: 0,
  planned: 0,
  unplanned: 0,
  unplannedCodes: [],
  filteredScans: 0,
  readScans: 0,
  rangeScans: 0,
  unreadShapes: [],
  notTable: 0,
  covered: 0,
  unknownColumns: 0,
  unanalyzed: 0,
  unjudgedRanges: 0,
  unselective: 0,
  unselectivePct: [],
  unselectiveRows: [],
  partitions: 0,
});

// A plan over hundreds of partitions repeats one reason per partition: the
// per-scan lists stop at this many so the span stays small; the counts stay exact.
const MAX_REASONS = 50;
const noteReason = <T>(list: T[], reason: T) => {
  if (list.length < MAX_REASONS) list.push(reason);
};

// The shape a filter Tier 1 doesn't read yet takes — counts the next shape to
// read, never prints the filter. `range` here is one Tier 1 can't serve with
// one index: two range columns, or a bound it can't read as a value.
function filterShape(filter: string): string {
  if (/\bOR\b/.test(filter)) return "or";
  if (/ (?:<|>|<=|>=) /.test(filter)) return "range";
  if (/ (?:~~\*?|!~~\*?|~\*?|!~\*?) /.test(filter)) return "pattern";
  return "other";
}

function countFilteredScans(node: PlanNode, schema: string, funnel: Tier1Funnel): void {
  const filter = node["Node Type"] === "Seq Scan" && node.Schema === schema && node.Filter;
  if (filter) {
    funnel.filteredScans++;
    if (!readFilter(filter)) noteReason(funnel.unreadShapes, filterShape(filter));
  }
  for (const child of node.Plans ?? []) countFilteredScans(child, schema, funnel);
}

// Turn the window's hot fingerprints into Tier 1 proposals, heaviest first;
// one proposal per (table, column set). A fingerprint that doesn't plan under
// the observer's role (search_path, a dropped table, a missing privilege,
// Postgres < 16) is skipped and counted on the span, never guessed at; a
// failure the server didn't answer (a lost connection) or a catalog query
// failure throws (`GLOBAL-012`) rather than read as "nothing to change".
export function observePostgresWorkload(
  query: PostgresQueryFn,
  schema: string,
  window: FingerprintWindow[],
  funnel: Tier1Funnel = newTier1Funnel(),
): Promise<CreateIndexProposal[]> {
  return withObserveSpan("observe_workload", schema, async (span) => {
    const proposals: CreateIndexProposal[] = [];
    const candidates = await tier1Candidates(query, schema, window, funnel);
    funnel.candidates = candidates.length;
    for (const w of candidates.slice(0, MAX_FINGERPRINTS)) {
      let plan: PlanNode;
      try {
        const { rows } = await query(`EXPLAIN (GENERIC_PLAN, VERBOSE, FORMAT JSON) ${w.query}`, []);
        const raw = Object.values(rows[0] ?? {})[0];
        plan = (typeof raw === "string" ? JSON.parse(raw) : raw)[0].Plan;
      } catch (err) {
        // postgres.js and Neon both set `severity` on an error the server sent.
        if (!(err as { severity?: unknown }).severity) throw err;
        funnel.unplanned++;
        noteReason(funnel.unplannedCodes, String((err as { code?: unknown }).code ?? "unknown"));
        continue;
      }
      funnel.planned++;
      countFilteredScans(plan, schema, funnel);
      for (const scan of seqScanFilters(plan, schema)) {
        funnel.readScans++;
        if (scan.rangeColumn) funnel.rangeScans++;
        // A scan an earlier proposal serves (`serves`): an equality on (a, b)
        // after an index on (a, b, c), or a range on b after an equality on a,
        // would otherwise propose an index the earlier one already is.
        if (proposals.some((p) => serves(p, scan))) continue;
        const { rows } = await query(TABLE_CHECK_SQL, [
          schema,
          scan.table,
          JSON.stringify(scan.columns),
          JSON.stringify(scan.textCast),
          scan.rangeColumn,
        ]);
        const t = rows[0];
        if (!t) {
          funnel.notTable++;
          continue;
        }
        if (Number(t["covered"]) === 1) {
          funnel.covered++;
          continue;
        }
        if (Number(t["known_columns"]) !== scan.columns.length) {
          funnel.unknownColumns++;
          continue;
        }
        const rowEstimate = Number(t["row_estimate"]);
        if (rowEstimate <= 0) {
          funnel.unanalyzed++;
          continue;
        }
        if (scan.paramRange && !scan.rowsReachResult) {
          funnel.unjudgedRanges++;
          continue;
        }
        const scanRows = scan.paramRange ? w.rows / w.calls : scan.planRows;
        if (scanRows / rowEstimate > MAX_SELECTIVITY) {
          funnel.unselective++;
          noteReason(funnel.unselectivePct, Math.round((100 * scanRows) / rowEstimate));
          noteReason(funnel.unselectiveRows, Math.round(rowEstimate));
          continue;
        }
        if (t["is_partition"] === true) {
          funnel.partitions++;
          continue;
        }
        proposals.push(
          createIndexProposal({
            tier: 1,
            schema,
            table: scan.table,
            columns: scan.columns,
            reason: `A query that ran ${w.calls} times (mean ${w.meanMs.toFixed(2)} ms, p95 ≈ ${w.p95EstimateMs.toFixed(2)} ms est.) scans all of ${scan.table} to filter on ${scan.columns.join(", ")}${scan.rangeColumn ? ` (a range on ${scan.rangeColumn})` : ""}; an index on them serves it directly.`,
            evidence: {
              rowEstimate,
              tableBytes: Number(t["table_bytes"]),
              workload: {
                fingerprint: w.fingerprint,
                calls: w.calls,
                meanMs: w.meanMs,
                p95EstimateMs: w.p95EstimateMs,
              },
            },
          }),
        );
      }
    }
    // snake_case like every other attribute; `nlqdb.dba.unplanned` matches D1's.
    for (const [k, v] of Object.entries(funnel))
      span.setAttribute(`nlqdb.dba.${k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`, v);
    return proposals;
  });
}
