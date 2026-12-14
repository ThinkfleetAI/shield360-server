import { Params, conditionSql, stringSql, LOG_RULE_TABLE } from "@/lib/alerts/log-rules/health";
import { LOG_METRIC_POINTS_TABLE } from "@/lib/platform/logs/metrics/schema";
import type { LogMetricAggregation, LogMetricDefinition } from "@/lib/platform/logs/metrics/model";

// SHIELD: log-based metrics — the queries. Built from the log alert rule's
// allowlisted fragments: every value a person typed (attribute keys, filter
// values, the metric id) is a bound ClickHouse parameter, never SQL text.
//
// Computing reads otel_logs over [since, until) in whole buckets, bounded by
// time (the table's partition and sort keys), a row cap per bucket and in all.
// Reading reads the metric's own small points table.

/** The most groups kept per bucket (the largest by sample count). */
export const MAX_GROUPS_PER_BUCKET = 100;
/** The most rows one compute query returns. */
export const MAX_COMPUTE_ROWS = 20_000;
/** The most points one read returns. */
export const MAX_POINT_ROWS = 10_000;

const NUMERIC_AGG: Record<Exclude<LogMetricAggregation, "count">, (x: string) => string> = {
	sum: (x) => `sum(${x})`,
	avg: (x) => `avg(${x})`,
	min: (x) => `min(${x})`,
	max: (x) => `max(${x})`,
	p50: (x) => `quantile(0.5)(${x})`,
	p95: (x) => `quantile(0.95)(${x})`,
	p99: (x) => `quantile(0.99)(${x})`,
};

type Bound = { sql: string; params: Record<string, unknown> };

/** Buckets of one metric over [since, until). Both ends are bucket boundaries (the caller's). */
export function buildLogMetricComputeQuery(def: Pick<LogMetricDefinition, "aggregation" | "attribute" | "conditions" | "groupBy" | "intervalSec">, since: Date, until: Date, table: string = LOG_RULE_TABLE): Bound {
	const p = new Params();
	const sinceMs = p.add("Int64", since.getTime());
	const untilMs = p.add("Int64", until.getTime());
	const interval = p.add("UInt32", def.intervalSec);
	const groups = def.groupBy.map((field, i) => `${stringSql(field, p)} AS g${i}`);
	const where = [
		// The second-precision column prunes partitions and granules; the nanosecond one is exact.
		`TimestampTime >= toDateTime(intDiv(${sinceMs}, 1000))`,
		`TimestampTime <= toDateTime(intDiv(${untilMs}, 1000))`,
		`Timestamp >= fromUnixTimestamp64Milli(${sinceMs})`,
		`Timestamp < fromUnixTimestamp64Milli(${untilMs})`,
		...def.conditions.map((c) => `(${conditionSql(c, p)})`),
	];
	let value = "toFloat64(count())";
	if (def.aggregation !== "count" && def.attribute) {
		const number = `toFloat64OrNull(${stringSql(def.attribute, p)})`;
		where.push(`isNotNull(${number})`);
		value = NUMERIC_AGG[def.aggregation](`assumeNotNull(${number})`);
	}
	const keys = ["bucket", ...def.groupBy.map((_, i) => `g${i}`)];
	const sql = [
		`SELECT toUnixTimestamp(toStartOfInterval(Timestamp, toIntervalSecond(${interval}))) AS bucket, ${[...groups, "count() AS samples", `${value} AS value`].join(", ")}`,
		`FROM ${table}`,
		`WHERE ${where.join(" AND ")}`,
		`GROUP BY ${keys.join(", ")}`,
		`ORDER BY bucket ASC, samples DESC`,
		`LIMIT ${MAX_GROUPS_PER_BUCKET} BY bucket`,
		`LIMIT ${MAX_COMPUTE_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

export type LogMetricPointRow = { metric_id: string; metric: string; bucket_start: string; group_key: string; labels: Record<string, string>; value: number; samples: number };

const pad = (n: number) => String(n).padStart(2, "0");
/** ClickHouse DateTime text, UTC. */
export function chDateTime(d: Date): string {
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** Compute rows to point rows. */
export function toPointRows(metric: { id: string; key: string; groupBy: string[] }, rows: Record<string, unknown>[]): LogMetricPointRow[] {
	const out: LogMetricPointRow[] = [];
	for (const row of rows) {
		const bucket = Number(row.bucket);
		const value = Number(row.value);
		if (!Number.isFinite(bucket) || !Number.isFinite(value)) continue;
		const labels: Record<string, string> = {};
		metric.groupBy.forEach((field, i) => (labels[field] = String(row[`g${i}`] ?? "").slice(0, 256)));
		out.push({
			metric_id: metric.id,
			metric: metric.key,
			bucket_start: chDateTime(new Date(bucket * 1000)),
			group_key: metric.groupBy.length ? JSON.stringify(metric.groupBy.map((f) => labels[f])) : "",
			labels,
			value,
			samples: Number(row.samples) || 0,
		});
	}
	return out;
}

/** A metric's points over [since, until], oldest first. */
export function buildLogMetricPointsQuery(metricId: string, since: Date, until: Date, table: string = LOG_METRIC_POINTS_TABLE): Bound {
	const p = new Params();
	const sql = [
		`SELECT toUnixTimestamp(bucket_start) AS bucket, group_key, labels, value, samples`,
		`FROM ${table} FINAL`,
		`WHERE metric_id = ${p.add("String", metricId)}`,
		`  AND bucket_start >= toDateTime(${p.add("UInt32", Math.floor(since.getTime() / 1000))})`,
		`  AND bucket_start <= toDateTime(${p.add("UInt32", Math.floor(until.getTime() / 1000))})`,
		`ORDER BY bucket ASC, group_key ASC`,
		`LIMIT ${MAX_POINT_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

export const LOG_METRIC_WINDOW_AGGREGATES = ["last", "avg", "sum", "min", "max"] as const;
export type LogMetricWindowAggregate = (typeof LOG_METRIC_WINDOW_AGGREGATES)[number];

const WINDOW_SQL: Record<LogMetricWindowAggregate, string> = {
	last: "argMax(value, bucket_start)",
	avg: "avg(value)",
	sum: "sum(value)",
	min: "min(value)",
	max: "max(value)",
};

/** The most groups one alert reading returns. */
export const MAX_ALERT_GROUPS = 200;

/**
 * One reading for the log_metric alert rule: per group, the metric's buckets
 * that started in [now - windowSec, now) combined by `aggregate`.
 */
export function buildLogMetricAlertQuery(params: { metricId: string; aggregate: LogMetricWindowAggregate; windowSec: number; minSamples: number; operator: string }, now: Date, table: string = LOG_METRIC_POINTS_TABLE): Bound {
	const p = new Params();
	const since = Math.floor((now.getTime() - params.windowSec * 1000) / 1000);
	const having = params.minSamples > 0 ? `HAVING samples >= ${p.add("UInt64", params.minSamples)}` : "";
	const sql = [
		`SELECT group_key, any(labels) AS labels, sum(samples) AS samples, ${WINDOW_SQL[params.aggregate]} AS value`,
		`FROM ${table} FINAL`,
		`WHERE metric_id = ${p.add("String", params.metricId)} AND bucket_start >= toDateTime(${p.add("UInt32", since)})`,
		`GROUP BY group_key`,
		having,
		`ORDER BY value ${params.operator === "lt" || params.operator === "lte" ? "ASC" : "DESC"}`,
		`LIMIT ${MAX_ALERT_GROUPS}`,
	]
		.filter(Boolean)
		.join("\n");
	return { sql, params: p.values };
}
