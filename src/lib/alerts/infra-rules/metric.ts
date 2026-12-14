import getMessage from "@/constants/messages";
import { SPAN_RULE_OPERATORS, isSpanRuleOperator, type SpanRuleOperator } from "@/lib/alerts/span-rules/fields";
import { INFRA_METRICS, SHARE_METRICS, isInfraMetric, type InfraAggregation, type InfraGroupBy, type InfraMetric } from "@/lib/infrastructure/sql";

// SHIELD: infrastructure — metric threshold rules (rule type infra_metric):
// "CPU above 90% for 5 minutes", "memory above 85%", "disk above 90%", per
// host (or container, or service), read on the fast cadence
// (lib/alerts/rules/fast.ts) from the project's own otel_metrics_gauge. The
// SQL is lib/infrastructure/sql.ts buildRuleQuery: every value bound.

export const INFRA_GROUP_BY = ["entity", "service", "none"] as const;
export const INFRA_AGGREGATIONS = ["sustained", "avg"] as const;

export type InfraMetricParams = {
	metric: InfraMetric;
	operator: SpanRuleOperator;
	threshold: number;
	windowSec: number;
	aggregation: InfraAggregation;
	groupBy: InfraGroupBy;
	service: string | null;
	minSamples: number;
};

export const INFRA_METRIC_DEFAULTS: InfraMetricParams = {
	metric: "cpu",
	operator: "gt",
	threshold: 0.9,
	windowSec: 300,
	aggregation: "sustained",
	groupBy: "entity",
	service: null,
	minSamples: 2,
};

export const INFRA_WINDOW_LIMITS = { min: 60, max: 3_600 } as const;

type Result<T> = [string | null, T | null];

export function parseInfraMetricParams(raw: Record<string, unknown>): Result<InfraMetricParams> {
	const m = getMessage();
	if (!isInfraMetric(raw.metric)) return [m.INFRA_RULE_INVALID_METRIC, null];
	if (!isSpanRuleOperator(raw.operator)) return [m.ALERT_RULE_INVALID_OPERATOR, null];
	const share = SHARE_METRICS.includes(raw.metric);
	const threshold = typeof raw.threshold === "string" && raw.threshold.trim() ? Number(raw.threshold) : raw.threshold;
	if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0 || threshold > (share ? 1 : 1e15)) {
		return [share ? m.ALERT_RULE_INVALID_RATE : m.ALERT_RULE_INVALID_THRESHOLD, null];
	}
	const windowSec = raw.windowSec;
	if (typeof windowSec !== "number" || !Number.isInteger(windowSec) || windowSec < INFRA_WINDOW_LIMITS.min || windowSec > INFRA_WINDOW_LIMITS.max) {
		return [m.ALERT_RULE_INVALID_WINDOW_SECONDS(INFRA_WINDOW_LIMITS.min, INFRA_WINDOW_LIMITS.max), null];
	}
	if (!(INFRA_AGGREGATIONS as readonly unknown[]).includes(raw.aggregation)) return [m.INFRA_RULE_INVALID_AGGREGATION, null];
	if (!(INFRA_GROUP_BY as readonly unknown[]).includes(raw.groupBy)) return [m.INFRA_RULE_INVALID_GROUP_BY, null];
	const service = raw.service === null || raw.service === undefined || raw.service === "" ? null : typeof raw.service === "string" && raw.service.length <= 200 && !/[\u0000-\u001f]/.test(raw.service) ? raw.service.trim() : undefined;
	if (service === undefined) return [m.INFRA_RULE_INVALID_SERVICE, null];
	const minSamples = raw.minSamples;
	if (typeof minSamples !== "number" || !Number.isInteger(minSamples) || minSamples < 0 || minSamples > 10_000) return [m.ALERT_RULE_INVALID_MIN_SAMPLES(10_000), null];
	return [
		null,
		{
			metric: raw.metric,
			operator: raw.operator,
			threshold,
			windowSec,
			aggregation: raw.aggregation as InfraAggregation,
			groupBy: raw.groupBy as InfraGroupBy,
			service,
			minSamples,
		},
	];
}

/** A reading in its metric's unit: a percent, bytes or milliseconds. */
export function formatInfraValue(metric: InfraMetric, n: number): string {
	if (SHARE_METRICS.includes(metric)) return `${(n * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
	if (metric === "event_loop") return `${Math.round(n * 1000).toLocaleString("en-US")} ms`;
	const units: [number, string][] = [[1e12, "TB"], [1e9, "GB"], [1e6, "MB"], [1e3, "KB"]];
	for (const [size, unit] of units) if (n >= size) return `${(n / size).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${unit}`;
	return `${Math.round(n)} B`;
}

/** The group fields an alert carries: the host (or container) and its service, or the service. */
export function infraGroupFields(p: Pick<InfraMetricParams, "groupBy" | "metric">): string[] {
	if (p.groupBy === "service") return ["service"];
	if (p.groupBy === "entity") return [p.metric.startsWith("container_") ? "container" : "host", "service"];
	return [];
}

/** Rows of a reading as health rows: group values by name, samples and value. */
export function infraRows(p: InfraMetricParams, data: unknown): { group: Record<string, string>; samples: number; value: number }[] {
	const fields = infraGroupFields(p);
	const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	return rows
		.map((r) => {
			const group: Record<string, string> = {};
			fields.forEach((f, i) => (group[f] = String(r[`g${i}`] ?? "")));
			return { group, samples: Number(r.samples) || 0, value: Number(r.value) };
		})
		.filter((r) => Number.isFinite(r.value));
}

export { INFRA_METRICS, SPAN_RULE_OPERATORS as INFRA_RULE_OPERATORS };
