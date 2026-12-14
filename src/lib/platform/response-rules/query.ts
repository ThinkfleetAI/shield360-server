import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { traceIdOf } from "@/lib/platform/collector/trace-ids";
import type { ResponseGroup, ResponseTrigger } from "@/lib/platform/response-rules/shared";

// SHIELD: response rules — the window reads. Pure: builds SQL and reads rows.
//
// Prod ClickHouse is small, so one environment's rules share their reads: one
// query per kind of target in use (client address or network owner over the
// Edge request spans, agent key over Edge's AI usage events), whatever the
// number of rules. Each (trigger, window) pair is one column, the scan covers
// the longest window only, few columns are read, groups below every
// threshold are dropped in HAVING, and the answer is capped.

// SHIELD: RASP triggers — runtime attacks per client address. RASP events
// carry their request's trace id but no client address, and live in the
// shared collector table; Edge request spans (with the address) live in the
// environment's own traces table. Two bounded reads, the small RASP side
// first (buildRaspTraceQuery: the window's findings grouped by trace, capped
// at MAX_RASP_TRACES), then only the Edge spans of those traces
// (buildTraceTargetQuery: TraceId IN the list, a few columns, capped), joined
// here (combineRaspRows). A finding whose trace has no Edge request span (an
// app not behind Edge) has no address: it is counted as unattributed in the
// row's summary and never becomes a target, so nothing is blocked for it.

// SHIELD: threshold scope — a column may count only some apps (the request
// span's shield360.rasp.app) and first path segments (shield360.edge.path),
// as bound array parameters (a{i}, p{i}) in that column's own condition; the
// read stays one per kind of target, with the same window, HAVING and cap.
// RASP findings are scoped through their trace's Edge span (combineRaspRows).
export type MetricColumn = { alias: string; trigger: ResponseTrigger; windowSeconds: number; minThreshold: number; filter: string[]; apps: string[]; paths: string[] };
export type Built = { sql: string; params: Record<string, unknown> };

export const MAX_GROUPS = 200;
export const QUERY_SETTINGS = { max_execution_time: 10 };
export const EDGE_USAGE_EVENT = "shield360.edge.ai.usage";
const EDGE_EVENT = "shield360.edge.event";

const attr = (key: string) => `SpanAttributes['${key}']`;
const STATUS = attr("http.response.status_code");
const PATH = attr("shield360.edge.path");
const APP = attr("shield360.rasp.app");

/** The target of a request span. A full address where Edge reports one, else its network. */
const GROUP_SQL: Record<Exclude<ResponseGroup, "agent_key">, string> = {
	client_ip: `if(${attr("shield360.edge.client.ip")} != '', ${attr("shield360.edge.client.ip")}, ${attr("shield360.edge.client.network")})`,
	asn: attr("shield360.edge.as.number"),
};

/** One trigger counted over one window (`w` is the window's start condition). */
function metricSql(trigger: ResponseTrigger, w: string, filterParam: string | null = null): string {
	switch (trigger) {
		case "request_rate":
			return `countIf(${w})`;
		case "path_scan":
			// Edge reports each path's first segment (/wp-admin, /.env): a scanner walks many.
			return `uniqExactIf(${PATH}, ${w} AND ${STATUS} = '404')`;
		case "auth_failures":
			// Refusals from the app itself, not Edge's own 403s.
			return `countIf(${w} AND ${STATUS} IN ('401', '403') AND ${attr("shield360.edge.answered")} = 'false')`;
		case "error_spike":
			return `countIf(${w} AND toUInt16OrZero(${STATUS}) >= 500)`;
		case "waf_matches": {
			// SHIELD: RASP triggers — narrowed to the WAF categories named (the event's shield360.edge.waf.attacks).
			const only = filterParam ? ` AND hasAny(splitByChar(',', a['shield360.edge.waf.attacks']), {${filterParam}:Array(String)})` : "";
			return `sumIf(arrayCount((n, a) -> n = '${EDGE_EVENT}' AND startsWith(a['shield360.edge.rule'], 'waf.')${only}, Events.Name, Events.Attributes), ${w})`;
		}
		case "rasp_attacks":
			// Counted from RASP events (combineRaspRows), never from the request spans.
			throw new Error("rasp_attacks is read from RASP events");
		case "ai_tokens":
			return `sumIf(toUInt64OrZero(ev_attrs['gen_ai.usage.input_tokens']) + toUInt64OrZero(ev_attrs['gen_ai.usage.output_tokens']), ${w})`;
	}
}

