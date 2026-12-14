import { connectorReadDataCollector } from "@/lib/platform/common";
import { OTEL_METRICS } from "@/lib/query/sources";
import { isProtectedLabel } from "@/lib/ingest-controls/model";

// SHIELD: ingest caps — the cardinality view: which metrics hold the most
// series, which attributes (labels) drive it, and the log attributes with the
// most distinct values, with "drop this label" suggestions that become label
// rules (model.ts).
//
// Production ClickHouse is small, so every read is bounded: the last hour (at
// most six), a LIMIT on every result, ClickHouse's own time and rows-read
// limits with `break` (a read stops early and the view says the numbers are
// a lower bound rather than failing), parameters bound, and the answer cached
// per environment for CACHE_MS. Counts use uniq() (approximate, cheap).

export const CARDINALITY_LIMITS = Object.freeze({ metrics: 50, labels: 30, logAttributes: 30, maxHours: 6, cacheMs: 10 * 60_000, maxRowsToRead: 20_000_000, timeoutSeconds: 10 });
/** A label with at least this many values over the window is suggested for dropping. */
export const SUGGEST_AT_VALUES = 500;

export type MetricCardinality = { metric: string; type: string; series: number; points: number };
export type LabelCardinality = { label: string; values: number; metrics: number; top: string[] };
export type Suggestion = { signal: "metrics" | "logs"; metric: string; label: string; values: number; reason: "values" };
export type CardinalityView = {
	hours: number;
	metrics: MetricCardinality[];
	labels: LabelCardinality[];
	logAttributes: LabelCardinality[];
	suggestions: Suggestion[];
	/** A read stopped at ClickHouse's limits: the counts are at least these. */
	partial: boolean;
	at: string;
};
export type MetricLabelsView = { metric: string; hours: number; labels: LabelCardinality[]; partial: boolean };

export type Read = (sql: string, params: Record<string, unknown>) => Promise<Record<string, unknown>[] | null>;

const SETTINGS = {
	max_execution_time: CARDINALITY_LIMITS.timeoutSeconds,
	timeout_overflow_mode: "break",
	max_rows_to_read: CARDINALITY_LIMITS.maxRowsToRead,
	read_overflow_mode: "break",
	max_result_rows: 1_000,
	result_overflow_mode: "break",
};

/** A read on the tenant's SELECT-only connection; null when it failed (the view shows what it has). */
export function tenantReader(tenant: string): Read {
	return async (query, params) => {
		const { data, err } = await connectorReadDataCollector({ query, query_params: params, clickhouse_settings: SETTINGS as never }, "query", tenant);
		return err ? null : ((data as Record<string, unknown>[]) ?? []);
	};
}

export const boundedHours = (raw: unknown) => {
	const n = Number(raw);
	return Number.isInteger(n) && n >= 1 && n <= CARDINALITY_LIMITS.maxHours ? n : 1;
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 256) : "");
const SERIES = "uniq(cityHash64(mapKeys(Attributes), mapValues(Attributes), mapKeys(ResourceAttributes), mapValues(ResourceAttributes)))";

const CACHE = new Map<string, { at: number; value: Promise<CardinalityView> }>();

export function buildSuggestions(metrics: MetricCardinality[], perMetric: Map<string, LabelCardinality[]>, logAttributes: LabelCardinality[], dropped: Set<string>): Suggestion[] {
	const out: Suggestion[] = [];
	for (const metric of metrics) {
		for (const label of perMetric.get(metric.metric) ?? []) {
			if (label.values < SUGGEST_AT_VALUES || isProtectedLabel(label.label) || dropped.has(`metrics|${metric.metric}|${label.label}`) || dropped.has(`metrics||${label.label}`)) continue;
			out.push({ signal: "metrics", metric: metric.metric, label: label.label, values: label.values, reason: "values" });
		}
	}
	for (const attr of logAttributes) {
		if (attr.values < SUGGEST_AT_VALUES || isProtectedLabel(attr.label) || dropped.has(`logs||${attr.label}`)) continue;
		out.push({ signal: "logs", metric: "", label: attr.label, values: attr.values, reason: "values" });
	}
	return out.sort((a, b) => b.values - a.values).slice(0, 20);
}

/** One metric's labels: distinct values each, and the commonest few. */
export async function metricLabels(read: Read, metric: string, hours: number): Promise<{ labels: LabelCardinality[]; partial: boolean }> {
	const parts = await Promise.all(
		Object.values(OTEL_METRICS.tables).map((table) =>
			read(
				`SELECT k AS label, uniq(v) AS values, topK(5)(v) AS top FROM ${table} ARRAY JOIN mapKeys(Attributes) AS k, mapValues(Attributes) AS v WHERE MetricName = {metric:String} AND TimeUnix > now() - INTERVAL {hours:UInt8} HOUR GROUP BY k ORDER BY values DESC LIMIT {limit:UInt16}`,
				{ metric, hours, limit: CARDINALITY_LIMITS.labels }
			)
		)
	);
	const byLabel = new Map<string, LabelCardinality>();
	for (const rows of parts) {
		for (const r of rows ?? []) {
			const label = text(r.label);
			if (!label) continue;
			const prev = byLabel.get(label);
			const top = Array.isArray(r.top) ? r.top.map(text).filter(Boolean).slice(0, 5) : [];
			if (!prev || num(r.values) > prev.values) byLabel.set(label, { label, values: num(r.values), metrics: 1, top });
		}
	}
	return { labels: Array.from(byLabel.values()).sort((a, b) => b.values - a.values).slice(0, CARDINALITY_LIMITS.labels), partial: parts.some((p) => p === null) };
}

