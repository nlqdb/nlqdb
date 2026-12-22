// Playbook kind 1 (`GLOBAL-043` item 8) on an attached D1 — the D1 twin of
// `observeUnusedIndexes`. D1 keeps no per-index use counter, so "unused" is
// read from the plans: an index no sampled query text's `EXPLAIN QUERY PLAN`
// names over the window. Each one still costs a written row on every insert
// and delete of its table (D1 bills `rows_written` per index entry), so the
// drop is judged on the writes and reverted on a read that reads more rows.
//
// Never proposed: unique, primary-key and other constraint-backing indexes
// (`origin` ≠ `c`), expression indexes (no column list for the card), partial
// indexes (the plans bind each `?` to NULL, but SQLite plans a partial index
// against the app's bound values — `WHERE s = ?` with `s = 1` uses an index
// `WHERE s = 1`, so no unbound plan can show its use), an index
// that covers a foreign key by Tier 0's rule (SQLite's FK checks use it
// without a plan showing it; Tier 0 would re-propose it), an index on a table
// a view or trigger names (their reads plan only inside other statements),
// and an index on a table that no window text writes (no upkeep to save, so
// verify could judge nothing) or that a text naming it hides from the plan: clipped by the
// analytics, a second statement, one that doesn't prepare, a `LIKE ?` /
// `GLOB ?` (SQLite plans a bound prefix pattern as an index range, a NULL as
// a scan) or an `IS ?` (on a NOT NULL column, `IS NULL` folds to false and
// scans, where the app's bound `?` searches the index). A clipped text can name the table past its cut, so every drop also
// guards on the clipped texts that don't name its table. The window is the
// analytics' heaviest 100 texts, so a light query that needs the index can go
// unseen.

import { type D1BatchFn, type D1QueryInsight, d1Literal } from "./d1/rest.ts";
import { covers, isInternal } from "./dba-observe-d1.ts";
import { CLIPPED_LENGTH, planEach } from "./dba-observe-d1-workload.ts";
import {
  type D1QueryEvidence,
  type DropIndexProposal,
  dropD1IndexProposal,
} from "./dba-proposal.ts";
import { withObserveSpan } from "./dba-span.ts";

// Per side, the heaviest texts stay — a bound on the ledger row.
const MAX_EVIDENCE = 20;
const LEAD = String.raw`^(?:\s|\(|--[^\n]*|\/\*[\s\S]*?\*\/)*`;
const WRITE = new RegExp(`${LEAD}(?:INSERT|UPDATE|DELETE|REPLACE)\\b`, "i");
const READ = new RegExp(`${LEAD}(?:SELECT|WITH|VALUES)\\b`, "i");

const regexLiteral = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const literalFree = (q: string) => q.replace(/'(?:[^']|'')*'/g, "''");

// Whether a text names `table` — bare or quoted, any case. A column of the
// same name matches too, which only makes the table harder to judge.
const names = (text: string, table: string) =>
  new RegExp(`(?<![\\w$])["\`[]?${regexLiteral(table)}["\`\\]]?(?![\\w$])`, "i").test(
    literalFree(text),
  );

const evidence = (i: D1QueryInsight): D1QueryEvidence => ({
  query: i.query,
  calls: i.calls,
  meanMs: i.meanMs,
  rowsRead: i.rowsRead,
  rowsWritten: i.rowsWritten,
});

