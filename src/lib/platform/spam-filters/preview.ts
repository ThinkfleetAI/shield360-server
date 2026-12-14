import { connectorReadDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import {
	SEVERITY_RANGES,
	type SpamFilterCondition,
	type SpamFilterRuleInput,
	type SpamFilterSeverity,
	type SpamFilterSignal,
} from "@/lib/platform/spam-filters/model";

// SHIELD: spam filters — "this rule would have matched N spans in the last
// hour", and the noisiest sources to suggest rules for.
//
// Both read the tenant's own tables on its read-only login, over one hour at
// most, from a bounded sample (the first PREVIEW_SAMPLE_ROWS records of the
// window), stopping after PREVIEW_SECONDS. Nothing a rule says reaches the
// SQL as text: fields come from a fixed map of column expressions, and every
// value and attribute key is a bound parameter.

export const PREVIEW_WINDOW_MINUTES = 60;
export const PREVIEW_SAMPLE_ROWS = 200_000;
export const PREVIEW_SECONDS = 10;
export const SUGGESTION_LIMIT = 12;

type Bound = { sql: string; params: Record<string, unknown> };

const SPAN_ERROR = "StatusCode IN ('STATUS_CODE_ERROR', 'Error', 'ERROR')";
const LOG_LEVEL = `multiIf(
	SeverityNumber BETWEEN 1 AND 24, toUInt32(SeverityNumber),
	lower(SeverityText) IN ('trace', 'verbose'), 1,
	lower(SeverityText) IN ('debug', 'dbg'), 5,
	lower(SeverityText) IN ('info', 'information', 'notice'), 9,
	lower(SeverityText) IN ('warn', 'warning'), 13,
	lower(SeverityText) IN ('error', 'err', 'severe'), 17,
	lower(SeverityText) IN ('fatal', 'critical', 'crit', 'panic', 'emergency', 'emerg', 'alert'), 21,
	0)`;

const TABLES: Record<SpamFilterSignal, { tables: string[]; time: string; error: string }> = {
	spans: { tables: [OTEL_TABLES.traces], time: "Timestamp", error: SPAN_ERROR },
	logs: { tables: [OTEL_TABLES.logs], time: "Timestamp", error: `${LOG_LEVEL} >= 17` },
	metrics: { tables: [OTEL_TABLES.metricsGauge, OTEL_TABLES.metricsSum, OTEL_TABLES.metricsHistogram], time: "TimeUnix", error: "0" },
};

/** The column expression a field reads; `key` is a bound parameter name. */
function fieldSql(c: SpamFilterCondition, signal: SpamFilterSignal, keyParam: string): string {
	switch (c.field) {
		case "service.name":
			return "ServiceName";
		case "resource_attribute":
			return `ResourceAttributes[{${keyParam}:String}]`;
		case "span.name":
			return "SpanName";
		case "metric.name":
			return "MetricName";
		case "http.route":
			return "SpanAttributes['http.route']";
		case "url.path":
			return "SpanAttributes['url.path']";
		case "span_attribute":
			return `SpanAttributes[{${keyParam}:String}]`;
		case "log_attribute":
			return `LogAttributes[{${keyParam}:String}]`;
		case "body":
			return signal === "logs" ? "Body" : "''";
		default:
			return "''";
	}
}

/** One condition as SQL over bound parameters. Exported for tests. */
export function conditionSql(c: SpamFilterCondition, signal: SpamFilterSignal, i: number, params: Record<string, unknown>): string {
	const v = `v${i}`;
	if (c.field === "severity") {
		const [first, last] = SEVERITY_RANGES[c.value as SpamFilterSeverity];
		params[`${v}a`] = c.op === "at_most" ? 1 : first;
		params[`${v}b`] = last;
		return `(${LOG_LEVEL} BETWEEN {${v}a:UInt32} AND {${v}b:UInt32})`;
	}
	const keyParam = `k${i}`;
	if (c.key) params[keyParam] = c.key;
	const x = fieldSql(c, signal, keyParam);
	switch (c.op) {
		case "exists":
			return `(${x} != '')`;
		case "in":
			params[v] = c.values ?? [];
			return `has({${v}:Array(String)}, ${x})`;
	}
	params[v] = c.value ?? "";
	switch (c.op) {
		case "equals":
			return `(${x} = {${v}:String})`;
		case "not_equals":
			return `(${x} != {${v}:String})`;
		case "contains":
			return `(position(${x}, {${v}:String}) > 0)`;
		case "starts_with":
			return `startsWith(${x}, {${v}:String})`;
		case "ends_with":
			return `endsWith(${x}, {${v}:String})`;
	}
	return "0";
}

export function previewQuery(rule: Pick<SpamFilterRuleInput, "signal" | "conditions">, now: Date, tracesTable: string = OTEL_TABLES.traces): Bound {
	const params: Record<string, unknown> = {
		from: Math.floor((now.getTime() - PREVIEW_WINDOW_MINUTES * 60_000) / 1000),
		to: Math.floor(now.getTime() / 1000),
	};
	const match = rule.conditions.map((c, i) => conditionSql(c, rule.signal, i, params)).join(" AND ") || "0";
	const t = rule.signal === "spans" ? { ...TABLES.spans, tables: [tracesTable] } : TABLES[rule.signal];
	const per = Math.floor(PREVIEW_SAMPLE_ROWS / t.tables.length);
	params.cap = per;
	const parts = t.tables.map(
		(table) => `SELECT toUInt8(${match}) AS m, toUInt8(${t.error}) AS e FROM ${table}
WHERE ${t.time} >= toDateTime({from:UInt32}) AND ${t.time} < toDateTime({to:UInt32})
LIMIT {cap:UInt32}`
	);
	return {
		sql: `SELECT count() AS scanned, countIf(m = 1) AS matched, countIf(m = 1 AND e = 1) AS matchedErrors
FROM (${parts.join("\nUNION ALL\n")})`,
		params,
	};
}

export type SpamFilterPreview = {
	windowMinutes: number;
	/** Records read; equal to sampleLimit when the hour held more. */
	scanned: number;
	sampleLimit: number;
	capped: boolean;
	matched: number;
	matchedErrors: number;
	/** What the rule would remove from that sample, after keep errors and sampling. */
	wouldDrop: number;
};

type Read = (sql: string, params: Record<string, unknown>, databaseConfigId: string) => Promise<Record<string, unknown>[]>;

const read: Read = async (sql, params, databaseConfigId) => {
	const { data, err } = await connectorReadDataCollector(
		{ query: sql, query_params: params, clickhouse_settings: { max_execution_time: PREVIEW_SECONDS, readonly: "1" } } as never,
		"query",
		databaseConfigId
	);
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error("preview read failed");
	}
	return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
};

