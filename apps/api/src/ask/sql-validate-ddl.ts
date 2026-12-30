// DDL allow-list — defense-in-depth for the db.create path
// (docs/architecture.md §3.6.5, SK-HDC-006). Sibling of `sql-validate.ts`,
// which guards the read/write `/v1/ask` path; same primitives, two
// distinct files, **non-overlapping verb sets** so each one is
// trivially auditable. See `docs/features/hosted-db-create/FEATURE.md`
// SK-HDC-006 for why duplication is the point — a reviewer asking
// "could the LLM ever execute DROP?" reads exactly one short file
// (`sql-validate.ts`); a reviewer asking "could the compiler emit
// pg_sleep?" reads exactly this one.
//
// What this validates: the byte-string output of
// `apps/api/src/db-create/compile-ddl.ts` — `CREATE TABLE`,
// `ALTER TABLE … ADD CONSTRAINT … FOREIGN KEY …`, `CREATE INDEX`.
// (CREATE SCHEMA is not emitted by the compiler; the provisioner
// creates the schema directly.) Anything else is rejected: every
// destructive verb (DROP / TRUNCATE / GRANT / REVOKE), `pg_catalog` /
// `information_schema` references in any RangeVar or qualified
// FuncCall, and the side-effecting function set per
// `docs/research-receipts.md §10` (`pg_sleep`, `dblink_*`, `lo_*`,
// `pg_read_file`, `pg_ls_dir`, `COPY ... FROM PROGRAM`). Also a DBA
// proposal's DDL and inverse, against its kind's verb set
// (`validateProposalDdl`, `GLOBAL-043` item 7).
//
// Why libpg_query and not node-sql-parser:
//   `sql-validate.ts` (read/write) uses node-sql-parser because it's
//   smaller and the read/write verb set is simple. The DDL path needs
//   the actual Postgres parser because (a) DDL grammar varies between
//   PG-specific variants node-sql-parser doesn't fully cover (e.g.
//   `MATERIALIZED VIEW`), and (b) AST node names like `AlterTableCmd
//   .subtype === AT_AddConstraint` are PG-internal; matching on them
//   gives us a tight allow rule.
//
// This module is pure / synchronous. The provisioner
// (`apps/api/src/db-create/neon-provision.ts`, Worksheet C) executes
// the SQL after this validator says ok.

import {
  checkLabels,
  defaultLabel,
  type RetypeColumnProposal,
  retypeColumnProposal,
} from "@nlqdb/db";
import type {
  AlterTableCmd,
  AlterTableStmt,
  ColumnDef,
  Constraint,
  ConstrType,
  CopyStmt,
  DropStmt,
  FuncCall,
  IndexStmt,
  Node,
  RangeVar,
  RawStmt,
} from "libpg-query";
import { loadModule, parseSync } from "./libpg-query-worker.js";

// libpg_query is a WASM build; the module loader is async-only.
// Top-level await keeps the public API (parseSync) synchronous —
// any importer of this module just inherits the one-time init wait.
// Bundle-weight note (GLOBAL-013): this module is never statically
// imported from the `/v1/ask` cold-start graph. That graph pulls
// `sql-validate.ts` (node-sql-parser, read/write); the paths that
// need this file — the create path, widen-on-write (SK-SCHEMA-008) and
// the apply verb (`dba-verbs.ts`) — reach it through a dynamic `import()`
// and pay the WASM init only when they fire.
//
// A failed init rejects this module, so every dynamic `import()` of it
// rejects too. The first two treat that as a normal failure of the
// step they were running (create → 422 `compile_failed` per
// SK-HDC-006; widen-on-write → the `schema_mismatch` fall-through in
// `ask/orchestrate.ts`) — never an uncaught 500. The apply verb fails
// closed: a 500 before any ledger claim or socket.
await loadModule();

export type DdlValidationResult =
  | { ok: true }
  | {
      ok: false;
      reason: DdlValidationFailureReason;
      statement: string;
      details?: unknown;
    };

export type DdlValidationFailureReason =
  "parse_failed" | "destructive_verb" | "system_schema_ref" | "side_effect_function";

const SIDE_EFFECT_FUNCTIONS = new Set([
  "pg_sleep",
  "pg_sleep_for",
  "pg_sleep_until",
  "lo_import",
  "lo_export",
  "lo_creat",
  "lo_create",
  "pg_read_file",
  "pg_read_binary_file",
  "pg_ls_dir",
  "pg_stat_file",
]);