async function load(read: Read, hours: number, dropped: Set<string>, now: number): Promise<CardinalityView> {
	const tables = Object.entries(OTEL_METRICS.tables);
	const [metricParts, labelParts, logs] = await Promise.all([
		Promise.all(
			tables.map(([type, table]) =>
				read(`SELECT MetricName AS metric, ${SERIES} AS series, count() AS points FROM ${table} WHERE TimeUnix > now() - INTERVAL {hours:UInt8} HOUR GROUP BY metric ORDER BY series DESC LIMIT {limit:UInt16}`, {
					hours,
					limit: CARDINALITY_LIMITS.metrics,
				}).then((rows) => ({ type, rows }))
			)
		),
		Promise.all(
			tables.map(([, table]) =>
				read(
					`SELECT k AS label, uniq(v) AS values, uniq(MetricName) AS metrics, topK(3)(v) AS top FROM ${table} ARRAY JOIN mapKeys(Attributes) AS k, mapValues(Attributes) AS v WHERE TimeUnix > now() - INTERVAL {hours:UInt8} HOUR GROUP BY k ORDER BY values DESC LIMIT {limit:UInt16}`,
					{ hours, limit: CARDINALITY_LIMITS.labels }
				)
			)
		),
		read(
			`SELECT k AS label, uniq(v) AS values, count() AS metrics, topK(3)(v) AS top FROM otel_logs ARRAY JOIN mapKeys(LogAttributes) AS k, mapValues(LogAttributes) AS v WHERE Timestamp > now() - INTERVAL {hours:UInt8} HOUR GROUP BY k ORDER BY values DESC LIMIT {limit:UInt16}`,
			{ hours, limit: CARDINALITY_LIMITS.logAttributes }
		),
	]);
	// One row per metric name, whichever tables it is in (its series add up).
	const byName = new Map<string, MetricCardinality>();
	for (const { type, rows } of metricParts) {
		for (const r of rows ?? []) {
			const metric = text(r.metric);
			if (!metric) continue;
			const prev = byName.get(metric);
			byName.set(metric, prev ? { ...prev, series: prev.series + num(r.series), points: prev.points + num(r.points) } : { metric, type, series: num(r.series), points: num(r.points) });
		}
	}
	const metrics = Array.from(byName.values())
		.sort((a, b) => b.series - a.series)
		.slice(0, CARDINALITY_LIMITS.metrics);
	const labelMap = new Map<string, LabelCardinality>();
	for (const rows of labelParts) {
		for (const r of rows ?? []) {
			const label = text(r.label);
			if (!label) continue;
			const prev = labelMap.get(label);
			const top = Array.isArray(r.top) ? r.top.map(text).filter(Boolean).slice(0, 3) : [];
			labelMap.set(label, prev ? { ...prev, values: Math.max(prev.values, num(r.values)), metrics: prev.metrics + num(r.metrics) } : { label, values: num(r.values), metrics: num(r.metrics), top });
		}
	}
	const labels = Array.from(labelMap.values()).sort((a, b) => b.values - a.values).slice(0, CARDINALITY_LIMITS.labels);
	const logAttributes = (logs ?? []).map((r) => ({ label: text(r.label), values: num(r.values), metrics: num(r.metrics), top: Array.isArray(r.top) ? r.top.map(text).filter(Boolean).slice(0, 3) : [] })).filter((x) => x.label);
	// The labels of the five biggest metrics, for suggestions naming the metric.
	const perMetric = new Map<string, LabelCardinality[]>();
	let partial = metricParts.some((p) => p.rows === null) || labelParts.some((p) => p === null) || logs === null;
	for (const metric of metrics.slice(0, 5)) {
		const detail = await metricLabels(read, metric.metric, hours);
		perMetric.set(metric.metric, detail.labels);
		partial = partial || detail.partial;
	}
	return { hours, metrics, labels, logAttributes, suggestions: buildSuggestions(metrics, perMetric, logAttributes, dropped), partial, at: new Date(now).toISOString() };
}

/** The environment's cardinality view, cached for CACHE_MS. */
export function cardinalityView(tenant: string, hours: number, dropped: Set<string>, read: Read = tenantReader(tenant), now = Date.now()): Promise<CardinalityView> {
	const key = `${tenant}|${hours}`;
	const hit = CACHE.get(key);
	if (hit && now - hit.at < CARDINALITY_LIMITS.cacheMs) return hit.value;
	const value = load(read, hours, dropped, now);
	CACHE.set(key, { at: now, value });
	value.catch(() => CACHE.delete(key));
	if (CACHE.size > 500) CACHE.delete(CACHE.keys().next().value as string);
	return value;
}

/** Tests, and after a label rule changes (suggestions change). */
export function clearCardinalityCache(tenant?: string) {
	if (!tenant) return CACHE.clear();
	for (const key of Array.from(CACHE.keys())) if (key.startsWith(`${tenant}|`)) CACHE.delete(key);
}
