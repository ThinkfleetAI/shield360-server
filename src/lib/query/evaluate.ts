import getMessage from "@/constants/messages";
import { QueryError, unsupported } from "@/lib/query/errors";
import type { AggOp, BinOp, Expr, RangeExpr, RangeFunction, SelectorExpr } from "@/lib/query/promql/ast";

// SHIELD: query engine — PromQL evaluated over the matrices ClickHouse returned.
//
// Pure and synchronous: given each selector's buckets (sql.ts) it computes
// the query at every step. The semantics, where they differ from Prometheus,
// are stated here and in the PR, never left to chance:
//
//   - A window is (t - range - offset, t - offset], made of whole buckets.
//   - Counters are not extrapolated to the window's edges: increase() is the
//     sum of increases between consecutive samples whose later sample falls
//     in the window (so it is exact for event sources and never larger than
//     what happened). rate() is that divided by the range.
//   - An event source's window with no events is 0 for rate, increase,
//     sum_over_time and count_over_time (nothing happened), and empty for the
//     others.
//   - A bare selector of a sampled metric is its last sample in the 5 minutes
//     before each step (rounded up to the bucket).

export type Labels = Record<string, string>;
export type Series = { labels: Labels; values: (number | null)[] };
export type Value = { t: "vector"; series: Series[] } | { t: "scalar"; values: number[] } | { t: "string"; v: string };

export type Bucket = { sv: number; sd: number; c: number; mn: number; mx: number; lv: number; ld: number; ldt: number };
export type FetchedSeries = { labels: Labels; buckets: (Bucket | null)[] };

/** How one selector was read: the grid it was bucketed on and how to read its windows. */
export type SelectorRead = {
	kind: "events" | "gauge" | "counter";
	/** Range function applied to it, or "instant" for a bare selector. */
	fn: RangeFunction | "instant";
	rangeMs: number;
	gMs: number;
	/** Grouped in SQL for a pushed-down sum: the series are already the groups. */
	pushed: boolean;
	series: FetchedSeries[];
};

export type EvalContext = {
	times: number[];
	stepMs: number;
	/** Each selector node's read (plan.ts); for formulas, the named queries. */
	read: (node: SelectorExpr | RangeExpr) => SelectorRead | Value;
	/** Aggregations evaluated in SQL: the aggregation node's selector. */
	pushed: ReadonlyMap<Expr, SelectorExpr | RangeExpr>;
	maxSeries: number;
};

const msg = () => getMessage();

function tooManySeries(max: number): QueryError {
	return new QueryError(400, "limit", msg().QUERY_TOO_MANY_SERIES(max));
}

/** A label set's identity, label order aside. */
export function signature(labels: Labels, keep?: (name: string) => boolean): string {
	return JSON.stringify(
		Object.keys(labels)
			.filter((k) => (keep ? keep(k) : true))
			.sort()
			.map((k) => [k, labels[k]])
	);
}

const withoutName = (labels: Labels): Labels => {
	const { __name__: _drop, ...rest } = labels;
	return rest;
};

/** One window's statistics across buckets [i0, i0 + len). */
function windowOf(buckets: (Bucket | null)[], i0: number, len: number) {
	let sv = 0;
	let sd = 0;
	let c = 0;
	let mn = Infinity;
	let mx = -Infinity;
	let last: Bucket | null = null;
	for (let i = Math.max(0, i0); i < Math.min(buckets.length, i0 + len); i++) {
		const b = buckets[i];
		if (!b || b.c <= 0) continue;
		sv += b.sv;
		sd += b.sd;
		c += b.c;
		mn = Math.min(mn, b.mn);
		mx = Math.max(mx, b.mx);
		last = b;
	}
	return { sv, sd, c, mn, mx, last };
}

