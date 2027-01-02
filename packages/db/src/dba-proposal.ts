// The DBA loop's one object (`GLOBAL-043` item 4): a proposed change with its
// DDL, its stored inverse and the evidence that produced it. Engine-agnostic —
// a Postgres or D1 observer emits the same shape, and apply / verify / revert
// (later item-1a slices) consume it without knowing which observer made it.
// `kind` is the discriminant of one union (`SK-MIGRATE-003`); adding a kind is
// a union member, a compiler arm and an inverse — nothing else.
// `createIndexProposal` renders Postgres DDL, `createD1IndexProposal` SQLite's;
// `dropIndexProposal` renders Postgres's drop, `dropD1IndexProposal` SQLite's;
// `autovacuumProposal` is Postgres only (SQLite has no vacuum daemon), and so
// is `retypeColumnProposal` (SQLite has no enum).

import { vettedCodeOnly } from "./dba-app-code.ts";
import { quoteIdent } from "./render-byo-postgres.ts";

export type CreateIndexProposal = {
  kind: "create_index";
  // Data tier the proposal came from (`GLOBAL-043` item 7): 0 = catalog only.
  tier: 0 | 1 | 2;
  schema: string;
  table: string;
  columns: string[];
  ddl: string;
  inverse: string;
  // One sentence a user can read on the proposal card.
  reason: string;
  // What the observer saw — the card's cost line (`END_GOAL.md` row 3). Tier 1
  // adds the query it would speed up, over the observed window: a Postgres
  // fingerprint (`workload`), or a D1 query text with its per-run rows read
  // (`d1Workload` — D1's analytics keep no percentile, so no p95).
  evidence: {
    rowEstimate: number;
    tableBytes: number;
    workload?: WorkloadEvidence;
    d1Workload?: {
      query: string;
      calls: number;
      meanMs: number;
      rowsRead: number;
      rowsReturned: number;
    };
  };
};

// One fingerprint as an observe window saw it: what a proposal speeds up
// (`create_index`), or what its verify re-reads (`drop_index`).
export type WorkloadEvidence = {
  fingerprint: string;
  calls: number;
  meanMs: number;
  p95EstimateMs: number;
};

// Playbook kind 1 (`GLOBAL-043` item 8): an index no query used over a whole
// observe window. Dropping it saves its upkeep on every write and its disk;
// verify re-reads the table's fingerprints from the window it was proposed in
// — the writes are the gain, a read that `regressed` reverts. `columns` are
// its key columns, for the card; `index` its own name, not nlqdb's.
export type DropIndexProposal = {
  kind: "drop_index";
  tier: 1;
  schema: string;
  table: string;
  index: string;
  columns: string[];
  ddl: string;
  inverse: string;
  reason: string;
  evidence: {
    rowEstimate: number;
    tableBytes: number;
    indexBytes: number;
    // The table's fingerprints in the window: reads guard, writes gain.
    // Empty on D1, whose window is query texts (`d1Workload`).
    reads: WorkloadEvidence[];
    writes: WorkloadEvidence[];
    d1Workload?: { reads: D1QueryEvidence[]; writes: D1QueryEvidence[] };
  };
};

// Playbook kind 2 (`GLOBAL-043` item 8): a table whose dead rows pile up under
// the server's vacuum trigger (`threshold + scale_factor × rows`, 0.2 by
// default: a fifth of the table dead before autovacuum starts). The proposal
// lowers the table's own scale factor so autovacuum keeps up; verify re-reads
// its table's fingerprints — the reads are the gain, any read or write that
// `regressed` (the extra vacuum work lands on both) reverts.
export type AutovacuumProposal = {
  kind: "tune_autovacuum";
  tier: 1;
  schema: string;
  table: string;
  scaleFactor: { from: number; to: number };
  ddl: string;
  inverse: string;
  reason: string;
  evidence: {
    rowEstimate: number;
    tableBytes: number;
    liveRows: number;
    deadRows: number;
    reads: WorkloadEvidence[];
    writes: WorkloadEvidence[];
  };
};

