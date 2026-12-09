// Engine-agnostic database adapter contract. Phase 0 ships the
// `postgres` engine via Neon HTTP (docs/architecture.md §2).
// Phase 3 adds `clickhouse` via Tinybird as the second engine; further
// adapters implement the same shape (see SK-MULTIENG-002).
//
// Per the product framing (memory: feedback_engine_agnostic_abstraction),
// nlqdb is "natural-language databases" — never "natural-language
// Postgres". The adapter interface is the seam that keeps that promise.
//
// `SchemaPlan` and friends — the typed plan emitted by the
// schema-inference LLM call and consumed by the deterministic DDL
// compiler — live below the adapter types because they're the
// engine-side contract for the hosted db.create pipeline
// (docs/features/hosted-db-create/FEATURE.md SK-HDC-002, SK-HDC-003).
// SK-HDC's Touchpoints names this file as the canonical home so
// every sub-module imports the same Zod schema and inferred types.

import { z } from "zod";

// Phase 0 ships `postgres` via Neon HTTP. The literal `"clickhouse"` is
// reserved per `SK-MULTIENG-002` for the Tinybird-backed adapter that
// W2 ships; declaring it here keeps the public type surface stable
// across slices so consumers (db-registry, db.create classifier) can
// narrow on `engine` from day one without a follow-up type churn.
export type Engine = "postgres" | "clickhouse";

export const ALLOWED_ENGINES: ReadonlySet<Engine> = new Set<Engine>(["postgres", "clickhouse"]);

export function isAllowedEngine(value: unknown): value is Engine {
  return typeof value === "string" && ALLOWED_ENGINES.has(value as Engine);
}

// ADBC-shaped row map every adapter projects into (`SK-MULTIENG-001`).
// One row-shape across engines means one renderer in `<nlq-data>` and
// one summariser; per-engine extras travel on `meta`.
export type Row = Record<string, unknown>;

// Engine-tagged plans — discriminated union an adapter narrows to
// reach its native call shape (`SK-DB-009`). Each adapter file owns
// the body of its own variant; this file holds only the union.
export type PostgresPlan = {
  engine: "postgres";
  sql: string;
  params?: unknown[];
};

// ClickHouse via Tinybird (`SK-MULTIENG-002`). A plan either names a
// published Pipe (`pipe`) and supplies its parameters (`params`), or
// carries raw SQL through the `GLOBAL-015` escape hatch (`sql`).
// Exactly one of `pipe` / `sql` must be set; the adapter rejects plans
// that supply both or neither so the call shape stays unambiguous at
// the seam.
export type ClickHousePlan = {
  engine: "clickhouse";
  pipe?: string;
  sql?: string;
  params?: Record<string, unknown>;
};

export type EnginePlan = PostgresPlan | ClickHousePlan;

// Per-engine metadata — column schema, command tag, batch counts —
// that the row-shape can't carry. Discriminated on `engine` so the
// renderer narrows the same way it narrows plans.
export type PostgresEngineMeta = {
  engine: "postgres";
  command: string;
  rowCount: number;
  fields?: { name: string; dataTypeID: number }[];
};

// ClickHouse-via-Tinybird per-call metadata. The Tinybird Pipe response
// carries column types in `meta`, server-measured timings in
// `statistics`, and a server-assigned `query_id` we surface for log
// correlation. `pipe` is the resolved Pipe name (or omitted for
// raw-SQL plans) so the renderer can label results without re-parsing
// the request.
export type ClickHouseEngineMeta = {
  engine: "clickhouse";
  pipe?: string;
  rowCount: number;
  fields?: { name: string; type: string }[];
  statistics?: {
    elapsed?: number;
    rows_read?: number;
    bytes_read?: number;
  };
  queryId?: string;
};

export type EngineMeta = PostgresEngineMeta | ClickHouseEngineMeta;

