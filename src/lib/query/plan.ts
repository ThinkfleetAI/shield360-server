import getMessage from "@/constants/messages";
import { QueryError } from "@/lib/query/errors";
import { QUERY_LIMITS } from "@/lib/query/limits";
import { isRangeFunction, type Expr, type RangeExpr, type RangeFunction, type SelectorExpr } from "@/lib/query/promql/ast";
import { kindOf, type ResolvedSource } from "@/lib/query/sources";
import type { FetchPlan, Reveal } from "@/lib/query/sql";

// SHIELD: query engine — how each selector of a query is read.
//
// For every selector: which source it is, which function reads it, and the
// bucket grid its windows fall on. The grid's width g divides both the step
// and the range, so every window at every step is a whole number of buckets;
// a step and range with no common divisor large enough would need too many
// buckets, and is refused with a suggestion rather than approximated.
//
// A `sum by (…)` directly over rate/increase/sum_over_time/count_over_time is
// pushed into SQL: the sum of per-series increases is the increase of the
// group, so ClickHouse returns one row per group and bucket instead of one per
// series. Everything else is read per series.

/** A sampled metric's staleness window: a bare selector reads its last sample in it. */
export const LOOKBACK_MS = 5 * 60_000;

export type Grid = { startMs: number; endMs: number; stepMs: number; times: number[]; instant: boolean };

export type PlannedSelector = {
	node: SelectorExpr | RangeExpr;
	fn: RangeFunction | "instant";
	rangeMs: number;
	/** Null when the metric is unknown (an OTel metric nothing sent): an empty result, as in Prometheus. */
	plan: FetchPlan | null;
};

export type QueryPlan = { selectors: PlannedSelector[]; pushed: Map<Expr, SelectorExpr | RangeExpr> };

const PUSHABLE: readonly RangeFunction[] = ["rate", "increase", "sum_over_time", "count_over_time"];

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Steps for a range query, refused when there are too many. */
export function gridOf(startMs: number, endMs: number, stepMs: number, instant: boolean): Grid {
	const m = getMessage();
	if (instant) return { startMs: endMs, endMs, stepMs, times: [endMs], instant };
	if (!(stepMs >= QUERY_LIMITS.minStepMs)) throw new QueryError(400, "limit", m.QUERY_STEP_TOO_SMALL(QUERY_LIMITS.minStepMs / 1000));
	if (endMs < startMs) throw new QueryError(400, "malformed", m.QUERY_END_BEFORE_START);
	const steps = Math.floor((endMs - startMs) / stepMs) + 1;
	if (steps > QUERY_LIMITS.maxSteps) throw new QueryError(400, "limit", m.QUERY_TOO_MANY_STEPS(QUERY_LIMITS.maxSteps));
	const times = Array.from({ length: steps }, (_, k) => startMs + k * stepMs);
	return { startMs, endMs, stepMs, times, instant };
}

function staticLabels(source: ResolvedSource): string[] | null {
	if (source.type !== "static") return null;
	return Object.keys(source.source.labels).concat(source.source.buckets ? ["le"] : []);
}

/** The labels a pushed-down sum groups by, or null when it cannot be pushed down. */
function pushGroup(e: Extract<Expr, { t: "agg" }>, source: ResolvedSource): string[] | null {
	const grouping = (e.grouping ?? []).filter((l) => l !== "__name__");
	if (!e.without) return Array.from(new Set(grouping));
	const all = staticLabels(source);
	if (!all) return null;
	return all.filter((l) => !grouping.includes(l));
}