/** A range function (or a bare selector) over one series' buckets, at every step. */
export function applyRange(read: SelectorRead, buckets: (Bucket | null)[], steps: number, stepMs: number): (number | null)[] {
	const len = Math.round(read.rangeMs / read.gMs);
	const stride = Math.round(stepMs / read.gMs);
	const seconds = read.rangeMs / 1000;
	const events = read.kind === "events";
	const out: (number | null)[] = [];
	for (let k = 0; k < steps; k++) {
		const w = windowOf(buckets, k * stride, len);
		const empty = w.c === 0;
		switch (read.fn) {
			case "increase":
				out.push(empty ? (events ? 0 : null) : w.sd);
				break;
			case "rate":
				out.push(empty ? (events ? 0 : null) : w.sd / seconds);
				break;
			case "irate":
				out.push(!w.last || w.last.ldt <= 0 ? null : w.last.ld / (w.last.ldt / 1000));
				break;
			case "sum_over_time":
				out.push(empty ? (events ? 0 : null) : w.sv);
				break;
			case "count_over_time":
				out.push(empty ? (events ? 0 : null) : w.c);
				break;
			case "avg_over_time":
				out.push(empty ? null : w.sv / w.c);
				break;
			case "min_over_time":
				out.push(empty ? null : w.mn);
				break;
			case "max_over_time":
				out.push(empty ? null : w.mx);
				break;
			case "last_over_time":
			case "instant":
				out.push(w.last ? w.last.lv : null);
				break;
		}
	}
	return out;
}

function selectorValue(node: SelectorExpr | RangeExpr, ctx: EvalContext, fn: RangeFunction | "instant"): Value {
	const read = ctx.read(node);
	if ("t" in read) return read;
	if (read.fn !== fn) throw new QueryError(503, "unavailable", msg().QUERY_INTERNAL);
	const keepName = fn === "instant";
	const series: Series[] = [];
	for (const s of read.series) {
		const values = applyRange(read, s.buckets, ctx.times.length, ctx.stepMs);
		if (values.every((v) => v === null)) continue;
		series.push({ labels: keepName ? { ...s.labels, __name__: node.metric } : withoutName(s.labels), values });
	}
	if (series.length > ctx.maxSeries) throw tooManySeries(ctx.maxSeries);
	return { t: "vector", series };
}

function scalarOf(value: Value, what: string): number[] {
	if (value.t === "scalar") return value.values;
	throw new QueryError(400, "parse", msg().QUERY_EXPECTED_SCALAR(what));
}

function vectorOf(value: Value, what: string): Series[] {
	if (value.t === "vector") return value.series;
	throw new QueryError(400, "parse", msg().QUERY_EXPECTED_VECTOR(what));
}

const MATH: Record<string, (x: number) => number> = {
	abs: Math.abs,
	ceil: Math.ceil,
	floor: Math.floor,
	round: Math.round,
	sqrt: Math.sqrt,
	exp: Math.exp,
	ln: Math.log,
	log2: Math.log2,
	log10: Math.log10,
};

function mapSeries(series: Series[], f: (x: number, k: number) => number): Series[] {
	return series.map((s) => ({ labels: withoutName(s.labels), values: s.values.map((v, k) => (v === null ? null : f(v, k))) }));
}

/** Prometheus' histogram_quantile over cumulative `le` buckets. */
export function bucketQuantile(q: number, buckets: { le: number; count: number }[]): number | null {
	if (!buckets.length) return null;
	if (Number.isNaN(q)) return NaN;
	if (q < 0) return -Infinity;
	if (q > 1) return Infinity;
	const sorted = [...buckets].sort((a, b) => a.le - b.le);
	if (sorted[sorted.length - 1].le !== Infinity) return NaN;
	// Counts must not decrease; rounding in rates can make them, as Prometheus fixes.
	for (let i = 1; i < sorted.length; i++) sorted[i] = { ...sorted[i], count: Math.max(sorted[i].count, sorted[i - 1].count) };
	const total = sorted[sorted.length - 1].count;
	if (total <= 0) return NaN;
	const rank = q * total;
	let i = sorted.findIndex((b) => b.count >= rank);
	if (i < 0) i = sorted.length - 1;
	if (sorted[i].le === Infinity) return sorted.length > 1 ? sorted[sorted.length - 2].le : NaN;
	if (i === 0 && sorted[0].le <= 0) return sorted[0].le;
	const lower = i === 0 ? 0 : sorted[i - 1].le;
	const below = i === 0 ? 0 : sorted[i - 1].count;
	const inBucket = sorted[i].count - below;
	if (inBucket <= 0) return sorted[i].le;
	return lower + (sorted[i].le - lower) * ((rank - below) / inBucket);
}