/** The tenant's trace table (a self-hosted source may name its own). */
async function resolveTracesTable(databaseConfigId: string): Promise<string> {
	const { tracesTableRef } = await import("@/lib/platform/traces/clickhouse-read");
	return tracesTableRef(databaseConfigId).catch(() => OTEL_TABLES.traces);
}

const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) && n > 0 ? n : 0;
};

export async function previewSpamFilter(databaseConfigId: string, rule: SpamFilterRuleInput, now = new Date(), run: Read = read): Promise<SpamFilterPreview> {
	const q = previewQuery(rule, now, rule.signal === "spans" ? await resolveTracesTable(databaseConfigId) : undefined);
	const [row] = await run(q.sql, q.params, databaseConfigId);
	const scanned = num(row?.scanned);
	const matched = num(row?.matched);
	const matchedErrors = num(row?.matchedErrors);
	const eligible = matched - (rule.keepErrors ? matchedErrors : 0);
	const share = rule.action === "sample" ? 1 - (rule.keepPercent ?? 100) / 100 : 1;
	const sampleLimit = Math.floor(PREVIEW_SAMPLE_ROWS / TABLES[rule.signal].tables.length) * TABLES[rule.signal].tables.length;
	return {
		windowMinutes: PREVIEW_WINDOW_MINUTES,
		scanned,
		sampleLimit,
		capped: scanned >= sampleLimit,
		matched,
		matchedErrors,
		wouldDrop: Math.round(Math.max(0, eligible) * share),
	};
}

// ---- suggestions -------------------------------------------------------------

/** Routes and names that look like health checks, readiness probes and scrapes. */
const HEALTH = /(^|[/\s.:_-])(health|healthz|healthcheck|health-check|health_check|ready|readyz|readiness|live|livez|liveness|ping|heartbeat|status|metrics)([/\s.:_?-]|$)/i;
export const looksLikeHealthCheck = (text: string) => !!text && HEALTH.test(text);

export type SpamFilterSuggestion = {
	kind: "health_check" | "noisy_span" | "debug_logs";
	signal: SpamFilterSignal;
	service: string;
	/** The span name, route or level the suggestion is about. */
	label: string;
	count: number;
	/** Share of what was read in the window. */
	share: number;
	/** A rule to start from: monitor mode, so it drops nothing until turned on. */
	rule: SpamFilterRuleInput;
};

