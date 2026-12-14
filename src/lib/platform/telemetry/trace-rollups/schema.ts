// SHIELD: long-range telemetry — span rollups and the slim trace index.
//
// `otel_traces` is ORDER BY (ServiceName, SpanName, toDateTime(Timestamp)) and
// keeps 730 hours. A 30-day chart or count over it reads every span in the
// window, and anything that groups by a model or reads cost or tokens reads the
// SpanAttributes map — prompts, completions, tool arguments — for every one of
// them. This module defines what the platform keeps beside it, in each tenant's
// own database:
//
//   shield360_trace_rollup_1h   one row per hour and dimension tuple: counts,
//                               errors, duration sum/min/max and t-digest
//                               state, cost and tokens. Filled on insert by a
//                               materialized view; kept 400 days.
//   shield360_trace_rollup_1d   the same per UTC day, built from the hourly
//                               table by the background job for days that have
//                               ended; kept 400 days.
//   shield360_trace_index       one narrow row per span — Timestamp, TraceId,
//                               SpanId and the filter dimensions — ordered by
//                               (environment, Timestamp), so a list page picks
//                               its keys without touching otel_traces. Same TTL
//                               as otel_traces.
//   shield360_trace_rollup_state what each of them covers (coverage.ts).
//
// The dimensions are exactly what the Telemetry filters test
// (helpers/server/platform.ts getFilterWhereCondition), stored as the same
// values the filters compare, so a filter over them selects the same spans
// (plan.ts translates one into the other, and refuses what it cannot).
//
// Every statement is CREATE ... IF NOT EXISTS and metadata only. Nothing here
// reads existing spans: filling the past is the backfill job's (backfill.ts),
// one day partition at a time, in the background.

import { createHash } from "crypto";
import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { OTEL_TABLES, OTEL_TTL_HOURS } from "@/lib/platform/otlp/schema";

export const ROLLUP_HOURLY_TABLE = "shield360_trace_rollup_1h";
export const ROLLUP_DAILY_TABLE = "shield360_trace_rollup_1d";
export const TRACE_INDEX_TABLE = "shield360_trace_index";
export const ROLLUP_STATE_TABLE = "shield360_trace_rollup_state";

/** Views are named `<table>_mv_<hash of their definition>` (viewName). */
export const VIEW_PREFIX = { hourly: `${ROLLUP_HOURLY_TABLE}_mv`, index: `${TRACE_INDEX_TABLE}_mv` } as const;

/**
 * Scratch tables the backfill rebuilds a partition in: one per rebuild,
 * `<table>_stg_<epoch seconds>_<random>`, dropped after the swap, so a
 * statement left running by an earlier run can never write into the table a
 * later run swaps in.
 */
export const STAGING_INFIX = "_stg_";
export function stagingTable(table: string, startedAtSeconds: number, nonce: string): string {
	if (!/^[a-z0-9]{1,16}$/.test(nonce)) throw new Error("Invalid staging nonce");
	return `${table}${STAGING_INFIX}${Math.floor(startedAtSeconds)}_${nonce}`;
}
/** The time a staging table was made, from its name; null when it is not one. */
export function stagingStartedAt(name: string): number | null {
	const match = /_stg_(\d{9,11})_[a-z0-9]{1,16}$/.exec(name);
	return match ? Number(match[1]) : null;
}

/** Rollups outlive the raw spans: a year and a month of charts and counts. */
export const ROLLUP_TTL_DAYS = 400;
/** The index points at raw rows, so it lives exactly as long as they do. */
export const TRACE_INDEX_TTL_HOURS = OTEL_TTL_HOURS;

/** The state's targets: what the backfill fills and the planner reads. */
// SHIELD: release tracking — `release` is the small per-release hourly table
// (release-rollup.ts), a target of its own so the others' coverage is untouched.
export const ROLLUP_TARGETS = { hourly: "rollup_1h", daily: "rollup_1d", index: "index", release: "release_1h" } as const;
export type RollupTarget = (typeof ROLLUP_TARGETS)[keyof typeof ROLLUP_TARGETS];