/** The distinct (trigger, window) columns rules need, each with the lowest threshold that uses it. */
export function metricColumns(rules: { trigger: ResponseTrigger; windowSeconds: number; threshold: number; filter?: string[]; apps?: string[]; paths?: string[] }[]): MetricColumn[] {
	const by = new Map<string, MetricColumn>();
	for (const r of rules) {
		const filter = Array.from(new Set(r.filter ?? [])).sort();
		const apps = Array.from(new Set(r.apps ?? [])).sort();
		const paths = Array.from(new Set(r.paths ?? [])).sort();
		const key = columnKey(r.trigger, r.windowSeconds, filter, apps, paths);
		const have = by.get(key);
		if (have) have.minThreshold = Math.min(have.minThreshold, r.threshold);
		else by.set(key, { alias: `m${by.size}`, trigger: r.trigger, windowSeconds: r.windowSeconds, minThreshold: r.threshold, filter, apps, paths });
	}
	return Array.from(by.values());
}

/** SHIELD: RASP triggers — a column is one trigger, window and filter. */
export const columnKey = (trigger: ResponseTrigger, windowSeconds: number, filter: readonly string[] = [], apps: readonly string[] = [], paths: readonly string[] = []) => {
	const list = (v: readonly string[]) => Array.from(new Set(v)).sort().join(",");
	return `${trigger}:${windowSeconds}:${list(filter)}:${list(apps)}:${list(paths)}`;
};

/** A column's window start, and its scope (apps, first path segments) when it has one. */
function windowCondition(i: number, c?: MetricColumn, ts = "Timestamp"): string {
	let w = `${ts} >= toDateTime64({s${i}:UInt64}, 9)`;
	if (c?.apps.length) w += ` AND ${APP} IN {a${i}:Array(String)}`;
	if (c?.paths.length) w += ` AND ${PATH} IN {p${i}:Array(String)}`;
	return w;
}

function windowParams(columns: MetricColumn[], now: Date) {
	const end = Math.ceil(now.getTime() / 1000);
	const params: Record<string, unknown> = { end };
	columns.forEach((c, i) => {
		params[`s${i}`] = end - c.windowSeconds;
		params[`t${i}`] = c.minThreshold;
		if (c.filter.length) params[`k${i}`] = c.filter;
		if (c.apps.length) params[`a${i}`] = c.apps;
		if (c.paths.length) params[`p${i}`] = c.paths;
	});
	const longest = Math.max(...columns.map((c) => c.windowSeconds));
	params.start = end - longest;
	return params;
}

/** The read over Edge request spans, grouped by client address or network owner. */
export function buildRequestQuery(table: string, group: "client_ip" | "asn", columns: MetricColumn[], now: Date): Built {
	if (!columns.length) throw new Error("no columns");
	const params = windowParams(columns, now);
	if (columns.some((c) => c.trigger === "rasp_attacks")) throw new Error("rasp_attacks is read from RASP events");
	const metrics = columns.map((c, i) => `${metricSql(c.trigger, windowCondition(i, c), c.filter.length ? `k${i}` : null)} AS ${c.alias}`);
	const having = columns.map((c, i) => `${c.alias} >= {t${i}:Float64}`).join(" OR ");
	const sql = `SELECT ${GROUP_SQL[group]} AS target, ${metrics.join(", ")},
		count() AS requests, countIf(${STATUS} = '404') AS not_found, countIf(${STATUS} IN ('401', '403')) AS denied,
		countIf(toUInt16OrZero(${STATUS}) >= 500) AS errors,
		sum(arrayCount((n, a) -> n = '${EDGE_EVENT}' AND startsWith(a['shield360.edge.rule'], 'waf.'), Events.Name, Events.Attributes)) AS waf,
		uniqExact(${PATH}) AS paths, any(${attr("shield360.edge.client.kind")}) AS kind, any(${attr("shield360.edge.geo.country")}) AS country,
		any(${attr("shield360.edge.as.number")}) AS asn
		FROM ${table}
		WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)
			AND ${attr("shield360.edge.request_id")} != ''
		GROUP BY target HAVING target != '' AND (${having})
		ORDER BY requests DESC LIMIT ${MAX_GROUPS}`;
	return { sql, params };
}