export function suggestionQueries(now: Date, tracesTable: string = OTEL_TABLES.traces): { spans: Bound; logs: Bound } {
	const params = {
		from: Math.floor((now.getTime() - PREVIEW_WINDOW_MINUTES * 60_000) / 1000),
		to: Math.floor(now.getTime() / 1000),
		cap: PREVIEW_SAMPLE_ROWS,
		top: 40,
	};
	return {
		spans: {
			sql: `SELECT service, name, route, any(path) AS path, count() AS n, sum(count()) OVER () AS total
FROM (
	SELECT ServiceName AS service, SpanName AS name, SpanAttributes['http.route'] AS route, SpanAttributes['url.path'] AS path
	FROM ${tracesTable}
	WHERE Timestamp >= toDateTime({from:UInt32}) AND Timestamp < toDateTime({to:UInt32})
	LIMIT {cap:UInt32}
)
GROUP BY service, name, route
ORDER BY n DESC
LIMIT {top:UInt32}`,
			params,
		},
		logs: {
			sql: `SELECT service, level, count() AS n, sum(count()) OVER () AS total
FROM (
	SELECT ServiceName AS service, ${LOG_LEVEL} AS level
	FROM ${OTEL_TABLES.logs}
	WHERE Timestamp >= toDateTime({from:UInt32}) AND Timestamp < toDateTime({to:UInt32})
	LIMIT {cap:UInt32}
)
GROUP BY service, level
ORDER BY n DESC
LIMIT {top:UInt32}`,
			params,
		},
	};
}

const clip = (s: string) => s.slice(0, 256);

/** The suggestions from the two reads' rows. Pure; exported for tests. */
export function buildSuggestions(spanRows: Record<string, unknown>[], logRows: Record<string, unknown>[], names: { healthCheck: (label: string) => string; noisy: (label: string) => string; debugLogs: (service: string) => string }): SpamFilterSuggestion[] {
	const out: SpamFilterSuggestion[] = [];
	for (const r of spanRows) {
		const service = clip(String(r.service ?? ""));
		const name = clip(String(r.name ?? ""));
		const route = clip(String(r.route ?? ""));
		const path = clip(String(r.path ?? ""));
		const count = num(r.n);
		const total = num(r.total) || 1;
		if (!count || !service) continue;
		const health = looksLikeHealthCheck(route) || looksLikeHealthCheck(name) || (!route && looksLikeHealthCheck(path));
		const target = route
			? { field: "http.route" as const, op: "equals" as const, value: route }
			: health && path && looksLikeHealthCheck(path)
				? { field: "url.path" as const, op: "equals" as const, value: path }
				: name
					? { field: "span.name" as const, op: "equals" as const, value: name }
					: null;
		if (!target) continue;
		const label = route || (target.field === "url.path" ? path : name);
		// Health checks are dropped outright; another source only when it is a large share.
		if (!health && count / total < 0.1) continue;
		out.push({
			kind: health ? "health_check" : "noisy_span",
			signal: "spans",
			service,
			label,
			count,
			share: count / total,
			rule: {
				name: clip((health ? names.healthCheck(label) : names.noisy(label)).slice(0, 80)).slice(0, 80),
				signal: "spans",
				conditions: [{ field: "service.name", op: "equals", value: service }, target],
				action: health ? "drop" : "sample",
				...(health ? {} : { keepPercent: 10 }),
				keepErrors: true,
				mode: "monitor",
				enabled: true,
			},
		});
	}
	for (const r of logRows) {
		const service = clip(String(r.service ?? ""));
		const level = num(r.level);
		const count = num(r.n);
		const total = num(r.total) || 1;
		// TRACE and DEBUG lines only.
		if (!service || !count || !level || level > SEVERITY_RANGES.DEBUG[1]) continue;
		out.push({
			kind: "debug_logs",
			signal: "logs",
			service,
			label: level <= SEVERITY_RANGES.TRACE[1] ? "TRACE" : "DEBUG",
			count,
			share: count / total,
			rule: {
				name: names.debugLogs(service).slice(0, 80),
				signal: "logs",
				conditions: [
					{ field: "service.name", op: "equals", value: service },
					{ field: "severity", op: "at_most", value: "DEBUG" },
				],
				action: "drop",
				keepErrors: true,
				mode: "monitor",
				enabled: true,
			},
		});
	}
	// One suggestion per service and target; the biggest first.
	const seen = new Set<string>();
	return out
		.sort((a, b) => (a.kind === "health_check" ? 0 : 1) - (b.kind === "health_check" ? 0 : 1) || b.count - a.count)
		.filter((s) => {
			const key = `${s.signal}|${s.service}|${s.kind === "debug_logs" ? "" : s.label}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		})
		.slice(0, SUGGESTION_LIMIT);
}

export async function spamFilterSuggestions(
	databaseConfigId: string,
	names: Parameters<typeof buildSuggestions>[2],
	now = new Date(),
	run: Read = read
): Promise<SpamFilterSuggestion[]> {
	const q = suggestionQueries(now, await resolveTracesTable(databaseConfigId));
	const [spans, logs] = await Promise.all([
		run(q.spans.sql, q.spans.params, databaseConfigId).catch(() => []),
		run(q.logs.sql, q.logs.params, databaseConfigId).catch(() => []),
	]);
	return buildSuggestions(spans, logs, names);
}