// Engine-tagged async row stream — the surface every adapter returns
// (`SK-MULTIENG-001`). Adapters that buffer (Neon HTTP) yield from
// memory; adapters that stream (Tinybird Pipes) bridge their native
// stream to this iterable.
export type EngineResult = AsyncIterable<Row> & { meta: EngineMeta };

// Buffered row-array projection for callers that don't need streaming
// — the `/v1/ask` orchestrator's `exec` boundary collects rows in
// memory before SSE-emitting them, and the create-path provisioner
// consumes a small fixed result set. The adapter contract is
// `EngineResult`; this is what callers build when they want everything
// in memory at once.
export type QueryResult = {
  rows: Row[];
  rowCount: number;
};

export type DatabaseAdapter = {
  engine: Engine;
  // `SK-DB-009` widens the public signature (from `SK-DB-001`'s
  // `(sql, params)`) to take an engine-tagged plan plus an optional
  // `AbortSignal` that aborts the in-flight engine fetch. Adapters
  // narrow on `plan.engine` and project their native result into
  // `EngineResult`.
  execute(plan: EnginePlan, signal?: AbortSignal): Promise<EngineResult>;
};

// PostgreSQL reserved words (SQL standard + PG-specific). Useful
// subset — perfection deferred to the libpg_query parse over the
// compiled DDL (SK-HDC-003 defense-in-depth). This list catches the
// common LLM slips early and gives a friendlier error than a parse
// failure. Source: PostgreSQL appendix C "SQL Key Words" (reserved +
// reserved non-standard rows).
const POSTGRES_RESERVED = new Set([
  "all",
  "analyse",
  "analyze",
  "and",
  "any",
  "array",
  "as",
  "asc",
  "asymmetric",
  "authorization",
  "between",
  "binary",
  "both",
  "case",
  "cast",
  "check",
  "collate",
  "collation",
  "column",
  "concurrently",
  "constraint",
  "create",
  "cross",
  "current_catalog",
  "current_date",
  "current_role",
  "current_schema",
  "current_time",
  "current_timestamp",
  "current_user",
  "default",
  "deferrable",
  "delete",
  "desc",
  "distinct",
  "do",
  "drop",
  "else",
  "end",
  "except",
  "false",
  "fetch",
  "for",
  "foreign",
  "freeze",
  "from",
  "full",
  "grant",
  "group",
  "having",
  "ilike",
  "in",
  "index",
  "initially",
  "inner",
  "insert",
  "intersect",
  "into",
  "is",
  "isnull",
  "join",
  "lateral",
  "leading",
  "left",
  "like",
  "limit",
  "localtime",
  "localtimestamp",
  "natural",
  "not",
  "notnull",
  "null",
  "offset",
  "on",
  "only",
  "or",
  "order",
  "outer",
  "overlaps",
  "placing",
  "primary",
  "references",
  "returning",
  "right",
  "row",
  "select",
  "session_user",
  "similar",
  "some",
  "symmetric",
  "system_user",
  "table",
  "tablesample",
  "then",
  "to",
  "trailing",
  "true",
  "truncate",
  "union",
  "unique",
  "update",
  "user",
  "using",
  "variadic",
  "verbose",
  "when",
  "where",
  "window",
  "with",
]);

// Lower-snake-case identifier, reserved words allowed. The widen plan's
// table/column names are dictated by the app's own write (`"row"`, `"user"`,
// `"order"` are real app fields); every compiler quotes them, so a reserved
// word is safe there and refusing it is a KPI-1 miss (GLOBAL-041 Phase A).
export const WriteIdentifierSchema = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[a-z][a-z0-9_]*$/, "must match /^[a-z][a-z0-9_]*$/ (lower_snake_case)");

// `WriteIdentifierSchema` minus Postgres reserved words. Used for every name
// the create-path LLM picks itself (table/column/metric/dimension/slug).
export const IdentifierSchema = WriteIdentifierSchema.refine((s) => !POSTGRES_RESERVED.has(s), {
  message: "must not be a Postgres reserved word",
});
export type Identifier = z.infer<typeof IdentifierSchema>;