export function observeD1UnusedIndexes(
  batch: D1BatchFn,
  insights: D1QueryInsight[],
): Promise<DropIndexProposal[]> {
  return withObserveSpan(
    "observe_unused_indexes",
    "main",
    async (span) => {
      const [tableList = [], master = []] = await batch([
        "PRAGMA table_list",
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('index', 'view', 'trigger') AND sql IS NOT NULL",
      ]);
      const sqlOf = new Map(
        master
          .filter((m) => m["type"] === "index")
          .map((m) => [String(m["name"]), String(m["sql"])]),
      );
      const hidden = master.filter((m) => m["type"] !== "index").map((m) => String(m["sql"]));
      const tables = tableList
        .filter((t) => t["schema"] === "main" && t["type"] === "table")
        .map((t) => String(t["name"]))
        .filter((t) => !isInternal(t) && !hidden.some((sql) => names(sql, t)));
      if (tables.length === 0) return [];

      const perTable = await batch(
        tables.flatMap((t) => [
          `PRAGMA index_list(${d1Literal(t)})`,
          `PRAGMA foreign_key_list(${d1Literal(t)})`,
        ]),
      );
      const plain = tables.flatMap((table, i) =>
        (perTable[i * 2] ?? [])
          .filter(
            (ix) =>
              ix["origin"] === "c" && Number(ix["unique"]) === 0 && Number(ix["partial"]) === 0,
          )
          .map((ix) => ({ table, index: String(ix["name"]), fks: perTable[i * 2 + 1] ?? [] })),
      );
      if (plain.length === 0) return [];
      const info = await batch(plain.map((p) => `PRAGMA index_info(${d1Literal(p.index)})`));
      const droppable = plain.flatMap((p, i) => {
        const keys = [...(info[i] ?? [])]
          .sort((a, b) => Number(a["seqno"]) - Number(b["seqno"]))
          .map((r) => (r["name"] === null ? null : String(r["name"])));
        const sql = sqlOf.get(p.index);
        if (!sql || keys.some((k) => k === null)) return [];
        const fkColumns = new Map<number, string[]>();
        for (const fk of p.fks) {
          const id = Number(fk["id"]);
          fkColumns.set(id, [...(fkColumns.get(id) ?? []), String(fk["from"])]);
        }
        if ([...fkColumns.values()].some((cols) => covers(keys, cols))) return [];
        return [{ ...p, columns: keys as string[], sql }];
      });
      span.setAttribute("nlqdb.dba.droppable", droppable.length);
      if (droppable.length === 0) return [];

      // Plan every whole, single-statement text that names a droppable
      // index's table; the rest only mark the tables they name unjudgeable.
      const onTables = [...new Set(droppable.map((d) => d.table))];
      const named = insights.filter((i) => onTables.some((t) => names(i.query, t)));
      const plannable = (q: string) =>
        q.length < CLIPPED_LENGTH &&
        !q.replace(/;\s*$/, "").includes(";") &&
        !/\b(?:LIKE|GLOB|IS(?:\s+NOT\s+DISTINCT\s+FROM)?)\s+\?/i.test(literalFree(q));
      const toPlan = named.filter((i) => plannable(i.query));
      const plans = await planEach(
        batch,
        toPlan.map((i) => i.query),
      );
      const details = plans.flatMap((rows) => (rows ?? []).map((r) => String(r["detail"])));
      const clipped = insights.filter((i) => i.query.length >= CLIPPED_LENGTH);
      const blind = [
        ...named.filter((i) => !plannable(i.query)),
        ...toPlan.filter((_, i) => plans[i] === null),
      ];

      // `SEARCH t USING INDEX i (c=?)`, `SCAN t USING COVERING INDEX i`, and
      // an IN's probe: `USING INDEX i FOR IN-OPERATOR`.
      const unused = droppable.filter((d) => {
        const used = new RegExp(`\\bUSING (?:COVERING )?INDEX ${regexLiteral(d.index)}(?: |$)`);
        return !details.some((detail) => used.test(detail));
      });
      span.setAttribute("nlqdb.dba.unused", unused.length);
      const proposals = unused.flatMap((d) => {
        if (blind.some((i) => names(i.query, d.table))) return [];
        const onTable = named
          .filter((i) => names(i.query, d.table))
          .sort((a, b) => b.calls - a.calls);
        const writes = onTable.filter((i) => WRITE.test(i.query));
        const reads = onTable.filter((i) => READ.test(i.query));
        if (writes.length === 0) return [];
        const guards = [...reads, ...clipped.filter((i) => !names(i.query, d.table))].sort(
          (a, b) => b.calls - a.calls,
        );
        const writeCalls = writes.reduce((n, w) => n + w.calls, 0);
        return [
          dropD1IndexProposal({
            table: d.table,
            index: d.index,
            columns: d.columns,
            indexSql: d.sql,
            reason: `No sampled query used the index ${d.index} on ${d.table}(${d.columns.join(", ")}) over the window, while ${writeCalls} writes kept it up to date; dropping it saves that upkeep — a written row per insert and delete.`,
            // D1 keeps no table or index size in its catalog.
            evidence: {
              rowEstimate: 0,
              tableBytes: 0,
              indexBytes: 0,
              reads: [],
              writes: [],
              d1Workload: {
                reads: guards.slice(0, MAX_EVIDENCE).map(evidence),
                writes: writes.slice(0, MAX_EVIDENCE).map(evidence),
              },
            },
          }),
        ];
      });
      // Most write calls first — the most upkeep saved.
      const writeCalls = (p: DropIndexProposal) =>
        (p.evidence.d1Workload?.writes ?? []).reduce((n, w) => n + w.calls, 0);
      return proposals.sort(
        (a, b) => writeCalls(b) - writeCalls(a) || a.index.localeCompare(b.index),
      );
    },
    "sqlite",
  );
}
