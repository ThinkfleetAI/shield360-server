import { promString } from "@/lib/alerts/prometheus/promql";
import type { Expr, Matcher } from "@/lib/query/promql/ast";

// SHIELD: migration — writing PromQL text for the query engine. Every value
// goes through promString (a PromQL string literal), every label name that is
// not a plain identifier is quoted ({"host.name"="web-1"}), and OTel metric
// names are written in their Prometheus form (dots as underscores), which the
// engine resolves to the stored name (lib/query/catalog.ts). Pure.

const IDENT = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
/** An OTel name's Prometheus form, as the engine matches it (lib/query/sources.ts promName). */
export const promName = (name: string) => name.replace(/[^a-zA-Z0-9_:]/g, "_");
const LABEL = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export const labelText = (name: string) => (LABEL.test(name) ? name : promString(name));

export function matcherText(m: Matcher): string {
	return `${labelText(m.label)}${m.op}${promString(m.value)}`;
}

/** A selector: `metric{a="b"}`. OTel names are written in their Prometheus form. */
export function selectorText(metric: string, matchers: readonly Matcher[]): string {
	const name = IDENT.test(metric) ? metric : promName(metric);
	return matchers.length ? `${name}{${matchers.map(matcherText).join(", ")}}` : name;
}

export function durationText(seconds: number): string {
	const s = Math.max(1, Math.round(seconds));
	if (s % 604_800 === 0) return `${s / 604_800}w`;
	if (s % 86_400 === 0) return `${s / 86_400}d`;
	if (s % 3_600 === 0) return `${s / 3_600}h`;
	if (s % 60 === 0) return `${s / 60}m`;
	return `${s}s`;
}

export const groupingText = (labels: readonly string[]) => labels.map(labelText).join(", ");

/** `agg by (a, b) (inner)`, or `agg(inner)` without labels. */
export function aggregateText(op: string, by: readonly string[], inner: string, param?: string): string {
	const body = param !== undefined ? `${param}, ${inner}` : inner;
	return by.length ? `${op} by (${groupingText(by)}) (${body})` : `${op}(${body})`;
}

/** A number as PromQL accepts it. */
export function numberText(v: number): string {
	if (Number.isNaN(v)) return "NaN";
	if (!Number.isFinite(v)) return v > 0 ? "+Inf" : "-Inf";
	return String(v);
}

const BIN_PREC: Record<string, number> = { "==": 1, "!=": 1, ">": 1, "<": 1, ">=": 1, "<=": 1, "+": 2, "-": 2, "*": 3, "/": 3, "%": 3, "^": 4 };

/**
 * The engine's tree (lib/query/promql/ast.ts) back as PromQL text: used to
 * rename metrics and labels in a Grafana query and write it out again.
 */
export function printExpr(e: Expr, parentPrec = 0): string {
	switch (e.t) {
		case "num":
			return numberText(e.v);
		case "str":
			return promString(e.v);
		case "sel":
			return `${selectorText(e.metric, e.matchers)}${e.offset ? ` offset ${durationText(e.offset)}` : ""}`;
		case "range":
			return `${selectorText(e.metric, e.matchers)}[${durationText(e.range)}]${e.offset ? ` offset ${durationText(e.offset)}` : ""}`;
		case "call":
			return `${e.fn}(${e.args.map((a) => printExpr(a)).join(", ")})`;
		case "agg": {
			const modifier = e.grouping ? ` ${e.without ? "without" : "by"} (${groupingText(e.grouping)})` : "";
			const args = e.param ? `${printExpr(e.param)}, ${printExpr(e.expr)}` : printExpr(e.expr);
			return `${e.op}${modifier} (${args})`;
		}
		case "neg":
			return `-${printExpr(e.expr, 5)}`;
		case "bin": {
			const prec = BIN_PREC[e.op] ?? 1;
			const matching = e.on ? ` on (${groupingText(e.on)})` : e.ignoring ? ` ignoring (${groupingText(e.ignoring)})` : "";
			// `^` is right-associative; everything else left.
			const lhs = printExpr(e.lhs, e.op === "^" ? prec + 1 : prec);
			const rhs = printExpr(e.rhs, e.op === "^" ? prec : prec + 1);
			const text = `${lhs} ${e.op}${e.bool ? " bool" : ""}${matching} ${rhs}`;
			return prec < parentPrec ? `(${text})` : text;
		}
	}
}

/** Every selector of a tree, to rename in place. */
export function eachSelector(e: Expr, visit: (sel: Extract<Expr, { t: "sel" | "range" }>) => void): void {
	switch (e.t) {
		case "sel":
		case "range":
			visit(e);
			return;
		case "call":
			e.args.forEach((a) => eachSelector(a, visit));
			return;
		case "agg":
			if (e.param) eachSelector(e.param, visit);
			eachSelector(e.expr, visit);
			return;
		case "neg":
			eachSelector(e.expr, visit);
			return;
		case "bin":
			eachSelector(e.lhs, visit);
			eachSelector(e.rhs, visit);
			return;
		default:
			return;
	}
}

/** Every grouping list of a tree (by, without, on, ignoring), to rename in place. */
export function eachGrouping(e: Expr, visit: (labels: string[]) => void): void {
	switch (e.t) {
		case "call":
			e.args.forEach((a) => eachGrouping(a, visit));
			return;
		case "agg":
			if (e.grouping) visit(e.grouping);
			if (e.param) eachGrouping(e.param, visit);
			eachGrouping(e.expr, visit);
			return;
		case "neg":
			eachGrouping(e.expr, visit);
			return;
		case "bin":
			if (e.on) visit(e.on);
			if (e.ignoring) visit(e.ignoring);
			eachGrouping(e.lhs, visit);
			eachGrouping(e.rhs, visit);
			return;
		default:
			return;
	}
}
