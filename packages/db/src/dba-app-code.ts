// App code the DBA loop must never run as its own role (`ROADMAP` § 0): a
// function, operator or operator class an app role created, outside
// `pg_catalog` / `information_schema` and not a member of an extension (an
// extension's objects are the installer's code, vetted with it; PostGIS
// alone defines `=`). Planning runs such code, not just executing: the
// planner folds an immutable or stable call on constants (`WHERE x = app.g()`)
// and evaluates an operator against a column's most common values while it
// estimates. Rebuilding an index runs its expression and predicate on every row.

// True when the `pg_depend` row `d` points at app code.
const APP_REF = (d: string) => `(
  (${d}.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass::pg_catalog.oid
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc o WHERE o.oid = ${d}.refobjid AND ${userNamespace("o.pronamespace")}))
  OR (${d}.refclassid = 'pg_catalog.pg_operator'::pg_catalog.regclass::pg_catalog.oid
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_operator o WHERE o.oid = ${d}.refobjid AND ${userNamespace("o.oprnamespace")}))
  OR (${d}.refclassid = 'pg_catalog.pg_opclass'::pg_catalog.regclass::pg_catalog.oid
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_opclass o WHERE o.oid = ${d}.refobjid AND ${userNamespace("o.opcnamespace")}))
  OR (${d}.refclassid = 'pg_catalog.pg_opfamily'::pg_catalog.regclass::pg_catalog.oid
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_opfamily o WHERE o.oid = ${d}.refobjid AND ${userNamespace("o.opfnamespace")}))
) AND ${notExtension(`${d}.refclassid`, `${d}.refobjid`)}`;

function userNamespace(column: string): string {
  return `${column} NOT IN ('pg_catalog'::pg_catalog.regnamespace::pg_catalog.oid, 'information_schema'::pg_catalog.regnamespace::pg_catalog.oid)`;
}

function notExtension(classid: string, objid: string): string {
  return `NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend e
    WHERE e.classid = ${classid} AND e.objid = ${objid} AND e.deptype = 'e')`;
}

// True when the index `index` (an oid expression) calls app code in its
// expression, predicate or operator class, which building it runs on every row.
export const appCodeIndex = (index: string) => `EXISTS (
  SELECT 1 FROM pg_catalog.pg_depend d
  WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid AND d.objid = ${index}
    AND ${APP_REF("d")})`;

// True when an index of the table `rel` does: a table rewrite rebuilds each.
export const appCodeIndexOn = (rel: string) => `EXISTS (
  SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid = ${rel} AND ${appCodeIndex("i.indexrelid")})`;

const REL = (catalog: string) => `'pg_catalog.${catalog}'::pg_catalog.regclass::pg_catalog.oid`;

// True when the `named` row `n` refers to an immutable function, or an
// operator backed by one: a default, generated column or CHECK is folded
// without estimating, which calls only immutable functions on constants.
const IMMUTABLE_REF = (n: string) => `(
  (${n}.refclassid = ${REL("pg_proc")} AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc f
    WHERE f.oid = ${n}.refobjid AND f.provolatile = 'i'))
  OR (${n}.refclassid = ${REL("pg_operator")} AND EXISTS (SELECT 1 FROM pg_catalog.pg_operator o
    JOIN pg_catalog.pg_proc f ON f.oid = o.oprcode WHERE o.oid = ${n}.refobjid AND f.provolatile = 'i')))`;

// True when the table `c`'s row-level security policies apply to nlqdb's
// role, as Postgres decides it: enabled, and neither bypassed (superuser,
// BYPASSRLS) nor waived for the owner. Otherwise planning never reads them.
const RLS_APPLIES = `c.relrowsecurity
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
      WHERE r.rolname = CURRENT_USER AND (r.rolsuper OR r.rolbypassrls))
    AND (c.relforcerowsecurity OR NOT pg_catalog.pg_has_role(c.relowner, 'USAGE'))`;

