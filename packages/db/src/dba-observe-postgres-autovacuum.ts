// Playbook kind 2 (`GLOBAL-043` item 8): autovacuum that falls behind on an
// attached Postgres. Autovacuum starts on a table once its dead rows pass
// `autovacuum_vacuum_threshold + autovacuum_vacuum_scale_factor × rows`; the
// default 0.2 lets a fifth of a table be dead first, and the bigger the table
// the longer its reads wade through them. The common fix is a per-table scale
// factor of 0.01–0.05 (AWS, CYBERTEC, GitLab) — the proposal sets 0.02.
//
// Proposed for a table of the schema when, at the window's end, at least
// `MIN_DEAD_SHARE` of its rows (and `MIN_DEAD_ROWS`) are dead, and the window
// read or wrote it — verify judges it on those fingerprints. Never proposed:
// with autovacuum off server-wide (no daemon to tune), or for a table with its
// own scale factor or `autovacuum_enabled` (the owner chose; and `RESET` is
// an exact inverse only where nothing was set).

import { tableFingerprints } from "./dba-observe-postgres-unused.ts";
import type { FingerprintWindow } from "./dba-observe-postgres-workload.ts";
import { type AutovacuumProposal, autovacuumProposal } from "./dba-proposal.ts";
import { withObserveSpan } from "./dba-span.ts";
import type { PostgresQueryFn } from "./postgres.ts";

export const TUNED_SCALE_FACTOR = 0.02;
// Half the default trigger: dead rows this common are past what a 0.02 table
// would ever hold, and a small table's few dead rows cost no read anything.
const MIN_DEAD_SHARE = 0.1;
const MIN_DEAD_ROWS = 1000;

const percent = (fraction: number) => Math.round(fraction * 1000) / 10;

// The table `c` carries its own scale factor or `autovacuum_enabled`.
export const OWNS_AUTOVACUUM = `EXISTS (
    SELECT 1 FROM pg_catalog.unnest(c.reloptions) o
    WHERE o LIKE 'autovacuum\\_vacuum\\_scale\\_factor=%' OR o LIKE 'autovacuum\\_enabled=%'
  )`;

const TABLES_SQL = `
SELECT c.relname AS table_name,
       s.n_live_tup::float8 AS live,
       s.n_dead_tup::float8 AS dead,
       GREATEST(c.reltuples, 0)::float8 AS row_estimate,
       pg_catalog.pg_total_relation_size(c.oid)::float8 AS table_bytes,
       pg_catalog.current_setting('autovacuum_vacuum_scale_factor')::float8 AS server_scale
FROM pg_catalog.pg_stat_all_tables s
JOIN pg_catalog.pg_class c ON c.oid = s.relid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind = 'r'
  AND pg_catalog.current_setting('autovacuum') = 'on'
  AND pg_catalog.current_setting('autovacuum_vacuum_scale_factor')::float8 > $2
  AND NOT ${OWNS_AUTOVACUUM}
ORDER BY c.relname`;

// The tables whose dead rows outran autovacuum, most dead rows first.
// `window` is the observe window's `statementWindow`.
export function observeAutovacuumLag(
  query: PostgresQueryFn,
  schema: string,
  window: FingerprintWindow[],
): Promise<AutovacuumProposal[]> {
  return withObserveSpan("observe_autovacuum_lag", schema, async (span) => {
    const { rows } = await query(TABLES_SQL, [schema, TUNED_SCALE_FACTOR]);
    const lagging = rows.filter((r) => {
      const live = Number(r["live"]);
      const dead = Number(r["dead"]);
      return dead >= MIN_DEAD_ROWS && dead >= (live + dead) * MIN_DEAD_SHARE;
    });
    span.setAttribute("nlqdb.dba.lagging", lagging.length);
    const proposals = lagging.flatMap((r) => {
      const table = String(r["table_name"]);
      const { reads, writes } = tableFingerprints(window, table);
      if (reads.length + writes.length === 0) return [];
      const live = Number(r["live"]);
      const dead = Number(r["dead"]);
      const from = Number(r["server_scale"]);
      const pct = Math.round((100 * dead) / (live + dead));
      return [
        autovacuumProposal({
          schema,
          table,
          scaleFactor: { from, to: TUNED_SCALE_FACTOR },
          reason: `${pct} % of the rows in ${table} are dead (${dead} of ${live + dead}): autovacuum waits for ${percent(from)} % of a table to die; at ${percent(TUNED_SCALE_FACTOR)} % it clears them before its reads wade through them.`,
          evidence: {
            rowEstimate: Number(r["row_estimate"]),
            tableBytes: Number(r["table_bytes"]),
            liveRows: live,
            deadRows: dead,
            reads,
            writes,
          },
        }),
      ];
    });
    return proposals.sort(
      (a, b) => b.evidence.deadRows - a.evidence.deadRows || a.table.localeCompare(b.table),
    );
  });
}
