// Playbook kind 3 (`GLOBAL-043` item 8): text columns closed to a fixed set,
// retyped to an enum. A `status text CHECK (status IN (…))` stores its label
// on every row; an enum of exactly that set stores 4 bytes and accepts and
// rejects the same writes. Proposed only where the swap changes nothing an
// app sees on its own values but its speed:
//
// - the column is `text` or `varchar` at its type's own collation, closed by
//   one validated single-column CHECK of the form `IN ('a', 'b', …)`, and its
//   default, if any, is one of those labels;
// - nothing else depends on it — no view, FK, trigger, policy, generated
//   column, statistics object, other CHECK, or expression / partial index
//   (a plain btree or hash index the retype rebuilds — keyed on the column
//   only by `text_ops` in its collation: another operator class (even
//   `bpchar_ops`, default for char(n) but taking text), collation or method
//   has no enum twin, so the retype would fail);
// - Postgres prepares every statement of the window that names the table
//   against an enum of the set (`judgeEnumRetype`): an enum compared with
//   text, matched with it in a CASE, a set operation or a subquery's caller,
//   passed to a text function fails there. A text holding a string literal
//   is refused unsent: `pg_stat_statements` stores literals as parameters, so
//   a real window holds none, and a value outside the set arrives as the
//   parameter case below. A PL/pgSQL body is neither a statement of the
//   window nor a dependency Postgres records, so one that treats it as text
//   goes unseen;
// - its table holds only vetted code (`dba-app-code.ts`): the rewrite
//   rebuilds each index and rechecks each constraint, and `ANALYZE` computes
//   each statistic, on every row;
// - its label is at least `MIN_AVG_WIDTH` bytes on average (`pg_stats`), so
//   the 4-byte enum saves something; and its table is at most
//   `MAX_TABLE_BYTES`, since the retype rewrites it under an ACCESS EXCLUSIVE
//   lock — at ~100 MB/s, under 3 s;
// - the window read its table: verify judges it on those reads.
//
// What it does change, and the reason says so for the one who applies it: a
// value outside the set — written, or compared with as a parameter — now
// fails (22P02) where the text matched nothing or broke the CHECK (23514);
// and a client that types its string parameters `varchar` (JDBC's default
// `stringtype`) fails every comparison on the column (no `enum = varchar`
// operator). A failed statement leaves no `pg_stat_statements` row, so
// verify, judging p95s, sees neither.

import { vettedCodeOnly } from "./dba-app-code.ts";
import { namesColumn } from "./dba-apply-postgres.ts";
import { tableFingerprints } from "./dba-observe-postgres-unused.ts";
import { type FingerprintWindow, namedRelations } from "./dba-observe-postgres-workload.ts";
import {
  type RetypeColumnProposal,
  retypeColumnProposal,
  type TextedEvidence,
  type WorkloadEvidence,
} from "./dba-proposal.ts";
import { withObserveSpan } from "./dba-span.ts";
import type { PostgresQueryFn } from "./postgres.ts";

export const MIN_AVG_WIDTH = 8;
export const MAX_TABLE_BYTES = 256 * 1024 * 1024;
// `NAMEDATALEN - 1`: Postgres's limit on an enum label.
const MAX_LABEL_BYTES = 63;

