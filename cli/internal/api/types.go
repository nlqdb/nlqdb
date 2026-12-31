// Wire types mirror @nlqdb/sdk shape-for-shape (GLOBAL-001). A new
// field lands here in the same PR as the SDK addition (GLOBAL-003).
package api

import (
	"encoding/json"
	"strconv"
)

type AskRequest struct {
	Goal    string `json:"goal"`
	DBID    string `json:"dbId,omitempty"`
	Engine  string `json:"engine,omitempty"`
	Confirm bool   `json:"confirm,omitempty"`
	// SK-ASK-032 — resolve a create/query clarify by forcing the query route
	// against the pinned DB, so the confirmation can't loop back onto the same
	// clarify. Only honoured alongside a pinned DBID.
	ForceQuery bool `json:"forceQuery,omitempty"`
	// SK-PREMIUM-014 — goal-first preset (auto|fast|best); the server
	// validates (invalid_model) and errors model_unavailable when "best"
	// has no frontier lane to honour it.
	Model string `json:"model,omitempty"`
}

type Trace struct {
	SQL        string  `json:"sql"`
	PlanID     string  `json:"plan_id"`
	Confidence float64 `json:"confidence"`
	Model      string  `json:"model"`
	CacheHit   bool    `json:"cache_hit"`
}

type SelectedDB struct {
	ID         string  `json:"id"`
	Slug       string  `json:"slug"`
	Confidence float64 `json:"confidence"`
	Reason     string  `json:"reason"`
}

type AskDiff struct {
	Verb         string `json:"verb"`
	Table        string `json:"table"`
	AffectedRows int    `json:"affectedRows"`
	Summary      string `json:"summary"`
}

// ClarifyOption is one re-sendable interpretation on a SK-ASK-026
// `destructive_ambiguous` clarify (the "clear db" family). Re-run
// `nlq ask "<Goal>"` (dropping `--db` when ForceNoPin) to take it.
type ClarifyOption struct {
	Label      string `json:"label"`
	Goal       string `json:"goal"`
	ForceNoPin bool   `json:"forceNoPin,omitempty"`
}

// AskResponse is the union of the TS SDK's AskOk + AskCreateResult.
// Callers narrow on `Kind == "create"` vs `Status == "ok"`.
type AskResponse struct {
	Status      string                       `json:"status"`
	Kind        string                       `json:"kind"`
	Rows        []map[string]any             `json:"rows"`
	RowCount    int                          `json:"rowCount"`
	Summary     string                       `json:"summary,omitempty"`
	Trace       *Trace                       `json:"trace"`
	SelectedDB  *SelectedDB                  `json:"selected_db,omitempty"`
	Diff        *AskDiff                     `json:"diff,omitempty"`
	Confirm     bool                         `json:"requires_confirm,omitempty"`
	DB          string                       `json:"db,omitempty"`
	DisplayName string                       `json:"displayName,omitempty"`
	SchemaName  string                       `json:"schemaName,omitempty"`
	Engine      string                       `json:"engine,omitempty"`
	PKLive      *string                      `json:"pkLive,omitempty"`
	Plan        json.RawMessage              `json:"plan,omitempty"`
	SampleRows  []map[string]json.RawMessage `json:"sampleRows,omitempty"`
}

// RunRequest mirrors @nlqdb/sdk's `RunSqlRequest` (`SK-SDK-009`).
type RunRequest struct {
	DB  string `json:"db"`
	SQL string `json:"sql"`
	// Params binds `$1…$n` out of band (SK-SDK-015); omitted when empty.
	Params []any `json:"params,omitempty"`
}

// RunResponse mirrors the SDK's `RunSqlResult`; `Trace` is always present (`SK-TRUST-002`).
type RunResponse struct {
	Status   string           `json:"status"`
	Rows     []map[string]any `json:"rows"`
	RowCount int              `json:"rowCount"`
	Trace    *Trace           `json:"trace"`
}

// RememberRequest mirrors @nlqdb/sdk's `RememberRequest` (E-02,
// SK-PIVOT-008). The scope fields ride top-level (camelCase, matching
// `validateRememberInput`); the per-kind shape rides nested `payload`.
// Built by `nlq remember`; the server composes the parameterised INSERT.
type RememberRequest struct {
	DB         string         `json:"db"`
	Kind       string         `json:"kind"`
	Payload    map[string]any `json:"payload"`
	EndUserID  string         `json:"endUserId,omitempty"`
	ThreadID   string         `json:"threadId,omitempty"`
	TTLSeconds int            `json:"ttlSeconds,omitempty"`
}

// RememberResult mirrors the SDK's `RememberResult` — the materialised
// row's identity. `ID` is `string | number` on the wire (a bigint
// identity for facts/episodes or an upserted entity id), so it rides as
// raw JSON: decoding a bare number into `any` yields a float64 that `%v`
// would print in scientific notation for large bigints. `ExpiresAt` is
// present only when the fact carried a TTL.
type RememberResult struct {
	Status         string          `json:"status"`
	ID             json.RawMessage `json:"id"`
	Kind           string          `json:"kind"`
	MaterialisedAt string          `json:"materialised_at"`
	ExpiresAt      string          `json:"expires_at,omitempty"`
}