function histogramQuantile(q: number[], series: Series[], steps: number): Series[] {
	const groups = new Map<string, { labels: Labels; members: { le: number; values: (number | null)[] }[] }>();
	for (const s of series) {
		const raw = s.labels.le;
		if (raw === undefined) continue;
		const le = raw === "+Inf" ? Infinity : Number(raw);
		if (Number.isNaN(le)) continue;
		const { le: _le, ...rest } = withoutName(s.labels);
		const key = signature(rest);
		const group = groups.get(key) ?? { labels: rest, members: [] };
		group.members.push({ le, values: s.values });
		groups.set(key, group);
	}
	const out: Series[] = [];
	for (const group of Array.from(groups.values())) {
		const values: (number | null)[] = [];
		for (let k = 0; k < steps; k++) {
			const at = group.members.filter((m) => m.values[k] !== null).map((m) => ({ le: m.le, count: m.values[k] as number }));
			values.push(at.length ? bucketQuantile(q[k], at) : null);
		}
		if (values.some((v) => v !== null)) out.push({ labels: group.labels, values });
	}
	return out;
}

function callValue(e: Extract<Expr, { t: "call" }>, ctx: EvalContext): Value {
	const m = msg();
	const steps = ctx.times.length;
	const args = e.args;
	switch (e.fn) {
		case "rate":
		case "irate":
		case "increase":
		case "sum_over_time":
		case "count_over_time":
		case "avg_over_time":
		case "min_over_time":
		case "max_over_time":
		case "last_over_time": {
			if (args.length !== 1 || args[0].t !== "range") throw new QueryError(400, "parse", m.QUERY_EXPECTED_RANGE(e.fn));
			return selectorValue(args[0], ctx, e.fn);
		}
		case "histogram_quantile": {
			if (args.length !== 2) throw new QueryError(400, "parse", m.QUERY_PARSE_ARGS(e.fn));
			const q = scalarOf(evalExpr(args[0], ctx), e.fn);
			return { t: "vector", series: histogramQuantile(q, vectorOf(evalExpr(args[1], ctx), e.fn), steps) };
		}
		case "clamp":
		case "clamp_min":
		case "clamp_max": {
			const want = e.fn === "clamp" ? 3 : 2;
			if (args.length !== want) throw new QueryError(400, "parse", m.QUERY_PARSE_ARGS(e.fn));
			const v = vectorOf(evalExpr(args[0], ctx), e.fn);
			const a = scalarOf(evalExpr(args[1], ctx), e.fn);
			const b = want === 3 ? scalarOf(evalExpr(args[2], ctx), e.fn) : null;
			if (e.fn === "clamp") return { t: "vector", series: mapSeries(v, (x, k) => (a[k] > (b as number[])[k] ? NaN : Math.min(Math.max(x, a[k]), (b as number[])[k]))) };
			if (e.fn === "clamp_min") return { t: "vector", series: mapSeries(v, (x, k) => Math.max(x, a[k])) };
			return { t: "vector", series: mapSeries(v, (x, k) => Math.min(x, a[k])) };
		}
		default: {
			const f = MATH[e.fn];
			if (!f) throw unsupported(m.QUERY_FEATURE_FUNCTION(e.fn));
			if (e.fn === "round" && args.length === 2) {
				const v = vectorOf(evalExpr(args[0], ctx), e.fn);
				const to = scalarOf(evalExpr(args[1], ctx), e.fn);
				return { t: "vector", series: mapSeries(v, (x, k) => (to[k] === 0 ? x : Math.floor(x / to[k] + 0.5) * to[k])) };
			}
			if (args.length !== 1) throw new QueryError(400, "parse", m.QUERY_PARSE_ARGS(e.fn));
			const inner = evalExpr(args[0], ctx);
			if (inner.t === "scalar") throw new QueryError(400, "parse", m.QUERY_EXPECTED_VECTOR(e.fn));
			return { t: "vector", series: mapSeries(vectorOf(inner, e.fn), (x) => (e.fn === "round" ? Math.floor(x + 0.5) : f(x))) };
		}
	}
}