/** Span statuses counted as errors (the exceptions list's filter). */
export const ERROR_STATUS_CODES = ["STATUS_CODE_ERROR", "Error", "ERROR"] as const;

/**
 * SHIELD: cost per end customer — the builder's customer a call was tagged
 * with (SDK setCustomer / customer context), on the span or its resource, as
 * ingest stored it; "" when untagged. The one definition: app cost
 * (spend/app-cost.ts CUSTOMER_SQL) and the rollup dimension use it, so the
 * two can never group differently.
 */
export const END_CUSTOMER_SQL = `coalesce(${["SpanAttributes['shield360.customer.tenant_id']", "ResourceAttributes['shield360.customer.tenant_id']"].map((p) => `nullIf(${p}, '')`).join(", ")}, '')`;

/** t-digest levels kept for duration percentiles. */
export const DURATION_QUANTILE_LEVELS = [0.5, 0.9, 0.95, 0.99] as const;
const LEVELS = DURATION_QUANTILE_LEVELS.join(", ");

/**
 * Each dimension: its column, its type and the expression over an otel_traces
 * row that fills it. The expressions are the filters' own, so `model = 'x'`
 * here selects the spans `SpanAttributes['gen_ai.request.model'] = 'x'` does.
 */
export const DIMENSIONS = [
	{ column: "ServiceName", expr: "ServiceName" },
	{ column: "SpanName", expr: "SpanName" },
	{ column: "StatusCode", expr: "StatusCode" },
	{ column: "operation", expr: "SpanAttributes['gen_ai.operation.name']" },
	{ column: "is_coding_agent", expr: `toUInt8(NOT (${EXCLUDE_CODING_AGENT_WHERE}))`, type: "UInt8" },
	{ column: "environment", expr: "ResourceAttributes['deployment.environment']" },
	{ column: "span_environment", expr: "SpanAttributes['gen_ai.environment']" },
	{ column: "model", expr: "SpanAttributes['gen_ai.request.model']" },
	{ column: "provider_name", expr: "SpanAttributes['gen_ai.provider.name']" },
	{ column: "provider_system", expr: "SpanAttributes['gen_ai.system']" },
	{ column: "db_system", expr: "SpanAttributes['db.system']" },
	{ column: "coding_agent_client", expr: "SpanAttributes['coding_agent.client']" },
	{ column: "resource_service_name", expr: "ResourceAttributes['service.name']" },
	{ column: "application_name", expr: "SpanAttributes['gen_ai.application_name']" },
	{ column: "has_cost", expr: "toUInt8(notEmpty(SpanAttributes['gen_ai.usage.cost']))", type: "UInt8" },
	// SHIELD: cost per end customer — the customer a span was tagged with, so
	// app cost by customer reads the rollups too. Last on purpose: an existing
	// table gains it with ADD COLUMN ... MODIFY ORDER BY, which may only append
	// new columns to the sorting key (install.ts ensureDimensionColumns).
	{ column: "customer", expr: END_CUSTOMER_SQL },
] as const;

export const DIMENSION_COLUMNS: readonly string[] = DIMENSIONS.map((d) => d.column);

function dimensionType(d: (typeof DIMENSIONS)[number]): string {
	return "type" in d ? d.type : "LowCardinality(String)";
}

const COST = "SpanAttributes['gen_ai.usage.cost']";
const TOTAL_TOKENS = "SpanAttributes['gen_ai.usage.total_tokens']";

/**
 * A float from an attribute, never NaN or infinite ("nan", "inf" and "1e999"
 * parse to those). Shared with the raw edges of a read (plan.ts), so both
 * sides sum the same values.
 */
export function finiteFloat(attribute: string): string {
	return `if(isFinite(toFloat64OrZero(${attribute})), toFloat64OrZero(${attribute}), 0)`;
}
/** Duration as UInt64 whatever the column's integer type. */
export const DURATION = "toUInt64(Duration)";