/** The read over Edge's AI usage events, grouped by agent key. */
export function buildAgentKeyQuery(table: string, columns: MetricColumn[], now: Date): Built {
	if (!columns.length) throw new Error("no columns");
	const params = windowParams(columns, now);
	const metrics = columns.map((c, i) => `${metricSql(c.trigger, windowCondition(i, c, "ev_ts"))} AS ${c.alias}`);
	const having = columns.map((c, i) => `${c.alias} >= {t${i}:Float64}`).join(" OR ");
	const sql = `SELECT ev_attrs['shield360.agent.model_key'] AS target, ${metrics.join(", ")}, count() AS requests,
		sum(toFloat64OrZero(ev_attrs['shield360.edge.cost_usd'])) AS cost_usd
		FROM ${table} ARRAY JOIN Events.Timestamp AS ev_ts, Events.Name AS ev_name, Events.Attributes AS ev_attrs
		WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)
			AND has(Events.Name, '${EDGE_USAGE_EVENT}') AND ev_name = '${EDGE_USAGE_EVENT}'
		GROUP BY target HAVING target != '' AND (${having})
		ORDER BY requests DESC LIMIT ${MAX_GROUPS}`;
	return { sql, params };
}

// ------------------------------------------------- SHIELD: RASP triggers

/** RASP findings read per run: the busiest traces of the window. */
export const MAX_RASP_TRACES = 2000;
/** An Edge request span starts before the RASP finding of the same request: the span read starts this much earlier. */
export const EDGE_SPAN_LEAD_SECONDS = 60;

/** The small side first: the window's RASP findings, per trace and attack type, tenant-scoped. */
export function buildRaspTraceQuery(tenantId: string, columns: MetricColumn[], now: Date): Built {
	const rasp = columns.filter((c) => c.trigger === "rasp_attacks");
	if (!rasp.length) throw new Error("no columns");
	const end = Math.ceil(now.getTime() / 1000);
	const start = end - Math.max(...rasp.map((c) => c.windowSeconds));
	// Only the types some column counts (an empty filter: every request-time type).
	const types = rasp.some((c) => !c.filter.length) ? null : Array.from(new Set(rasp.flatMap((c) => c.filter))).sort();
	const params: Record<string, unknown> = { start, end, ...(types ? { types } : {}) };
	const sql = `SELECT trace_id, attack, sum(count) AS findings, toUInt64(toUnixTimestamp(max(occurred_at))) AS at
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL
		WHERE ${tenantPredicate(tenantId)} AND occurred_at >= toDateTime({start:UInt64}) AND occurred_at <= toDateTime({end:UInt64})
			AND attack != 'baseline'${types ? " AND attack IN {types:Array(String)}" : ""}
		GROUP BY trace_id, attack
		ORDER BY findings DESC LIMIT ${MAX_RASP_TRACES}`;
	return { sql, params };
}

/** Then only those traces' Edge request spans: the client address (or network owner) of each. */
export function buildTraceTargetQuery(table: string, group: "client_ip" | "asn", traceIds: string[], now: Date, windowSeconds: number): Built | null {
	const ids = Array.from(new Set(traceIds.map(traceIdOf).filter((t): t is string => !!t))).slice(0, MAX_RASP_TRACES);
	if (!ids.length) return null;
	const end = Math.ceil(now.getTime() / 1000);
	const params = { start: end - windowSeconds - EDGE_SPAN_LEAD_SECONDS, end, traces: ids };
	const sql = `SELECT TraceId AS trace, any(${GROUP_SQL[group]}) AS target, any(${APP}) AS app, any(${PATH}) AS path, any(${attr("shield360.edge.client.kind")}) AS kind,
		any(${attr("shield360.edge.geo.country")}) AS country, any(${attr("shield360.edge.as.number")}) AS asn
		FROM ${table}
		WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)
			AND ${attr("shield360.edge.request_id")} != '' AND TraceId IN {traces:Array(String)}
		GROUP BY trace LIMIT ${MAX_RASP_TRACES}`;
	return { sql, params };
}

