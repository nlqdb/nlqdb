// App code the DBA loop must never run as its own role (`ROADMAP` § 0): a
// function, operator or operator class an app role created, outside
// `pg_catalog` / `information_schema` and not a member of an extension (an
// extension's objects are the installer's code, vetted with it; PostGIS
// alone defines `=`). Planning runs such code, not just executing: the
// planner folds an immutable or stable call on constants (`WHERE x = app.g()`)
// and evaluates an operator against a column's most common values while it
// estimates. Rebuilding an index runs its expression and predicate on every row.
//
// Known limits. Over: a table whose index or statistic calls app code is
// skipped even where only a column feeds the call, which never folds; and an
// index or statistic reading a column of an app-code type (`appCodeType`)
// counts even where building it runs none (a B-tree on a range, a column of a
// domain, whose stored values aren't rechecked). Under:
// an index on a composite or array column compares fields by their types'
// default operator classes, and one a superuser created outside an extension
// goes unseen.

const REL = (catalog: string) => `'pg_catalog.${catalog}'::pg_catalog.regclass::pg_catalog.oid`;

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

// True when a type in `seed` (a query of type oids) runs app code when a value
// of it is built, compared or analyzed: a range's `subtype_diff` (GiST and
// `ANALYZE` run it), canonical function or operator class, or a domain's
// CHECK, reached through any chain of domains and multiranges.
const appCodeType = (seed: string) => `EXISTS (WITH RECURSIVE kt(oid) AS (
    ${seed}
    UNION
    SELECT COALESCE(NULLIF(kt_t.typbasetype, 0), kt_r.rngtypid) FROM kt
      JOIN pg_catalog.pg_type kt_t ON kt_t.oid = kt.oid
      LEFT JOIN pg_catalog.pg_range kt_r ON kt_r.rngmultitypid = kt_t.oid
    WHERE kt_t.typtype = 'd' OR kt_r.rngtypid IS NOT NULL
  )
  SELECT 1 FROM kt JOIN pg_catalog.pg_depend kt_d
    ON (kt_d.classid = ${REL("pg_type")} AND kt_d.objid = kt.oid)
      OR (kt_d.classid = ${REL("pg_constraint")} AND kt_d.objid IN (
        SELECT kt_k.oid FROM pg_catalog.pg_constraint kt_k WHERE kt_k.contypid = kt.oid))
  WHERE ${APP_REF("kt_d")})`;

// The types the object `classid`/`objid` names: those its expressions
// reference and those of the table columns it reads.
const typesOf = (classid: string, objid: string) => `
    SELECT CASE WHEN kt_s.refclassid = ${REL("pg_type")} THEN kt_s.refobjid ELSE kt_a.atttypid END
    FROM pg_catalog.pg_depend kt_s
    LEFT JOIN pg_catalog.pg_attribute kt_a ON kt_s.refclassid = ${REL("pg_class")}
      AND kt_a.attrelid = kt_s.refobjid AND kt_a.attnum = kt_s.refobjsubid
    WHERE kt_s.classid = ${REL(classid)} AND kt_s.objid = ${objid}
      AND (kt_s.refclassid = ${REL("pg_type")} OR kt_a.attnum > 0)`;

// True when the index `index` (an oid expression) calls app code in its
// expression, predicate or operator class, or keys or casts to a type that
// does (`appCodeType`), which building it runs on every row.
export const appCodeIndex = (index: string) => `(EXISTS (
  SELECT 1 FROM pg_catalog.pg_depend d
  WHERE d.classid = ${REL("pg_class")} AND d.objid = ${index}
    AND ${APP_REF("d")})
  OR ${appCodeType(`${typesOf("pg_class", index)}
    UNION SELECT kt_x.atttypid FROM pg_catalog.pg_attribute kt_x WHERE kt_x.attrelid = ${index}`)})`;

// True when the table `rel` holds app code that retyping its column `attnum`
// and analyzing it runs per row: the rewrite rebuilds each index and
// rechecks each constraint on that column, and `ANALYZE` computes every
// expression statistic whatever columns it is given — each counting a call
// or a type (`appCodeType`) it reads or casts to.
export const appCodeRebuiltOn = (rel: string, attnum: string) => `(EXISTS (
  SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid = ${rel} AND ${appCodeIndex("i.indexrelid")})
  OR EXISTS (SELECT 1 FROM pg_catalog.pg_statistic_ext s
    WHERE s.stxrelid = ${rel} AND (EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.classid = ${REL("pg_statistic_ext")} AND d.objid = s.oid AND ${APP_REF("d")})
      OR ${appCodeType(typesOf("pg_statistic_ext", "s.oid"))}))
  OR EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
    WHERE k.conrelid = ${rel} AND ${attnum} = ANY (k.conkey) AND (EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.classid = ${REL("pg_constraint")} AND d.objid = k.oid AND ${APP_REF("d")})
      OR ${appCodeType(typesOf("pg_constraint", "k.oid"))})))`;