export const ColumnTypeSchema = z.enum([
  "text",
  "integer",
  "bigint",
  "numeric",
  "real",
  "double_precision",
  "boolean",
  "date",
  "timestamp_tz",
  "uuid",
  "jsonb",
  "text_array",
]);
export type ColumnType = z.infer<typeof ColumnTypeSchema>;

// Safe DEFAULT expressions: numeric literals, booleans, NULL, single-quoted
// string literals (no embedded single quotes — use doubled '' if needed),
// and the common zero-arg functions the schema-inference LLM is likely to emit.
// Rejects `;`, `--`, and `/*` which have no legitimate place in a DEFAULT
// clause and are the canonical SQL injection entry points.
// libpg_query parse (SK-HDC-003 layer 2) catches everything else.
const SAFE_DEFAULT_RE =
  /^(-?\d+(\.\d+)?|true|false|TRUE|FALSE|null|NULL|'[^']*'|gen_random_uuid\(\)|uuid_generate_v4\(\)|now\(\)|CURRENT_TIMESTAMP|CURRENT_DATE)$/;

// Postel: providers vary in how they JSON-encode primitive defaults
// (Groq's llama-3.3 emits `"default": 0` where Gemini emits `"default": "0"`).
// Coerce numbers/booleans to their string form before the SAFE_DEFAULT_RE
// check — both shapes inline identically into `DEFAULT <value>` in the
// compiled DDL, and the regex still gates dangerous payloads.
export const ColumnSchema = z.object({
  name: IdentifierSchema,
  type: ColumnTypeSchema,
  nullable: z.boolean().default(true),
  default: z
    .preprocess(
      (v) => (typeof v === "number" || typeof v === "boolean" ? String(v) : v),
      z
        .string()
        .refine((s) => !s.includes(";") && !s.includes("--") && !s.includes("/*"), {
          message: "DEFAULT value must not contain SQL statement terminators or comments",
        })
        .refine((s) => SAFE_DEFAULT_RE.test(s.trim()), {
          message:
            "DEFAULT must be a numeric literal, boolean, NULL, quoted string, or a known zero-arg function (gen_random_uuid(), now(), CURRENT_TIMESTAMP, CURRENT_DATE)",
        }),
    )
    .nullable()
    .optional(),
  description: z.string().max(500),
});
export type Column = z.infer<typeof ColumnSchema>;

export const TableSchema = z.object({
  name: IdentifierSchema,
  description: z.string().max(500),
  columns: z.array(ColumnSchema).min(1).max(50),
  primary_key: z.array(IdentifierSchema).min(1),
});
export type Table = z.infer<typeof TableSchema>;

export const OnDeleteSchema = z.enum(["cascade", "restrict", "set_null", "no_action"]);
export type OnDelete = z.infer<typeof OnDeleteSchema>;

export const ForeignKeySchema = z.object({
  from_table: IdentifierSchema,
  from_columns: z.array(IdentifierSchema).min(1),
  to_table: IdentifierSchema,
  to_columns: z.array(IdentifierSchema).min(1),
  on_delete: OnDeleteSchema.default("restrict"),
});
export type ForeignKey = z.infer<typeof ForeignKeySchema>;

export const AggSchema = z.enum(["sum", "count", "count_distinct", "avg", "min", "max"]);
export type Agg = z.infer<typeof AggSchema>;

export const MetricSchema = z.object({
  name: IdentifierSchema,
  description: z.string().max(500),
  agg: AggSchema,
  // `table.column` reference (e.g. "orders.total") or `table.*` for
  // count-star. The compiler resolves it; the LLM doesn't get to
  // author SQL here. Restricted to lower_snake_case identifiers so
  // the expression can never smuggle a SQL fragment through.
  expression: z
    .string()
    .regex(
      /^[a-z][a-z0-9_]*\.[a-z*][a-z0-9_]*$/,
      'must be a "table.column" reference (lower_snake_case) or "table.*" for count-star',
    ),
});
export type Metric = z.infer<typeof MetricSchema>;

