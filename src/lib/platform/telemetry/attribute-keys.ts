import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { siblingTableFor } from "./table-ref";

// SHIELD: which attribute keys telemetry carries, kept as it arrives.
//
// Filter pickers and the dashboard query builder need the set of span,
// resource and log attribute keys. Reading it from otel_traces means
// mapKeys() over every row in the window, which grows with the data. This
// table is filled by materialized views on insert, one row per key, scope and
// service, with a count and the first and last time it was seen — a few
// thousand rows however large the span table gets. The migration backfills
// the last thirty days so the picker is not empty on the first day.

export const ATTRIBUTE_KEYS_TABLE = "shield360_attribute_keys";

export type AttributeKeySignal = "traces" | "logs";
export type AttributeKeyScope = "span" | "resource" | "log";

type View = {
	name: string;
	signal: AttributeKeySignal;
	scope: AttributeKeyScope;
	source: string;
	column: string;
	timestamp: string;
};

const VIEWS: View[] = [
	{ name: `${ATTRIBUTE_KEYS_TABLE}_traces_span_mv`, signal: "traces", scope: "span", source: OTEL_TABLES.traces, column: "SpanAttributes", timestamp: "Timestamp" },
	{ name: `${ATTRIBUTE_KEYS_TABLE}_traces_resource_mv`, signal: "traces", scope: "resource", source: OTEL_TABLES.traces, column: "ResourceAttributes", timestamp: "Timestamp" },
	{ name: `${ATTRIBUTE_KEYS_TABLE}_logs_log_mv`, signal: "logs", scope: "log", source: OTEL_TABLES.logs, column: "LogAttributes", timestamp: "Timestamp" },
	{ name: `${ATTRIBUTE_KEYS_TABLE}_logs_resource_mv`, signal: "logs", scope: "resource", source: OTEL_TABLES.logs, column: "ResourceAttributes", timestamp: "Timestamp" },
];

/** How far back the migration fills the table from existing rows. */
export const BACKFILL_DAYS = 30;

function selectKeys(view: View, where: string): string {
	return `
SELECT
    '${view.signal}' AS signal,
    '${view.scope}' AS scope,
    key,
    ServiceName AS service_name,
    count() AS seen_count,
    min(toDateTime(${view.timestamp})) AS first_seen,
    max(toDateTime(${view.timestamp})) AS last_seen
FROM ${view.source}
ARRAY JOIN mapKeys(${view.column}) AS key
${where}
GROUP BY key, ServiceName`;
}

/** The DDL: the table, one materialized view per source column, and the backfill. */
export function attributeKeysQueries(): string[] {
	const table = `
CREATE TABLE IF NOT EXISTS ${ATTRIBUTE_KEYS_TABLE} (
    signal LowCardinality(String),
    scope LowCardinality(String),
    key String,
    service_name LowCardinality(String),
    seen_count SimpleAggregateFunction(sum, UInt64),
    first_seen SimpleAggregateFunction(min, DateTime),
    last_seen SimpleAggregateFunction(max, DateTime)
) ENGINE = AggregatingMergeTree
ORDER BY (signal, scope, key, service_name)
SETTINGS index_granularity = 8192`;

	const views = VIEWS.map(
		(view) => `
CREATE MATERIALIZED VIEW IF NOT EXISTS ${view.name}
TO ${ATTRIBUTE_KEYS_TABLE}
AS ${selectKeys(view, "")}`
	);

	const backfills = VIEWS.map(
		(view) =>
			`INSERT INTO ${ATTRIBUTE_KEYS_TABLE} ${selectKeys(
				view,
				`WHERE ${view.timestamp} >= now() - INTERVAL ${BACKFILL_DAYS} DAY`
			)}`
	);

	return [table, ...views, ...backfills];
}

function escape(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/**
 * The keys table beside a traces table: `db.otel_traces` becomes
 * `db.shield360_attribute_keys`, and a bare name stays bare.
 */
export function attributeKeysTableFor(tracesTable: string): string {
	return siblingTableFor(tracesTable, ATTRIBUTE_KEYS_TABLE);
}

/**
 * Keys of one scope, most seen first. `services` narrows to those services;
 * `since` keeps keys seen at or after that time, so a picker for a recent
 * window does not offer keys nothing has sent in months.
 */
export function attributeKeysQuery(options: {
	table: string;
	signal: AttributeKeySignal;
	scope: AttributeKeyScope;
	services?: string[];
	since?: string;
	limit?: number;
}): string {
	const services = (options.services || []).filter(Boolean);
	const serviceWhere = services.length
		? `AND service_name IN (${services.map((s) => `'${escape(s)}'`).join(", ")})`
		: "";
	const sinceHaving = options.since
		? `HAVING max(last_seen) >= parseDateTimeBestEffort('${escape(options.since)}')`
		: "";
	const limit = Math.min(Math.max(Number(options.limit) || 500, 1), 5000);
	return `
SELECT key, sum(seen_count) AS seen_count
FROM ${options.table}
WHERE signal = '${options.signal}' AND scope = '${options.scope}' ${serviceWhere}
GROUP BY key
${sinceHaving}
ORDER BY seen_count DESC, key ASC
LIMIT ${limit}`;
}
