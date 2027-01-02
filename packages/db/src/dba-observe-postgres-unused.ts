// Playbook kind 1 (`GLOBAL-043` item 8): unused-index drops on an attached
// Postgres. An index no query scanned over a whole observe window still costs
// every write to its table and its disk; the proposal drops it with its own
// definition as the inverse, and verify re-reads the table's fingerprints.
//
// Use is `pg_stat_all_indexes.idx_scan`, cumulative like `pg_stat_statements`,
// so a window is two snapshots: an index proposed must exist at both ends (by
// oid — a rebuilt index starts at 0) with the same count. A count that went
// backwards is a stats reset, never read as "unused". The counters are this
// server's: scans served by a read replica don't show, which is why verify
// reverts on a read regression rather than trust the window alone.
//
// Never proposed: unique, primary-key, exclusion and constraint-backing
// indexes (the constraint is the use), an index that covers a foreign key by
// Tier 0's rule (it would re-propose it: drop, then create, forever),
// expression indexes (no column list for the card yet), invalid or unready
// ones (a failed `CONCURRENTLY` build is Tier 0's to clear), partitions'
// indexes (dropped only with their parent's), and a clustered index or one in
// its own tablespace (`pg_get_indexdef` restores neither, so the revert
// wouldn't be exact), or one holding unvetted code, or whose definition a
// name of app code could rebind (`dba-app-code.ts`), which the revert's
// rebuild could run on every row. Nor is an index on a table no app read or write of the
// window named: verify could measure neither a gain nor a regression.

import { rebuildVetted, vettedCodeOnly } from "./dba-app-code.ts";
import type { FingerprintWindow } from "./dba-observe-postgres-workload.ts";
import { namedRelations } from "./dba-observe-postgres-workload.ts";
import {
  type DropIndexProposal,
  dropIndexProposal,
  type WorkloadEvidence,
} from "./dba-proposal.ts";
import { withDbaSpan, withObserveSpan } from "./dba-span.ts";
import type { PostgresQueryFn } from "./postgres.ts";
import { SESSION_INDEX_DEF_SQL } from "./postgres-byo.ts";
import { quoteIdent } from "./render-byo-postgres.ts";

// A drop's revert replays the definition as printed on the session's path:
// refused once the app has planted code under a name it holds
// (`rebuildVetted`). Observe asks too, so a drop is proposed only while its
// revert would run.
const REBUILD_VETTED_SQL = `SELECT ${rebuildVetted("$1::pg_catalog.text", "$2::pg_catalog.text::pg_catalog.regclass::pg_catalog.oid")} AS ok`;

export async function isRebuildVetted(query: PostgresQueryFn, proposal: DropIndexProposal) {
  const table = `${quoteIdent(proposal.schema)}.${quoteIdent(proposal.table)}`;
  const { rows } = await query(REBUILD_VETTED_SQL, [proposal.inverse, table]);
  return rows[0]?.["ok"] === true;
}

// Index oid → its `idx_scan` count.
export type IndexScanSnapshot = Map<string, number>;

// The droppable indexes of the schema with their use so far. Key columns come
// as JSON text, so no driver has to parse a Postgres array.
const DROPPABLE_INDEXES_SQL = `
SELECT i.indexrelid::text AS oid,
       ic.relname AS index_name,
       c.relname AS table_name,
       s.idx_scan::float8 AS scans,
       pg_catalog.pg_relation_size(i.indexrelid)::float8 AS index_bytes,
       GREATEST(c.reltuples, 0)::float8 AS row_estimate,
       pg_catalog.pg_total_relation_size(c.oid)::float8 AS table_bytes,
       (SELECT json_agg(a.attname ORDER BY k.ord)
          FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
         WHERE k.ord <= i.indnkeyatts)::text AS columns
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_stat_all_indexes s ON s.indexrelid = i.indexrelid
WHERE n.nspname = $1 AND c.relkind = 'r' AND NOT c.relispartition
  AND i.indisvalid AND i.indisready AND i.indexprs IS NULL
  AND ${vettedCodeOnly("c.oid", { index: "i.indexrelid" })}
  AND NOT i.indisclustered AND ic.reltablespace = 0
  AND NOT i.indisunique AND NOT i.indisprimary AND NOT i.indisexclusion
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid = i.indexrelid)
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint fk
    JOIN pg_catalog.pg_am am ON am.oid = ic.relam
    WHERE fk.conrelid = c.oid AND fk.contype = 'f'
      AND i.indpred IS NULL AND am.amname IN ('btree', 'hash')
      AND i.indnkeyatts >= cardinality(fk.conkey)
      AND (i.indkey::int2[])[0:cardinality(fk.conkey) - 1] @> fk.conkey
  )
ORDER BY c.relname, ic.relname`;

// One read of the droppable indexes' use — an observe window's ends.
export function snapshotIndexScans(
  query: PostgresQueryFn,
  schema: string,
): Promise<IndexScanSnapshot> {
  return withDbaSpan("db.observe", "snapshot_index_scans", schema, async () => {
    const { rows } = await query(DROPPABLE_INDEXES_SQL, [schema]);
    return new Map(rows.map((r) => [String(r["oid"]), Number(r["scans"])]));
  });
}