function isDblink(name: string): boolean {
  return name === "dblink" || name.startsWith("dblink_");
}

type NodeKey = keyof Node;

// libpg_query wraps every node as `{ <NodeKind>: <body> }`. Pulls the
// single key out so the walk can dispatch on it without an explicit
// `if ("DropStmt" in node)` chain at every level.
function nodeKind(node: unknown): NodeKey | null {
  if (node === null || typeof node !== "object") return null;
  const keys = Object.keys(node);
  if (keys.length === 0) return null;
  return keys[0] as NodeKey;
}

type RejectHit = {
  reason: DdlValidationFailureReason;
  details?: unknown;
};

function checkAlterTable(stmt: AlterTableStmt): RejectHit | null {
  // ALTER TABLE is allowed iff every cmd in the stmt is one of:
  //   • AT_AddConstraint of a FOREIGN KEY — the FK-attach pass the create
  //     compiler emits (compile-ddl.ts);
  //   • AT_AddColumn of a nullable, no-default, unconstrained column — the
  //     widen-on-write compiler's ADD COLUMN (compile-write-ddl.ts,
  //     GLOBAL-041 Phase A / SK-SCHEMA-008).
  // Any other subtype (drop column, drop constraint, set default, …) reverts
  // to the destructive bucket — no compiler emits it, so seeing one means a
  // regression.
  const allowedContype: ConstrType = "CONSTR_FOREIGN";
  for (const cmd of stmt.cmds ?? []) {
    const inner = (cmd as { AlterTableCmd?: AlterTableCmd }).AlterTableCmd;
    if (!inner) continue;
    if (inner.subtype === "AT_AddConstraint") {
      // AT_AddConstraint allows non-FK constraints in principle (CHECK,
      // UNIQUE, PRIMARY KEY). Our compiler only emits CONSTR_FOREIGN —
      // narrow accordingly so a future bug emitting `ADD CHECK (1=0)`
      // can't slip through.
      const def = (inner.def as { Constraint?: Constraint } | undefined)?.Constraint;
      if (!def || def.contype !== allowedContype) {
        return {
          reason: "destructive_verb",
          details: { constraint_kind: def?.contype ?? null },
        };
      }
      continue;
    }
    if (inner.subtype === "AT_AddColumn") {
      // Widen adds columns NULLable with no default (SK-SCHEMA-008): a plain
      // `ADD COLUMN "x" TYPE` parses to a ColumnDef with no constraints and no
      // default. A NOT NULL / DEFAULT / CHECK / UNIQUE / PK add attaches a
      // Constraint node (or the not-null / default flags) — reject any of
      // those so the added column is provably nullable and effect-free on the
      // table's existing rows.
      const colDef = (inner.def as { ColumnDef?: ColumnDef } | undefined)?.ColumnDef;
      const hasConstraint = (colDef?.constraints?.length ?? 0) > 0;
      if (
        hasConstraint ||
        colDef?.is_not_null === true ||
        colDef?.raw_default != null ||
        colDef?.cooked_default != null
      ) {
        return {
          reason: "destructive_verb",
          details: { add_column_not_plain: colDef?.colname ?? null },
        };
      }
      continue;
    }
    return {
      reason: "destructive_verb",
      details: { altercmd_subtype: inner.subtype },
    };
  }
  return null;
}

function checkCopyStmt(stmt: CopyStmt): RejectHit | null {
  if (stmt.is_program === true) {
    return { reason: "side_effect_function", details: { copy_from_program: true } };
  }
  return null;
}

function checkRangeVar(rv: RangeVar): RejectHit | null {
  const schema = rv.schemaname?.toLowerCase();
  if (schema === "pg_catalog" || schema === "information_schema") {
    return { reason: "system_schema_ref", details: { schema: rv.schemaname } };
  }
  return null;
}

