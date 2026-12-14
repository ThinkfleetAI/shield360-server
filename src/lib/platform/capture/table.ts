import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";

// SHIELD: content capture — where captured request and response contents are
// kept: their own ClickHouse table, apart from otel_traces and every
// collector table. Nothing that reads telemetry generically (the trace
// explorer, search, Rex's SQL, exports, the SIEM, alerts) reads this table;
// only the security event replay does, through lib/platform/capture/read.ts.
// Credentials are never in it: only `[kind:fp_xxxxxxxx]` tokens and, where
// the organization keeps credentials, references to the credential store.
//
// Rows expire with the trace period of their environment (expires_at,
// stamped at ingest), never later than MAX_CAPTURE_CONTENT_DAYS.

export const EDGE_CAPTURES_TABLE = "shield360_edge_captures";

/** Captured contents are never kept longer than this, whatever the trace period. */
export const MAX_CAPTURE_CONTENT_DAYS = 400;

/** Columns that hold contents: never exported, whatever an export reads (offboarding/tables.ts). */
export const EDGE_CAPTURE_CONTENT_COLUMNS = ["path", "request_headers", "request_body", "response_headers", "response_body", "credential_refs"] as const;

export const CREATE_EDGE_CAPTURES_TABLE = `
	CREATE TABLE IF NOT EXISTS ${EDGE_CAPTURES_TABLE} (
		${TENANT_COLUMN} LowCardinality(String),
		collector_id String,
		occurred_at DateTime64(3),
		request_id String,
		trace_id String,
		span_id String,
		route LowCardinality(String),
		flagged UInt8,
		rules String,
		method LowCardinality(String),
		path String,
		status UInt16,
		request_headers String,
		request_body String,
		request_content_type String,
		request_size UInt64,
		request_truncated UInt8,
		request_omitted LowCardinality(String),
		response_headers String,
		response_body String,
		response_content_type String,
		response_size UInt64,
		response_truncated UInt8,
		response_omitted LowCardinality(String),
		credential_refs String,
		expires_at DateTime,
		ingested_at DateTime DEFAULT now()
	) ENGINE = MergeTree
	PARTITION BY toYYYYMM(occurred_at)
	ORDER BY (${TENANT_COLUMN}, occurred_at, request_id)
	TTL if(expires_at > toDateTime(occurred_at), expires_at, toDateTime(occurred_at) + INTERVAL 30 DAY) DELETE`;
