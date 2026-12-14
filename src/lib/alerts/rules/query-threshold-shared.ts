import getMessage from "@/constants/messages";
import { isQueryError } from "@/lib/query/errors";
import { parsePromQl } from "@/lib/query/promql/parse";

// SHIELD: query-threshold rules — an alert on any query-engine PromQL
// (lib/query), the rule a migrated Datadog monitor becomes.
//
// The query is read over the last `windowMinutes` at one-minute steps (longer
// for long windows), each series' points are reduced (avg, sum, min, max or
// the last point) the way a Datadog monitor's time aggregation reduces them,
// and the rule breaches when any series' value compares true with the
// threshold. The expression is checked by the engine's own parser on save.
// Pure and client-safe; the reading is query-threshold.ts.

export const QUERY_THRESHOLD_OPS = [">", ">=", "<", "<=", "==", "!="] as const;
export type QueryThresholdOp = (typeof QUERY_THRESHOLD_OPS)[number];
export const QUERY_THRESHOLD_REDUCERS = ["avg", "sum", "min", "max", "last"] as const;
export type QueryThresholdReducer = (typeof QUERY_THRESHOLD_REDUCERS)[number];

export const QUERY_THRESHOLD_LIMITS = Object.freeze({ maxWindowMinutes: 1_440, maxExprLength: 4_000, maxRulesPerConfig: 100 });

export type QueryThresholdParams = { expr: string; reduce: QueryThresholdReducer; windowMinutes: number; op: QueryThresholdOp; threshold: number };

export const QUERY_THRESHOLD_DEFAULTS = Object.freeze({ expr: "", reduce: "avg", windowMinutes: 5, op: ">", threshold: 0 });

const isOp = (v: unknown): v is QueryThresholdOp => typeof v === "string" && (QUERY_THRESHOLD_OPS as readonly string[]).includes(v);
const isReducer = (v: unknown): v is QueryThresholdReducer => typeof v === "string" && (QUERY_THRESHOLD_REDUCERS as readonly string[]).includes(v);

export function parseQueryThresholdParams(input: Record<string, unknown>): [string | null, Record<string, unknown> | null] {
	const m = getMessage();
	const expr = typeof input.expr === "string" ? input.expr.trim() : "";
	if (!expr || expr.length > QUERY_THRESHOLD_LIMITS.maxExprLength) return [m.ALERT_RULE_QUERY_REQUIRED, null];
	try {
		parsePromQl(expr);
	} catch (err) {
		return [m.ALERT_RULE_QUERY_INVALID(isQueryError(err) ? err.message : m.QUERY_MALFORMED), null];
	}
	if (!isReducer(input.reduce)) return [m.ALERT_RULE_QUERY_REDUCER, null];
	if (!isOp(input.op)) return [m.ALERT_RULE_QUERY_OP, null];
	const windowMinutes = typeof input.windowMinutes === "string" ? Number(input.windowMinutes) : input.windowMinutes;
	if (typeof windowMinutes !== "number" || !Number.isInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > QUERY_THRESHOLD_LIMITS.maxWindowMinutes) {
		return [m.ALERT_RULE_INVALID_WINDOW_MINUTES(QUERY_THRESHOLD_LIMITS.maxWindowMinutes), null];
	}
	const threshold = typeof input.threshold === "string" && input.threshold.trim() ? Number(input.threshold) : input.threshold;
	if (typeof threshold !== "number" || !Number.isFinite(threshold) || Math.abs(threshold) > 1e15) return [m.ALERT_RULE_QUERY_THRESHOLD, null];
	return [null, { expr, reduce: input.reduce, windowMinutes, op: input.op, threshold }];
}

export function compareThreshold(op: QueryThresholdOp, value: number, threshold: number): boolean {
	switch (op) {
		case ">":
			return value > threshold;
		case ">=":
			return value >= threshold;
		case "<":
			return value < threshold;
		case "<=":
			return value <= threshold;
		case "==":
			return value === threshold;
		case "!=":
			return value !== threshold;
	}
}

/** One series' points reduced to one number; null when it has none. */
export function reducePoints(reduce: QueryThresholdReducer, values: readonly unknown[]): number | null {
	const points = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
	if (!points.length) return null;
	switch (reduce) {
		case "last":
			return points[points.length - 1];
		case "sum":
			return points.reduce((a, b) => a + b, 0);
		case "min":
			return Math.min(...points);
		case "max":
			return Math.max(...points);
		case "avg":
			return points.reduce((a, b) => a + b, 0) / points.length;
	}
}

/** The read's step: a minute, or longer so a long window stays within the engine's steps. */
export const stepSecondsFor = (windowMinutes: number) => Math.max(60, Math.ceil((windowMinutes * 60) / 500 / 60) * 60);

/** Which series value is "worst" for the comparison (the one to report). */
export function worstOf(op: QueryThresholdOp, values: readonly number[]): number | null {
	if (!values.length) return null;
	return op === "<" || op === "<=" ? Math.min(...values) : Math.max(...values);
}