// The names a statement must not hold for nlqdb to plan it: each app
// function called (`call`; by bare name too when its first argument is a row,
// which `t.f` calls), and each relation whose plan would reach app code —
// through an index (its expression is folded as it loads), a default or
// generated column calling an immutable one, or a CHECK that does where
// constraint exclusion reads it (a child's, or any with it `on`),
// a row-level security policy that applies to nlqdb's role, or a rule; then
// each view or rule over one of those, and each parent of a partition or
// child that is one. Triggers aren't planned. And each app
// operator with the relations holding a column of its argument types (a
// domain's base type counts), or every relation (`rel` null) for a
// polymorphic one: the planner resolves an operator by its operands' types,
// so an app `=` on `oid` can't bind in `bigint_col = $1`. A window statement
// holds no constants (`pg_stat_statements` stores them as `$n`), so an
// operator over two parameters or a function's result is neither folded nor
// estimated.
export const APP_CODE_NAMES_SQL = `
WITH RECURSIVE named AS (
  SELECT d.classid, d.objid, d.refclassid, d.refobjid FROM pg_catalog.pg_depend d WHERE ${APP_REF("d")}
), direct AS (
  SELECT i.indrelid AS rel FROM named n JOIN pg_catalog.pg_index i
    ON n.classid = ${REL("pg_class")} AND i.indexrelid = n.objid
  UNION SELECT a.adrelid FROM named n JOIN pg_catalog.pg_attrdef a
    ON n.classid = ${REL("pg_attrdef")} AND a.oid = n.objid AND ${IMMUTABLE_REF("n")}
  UNION SELECT k.conrelid FROM named n JOIN pg_catalog.pg_constraint k
    ON n.classid = ${REL("pg_constraint")} AND k.oid = n.objid AND k.conrelid <> 0 AND ${IMMUTABLE_REF("n")}
    AND (pg_catalog.current_setting('constraint_exclusion') = 'on'
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid = k.conrelid))
  UNION SELECT p.polrelid FROM named n JOIN pg_catalog.pg_policy p
    ON n.classid = ${REL("pg_policy")} AND p.oid = n.objid
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid AND ${RLS_APPLIES}
  UNION SELECT r.ev_class FROM named n JOIN pg_catalog.pg_rewrite r
    ON n.classid = ${REL("pg_rewrite")} AND r.oid = n.objid
), reached(rel) AS (
  SELECT rel FROM direct
  UNION
  SELECT up.rel FROM reached t CROSS JOIN LATERAL (
    SELECT r.ev_class AS rel FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_rewrite r
      ON d.classid = ${REL("pg_rewrite")} AND r.oid = d.objid
    WHERE d.refclassid = ${REL("pg_class")} AND d.refobjid = t.rel
    UNION ALL
    SELECT h.inhparent FROM pg_catalog.pg_inherits h WHERE h.inhrelid = t.rel
  ) up
)
SELECT 'name' AS kind, c.relname::pg_catalog.text AS name, NULL::pg_catalog.text AS rel
  FROM reached t JOIN pg_catalog.pg_class c ON c.oid = t.rel
UNION SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_type t
    WHERE t.oid = p.proargtypes[0] AND t.typtype = 'c') THEN 'name' ELSE 'call' END,
    p.proname::pg_catalog.text, NULL FROM pg_catalog.pg_proc p
  WHERE ${userNamespace("p.pronamespace")} AND ${notExtension(REL("pg_proc"), "p.oid")}
UNION SELECT 'operator', o.oprname::pg_catalog.text, r.relname::pg_catalog.text
  FROM pg_catalog.pg_operator o
  LEFT JOIN LATERAL (
    SELECT DISTINCT c.relname FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
    WHERE a.attnum > 0 AND NOT a.attisdropped
      AND (a.atttypid IN (o.oprleft, o.oprright) OR (t.typtype = 'd' AND t.typbasetype IN (o.oprleft, o.oprright)))
  ) r ON true
  WHERE ${userNamespace("o.oprnamespace")} AND ${notExtension(REL("pg_operator"), "o.oid")}
    AND (r.relname IS NOT NULL OR EXISTS (SELECT 1 FROM pg_catalog.pg_type p
      WHERE p.oid IN (o.oprleft, o.oprright) AND p.typtype = 'p'))`;

// `names` taint a statement wherever they appear, `calls` only before `(`,
// `operators` each with a relation one binds on (null: any).
export type AppCodeNames = {
  names: Set<string>;
  calls: Set<string>;
  operators: { op: string; rel: string | null }[];
};

export function appCodeNames(rows: Record<string, unknown>[]): AppCodeNames {
  const names = new Set<string>();
  const calls = new Set<string>();
  const operators: AppCodeNames["operators"] = [];
  for (const r of rows) {
    const name = r["name"];
    if (typeof name !== "string") continue;
    if (r["kind"] === "name") names.add(name);
    if (r["kind"] === "call") calls.add(name);
    if (r["kind"] === "operator")
      operators.push({ op: name, rel: typeof r["rel"] === "string" ? r["rel"] : null });
  }
  return { names, calls, operators };
}
