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
// - every statement of the window that names it compares it only with a
//   parameter, a literal or itself, lists it in its outer select, or counts
//   it (`enumSafe`): an enum compared with text, matched with it in a CASE,
//   a set operation or a subquery's caller, or passed to a text function,
//   fails. A PL/pgSQL body is neither a statement of the window nor a
//   dependency Postgres records, so one that treats it as text goes unseen;
// - its label is at least `MIN_AVG_WIDTH` bytes on average (`pg_stats`), so
//   the 4-byte enum saves something; and its table is at most
//   `MAX_TABLE_BYTES`, since the retype rewrites it under an ACCESS EXCLUSIVE
//   lock — at ~100 MB/s, under 3 s;
// - the window read its table: verify judges it on those reads.
//
// What it does change, and the reason says so for the one who applies it: a
// value outside the set — written, or compared with as a parameter or a
// literal — now fails (22P02) where the text matched nothing or broke the
// CHECK (23514); and a client that types its string parameters `varchar`
// (JDBC's default `stringtype`) fails every comparison on the column (no
// `enum = varchar` operator). A failed statement leaves no
// `pg_stat_statements` row, so verify, judging p95s, sees neither.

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

const CANDIDATES_SQL = `
SELECT c.relname AS table_name,
       a.attname AS column_name,
       pg_catalog.quote_ident(a.attname) AS column_ident,
       pg_catalog.format_type(a.atttypid, a.atttypmod) AS column_type,
       k.conname AS check_name,
       pg_catalog.pg_get_constraintdef(k.oid) AS check_def,
       pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr,
       s.avg_width::float8 AS avg_width,
       GREATEST(c.reltuples, 0)::float8 AS row_estimate,
       pg_catalog.pg_total_relation_size(c.oid)::float8 AS table_bytes
FROM pg_catalog.pg_constraint k
JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.conkey[1]
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
JOIN pg_catalog.pg_stats s
  ON s.schemaname = n.nspname AND s.tablename = c.relname AND s.attname = a.attname AND NOT s.inherited
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
WHERE n.nspname = $1 AND k.contype = 'c' AND k.convalidated AND cardinality(k.conkey) = 1
  AND c.relkind = 'r' AND NOT c.relispartition AND NOT c.relhassubclass
  AND t.typname IN ('text', 'varchar') AND t.typnamespace = 'pg_catalog'::regnamespace
  AND a.attcollation = t.typcollation AND a.attgenerated = '' AND NOT a.attisdropped
  AND s.avg_width >= $2 AND pg_catalog.pg_total_relation_size(c.oid) <= $3
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_depend dep
    WHERE dep.refclassid = 'pg_catalog.pg_class'::regclass
      AND dep.refobjid = c.oid AND dep.refobjsubid = a.attnum
      AND NOT (dep.classid = 'pg_catalog.pg_constraint'::regclass AND dep.objid = k.oid)
      AND NOT (dep.classid = 'pg_catalog.pg_attrdef'::regclass AND dep.objid IS NOT DISTINCT FROM d.oid)
      AND NOT (dep.classid = 'pg_catalog.pg_class'::regclass AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
        JOIN pg_catalog.pg_am am ON am.oid = ic.relam
        WHERE i.indexrelid = dep.objid AND i.indexprs IS NULL AND i.indpred IS NULL
          AND am.amname IN ('btree', 'hash')
          AND NOT EXISTS (
            SELECT 1 FROM generate_series(0, i.indnkeyatts - 1) key
            JOIN pg_catalog.pg_opclass o ON o.oid = i.indclass[key]
            WHERE i.indkey[key] = a.attnum
              AND (NOT (o.opcdefault AND o.opcintype = 'pg_catalog.text'::regtype)
                   OR i.indcollation[key] <> a.attcollation))))
  )
ORDER BY c.relname, a.attname`;

// The column's labels in the column's collation order — the database's, as
// the query checked — so the enum sorts as the text did.
const COLLATED_SQL =
  "SELECT l FROM pg_catalog.json_array_elements_text($1::text::json) l ORDER BY l";