// Every operator in it has an exact `pg_catalog` match (`::oid` on the `reg*`
// literals) and every function and cast is qualified, so on Postgres's default
// path (`pg_catalog` searched first) none resolves to one an app role created.
// A path that names `pg_catalog` after the app's schema lets an exact operator
// there win; only a path pinned for the connection closes that.
const CANDIDATES_SQL = `
SELECT c.relname AS table_name,
       a.attname AS column_name,
       pg_catalog.quote_ident(a.attname) AS column_ident,
       pg_catalog.format_type(a.atttypid, a.atttypmod) AS column_type,
       k.conname AS check_name,
       pg_catalog.pg_get_constraintdef(k.oid) AS check_def,
       pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr,
       s.avg_width::pg_catalog.float8 AS avg_width,
       GREATEST(c.reltuples, 0)::pg_catalog.float8 AS row_estimate,
       pg_catalog.pg_total_relation_size(c.oid)::pg_catalog.float8 AS table_bytes
FROM pg_catalog.pg_constraint k
JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.conkey[1]
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
JOIN pg_catalog.pg_stats s
  ON s.schemaname = n.nspname AND s.tablename = c.relname AND s.attname = a.attname AND NOT s.inherited
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
WHERE n.nspname = $1 AND k.contype = 'c' AND k.convalidated AND pg_catalog.cardinality(k.conkey) = 1
  AND c.relkind = 'r' AND NOT c.relispartition AND NOT c.relhassubclass
  AND t.typname IN ('text', 'varchar') AND t.typnamespace = 'pg_catalog'::pg_catalog.regnamespace::pg_catalog.oid
  AND a.attcollation = t.typcollation AND a.attgenerated = '' AND NOT a.attisdropped
  AND s.avg_width >= $2 AND pg_catalog.pg_total_relation_size(c.oid) <= $3
  AND ${vettedCodeOnly("c.oid", { column: "a.attnum" })}
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_depend dep
    WHERE dep.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid
      AND dep.refobjid = c.oid AND dep.refobjsubid = a.attnum
      AND NOT (dep.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass::pg_catalog.oid AND dep.objid = k.oid)
      AND NOT (dep.classid = 'pg_catalog.pg_attrdef'::pg_catalog.regclass::pg_catalog.oid AND dep.objid IS NOT DISTINCT FROM d.oid)
      AND NOT (dep.classid = 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
        JOIN pg_catalog.pg_am am ON am.oid = ic.relam
        WHERE i.indexrelid = dep.objid AND i.indexprs IS NULL AND i.indpred IS NULL
          AND am.amname IN ('btree', 'hash')
          AND NOT EXISTS (
            SELECT 1 FROM pg_catalog.generate_series(0, i.indnkeyatts - 1) key
            JOIN pg_catalog.pg_opclass o ON o.oid = i.indclass[key]
            WHERE i.indkey[key] = a.attnum
              AND (NOT (o.opcdefault AND o.opcintype = 'pg_catalog.text'::pg_catalog.regtype::pg_catalog.oid)
                   OR i.indcollation[key] <> a.attcollation))))
  )
ORDER BY c.relname, a.attname`;

// The column's labels in the column's collation order — the database's, as
// the query checked — so the enum sorts as the text did.
const COLLATED_SQL =
  "SELECT l FROM pg_catalog.json_array_elements_text($1::pg_catalog.text::pg_catalog.json) l ORDER BY l";

// `pg_get_constraintdef` of `IN ('a', 'b')` on a text column, and on a
// varchar one (compared as text); group 1 the column, 2 the label list.
const TEXT_CHECK = /^CHECK \(\((.+) = ANY \(ARRAY\[(.+)\]\)\)\)$/;
const VARCHAR_CHECK = /^CHECK \(\(\((.+)\)::text = ANY \(\(ARRAY\[(.+)\]\)::text\[\]\)\)\)$/;
const LABEL = "'((?:[^']|'')*)'::(?:text|character varying)";
const LABELS = new RegExp(`^${LABEL}(?:, ${LABEL})*$`);
const ONE_LABEL = new RegExp(LABEL, "g");
const DEFAULT = new RegExp(`^${LABEL}$`);

// The label of a column default `pg_get_expr` renders as one string
// constant, or null for any other default.
export function defaultLabel(expr: string): string | null {
  const m = DEFAULT.exec(expr);
  return m ? (m[1] ?? "").replaceAll("''", "'") : null;
}

