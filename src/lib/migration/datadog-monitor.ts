import getMessage from "@/constants/messages";
import { QUERY_THRESHOLD_OPS, QUERY_THRESHOLD_REDUCERS, QUERY_THRESHOLD_LIMITS, type QueryThresholdOp } from "@/lib/alerts/rules/query-threshold-shared";
import { Unmapped, countQuery, newContext, translateDatadogQuery, type Note } from "@/lib/migration/datadog-query";
import { metricFamily } from "@/lib/migration/datadog-metrics";
import type { Detected, MigratedQuery, MonitorItem, RuleDraft, SloDraft, SloItem } from "@/lib/migration/types";

// SHIELD: migration — Datadog monitors as alert rules, and Datadog SLOs as
// Shield360 SLOs.
//
// A metric monitor
//     avg(last_5m):avg:system.cpu.user{env:prod} by {host} > 90
// becomes a query-threshold rule (lib/alerts/rules/query-threshold.ts): the
// metric query as PromQL read over the window at one-minute steps, reduced
// the way the monitor's time aggregation reduces it (avg, sum, min, max), and
// compared with the critical threshold. A warning threshold becomes a second
// rule at warning severity. Log and trace-analytics count monitors become the
// same rule over log_records_total and spans_total. renotify_interval
// becomes the cooldown.
//
// A metric SLO that is a service's good requests out of all of them (trace
// hits minus errors over hits) becomes an availability SLO; a time-slice SLO
// on a service's latency percentile becomes a latency SLO. Monitor-based SLOs
// and anything else are listed with the reason. Pure.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 500): string => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const m = () => getMessage();

const WINDOW_UNITS: Record<string, number> = { m: 1, h: 60, d: 1_440, w: 10_080 };
const METRIC_MONITOR = /^\s*([a-z_]+)\(\s*last_(\d+)([mhdw])\s*\)\s*:\s*([\s\S]+?)\s*(>=|<=|>|<|==|!=)\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/;
const EVENT_MONITOR = /^\s*(logs|trace-analytics|spans)\(\s*"((?:[^"\\]|\\.)*)"\s*\)((?:\s*\.\s*[a-z_]+\([^)]*\))*)\s*(>=|<=|>|<|==|!=)\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/;
const MONITOR_TYPES_METRIC = new Set(["metric alert", "query alert"]);
const MONITOR_TYPES_EVENT = new Set(["log alert", "trace-analytics alert", "apm alert"]);

const UNSUPPORTED_MONITORS: Record<string, () => string> = {
	"service check": () => m().MIG_REASON_MONITOR_SERVICE_CHECK,
	"process alert": () => m().MIG_REASON_MONITOR_PROCESS,
	composite: () => m().MIG_REASON_MONITOR_COMPOSITE,
	"synthetics alert": () => m().MIG_REASON_MONITOR_SYNTHETICS,
	"slo alert": () => m().MIG_REASON_MONITOR_SLO,
	"event alert": () => m().MIG_REASON_MONITOR_EVENTS,
	"event-v2 alert": () => m().MIG_REASON_MONITOR_EVENTS,
	"rum alert": () => m().MIG_REASON_MONITOR_RUM,
};

type Parsed = { expr: string; reduce: string; windowMinutes: number; op: QueryThresholdOp; threshold: number; notes: Note[]; original: string; metrics: string[]; grouped: boolean };

function windowMinutes(n: string, unit: string): number {
	const minutes = Number(n) * (WINDOW_UNITS[unit] ?? 1);
	if (!Number.isFinite(minutes) || minutes < 1 || minutes > QUERY_THRESHOLD_LIMITS.maxWindowMinutes) throw new Unmapped(m().MIG_REASON_MONITOR_WINDOW(`${n}${unit}`), false);
	return minutes;
}