export function planQuery(expr: Expr, grid: Grid, sources: ReadonlyMap<string, ResolvedSource | null>, reveal: Reveal): QueryPlan {
	const m = getMessage();
	const selectors: PlannedSelector[] = [];
	const pushed = new Map<Expr, SelectorExpr | RangeExpr>();
	const groupOf = new Map<SelectorExpr | RangeExpr, string[]>();

	// Find pushable sums first, so their selectors are read grouped.
	const findPushable = (e: Expr) => {
		if (e.t === "agg") {
			const call = e.expr;
			if (e.op === "sum" && call.t === "call" && PUSHABLE.includes(call.fn as RangeFunction) && call.args.length === 1 && call.args[0].t === "range") {
				const sel = call.args[0];
				const source = sources.get(sel.metric);
				const group = source ? pushGroup(e, source) : null;
				if (source && group) {
					pushed.set(e, sel);
					groupOf.set(sel, group);
					return;
				}
			}
			if (e.param) findPushable(e.param);
			findPushable(e.expr);
		} else if (e.t === "call") e.args.forEach(findPushable);
		else if (e.t === "bin") {
			findPushable(e.lhs);
			findPushable(e.rhs);
		} else if (e.t === "neg") findPushable(e.expr);
	};
	findPushable(expr);

	const visit = (e: Expr, fn: RangeFunction | "instant" | null) => {
		if (e.t === "sel" || e.t === "range") {
			if (e.t === "range" && fn === null) throw new QueryError(400, "parse", m.QUERY_RANGE_NEEDS_FUNCTION);
			if (e.t === "sel" && fn !== null && fn !== "instant") throw new QueryError(400, "parse", m.QUERY_EXPECTED_RANGE(fn));
			selectors.push(plan(e, fn ?? "instant"));
			return;
		}
		if (e.t === "call") {
			if (isRangeFunction(e.fn)) {
				if (e.args.length !== 1 || e.args[0].t !== "range") throw new QueryError(400, "parse", m.QUERY_EXPECTED_RANGE(e.fn));
				visit(e.args[0], e.fn);
				return;
			}
			e.args.forEach((a) => visit(a, null));
			return;
		}
		if (e.t === "agg") {
			if (e.param) visit(e.param, null);
			visit(e.expr, null);
			return;
		}
		if (e.t === "bin") {
			visit(e.lhs, null);
			visit(e.rhs, null);
			return;
		}
		if (e.t === "neg") visit(e.expr, null);
	};

	const plan = (node: SelectorExpr | RangeExpr, fn: RangeFunction | "instant"): PlannedSelector => {
		const source = sources.get(node.metric) ?? null;
		const rangeMs = node.t === "range" ? Math.round(node.range * 1000) : LOOKBACK_MS;
		const offsetMs = Math.round(node.offset * 1000);
		if (rangeMs < 1) throw new QueryError(400, "parse", m.QUERY_PARSE_DURATION(String(node.t === "range" ? node.range : 0)));
		if (grid.endMs - grid.startMs + rangeMs + offsetMs > QUERY_LIMITS.maxSpanMs) {
			throw new QueryError(400, "limit", m.QUERY_SPAN_TOO_LONG(Math.round(QUERY_LIMITS.maxSpanMs / 86_400_000)));
		}
		if (source) {
			const kind = kindOf(source);
			if (fn === "instant" && kind === "events") throw new QueryError(400, "unsupported", m.QUERY_EVENTS_NEED_FUNCTION(node.metric));
			if ((fn === "rate" || fn === "increase" || fn === "irate") && kind === "gauge") throw new QueryError(400, "unsupported", m.QUERY_COUNTER_FUNCTION(fn, node.metric));
			if (fn === "irate" && kind === "events") throw new QueryError(400, "unsupported", m.QUERY_IRATE_EVENTS(node.metric));
		}
		const gMs = grid.instant ? rangeMs : gcd(grid.stepMs, rangeMs);
		const nb = grid.instant ? 1 : Math.round(((grid.times.length - 1) * grid.stepMs + rangeMs) / gMs);
		if (nb > QUERY_LIMITS.maxBuckets) throw new QueryError(400, "limit", m.QUERY_GRID_TOO_FINE);
		const originMs = grid.startMs - offsetMs - rangeMs;
		const group = groupOf.get(node) ?? null;
		return {
			node,
			fn,
			rangeMs,
			plan: source ? { source, matchers: node.matchers, groupBy: group, originMs, gMs, nb, reveal, useRollup: false } : null,
		};
	};

	visit(expr, null);
	return { selectors, pushed };
}
