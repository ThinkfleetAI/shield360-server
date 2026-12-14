import { attributeEqualsSql } from "@/lib/clickhouse-attribute";
import {
	MetricParams,
	OTEL_LOGS_TABLE_NAME,
	OTEL_TRACES_TABLE_NAME,
	OTEL_METRICS_EXPONENTIAL_HISTOGRAM_TABLE_NAME,
	OTEL_METRICS_GAUGE_TABLE_NAME,
	OTEL_METRICS_HISTOGRAM_TABLE_NAME,
	OTEL_METRICS_SUMMARY_TABLE_NAME,
	OTEL_METRICS_SUM_TABLE_NAME,
	dataCollector,
} from "./common";
import { metricZone } from "@/lib/timezone";
import {
	dateTruncGroupingLogic,
	getFilterWhereCondition,
} from "@/helpers/server/platform";
import { CustomFilterAttributeType } from "@/types/store/filter";
import { sanitizeOrderByDirection, sqlInt } from "@/lib/clickhouse-escape";
import { isLogSource, LOG_SOURCE_SQL, MAX_LOG_SEARCH_LENGTH } from "@/lib/platform/logs/filters";
import { LOG_LEVEL_SQL } from "@/lib/platform/logs/severity";
import { LOG_POSITION_SELECT, logCursorWhere, logOrderBy, withStreamCursor } from "@/lib/platform/logs/stream";
// SHIELD: shared filter bar — its clauses, as bound predicates.
import { compileFilterClauses } from "@/lib/platform/filter-query/sql";

type FilterTable = "logs" | "metrics";
type SummarySignal = "traces" | "exceptions" | "logs" | "metrics";

const METRIC_TABLES = [
	{ table: OTEL_METRICS_GAUGE_TABLE_NAME, type: "gauge", valueExpr: "Value", countExpr: "1" },
	{ table: OTEL_METRICS_SUM_TABLE_NAME, type: "sum", valueExpr: "Value", countExpr: "1" },
	{ table: OTEL_METRICS_HISTOGRAM_TABLE_NAME, type: "histogram", valueExpr: "Sum", countExpr: "Count" },
	{ table: OTEL_METRICS_SUMMARY_TABLE_NAME, type: "summary", valueExpr: "Sum", countExpr: "Count" },
	{
		table: OTEL_METRICS_EXPONENTIAL_HISTOGRAM_TABLE_NAME,
		type: "exponential_histogram",
		valueExpr: "Sum",
		countExpr: "Count",
	},
];

const LOG_FIELD_GROUP_BY = new Set([
	"Timestamp",
	"TraceId",
	"SpanId",
	"SeverityText",
	"SeverityNumber",
	"ServiceName",
	"Body",
	"ScopeName",
	"ScopeVersion",
]);

const METRIC_FIELD_GROUP_BY = new Set([
	"ServiceName",
	"MetricName",
	"MetricDescription",
	"MetricUnit",
	"ScopeName",
	"ScopeVersion",
	"TimeUnix",
]);

