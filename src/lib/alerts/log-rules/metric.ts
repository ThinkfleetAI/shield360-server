import getMessage from "@/constants/messages";
import { isSpanRuleOperator, SPAN_RULE_LIMITS, type SpanRuleOperator } from "@/lib/alerts/span-rules/fields";
import { LOG_METRIC_WINDOW_AGGREGATES, type LogMetricWindowAggregate } from "@/lib/platform/logs/metrics/sql";

// SHIELD: log-based metrics as an alert source (rule type log_metric). Reads
// the metric's computed points (shield360_log_metric_points) over the window,
// combined by `aggregate`, one reading per group the metric is split by, on
// the fast cadence. The metric must be one of the rule's own environment: its
// points are read from that environment's database only.

export type LogMetricRuleParams = {
	metricId: string;
	aggregate: LogMetricWindowAggregate;
	operator: SpanRuleOperator;
	threshold: number;
	windowSec: number;
	minSamples: number;
};

export const LOG_METRIC_RULE_DEFAULTS: LogMetricRuleParams = { metricId: "", aggregate: "sum", operator: "gt", threshold: 0, windowSec: 300, minSamples: 0 };
export const LOG_METRIC_RULE_MIN_WINDOW_SEC = 60;
export const LOG_METRIC_RULE_MAX_WINDOW_SEC = 86_400;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const numberIn = (value: unknown, min: number, max: number): number | null => {
	const n = typeof value === "string" && value.trim() ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max ? n : null;
};

export function parseLogMetricRuleParams(raw: Record<string, unknown>): [string | null, LogMetricRuleParams | null] {
	const m = getMessage();
	if (typeof raw.metricId !== "string" || !ID.test(raw.metricId)) return [m.ALERT_RULE_INVALID_LOG_METRIC_ID, null];
	if (typeof raw.aggregate !== "string" || !(LOG_METRIC_WINDOW_AGGREGATES as readonly string[]).includes(raw.aggregate)) return [m.ALERT_RULE_INVALID_LOG_METRIC_AGGREGATE, null];
	if (!isSpanRuleOperator(raw.operator)) return [m.ALERT_RULE_INVALID_OPERATOR, null];
	const threshold = numberIn(raw.threshold, -1e15, 1e15);
	if (threshold === null) return [m.ALERT_RULE_INVALID_THRESHOLD, null];
	const windowSec = numberIn(raw.windowSec, LOG_METRIC_RULE_MIN_WINDOW_SEC, LOG_METRIC_RULE_MAX_WINDOW_SEC);
	if (windowSec === null || !Number.isInteger(windowSec)) return [m.ALERT_RULE_INVALID_WINDOW_SECONDS(LOG_METRIC_RULE_MIN_WINDOW_SEC, LOG_METRIC_RULE_MAX_WINDOW_SEC), null];
	const minSamples = numberIn(raw.minSamples, 0, SPAN_RULE_LIMITS.maxMinSamples);
	if (minSamples === null || !Number.isInteger(minSamples)) return [m.ALERT_RULE_INVALID_MIN_SAMPLES(SPAN_RULE_LIMITS.maxMinSamples), null];
	return [null, { metricId: raw.metricId, aggregate: raw.aggregate as LogMetricWindowAggregate, operator: raw.operator, threshold, windowSec, minSamples }];
}

/** Alert rows from a points reading: each row's group is the metric's labels. */
export function logMetricRows(data: unknown): { group: Record<string, string>; samples: number; value: number }[] {
	if (!Array.isArray(data)) return [];
	return data.map((row: Record<string, unknown>) => {
		const labels = row.labels && typeof row.labels === "object" ? (row.labels as Record<string, unknown>) : {};
		const group: Record<string, string> = {};
		for (const [k, v] of Object.entries(labels)) group[k] = String(v ?? "").slice(0, 256);
		const value = Number(row.value);
		return { group, samples: Number(row.samples) || 0, value: Number.isFinite(value) ? value : 0 };
	});
}