function checkFuncCall(fc: FuncCall): RejectHit | null {
  // Function name is a list of `String` nodes — `["pg_catalog", "pg_sleep"]`
  // or just `["pg_sleep"]`. We check both the unqualified tail (covers the
  // common case) and the qualified form (covers `SELECT pg_catalog.pg_sleep(1)`).
  const parts: string[] = [];
  for (const seg of fc.funcname ?? []) {
    const sval = (seg as { String?: { sval?: string } }).String?.sval;
    if (typeof sval === "string") parts.push(sval.toLowerCase());
  }
  if (parts.length === 0) return null;
  const tail = parts[parts.length - 1] ?? "";
  if (parts[0] === "pg_catalog" || parts[0] === "information_schema") {
    return { reason: "system_schema_ref", details: { funcname: parts.join(".") } };
  }
  if (SIDE_EFFECT_FUNCTIONS.has(tail) || isDblink(tail)) {
    return { reason: "side_effect_function", details: { funcname: tail } };
  }
  return null;
}

// The AST walk is the actual reject engine — every other helper feeds
// it. Three categories the walk hunts for:
//   1. destructive top-level / embedded verbs (Drop, Truncate, Grant,
//      Revoke, plus Alter unless it's AT_AddConstraint of a FK);
//   2. system schema references in any RangeVar (covers FROM
//      pg_catalog.x AND `WITH x AS (DELETE FROM information_schema.…)`
//      style hides);
//   3. side-effect function calls (pg_sleep, dblink, lo_import, …).
function walkNode(node: unknown): RejectHit | null {
  if (node === null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = walkNode(item);
      if (hit) return hit;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const kind = nodeKind(obj);

  if (kind === "DropStmt") {
    return { reason: "destructive_verb", details: { stmt: "DropStmt" } };
  }
  if (kind === "TruncateStmt") {
    return { reason: "destructive_verb", details: { stmt: "TruncateStmt" } };
  }
  if (kind === "GrantStmt") {
    return { reason: "destructive_verb", details: { stmt: "GrantStmt" } };
  }
  if (kind === "GrantRoleStmt") {
    return { reason: "destructive_verb", details: { stmt: "GrantRoleStmt" } };
  }
  if (kind === "AlterTableStmt") {
    const hit = checkAlterTable(obj["AlterTableStmt"] as AlterTableStmt);
    if (hit) return hit;
  }
  if (kind === "CopyStmt") {
    const hit = checkCopyStmt(obj["CopyStmt"] as CopyStmt);
    if (hit) return hit;
  }
  if (kind === "RangeVar") {
    const hit = checkRangeVar(obj["RangeVar"] as RangeVar);
    if (hit) return hit;
  }
  if (kind === "FuncCall") {
    const hit = checkFuncCall(obj["FuncCall"] as FuncCall);
    if (hit) return hit;
  }

  // Recurse. Skip the `kind` key itself only after we've inspected it —
  // we still need to descend into its body to catch nested patterns
  // (`AlterTableCmd.def.Constraint` was already handled, but FK
  // refs to pg_catalog tables would live inside `Constraint.pktable`).
  for (const value of Object.values(obj)) {
    const hit = walkNode(value);
    if (hit) return hit;
  }
  return null;
}

export function validateCompiledDdl(statements: string[]): DdlValidationResult {
  for (const stmt of statements) {
    let parsed: { stmts?: RawStmt[] };
    try {
      parsed = parseSync(stmt) as { stmts?: RawStmt[] };
    } catch (err) {
      return {
        ok: false,
        reason: "parse_failed",
        statement: stmt,
        details: err instanceof Error ? err.message : String(err),
      };
    }
    const hit = walkNode(parsed.stmts ?? []);
    if (hit) {
      return {
        ok: false,
        reason: hit.reason,
        statement: stmt,
        details: hit.details,
      };
    }
  }
  return { ok: true };
}

// `GLOBAL-043` item 7 — the only DDL nlqdb runs under an attached DB's owner
// role: one index build and one drop of that same index, as a proposal's DDL
// and its stored inverse — `create_index` builds then drops, `drop_index`
// (playbook kind 1, item 8) drops then rebuilds. The build is one
// schema-qualified `CREATE INDEX CONCURRENTLY`, clean of the walk's hits above;
// never `UNIQUE`, which would refuse the app's writes, nor `IF NOT EXISTS`,
// which would adopt an index the app already has. The drop is one
// `DROP INDEX CONCURRENTLY` of that index without `CASCADE`, so it may never
// reach another object. A `tune_autovacuum` (kind 2) sets one table's
// `autovacuum_vacuum_scale_factor` to a fraction and its inverse resets that
// one parameter on the same table — no other storage parameter, no TOAST one,
// no database-qualified name and no `pg_` schema (Postgres reserves the prefix).
// A `retype_column` (kind 3) is a `DO` block libpg_query reads as one opaque
// string, so it runs only when its DDL and inverse are exactly what
// `retypeColumnProposal` renders from its own fields, each checked first
// (`checkRetype`).
export function validateProposalDdl(
  p:
    | { kind: "create_index" | "drop_index" | "tune_autovacuum"; ddl: string; inverse: string }
    | RetypeColumnProposal,
): DdlValidationResult {
  if (p.kind === "retype_column") return checkRetype(p);
  if (p.kind === "tune_autovacuum") {
    const set = checkScaleFactor(p.ddl, "AT_SetRelOptions");
    if (!set.ok) return set;
    const reset = checkScaleFactor(p.inverse, "AT_ResetRelOptions");
    if (!reset.ok) return reset;
    if (reset.schema !== set.schema || reset.table !== set.table) {
      return {
        ok: false,
        reason: "destructive_verb",
        statement: p.inverse,
        details: { want: `RESET on ${set.schema}.${set.table}` },
      };
    }
    return { ok: true };
  }
  const [build, drop] = p.kind === "drop_index" ? [p.inverse, p.ddl] : [p.ddl, p.inverse];
  const built = checkIndexBuild(build);
  if (!built.ok) return built;
  return checkIndexDrop(drop, built.schema, built.name);
}

// The fields a retype's two statements are rendered from, each the shape its
// observer reads from the catalog: a text type, a CHECK closing the column to
// exactly the enum's labels (`checkLabels`, which admits only quoted labels in
// `pg_get_constraintdef`'s own form), a default that is one of them, and no
// `pg_` schema. Then the statements must be that render, byte for byte.
function checkRetype(p: RetypeColumnProposal): DdlValidationResult {
  const refuse = (want: string): DdlValidationResult => ({
    ok: false,
    reason: "destructive_verb",
    statement: p.ddl,
    details: { want },
  });
  if (!p.schema || !p.table || !p.column || p.schema.startsWith("pg_")) {
    return refuse("a schema outside pg_, a table and a column");
  }
  const labels = columnIdents(p.column)
    .map((ident) => checkLabels(p.check.def, ident))
    .find((l) => l !== null);
  // JSON, not a joined string: no label byte can make two lists encode alike.
  const same = (a: string[], b: string[]) =>
    JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (!labels || !same(labels, p.labels)) {
    return refuse(`CHECK (${p.column} IN (the enum's labels))`);
  }
  const d = p.columnDefault;
  if (d && (defaultLabel(d.expr) !== d.label || !labels.includes(d.label))) {
    return refuse("a default that is one of the labels");
  }
  let want: RetypeColumnProposal;
  try {
    want = retypeColumnProposal(p);
  } catch {
    return refuse("a text or varchar column");
  }
  if (p.to !== want.to || p.ddl !== want.ddl || p.inverse !== want.inverse) {
    return refuse("the retype rendered from its fields");
  }
  return { ok: true };
}

// The spellings `pg_get_constraintdef` may use for the column: always the
// quoted one; bare when `quote_ident` would leave it bare — lower case, and
// read by the parser as that column, not a keyword (`user` is CURRENT_USER).
function columnIdents(column: string): string[] {
  const quoted = `"${column.replaceAll('"', '""')}"`;
  if (!/^[a-z_][a-z0-9_]*$/.test(column)) return [quoted];
  const parsed = parseOne(`SELECT ${column}`);
  const select = parsed.ok
    ? (parsed.stmt as { SelectStmt?: { targetList?: Node[] } } | undefined)?.SelectStmt
    : undefined;
  const target = select?.targetList?.length === 1 ? select.targetList[0] : undefined;
  const ref = (target as { ResTarget?: { val?: Node } } | undefined)?.ResTarget?.val as
    | { ColumnRef?: { fields?: { String?: { sval?: string } }[] } }
    | undefined;
  const fields = ref?.ColumnRef?.fields;
  return fields?.length === 1 && fields[0]?.String?.sval === column ? [quoted, column] : [quoted];
}

const SCALE_FACTOR = "autovacuum_vacuum_scale_factor";

function checkScaleFactor(
  statement: string,
  subtype: "AT_SetRelOptions" | "AT_ResetRelOptions",
): { ok: true; schema: string; table: string } | (DdlValidationResult & { ok: false }) {
  const parsed = parseOne(statement);
  if (!parsed.ok) return parsed;
  const alter = (parsed.stmt as { AlterTableStmt?: AlterTableStmt } | undefined)?.AlterTableStmt;
  const cmd = (alter?.cmds?.length === 1 ? alter.cmds[0] : undefined) as
    | { AlterTableCmd?: AlterTableCmd }
    | undefined;
  const items = (cmd?.AlterTableCmd?.def as { List?: { items?: Node[] } } | undefined)?.List?.items;
  const def = (items?.length === 1 ? items[0] : undefined) as
    | { DefElem?: { defname?: string; defnamespace?: string; arg?: Node } }
    | undefined;
  const fval = (def?.DefElem?.arg as { Float?: { fval?: string } } | undefined)?.Float?.fval;
  const fraction = Number(fval);
  const value =
    subtype === "AT_SetRelOptions" ? fraction > 0 && fraction < 1 : def?.DefElem?.arg === undefined;
  const schema = alter?.relation?.schemaname;
  const table = alter?.relation?.relname;
  if (
    alter?.objtype !== "OBJECT_TABLE" ||
    cmd?.AlterTableCmd?.subtype !== subtype ||
    def?.DefElem?.defname !== SCALE_FACTOR ||
    def.DefElem.defnamespace !== undefined ||
    !value ||
    !schema ||
    !table ||
    alter.relation?.catalogname !== undefined ||
    schema.startsWith("pg_") ||
    checkRangeVar(alter.relation as RangeVar)
  ) {
    return {
      ok: false,
      reason: "destructive_verb",
      statement,
      details: { want: `AlterTableStmt ${subtype} (${SCALE_FACTOR})` },
    };
  }
  return { ok: true, schema, table };
}

function checkIndexBuild(
  statement: string,
): { ok: true; schema: string; name: string } | (DdlValidationResult & { ok: false }) {
  const build = parseOne(statement);
  if (!build.ok) return build;
  const idx = (build.stmt as { IndexStmt?: IndexStmt } | undefined)?.IndexStmt;
  const schema = idx?.relation?.schemaname;
  if (
    !idx?.concurrent ||
    idx.unique ||
    idx.if_not_exists ||
    !idx.idxname ||
    !idx.relation ||
    !schema
  ) {
    return { ok: false, reason: "destructive_verb", statement, details: { want: "IndexStmt" } };
  }
  const hit = checkRangeVar(idx.relation) ?? walkNode(build.stmt);
  if (hit) return { ok: false, reason: hit.reason, statement, details: hit.details };
  return { ok: true, schema, name: idx.idxname };
}

function checkIndexDrop(statement: string, schema: string, name: string): DdlValidationResult {
  const parsed = parseOne(statement);
  if (!parsed.ok) return parsed;
  const drop = (parsed.stmt as { DropStmt?: DropStmt } | undefined)?.DropStmt;
  const names = (drop?.objects?.length === 1 ? drop.objects : []).flatMap((o) =>
    ((o as { List?: { items?: Node[] } }).List?.items ?? []).map(
      (n) => (n as { String?: { sval?: string } }).String?.sval,
    ),
  );
  const sameIndex = names.length === 2 && names[0] === schema && names[1] === name;
  const restrict = drop?.behavior !== "DROP_CASCADE";
  if (!drop?.concurrent || drop.removeType !== "OBJECT_INDEX" || !restrict || !sameIndex) {
    return {
      ok: false,
      reason: "destructive_verb",
      statement,
      details: { want: `DropStmt of ${schema}.${name}` },
    };
  }
  return { ok: true };
}

// Parses one statement; anything else (none, several, unparseable) fails.
function parseOne(
  statement: string,
): { ok: true; stmt: Node | undefined } | (DdlValidationResult & { ok: false }) {
  try {
    const parsed = parseSync(statement) as { stmts?: RawStmt[] };
    if (parsed.stmts?.length === 1) return { ok: true, stmt: parsed.stmts[0]?.stmt };
    return {
      ok: false,
      reason: "destructive_verb",
      statement,
      details: { stmts: parsed.stmts?.length ?? 0 },
    };
  } catch (err) {
    const details = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: "parse_failed", statement, details };
  }
}
