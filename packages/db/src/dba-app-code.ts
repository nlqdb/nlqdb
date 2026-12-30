// App code the DBA loop must never run as its own role (`ROADMAP` § 0): a
// function, operator or operator class an app role created, outside
// `pg_catalog` / `information_schema` and not an extension member that a
// superuser installed or owns (vetted with the extension; PostGIS alone
// defines `=`). Planning runs such code, not just executing: the
// planner folds an immutable or stable call on constants (`WHERE x = app.g()`)
// and evaluates an operator against a column's most common values while it
// estimates. Rebuilding an index runs its expression and predicate on every row.
// Planning is guarded by a denylist (`APP_CODE_NAMES_SQL`; it folds only
// constants, and `pg_stat_statements` stores them as `$n`); a rewrite or
// rebuild by an allowlist (`vettedCodeOnly`), since it runs per row whatever
// the planner would fold; a drop's revert also by a name check on the text it
// replays (`rebuildVetted`); any index build by its table's statistics objects
// (`buildVetted`). None sees what only a superuser can plant: an
// object in `pg_catalog`, an event trigger.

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

// Not a member of an extension that vouches for it: one a superuser
// installed, or a member a superuser owns (a trusted extension's script runs
// as the bootstrap superuser, so `citext` or `pg_trgm` that an app role
// installed — the norm on managed Postgres — still vouch for their own
// objects). An app role that installed one may `ALTER EXTENSION … ADD` its
// own objects to it, so membership alone vouches for nothing.
const OWNERS = [
  ["pg_proc", "proowner"],
  ["pg_operator", "oprowner"],
  ["pg_opclass", "opcowner"],
  ["pg_opfamily", "opfowner"],
  ["pg_type", "typowner"],
] as const;
function notExtension(classid: string, objid: string): string {
  const owners = OWNERS.map(
    ([catalog, owner]) =>
      `SELECT m.${owner} FROM pg_catalog.${catalog} m WHERE ${classid} = ${REL(catalog)} AND m.oid = ${objid}`,
  ).join("\n      UNION ALL ");
  return `NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend e
    JOIN pg_catalog.pg_extension x ON x.oid = e.refobjid
    WHERE e.classid = ${classid} AND e.objid = ${objid} AND e.deptype = 'e'
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles xo WHERE xo.rolsuper AND xo.oid IN (
      SELECT x.extowner UNION ALL ${owners})))`;
}

// No cast backed by a trusted-language app function, database-wide (a
// range's own multirange cast is internal, and only a superuser writes C).
const APP_CASTS = ` AND NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_cast vc JOIN pg_catalog.pg_proc vp ON vp.oid = vc.castfunc
    JOIN pg_catalog.pg_language vl ON vl.oid = vp.prolang AND vl.lanpltrusted
  WHERE ${userNamespace("vp.pronamespace")} AND ${notExtension(REL("pg_proc"), "vp.oid")}
)`;