/** The measures, with how a raw span becomes each and how rows of them merge. */
export const MEASURES = [
	{ column: "span_count", type: "SimpleAggregateFunction(sum, UInt64)", fromSpans: "count()", merge: "sum(span_count)" },
	{
		column: "error_count",
		type: "SimpleAggregateFunction(sum, UInt64)",
		fromSpans: `countIf(StatusCode IN (${ERROR_STATUS_CODES.map((s) => `'${s}'`).join(", ")}))`,
		merge: "sum(error_count)",
	},
	{ column: "duration_sum", type: "SimpleAggregateFunction(sum, UInt64)", fromSpans: `sum(${DURATION})`, merge: "sum(duration_sum)" },
	{ column: "duration_min", type: "SimpleAggregateFunction(min, UInt64)", fromSpans: `min(${DURATION})`, merge: "min(duration_min)" },
	{ column: "duration_max", type: "SimpleAggregateFunction(max, UInt64)", fromSpans: `max(${DURATION})`, merge: "max(duration_max)" },
	{
		column: "duration_quantiles",
		type: `AggregateFunction(quantilesTDigest(${LEVELS}), UInt64)`,
		fromSpans: `quantilesTDigestState(${LEVELS})(${DURATION})`,
		merge: `quantilesTDigestMergeState(${LEVELS})(duration_quantiles)`,
	},
	{ column: "cost_sum", type: "SimpleAggregateFunction(sum, Float64)", fromSpans: `sum(${finiteFloat(COST)})`, merge: "sum(cost_sum)" },
	{ column: "cost_max", type: "SimpleAggregateFunction(max, Float64)", fromSpans: `max(${finiteFloat(COST)})`, merge: "max(cost_max)" },
	{ column: "tokens_total", type: "SimpleAggregateFunction(sum, Int64)", fromSpans: `sum(toInt64OrZero(${TOTAL_TOKENS}))`, merge: "sum(tokens_total)" },
	{ column: "tokens_total_f", type: "SimpleAggregateFunction(sum, Float64)", fromSpans: `sum(${finiteFloat(TOTAL_TOKENS)})`, merge: "sum(tokens_total_f)" },
	{
		column: "tokens_input",
		type: "SimpleAggregateFunction(sum, Int64)",
		fromSpans: "sum(toInt64OrZero(SpanAttributes['gen_ai.usage.input_tokens']))",
		merge: "sum(tokens_input)",
	},
	{
		column: "tokens_output",
		type: "SimpleAggregateFunction(sum, Int64)",
		fromSpans: "sum(toInt64OrZero(SpanAttributes['gen_ai.usage.output_tokens']))",
		merge: "sum(tokens_output)",
	},
] as const;

const DIMENSION_DDL = DIMENSIONS.map((d) => `    ${d.column} ${dimensionType(d)}`).join(",\n");
const MEASURE_DDL = MEASURES.map((m) => `    ${m.column} ${m.type}`).join(",\n");
const DIMENSION_KEY = DIMENSION_COLUMNS.join(", ");