export const DimensionSchema = z.object({
  name: IdentifierSchema,
  description: z.string().max(500),
  table: IdentifierSchema,
  column: IdentifierSchema,
});
export type Dimension = z.infer<typeof DimensionSchema>;

// Sample-row values are parameterised in INSERT statements (SK-HDC-009
// point 2) so every value must be a scalar Postgres can accept as a $N
// parameter. Objects and arrays can't be parameterised and would fail
// at INSERT time; reject them here so the error surfaces at plan
// validation rather than mid-transaction.
export const SampleRowSchema = z.object({
  table: IdentifierSchema,
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});
export type SampleRow = z.infer<typeof SampleRowSchema>;

// `metrics` and `dimensions` are required arrays — empty allowed,
// absent rejected — per SK-HDC-004 (semantic layer is generated at
// create-time, not deferred).
export const SchemaPlanSchema = z.object({
  slug_hint: IdentifierSchema,
  description: z.string().max(1000),
  tables: z.array(TableSchema).min(1).max(20),
  foreign_keys: z.array(ForeignKeySchema).max(50),
  metrics: z.array(MetricSchema).max(30),
  dimensions: z.array(DimensionSchema).max(50),
  sample_rows: z.array(SampleRowSchema).max(50),
});
export type SchemaPlan = z.infer<typeof SchemaPlanSchema>;

// A single column added to a table that already exists in the schema. The
// column is validated by the same `ColumnSchema` the create path uses, then
// narrowed to the widen-only shape: nullable (an already-populated table
// cannot take a NOT NULL add) and no DEFAULT (a defaulted add against
// existing rows is a retype-class change — a previewed proposal, SK-SCHEMA-009,
// never a silent widen). These two refinements mirror `compile-write-ddl.ts`'s
// `validateAddColumn` and the `sql-validate-ddl.ts` allow-list, one grammar
// across parse → compile → allow-list.
// Widen-path column + table: the create grammar with write-dictated names.
const WidenColumnSchema = ColumnSchema.extend({ name: WriteIdentifierSchema });
const WidenTableSchema = TableSchema.extend({
  name: WriteIdentifierSchema,
  columns: z.array(WidenColumnSchema).min(1).max(50),
  primary_key: z.array(WriteIdentifierSchema).min(1),
});

export const AddColumnOpSchema = z.object({
  table: WriteIdentifierSchema,
  column: WidenColumnSchema.refine((c) => c.nullable !== false, {
    message: "a widen ADD COLUMN must be nullable (SK-SCHEMA-008)",
  }).refine((c) => c.default === undefined || c.default === null, {
    message: "a widen ADD COLUMN must not carry a DEFAULT (SK-SCHEMA-009 retype proposal)",
  }),
});
export type AddColumnOp = z.infer<typeof AddColumnOpSchema>;

// The typed widen plan the extend prompt emits (GLOBAL-041 Phase A step 2):
// new tables in full + new nullable columns on existing tables. This is the
// SK-HDC-003 layer-1 gate the widen path runs LLM output through before
// `compile-write-ddl.ts` (layer 2 = the libpg_query allow-list), exactly as
// `SchemaPlanSchema` gates `inferSchema` on the create path — the validator
// exists before the untrusted-input path that feeds it. The LLM emits JSON in
// this shape, never DDL text (GLOBAL-037 schema-only egress). Both arrays may
// be empty individually, but a plan with neither op is rejected here (the
// compiler's `empty_plan` guard, lifted to parse time).
export const WidenPlanSchema = z
  .object({
    create_tables: z.array(WidenTableSchema).max(20),
    add_columns: z.array(AddColumnOpSchema).max(50),
  })
  .refine((p) => p.create_tables.length > 0 || p.add_columns.length > 0, {
    message: "a widen plan must contain at least one create_table or add_column op",
  });
export type WidenPlan = z.infer<typeof WidenPlanSchema>;
