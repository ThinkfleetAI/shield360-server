// SHIELD: query engine — the PromQL tree the engine evaluates.
//
// Produced from Prometheus' own grammar (@prometheus-io/lezer-promql, parse.ts),
// narrowed to the subset the engine evaluates. Times are seconds.

export type MatchOp = "=" | "!=" | "=~" | "!~";

export type Matcher = { label: string; op: MatchOp; value: string };

export type AggOp = "sum" | "avg" | "min" | "max" | "count" | "topk" | "bottomk";

export type ArithOp = "+" | "-" | "*" | "/" | "%" | "^";
export type CompareOp = "==" | "!=" | ">" | "<" | ">=" | "<=";
export type BinOp = ArithOp | CompareOp;

/** An instant-vector selector: `metric{label="value"} offset 5m`. */
export type SelectorExpr = { t: "sel"; metric: string; matchers: Matcher[]; offset: number };

/** A range-vector selector: `metric{...}[5m] offset 1h`. */
export type RangeExpr = { t: "range"; metric: string; matchers: Matcher[]; offset: number; range: number };

export type Expr =
	| { t: "num"; v: number }
	| { t: "str"; v: string }
	| SelectorExpr
	| RangeExpr
	| { t: "call"; fn: string; args: Expr[] }
	| { t: "agg"; op: AggOp; grouping: string[] | null; without: boolean; param: Expr | null; expr: Expr }
	| { t: "bin"; op: BinOp; lhs: Expr; rhs: Expr; bool: boolean; on: string[] | null; ignoring: string[] | null }
	| { t: "neg"; expr: Expr };

/** Functions over a range vector, evaluated per window. */
export const RANGE_FUNCTIONS = ["rate", "irate", "increase", "sum_over_time", "count_over_time", "avg_over_time", "min_over_time", "max_over_time", "last_over_time"] as const;
export type RangeFunction = (typeof RANGE_FUNCTIONS)[number];

/** Functions over an instant vector, value by value. */
export const INSTANT_FUNCTIONS = ["abs", "ceil", "floor", "round", "sqrt", "exp", "ln", "log2", "log10", "clamp", "clamp_min", "clamp_max", "histogram_quantile"] as const;
export type InstantFunction = (typeof INSTANT_FUNCTIONS)[number];

export const AGG_OPS: readonly AggOp[] = ["sum", "avg", "min", "max", "count", "topk", "bottomk"];

export const isRangeFunction = (fn: string): fn is RangeFunction => (RANGE_FUNCTIONS as readonly string[]).includes(fn);
export const isInstantFunction = (fn: string): fn is InstantFunction => (INSTANT_FUNCTIONS as readonly string[]).includes(fn);

/** Every selector in a tree, in order, with the range function that reads it (if any). */
export function selectorsOf(expr: Expr): { sel: SelectorExpr | RangeExpr; fn: RangeFunction | null }[] {
	const out: { sel: SelectorExpr | RangeExpr; fn: RangeFunction | null }[] = [];
	const walk = (e: Expr) => {
		switch (e.t) {
			case "sel":
				out.push({ sel: e, fn: null });
				return;
			case "range":
				out.push({ sel: e, fn: null });
				return;
			case "call":
				if (isRangeFunction(e.fn) && e.args[0]?.t === "range") {
					out.push({ sel: e.args[0], fn: e.fn });
					return;
				}
				e.args.forEach(walk);
				return;
			case "agg":
				if (e.param) walk(e.param);
				walk(e.expr);
				return;
			case "bin":
				walk(e.lhs);
				walk(e.rhs);
				return;
			case "neg":
				walk(e.expr);
				return;
			default:
				return;
		}
	};
	walk(expr);
	return out;
}