// The allowlist a rewrite or rebuild needs (`ROADMAP` § 0): true when the
// table `rel` (an oid expression) holds only vetted code, refusing whatever
// it can't vouch for rather than enumerating how app code runs.
//
// Both scopes:
// - Every column (with `index`, only those it keys on or filters by) is of a
//   vetted type: built in, an extension's, an enum (labels, no code), or an
//   array of one. A domain, range, composite or other app type is refused:
//   its CHECK, subtype_diff or canonical function runs when a value is rebuilt.
// - Every index, expression statistic and constraint on it, or foreign key
//   into it (with `index`, that index alone), references only relations,
//   constraints, collations, namespaces, text search configurations and
//   dictionaries (their parsers and templates are a superuser's C; initdb
//   leaves `english` unpinned), vetted types, and built-in or extension
//   functions, operators and operator classes. Built-in objects are pinned,
//   so `pg_depend` records only the rest.
//
// `column` (a retype's): the rewrite recurses into children and re-parses
// each object depending on the column from its text, under the table lock:
// - no inheritance child;
// - each function a CHECK calls is immutable: a built-in may run SQL text
//   (`query_to_xml('select app.f()', …)`) or read a view (`table_to_xml`),
//   which `pg_depend` never sees (an index's and a statistic's already are);
// - nothing on the column calls a function or operator outside `pg_catalog`:
//   one is printed schema-qualified and re-resolved by the column's new type,
//   so an app overload (`app.soundex(anyenum)` beside an extension's
//   `app.soundex(text)`) binds;
// - nothing on the column names a type, or another column of a type, owned
//   by a role other than a superuser or nlqdb's, and no CHECK, index or
//   statistic on the table reads the whole row (the app's row type; a
//   predicate records no whole-row `pg_depend` row, nor does a cast's
//   built-in function). A cast leaves no `pg_depend` row and only a type's
//   owner may create one, so no cast created since, even mid-apply, can bind.
//
// `index` (a drop's): the revert's `CREATE INDEX` text could bind any cast,
// and nothing locks `pg_cast`, so an app cast is refused (`APP_CASTS`); the
// revert re-checks what binds since (`rebuildVetted`).
export const vettedCodeOnly = (rel: string, scope: { index: string } | { column: string }) => {
  const index = "index" in scope ? scope.index : undefined;
  const column = "column" in scope ? scope.column : undefined;
  const objects = index
    ? `vd.classid = ${REL("pg_class")} AND vd.objid = ${index}`
    : `(vd.classid = ${REL("pg_class")} AND vd.objid IN (SELECT vi.indexrelid FROM pg_catalog.pg_index vi WHERE vi.indrelid = ${rel}))
      OR (vd.classid = ${REL("pg_statistic_ext")} AND vd.objid IN (SELECT vs.oid FROM pg_catalog.pg_statistic_ext vs WHERE vs.stxrelid = ${rel}))
      OR (vd.classid = ${REL("pg_constraint")} AND vd.objid IN (SELECT vk.oid FROM pg_catalog.pg_constraint vk WHERE ${rel} IN (vk.conrelid, vk.confrelid)))`;
  const columns = index
    ? `AND va.attnum IN (SELECT vc.refobjsubid FROM pg_catalog.pg_depend vc WHERE vc.classid = ${REL("pg_class")}
        AND vc.objid = ${index} AND vc.refclassid = ${REL("pg_class")} AND vc.refobjid = ${rel})`
    : "";
  const casts = index ? APP_CASTS : "";
  // `[0-9]`, not `\d`: with `standard_conforming_strings` off a plain
  // literal reads the backslash as an escape, and `(d+)` matches no funcid.
  const rewrite = column
    ? `NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits vh WHERE vh.inhparent = ${rel})
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint vk WHERE vk.conrelid = ${rel}
    AND EXISTS (SELECT 1
      FROM pg_catalog.regexp_matches(vk.conbin::pg_catalog.text, ':(?:op)?funcid ([0-9]+)', 'g') vm
      JOIN pg_catalog.pg_proc vf ON vf.oid = vm[1]::pg_catalog.oid WHERE vf.provolatile <> 'i'))
  AND NOT EXISTS (SELECT 1 FROM (
      SELECT vk.conbin::pg_catalog.text FROM pg_catalog.pg_constraint vk WHERE vk.conrelid = ${rel}
      UNION ALL SELECT pg_catalog.concat(vi.indexprs, vi.indpred) FROM pg_catalog.pg_index vi WHERE vi.indrelid = ${rel}
      UNION ALL SELECT vs.stxexprs::pg_catalog.text FROM pg_catalog.pg_statistic_ext vs WHERE vs.stxrelid = ${rel}
    ) vn(tree) WHERE vn.tree ~ ':varattno 0 ')
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend vr JOIN pg_catalog.pg_depend vd
      ON vd.classid = vr.classid AND vd.objid = vr.objid
    WHERE vr.refclassid = ${REL("pg_class")} AND vr.refobjid = ${rel} AND vr.refobjsubid = ${column}
      AND ((vd.refclassid = ${REL("pg_proc")} AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc vo
          WHERE vo.oid = vd.refobjid AND ${userNamespace("vo.pronamespace")}))
        OR (vd.refclassid = ${REL("pg_operator")} AND EXISTS (SELECT 1 FROM pg_catalog.pg_operator vo
          WHERE vo.oid = vd.refobjid AND ${userNamespace("vo.oprnamespace")}))
        OR (vd.refclassid = ${REL("pg_type")} AND NOT ${castProof("vd.refobjid")})
        OR (vd.refclassid = ${REL("pg_class")} AND NOT (vd.refobjid = ${rel} AND vd.refobjsubid = ${column})
          AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute vx WHERE vx.attrelid = vd.refobjid
            AND vx.attnum = vd.refobjsubid AND NOT ${castProof("vx.atttypid")})))) AND `
    : "";
  return `(${rewrite}NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_attribute va
  WHERE va.attrelid = ${rel} AND va.attnum > 0 AND NOT va.attisdropped ${columns} AND NOT ${vettedType("va.atttypid")}
) AND NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_depend vd
  WHERE (${objects})
    AND NOT (vd.refclassid IN (${REL("pg_class")}, ${REL("pg_constraint")}, ${REL("pg_collation")}, ${REL("pg_namespace")}, ${REL("pg_ts_config")}, ${REL("pg_ts_dict")})
      OR (vd.refclassid = ${REL("pg_type")} AND ${vettedType("vd.refobjid")})
      OR (vd.refclassid IN (${REL("pg_proc")}, ${REL("pg_operator")}, ${REL("pg_opclass")}, ${REL("pg_opfamily")})
        AND NOT (${APP_REF("vd")})))
)${casts})`;
};