// Playbook kind 3 (`GLOBAL-043` item 8): a text column whose CHECK already
// closes it to a fixed set of values, retyped to an enum of exactly that set
// — 4 bytes a row instead of the label, so its table and indexes shrink and
// whole-table reads (a `GROUP BY` on it) wade through fewer pages. The writes
// it accepts don't change: the enum rejects what the CHECK rejected. Verify
// re-reads its table's fingerprints — the reads are the gain, any read or
// write that `regressed` reverts. `from` is the column's type as
// `format_type` names it; `labels` the enum's values in the column's
// collation order, so `ORDER BY` on it returns what it did as text. Its
// fingerprints carry their text: a statement on the retyped column plans with
// the enum's operators, so `pg_stat_statements` files it under a new queryid,
// and verify finds it again by its text.
export type RetypeColumnProposal = {
  kind: "retype_column";
  tier: 1;
  schema: string;
  table: string;
  column: string;
  from: string;
  to: string;
  labels: string[];
  // The CHECK the enum replaces, as `pg_get_constraintdef` renders it, and
  // the column's default as `pg_get_expr` renders it with its label: the
  // inverse restores both, and the DDL check re-renders both statements from
  // them (`validateProposalDdl`).
  check: { name: string; def: string };
  columnDefault: { expr: string; label: string } | null;
  ddl: string;
  inverse: string;
  reason: string;
  evidence: {
    rowEstimate: number;
    tableBytes: number;
    // `pg_stats.avg_width` of the column as text, in bytes.
    avgWidth: number;
    reads: TextedEvidence[];
    writes: TextedEvidence[];
    // The statements past the heaviest reads and writes that can name the
    // column: too light to judge the p95 on, but the enum can make them fail.
    watched: TextedEvidence[];
  };
};

export type TextedEvidence = WorkloadEvidence & { query: string };

// One D1 query text as a window saw it, per run: D1 bills rows read and rows
// written — an index adds one written row per indexed write — and keeps no
// percentile.
export type D1QueryEvidence = {
  query: string;
  calls: number;
  meanMs: number;
  rowsRead: number;
  rowsWritten: number;
};

// The ledger's union.
export type Proposal =
  CreateIndexProposal | DropIndexProposal | AutovacuumProposal | RetypeColumnProposal;

// Postgres index names share one namespace per schema and truncate past 63
// bytes. The name is `nlqdb_` (out of the app's own naming), a readable
// table/columns stem cut to fit, and a hash of the exact (table, columns): the
// stem alone is ambiguous (`a_b(c)` and `a(b_c)` both read `nlqdb_a_b_c`).
const PG_MAX_IDENT_BYTES = 63;

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function indexName(table: string, columns: string[]): string {
  const stem = new TextEncoder().encode(`nlqdb_${table}_${columns.join("_")}`);
  // stem + "_" + 8 hex <= 63 bytes. Decode drops a split multibyte tail.
  const head = new TextDecoder()
    .decode(stem.slice(0, PG_MAX_IDENT_BYTES - 9))
    .replace(/\uFFFD$/, "");
  return `${head}_${fnv1a(JSON.stringify([table, ...columns]))}`;
}

// `CONCURRENTLY` so the build never blocks the app's writes (`GLOBAL-043`).
// No `IF NOT EXISTS` on the build: a taken name fails loud (42P07) instead of
// a silent no-op whose inverse would drop an index this apply never made. A
// failed `CONCURRENTLY` build leaves an invalid index under this proposal's
// own name; its inverse clears it before a retry. `IF EXISTS` keeps a retried
// undo a no-op.
export function createIndexProposal(
  p: Omit<CreateIndexProposal, "kind" | "ddl" | "inverse">,
): CreateIndexProposal {
  const name = indexName(p.table, p.columns);
  const cols = p.columns.map(quoteIdent).join(", ");
  return {
    kind: "create_index",
    ...p,
    ddl: `CREATE INDEX CONCURRENTLY ${quoteIdent(name)} ON ${quoteIdent(p.schema)}.${quoteIdent(p.table)} (${cols})`,
    inverse: `DROP INDEX CONCURRENTLY IF EXISTS ${quoteIdent(p.schema)}.${quoteIdent(name)}`,
  };
}

// D1 (SQLite) has no `CONCURRENTLY` and no half-built index state, and the
// name is nlqdb's own hash of (table, columns), so `IF NOT EXISTS` only makes
// a retried apply a no-op (`002-rateme12-attach.md` §2). One schema: `main`.
// Columns are backtick-quoted: D1 reads an unknown double-quoted column as a
// string literal and would index that constant, never failing the build.
const sqliteColumn = (name: string) => `\`${name.replaceAll("`", "``")}\``;