// `pg_get_constraintdef` of `IN ('a', 'b')` on a text column, and on a
// varchar one (compared as text); group 1 the column, 2 the label list.
const TEXT_CHECK = /^CHECK \(\((.+) = ANY \(ARRAY\[(.+)\]\)\)\)$/;
const VARCHAR_CHECK = /^CHECK \(\(\((.+)\)::text = ANY \(\(ARRAY\[(.+)\]\)::text\[\]\)\)\)$/;
const LABEL = "'((?:[^']|'')*)'::(?:text|character varying)";
const LABELS = new RegExp(`^${LABEL}(?:, ${LABEL})*$`);
const ONE_LABEL = new RegExp(LABEL, "g");
const DEFAULT = new RegExp(`^${LABEL}$`);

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

// Not followed by a cast: `$1::text` compared with an enum fails.
const PARAM = String.raw`\$\d+(?!\d|\s*::)`;
const LITERAL = String.raw`'(?:[^']|'')*'(?!'|\s*::)`;
const OP = "(?:=|<>|!=)";
// pg_stat_statements 18 folds a constant IN list into `$1 /*, ... */`.
const FOLDED = "/*, ... */";
const LIST = `(?:${PARAM}|${LITERAL})(?:\\s*${escapeRe(FOLDED)})?`;
// What may follow a compared value: nothing that binds tighter than `=`
// (`$1 || $2`, `$1 + 1`, `'a' COLLATE "C"`, `$1 LIKE $2`) — those make text.
const ENDS = String.raw`(?=\s*(?:$|[,);]|(?:AND|OR|THEN|WHEN|ELSE|END|WHERE|FROM|GROUP|ORDER|HAVING|LIMIT|OFFSET|RETURNING|FOR|ON|DO|WINDOW)\b))`;
// What may precede a mention that is not the right side of a comparison: the
// start of a list, a clause or a condition. Not `THEN` / `ELSE` (a CASE result
// matched with its other branches), nor any operator (`<`, `||`, `LIKE`,
// `BETWEEN`, `IS DISTINCT FROM`), nor a `.` of a longer or spaced name.
const LEADS = /(?:^|[(,]|\b(?:SELECT|DISTINCT|WHERE|AND|OR|NOT|ON|BY|SET|WHEN|HAVING|RETURNING))$/i;
const LISTED =
  /^(?:,|\)|;|$|(?:FROM|AS|ASC|DESC|NULLS|WHERE|LIMIT|ORDER|GROUP|HAVING|OFFSET|RETURNING|FOR|ON|DO|AND|OR)\b)/i;