// Any btree build on the table `rel` (Tier 0's and Tier 1's `create_index`, a
// drop's revert) first plans a parallel scan of it, folding constant calls in
// its statistics objects' expressions: true when none references app code.
// That planning skips the table's indexes (`plan_create_index_workers` marks
// its range entry `inh`), so their expressions don't run.
export const buildVetted = (rel: string) => `NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_statistic_ext s JOIN pg_catalog.pg_depend d
    ON d.classid = ${REL("pg_statistic_ext")} AND d.objid = s.oid
  WHERE s.stxrelid = ${rel} AND ${APP_REF("d")}
)`;

// A drop's revert replays the index's stored definition (`def`, an SQL text
// expression) bare on the session's path, so a function, operator, operator
// class or type the app creates after the drop under a name the text holds
// can bind in the rebuild and run on every row: an exact-type `<>` first on
// the path outranks `pg_catalog`'s. True when no such object exists — one
// that isn't built in or an extension's — and each column of `rel` the
// text names is still of a vetted type, with no app cast. Not a pinned path:
// `CONCURRENTLY` refuses a transaction, and a session `SET search_path`
// leaks onto the next client's backend behind a transaction-mode pooler.
// Matched as substrings of the whole text, string literals and
// `pg_catalog`-qualified names included, so a near-miss name refuses, never
// passes; a type by its bare or schema-qualified name, as printed off the
// path, after `::`, `AS ` (`XMLSERIALIZE`) or `RETURNING ` (a JSON
// constructor), which print no `::` but coerce to it per row.
// `IS DISTINCT FROM`, `NULLIF` and a simple `CASE` print no `=` but look it
// up on the path, so their text names `=` too. The build also plans a
// parallel scan (`buildVetted`). An object created between this check and the
// rebuild still binds.
export const rebuildVetted = (def: string, rel: string) => {
  return `(${buildVetted(rel)} AND NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_attribute va
  WHERE va.attrelid = ${rel} AND va.attnum > 0 AND NOT va.attisdropped
    AND pg_catalog.strpos(${def}, pg_catalog.quote_ident(va.attname)) > 0 AND NOT ${vettedType("va.atttypid")}
) AND NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_proc o WHERE ${userNamespace("o.pronamespace")} AND ${notExtension(REL("pg_proc"), "o.oid")}
    AND pg_catalog.strpos(${def}, pg_catalog.concat(pg_catalog.quote_ident(o.proname), '(')) > 0
) AND NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_operator o WHERE ${userNamespace("o.oprnamespace")} AND ${notExtension(REL("pg_operator"), "o.oid")}
    AND (pg_catalog.strpos(${def}, o.oprname::pg_catalog.text) > 0
      OR (o.oprname = '=' AND ${def} OPERATOR(pg_catalog.~) 'DISTINCT FROM|NULLIF[(]|CASE'))
) AND NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_opclass o WHERE ${userNamespace("o.opcnamespace")} AND ${notExtension(REL("pg_opclass"), "o.oid")}
    AND pg_catalog.strpos(${def}, pg_catalog.quote_ident(o.opcname)) > 0
) AND NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_type o CROSS JOIN (VALUES ('::'), ('AS '), ('RETURNING ')) p(before)
  WHERE ${userNamespace("o.typnamespace")} AND ${notExtension(REL("pg_type"), "o.oid")}
    AND (pg_catalog.strpos(${def}, pg_catalog.concat(p.before, pg_catalog.quote_ident(o.typname))) > 0
      OR pg_catalog.strpos(${def}, pg_catalog.concat(p.before, o.typnamespace::pg_catalog.regnamespace, '.', pg_catalog.quote_ident(o.typname))) > 0)
)${APP_CASTS})`;
};

