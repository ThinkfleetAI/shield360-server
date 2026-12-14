import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";

// Where the AI code rework feature keeps its state. Four tables, all
// tenant-scoped like every other collector table.
//
//   provenance  one row per (agent edit, added line): which session wrote a
//               line with this fingerprint into this file. Hashes only.
//   rework      one row per (commit, file) where a later change touched
//               agent-written lines, with who made it and how sure we are
//               that it was a fix.
//   findings    cost patterns in added code, tagged with who wrote the line.
//   settings    the project's cost assumptions (hourly rate, minutes per
//               reworked line, window, minutes per written line), so a
//               report says what it was told.

export const AI_CODE_PROVENANCE_TABLE = "shield360_ai_code_provenance";
export const AI_CODE_REWORK_TABLE = "shield360_ai_code_rework";
export const AI_CODE_FINDINGS_TABLE = "shield360_ai_code_findings";
export const AI_CODE_SETTINGS_TABLE = "shield360_ai_code_settings";
export const AI_CODE_ATTESTATIONS_TABLE = "shield360_ai_code_attestations";

export const AI_CODE_PROVENANCE_DDL = `
	CREATE TABLE IF NOT EXISTS ${AI_CODE_PROVENANCE_TABLE} (
		${TENANT_COLUMN} LowCardinality(String),
		repo_key LowCardinality(String),
		file_path String,
		fingerprint String,
		session_id String,
		vendor LowCardinality(String),
		user_name String,
		decision LowCardinality(String),
		tool LowCardinality(String),
		language LowCardinality(String),
		model LowCardinality(String) DEFAULT '',
		permission_mode LowCardinality(String) DEFAULT '',
		written_at DateTime64(3),
		trace_id String,
		span_id String,
		ingested_at DateTime DEFAULT now()
	) ENGINE = ReplacingMergeTree(ingested_at)
	PARTITION BY toYYYYMM(written_at)
	ORDER BY (${TENANT_COLUMN}, repo_key, fingerprint, file_path, session_id)
	TTL toDateTime(written_at) + INTERVAL 365 DAY DELETE`;

export const AI_CODE_REWORK_DDL = `
	CREATE TABLE IF NOT EXISTS ${AI_CODE_REWORK_TABLE} (
		${TENANT_COLUMN} LowCardinality(String),
		repo_key LowCardinality(String),
		commit_sha String,
		file_path String,
		committed_at DateTime64(3),
		author_kind LowCardinality(String),
		author_login String,
		author_email String,
		tier LowCardinality(String),
		signal LowCardinality(String),
		commit_title String,
		commit_url String,
		ai_lines_changed UInt32,
		human_lines_added UInt32,
		agent_lines_added UInt32,
		session_ids Array(String),
		vendors Array(String),
		ai_authors Array(String),
		ai_models Array(String) DEFAULT [],
		ai_permission_modes Array(String) DEFAULT [],
		first_ai_written_at DateTime64(3),
		hours_since_ai_write Float32,
		edit_trace_id String,
		edit_span_id String,
		measured_minutes Float32 DEFAULT 0,
		measured_user String DEFAULT '',
		ingested_at DateTime DEFAULT now()
	) ENGINE = ReplacingMergeTree(ingested_at)
	PARTITION BY toYYYYMM(committed_at)
	ORDER BY (${TENANT_COLUMN}, repo_key, commit_sha, file_path)
	TTL toDateTime(committed_at) + INTERVAL 365 DAY DELETE`;

export const AI_CODE_FINDINGS_DDL = `
	CREATE TABLE IF NOT EXISTS ${AI_CODE_FINDINGS_TABLE} (
		${TENANT_COLUMN} LowCardinality(String),
		repo_key LowCardinality(String),
		commit_sha String,
		file_path String,
		line UInt32,
		rule_id LowCardinality(String),
		cost_driver LowCardinality(String),
		severity LowCardinality(String),
		title String,
		author_kind LowCardinality(String),
		session_id String,
		edit_trace_id String,
		edit_span_id String,
		excerpt String,
		committed_at DateTime64(3),
		ingested_at DateTime DEFAULT now()
	) ENGINE = ReplacingMergeTree(ingested_at)
	PARTITION BY toYYYYMM(committed_at)
	ORDER BY (${TENANT_COLUMN}, repo_key, file_path, rule_id, line, commit_sha)
	TTL toDateTime(committed_at) + INTERVAL 365 DAY DELETE`;

export const AI_CODE_SETTINGS_DDL = `
	CREATE TABLE IF NOT EXISTS ${AI_CODE_SETTINGS_TABLE} (
		${TENANT_COLUMN} LowCardinality(String),
		project_id String,
		hourly_rate Float64,
		minutes_per_line Float32,
		window_days UInt16,
		pr_checks UInt8 DEFAULT 0,
		minutes_per_written_line Nullable(Float32),
		updated_at DateTime DEFAULT now()
	) ENGINE = ReplacingMergeTree(updated_at)
	ORDER BY (${TENANT_COLUMN}, project_id)`;

export const AI_CODE_ATTESTATIONS_DDL = `
	CREATE TABLE IF NOT EXISTS ${AI_CODE_ATTESTATIONS_TABLE} (
		${TENANT_COLUMN} LowCardinality(String),
		repo_key LowCardinality(String),
		commit_sha String,
		committed_at DateTime64(3),
		key_id LowCardinality(String),
		payload String,
		signature String,
		added_lines UInt32,
		agent_lines UInt32,
		sessions UInt32,
		created_at DateTime DEFAULT now()
	) ENGINE = ReplacingMergeTree(created_at)
	PARTITION BY toYYYYMM(committed_at)
	ORDER BY (${TENANT_COLUMN}, repo_key, commit_sha)
	TTL toDateTime(committed_at) + INTERVAL 1095 DAY DELETE`;

export const AI_CODE_TABLE_QUERIES = [
	AI_CODE_PROVENANCE_DDL,
	AI_CODE_REWORK_DDL,
	AI_CODE_FINDINGS_DDL,
	AI_CODE_SETTINGS_DDL,
];