/**
 * The two reads joined: per target, each rasp_attacks column's findings in
 * its own window and filter. Findings with no Edge request span have no
 * address: they are summed as `unattributed` on every row (and on none as a
 * target). Rows below every threshold are dropped; at most MAX_GROUPS.
 */
export function combineRaspRows(findings: Record<string, unknown>[], spans: Record<string, unknown>[], columns: MetricColumn[], now: Date): WindowRow[] {
	const rasp = columns.filter((c) => c.trigger === "rasp_attacks");
	const end = Math.ceil(now.getTime() / 1000);
	const where = new Map<string, { target: string; labels: Record<string, string>; app: string; path: string }>();
	for (const s of spans) {
		const trace = traceIdOf(s.trace);
		const target = typeof s.target === "string" ? s.target.slice(0, 80) : "";
		if (!trace || !target) continue;
		const labels: Record<string, string> = {};
		for (const k of ["kind", "country", "asn"]) if (typeof s[k] === "string" && s[k]) labels[k] = (s[k] as string).slice(0, 64);
		where.set(trace, { target, labels, app: typeof s.app === "string" ? s.app : "", path: typeof s.path === "string" ? s.path : "" });
	}
	const rows = new Map<string, WindowRow>();
	const traces = new Map<string, Set<string>>();
	let unattributed = 0;
	for (const f of findings) {
		const n = Number(f.findings) || 0;
		const at = Number(f.at) || 0;
		const attack = String(f.attack ?? "");
		const hit = where.get(traceIdOf(f.trace_id) ?? "");
		if (!hit) {
			unattributed += n;
			continue;
		}
		let row = rows.get(hit.target);
		if (!row) {
			row = { target: hit.target, metrics: Object.fromEntries(rasp.map((c) => [c.alias, 0])), summary: { rasp_findings: 0, requests: 0 }, labels: hit.labels };
			rows.set(hit.target, row);
		}
		row.summary.rasp_findings += n;
		const seen = traces.get(hit.target) ?? new Set<string>();
		seen.add(traceIdOf(f.trace_id));
		traces.set(hit.target, seen);
		row.summary.requests = seen.size;
		// SHIELD: threshold scope — a scoped column counts only findings whose request was to its apps and paths.
		for (const c of rasp) if (at >= end - c.windowSeconds && (!c.filter.length || c.filter.includes(attack)) && (!c.apps.length || c.apps.includes(hit.app)) && (!c.paths.length || c.paths.includes(hit.path))) row.metrics[c.alias] += n;
	}
	return Array.from(rows.values())
		.filter((r) => rasp.some((c) => r.metrics[c.alias] >= c.minThreshold))
		.sort((a, b) => b.summary.rasp_findings - a.summary.rasp_findings)
		.slice(0, MAX_GROUPS)
		.map((r) => ({ ...r, summary: { ...r.summary, unattributed } }));
}

/** One target's numbers over the window: each metric column, and the counts the judge reads. */
export type WindowRow = { target: string; metrics: Record<string, number>; summary: Record<string, number>; labels: Record<string, string> };

const SUMMARY_KEYS = ["requests", "not_found", "denied", "errors", "waf", "paths", "cost_usd", "rasp_findings", "unattributed"] as const;

export function toWindowRow(r: Record<string, unknown>, columns: MetricColumn[]): WindowRow {
	const metrics: Record<string, number> = {};
	for (const c of columns) metrics[c.alias] = Number(r[c.alias]) || 0;
	const summary: Record<string, number> = {};
	for (const k of SUMMARY_KEYS) if (r[k] !== undefined) summary[k] = Number(r[k]) || 0;
	const labels: Record<string, string> = {};
	for (const k of ["kind", "country", "asn"]) {
		const v = typeof r[k] === "string" ? (r[k] as string).slice(0, 64) : "";
		if (v) labels[k] = v;
	}
	return { target: String(r.target ?? "").slice(0, 80), metrics, summary, labels };
}
