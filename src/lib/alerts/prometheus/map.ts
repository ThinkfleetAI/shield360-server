import getMessage from "@/constants/messages";
import { formatInfraValue } from "@/lib/alerts/infra-rules/metric";
import { MAX_STREAK } from "@/lib/alerts/rules/hysteresis";
import { SPAN_RULE_LIMITS, type SpanCondition } from "@/lib/alerts/span-rules/fields";
import type { RuleView } from "@/lib/alerts/shared";
import { SHARE_METRICS, type InfraMetric } from "@/lib/infrastructure/sql";
import { PromQlError, formatDuration, parseDuration, parsePromQl, promString, regexAlternatives, regexEscape, type Matcher, type PromNode } from "./promql";

// SHIELD: alerts as code — one Prometheus alerting rule to a Shield360 rule,
// and back.
//
// Only shapes Shield360 can evaluate with the same meaning are mapped:
//
//   span_health (error rate, errors, requests, p95 and average latency),
//   from the OpenTelemetry span-metrics connector's series, which are counted
//   from the same spans Shield360 stores:
//     sum by (service_name) (rate(traces_span_metrics_calls_total{status_code="STATUS_CODE_ERROR"}[5m]))
//       / sum by (service_name) (rate(traces_span_metrics_calls_total[5m])) > 0.05
//     sum(increase(traces_span_metrics_calls_total{service_name="checkout"}[10m])) < 1
//     histogram_quantile(0.95, sum by (le) (rate(traces_span_metrics_duration_milliseconds_bucket[5m]))) > 500
//     sum(rate(…duration_seconds_sum[5m])) / sum(rate(…duration_seconds_count[5m])) > 0.3
//
//   infra_metric (host CPU, memory and disk; container and process memory),
//   from the collector's hostmetrics series, with `for:` as the window every
//   reading must cross the threshold in ("sustained"):
//     1 - avg by (host_name) (system_cpu_utilization{state="idle"}) > 0.9
//     sum by (host_name) (system_memory_utilization{state="used"}) > 0.85
//     max by (host_name) (system_filesystem_utilization) > 0.9
//
// Everything else is refused with a reason. Where a mapping is close but not
// exact (for: as a count of readings, rate × window as a count, × 100 as a
// share) the item carries a note saying so.

/** How often the fast rules are read by default (lib/alerts/rules/fast.ts). */
export const FAST_READING_SEC = 15;

export type PromRuleRaw = {
	alert?: unknown;
	record?: unknown;
	expr?: unknown;
	for?: unknown;
	keep_firing_for?: unknown;
	labels?: unknown;
	annotations?: unknown;
};