export function createD1IndexProposal(
  p: Omit<CreateIndexProposal, "kind" | "schema" | "ddl" | "inverse">,
): CreateIndexProposal {
  const name = indexName(p.table, p.columns);
  const cols = p.columns.map(sqliteColumn).join(", ");
  return {
    kind: "create_index",
    ...p,
    schema: "main",
    ddl: `CREATE INDEX IF NOT EXISTS ${quoteIdent(name)} ON ${quoteIdent(p.table)} (${cols})`,
    inverse: `DROP INDEX IF EXISTS ${quoteIdent(name)}`,
  };
}

// The inverse is the index's own definition (`pg_get_indexdef`) built
// `CONCURRENTLY`, so a revert restores exactly what was dropped — partial
// predicate, access method and `INCLUDE` columns too. Unique indexes are never
// proposed, so the definition always starts `CREATE INDEX `. No `IF EXISTS`
// on the drop: an index gone before the apply fails loud rather than record a
// drop whose revert would build an index the app itself had removed.
export function dropIndexProposal(
  p: Omit<DropIndexProposal, "kind" | "tier" | "ddl" | "inverse"> & { indexDef: string },
): DropIndexProposal {
  const { indexDef, ...rest } = p;
  if (!indexDef.startsWith("CREATE INDEX ")) throw new Error(`not a plain index: ${p.index}`);
  return {
    kind: "drop_index",
    tier: 1,
    ...rest,
    ddl: `DROP INDEX CONCURRENTLY ${quoteIdent(p.schema)}.${quoteIdent(p.index)}`,
    inverse: indexDef.replace(/^CREATE INDEX /, "CREATE INDEX CONCURRENTLY "),
  };
}

// D1's drop: SQLite has no `CONCURRENTLY`, and the inverse is the index's own
// `sqlite_master.sql` — collations and sort orders too — which SQLite
// stores as `CREATE INDEX <name> …` however it was written. No `IF EXISTS` on
// the drop, as on Postgres.
export function dropD1IndexProposal(
  p: Omit<DropIndexProposal, "kind" | "tier" | "schema" | "ddl" | "inverse"> & {
    indexSql: string;
  },
): DropIndexProposal {
  const { indexSql, ...rest } = p;
  if (!/^CREATE INDEX /.test(indexSql)) throw new Error(`not a plain index: ${p.index}`);
  return {
    kind: "drop_index",
    tier: 1,
    ...rest,
    schema: "main",
    ddl: `DROP INDEX ${quoteIdent(p.index)}`,
    inverse: indexSql,
  };
}

// `SET` and `RESET` of an autovacuum storage parameter take a SHARE UPDATE
// EXCLUSIVE lock — the app's reads and writes run on. Proposed only where the
// table has no scale factor of its own, so `RESET` restores exactly what was
// there: the server's setting.
export function autovacuumProposal(
  p: Omit<AutovacuumProposal, "kind" | "tier" | "ddl" | "inverse">,
): AutovacuumProposal {
  const table = `${quoteIdent(p.schema)}.${quoteIdent(p.table)}`;
  return {
    kind: "tune_autovacuum",
    tier: 1,
    ...p,
    ddl: `ALTER TABLE ${table} SET (autovacuum_vacuum_scale_factor = ${p.scaleFactor.to})`,
    inverse: `ALTER TABLE ${table} RESET (autovacuum_vacuum_scale_factor)`,
  };
}