function escapeClickHouseString(value: string) {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export function getSummaryBucket(params: MetricParams) {
	const start = new Date(params.timeLimit.start as Date | string);
	const end = new Date(params.timeLimit.end as Date | string);
	const days = Math.max(1, (end.getTime() - start.getTime()) / 86400000);

	if (days <= 2) return "hour";
	if (days <= 45) return "day";
	if (days <= 370) return "week";
	return "month";
}

export function bucketLabelFormat(bucket: string) {
	if (bucket === "hour") return "%m/%d %H:00";
	if (bucket === "month") return "%Y/%m";
	return "%Y/%m/%d";
}

function inList(values: string[]) {
	return values.map((value) => `'${escapeClickHouseString(value)}'`).join(", ");
}

function customFilterExpression(
	table: FilterTable,
	attributeType: CustomFilterAttributeType,
	key: string,
	value: string
) {
	const safeValue = escapeClickHouseString(value);
	const safeKey = escapeClickHouseString(key);
	const safeField = key.replace(/[^A-Za-z0-9_.]/g, "");

	// SHIELD: unified explore — the key check first (mapContains), so the bloom filter on mapKeys skips granules.
	if (attributeType === "ResourceAttributes" || attributeType === "ScopeAttributes" || (attributeType === "LogAttributes" && table === "logs") || (attributeType === "Attributes" && table === "metrics")) {
		return attributeEqualsSql(attributeType, `'${safeKey}'`, `'${safeValue}'`, !value);
	}
	if (attributeType === "Field" && safeField) {
		const allowed = table === "logs" ? LOG_FIELD_GROUP_BY : METRIC_FIELD_GROUP_BY;
		if (allowed.has(safeField)) return `${safeField} = '${safeValue}'`;
	}
	return "";
}

// SHIELD: application logs — a trace or span id is hex; anything else is not one.
const OTEL_ID = /^[0-9a-fA-F]{1,64}$/;

/** SHIELD: application logs — the most text one body search sends to ClickHouse. */
const MAX_LOG_SEARCH = MAX_LOG_SEARCH_LENGTH;

/**
 * SHIELD: `bound` collects the query's bound parameters ({name:Type}). The
 * log body search is only ever one of them, never text in the query; a
 * caller that passes no `bound` gets no search.
 */
function buildWhere(params: MetricParams, table: FilterTable, bound?: Record<string, unknown>) {
	const where: string[] = [];
	const timeColumn = table === "logs" ? "Timestamp" : "TimeUnix";
	const { start, end } = params.timeLimit || {};
	if (start && end) {
		where.push(
			`${timeColumn} >= parseDateTimeBestEffort('${escapeClickHouseString(String(start))}') AND ${timeColumn} <= parseDateTimeBestEffort('${escapeClickHouseString(String(end))}')`
		);
	}

	const selected = params.selectedConfig || {};
	const serviceNames = Array.from(
		new Set([
			...(selected.services || []),
			...(selected.serviceNames || []),
			...(selected.applicationNames || []),
		].map(String).filter(Boolean))
	);
	if (serviceNames.length) {
		where.push(`ServiceName IN (${inList(serviceNames)})`);
	}
	const environments = (selected.environments || [])
		.map(String)
		.filter(Boolean);
	// Synthetic Shield360 "default" means unspecified — don't hard-filter.
	if (
		environments.length &&
		!(environments.length === 1 && environments[0] === "default")
	) {
		where.push(
			`ResourceAttributes['deployment.environment'] IN (${inList(environments)})`
		);
	}
	// SHIELD: system logs — by source; only the known sources, and a list of
	// none matches nothing rather than everything.
	if (table === "logs" && selected.logSources?.length) {
		const sources = (selected.logSources as unknown[]).filter(isLogSource);
		where.push(sources.length ? `${LOG_SOURCE_SQL} IN (${inList(sources)})` : "0 = 1");
	}
	if (table === "logs" && selected.severities?.length) {
		const severities = selected.severities.map((severity: string) => severity.toLowerCase());
		where.push(`lower(SeverityText) IN (${inList(severities)})`);
	}
	if (table === "metrics") {
		if (selected.metricNames?.length) {
			where.push(`MetricName IN (${inList(selected.metricNames)})`);
		}
	}
	if (selected.customFilters?.length) {
		selected.customFilters.forEach(
			({
				attributeType,
				key,
				value,
			}: {
				attributeType: CustomFilterAttributeType;
				key: string;
				value: string;
			}) => {
				if (!key || !value) return;
				const expr = customFilterExpression(table, attributeType, key, value);
				if (expr) where.push(expr);
			}
		);
	}

	if (table === "logs" && selected.traceIds?.length) {
		// SHIELD: only well-formed ids; a list of none matches nothing rather than everything.
		const ids = (selected.traceIds as unknown[]).map(String).filter((id) => OTEL_ID.test(id));
		where.push(ids.length ? `TraceId IN (${inList(ids)})` : "0 = 1");
	}
	if (table === "logs" && selected.spanIds?.length) {
		const ids = (selected.spanIds as unknown[]).map(String).filter((id) => OTEL_ID.test(id));
		where.push(ids.length ? `SpanId IN (${inList(ids)})` : "0 = 1");
	}
	// SHIELD: application logs — full-text search on the body, case-insensitive, bound.
	const search = typeof selected.search === "string" ? selected.search.trim().slice(0, MAX_LOG_SEARCH) : "";
	if (table === "logs" && search && bound) {
		bound.logSearch = search;
		where.push("positionCaseInsensitiveUTF8(Body, {logSearch:String}) > 0");
	}
	// SHIELD: shared filter bar — only with bound parameters; a caller without them gets no clauses.
	if (bound && selected.filterClauses?.length) where.push(...compileFilterClauses(selected.filterClauses, table, bound));

	return where.length ? where.join(" AND ") : "1 = 1";
}

/** SHIELD: shared filter bar — the list's filter for logs or metrics, its values bound (field counts). */
export function signalFilterWhere(params: MetricParams, table: FilterTable, bound: Record<string, unknown>) {
	return buildWhere(params, table, bound);
}

/** SHIELD: shared filter bar — the metric tables, for field counts across them. */
export const METRIC_TABLE_NAMES = METRIC_TABLES.map(({ table }) => table);

function metricUnionSelect(params: MetricParams, selectSql: string, bound?: Record<string, unknown>) {
	const where = buildWhere(params, "metrics", bound);
	const selectedTypes = params.selectedConfig?.metricTypes as string[] | undefined;
	const tables = selectedTypes?.length
		? METRIC_TABLES.filter(({ type }) => selectedTypes.includes(type))
		: METRIC_TABLES;
	return tables.map(
		({ table, type, valueExpr, countExpr }) => `
			SELECT
				'${type}' AS metric_type,
				${valueExpr} AS metric_value,
				${countExpr} AS metric_sample_count,
				${selectSql}
			FROM ${table}
			WHERE ${where}
		`
	).join(" UNION ALL ");
}

export async function getLogsConfig(params: MetricParams) {
	const bound: Record<string, unknown> = {};
	// SHIELD: application logs — the explorer's environment filter.
	const query = `
		SELECT
			arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT ServiceName)) AS services,
			arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT SeverityText)) AS severities,
			arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT ResourceAttributes['deployment.environment'])) AS environments,
			CAST(COUNT(*) AS INTEGER) AS totalRows
		FROM ${OTEL_LOGS_TABLE_NAME}
		WHERE ${buildWhere(params, "logs", bound)}
	`;
	return dataCollector(withBound({ query }, bound), "query", params.databaseConfigId);
}

/** SHIELD: the query with its bound parameters, when it has any. */
function withBound(params: { query: string }, bound: Record<string, unknown>) {
	return Object.keys(bound).length ? { ...params, query_params: bound } : params;
}

export async function getLogAttributeKeys(params: MetricParams) {
	const bound: Record<string, unknown> = {};
	const where = buildWhere(params, "logs", bound);
	const queries = [
		{
			key: "logAttributeKeys",
			query: `SELECT DISTINCT arrayJoin(mapKeys(LogAttributes)) AS key FROM ${OTEL_LOGS_TABLE_NAME} WHERE ${where} ORDER BY key LIMIT 500`,
		},
		{
			key: "resourceAttributeKeys",
			query: `SELECT DISTINCT arrayJoin(mapKeys(ResourceAttributes)) AS key FROM ${OTEL_LOGS_TABLE_NAME} WHERE ${where} ORDER BY key LIMIT 500`,
		},
		{
			key: "scopeAttributeKeys",
			query: `SELECT DISTINCT arrayJoin(mapKeys(ScopeAttributes)) AS key FROM ${OTEL_LOGS_TABLE_NAME} WHERE ${where} ORDER BY key LIMIT 500`,
		},
	];
	const results = await Promise.all(queries.map(({ query }) => dataCollector(withBound({ query }, bound), "query", params.databaseConfigId)));
	return {
		err: results.find((result) => result.err)?.err ?? null,
		spanAttributeKeys: [],
		resourceAttributeKeys:
			(results[1].data as { key: string }[] | undefined)?.map((row) => row.key) ?? [],
		logAttributeKeys:
			(results[0].data as { key: string }[] | undefined)?.map((row) => row.key) ?? [],
		scopeAttributeKeys:
			(results[2].data as { key: string }[] | undefined)?.map((row) => row.key) ?? [],
	};
}

export async function getLogs(params: MetricParams) {
	const { limit = 25, offset = 0 } = params;
	const bound: Record<string, unknown> = {};
	let where = buildWhere(params, "logs", bound);
	// SHIELD: log stream — a cursor continues strictly before or after one
	// line (keyset, no OFFSET, no count), always in time order.
	const cursor = params.logCursor || null;
	if (cursor) where = `(${where}) AND ${logCursorWhere(cursor, params.logDirection === "newer" ? "newer" : "older", bound)}`;
	let total: number | undefined;
	if (!cursor) {
		const countQuery = `SELECT CAST(COUNT(*) AS INTEGER) AS total FROM ${OTEL_LOGS_TABLE_NAME} WHERE ${where}`;
		const { data: countData, err: countErr } = await dataCollector(withBound({ query: countQuery }, bound), "query", params.databaseConfigId);
		if (countErr) return { err: countErr };
		total = (countData as any[])?.[0]?.total || 0;
	}

	// SHIELD: log stream — time order always breaks ties the same way
	// (logs/stream.ts), so lines written together keep their order.
	const sortType = String(params.sorting?.type || "").replace(/[^A-Za-z0-9_.]/g, "");
	const orderBy = cursor
		? logOrderBy(params.logDirection === "newer" ? "asc" : "desc")
		: !sortType || sortType === "Timestamp"
			? logOrderBy(sortType && sanitizeOrderByDirection(params.sorting?.direction) === "ASC" ? "asc" : "desc")
			: `ORDER BY ${sortType} ${sanitizeOrderByDirection(params.sorting?.direction)}, Timestamp DESC, _part DESC, _part_offset DESC`;
	const query = `
		SELECT
			toString(cityHash64(toString(Timestamp), TraceId, SpanId, SeverityText, Body)) AS rowId,
			${LOG_POSITION_SELECT},
			*
		FROM ${OTEL_LOGS_TABLE_NAME}
		WHERE ${where}
		${orderBy}
		LIMIT ${sqlInt(limit, 25, 10_000)}
		OFFSET ${cursor ? 0 : sqlInt(offset, 0, 10_000_000)}
	`;
	const { data, err } = await dataCollector(withBound({ query }, bound), "query", params.databaseConfigId);
	const records = Array.isArray(data) ? (data as Record<string, unknown>[]).map(withStreamCursor) : data;
	// No total on a cursor page: it is never counted again.
	return { err, records, total };
}

// SHIELD: log explorer — the facet sidebar, the volume by level and the patterns.
// Each runs over the same filters as the list (buildWhere), so a facet's counts
// and the chart agree with the rows below them.

/** The fixed facets: the field each one counts, in ClickHouse. */
export const LOG_FACET_FIELDS = {
	severity: "lower(SeverityText)",
	source: LOG_SOURCE_SQL,
	service: "ServiceName",
	host: "ResourceAttributes['host.name']",
	environment: "ResourceAttributes['deployment.environment']",
} as const;
export type LogFacetField = keyof typeof LOG_FACET_FIELDS;
export type LogFacetValue = { value: string; count: number };

/** Values per facet, and log fields this many keys deep, with this many values each. */
export const LOG_FACET_VALUES = 10;
export const LOG_FACET_ATTRIBUTE_KEYS = 12;

export async function getLogFacets(params: MetricParams) {
	const bound: Record<string, unknown> = {};
	const where = buildWhere(params, "logs", bound);
	const fixed = Object.entries(LOG_FACET_FIELDS).map(
		([facet, expr]) => `
			SELECT '${facet}' AS facet, toString(${expr}) AS value, CAST(count() AS INTEGER) AS count
			FROM ${OTEL_LOGS_TABLE_NAME}
			WHERE ${where} AND notEmpty(toString(${expr}))
			GROUP BY value
			ORDER BY count DESC
			LIMIT ${LOG_FACET_VALUES}`
	);
	// The log fields most records carry, then their commonest values.
	const fields = `
		SELECT kv.1 AS key, kv.2 AS value, CAST(count() AS INTEGER) AS count
		FROM ${OTEL_LOGS_TABLE_NAME}
		ARRAY JOIN arrayZip(mapKeys(LogAttributes), mapValues(LogAttributes)) AS kv
		WHERE ${where} AND notEmpty(kv.2) AND length(kv.2) <= 200 AND kv.1 IN (
			SELECT k FROM ${OTEL_LOGS_TABLE_NAME} ARRAY JOIN mapKeys(LogAttributes) AS k
			WHERE ${where} AND k NOT LIKE 'exception.%' AND k NOT LIKE 'code.%'
			GROUP BY k ORDER BY count() DESC LIMIT ${LOG_FACET_ATTRIBUTE_KEYS}
		)
		GROUP BY key, value
		ORDER BY count DESC
		LIMIT ${LOG_FACET_VALUES} BY key`;
	const [fixedResult, fieldResult] = await Promise.all([
		dataCollector(withBound({ query: fixed.map((q) => `(${q})`).join(" UNION ALL ") }, bound), "query", params.databaseConfigId),
		dataCollector(withBound({ query: fields }, bound), "query", params.databaseConfigId),
	]);
	if (fixedResult.err) return { err: fixedResult.err, facets: {} as Record<string, LogFacetValue[]>, fields: {} as Record<string, LogFacetValue[]> };
	const facets: Record<string, LogFacetValue[]> = {};
	for (const row of (fixedResult.data as { facet: string; value: string; count: number }[]) || []) {
		(facets[row.facet] ||= []).push({ value: String(row.value), count: Number(row.count) || 0 });
	}
	// The fields are a nicety: a failure there leaves the fixed facets.
	const fieldsOut: Record<string, LogFacetValue[]> = {};
	if (!fieldResult.err) {
		for (const row of (fieldResult.data as { key: string; value: string; count: number }[]) || []) {
			(fieldsOut[row.key] ||= []).push({ value: String(row.value), count: Number(row.count) || 0 });
		}
	}
	return { err: null, facets, fields: fieldsOut };
}

/** Log volume per time bucket and level, for the stacked chart above the list. */
export async function getLogLevelSeries(params: MetricParams) {
	const bucket = getSummaryBucket(params);
	const labelFormat = bucketLabelFormat(bucket);
	const zone = metricZone(params);
	const bound: Record<string, unknown> = {};
	const where = buildWhere(params, "logs", bound);
	const query = `
		SELECT
			formatDateTime(DATE_TRUNC('${bucket}', Timestamp, '${zone}'), '${labelFormat}', '${zone}') AS label,
			${LOG_LEVEL_SQL} AS level,
			CAST(count() AS INTEGER) AS count
		FROM ${OTEL_LOGS_TABLE_NAME}
		WHERE ${where}
		GROUP BY label, level
		ORDER BY min(Timestamp)`;
	const { data, err } = await dataCollector(withBound({ query }, bound), "query", params.databaseConfigId);
	if (err) return { err, bucket, rows: [] };
	return {
		err: null,
		bucket,
		rows: ((data as { label: string; level: string; count: number }[]) || []).map((row) => ({
			label: String(row.label),
			level: String(row.level),
			count: Number(row.count) || 0,
		})),
	};
}

// A pattern is the message with what varies taken out: quoted text, ids,
// hex, emails, URLs' query strings and numbers become placeholders. The order
// matters: an id or a UUID is taken out before its digits would be.
export const LOG_PATTERN_SQL = `replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(
	substring(Body, 1, 500),
	'"[^"]*"|\\'[^\\']*\\'', '"…"'),
	'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', '<uuid>'),
	'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\\\.[A-Za-z]{2,}', '<email>'),
	'\\\\b(0x)?[0-9a-fA-F]{12,}\\\\b', '<hex>'),
	'\\\\?[^ ]*', '?…'),
	'\\\\d+(\\\\.\\\\d+)?', '<n>')`;
export const LOG_PATTERNS_LIMIT = 50;

/** The commonest patterns in the filtered logs, with a count, the levels seen and the latest example. */
export async function getLogPatterns(params: MetricParams) {
	const bound: Record<string, unknown> = {};
	const where = buildWhere(params, "logs", bound);
	const query = `
		SELECT
			${LOG_PATTERN_SQL} AS pattern,
			CAST(count() AS INTEGER) AS count,
			groupUniqArray(6)(${LOG_LEVEL_SQL}) AS levels,
			argMax(substring(Body, 1, 2000), Timestamp) AS example,
			toString(min(Timestamp)) AS firstSeen,
			toString(max(Timestamp)) AS lastSeen,
			groupUniqArray(5)(ServiceName) AS services
		FROM ${OTEL_LOGS_TABLE_NAME}
		WHERE ${where} AND notEmpty(Body)
		GROUP BY pattern
		ORDER BY count DESC
		LIMIT ${LOG_PATTERNS_LIMIT}`;
	const { data, err } = await dataCollector(withBound({ query }, bound), "query", params.databaseConfigId);
	if (err) return { err, patterns: [] };
	return {
		err: null,
		patterns: ((data as Record<string, unknown>[]) || []).map((row) => ({
			pattern: String(row.pattern ?? ""),
			count: Number(row.count) || 0,
			levels: Array.isArray(row.levels) ? (row.levels as unknown[]).map(String) : [],
			example: String(row.example ?? ""),
			firstSeen: String(row.firstSeen ?? ""),
			lastSeen: String(row.lastSeen ?? ""),
			services: Array.isArray(row.services) ? (row.services as unknown[]).map(String) : [],
		})),
	};
}

export async function getSignalSummary(
	params: MetricParams,
	signal: SummarySignal,
	aggregateTraces = false
) {
	const bucket = getSummaryBucket(params);
	const labelFormat = bucketLabelFormat(bucket);
	const zone = metricZone(params);
	let query = "";
	const bound: Record<string, unknown> = {};

	if (signal === "traces" || signal === "exceptions") {
		const traceParams: MetricParams = {
			...params,
			...(signal === "exceptions"
				? { statusCode: ["STATUS_CODE_ERROR", "Error", "ERROR"] }
				: {}),
		};
		const countTraces = signal === "traces" && aggregateTraces;
		// SHIELD: a long window reads the span rollups (telemetry/trace-rollups).
		// They hold span counts, not trace ids, so a trace count scans the table.
		const fromRollups = countTraces
			? null
			: await traceSummaryFromRollups(traceParams, bucket, zone, labelFormat);
		if (fromRollups) return summaryResult(null, bucket, fromRollups);
		const where = getFilterWhereCondition(traceParams, true, bound);
		const countExpression = countTraces ? "uniqExact(TraceId)" : "COUNT(*)";
		query = `
			SELECT
				formatDateTime(DATE_TRUNC('${bucket}', Timestamp, '${zone}'), '${labelFormat}', '${zone}') AS label,
				CAST(${countExpression} AS INTEGER) AS count,
				CAST(avg(Duration) * 1e-9 AS FLOAT) AS avgDuration,
				CAST(SUM(toFloat64OrZero(SpanAttributes['gen_ai.usage.cost'])) AS FLOAT) AS cost,
				CAST(SUM(toInt64OrZero(SpanAttributes['gen_ai.usage.total_tokens'])) AS INTEGER) AS tokens
			FROM ${OTEL_TRACES_TABLE_NAME}
			WHERE ${where}
			GROUP BY label
			ORDER BY min(Timestamp)
		`;
	} else if (signal === "logs") {
		const where = buildWhere(params, "logs", bound);
		query = `
			SELECT
				formatDateTime(DATE_TRUNC('${bucket}', Timestamp, '${zone}'), '${labelFormat}', '${zone}') AS label,
				CAST(COUNT(*) AS INTEGER) AS count,
				CAST(countIf(SeverityText IN ('ERROR', 'Error', 'error', 'FATAL', 'Fatal', 'fatal')) AS INTEGER) AS errors,
				CAST(uniqExact(ServiceName) AS INTEGER) AS services
			FROM ${OTEL_LOGS_TABLE_NAME}
			WHERE ${where}
			GROUP BY label
			ORDER BY min(Timestamp)
		`;
	} else {
		const union = metricUnionSelect(params, "ServiceName, MetricName, TimeUnix", bound);
		query = `
			SELECT
				formatDateTime(DATE_TRUNC('${bucket}', TimeUnix, '${zone}'), '${labelFormat}', '${zone}') AS label,
				CAST(COUNT(*) AS INTEGER) AS count,
				CAST(uniqExact(MetricName) AS INTEGER) AS metrics,
				CAST(uniqExact(ServiceName) AS INTEGER) AS services
			FROM (${union})
			GROUP BY label
			ORDER BY min(TimeUnix)
		`;
	}

	const { data, err } = await dataCollector(withBound({ query }, bound), "query", params.databaseConfigId);
	return summaryResult(err, bucket, (data as any[]) || []);
}

function summaryResult(err: unknown, bucket: string, buckets: any[]) {
	const total = buckets.reduce((sum, row) => sum + Number(row.count || 0), 0);

	return {
		err,
		bucket,
		buckets,
		total,
		peak: buckets.reduce((max, row) => Math.max(max, Number(row.count || 0)), 0),
	};
}

/** SHIELD: the traces/exceptions summary from the rollups, or null. */
async function traceSummaryFromRollups(params: MetricParams, bucket: string, zone: string, labelFormat: string) {
	if (!params.databaseConfigId) return null;
	const [{ summaryFromRollups }, { traceReadScope, queryScopedTracesSql }] = await Promise.all([
		import("@/lib/platform/telemetry/trace-rollups/reads"),
		import("@/lib/platform/traces/clickhouse-read"),
	]);
	const scope = await traceReadScope(params.databaseConfigId);
	return summaryFromRollups(params, {
		tracesTable: scope.table,
		run: (q) => queryScopedTracesSql(q, scope, params.databaseConfigId),
		bucket,
		zone,
		labelFormat,
	});
}

/**
 * One log row, by the id the list handed out.
 *
 * The id is selected as a string. `cityHash64` returns a UInt64, and the ones
 * above 2^53 lose their last digit when JSON hands them to JavaScript as a
 * number — a row whose id is 9244771789095869 came back as …868 and could
 * never be found again. Selecting it as text keeps every digit; the comparison
 * below is still numeric, in ClickHouse, where 64 bits fit.
 */
export async function getLogByRowId(rowId: string, databaseConfigId?: string, hints: LogLookupHints = {}) {
	const safeRowId = rowId.replace(/[^0-9]/g, "");
	// SHIELD: application logs — the row hash alone reads every part of
	// otel_logs. The list's timestamp (and service, trace) narrow the read to
	// the partition and primary-key range around the row; each is bound.
	const bound: Record<string, unknown> = {};
	const where = [`cityHash64(toString(Timestamp), TraceId, SpanId, SeverityText, Body) = ${safeRowId || "0"}`];
	const at = logTimestampHint(hints.aroundTimestamp);
	if (at) {
		bound.logAt = at;
		bound.logWindow = LOG_LOOKUP_WINDOW_SECONDS;
		where.push(
			"TimestampTime >= toDateTime(parseDateTime64BestEffort({logAt:String}, 9)) - {logWindow:UInt32}",
			"TimestampTime <= toDateTime(parseDateTime64BestEffort({logAt:String}, 9)) + {logWindow:UInt32}"
		);
	}
	const service = typeof hints.serviceName === "string" ? hints.serviceName.trim() : "";
	if (service && service.length <= 256) {
		bound.logService = service;
		where.push("ServiceName = {logService:String}");
	}
	if (typeof hints.traceId === "string" && OTEL_ID.test(hints.traceId)) {
		bound.logTrace = hints.traceId;
		where.push("TraceId = {logTrace:String}");
	}
	const query = `
		SELECT
			toString(cityHash64(toString(Timestamp), TraceId, SpanId, SeverityText, Body)) AS rowId,
			*
		FROM ${OTEL_LOGS_TABLE_NAME}
		WHERE ${where.join(" AND ")}
		LIMIT 1
	`;
	const { data, err } = await dataCollector(withBound({ query }, bound), "query", databaseConfigId);
	return { err, record: (data as any[])?.[0] };
}

/** SHIELD: application logs — what the list knows about a row, to find it again cheaply. */
export type LogLookupHints = { aroundTimestamp?: string | Date; serviceName?: string; traceId?: string };

/** How far either side of the list's timestamp a single log is looked for. */
export const LOG_LOOKUP_WINDOW_SECONDS = 60;

// A timestamp as the list shows it (ClickHouse's own text, in the server's
// zone), ISO-8601, or epoch milliseconds. Anything else is no hint.
const LOG_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/;

/** The hint as text ClickHouse parses, or null when it is not a timestamp. */
export function logTimestampHint(value: unknown): string | null {
	if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
	if (typeof value !== "string") return null;
	const text = value.trim();
	if (/^\d{12,14}$/.test(text)) {
		const date = new Date(Number(text));
		return Number.isNaN(date.getTime()) ? null : date.toISOString();
	}
	return LOG_TIMESTAMP.test(text) ? text : null;
}

export async function getMetricsConfig(params: MetricParams) {
	const query = `
		SELECT
			arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT ServiceName)) AS services,
			arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT MetricName)) AS metricNames,
			arrayFilter(x -> x != '', ARRAY_AGG(DISTINCT metric_type)) AS metricTypes,
			CAST(COUNT(*) AS INTEGER) AS totalRows
		FROM (${metricUnionSelect(params, "ServiceName, MetricName")})
	`;
	return dataCollector({ query }, "query", params.databaseConfigId);
}

export async function getMetricAttributeKeys(params: MetricParams) {
	const queries = METRIC_TABLES.map(({ table }) => ({
		metric: `SELECT DISTINCT arrayJoin(mapKeys(Attributes)) AS key FROM ${table} WHERE ${buildWhere(params, "metrics")}`,
		resource: `SELECT DISTINCT arrayJoin(mapKeys(ResourceAttributes)) AS key FROM ${table} WHERE ${buildWhere(params, "metrics")}`,
		scope: `SELECT DISTINCT arrayJoin(mapKeys(ScopeAttributes)) AS key FROM ${table} WHERE ${buildWhere(params, "metrics")}`,
	}));
	const [metricResult, resourceResult, scopeResult] = await Promise.all([
		dataCollector({
			query: `${queries.map((q) => q.metric).join(" UNION DISTINCT ")} ORDER BY key LIMIT 500`,
		}, "query", params.databaseConfigId),
		dataCollector({
			query: `${queries.map((q) => q.resource).join(" UNION DISTINCT ")} ORDER BY key LIMIT 500`,
		}, "query", params.databaseConfigId),
		dataCollector({
			query: `${queries.map((q) => q.scope).join(" UNION DISTINCT ")} ORDER BY key LIMIT 500`,
		}, "query", params.databaseConfigId),
	]);
	return {
		err: metricResult.err || resourceResult.err || scopeResult.err,
		spanAttributeKeys: [],
		resourceAttributeKeys:
			(resourceResult.data as { key: string }[] | undefined)?.map((row) => row.key) ?? [],
		metricAttributeKeys:
			(metricResult.data as { key: string }[] | undefined)?.map((row) => row.key) ?? [],
		scopeAttributeKeys:
			(scopeResult.data as { key: string }[] | undefined)?.map((row) => row.key) ?? [],
	};
}

export async function getMetrics(params: MetricParams) {
	const { limit = 25, offset = 0 } = params;
	const bound: Record<string, unknown> = {};
	const union = metricUnionSelect(
		params,
		"ServiceName, MetricName, MetricDescription, MetricUnit, TimeUnix, Attributes, ResourceAttributes, ScopeName, ScopeVersion, ScopeAttributes",
		bound
	);
	const countQuery = `
		SELECT CAST(COUNT(*) AS INTEGER) AS total
		FROM (
			SELECT MetricName, metric_type, ServiceName
			FROM (${union})
			GROUP BY MetricName, metric_type, ServiceName
		)
	`;
	const { data: countData, err: countErr } = await dataCollector(withBound({ query: countQuery }, bound), "query", params.databaseConfigId);
	if (countErr) return { err: countErr };

	const query = `
		SELECT
			MetricName AS metricName,
			metric_type AS metricType,
			ServiceName AS serviceName,
			anyLast(MetricDescription) AS metricDescription,
			anyLast(MetricUnit) AS metricUnit,
			CAST(argMax(metric_value, TimeUnix) AS FLOAT) AS latestValue,
			CAST(avg(metric_value) AS FLOAT) AS avgValue,
			CAST(min(metric_value) AS FLOAT) AS minValue,
			CAST(max(metric_value) AS FLOAT) AS maxValue,
			CAST(COUNT(*) AS INTEGER) AS pointCount,
			CAST(SUM(metric_sample_count) AS INTEGER) AS observationCount,
			max(TimeUnix) AS lastSeen
		FROM (${union})
		GROUP BY MetricName, metric_type, ServiceName
		ORDER BY lastSeen DESC
		LIMIT ${sqlInt(limit, 25, 10_000)}
		OFFSET ${sqlInt(offset, 0, 10_000_000)}
	`;
	const { data, err } = await dataCollector(withBound({ query }, bound), "query", params.databaseConfigId);
	return {
		err,
		records: data,
		total: (countData as any[])?.[0]?.total || 0,
	};
}

export async function getMetricDetail(metricName: string, metricType?: string, serviceName?: string, params?: MetricParams) {
	const safeMetricName = escapeClickHouseString(metricName);
	const selectedConfig = {
		...(params?.selectedConfig || {}),
		metricNames: [metricName],
		...(metricType ? { metricTypes: [metricType] } : {}),
		...(serviceName ? { services: [serviceName] } : {}),
	};
	const effectiveParams: MetricParams = {
		...params,
		timeLimit: params?.timeLimit || {
			type: "24H",
			start: new Date(Date.now() - 24 * 60 * 60 * 1000),
			end: new Date(),
		},
		selectedConfig,
	};
	const start = new Date(effectiveParams.timeLimit.start as Date | string);
	const end = new Date(effectiveParams.timeLimit.end as Date | string);
	const dateTrunc = dateTruncGroupingLogic(end, start);
	const union = metricUnionSelect(
		effectiveParams,
		"ServiceName, MetricName, MetricDescription, MetricUnit, TimeUnix, Attributes, ResourceAttributes, ScopeName, ScopeVersion, ScopeAttributes"
	);
	const seriesQuery = `
		SELECT
			formatDateTime(DATE_TRUNC('${dateTrunc}', TimeUnix), '%Y/%m/%d %R') AS request_time,
			CAST(avg(metric_value) AS FLOAT) AS value
		FROM (${union})
		WHERE MetricName = '${safeMetricName}'
		GROUP BY request_time
		ORDER BY request_time
	`;
	const pointsQuery = `
		SELECT *
		FROM (${union})
		WHERE MetricName = '${safeMetricName}'
		ORDER BY TimeUnix DESC
		LIMIT 100
	`;
	const [series, points] = await Promise.all([
		dataCollector({ query: seriesQuery }, "query", effectiveParams.databaseConfigId),
		dataCollector({ query: pointsQuery }, "query", effectiveParams.databaseConfigId),
	]);
	return {
		err: series.err || points.err,
		series: series.data ?? [],
		points: points.data ?? [],
	};
}