export type MappedRule = { ok: true; body: Record<string, unknown>; name: string; summary: string; notes: string[] } | { ok: false; reason: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

class Refuse extends Error {}
const refuse = (reason: string): never => {
	throw new Refuse(reason);
};

// ------------------------------------------------------------------ span metrics

const SPAN_PREFIX = "(?:traces_span_metrics_|traces_spanmetrics_)?";
const CALLS = new RegExp(`^${SPAN_PREFIX}calls(?:_total)?$`);
const DURATION = new RegExp(`^(${SPAN_PREFIX}(?:duration|latency))_(milliseconds|seconds)_(bucket|sum|count)$`);

/** Span-metric labels and the span field each one is. */
const SPAN_LABELS: Record<string, string> = {
	service_name: "service",
	service: "service",
	span_name: "span_name",
	deployment_environment: "environment",
	deployment_environment_name: "environment",
};
const SPAN_FIELD_LABEL: Record<string, string> = { service: "service_name", span_name: "span_name", environment: "deployment_environment" };
const ERROR_STATUS = "STATUS_CODE_ERROR";

type SpanSeries = {
	fn: "rate" | "increase";
	metric: string;
	/** calls: a count of spans; bucket/sum/count: the duration histogram. */
	part: "calls" | "bucket" | "sum" | "count";
	base: string;
	/** Milliseconds per unit of the histogram (1 or 1000). */
	unitMs: number;
	conditions: SpanCondition[];
	error: boolean;
	range: number;
	by: string[];
};

function conditionOf(m: Matcher, field: string): SpanCondition {
	const msg = getMessage();
	if (m.value === "") refuse(msg.PROM_REASON_EMPTY_MATCH(m.label));
	if (m.op === "=" || m.op === "!=") return { field, op: m.op === "=" ? "eq" : "neq", values: [m.value] };
	const values = regexAlternatives(m.value);
	if (!values) return refuse(msg.PROM_REASON_REGEX(m.label));
	if (values.length > SPAN_RULE_LIMITS.maxConditionValues) refuse(msg.PROM_REASON_REGEX(m.label));
	if (values.length === 1) return { field, op: m.op === "=~" ? "eq" : "neq", values };
	return { field, op: m.op === "=~" ? "in" : "not_in", values };
}

function spanSeries(node: PromNode): SpanSeries {
	const m = getMessage();
	if (node.t === "call" && (node.fn === "rate" || node.fn === "increase")) refuse(m.PROM_REASON_NOT_AGGREGATED);
	if (node.t !== "agg") return refuse(m.PROM_REASON_SHAPE);
	if (node.op !== "sum") refuse(m.PROM_REASON_NOT_AGGREGATED);
	if (node.without) refuse(m.PROM_REASON_WITHOUT);
	const inner = node.args.length === 1 ? node.args[0] : null;
	if (!inner || inner.t !== "call" || (inner.fn !== "rate" && inner.fn !== "increase") || inner.args.length !== 1) return refuse(m.PROM_REASON_NOT_AGGREGATED);
	const sel = inner.args[0];
	if (sel.t !== "sel" || sel.range === null) return refuse(m.PROM_REASON_SHAPE);

	let part: SpanSeries["part"];
	let base: string;
	let unitMs = 1;
	const dur = DURATION.exec(sel.metric);
	if (CALLS.test(sel.metric)) {
		part = "calls";
		base = sel.metric;
	} else if (dur) {
		base = dur[1];
		unitMs = dur[2] === "seconds" ? 1000 : 1;
		part = dur[3] as SpanSeries["part"];
	} else return refuse(m.PROM_REASON_METRIC(sel.metric));

	let error = false;
	const conditions: SpanCondition[] = [];
	for (const matcher of sel.matchers) {
		if (matcher.label === "status_code") {
			if (matcher.op !== "=" || matcher.value !== ERROR_STATUS || error) refuse(m.PROM_REASON_ERROR_MATCHER);
			error = true;
			continue;
		}
		const field = SPAN_LABELS[matcher.label];
		if (!field) refuse(m.PROM_REASON_LABEL(matcher.label));
		conditions.push(conditionOf(matcher, field));
	}
	if (conditions.length > SPAN_RULE_LIMITS.maxConditions) refuse(m.PROM_REASON_SHAPE);
	if (sel.range < SPAN_RULE_LIMITS.minWindowSec || sel.range > SPAN_RULE_LIMITS.maxWindowSec || !Number.isInteger(sel.range)) {
		refuse(m.PROM_REASON_WINDOW(formatDuration(sel.range), formatDuration(SPAN_RULE_LIMITS.minWindowSec), formatDuration(SPAN_RULE_LIMITS.maxWindowSec)));
	}
	return { fn: inner.fn, metric: sel.metric, part, base, unitMs, conditions, error, range: sel.range, by: node.by ?? [] };
}

/** by (…) labels as span group fields; `le` only where the histogram needs it. */
function spanGroups(by: string[], allowLe: boolean): string[] {
	const m = getMessage();
	const fields: string[] = [];
	for (const label of by) {
		if (label === "le" && allowLe) continue;
		const field = SPAN_LABELS[label];
		if (!field) refuse(m.PROM_REASON_LABEL(label));
		if (!fields.includes(field)) fields.push(field);
	}
	if (fields.length > SPAN_RULE_LIMITS.maxGroupBy) refuse(m.PROM_REASON_GROUP_BY(SPAN_RULE_LIMITS.maxGroupBy));
	return fields;
}

const sameConditions = (a: SpanCondition[], b: SpanCondition[]) => {
	const key = (list: SpanCondition[]) => JSON.stringify(list.map((c) => [c.field, c.op, [...c.values].sort()]).sort());
	return key(a) === key(b);
};
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** sum(rate(…)) or sum(increase(…)) — or a bare rate, which spanSeries refuses with a reason. */
const isRateOf = (node: PromNode | undefined) => !!node && node.t === "call" && (node.fn === "rate" || node.fn === "increase");
const isSumRate = (node: PromNode) => isRateOf(node) || (node.t === "agg" && node.args.length === 1 && isRateOf(node.args[0]));

type SpanShape = { metric: string; threshold: (t: number) => number; window: number; groupBy: string[]; conditions: SpanCondition[]; notes: string[] };

function spanShape(lhs: PromNode, percent: boolean): SpanShape | null {
	const m = getMessage();
	// p95 latency.
	if (lhs.t === "call" && lhs.fn === "histogram_quantile") {
		const [q, series] = lhs.args;
		if (lhs.args.length !== 2 || q?.t !== "num" || !series) return refuse(m.PROM_REASON_SHAPE);
		if (q.v !== 0.95) refuse(m.PROM_REASON_QUANTILE(String(q.v)));
		const s = spanSeries(series);
		if (s.part !== "bucket") refuse(m.PROM_REASON_METRIC(s.metric));
		if (!s.by.includes("le")) refuse(m.PROM_REASON_QUANTILE_LE);
		if (s.error) refuse(m.PROM_REASON_ERROR_MATCHER);
		if (percent) refuse(m.PROM_REASON_SHAPE);
		return { metric: "p95_latency_ms", threshold: (t) => t * s.unitMs, window: s.range, groupBy: spanGroups(s.by, true), conditions: s.conditions, notes: [] };
	}
	// A ratio: error rate, or average latency.
	if (lhs.t === "bin" && lhs.op === "/") {
		if (!isSumRate(lhs.lhs) || !isSumRate(lhs.rhs)) return null;
		const top = spanSeries(lhs.lhs);
		const bottom = spanSeries(lhs.rhs);
		const like = top.fn === bottom.fn && top.range === bottom.range && sameSet(top.by, bottom.by) && sameConditions(top.conditions, bottom.conditions);
		if (top.part === "sum" && bottom.part === "count") {
			if (!like || top.base !== bottom.base || top.unitMs !== bottom.unitMs || top.error || bottom.error) refuse(m.PROM_REASON_MISMATCH);
			if (percent) refuse(m.PROM_REASON_SHAPE);
			return { metric: "avg_latency_ms", threshold: (t) => t * top.unitMs, window: top.range, groupBy: spanGroups(top.by, false), conditions: top.conditions, notes: [] };
		}
		const counts = (s: SpanSeries) => s.part === "calls" || s.part === "count";
		if (counts(top) && counts(bottom)) {
			if (!like || top.metric !== bottom.metric) refuse(m.PROM_REASON_MISMATCH);
			if (!top.error || bottom.error) refuse(m.PROM_REASON_ERROR_MATCHER);
			return {
				metric: "error_rate",
				threshold: (t) => (percent ? t / 100 : t),
				window: top.range,
				groupBy: spanGroups(top.by, false),
				conditions: top.conditions,
				notes: percent ? [m.PROM_NOTE_PERCENT] : [],
			};
		}
		return refuse(m.PROM_REASON_MISMATCH);
	}
	// A count of requests or errors.
	if (isSumRate(lhs)) {
		const s = spanSeries(lhs);
		if (s.part !== "calls" && s.part !== "count") refuse(m.PROM_REASON_METRIC(s.metric));
		if (percent) refuse(m.PROM_REASON_SHAPE);
		const notes = s.fn === "rate" ? [m.PROM_NOTE_RATE_TO_COUNT(formatDuration(s.range), s.range)] : [];
		return {
			metric: s.error ? "error_count" : "request_count",
			threshold: (t) => (s.fn === "rate" ? t * s.range : t),
			window: s.range,
			groupBy: spanGroups(s.by, false),
			conditions: s.conditions,
			notes,
		};
	}
	return null;
}

// ------------------------------------------------------------------ host metrics

type InfraSpec = { names: string[]; aggs: string[]; state?: string; groupLabels: string[]; notes?: () => string[] };

const HOST_LABELS = ["host_name", "host", "k8s_node_name"];
const CONTAINER_LABELS = ["container_name", "k8s_pod_name", "k8s_container_name", "container_id"];

const INFRA_SPECS: Partial<Record<InfraMetric, InfraSpec>> = {
	memory: { names: ["system_memory_utilization", "system_memory_utilization_ratio"], aggs: ["sum", "max", "avg"], state: "used", groupLabels: HOST_LABELS },
	disk: { names: ["system_filesystem_utilization", "system_filesystem_utilization_ratio"], aggs: ["max"], groupLabels: HOST_LABELS, notes: () => [getMessage().PROM_NOTE_DISK_FULLEST] },
	container_memory: {
		names: ["container_memory_working_set_bytes", "container_memory_working_set", "container_memory_usage_total_bytes", "container_memory_usage_total"],
		aggs: ["max", "avg", "sum"],
		groupLabels: CONTAINER_LABELS,
	},
	process_memory: { names: ["process_memory_usage_bytes", "process_memory_usage"], aggs: ["max", "avg", "sum"], groupLabels: HOST_LABELS },
};
const CPU_NAMES = ["system_cpu_utilization", "system_cpu_utilization_ratio"];

type InfraShape = { metric: InfraMetric; groupBy: "entity" | "service" | "none"; service: string | null; threshold: (t: number) => number; notes: string[] };

function infraFilter(matchers: Matcher[], state: string | undefined, metric: string): string | null {
	const m = getMessage();
	let service: string | null = null;
	let sawState = false;
	for (const matcher of matchers) {
		if (state && matcher.label === "state") {
			if (matcher.op !== "=" || matcher.value !== state) refuse(m.PROM_REASON_STATE(metric, state));
			sawState = true;
		} else if (matcher.label === "service_name" && matcher.op === "=" && matcher.value && service === null) {
			service = matcher.value;
		} else refuse(m.PROM_REASON_LABEL(matcher.label));
	}
	if (state && !sawState) refuse(m.PROM_REASON_STATE(metric, state));
	return service;
}

function infraGroup(node: { by: string[] | null; without: boolean } | null, groupLabels: string[]): InfraShape["groupBy"] {
	const m = getMessage();
	if (!node) return "entity";
	if (node.without) refuse(m.PROM_REASON_WITHOUT);
	const by = node.by ?? [];
	if (!by.length) return "none";
	if (by.length === 1 && by[0] === "service_name") return "service";
	if (by.every((l) => groupLabels.includes(l) || l === "service_name")) return "entity";
	return refuse(m.PROM_REASON_LABEL(by.find((l) => !groupLabels.includes(l) && l !== "service_name")!));
}

function infraShape(lhs: PromNode, percent: boolean): InfraShape | null {
	const m = getMessage();
	const share = (metric: InfraMetric) => (t: number) => (percent && SHARE_METRICS.includes(metric) ? t / 100 : t);
	const percentNotes = (metric: InfraMetric) => {
		if (percent && !SHARE_METRICS.includes(metric)) refuse(m.PROM_REASON_SHAPE);
		return percent ? [m.PROM_NOTE_PERCENT] : [];
	};
	// CPU: 1 - the idle share.
	if (lhs.t === "bin" && lhs.op === "-" && lhs.lhs.t === "num" && lhs.lhs.v === 1) {
		const agg = lhs.rhs;
		if (agg.t !== "agg" || agg.op !== "avg" || agg.args.length !== 1) return null;
		const sel = agg.args[0];
		if (sel.t !== "sel" || !CPU_NAMES.includes(sel.metric) || sel.range !== null) return null;
		const service = infraFilter(sel.matchers, "idle", sel.metric);
		return { metric: "cpu", groupBy: infraGroup(agg, HOST_LABELS), service, threshold: share("cpu"), notes: percentNotes("cpu") };
	}
	const agg = lhs.t === "agg" ? lhs : null;
	const sel = agg ? (agg.args.length === 1 ? agg.args[0] : null) : lhs;
	if (!sel || sel.t !== "sel") return null;
	if (CPU_NAMES.includes(sel.metric)) return refuse(m.PROM_REASON_CPU);
	const entry = (Object.entries(INFRA_SPECS) as [InfraMetric, InfraSpec][]).find(([, spec]) => spec.names.includes(sel.metric));
	if (!entry) return null;
	const [metric, spec] = entry;
	if (sel.range !== null) refuse(m.PROM_REASON_SHAPE);
	if (agg && !spec.aggs.includes(agg.op)) refuse(m.PROM_REASON_AGGREGATION(agg.op, sel.metric));
	const service = infraFilter(sel.matchers, spec.state, sel.metric);
	return { metric, groupBy: infraGroup(agg, spec.groupLabels), service, threshold: share(metric), notes: [...percentNotes(metric), ...(spec.notes?.() ?? [])] };
}

// ------------------------------------------------------------------ rule

const OPS: Record<string, string> = { ">": "gt", ">=": "gte", "<": "lt", "<=": "lte" };
const FLIP: Record<string, string> = { ">": "<", ">=": "<=", "<": ">", "<=": ">=" };
const OP_SYMBOL: Record<string, string> = { gt: ">", gte: "≥", lt: "<", lte: "≤" };
const SEVERITIES = new Set(["info", "warning", "critical"]);
/** Annotations export writes so a Shield360 rule round-trips; import reads them back. */
export const NAME_ANNOTATION = "shield360_name";
export const MIN_SAMPLES_ANNOTATION = "shield360_min_samples";
export const ENABLED_ANNOTATION = "shield360_enabled";

function durationField(raw: PromRuleRaw, key: "for" | "keep_firing_for"): number | null {
	const value = raw[key];
	if (value === undefined || value === null) return null;
	const seconds = parseDuration(value);
	if (seconds === null) refuse(getMessage().PROM_REASON_DURATION(key));
	return seconds;
}

/** for: as breaching readings in a row, with a note; keep_firing_for: as clear readings. */
function readings(seconds: number | null, extra: number, text: unknown, note: (t: string, n: number) => string, capped: (t: string, n: number) => string, notes: string[]): number {
	if (!seconds) return 1;
	const wanted = Math.ceil(seconds / FAST_READING_SEC) + extra;
	if (wanted > MAX_STREAK) {
		notes.push(capped(String(text), MAX_STREAK));
		return MAX_STREAK;
	}
	notes.push(note(String(text), wanted));
	return Math.max(1, wanted);
}

function formatThreshold(metric: string, value: number, infra: boolean): string {
	if (infra) return formatInfraValue(metric as InfraMetric, value);
	if (metric === "error_rate") return `${Number((value * 100).toFixed(4))}%`;
	if (metric.endsWith("_ms")) return `${Number(value.toFixed(3)).toLocaleString("en-US")} ms`;
	return Number(value.toFixed(3)).toLocaleString("en-US");
}

/** One Prometheus alerting rule as a Shield360 rule body (for createRule), or why it cannot be one. */
export function mapPromRule(raw: PromRuleRaw, groupNotes: string[] = []): MappedRule {
	const m = getMessage();
	try {
		if (raw.record !== undefined) refuse(m.PROM_REASON_RECORDING);
		if (typeof raw.alert !== "string" || !raw.alert.trim()) refuse(m.PROM_REASON_NO_ALERT);
		if (typeof raw.expr !== "string" || !raw.expr.trim()) refuse(m.PROM_REASON_NO_EXPR);
		const notes: string[] = [];
		const labels = isObj(raw.labels) ? raw.labels : {};
		const annotations = isObj(raw.annotations) ? raw.annotations : {};

		let tree: PromNode;
		try {
			tree = parsePromQl(raw.expr as string);
		} catch (err) {
			if (err instanceof PromQlError && err.code === "feature") return refuse(m.PROM_REASON_FEATURE(err.detail));
			return refuse(m.PROM_REASON_UNREADABLE);
		}
		if (tree.t !== "bin" || !(tree.op in OPS || tree.op === "==" || tree.op === "!=")) return refuse(m.PROM_REASON_COMPARISON);
		let op = tree.op;
		let lhs = tree.lhs;
		let rhs = tree.rhs;
		if (lhs.t === "num" && rhs.t !== "num") {
			[lhs, rhs] = [rhs, lhs];
			op = FLIP[op] ?? op;
		}
		if (!(op in OPS) || rhs.t !== "num") return refuse(m.PROM_REASON_COMPARISON);
		const operator = OPS[op];
		let percent = false;
		if (lhs.t === "bin" && lhs.op === "*") {
			if (lhs.rhs.t === "num" && lhs.rhs.v === 100) lhs = lhs.lhs;
			else if (lhs.lhs.t === "num" && lhs.lhs.v === 100) lhs = lhs.rhs;
			else return refuse(m.PROM_REASON_SHAPE);
			percent = true;
		}

		const forSec = durationField(raw, "for");
		const keepSec = durationField(raw, "keep_firing_for");
		const severityLabel = labels.severity;
		const severity = typeof severityLabel === "string" && SEVERITIES.has(severityLabel.toLowerCase()) ? severityLabel.toLowerCase() : "warning";
		if (severityLabel !== undefined && severity !== String(severityLabel).toLowerCase()) notes.push(m.PROM_NOTE_SEVERITY(String(severityLabel)));
		const otherLabels = Object.keys(labels).filter((k) => k !== "severity");
		if (otherLabels.length) notes.push(m.PROM_NOTE_LABELS(otherLabels.join(", ")));
		const otherAnnotations = Object.keys(annotations).filter((k) => ![NAME_ANNOTATION, MIN_SAMPLES_ANNOTATION, ENABLED_ANNOTATION].includes(k));
		if (otherAnnotations.length) notes.push(m.PROM_NOTE_ANNOTATIONS(otherAnnotations.join(", ")));
		const named = annotations[NAME_ANNOTATION];
		const name = (typeof named === "string" && named.trim() ? named : (raw.alert as string)).trim().slice(0, 120);
		const enabled = annotations[ENABLED_ANNOTATION] !== "false" && annotations[ENABLED_ANNOTATION] !== false;
		const resolveAfter = readings(keepSec, 1, raw.keep_firing_for, m.PROM_NOTE_KEEP_FIRING, m.PROM_NOTE_KEEP_FIRING_CAPPED, notes);

		const span = spanShape(lhs, percent);
		if (span) {
			const minSamplesRaw = annotations[MIN_SAMPLES_ANNOTATION];
			const minSamples = minSamplesRaw === undefined ? 0 : Number(minSamplesRaw);
			const threshold = span.threshold(rhs.v);
			const fireAfter = readings(forSec, 0, raw.for, m.PROM_NOTE_FOR, m.PROM_NOTE_FOR_CAPPED, notes);
			const body = {
				name,
				type: "span_health",
				severity,
				enabled,
				params: { metric: span.metric, operator, threshold, windowSec: span.window, groupBy: span.groupBy, conditions: span.conditions, minSamples },
				fireAfter,
				resolveAfter,
			};
			const summary = m.PROM_SUMMARY(
				m.SPAN_HEALTH_METRIC_LABELS[span.metric] || span.metric,
				OP_SYMBOL[operator],
				formatThreshold(span.metric, threshold, false),
				formatDuration(span.window),
				span.groupBy,
				span.conditions.map((c) => `${c.field} ${c.op === "eq" || c.op === "in" ? "=" : "≠"} ${c.values.join(" | ")}`)
			);
			return { ok: true, body, name, summary, notes: [m.PROM_NOTE_FROM_SPANS, ...span.notes, ...notes, ...groupNotes] };
		}

		const infra = infraShape(lhs, percent);
		if (infra) {
			if (forSec !== null && forSec > 3_600) refuse(m.PROM_REASON_FOR_TOO_LONG(String(raw.for)));
			const windowSec = Math.max(60, Math.round(forSec ?? 0));
			if (!forSec || forSec < 60) notes.push(m.PROM_NOTE_INFRA_MIN_WINDOW(forSec ? String(raw.for) : ""));
			else notes.push(m.PROM_NOTE_INFRA_WINDOW(String(raw.for)));
			const threshold = infra.threshold(rhs.v);
			const body = {
				name,
				type: "infra_metric",
				severity,
				enabled,
				params: { metric: infra.metric, operator, threshold, windowSec, aggregation: "sustained", groupBy: infra.groupBy, service: infra.service, minSamples: 1 },
				fireAfter: 1,
				resolveAfter,
			};
			const groups = infra.groupBy === "none" ? [] : [m.PROM_GROUP_LABELS[infra.groupBy]];
			const summary = m.PROM_SUMMARY(
				m.INFRA_METRIC_LABELS[infra.metric] || infra.metric,
				OP_SYMBOL[operator],
				formatThreshold(infra.metric, threshold, true),
				formatDuration(windowSec),
				groups,
				infra.service ? [`service = ${infra.service}`] : []
			);
			return { ok: true, body, name, summary, notes: [...infra.notes, ...notes, ...groupNotes] };
		}
		return refuse(m.PROM_REASON_SHAPE);
	} catch (err) {
		if (err instanceof Refuse) return { ok: false, reason: err.message };
		throw err;
	}
}

// ------------------------------------------------------------------ export

export type PromRuleOut = { alert: string; expr: string; for?: string; keep_firing_for?: string; labels: Record<string, string>; annotations: Record<string, string> };

const EXPORT_CALLS = "traces_span_metrics_calls_total";
const EXPORT_DURATION = "traces_span_metrics_duration_milliseconds";
const CMP_OUT: Record<string, string> = { gt: ">", gte: ">=", lt: "<", lte: "<=" };
const INFRA_OUT: Partial<Record<InfraMetric, { metric: string; agg: string; state?: string; entity: string }>> = {
	cpu: { metric: "system_cpu_utilization", agg: "avg", state: "idle", entity: "host_name" },
	memory: { metric: "system_memory_utilization", agg: "sum", state: "used", entity: "host_name" },
	disk: { metric: "system_filesystem_utilization", agg: "max", entity: "host_name" },
	container_memory: { metric: "container_memory_working_set_bytes", agg: "max", entity: "container_name" },
	process_memory: { metric: "process_memory_usage_bytes", agg: "max", entity: "host_name" },
};

function matcherOut(c: SpanCondition): string | null {
	const label = SPAN_FIELD_LABEL[c.field];
	if (!label || !c.values.length) return null;
	if (c.op === "eq" && c.values.length === 1) return `${label}=${promString(c.values[0])}`;
	if (c.op === "neq" && c.values.length === 1) return `${label}!=${promString(c.values[0])}`;
	if (c.op === "in" || c.op === "eq") return `${label}=~${promString(c.values.map(regexEscape).join("|"))}`;
	if (c.op === "not_in" || c.op === "neq") return `${label}!~${promString(c.values.map(regexEscape).join("|"))}`;
	return null;
}

const selector = (metric: string, matchers: string[], range?: number) => `${metric}${matchers.length ? `{${matchers.join(", ")}}` : ""}${range ? `[${formatDuration(range)}]` : ""}`;
const sumBy = (labels: string[], inner: string) => (labels.length ? `sum by (${labels.join(", ")}) (${inner})` : `sum(${inner})`);
const num = (n: number) => String(Number(n.toPrecision(12)));

/** A Shield360 rule as a Prometheus alerting rule, or why it has none. */
export function toPromRule(rule: RuleView): [string | null, PromRuleOut | null] {
	const m = getMessage();
	const p = rule.params as Record<string, unknown>;
	const operator = CMP_OUT[String(p.operator)];
	const annotations: Record<string, string> = { [NAME_ANNOTATION]: rule.name, ...(rule.enabled ? {} : { [ENABLED_ANNOTATION]: "false" }) };
	const base = { alert: "", labels: { severity: rule.severity }, annotations };
	const fireAfter = rule.fireAfter ?? 1;
	const resolveAfter = rule.resolveAfter ?? 1;
	const keep = resolveAfter > 1 ? { keep_firing_for: formatDuration((resolveAfter - 1) * FAST_READING_SEC) } : {};

	if (rule.type === "span_health") {
		const metric = String(p.metric);
		if (!["error_rate", "error_count", "request_count", "p95_latency_ms", "avg_latency_ms"].includes(metric)) return [m.PROM_EXPORT_METRIC(m.SPAN_HEALTH_METRIC_LABELS[metric] || metric), null];
		if (Array.isArray(p.clauses) && p.clauses.length) return [m.PROM_EXPORT_CLAUSES, null];
		const conditions = (Array.isArray(p.conditions) ? p.conditions : []) as SpanCondition[];
		const matchers = conditions.map(matcherOut);
		const groupBy = (Array.isArray(p.groupBy) ? p.groupBy : []) as string[];
		const labels = groupBy.map((g) => SPAN_FIELD_LABEL[g]);
		if (matchers.some((x) => x === null) || labels.some((x) => !x) || !operator || typeof p.threshold !== "number" || typeof p.windowSec !== "number") return [m.PROM_EXPORT_FILTERS, null];
		const ms = matchers as string[];
		const w = p.windowSec;
		const errorSel = selector(EXPORT_CALLS, [`status_code=${promString(ERROR_STATUS)}`, ...ms], w);
		const callsSel = selector(EXPORT_CALLS, ms, w);
		const expr =
			metric === "error_rate"
				? `${sumBy(labels, `rate(${errorSel})`)} / ${sumBy(labels, `rate(${callsSel})`)}`
				: metric === "error_count"
					? sumBy(labels, `increase(${errorSel})`)
					: metric === "request_count"
						? sumBy(labels, `increase(${callsSel})`)
						: metric === "p95_latency_ms"
							? `histogram_quantile(0.95, ${sumBy(["le", ...labels], `rate(${selector(`${EXPORT_DURATION}_bucket`, ms, w)})`)})`
							: `${sumBy(labels, `rate(${selector(`${EXPORT_DURATION}_sum`, ms, w)})`)} / ${sumBy(labels, `rate(${selector(`${EXPORT_DURATION}_count`, ms, w)})`)}`;
		if (typeof p.minSamples === "number" && p.minSamples > 0) annotations[MIN_SAMPLES_ANNOTATION] = String(p.minSamples);
		return [
			null,
			{ ...base, expr: `${expr} ${operator} ${num(p.threshold)}`, ...(fireAfter > 1 ? { for: formatDuration(fireAfter * FAST_READING_SEC) } : {}), ...keep },
		];
	}

	if (rule.type === "infra_metric") {
		const metric = p.metric as InfraMetric;
		const out = INFRA_OUT[metric];
		if (!out) return [m.PROM_EXPORT_METRIC(m.INFRA_METRIC_LABELS[metric] || String(metric)), null];
		if (p.aggregation !== "sustained") return [m.PROM_EXPORT_AVG, null];
		if (fireAfter > 1) return [m.PROM_EXPORT_FIRE_AFTER, null];
		if (!operator || typeof p.threshold !== "number" || typeof p.windowSec !== "number") return [m.PROM_EXPORT_FILTERS, null];
		const matchers = [...(out.state ? [`state=${promString(out.state)}`] : []), ...(typeof p.service === "string" && p.service ? [`service_name=${promString(p.service)}`] : [])];
		const by = p.groupBy === "service" ? " by (service_name)" : p.groupBy === "none" ? "" : ` by (${out.entity})`;
		const inner = `${out.agg}${by} (${selector(out.metric, matchers)})`;
		const expr = metric === "cpu" ? `1 - ${inner}` : inner;
		return [null, { ...base, expr: `${expr} ${operator} ${num(p.threshold)}`, for: formatDuration(p.windowSec), ...keep }];
	}

	return [m.PROM_EXPORT_TYPE(m.ALERTS_RULE_TYPE_LABELS[rule.type] || rule.type), null];
}

/** A Prometheus alert name (a valid metric name) from a rule name, unique within `taken`. */
export function promAlertName(name: string, taken: Set<string>): string {
	const words = name.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
	let alert = words.map((w) => w[0].toUpperCase() + w.slice(1)).join("").slice(0, 100);
	if (!alert || /^[0-9]/.test(alert)) alert = `Shield360${alert}`;
	let unique = alert;
	for (let i = 2; taken.has(unique); i++) unique = `${alert}_${i}`;
	taken.add(unique);
	return unique;
}