// What matches the column with another relation's same-named one, maybe text,
// without naming it: a set operation (`SELECT * … UNION …`), a natural join,
// a MERGE's source.
const WHOLE_ROWS = /\b(?:UNION|INTERSECT|EXCEPT|NATURAL|MERGE)\b/i;
// A parenthesis opening a subquery, which opens a scope of its own.
const SUBQUERY = /\(\s*(?:SELECT|WITH|VALUES|TABLE|INSERT|UPDATE|DELETE)\b/i;
// A value an insert's row may give the column as is: a parameter, an uncast
// literal, NULL or DEFAULT. Anything else (`$2::text`, `lower($2)`) is text,
// which no assignment turns into an enum.
const AS_IS = /^(?:\$\d+|'[^']*'|NULL|DEFAULT)$/i;
// Words a parenthesis opening a list or subquery follows; any other word
// before it is a function call (`lower(status)`), except `count`.
const NOT_A_CALL = new Set(
  "in exists any all from join as on where and or not select values using when then else over filter having lateral returning set count".split(
    " ",
  ),
);
// The parentheses a listed mention may sit in: an aggregate that only counts
// it, a window's partition, or the table's own column list. In any other
// (a subquery, a CTE, a row, `USING`, `IN`) its value flows on to be matched
// with something the statement doesn't show as its own.
const LISTS_IN = new Set(["count", "over"]);
// Words that can follow a table name where an alias would.
const NOT_AN_ALIAS = new Set(
  "where join inner left right full cross natural on using set group order limit offset for union except intersect returning values default select as window having fetch tablesample only lateral".split(
    " ",
  ),
);
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
// A quoted name as `blank` leaves it: its punctuation made `_`.
const quotedName = (name: string) => name.replace(/[^\w$]/g, "_");
// An identifier as a statement may spell it: quoted, or bare when it is lower case.
const identRe = (name: string) =>
  `(?:"${escapeRe(quotedName(name))}"${/^[a-z_][a-z0-9_$]*$/.test(name) ? `|\\b${escapeRe(name)}\\b` : ""})`;
const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;
// A statement with its literals' contents and its comments blanked, and the
// punctuation inside its quoted names made `_`, at the same offsets, so no
// word, quote or parenthesis inside one is read as SQL; pg_stat_statements'
// folded-list marker is kept. Comments nest, as Postgres reads them. Null for
// what this scanner doesn't read the way Postgres may: a dollar-quoted
// string, a `U&` escape (its `UESCAPE` can be any character), a backslash
// (an `E''` string, or any string without `standard_conforming_strings`) or
// anything unterminated.
function blank(sql: string): string | null {
  if (sql.includes("\\") || /U&["']/i.test(sql)) return null;
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] ?? "";
    const next = sql[i + 1] ?? "";
    if (c === "'" || c === '"') {
      let j = i + 1;
      for (;;) {
        const k = sql.indexOf(c, j);
        if (k < 0) return null;
        if (sql[k + 1] === c) j = k + 2;
        else {
          j = k + 1;
          break;
        }
      }
      const inner = sql.slice(i + 1, j - 1);
      out += c + (c === "'" ? " ".repeat(inner.length) : quotedName(inner)) + c;
      i = j;
    } else if (c === "/" && next === "*") {
      let depth = 0;
      let j = i;
      do {
        if (j >= sql.length) return null;
        if (sql.startsWith("/*", j)) {
          depth++;
          j += 2;
        } else if (sql.startsWith("*/", j)) {
          depth--;
          j += 2;
        } else j++;
      } while (depth > 0);
      const m = sql.slice(i, j);
      out += m === FOLDED ? m : " ".repeat(m.length);
      i = j;
    } else if (c === "-" && next === "-") {
      const k = sql.indexOf("\n", i);
      const j = k < 0 ? sql.length : k;
      out += " ".repeat(j - i);
      i = j;
    } else if (
      c === "$" &&
      !/[\w$]/.test(sql[i - 1] ?? "") &&
      /^\$(?:[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)?\$/.test(sql.slice(i))
    ) {
      return null;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

// Each row of the VALUES list starting at `at`, split into its items; null if
// it isn't one.
function valuesRows(sql: string, at: number): string[][] | null {
  const rows: string[][] = [];
  let i = at;
  for (;;) {
    while (/\s/.test(sql[i] ?? "")) i++;
    if (sql[i] !== "(") return rows.length > 0 ? rows : null;
    const row: string[] = [];
    let depth = 0;
    let start = i + 1;
    for (i++; ; i++) {
      const c = sql[i];
      if (c === undefined) return null;
      if (c === "(") depth++;
      else if (c === ")" && depth-- === 0) break;
      else if (c === "," && depth === 0) {
        row.push(sql.slice(start, i).trim());
        start = i + 1;
      }
    }
    row.push(sql.slice(start, i).trim());
    rows.push(row);
    i++;
    while (/\s/.test(sql[i] ?? "")) i++;
    if (sql[i] !== ",") return rows;
    i++;
  }
}

// Whether a (blanked) statement's inserts give the column only values it
// takes as is: an insert into the table from a query (`SELECT`, `TABLE`) is
// refused, and one from VALUES must give the column — every column, with no
// column list — a parameter, a literal, NULL or DEFAULT.
function insertSafe(sql: string, table: string, column: string): boolean {
  if (!/\bINSERT\b/i.test(sql)) return true;
  if (/\b(?:SELECT|TABLE)\b/i.test(sql)) return false;
  const target = new RegExp(
    `\\bINSERT\\s+INTO\\s+(?:${IDENT}\\.)?(${IDENT})(?:\\s+AS\\s+${IDENT})?\\s*(?:\\(([^()]*)\\))?`,
    "gi",
  );
  const own = new RegExp(`^${identRe(table)}$`, "i");
  const named = new RegExp(`^${identRe(column)}$`, "i");
  for (const m of sql.matchAll(target)) {
    if (!own.test(m[1] ?? "")) continue;
    const columns = m[2] === undefined ? null : m[2].split(",").map((c) => c.trim());
    const slot = columns === null ? -1 : columns.findIndex((c) => named.test(c));
    if (columns !== null && slot < 0) continue;
    const rest = sql.slice((m.index ?? 0) + m[0].length);
    const values = /^\s*(?:OVERRIDING\s+(?:SYSTEM|USER)\s+VALUE\s+)?VALUES\b/i.exec(rest);
    if (!values) {
      if (/^\s*DEFAULT\s+VALUES\b/i.test(rest)) continue;
      return false;
    }
    const rows = valuesRows(rest, values[0].length);
    if (!rows) return false;
    const asIs = (v: string | undefined) => v !== undefined && AS_IS.test(v);
    if (!rows.every((r) => (slot < 0 ? r.every(asIs) : asIs(r[slot])))) return false;
  }
  return true;
}

// Whether every statement in `window` naming `table` uses `column` in a way
// an enum of the same labels serves exactly: compared (`=`, `<>`, `IN`,
// `ANY`, `IS NULL`) with a parameter, a literal or the column itself — bare,
// or qualified by its table, an alias of it or `EXCLUDED`, in a statement
// without a subquery; listed in the outer select, an insert, `GROUP BY` or
// `ORDER BY`; or counted. An insert into the table gives the column only a
// parameter, a literal, NULL or DEFAULT; one from a query is refused, and so
// is a set operation, a natural join, a MERGE, and a statement `blank` can't
// read.
export function enumSafe(window: FingerprintWindow[], table: string, column: string): boolean {
  const col = identRe(column);
  const mention = new RegExp(`(?:${IDENT}\\.){0,2}${col}`, "gi");
  const tableAt = new RegExp(
    `(?:^|[\\s,(])(?:${IDENT}\\.)?${identRe(table)}\\s+(?:AS\\s+)?(${IDENT})`,
    "gi",
  );
  const callee = /(?:"((?:[^"]|"")+)"|([A-Za-z_][\w$]*))\s*$/;

  const safeIn = (sql: string) => {
    // A same-named column of another table is text: comparing it with the
    // enum fails, so only the table's own spellings stand in for "itself".
    const aliases = [...sql.matchAll(tableAt)]
      .map(([, a]) => a ?? "")
      .filter((a) => a.startsWith('"') || !NOT_AN_ALIAS.has(a.toLowerCase()))
      .map((a) => (a.startsWith('"') ? a.slice(1, -1).replaceAll('""', '"') : a.toLowerCase()));
    const own = [table, "excluded", ...aliases].map(identRe).join("|");
    // The column itself, as the other side of a comparison — only in a
    // statement of one scope: in a subquery, a bare or aliased name may be
    // another table's same-named text column (`EXISTS (SELECT 1 FROM h
    // WHERE status = o.status)`).
    const itself = SUBQUERY.test(sql) ? "(?!)" : `(?:(?:${IDENT}\\.)?(?:${own})\\.)?${col}`;
    const value = `(?:${PARAM}|${LITERAL}|${itself})`;
    const compared = [
      new RegExp(`^${OP}\\s*(?:${value}|ANY\\s*\\(\\s*${PARAM}\\s*\\))${ENDS}`, "i"),
      new RegExp(`^(?:NOT\\s+)?IN\\s*\\(\\s*${LIST}(?:\\s*,\\s*${LIST})*\\s*\\)`, "i"),
      /^IS\s+(?:NOT\s+)?NULL\b/i,
    ];
    const comparedFrom = new RegExp(
      `(?:^|[(,]|\\b(?:SELECT|WHERE|AND|OR|NOT|ON|WHEN|HAVING|SET))\\s*${value}\\s*${OP}\\s*$`,
      "i",
    );

    const isTable = (word: string) => word === `"${quotedName(table)}"` || word === table;
    // The innermost parenthesis still open before `at`: its callee word, ""
    // for none (a bare parenthesis), or null at the top level.
    const opener = (before: string): string | null => {
      let depth = 0;
      for (let i = before.length - 1; i >= 0; i--) {
        if (before[i] === ")") depth++;
        else if (before[i] === "(" && depth-- === 0) {
          const head = before.slice(0, i);
          const m = callee.exec(head);
          if (!m) return "";
          const word = m[1] ? `"${m[1]}"` : (m[2] ?? "").toLowerCase();
          // A qualified name is a function (`x.count(…)`) unless it is the table's.
          const qualified = head.slice(0, m.index).trimEnd().endsWith(".");
          return qualified && !isTable(word) ? `.${word}` : word;
        }
      }
      return null;
    };

    const safeAt = (at: number, length: number) => {
      const before = sql.slice(0, at).trimEnd();
      const after = sql.slice(at + length).trimStart();
      const from = comparedFrom.test(before);
      if (!from && !LEADS.test(before)) return false;
      const word = opener(before);
      // Compared: anywhere but inside a function call's arguments.
      const notInCall = word === null || word === "" || isTable(word) || NOT_A_CALL.has(word);
      if (compared.some((r) => r.test(after))) return notInCall;
      if (!LISTED.test(after)) return false;
      if (from) return notInCall;
      return word === null || isTable(word) || LISTS_IN.has(word);
    };
    if (WHOLE_ROWS.test(sql) || !insertSafe(sql, table, column)) return false;
    // A parameter given twice takes one type: the enum, compared with the
    // column, fails its other use (`$1::text IS NULL OR status = $1`).
    const params = [...sql.matchAll(/\$(\d+)/g)].map(([, n]) => n);
    if (new Set(params).size !== params.length) return false;
    return [...sql.matchAll(mention)].every((m) => safeAt(m.index ?? 0, m[0].length));
  };

  return window.every((w) => {
    if (!namedRelations(w.query).includes(table)) return true;
    const sql = blank(w.query);
    return sql !== null && safeIn(sql);
  });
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
      const label = expr === null ? null : (DEFAULT.exec(expr)?.[1] ?? "").replaceAll("''", "'");
      if (expr !== null && !parsed.includes(label ?? "")) continue;
      const fingerprints = tableFingerprints(window, table);
      if (fingerprints.reads.length === 0 || !enumSafe(window, table, column)) continue;
      const reads = fingerprints.reads.map(texted);
      const writes = fingerprints.writes.map(texted);
      const sorted = await query(COLLATED_SQL, [JSON.stringify(parsed)]);
      const labels = sorted.rows.map((l) => String(l["l"]));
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
          columnDefault: expr === null ? null : { expr, label: label ?? "" },
          reason: `${table}.${column} holds one of the ${labels.length} values its CHECK allows, ${avgWidth} bytes a row as text; an enum of the same values stores 4, so ${table} (${kB(tableBytes)} kB) sheds about ${kB(Math.max(0, avgWidth - 4) * rowEstimate)} kB and its reads scan less. The retype rewrites ${table} under a lock that holds its other queries for its duration. After it, a value outside the set fails instead of matching nothing, and so does every comparison from a client that sends its strings typed as varchar (JDBC's default); verify can't see a failed query.`,
          evidence: { rowEstimate, tableBytes, avgWidth, reads, writes },
        }),
      );
    }
    const saved = (p: RetypeColumnProposal) => (p.evidence.avgWidth - 4) * p.evidence.rowEstimate;
    return proposals.sort((a, b) => saved(b) - saved(a) || a.table.localeCompare(b.table));
  });
}