// True when only a superuser or nlqdb's own role may create a cast on the type
// `oid`: Postgres lets only a type's owner create one.
function castProof(oid: string): string {
  return `EXISTS (SELECT 1 FROM pg_catalog.pg_type vq JOIN pg_catalog.pg_roles vw ON vw.oid = vq.typowner
    WHERE vq.oid = ${oid} AND (vw.rolsuper OR vw.rolname = CURRENT_USER))`;
}

function vettedType(oid: string): string {
  return `EXISTS (SELECT 1 FROM pg_catalog.pg_type vt
    LEFT JOIN pg_catalog.pg_type ve ON ve.oid = vt.typelem
      AND vt.typsubscript = 'pg_catalog.array_subscript_handler'::pg_catalog.regproc
    JOIN pg_catalog.pg_type vb ON vb.oid = COALESCE(ve.oid, vt.oid)
    WHERE vt.oid = ${oid} AND (vb.typtype = 'e' OR NOT ${userNamespace("vb.typnamespace")}
      OR NOT ${notExtension(REL("pg_type"), "vb.oid")}))`;
}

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
// which `t.f` calls), and each relation (`relation`, with its schema) whose
// plan would reach app code — through an index or expression statistic (folded as they load), a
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
SELECT 'relation' AS kind, c.relname::pg_catalog.text AS name, NULL::pg_catalog.text AS rel,
    n.nspname::pg_catalog.text AS schema
  FROM reached t JOIN pg_catalog.pg_class c ON c.oid = t.rel
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
UNION SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_type t
    WHERE t.oid = p.proargtypes[0] AND t.typtype = 'c') THEN 'name' ELSE 'call' END,
    p.proname::pg_catalog.text, NULL, NULL FROM pg_catalog.pg_proc p
  WHERE ${userNamespace("p.pronamespace")} AND ${notExtension(REL("pg_proc"), "p.oid")}
UNION SELECT 'operator', o.oprname::pg_catalog.text, r.relname::pg_catalog.text, NULL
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

// `names` taint a statement wherever they appear, `relations` (name → its
// schemas) where unqualified or qualified to one of those schemas, `calls`
// only before `(`, `operators` each with a relation one binds on (null: any).
export type AppCodeNames = {
  names: Set<string>;
  relations: Map<string, Set<string>>;
  calls: Set<string>;
  operators: { op: string; rel: string | null }[];
};

export function appCodeNames(rows: Record<string, unknown>[]): AppCodeNames {
  const names = new Set<string>();
  const relations = new Map<string, Set<string>>();
  const calls = new Set<string>();
  const operators: AppCodeNames["operators"] = [];
  for (const r of rows) {
    const name = r["name"];
    if (typeof name !== "string") continue;
    if (r["kind"] === "name") names.add(name);
    if (r["kind"] === "relation") {
      const schema = r["schema"];
      if (typeof schema !== "string") names.add(name);
      else relations.set(name, (relations.get(name) ?? new Set()).add(schema));
    }
    if (r["kind"] === "call") calls.add(name);
    if (r["kind"] === "operator")
      operators.push({ op: name, rel: typeof r["rel"] === "string" ? r["rel"] : null });
  }
  return { names, relations, calls, operators };
}