function groupKeyOf(labels: Labels, grouping: string[] | null, without: boolean): Labels {
	const out: Labels = {};
	if (without) {
		const drop = new Set([...(grouping ?? []), "__name__"]);
		for (const [k, v] of Object.entries(labels)) if (!drop.has(k)) out[k] = v;
		return out;
	}
	for (const k of grouping ?? []) if (labels[k] !== undefined && labels[k] !== "") out[k] = labels[k];
	return out;
}

function aggregate(op: AggOp, series: Series[], grouping: string[] | null, without: boolean, param: number[] | null, steps: number): Series[] {
	const groups = new Map<string, { labels: Labels; members: Series[] }>();
	for (const s of series) {
		const labels = groupKeyOf(s.labels, grouping, without);
		const key = signature(labels);
		const g = groups.get(key) ?? { labels, members: [] };
		g.members.push(s);
		groups.set(key, g);
	}
	if (op === "topk" || op === "bottomk") {
		const kept = new Map<Series, (number | null)[]>();
		for (const g of Array.from(groups.values())) {
			for (let k = 0; k < steps; k++) {
				const n = Math.floor((param as number[])[k]);
				const ranked = g.members.filter((s) => s.values[k] !== null && !Number.isNaN(s.values[k] as number));
				ranked.sort((a, b) => (op === "topk" ? (b.values[k] as number) - (a.values[k] as number) : (a.values[k] as number) - (b.values[k] as number)));
				for (const s of ranked.slice(0, Math.max(0, n))) {
					const values = kept.get(s) ?? new Array(steps).fill(null);
					values[k] = s.values[k];
					kept.set(s, values);
				}
			}
		}
		return Array.from(kept.entries()).map(([s, values]) => ({ labels: s.labels, values }));
	}
	const out: Series[] = [];
	for (const g of Array.from(groups.values())) {
		const values: (number | null)[] = [];
		for (let k = 0; k < steps; k++) {
			const xs = g.members.map((s) => s.values[k]).filter((v): v is number => v !== null);
			if (!xs.length) {
				values.push(null);
				continue;
			}
			switch (op) {
				case "sum":
					values.push(xs.reduce((a, b) => a + b, 0));
					break;
				case "avg":
					values.push(xs.reduce((a, b) => a + b, 0) / xs.length);
					break;
				case "min":
					values.push(Math.min(...xs));
					break;
				case "max":
					values.push(Math.max(...xs));
					break;
				case "count":
					values.push(xs.length);
					break;
			}
		}
		out.push({ labels: g.labels, values });
	}
	return out;
}

function arith(op: BinOp, a: number, b: number): number {
	switch (op) {
		case "+":
			return a + b;
		case "-":
			return a - b;
		case "*":
			return a * b;
		case "/":
			return a / b;
		case "%":
			return a % b;
		case "^":
			return Math.pow(a, b);
		case "==":
			return a === b ? 1 : 0;
		case "!=":
			return a !== b ? 1 : 0;
		case ">":
			return a > b ? 1 : 0;
		case "<":
			return a < b ? 1 : 0;
		case ">=":
			return a >= b ? 1 : 0;
		case "<=":
			return a <= b ? 1 : 0;
	}
}

const isComparison = (op: BinOp) => ["==", "!=", ">", "<", ">=", "<="].includes(op);