// The labels of a CHECK closing `ident` to a set, or null for any other CHECK.
export function checkLabels(def: string, ident: string): string[] | null {
  const m = TEXT_CHECK.exec(def) ?? VARCHAR_CHECK.exec(def);
  if (!m || m[1] !== ident || !LABELS.test(m[2] ?? "")) return null;
  const labels = [...(m[2] ?? "").matchAll(ONE_LABEL)].map(([, l]) =>
    (l ?? "").replaceAll("''", "'"),
  );
  const bytes = (l: string) => new TextEncoder().encode(l).length;
  // A backslash reads one way under `standard_conforming_strings` and another
  // without it — in this def and in the DDL rendered from it — so refused.
  const odd = (l: string) => bytes(l) === 0 || bytes(l) > MAX_LABEL_BYTES || l.includes("\\");
  if (labels.some(odd)) return null;
  return new Set(labels).size === labels.length ? labels : null;
}

// Window statements that can't be prepared and that a retype can't break
// unseen: maintenance and DDL — one that ties the column to text (a view, an
// expression index, another CHECK) leaves a dependency the candidate query
// refuses — and `DO` blocks, this judge's own among them (a PL/pgSQL body is
// unseen either way). Any other kind is judged, so one Postgres can't prepare
// (`DECLARE`, `COPY (…)`, `CREATE TABLE … AS`) refuses the column.
const UNJUDGED =
  /^\s*(?:DO|VACUUM|ANALY[SZ]E|TRUNCATE|LOCK|REINDEX|CLUSTER|COMMENT|GRANT|REVOKE|EXPLAIN|(?:CREATE|DROP)\s+(?:UNIQUE\s+)?INDEX|ALTER\s+(?:TABLE|INDEX)|COPY\s+(?!\())\b/i;

export const ENUM_JUDGE = "nlqdb-enum-judge";

export type EnumJudgement =
  { safe: true; judged: number } | { safe: false; fingerprint: string | null; error: string };

// The judge's one statement. Its input is a JSON payload in a dollar quote
// whose tag the payload can't hold, so nothing in a statement's text is read
// as anything but data until `PREPARE` reads it — one statement each, as
// `judgeEnumRetype` checks before sending. The first free tag, not a random
// one: `pg_stat_statements` keeps the block, so the same window sends the
// same text and fills one entry, not one per run.
//
// Its own code runs on `search_path = pg_catalog, pg_temp`: an operator it
// calls with no exact `pg_catalog` match (`oid = regtype`, `json ->>
// unknown`) would otherwise resolve to one an app role can create in the
// schema or `public`, run as this role and outlive the rollback (a
// `nextval`). Only `PREPARE`, which runs nothing, sees the app's path. The
// declared types are qualified: they resolve when the block compiles, on the
// session's path, which a database owner can set to put its schema before
// `pg_catalog` — a domain named `text` there would run its CHECK on each
// assignment.
function judgeBlock(payload: string): string {
  let n = 0;
  while (payload.includes(`$nlqdb_${n}`)) n++;
  const tag = `nlqdb_${n}`;
  return `DO $${tag}_do$
DECLARE
  p pg_catalog.json;
  sch pg_catalog.text;
  tbl pg_catalog.text;
  col pg_catalog.text;
  rel pg_catalog.oid;
  app_path pg_catalog.text;
  prep pg_catalog.text;
  enum_array pg_catalog.oid;
  planted pg_catalog.oid[];
  cols pg_catalog.text;
  on_real pg_catalog.text;
  s pg_catalog.record;
  reached pg_catalog.bool;
  arrays pg_catalog.bool;
  judged pg_catalog.int4 := 0;
BEGIN
  PERFORM pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true);
  PERFORM pg_catalog.set_config('lock_timeout', '2s', true);
  p := $${tag}$${payload}$${tag}$::pg_catalog.json;
  sch := p->>'schema';
  tbl := p->>'table';
  col := p->>'column';
  rel := pg_catalog.to_regclass(pg_catalog.format('%I.%I', sch, tbl));
  IF rel IS NULL THEN RAISE EXCEPTION 'no table %.%', sch, tbl; END IF;
  app_path := pg_catalog.format('%I, public', sch);
  EXECUTE (SELECT pg_catalog.format('CREATE TYPE pg_temp.nlqdb_judge_enum AS ENUM (%s)',
    pg_catalog.string_agg(pg_catalog.quote_literal(e.l), ', ' ORDER BY e.n))
    FROM pg_catalog.json_array_elements_text(p->'labels') WITH ORDINALITY AS e(l, n));
  SELECT t.typarray INTO enum_array FROM pg_catalog.pg_type t
  WHERE t.oid = 'pg_temp.nlqdb_judge_enum'::pg_catalog.regtype;
  -- The twin, from the catalog: reading it takes no lock on the table.
  SELECT pg_catalog.string_agg(pg_catalog.format('%I %s', a.attname,
    CASE WHEN a.attname = col
      THEN 'pg_temp.nlqdb_judge_enum' || COALESCE(' DEFAULT ' || pg_catalog.quote_literal(p->>'default'), '')
      ELSE pg_catalog.format_type(a.atttypid, a.atttypmod)
        || CASE WHEN a.attcollation <> t.typcollation
             THEN ' COLLATE ' || pg_catalog.quote_ident(cn.nspname) || '.' || pg_catalog.quote_ident(co.collname)
             ELSE '' END
    END), ', ' ORDER BY a.attnum)
  INTO cols
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
  LEFT JOIN pg_catalog.pg_collation co ON co.oid = a.attcollation
  LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = co.collnamespace
  WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped;
  EXECUTE pg_catalog.format('CREATE TEMP TABLE %I (%s)', tbl, cols);
  -- Its unique keys, so ON CONFLICT infers on the twin what it does on the table.
  -- Not one whose expression or predicate names a function, operator or type
  -- outside the pinned catalog: building it, even empty, folds an immutable
  -- call (WHERE app.f(1)) and runs it as this role. Left out, a statement
  -- inferring it fails to prepare and refuses.
  SELECT pg_catalog.array_agg(d.objid) INTO planted FROM pg_catalog.pg_depend d
  JOIN pg_catalog.pg_index i ON i.indexrelid = d.objid
  WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid AND i.indrelid = rel
    AND d.refclassid IN ('pg_catalog.pg_proc'::pg_catalog.regclass::pg_catalog.oid,
      'pg_catalog.pg_operator'::pg_catalog.regclass::pg_catalog.oid,
      'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid);
  planted := COALESCE(planted, '{}');
  FOR s IN SELECT k.conname, pg_catalog.pg_get_constraintdef(k.oid) AS def
    FROM pg_catalog.pg_constraint k
    WHERE k.conrelid = rel AND k.contype IN ('p', 'u', 'x') AND k.conindid <> ALL (planted)
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE pg_temp.%I ADD CONSTRAINT %I %s', tbl, s.conname, s.def);
  END LOOP;
  on_real := ' ON ' || pg_catalog.quote_ident(sch) || '.' || pg_catalog.quote_ident(tbl) || ' USING ';
  FOR s IN SELECT pg_catalog.pg_get_indexdef(i.indexrelid) AS def
    FROM pg_catalog.pg_index i
    WHERE i.indrelid = rel AND i.indisunique AND i.indexrelid <> ALL (planted)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid = i.indexrelid)
  LOOP
    IF pg_catalog.strpos(s.def, on_real) = 0 THEN RAISE EXCEPTION 'unread index: %', s.def; END IF;
    EXECUTE pg_catalog.replace(s.def, on_real, ' ON pg_temp.' || pg_catalog.quote_ident(tbl) || ' USING ');
  END LOOP;
  FOR s IN SELECT * FROM pg_catalog.json_to_recordset(p->'statements') AS x(fingerprint text, twin text)
  LOOP
    BEGIN
      prep := 'PREPARE nlqdb_enum_judge AS ' || s.twin;
      PERFORM pg_catalog.set_config('search_path', app_path, true);
      EXECUTE prep;
      PERFORM pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true);
      arrays := false;
      IF pg_catalog.current_setting('server_version_num')::int >= 160000 THEN
        EXECUTE 'SELECT $1 = ANY (result_types::oid[]) FROM pg_catalog.pg_prepared_statements WHERE name = ''nlqdb_enum_judge'''
          INTO arrays USING enum_array;
      END IF;
      -- A prepared statement outlives a rollback: freed before any verdict.
      DEALLOCATE nlqdb_enum_judge;
      SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks l
        WHERE l.pid = pg_catalog.pg_backend_pid() AND l.locktype = 'relation' AND l.relation = rel)
      INTO reached;
      IF reached THEN RAISE EXCEPTION 'it reads the table by a name the twin does not shadow'; END IF;
      IF arrays THEN RAISE EXCEPTION 'it returns an array of the enum'; END IF;
      judged := judged + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION USING MESSAGE = '${ENUM_JUDGE} ' || pg_catalog.json_build_object(
        'safe', false, 'fingerprint', s.fingerprint, 'error', SQLSTATE || ' ' || SQLERRM)::text;
    END;
  END LOOP;
  RAISE EXCEPTION USING MESSAGE = '${ENUM_JUDGE} ' || pg_catalog.json_build_object('safe', true, 'judged', judged)::text;
END $${tag}_do$`;
}

// A statement as the twin reads it: the table's schema-qualified spellings
// made `pg_temp`'s, so an ORM's `"public"."orders"` reaches the twin. A
// spelling this misses still reaches the real table, which refuses.
function twinOf(sql: string, schema: string, table: string): string {
  const spell = (name: string) =>
    /^[a-z_][a-z0-9_$]*$/.test(name)
      ? `(?:"${escapeRe(name)}"|\\b${escapeRe(name)}\\b)`
      : `"${escapeRe(name.replaceAll('"', '""'))}"`;
  return sql.replace(new RegExp(`${spell(schema)}\\s*\\.\\s*(${spell(table)})`, "g"), "pg_temp.$1");
}

// Why a statement's text is refused unsent, or null; its comments and quoted
// names are skipped as Postgres's lexer skips them. `EXECUTE` runs
// every statement in its string, so a second one after a `;` would run, not
// be prepared. `PREPARE` runs a string literal's type input as it parses, and
// the input of an array or row of a domain runs the domain's CHECK: app code,
// as this role. A real window holds neither (`pg_stat_statements` stores each
// literal as `$n`). A `$` before anything but a digit counts as a literal: it
// opens a dollar quote, or is a rare name the safe side refuses.
function unsendable(sql: string): string | null {
  let depth = 0;
  for (let i = 0; i < sql.length; i++) {
    const two = sql.slice(i, i + 2);
    if (two === "/*") {
      depth++;
      i++;
    } else if (depth > 0) {
      if (two === "*/") {
        depth--;
        i++;
      }
    } else if (two === "--") {
      while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") i++;
    } else if (sql[i] === '"') {
      i = sql.indexOf('"', i + 1);
      if (i < 0) return "an unclosed quoted name";
    } else if (sql[i] === ";") {
      if (/\S/.test(sql.slice(i + 1))) return "more than one statement";
    } else if (sql[i] === "'" || (sql[i] === "$" && !/\d/.test(sql[i + 1] ?? ""))) {
      return "a string literal";
    }
  }
  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Postgres's verdict on retyping `table.column` to an enum of `labels` for
// every window statement naming the table. Fails closed: a judge that can't
// run (a read-only connection, no TEMP privilege) refuses.
export async function judgeEnumRetype(
  query: PostgresQueryFn,
  target: {
    schema: string;
    table: string;
    column: string;
    labels: string[];
    default: string | null;
  },
  window: FingerprintWindow[],
): Promise<EnumJudgement> {
  const statements = window
    .filter((w) => namedRelations(w.query).includes(target.table) && !UNJUDGED.test(w.query))
    .map((w) => ({
      fingerprint: w.fingerprint,
      twin: twinOf(w.query, target.schema, target.table),
    }));
  for (const s of statements) {
    const error = unsendable(s.twin);
    if (error) return { safe: false, fingerprint: s.fingerprint, error };
  }
  try {
    await query(judgeBlock(JSON.stringify({ ...target, statements })), []);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith(`${ENUM_JUDGE} `)) {
      return JSON.parse(message.slice(ENUM_JUDGE.length + 1)) as EnumJudgement;
    }
    return { safe: false, fingerprint: null, error: message };
  }
  return { safe: false, fingerprint: null, error: "the judge ended without a verdict" };
}

const kB = (bytes: number) => Math.round(bytes / 1024);

// The closed text columns of the schema worth an enum, most bytes saved first.
// `window` is the observe window's `statementWindow`.
export function observeClosedTextColumns(
  query: PostgresQueryFn,
  schema: string,
  window: FingerprintWindow[],
): Promise<RetypeColumnProposal[]> {
  const text = new Map(window.map((w) => [w.fingerprint, w.query]));
  const texted = (e: WorkloadEvidence): TextedEvidence => ({
    ...e,
    query: text.get(e.fingerprint) ?? "",
  });
  return withObserveSpan("observe_closed_text_columns", schema, async (span) => {
    const { rows } = await query(CANDIDATES_SQL, [schema, MIN_AVG_WIDTH, MAX_TABLE_BYTES]);
    span.setAttribute("nlqdb.dba.closed_columns", rows.length);
    const proposals: RetypeColumnProposal[] = [];
    for (const r of rows) {
      const table = String(r["table_name"]);
      const column = String(r["column_name"]);
      const parsed = checkLabels(String(r["check_def"]), String(r["column_ident"]));
      if (!parsed) continue;
      const expr = r["default_expr"] == null ? null : String(r["default_expr"]);
      const label = expr === null ? null : defaultLabel(expr);
      if (expr !== null && (label === null || !parsed.includes(label))) continue;
      const fingerprints = tableFingerprints(window, table, (q) => namesColumn(q, column));
      if (fingerprints.reads.length === 0) continue;
      const sorted = await query(COLLATED_SQL, [JSON.stringify(parsed)]);
      const labels = sorted.rows.map((l) => String(l["l"]));
      const target = { schema, table, column, labels, default: label };
      if (!(await judgeEnumRetype(query, target, window)).safe) continue;
      const reads = fingerprints.reads.map(texted);
      const writes = fingerprints.writes.map(texted);
      const watched = fingerprints.watched.map(texted);
      const avgWidth = Number(r["avg_width"]);
      const rowEstimate = Number(r["row_estimate"]);
      const tableBytes = Number(r["table_bytes"]);
      proposals.push(
        retypeColumnProposal({
          schema,
          table,
          column,
          from: String(r["column_type"]),
          labels,
          check: { name: String(r["check_name"]), def: String(r["check_def"]) },
          columnDefault: expr === null || label === null ? null : { expr, label },
          reason: `${table}.${column} holds one of the ${labels.length} values its CHECK allows, ${avgWidth} bytes a row as text; an enum of the same values stores 4, so ${table} (${kB(tableBytes)} kB) sheds about ${kB(Math.max(0, avgWidth - 4) * rowEstimate)} kB and its reads scan less. The retype rewrites ${table} under a lock that holds its other queries for its duration. After it, a value outside the set fails instead of matching nothing, and so does every comparison from a client that sends its strings typed as varchar (JDBC's default); verify restores the column when one of its statements stops running at its table's pace.`,
          evidence: { rowEstimate, tableBytes, avgWidth, reads, writes, watched },
        }),
      );
    }
    const saved = (p: RetypeColumnProposal) => (p.evidence.avgWidth - 4) * p.evidence.rowEstimate;
    return proposals.sort((a, b) => saved(b) - saved(a) || a.table.localeCompare(b.table));
  });
}