// One statement, so it runs atomically on any driver (postgres.js sends one
// statement per query): a `DO` block creates the enum and retypes the column,
// dropping the CHECK the enum replaces (its text comparison no longer parses)
// and re-setting the default as the enum's. The retype rewrites the table
// under an ACCESS EXCLUSIVE lock — the observer caps the table's size — and
// `lock_timeout` keeps it from queueing behind a long transaction while every
// other query on the table queues behind it. The inverse restores the column's
// own type, default and CHECK, then drops the enum. Each ends by analysing the
// column: a retype discards its statistics, and autovacuum won't re-gather
// them until the table's writes add up — until then every plan on it guesses.
// No `IF EXISTS` anywhere:
// a type name taken or a CHECK gone since the observe window fails loud.
const LOCK_TIMEOUT = "SET LOCAL lock_timeout = '3s';";
const TEXT_TYPE = /^(?:text|character varying(?:\(\d+\))?)$/;
// A name with a backslash is spelled `E'…'`, as `quote_literal` does: where
// `standard_conforming_strings` is off a plain literal reads the backslash as
// an escape, so the guard's `regclass` would name another table, or the name
// would close the literal and run as SQL.
const sqlLiteral = (s: string) => {
  const quoted = `'${s.replaceAll("'", "''").replaceAll("\\", "\\\\")}'`;
  return s.includes("\\") ? `E${quoted}` : quoted;
};
// The first of `$nlqdb$`, `$nlqdb_1$`, … the body doesn't hold, so no name or
// label closes the quote (a refusal would fail the DB's whole observe), and
// the same fields render the same block (`validateProposalDdl`).
const doBlock = (...statements: string[]) => {
  const body = [LOCK_TIMEOUT, ...statements].join("\n");
  let tag = "$nlqdb$";
  for (let n = 1; body.includes(tag); n++) tag = `$nlqdb_${n}$`;
  return `DO ${tag} BEGIN\n${body}\nEND ${tag}`;
};

export function retypeColumnProposal(
  p: Omit<RetypeColumnProposal, "kind" | "tier" | "to" | "ddl" | "inverse">,
): RetypeColumnProposal {
  const { check, columnDefault } = p;
  if (!TEXT_TYPE.test(p.from)) throw new Error(`not a text column: ${p.from}`);
  const name = indexName(p.table, [p.column]);
  const to = `${quoteIdent(p.schema)}.${quoteIdent(name)}`;
  const table = `${quoteIdent(p.schema)}.${quoteIdent(p.table)}`;
  const col = quoteIdent(p.column);
  const dropDefault = columnDefault ? [`ALTER COLUMN ${col} DROP DEFAULT`] : [];
  const setDefault = (expr: string) =>
    columnDefault ? [`ALTER COLUMN ${col} SET DEFAULT ${expr}`] : [];
  const retype = [
    `DROP CONSTRAINT ${quoteIdent(check.name)}`,
    ...dropDefault,
    `ALTER COLUMN ${col} TYPE ${to} USING ${col}::text::${to}`,
    ...setDefault(`${sqlLiteral(columnDefault?.label ?? "")}::${to}`),
  ];
  const restore = [
    ...dropDefault,
    `ALTER COLUMN ${col} TYPE ${p.from} USING ${col}::text`,
    ...setDefault(columnDefault?.expr ?? ""),
    `ADD CONSTRAINT ${quoteIdent(check.name)} ${check.def}`,
  ];
  // The rewrite rebuilds every index of the table and rechecks its
  // constraints, and `ANALYZE` computes every expression statistic, on each
  // row: refused, under the lock the rewrite takes anyway, unless the table
  // holds only vetted code (`dba-app-code.ts`).
  const oid = `${sqlLiteral(table)}::pg_catalog.regclass::pg_catalog.oid`;
  const guard = [
    `LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE;`,
    `IF NOT ${vettedCodeOnly(oid, { column: `(SELECT a.attnum FROM pg_catalog.pg_attribute a WHERE a.attrelid = ${oid} AND a.attname = ${sqlLiteral(p.column)})` })} THEN`,
    `RAISE EXCEPTION USING MESSAGE = ${sqlLiteral(`${p.schema}.${p.table} holds code outside pg_catalog and extensions (a function, operator class or type in an index, statistic, constraint or column), or an extension's function or operator, an app type or a whole row on ${p.column}, which its rewrite or ANALYZE could run on every row; not retyped`)};`,
    "END IF;",
  ];
  return {
    kind: "retype_column",
    tier: 1,
    ...p,
    to: name,
    ddl: doBlock(
      ...guard,
      `CREATE TYPE ${to} AS ENUM (${p.labels.map(sqlLiteral).join(", ")});`,
      `ALTER TABLE ${table} ${retype.join(", ")};`,
      `ANALYZE ${table} (${col});`,
    ),
    inverse: doBlock(
      ...guard,
      `ALTER TABLE ${table} ${restore.join(", ")};`,
      `DROP TYPE ${to};`,
      `ANALYZE ${table} (${col});`,
    ),
  };
}
