import type { MetricParams } from "@/lib/platform/common";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { siblingTableFor } from "./table-ref";

// SHIELD: dashboard aggregates from the series the collector derives at ingest.
//
// The bundled collector's spanmetrics and signaltometrics connectors turn
// every span into a handful of delta data points — calls and duration per
// service, span name, kind, status, operation and model; and LLM requests,
// tokens and cost per service, environment, model, provider and operation.
// They land in otel_metrics_sum and otel_metrics_histogram beside the spans.
//
// For the common dashboard questions — requests over time, requests, tokens,
// cost and latency by model, provider or application — those rows answer
// exactly what a pass over otel_traces answers, in rows per bucket rather
// than rows per span. This module decides when a request is one of those
// questions, checks the series cover the window, and answers from them. Any
// doubt returns null and the caller scans as before.

export const SPAN_CALLS_METRIC = "shield360.span.calls";
export const SPAN_DURATION_METRIC = "shield360.span.duration";
export const LLM_METRICS = {
	requests: "shield360.llm.requests",
	inputTokens: "shield360.llm.tokens.input",
	outputTokens: "shield360.llm.tokens.output",
	cost: "shield360.llm.cost",
} as const;

/** Span statuses the trace queries count by default. */
const DEFAULT_STATUS = ["STATUS_CODE_OK", "STATUS_CODE_UNSET", "Ok", "Unset"];
const METRIC_STATUS = ["STATUS_CODE_OK", "STATUS_CODE_UNSET"];

/** Filters the series carry as attributes; anything else needs the spans. */
const REPRESENTABLE = new Set(["models", "providers", "applicationNames", "services", "serviceNames", "environments"]);

const GROUP_EXPRESSIONS: Record<string, string> = {
	model: "Attributes['gen_ai.request.model']",
	provider: "Attributes['gen_ai.provider.name']",
	applicationName: "ServiceName",
};

export const METRIC_GROUP_BYS = new Set(Object.keys(GROUP_EXPRESSIONS));

function sameSet(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	const set = new Set(a);
	return b.every((v) => set.has(v));
}

function isEmptySelection(value: unknown): boolean {
	if (value === undefined || value === null || value === "" || value === false || value === 0) return true;
	if (Array.isArray(value)) return value.length === 0;
	if (typeof value === "object") return Object.keys(value as object).length === 0;
	return false;
}

/** Whether the request can be answered from the derived series at all. */
export function metricsFastPathApplicable(params: MetricParams): boolean {
	if (!params.timeLimit?.start || !params.timeLimit?.end) return false;
	if (params.operationType && params.operationType !== "llm") return false;
	if (params.statusCode && !sameSet(params.statusCode, DEFAULT_STATUS)) return false;
	const selected = (params.selectedConfig || {}) as Record<string, unknown>;
	for (const [key, value] of Object.entries(selected)) {
		if (isEmptySelection(value)) continue;
		if (!REPRESENTABLE.has(key)) return false;
	}
	return true;
}

function list(values: unknown): string[] {
	return Array.isArray(values) ? values.map(String).filter(Boolean) : [];
}

function inList(expr: string, values: string[]): string | null {
	if (!values.length) return null;
	return `${expr} IN (${values.map((v) => `'${escapeClickHouseString(v)}'`).join(", ")})`;
}