// True when the function `f` may run while the planner folds an expression
// without estimating: an immutable one, or an SQL one of any volatility,
// which it inlines first, folding any immutable call in its body.
const FOLDABLE = (f: string) => `(${f}.provolatile = 'i' OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_language l WHERE l.oid = ${f}.prolang AND l.lanname = 'sql'))`;

// True when the `named` row `n` refers to such a function, or an operator
// backed by one.
const FOLDED_REF = (n: string) => `(
  (${n}.refclassid = ${REL("pg_proc")} AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc f
    WHERE f.oid = ${n}.refobjid AND ${FOLDABLE("f")}))
  OR (${n}.refclassid = ${REL("pg_operator")} AND EXISTS (SELECT 1 FROM pg_catalog.pg_operator o
    JOIN pg_catalog.pg_proc f ON f.oid = o.oprcode WHERE o.oid = ${n}.refobjid AND ${FOLDABLE("f")})))`;

// True when the table `c`'s row-level security policies apply to `role`, as
// Postgres decides it: enabled, and neither bypassed (superuser, BYPASSRLS)
// nor waived for the owner. Otherwise planning never reads them.
const rlsAppliesTo = (role: string) => `c.relrowsecurity
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles b
      WHERE b.oid = ${role} AND (b.rolsuper OR b.rolbypassrls))
    AND (c.relforcerowsecurity OR NOT pg_catalog.pg_has_role(${role}, c.relowner, 'USAGE'))`;

const NLQDB_ROLE = "(SELECT u.oid FROM pg_catalog.pg_roles u WHERE u.rolname = CURRENT_USER)";

// The names a statement must not hold for nlqdb to plan it: each app
// function called (`call`; by bare name too when its first argument is a row,
// which `t.f` calls), and each relation whose plan would reach app code —
// through an index or expression statistic (folded as they load), a
// partitioned table's key (folded as it loads; for its partitions too with
// constraint exclusion `on`, which reads their bounds), a default or generated column, or a CHECK where
// constraint exclusion reads it (a child's, or any with it `on`), calling a
// foldable one, a row-level security policy that applies to the role its
// rows are read as (nlqdb's; a view's or rule's owner through one), or a
// rule; then each view or rule over one of those, each parent of a
// partition or child that is one, and each table with row-level security
// whose policy reads one (whoever its policies apply to, unlike above). Triggers aren't planned. And each app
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
), secured(base, rel) AS (
  SELECT p.polrelid, p.polrelid FROM named n JOIN pg_catalog.pg_policy p
    ON n.classid = ${REL("pg_policy")} AND p.oid = n.objid
  UNION
  SELECT t.base, r.ev_class FROM secured t JOIN pg_catalog.pg_depend d
    ON d.refclassid = ${REL("pg_class")} AND d.refobjid = t.rel AND d.classid = ${REL("pg_rewrite")}
    JOIN pg_catalog.pg_rewrite r ON r.oid = d.objid
), direct AS (
  SELECT i.indrelid AS rel FROM named n JOIN pg_catalog.pg_index i
    ON n.classid = ${REL("pg_class")} AND i.indexrelid = n.objid
  UNION SELECT s.stxrelid FROM named n JOIN pg_catalog.pg_statistic_ext s
    ON n.classid = ${REL("pg_statistic_ext")} AND s.oid = n.objid
  UNION SELECT pt.partrelid FROM named n JOIN pg_catalog.pg_partitioned_table pt
    ON n.classid = ${REL("pg_class")} AND pt.partrelid = n.objid
  UNION SELECT c.oid FROM pg_catalog.pg_class c
    WHERE c.relispartition AND pg_catalog.current_setting('constraint_exclusion') = 'on'
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_partition_ancestors(c.oid) a JOIN named n
        ON n.classid = ${REL("pg_class")} AND n.objid = a.relid)
  UNION SELECT a.adrelid FROM named n JOIN pg_catalog.pg_attrdef a
    ON n.classid = ${REL("pg_attrdef")} AND a.oid = n.objid AND ${FOLDED_REF("n")}
  UNION SELECT k.conrelid FROM named n JOIN pg_catalog.pg_constraint k
    ON n.classid = ${REL("pg_constraint")} AND k.oid = n.objid AND k.conrelid <> 0 AND ${FOLDED_REF("n")}
    AND (pg_catalog.current_setting('constraint_exclusion') = 'on'
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid = k.conrelid))
  UNION SELECT t.rel FROM secured t JOIN pg_catalog.pg_class c ON c.oid = t.base
    JOIN pg_catalog.pg_class v ON v.oid = t.rel
    WHERE CASE WHEN t.rel = t.base THEN ${rlsAppliesTo(NLQDB_ROLE)} ELSE ${rlsAppliesTo("v.relowner")} END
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
    UNION ALL
    SELECT p.polrelid FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_policy p
      ON d.classid = ${REL("pg_policy")} AND p.oid = d.objid
      JOIN pg_catalog.pg_class c ON c.oid = p.polrelid AND c.relrowsecurity
    WHERE d.refclassid = ${REL("pg_class")} AND d.refobjid = t.rel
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