/** A metric monitor's query: time aggregation, window, metric query, comparison. */
export function parseMetricMonitor(query: string): Parsed {
	const text = query.trim();
	if (/^(pct_)?change\(/.test(text)) throw new Unmapped(m().MIG_REASON_MONITOR_CHANGE);
	const match = METRIC_MONITOR.exec(text);
	if (!match) throw new Unmapped(m().MIG_REASON_MONITOR_QUERY);
	const [, timeAgg, n, unit, metricQuery, op, threshold] = match;
	if (!(QUERY_THRESHOLD_REDUCERS as readonly string[]).includes(timeAgg)) throw new Unmapped(m().MIG_REASON_MONITOR_TIME_AGG(timeAgg));
	const minutes = windowMinutes(n, unit);
	const t = translateDatadogQuery(metricQuery, { windowSeconds: 60 });
	return { expr: t.expr, reduce: timeAgg, windowMinutes: minutes, op: op as QueryThresholdOp, threshold: Number(threshold), notes: t.notes, original: metricQuery, metrics: t.metrics, grouped: / by \{/.test(metricQuery) };
}

/** A log or trace-analytics count monitor. */
export function parseEventMonitor(query: string): Parsed {
	const match = EVENT_MONITOR.exec(query.trim());
	if (!match) throw new Unmapped(m().MIG_REASON_MONITOR_QUERY);
	const [, kind, rawSearch, chain, op, threshold] = match;
	const search = rawSearch.replace(/\\"/g, '"');
	const methods = Array.from(chain.matchAll(/\.\s*([a-z_]+)\(([^)]*)\)/g)).map((x) => ({ name: x[1], args: x[2].split(",").map((a) => a.trim().replace(/^["']|["']$/g, "")) }));
	let minutes = 5;
	const groupBy: string[] = [];
	for (const method of methods) {
		if (method.name === "index") continue;
		if (method.name === "rollup") {
			if (method.args[0] !== "count") throw new Unmapped(m().MIG_REASON_AGGREGATION(method.args[0] || "?"));
		} else if (method.name === "by") groupBy.push(...method.args.flatMap((a) => a.split(",")).map((a) => a.trim()).filter(Boolean));
		else if (method.name === "last") {
			const w = /^(\d+)([mhdw])$/.exec(method.args[0] || "");
			if (!w) throw new Unmapped(m().MIG_REASON_MONITOR_WINDOW(method.args[0] || "?"), false);
			minutes = windowMinutes(w[1], w[2]);
		} else throw new Unmapped(m().MIG_REASON_FUNCTION(method.name));
	}
	const ctx = newContext({ windowSeconds: 60 });
	const source = kind === "logs" ? "logs" : "spans";
	const expr = countQuery(source, search, groupBy, ctx, true);
	return { expr, reduce: "sum", windowMinutes: minutes, op: op as QueryThresholdOp, threshold: Number(threshold), notes: ctx.notes, original: `${kind}("${search}")`, metrics: [], grouped: groupBy.length > 0 };
}

function cooldownOf(options: Obj): number | undefined {
	const renotify = num(options.renotify_interval);
	if (renotify === null || renotify <= 0) return undefined;
	// Alert rules repeat at most every 5 minutes, and at least once a week.
	return Math.max(5, Math.min(10_080, Math.round(renotify)));
}

/** A Datadog monitor as rule drafts. */
export function planMonitor(raw: Obj, index: number, detected: Detected): MonitorItem {
	const id = `mon-${index}`;
	const name = str(raw.name, 120) || m().MIG_UNTITLED_MONITOR(index + 1);
	const type = str(raw.type, 40) || "metric alert";
	const query = str(raw.query, 4_000);
	const options = isObj(raw.options) ? raw.options : {};
	const base = { id, name, originalType: type, original: query, rules: [] as RuleDraft[] };
	const unsupported = UNSUPPORTED_MONITORS[type];
	if (unsupported) return { ...base, status: "unsupported", query: null, notes: [], reason: unsupported() };
	if (!MONITOR_TYPES_METRIC.has(type) && !MONITOR_TYPES_EVENT.has(type)) return { ...base, status: "unsupported", query: null, notes: [], reason: m().MIG_REASON_MONITOR_TYPE(type) };

	let parsed: Parsed;
	try {
		parsed = MONITOR_TYPES_EVENT.has(type) ? parseEventMonitor(query) : parseMetricMonitor(query);
	} catch (err) {
		if (!(err instanceof Unmapped)) throw err;
		const q: MigratedQuery = { name: "q1", original: query, expr: null, reason: err.reason, aiCandidate: err.aiCandidate };
		return { ...base, status: "unsupported", query: q, notes: [], reason: err.reason };
	}
	for (const metric of parsed.metrics) {
		const family = metricFamily(metric);
		if (family === "host") detected.hostMetrics = true;
		if (family === "apm") detected.apm = true;
	}
	if (type === "log alert") detected.logs = true;
	return monitorRules(base, parsed, options);
}

/** The rules of a monitor whose query is now PromQL (also after an AI translation of it). */
export function monitorRules(base: Pick<MonitorItem, "id" | "name" | "originalType" | "original">, parsed: Parsed, options: Obj, ai = false): MonitorItem {
	const notes = parsed.notes.map((n) => n.text);
	const thresholds = isObj(options.thresholds) ? options.thresholds : {};
	const critical = num(thresholds.critical) ?? parsed.threshold;
	const warning = num(thresholds.warning);
	if (num(thresholds.critical_recovery) !== null || num(thresholds.warning_recovery) !== null) notes.push(m().MIG_NOTE_RECOVERY);
	if (options.notify_no_data === true) notes.push(m().MIG_NOTE_NO_DATA);
	if (num(options.evaluation_delay)) notes.push(m().MIG_NOTE_EVALUATION_DELAY);
	if (parsed.grouped) notes.push(m().MIG_NOTE_MULTI_ALERT);
	notes.push(m().MIG_NOTE_CHANNELS);
	const cooldownMinutes = cooldownOf(options);
	const params = (threshold: number) => ({ expr: parsed.expr, reduce: parsed.reduce, windowMinutes: parsed.windowMinutes, op: parsed.op, threshold });
	const rules: RuleDraft[] = [{ name: base.name.slice(0, 120), type: "query_threshold", severity: "critical", params: params(critical), ...(cooldownMinutes ? { cooldownMinutes } : {}) }];
	if (warning !== null && warning !== critical) {
		rules.push({ name: m().MIG_WARNING_RULE_NAME(base.name).slice(0, 120), type: "query_threshold", severity: "warning", params: params(warning), ...(cooldownMinutes ? { cooldownMinutes } : {}) });
	}
	const approximate = parsed.notes.some((n) => n.approximate);
	return {
		...base,
		status: ai || approximate ? "review" : "ok",
		query: { name: "q1", original: parsed.original, expr: parsed.expr, ...(ai ? { ai: true } : {}) },
		rules,
		notes: Array.from(new Set(notes)),
	};
}

/** The monitor again, its query replaced by an AI translation (already validated by the caller). */
export function monitorWithAiQuery(raw: Obj, index: number, expr: string): MonitorItem | null {
	const query = str(raw.query, 4_000);
	const type = str(raw.type, 40) || "metric alert";
	const head = METRIC_MONITOR.exec(query.trim()) ?? EVENT_MONITOR.exec(query.trim());
	const tail = /(>=|<=|>|<|==|!=)\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/.exec(query.trim());
	if (!tail) return null;
	const window = /last_(\d+)([mhdw])|last\("(\d+)([mhdw])"\)/.exec(query);
	let minutes = 5;
	try {
		if (window) minutes = windowMinutes(window[1] ?? window[3], window[2] ?? window[4]);
	} catch {
		return null;
	}
	const timeAgg = head && METRIC_MONITOR.test(query.trim()) ? head[1] : "sum";
	const reduce = (QUERY_THRESHOLD_REDUCERS as readonly string[]).includes(timeAgg) ? timeAgg : "avg";
	const options = isObj(raw.options) ? raw.options : {};
	const base = { id: `mon-${index}`, name: str(raw.name, 120) || m().MIG_UNTITLED_MONITOR(index + 1), originalType: type, original: query };
	const parsed: Parsed = { expr, reduce, windowMinutes: minutes, op: tail[1] as QueryThresholdOp, threshold: Number(tail[2]), notes: [], original: query, metrics: [], grouped: / by \{|\.by\(/.test(query) };
	if (!(QUERY_THRESHOLD_OPS as readonly string[]).includes(parsed.op)) return null;
	return monitorRules(base, parsed, options, true);
}

// ----------------------------------------------------------------- SLOs

const HITS = /trace\.([\w.]+?)\.hits\{([^}]*)\}/;
const ERRORS = /trace\.([\w.]+?)\.errors\{([^}]*)\}/;

function serviceOf(scope: string, tags: string[]): string | null {
	const fromScope = /(?:^|[,\s])service:([^,\s}]+)/.exec(scope);
	if (fromScope) return fromScope[1];
	const tag = tags.find((t) => t.startsWith("service:"));
	return tag ? tag.slice("service:".length) : null;
}

function targetOf(raw: Obj, notes: string[]): { target: number; windowDays: 7 | 28 | 30 } | null {
	const thresholds = arr(raw.thresholds).filter(isObj);
	const pick = thresholds.find((t) => t.timeframe === "30d") ?? thresholds.find((t) => t.timeframe === "7d") ?? thresholds.find((t) => t.timeframe === "90d") ?? thresholds[0];
	if (!pick) return null;
	const target = num(pick.target);
	if (target === null || target < 50 || target > 99.999) return null;
	const timeframe = str(pick.timeframe, 8);
	if (timeframe === "90d") notes.push(m().MIG_NOTE_SLO_90D);
	return { target: Math.round(target * 1000) / 1000, windowDays: timeframe === "7d" ? 7 : 30 };
}

/** A Datadog SLO as an SLO draft. */
export function planSlo(raw: Obj, index: number): SloItem {
	const id = `slo-${index}`;
	const name = str(raw.name, 120) || m().MIG_UNTITLED_SLO(index + 1);
	const type = str(raw.type, 40) || "metric";
	const tags = arr(raw.tags).map((t) => str(t, 200)).filter(Boolean);
	const description = str(raw.description, 500);
	const notes: string[] = [];
	const base = { id, name, originalType: type, slo: null };
	if (type === "monitor") return { ...base, original: JSON.stringify(arr(raw.monitor_ids).slice(0, 20)), status: "unsupported", notes, reason: m().MIG_REASON_SLO_MONITOR };
	const target = targetOf(raw, notes);
	if (type === "metric") {
		const q = isObj(raw.query) ? raw.query : {};
		const numerator = str(q.numerator, 2_000);
		const denominator = str(q.denominator, 2_000);
		const original = `(${numerator}) / (${denominator})`;
		const hits = HITS.exec(denominator);
		const errors = ERRORS.exec(numerator);
		const hitsInNumerator = HITS.exec(numerator);
		if (!hits || !hitsInNumerator || !errors || !/-/.test(numerator)) return { ...base, original, status: "unsupported", notes, reason: m().MIG_REASON_SLO_RATIO };
		const service = serviceOf(hits[2], tags);
		if (!service) return { ...base, original, status: "unsupported", notes, reason: m().MIG_REASON_SLO_SERVICE };
		if (!target) return { ...base, original, status: "unsupported", notes, reason: m().MIG_REASON_SLO_TARGET };
		notes.push(m().MIG_NOTE_SLO_AVAILABILITY(service));
		const slo: SloDraft = { name, description, service, indicator: "availability", latencyThresholdMs: null, target: target.target, windowDays: target.windowDays };
		return { ...base, original, status: "ok", slo, notes };
	}
	if (type === "time_slice") {
		const spec = isObj(raw.sli_specification) && isObj(raw.sli_specification.time_slice) ? raw.sli_specification.time_slice : {};
		const queryObj = isObj(spec.query) ? spec.query : {};
		const queries = arr(queryObj.queries).filter(isObj);
		const text = queries.map((x) => str(x.query, 2_000)).join(", ");
		const comparator = str(spec.comparator, 4);
		const threshold = num(spec.threshold);
		const original = `${text} ${comparator} ${threshold ?? ""}`.trim();
		const latency = /^p(\d{1,2}):trace\.[\w.]+?\.duration\{([^}]*)\}/.exec(text) ?? /trace\.[\w.]+?\.duration\.by\.(?:resource_)?service\.(\d{1,2})p\{([^}]*)\}/.exec(text);
		if (!latency || threshold === null || (comparator !== "<" && comparator !== "<=")) return { ...base, original, status: "unsupported", notes, reason: m().MIG_REASON_SLO_TIME_SLICE };
		const service = serviceOf(latency[2], tags);
		if (!service) return { ...base, original, status: "unsupported", notes, reason: m().MIG_REASON_SLO_SERVICE };
		if (!target) return { ...base, original, status: "unsupported", notes, reason: m().MIG_REASON_SLO_TARGET };
		notes.push(m().MIG_NOTE_SLO_LATENCY(latency[1]));
		const ms = Math.round(threshold * 1000);
		if (ms < 1 || ms > 600_000) return { ...base, original, status: "unsupported", notes, reason: m().MIG_REASON_SLO_TIME_SLICE };
		const slo: SloDraft = { name, description, service, indicator: "latency", latencyThresholdMs: ms, target: target.target, windowDays: target.windowDays };
		// Datadog counts good minutes; Shield360 counts good requests.
		return { ...base, original, status: "review", slo, notes: [...notes, m().MIG_NOTE_SLO_TIME_SLICE] };
	}
	return { ...base, original: type, status: "unsupported", notes, reason: m().MIG_REASON_SLO_TYPE(type) };
}
