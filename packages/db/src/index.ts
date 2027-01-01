export type {
  ByoEngine,
  ValidateByoConnectionResult,
  ValidatedByoConnection,
} from "./byo-connect.ts";
export { validateByoConnection } from "./byo-connect.ts";
export type { ClickhouseByoOptions, ClickhouseConnSpec } from "./clickhouse-byo.ts";
export { buildClickhouseByoQuery, ClickhouseByoError } from "./clickhouse-byo.ts";
export type {
  ParseClickhouseUrlResult,
  ParsedClickhouseUrl,
} from "./clickhouse-connection-url.ts";
export {
  parseClickhouseUrl,
  redactClickhouseUrl,
  UNPARSEABLE_CLICKHOUSE_URL,
} from "./clickhouse-connection-url.ts";
export type {
  TinybirdAdapterOptions,
  TinybirdHttpClient,
  TinybirdRequest,
  TinybirdResponse,
} from "./clickhouse-tinybird/adapter.ts";
export {
  createTinybirdAdapter,
  TinybirdAuthError,
  TinybirdRateLimitError,
  TinybirdRequestError,
  TinybirdResponseParseError,
  TinybirdServerError,
  TinybirdValidationError,
} from "./clickhouse-tinybird/adapter.ts";
export type {
  PipeHttpClient,
  PipeHttpRequest,
  PipeHttpResponse,
  PipeManagementClient,
  PipeManagementOptions,
  PipeNode,
  PipeRecord,
} from "./clickhouse-tinybird/pipe-management.ts";
export {
  createPipe,
  createPipeManagementClient,
  dropPipe,
  getPipe,
  OP_PIPE_CREATE,
  OP_PIPE_DROP,
  OP_PIPE_GET,
  PipeAuthError,
  PipeRateLimitError,
  PipeRequestError,
  PipeServerError,
} from "./clickhouse-tinybird/pipe-management.ts";
export type {
  AskCompletedEvent,
  QueryLogEntry,
  QueryLogHttpClient,
  QueryLogRequest,
  QueryLogResponse,
  QueryLogRow,
  QueryLogWriterOptions,
  WriteQueryLogResult,
} from "./clickhouse-tinybird/query-log.ts";
export {
  createQueryLogWriter,
  QueryLogWriteError,
  writeQueryLog,
} from "./clickhouse-tinybird/query-log.ts";
export type { ParseConnectionUrlResult, ParsedConnectionUrl } from "./connection-url.ts";
export {
  parseConnectionUrl,
  redactConnectionUrl,
  UNPARSEABLE_CONNECTION_URL,
} from "./connection-url.ts";
export type { D1BatchFn, D1QueryInsight, D1Target } from "./d1/rest.ts";
export { D1RestError, d1RestBatch, readD1QueryInsights } from "./d1/rest.ts";
export { APP_CODE_NAMES_SQL, appCodeNames } from "./dba-app-code.ts";
export type { D1Proposal } from "./dba-apply-d1.ts";
export {
  applyD1Proposal,
  isD1ProposalDdl,
  judgeD1Applied,
  judgeD1Dropped,
  verifyD1Applied,
} from "./dba-apply-d1.ts";
export type {
  D1Verification,
  PostgresVerification,
  Verification,
} from "./dba-apply-postgres.ts";
export {
  applyProposal,
  judgeApplied,
  judgeDropped,
  judgeRetyped,
  judgeTuned,
  verifyApplied,
  verifyFailing,
} from "./dba-apply-postgres.ts";
export { observeD1Catalog } from "./dba-observe-d1.ts";
export { observeD1UnusedIndexes } from "./dba-observe-d1-unused.ts";
export type { D1Tier1Funnel, D1Tier1Stage } from "./dba-observe-d1-workload.ts";
export {
  D1_TIER1_STAGES,
  d1WorkloadCandidates,
  newD1Tier1Funnel,
  observeD1Workload,
} from "./dba-observe-d1-workload.ts";
export { observePostgresCatalog } from "./dba-observe-postgres.ts";
export {
  MIN_DEAD_ROWS,
  MIN_DEAD_SHARE,
  observeAutovacuumLag,
} from "./dba-observe-postgres-autovacuum.ts";
export {
  checkLabels,
  defaultLabel,
  ENUM_JUDGE,
  type EnumJudgement,
  judgeEnumRetype,
  MAX_TABLE_BYTES,
  MIN_AVG_WIDTH,
  observeClosedTextColumns,
} from "./dba-observe-postgres-retype.ts";
export type { IndexScanSnapshot } from "./dba-observe-postgres-unused.ts";
export { observeUnusedIndexes, snapshotIndexScans } from "./dba-observe-postgres-unused.ts";
export type {
  FingerprintWindow,
  StatementCounters,
  StatementSnapshot,
  Tier1Funnel,
} from "./dba-observe-postgres-workload.ts";
export {
  namesAppCode,
  newTier1Funnel,
  observePostgresWorkload,
  snapshotPostgresStatements,
  statementsRelation,
  statementWindow,
} from "./dba-observe-postgres-workload.ts";
export type {
  AutovacuumProposal,
  CreateIndexProposal,
  D1QueryEvidence,
  DropIndexProposal,
  Proposal,
  RetypeColumnProposal,
  TextedEvidence,
  WorkloadEvidence,
} from "./dba-proposal.ts";
export {
  autovacuumProposal,
  createD1IndexProposal,
  createIndexProposal,
  dropD1IndexProposal,
  dropIndexProposal,
  indexName,
  retypeColumnProposal,
} from "./dba-proposal.ts";
export type { DohResolverOptions } from "./doh-resolver.ts";
export { createDohResolver } from "./doh-resolver.ts";
export type { DnsResolver, EgressGuardResult } from "./egress-guard.ts";
export { guardEgressHost, guardEgressHostResolved } from "./egress-guard.ts";
export type {
  ClickhouseQueryFn,
  IntrospectedClickhouseColumn,
  IntrospectedClickhouseSchema,
  IntrospectedClickhouseTable,
} from "./introspect-clickhouse.ts";
export { introspectClickhouse } from "./introspect-clickhouse.ts";
export { introspectD1Schema } from "./introspect-d1.ts";
export type {
  IntrospectedColumn,
  IntrospectedForeignKey,
  IntrospectedSchema,
  IntrospectedTable,
} from "./introspect-postgres.ts";
export { introspectPostgres } from "./introspect-postgres.ts";
export type { PostgresAdapterOptions, PostgresQueryFn } from "./postgres.ts";
export { createPostgresAdapter } from "./postgres.ts";
export type { ByoPostgresConnection, ByoPostgresOptions } from "./postgres-byo.ts";
export { openByoPostgres } from "./postgres-byo.ts";
export type { SupabaseMgmtOptions } from "./postgres-supabase-mgmt.ts";
export { openSupabaseMgmtPostgres, SupabaseMgmtError } from "./postgres-supabase-mgmt.ts";
export { renderByoClickhouseSchema } from "./render-byo-clickhouse.ts";
export type { RenderedSchema } from "./render-byo-postgres.ts";
export { renderByoPostgresSchema } from "./render-byo-postgres.ts";
export { fingerprintSchema } from "./schema-fingerprint.ts";
export type {
  AddColumnOp,
  Agg,
  ClickHouseEngineMeta,
  ClickHousePlan,
  Column,
  ColumnType,
  DatabaseAdapter,
  Dimension,
  Engine,
  EngineMeta,
  EnginePlan,
  EngineResult,
  ForeignKey,
  Identifier,
  Metric,
  OnDelete,
  PostgresEngineMeta,
  PostgresPlan,
  QueryResult,
  Row,
  SampleRow,
  SchemaPlan,
  Table,
  WidenPlan,
} from "./types.ts";
// SchemaPlan family — typed-plan output of the db.create pipeline
// (`docs/features/hosted-db-create/FEATURE.md` SK-HDC-002). Canonical
// home is `./types.ts`; re-exported from the package root so
// consumers can `import { SchemaPlan } from "@nlqdb/db"` without
// the subpath. Both styles work; root is the recommended import.
export {
  AddColumnOpSchema,
  AggSchema,
  ALLOWED_ENGINES,
  ColumnSchema,
  ColumnTypeSchema,
  DimensionSchema,
  ForeignKeySchema,
  IdentifierSchema,
  isAllowedEngine,
  MetricSchema,
  OnDeleteSchema,
  SampleRowSchema,
  SchemaPlanSchema,
  TableSchema,
  WidenPlanSchema,
} from "./types.ts";