function hourlyDdl(name: string): string {
	return `CREATE TABLE IF NOT EXISTS ${name} (
    hour DateTime('UTC'),
${DIMENSION_DDL},
${MEASURE_DDL}
) ENGINE = AggregatingMergeTree
PARTITION BY toDate(hour)
ORDER BY (hour, ${DIMENSION_KEY})
TTL hour + toIntervalDay(${ROLLUP_TTL_DAYS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;
}

function dailyDdl(name: string): string {
	return `CREATE TABLE IF NOT EXISTS ${name} (
    day Date,
${DIMENSION_DDL},
${MEASURE_DDL}
) ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (day, ${DIMENSION_KEY})
TTL day + toIntervalDay(${ROLLUP_TTL_DAYS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;
}

function indexDdl(name: string): string {
	return `CREATE TABLE IF NOT EXISTS ${name} (
    Timestamp DateTime64(9) CODEC(Delta, ZSTD(1)),
    TraceId String CODEC(ZSTD(1)),
    SpanId String CODEC(ZSTD(1)),
${DIMENSION_DDL},
    Duration UInt64 CODEC(ZSTD(1))
) ENGINE = MergeTree
PARTITION BY toDate(Timestamp, 'UTC')
ORDER BY (environment, Timestamp)
TTL toDateTime(Timestamp) + toIntervalHour(${TRACE_INDEX_TTL_HOURS})
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;
}

const STATE_DDL = `CREATE TABLE IF NOT EXISTS ${ROLLUP_STATE_TABLE} (
    target LowCardinality(String),
    kind LowCardinality(String),
    day Date,
    value DateTime('UTC'),
    updated_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (target, kind, day)`;

// toString() on the string dimensions: whatever type an exporter gives a
// column or map, the view's output is the table's type.
const DIMENSION_SELECT = DIMENSIONS.map((d) => `    ${"type" in d ? d.expr : `toString(${d.expr})`} AS ${d.column}`).join(",\n");

/**
 * Spans to hourly rows. The view runs it over every inserted block; the
 * backfill runs it over one day partition (`where`).
 */
export function hourlyFromSpansSelect(source: string, where = ""): string {
	return `SELECT
    toStartOfHour(Timestamp, 'UTC') AS hour,
${DIMENSION_SELECT},
${MEASURES.map((m) => `    ${m.fromSpans} AS ${m.column}`).join(",\n")}
FROM ${source}
${where ? `WHERE ${where}\n` : ""}GROUP BY hour, ${DIMENSION_KEY}`;
}

/** Hourly rows to daily rows, for days the backfill job has seen end. */
export function dailyFromHourlySelect(source: string, where: string): string {
	return `SELECT
    toDate(hour) AS day,
    ${DIMENSION_KEY},
${MEASURES.map((m) => `    ${m.merge} AS ${m.column}`).join(",\n")}
FROM ${source}
WHERE ${where}
GROUP BY day, ${DIMENSION_KEY}`;
}

/** Spans to index rows. */
export function indexFromSpansSelect(source: string, where = ""): string {
	return `SELECT
    Timestamp,
    TraceId,
    SpanId,
${DIMENSION_SELECT},
    ${DURATION} AS Duration
FROM ${source}${where ? `\nWHERE ${where}` : ""}`;
}

/** The view statements, each named by a hash of its definition. */
function viewDefinition(kind: "hourly" | "index"): { table: string; select: string } {
	return kind === "hourly"
		? { table: ROLLUP_HOURLY_TABLE, select: hourlyFromSpansSelect(OTEL_TABLES.traces) }
		: { table: TRACE_INDEX_TABLE, select: indexFromSpansSelect(OTEL_TABLES.traces) };
}

/**
 * The view's name: its prefix and the first 10 hex of a hash of what it
 * computes. Any change to a dimension, a measure or a frozen filter such as
 * EXCLUDE_CODING_AGENT_WHERE makes a new name, so install.ts sees the old
 * view as stale, replaces it and resets what that target is trusted to hold.
 */
export function viewName(kind: "hourly" | "index"): string {
	const { select } = viewDefinition(kind);
	const hash = createHash("sha256").update(select).digest("hex").slice(0, 10);
	return `${VIEW_PREFIX[kind]}_${hash}`;
}

export function createViewStatement(kind: "hourly" | "index"): string {
	const { table, select } = viewDefinition(kind);
	return `CREATE MATERIALIZED VIEW IF NOT EXISTS ${viewName(kind)}
TO ${table}
AS ${select}`;
}

/**
 * SHIELD: a table made before a dimension existed gains it here, in the same
 * place the DDL above puts it, so a rebuilt partition (backfill staging tables
 * use the DDL) still swaps in. Only trailing dimensions can be added: the
 * rollups' sorting key is (time, every dimension), and ClickHouse lets MODIFY
 * ORDER BY append only columns added in the same ALTER. Null when nothing is
 * missing; throws when a dimension other than a trailing one is missing (a
 * table this code did not make), so install leaves the old view in place.
 */
export function addDimensionColumnsStatement(table: string, existing: Iterable<string>, sortPrefix: "hour" | "day" | null): string | null {
	const have = new Set(existing);
	const firstMissing = DIMENSIONS.findIndex((d) => !have.has(d.column));
	if (firstMissing === -1) return null;
	const trailing = DIMENSIONS.slice(firstMissing);
	if (firstMissing === 0 || trailing.some((d) => have.has(d.column))) {
		const missing = trailing.filter((d) => !have.has(d.column)).map((d) => d.column);
		throw new Error(`${table} is missing dimension columns other than trailing ones: ${missing.join(", ")}`);
	}
	const adds = trailing.map((d, i) => `ADD COLUMN IF NOT EXISTS ${d.column} ${dimensionType(d)} AFTER ${DIMENSIONS[firstMissing + i - 1].column}`);
	const orderBy = sortPrefix ? [`MODIFY ORDER BY (${sortPrefix}, ${DIMENSION_KEY})`] : [];
	return `ALTER TABLE ${table} ${[...adds, ...orderBy].join(", ")}`;
}

/** The tables whose columns follow DIMENSIONS, and the time column that leads each sorting key over them. */
export const DIMENSION_TABLES: { table: string; sortPrefix: "hour" | "day" | null }[] = [
	{ table: ROLLUP_HOURLY_TABLE, sortPrefix: "hour" },
	{ table: ROLLUP_DAILY_TABLE, sortPrefix: "day" },
	// The index is ordered by (environment, Timestamp): its key does not change.
	{ table: TRACE_INDEX_TABLE, sortPrefix: null },
];

/** The tables (metadata only; nothing reads existing spans). */
export function traceRollupTableQueries(): string[] {
	return [STATE_DDL, hourlyDdl(ROLLUP_HOURLY_TABLE), dailyDdl(ROLLUP_DAILY_TABLE), indexDdl(TRACE_INDEX_TABLE)];
}

/**
 * When a view started filling a target: the next whole hour after now. Spans
 * timestamped from then on were all inserted after the view existed.
 */
export function liveMarker(target: RollupTarget): string {
	return `INSERT INTO ${ROLLUP_STATE_TABLE} (target, kind, day, value, updated_at)
SELECT '${target}', 'live', toDate(t), t, now64(3) FROM (SELECT toStartOfHour(now('UTC')) + INTERVAL 1 HOUR AS t)`;
}

/** Forget everything a target was trusted to hold (a new or dropped view, a restore). */
export function resetTargetStatements(targets: RollupTarget[]): string[] {
	const list = targets.map((t) => `'${t}'`).join(", ");
	return [`DELETE FROM ${ROLLUP_STATE_TABLE} WHERE target IN (${list})`];
}

/** The columns and types the views read, as the exporter creates otel_traces. */
export const CANONICAL_TRACE_COLUMNS: Record<string, string> = {
	Timestamp: "DateTime64(9)",
	TraceId: "String",
	SpanId: "String",
	SpanName: "LowCardinality(String)",
	ServiceName: "LowCardinality(String)",
	StatusCode: "LowCardinality(String)",
	Duration: "UInt64",
	SpanAttributes: "Map(LowCardinality(String), String)",
	ResourceAttributes: "Map(LowCardinality(String), String)",
};

/**
 * Why otel_traces cannot carry the views, from DESCRIBE TABLE rows; null when
 * every column they read has the canonical type.
 */
export function traceSchemaMismatch(rows: { name?: unknown; type?: unknown }[]): string | null {
	const types = new Map(rows.map((r) => [String(r.name ?? ""), String(r.type ?? "")]));
	const wrong: string[] = [];
	for (const [column, type] of Object.entries(CANONICAL_TRACE_COLUMNS)) {
		const actual = types.get(column);
		if (actual !== type) wrong.push(`${column} is ${actual ?? "missing"}, expected ${type}`);
	}
	return wrong.length ? wrong.join("; ") : null;
}