function isoOf(value: unknown): string {
	const date = new Date(value as string | Date);
	return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

/** The WHERE shared by every series query: window, selection, and the trace queries' exclusions. */
export function metricsWhere(params: MetricParams, options: { status?: boolean } = {}): string {
	const selected = (params.selectedConfig || {}) as Record<string, unknown>;
	const start = isoOf(params.timeLimit.start);
	const end = isoOf(params.timeLimit.end);
	const clauses: (string | null)[] = [
		`TimeUnix >= parseDateTimeBestEffort('${start}') AND TimeUnix <= parseDateTimeBestEffort('${end}')`,
		// The trace queries leave out coding-agent hook spans and vector-db spans.
		"Attributes['coding_agent.client'] = ''",
		"Attributes['gen_ai.operation.name'] != 'vectordb'",
		inList("Attributes['gen_ai.request.model']", list(selected.models)),
		inList("Attributes['gen_ai.provider.name']", list(selected.providers)),
		inList("ServiceName", [...list(selected.applicationNames), ...list(selected.services), ...list(selected.serviceNames)]),
	];
	const environments = list(selected.environments);
	if (environments.length) {
		clauses.push(
			`(${inList("Attributes['deployment.environment']", environments)} OR ${inList("ResourceAttributes['deployment.environment']", environments)})`
		);
	}
	if (options.status) {
		clauses.push(inList("Attributes['status.code']", METRIC_STATUS));
	}
	return clauses.filter(Boolean).join(" AND ");
}

/** Seconds a bucket spans, the tolerance allowed before the first data point. */
function bucketSeconds(dateTrunc: string): number {
	if (dateTrunc === "month") return 31 * 86_400;
	if (dateTrunc === "day") return 86_400;
	return 3_600;
}

/**
 * Whether the calls series covers the window: its first point is no later
 * than one bucket after the window starts. Before the connectors shipped, or
 * on a database the platform writes itself, there is none and the spans are
 * the only answer.
 */
export function coverageQuery(sumTable: string, params: MetricParams): string {
	const start = isoOf(params.timeLimit.start);
	const end = isoOf(params.timeLimit.end);
	return `
		SELECT min(TimeUnix) AS first_point, max(TimeUnix) AS last_point
		FROM ${sumTable}
		WHERE MetricName = '${SPAN_CALLS_METRIC}'
			AND TimeUnix >= parseDateTimeBestEffort('${start}') - INTERVAL 1 DAY
			AND TimeUnix <= parseDateTimeBestEffort('${end}')`;
}

const pointTime = (point: unknown) =>
	new Date(String(point).replace(" ", "T") + (String(point).endsWith("Z") ? "" : "Z")).getTime();

/**
 * Whether the calls series covers the whole window, so it can stand in for
 * the spans: its first point no later than one bucket after the window
 * starts, and — SHIELD — its last point no earlier than one bucket before the
 * window ends (or now, for a window reaching into the future).
 *
 * Only the bundled collector derives the series. A project whose telemetry
 * the platform writes into its own database has none after it moved there,
 * so a series that starts in time but stops early would answer "nothing
 * happened" for the rest of the window. Checking the end sends that case
 * back to the spans.
 */
export function covers(
	firstPoint: unknown,
	params: MetricParams,
	dateTrunc: string,
	lastPoint?: unknown,
	now: Date = new Date()
): boolean {
	if (!firstPoint || !lastPoint) return false;
	const first = pointTime(firstPoint);
	const last = pointTime(lastPoint);
	const start = new Date(params.timeLimit.start as string | Date).getTime();
	const end = Math.min(new Date(params.timeLimit.end as string | Date).getTime(), now.getTime());
	if (![first, last, start, end].every(Number.isFinite)) return false;
	const slack = bucketSeconds(dateTrunc) * 1000;
	return first <= start + slack && last >= end - slack;
}

/** Requests per time bucket, in the trace query's columns. */
export function requestsPerTimeQuery(sumTable: string, params: MetricParams, dateTrunc: string): string {
	return `
		SELECT
			CAST(sum(Value) AS INTEGER) AS total,
			formatDateTime(DATE_TRUNC('${dateTrunc}', TimeUnix), '%Y/%m/%d %R') AS request_time
		FROM ${sumTable}
		WHERE MetricName = '${SPAN_CALLS_METRIC}' AND ${metricsWhere(params, { status: true })}
		GROUP BY request_time
		ORDER BY request_time`;
}

/** Requests, cost, tokens and latency by model, provider or application. */
export function groupedRequestsQuery(
	sumTable: string,
	histogramTable: string,
	params: MetricParams,
	groupBy: string
): string | null {
	const expr = GROUP_EXPRESSIONS[groupBy];
	if (!expr) return null;
	const where = metricsWhere(params);
	const whereWithStatus = metricsWhere(params, { status: true });
	return `
		SELECT
			calls.group_value AS group_value,
			CAST(calls.count AS INTEGER) AS count,
			CAST(coalesce(usage.total_cost, 0) AS FLOAT) AS total_cost,
			CAST(coalesce(usage.total_tokens, 0) AS INTEGER) AS total_tokens,
			CAST(coalesce(latency.avg_duration_seconds, 0) AS FLOAT) AS avg_duration_seconds
		FROM (
			SELECT ${expr} AS group_value, sum(Value) AS count
			FROM ${sumTable}
			WHERE MetricName = '${SPAN_CALLS_METRIC}' AND ${whereWithStatus}
			GROUP BY group_value
		) AS calls
		LEFT JOIN (
			SELECT ${expr} AS group_value,
				sumIf(Value, MetricName = '${LLM_METRICS.cost}') AS total_cost,
				sumIf(Value, MetricName IN ('${LLM_METRICS.inputTokens}', '${LLM_METRICS.outputTokens}')) AS total_tokens
			FROM ${sumTable}
			WHERE MetricName IN ('${LLM_METRICS.cost}', '${LLM_METRICS.inputTokens}', '${LLM_METRICS.outputTokens}') AND ${where}
			GROUP BY group_value
		) AS usage ON calls.group_value = usage.group_value
		LEFT JOIN (
			SELECT ${expr} AS group_value, sum(Sum) / greatest(sum(Count), 1) AS avg_duration_seconds
			FROM ${histogramTable}
			WHERE MetricName = '${SPAN_DURATION_METRIC}' AND ${whereWithStatus}
			GROUP BY group_value
		) AS latency ON calls.group_value = latency.group_value
		ORDER BY count DESC`;
}

/** The metric tables beside a traces table. */
export function metricTablesFor(tracesTable: string): { sum: string; histogram: string } {
	return {
		sum: siblingTableFor(tracesTable, OTEL_TABLES.metricsSum),
		histogram: siblingTableFor(tracesTable, OTEL_TABLES.metricsHistogram),
	};
}

type Runner = (query: string) => Promise<{ data?: unknown; err?: unknown }>;

/**
 * Answers a requests-per-time query from the series when they apply and
 * cover the window; null otherwise.
 */
export async function requestsPerTimeFromMetrics(
	params: MetricParams,
	tracesTable: string,
	dateTrunc: string,
	run: Runner
): Promise<{ data?: unknown; err?: unknown } | null> {
	if (!metricsFastPathApplicable(params)) return null;
	const tables = metricTablesFor(tracesTable);
	try {
		const coverage = await run(coverageQuery(tables.sum, params));
		const point = (coverage.data as { first_point?: unknown; last_point?: unknown }[] | undefined)?.[0];
		if (coverage.err || !covers(point?.first_point, params, dateTrunc, point?.last_point)) return null;
		const result = await run(requestsPerTimeQuery(tables.sum, params, dateTrunc));
		if (result.err) return null;
		return result;
	} catch {
		return null;
	}
}

/** Answers a grouped-requests query from the series when they apply; null otherwise. */
export async function groupedRequestsFromMetrics(
	params: MetricParams,
	tracesTable: string,
	groupBy: string,
	run: Runner
): Promise<{ data?: unknown; err?: unknown } | null> {
	if (!METRIC_GROUP_BYS.has(groupBy) || !metricsFastPathApplicable(params)) return null;
	const tables = metricTablesFor(tracesTable);
	const query = groupedRequestsQuery(tables.sum, tables.histogram, params, groupBy);
	if (!query) return null;
	try {
		const coverage = await run(coverageQuery(tables.sum, params));
		const point = (coverage.data as { first_point?: unknown; last_point?: unknown }[] | undefined)?.[0];
		if (coverage.err || !covers(point?.first_point, params, "hour", point?.last_point)) return null;
		const result = await run(query);
		if (result.err) return null;
		return result;
	} catch {
		return null;
	}
}