// IDString renders the id for human output: a numeric id verbatim (no
// float rounding), a string id with its JSON quotes stripped.
func (r *RememberResult) IDString() string {
	s := string(r.ID)
	if unquoted, err := strconv.Unquote(s); err == nil {
		return unquoted
	}
	return s
}

// InsertRequest mirrors @nlqdb/sdk's `InsertRequest` (SK-SCHEMA-012).
type InsertRequest struct {
	DB    string           `json:"db"`
	Table string           `json:"table"`
	Rows  []map[string]any `json:"rows"`
	Key   []string         `json:"key,omitempty"`
}

// InsertResult mirrors the SDK's `InsertResult`: the rows as stored
// (`RETURNING *`); `Widen` is present only when the insert created a table or column.
type InsertResult struct {
	Status   string           `json:"status"`
	Rows     []map[string]any `json:"rows"`
	RowCount int              `json:"rowCount"`
	Table    string           `json:"table"`
	Widen    *TraceWiden      `json:"widen,omitempty"`
	Index    string           `json:"index,omitempty"`
	// Failed lists rows refused alone — a value that won't cast, or a
	// duplicate of a unique value; every other row landed.
	Failed []FailedRow `json:"failed,omitempty"`
}

// FailedRow names one refused row: its position in the request, the field,
// and why — "invalid_value" (with the column type it won't cast to) or
// "duplicate" (it repeats a unique value already stored or in the batch).
type FailedRow struct {
	Index  int    `json:"index"`
	Field  string `json:"field"`
	Reason string `json:"reason"`
	Type   string `json:"type,omitempty"`
}

// TraceWiden mirrors the SDK's `TraceWiden` — the DDL a write ran to widen the schema.
type TraceWiden struct {
	Tables          []string `json:"tables"`
	DDL             []string `json:"ddl"`
	SchemaRewritten bool     `json:"schema_rewritten"`
}

// ConnectRequest mirrors the SDK's connect shape for POST /v1/db/connect:
// `ConnectionURL` for ClickHouse / Postgres, the three D1 fields for a D1.
// `ConnectionURL` and `Token` are credentials — they ride the request body
// and are never persisted by the CLI (sent and discarded; see cmd/db.go).
type ConnectRequest struct {
	Engine        string `json:"engine"`
	ConnectionURL string `json:"connection_url,omitempty"`
	AccountID     string `json:"account_id,omitempty"`
	DatabaseID    string `json:"database_id,omitempty"`
	Token         string `json:"token,omitempty"`
	Name          string `json:"name,omitempty"`
}

// ConnectResponse mirrors the 201 body of POST /v1/db/connect. None of these
// fields echo the connection URL back — the server never returns it.
type ConnectResponse struct {
	DBID          string  `json:"dbId"`
	Name          string  `json:"name"`
	Engine        string  `json:"engine"`
	SchemaPreview string  `json:"schemaPreview"`
	PKLive        *string `json:"pkLive,omitempty"`
	// Postgres and D1: the first proposals, already in the ledger (GLOBAL-043).
	Proposals []Proposal `json:"proposals,omitempty"`
}

// Proposal mirrors the SDK's Proposal: an index the DBA would build, the
// statement that undoes it, and why. `ID` is the id `nlq apply` takes.
type Proposal struct {
	ID      int64    `json:"id"`
	Kind    string   `json:"kind"`
	Tier    int      `json:"tier"`
	Table   string   `json:"table"`
	Columns []string `json:"columns"`
	DDL     string   `json:"ddl"`
	Inverse string   `json:"inverse"`
	Reason  string   `json:"reason"`
}

// DbaChange mirrors the SDK's DbaChange — one row of GET
// /v1/databases/:id/changes.
type DbaChange struct {
	ID           int64         `json:"id"`
	Origin       string        `json:"origin"`
	Status       string        `json:"status"`
	Verification *Verification `json:"verification,omitempty"`
	Kind         string        `json:"kind"`
	Table        string        `json:"table"`
	DDL          string        `json:"ddl"`
	Inverse      string        `json:"inverse"`
	Reason       *string       `json:"reason"`
	CreatedAt    int64         `json:"createdAt"`
}