// Each table's fingerprints are kept in a proposal for verify; past this
// many per side, the heaviest stay — a bound on the ledger row.
const MAX_EVIDENCE = 20;
// Past those, the statements a change must keep watching (`watch`), heaviest
// first up to this many — a looser bound, as only a change that can break a
// statement outright watches any.
const MAX_WATCHED = 100;
// Statements are classified by their first keyword, past any leading comment
// (an ORM's or tracer's tag) or parenthesis: `pg_stat_statements` keeps both.
const LEAD = String.raw`^(?:\s|\(|--[^\n]*|\/\*[\s\S]*?\*\/)*`;
const WRITE = new RegExp(`${LEAD}(?:INSERT|UPDATE|DELETE|MERGE)\\b`, "i");
// Utility statements (`ANALYZE t`, `VACUUM t`, `COPY t`, another index build)
// name the table without reading it through an index, and catalog reads —
// nlqdb's own snapshots among them — name it only as a column or alias: their
// run-to-run jitter would revert a change that did nothing to them.
const READ = new RegExp(`${LEAD}(?:SELECT|WITH|TABLE|VALUES)\\b`, "i");
const CATALOG = /\bpg_(?:catalog|stat_statements)\b/i;

const evidence = (w: FingerprintWindow): WorkloadEvidence => ({
  fingerprint: w.fingerprint,
  calls: w.calls,
  meanMs: w.meanMs,
  p95EstimateMs: w.p95EstimateMs,
});

// The app's reads and writes of `table` in the window, heaviest first as the
// window lists them — what a table-level change's verify re-reads. `writeCalls`
// counts every write, not only the kept ones. `watched`: the statements past
// the heaviest that `watch` keeps, so a light one the change can break is
// still re-read.
export function tableFingerprints(
  window: FingerprintWindow[],
  table: string,
  watch: (query: string) => boolean = () => false,
): {
  reads: WorkloadEvidence[];
  writes: WorkloadEvidence[];
  watched: WorkloadEvidence[];
  writeCalls: number;
} {
  const onTable = window.filter(
    (w) => !CATALOG.test(w.query) && namedRelations(w.query).includes(table),
  );
  const writes = onTable.filter((w) => WRITE.test(w.query));
  const reads = onTable.filter((w) => READ.test(w.query));
  const rest = [...reads.slice(MAX_EVIDENCE), ...writes.slice(MAX_EVIDENCE)]
    .filter((w) => watch(w.query))
    .sort((x, y) => y.totalMs - x.totalMs);
  return {
    reads: reads.slice(0, MAX_EVIDENCE).map(evidence),
    writes: writes.slice(0, MAX_EVIDENCE).map(evidence),
    watched: rest.slice(0, MAX_WATCHED).map(evidence),
    writeCalls: writes.reduce((n, w) => n + w.calls, 0),
  };
}

// The indexes unused between `before` and now on a table the window touched,
// largest first — the most upkeep saved — each with the fingerprints naming
// its table.
// `window` is the same observe window's `statementWindow`.
export function observeUnusedIndexes(
  query: PostgresQueryFn,
  schema: string,
  before: IndexScanSnapshot,
  window: FingerprintWindow[],
): Promise<DropIndexProposal[]> {
  return withObserveSpan("observe_unused_indexes", schema, async (span) => {
    const { rows } = await query(DROPPABLE_INDEXES_SQL, [schema]);
    const unused = rows.filter((r) => before.get(String(r["oid"])) === Number(r["scans"]));
    span.setAttribute("nlqdb.dba.droppable", rows.length);
    span.setAttribute("nlqdb.dba.unused", unused.length);
    const touched = unused.flatMap((r) => {
      const fingerprints = tableFingerprints(window, String(r["table_name"]));
      return fingerprints.writes.length + fingerprints.reads.length ? [{ r, ...fingerprints }] : [];
    });
    const proposals: DropIndexProposal[] = [];
    for (const { r, reads, writes, writeCalls } of touched) {
      const table = String(r["table_name"]);
      const { rows: def } = await query(SESSION_INDEX_DEF_SQL, [String(r["oid"])]);
      const indexDef = def[0]?.["def"];
      // Dropped since the read: nothing to propose.
      if (typeof indexDef !== "string") continue;
      const index = String(r["index_name"]);
      const columns = JSON.parse(String(r["columns"])) as string[];
      const proposal = dropIndexProposal({
        schema,
        table,
        index,
        columns,
        indexDef,
        reason: `No query used the index ${index} on ${table}(${columns.join(", ")}) over the window, while ${writeCalls} writes kept it up to date; dropping it saves that upkeep and its ${Math.round(Number(r["index_bytes"]) / 1024)} kB.`,
        evidence: {
          rowEstimate: Number(r["row_estimate"]),
          tableBytes: Number(r["table_bytes"]),
          indexBytes: Number(r["index_bytes"]),
          reads,
          writes,
        },
      });
      if (await isRebuildVetted(query, proposal)) proposals.push(proposal);
    }
    return proposals.sort(
      (a, b) => b.evidence.indexBytes - a.evidence.indexBytes || a.index.localeCompare(b.index),
    );
  });
}