function binary(e: Extract<Expr, { t: "bin" }>, ctx: EvalContext): Value {
	const lhs = evalExpr(e.lhs, ctx);
	const rhs = evalExpr(e.rhs, ctx);
	if (lhs.t === "string" || rhs.t === "string") throw new QueryError(400, "parse", msg().QUERY_EXPECTED_VECTOR(e.op));
	const cmp = isComparison(e.op);
	if (lhs.t === "scalar" && rhs.t === "scalar") {
		if (cmp && !e.bool) throw new QueryError(400, "parse", msg().QUERY_PARSE_BOOL);
		return { t: "scalar", values: lhs.values.map((a, k) => arith(e.op, a, rhs.values[k])) };
	}
	// Vector and scalar: each value; a comparison without `bool` keeps the vector's value where true.
	if (lhs.t === "scalar" || rhs.t === "scalar") {
		const vector = (lhs.t === "vector" ? lhs : rhs) as { t: "vector"; series: Series[] };
		const scalar = (lhs.t === "scalar" ? lhs : rhs) as { t: "scalar"; values: number[] };
		const left = lhs.t === "vector";
		const series = vector.series.map((s) => {
			const values = s.values.map((v, k) => {
				if (v === null) return null;
				const [a, b] = left ? [v, scalar.values[k]] : [scalar.values[k], v];
				const r = arith(e.op, a, b);
				if (!cmp || e.bool) return r;
				return r === 1 ? v : null;
			});
			return { labels: cmp && !e.bool ? s.labels : withoutName(s.labels), values };
		});
		return { t: "vector", series: series.filter((s) => s.values.some((v) => v !== null)) };
	}
	// Vector and vector: one-to-one on the matching labels.
	const keep = e.on ? (k: string) => (e.on as string[]).includes(k) : (k: string) => k !== "__name__" && !(e.ignoring ?? []).includes(k);
	const right = new Map<string, Series>();
	for (const s of rhs.series) {
		const key = signature(s.labels, keep);
		if (right.has(key)) throw new QueryError(400, "unsupported", msg().QUERY_MANY_TO_MANY);
		right.set(key, s);
	}
	const seen = new Set<string>();
	const out: Series[] = [];
	for (const s of lhs.series) {
		const key = signature(s.labels, keep);
		const other = right.get(key);
		if (!other) continue;
		if (seen.has(key)) throw new QueryError(400, "unsupported", msg().QUERY_MANY_TO_MANY);
		seen.add(key);
		const values = s.values.map((a, k) => {
			const b = other.values[k];
			if (a === null || b === null) return null;
			const r = arith(e.op, a, b);
			if (!cmp || e.bool) return r;
			return r === 1 ? a : null;
		});
		if (values.every((v) => v === null)) continue;
		let labels: Labels;
		if (e.on) labels = Object.fromEntries(Object.entries(s.labels).filter(([k]) => (e.on as string[]).includes(k)));
		else labels = Object.fromEntries(Object.entries(withoutName(s.labels)).filter(([k]) => !(e.ignoring ?? []).includes(k)));
		if (cmp && !e.bool && !e.on && !e.ignoring) labels = s.labels;
		out.push({ labels, values });
	}
	return { t: "vector", series: out };
}

/** Evaluate one expression at every step. */
export function evalExpr(e: Expr, ctx: EvalContext): Value {
	const steps = ctx.times.length;
	switch (e.t) {
		case "num":
			return { t: "scalar", values: new Array(steps).fill(e.v) };
		case "str":
			return { t: "string", v: e.v };
		case "sel":
			return selectorValue(e, ctx, "instant");
		case "range":
			throw new QueryError(400, "parse", msg().QUERY_RANGE_NEEDS_FUNCTION);
		case "neg": {
			const inner = evalExpr(e.expr, ctx);
			if (inner.t === "scalar") return { t: "scalar", values: inner.values.map((v) => -v) };
			return { t: "vector", series: mapSeries(vectorOf(inner, "-"), (x) => -x) };
		}
		case "call":
			return callValue(e, ctx);
		case "agg": {
			const pushedSel = ctx.pushed.get(e);
			if (pushedSel) {
				const call = e.expr as Extract<Expr, { t: "call" }>;
				const value = selectorValue(pushedSel, ctx, call.fn as RangeFunction);
				return value;
			}
			const param = e.param ? scalarOf(evalExpr(e.param, ctx), e.op) : null;
			const inner = vectorOf(evalExpr(e.expr, ctx), e.op);
			const series = aggregate(e.op, inner, e.grouping, e.without, param, steps);
			if (series.length > ctx.maxSeries) throw tooManySeries(ctx.maxSeries);
			return { t: "vector", series };
		}
		case "bin": {
			const value = binary(e, ctx);
			if (value.t === "vector" && value.series.length > ctx.maxSeries) throw tooManySeries(ctx.maxSeries);
			return value;
		}
	}
}