// Verification mirrors @nlqdb/db's Verification: verify's verdict on an
// applied proposal. A Postgres verdict carries the p95 pair, a D1 one (no
// percentile) the mean-time and rows-read pairs; none when "unmeasured".
type Verification struct {
	Verdict     string   `json:"verdict"`
	Fingerprint string   `json:"fingerprint,omitempty"`
	BeforeP95Ms *float64 `json:"beforeP95Ms,omitempty"`
	AfterP95Ms  *float64 `json:"afterP95Ms,omitempty"`
	// A retype restored because a statement ran under half its expected calls (they fail).
	ExpectedCalls  *float64 `json:"expectedCalls,omitempty"`
	AfterCalls     *float64 `json:"afterCalls,omitempty"`
	Query          string   `json:"query,omitempty"`
	BeforeMeanMs   *float64 `json:"beforeMeanMs,omitempty"`
	AfterMeanMs    *float64 `json:"afterMeanMs,omitempty"`
	BeforeRowsRead *float64 `json:"beforeRowsRead,omitempty"`
	AfterRowsRead  *float64 `json:"afterRowsRead,omitempty"`
	// A D1 drop judged on a write: the rows written per run it saved.
	BeforeRowsWritten *float64 `json:"beforeRowsWritten,omitempty"`
	AfterRowsWritten  *float64 `json:"afterRowsWritten,omitempty"`
	Reason            string   `json:"reason,omitempty"`
}

// DecideResult mirrors the SDK's DecideProposalResult (POST
// /v1/proposals/:id/apply|reject).
type DecideResult struct {
	Proposal struct {
		ID           int64   `json:"id"`
		DBID         string  `json:"dbId"`
		Status       string  `json:"status"`
		DecidedBy    string  `json:"decidedBy"`
		DecidedAt    int64   `json:"decidedAt"`
		RejectReason *string `json:"rejectReason"`
	} `json:"proposal"`
	Replayed bool `json:"replayed"`
}

type DatabaseSummary struct {
	ID            string  `json:"id"`
	Slug          string  `json:"slug"`
	DisplayName   string  `json:"displayName"`
	Name          string  `json:"name,omitempty"`
	SchemaName    string  `json:"schemaName,omitempty"`
	Engine        string  `json:"engine"`
	PKLive        *string `json:"pkLive,omitempty"`
	LastQueriedAt *int64  `json:"lastQueriedAt,omitempty"`
	CreatedAt     int64   `json:"createdAt"`
}

type DatabasesResponse struct {
	Databases []DatabaseSummary `json:"databases"`
}

// KeyRecord mirrors @nlqdb/sdk's KeyRecord shape (SK-APIKEYS-010).
// Plaintext is never present — `Last4` is the only display field.
// Per-type claim columns are pointers so an absent value round-trips
// as JSON `null`, distinct from an empty string.
type KeyRecord struct {
	ID         string  `json:"id"`
	KeyType    string  `json:"keyType"`
	Last4      string  `json:"last4"`
	Name       *string `json:"name"`
	DBID       *string `json:"dbId"`
	MCPHost    *string `json:"mcpHost"`
	DeviceID   *string `json:"deviceId"`
	LastUsedAt *int64  `json:"lastUsedAt"`
	CreatedAt  int64   `json:"createdAt"`
	RevokedAt  *int64  `json:"revokedAt"`
}

type KeysResponse struct {
	Keys []KeyRecord `json:"keys"`
}

// RevokeKeyResult mirrors the SDK's `RevokeKeyResult`. `AlreadyRevoked`
// is true when the call was a no-op replay on an already-revoked key
// (SK-APIKEYS-011 — idempotent re-DELETE).
type RevokeKeyResult struct {
	OK             bool `json:"ok"`
	AlreadyRevoked bool `json:"alreadyRevoked"`
}

// GrantRecord mirrors the `GET /v1/grants` row (SK-EKP-008, EK-06). Both
// sides of the marketplace in one list: grants the tenant sold
// (`Role == "owner"`) and grants it holds (`Role == "grantee"`). `DBID` is
// the granted knowledge DB; `PriceModel` is an opaque private-surface tag
// (SK-EKP-002/003) — the CLI passes it through in `--json` but never renders
// it in human output. `RevokedAt` is a pointer so an active grant's JSON
// `null` round-trips distinct from a zero timestamp (mirrors KeyRecord).
type GrantRecord struct {
	ID              string   `json:"id"`
	Role            string   `json:"role"`
	DBID            string   `json:"dbId"`
	OwnerTenantID   string   `json:"ownerTenantId"`
	GranteeTenantID string   `json:"granteeTenantId"`
	Scope           []string `json:"scope"`
	PriceModel      string   `json:"priceModel,omitempty"`
	Status          string   `json:"status"`
	CreatedAt       int64    `json:"createdAt"`
	RevokedAt       *int64   `json:"revokedAt"`
}

type GrantsResponse struct {
	Grants []GrantRecord `json:"grants"`
}

// RevokeGrantResult mirrors the SDK's `RevokeGrantResult`. `AlreadyRevoked`
// is true when the call was a no-op replay on an already-revoked grant
// (SK-EKP-008 — idempotent re-DELETE).
type RevokeGrantResult struct {
	OK             bool `json:"ok"`
	AlreadyRevoked bool `json:"alreadyRevoked"`
}
