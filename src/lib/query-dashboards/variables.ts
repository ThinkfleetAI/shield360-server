import { parser } from "@prometheus-io/lezer-promql";
import getMessage from "@/constants/messages";
import { promString } from "@/lib/alerts/prometheus/promql";
import { builderToPromQl } from "@/lib/query/builder";
import { unquote } from "@/lib/query/promql/parse";
import { QueryDashboardError } from "@/lib/query-dashboards/errors";

// SHIELD: query dashboards — variables ($service, $app, …) chosen in a bar
// above the panels and put into the panels' PromQL.
//
// Safety: a variable may stand only for a label matcher's whole value
// (`{service="$service"}` or `{service=~"$service"}`). Substitution walks
// Prometheus' own grammar (@prometheus-io/lezer-promql), finds each such
// matcher, and writes the chosen value back as a PromQL string literal
// (promString escapes it), regex-escaped where the matcher is a regex. The
// engine then parses that text like any query and binds the value as a
// ClickHouse parameter (lib/query/sql.ts), so a chosen value can never change
// the query's shape or reach SQL as text. A `$name` anywhere else is not
// PromQL and is refused by the parser.
//
// Pure and client-safe: the dashboard runs it in the browser before calling
// POST /api/query, and the server runs it to check a saved definition. A
// value chosen in the browser grants nothing: the engine authorizes every
// source the resulting query reads, for the person asking.

export const VARIABLE_KINDS = ["custom", "query"] as const;
export type VariableKind = (typeof VARIABLE_KINDS)[number];

export type QdVariable = {
	/** Referenced as "$name" (or "${name}") in a label matcher's value. */
	name: string;
	label: string;
	kind: VariableKind;
	/** kind "custom": the values offered. */
	values?: string[];
	/** kind "query": the source whose label values are offered. */
	source?: string;
	/** kind "query": the label. */
	labelKey?: string;
	multi: boolean;
	includeAll: boolean;
};

/** What a viewer chose: values per variable name. Empty means All. */
export type VariableSelection = Record<string, string[]>;

export const VARIABLE_LIMITS = Object.freeze({ variables: 10, options: 200, valueLength: 200, labelLength: 60 });

const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const LABEL_KEY = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/;
const SOURCE = /^[a-zA-Z_:][a-zA-Z0-9_:.]{0,255}$/;
const VALUE = /^[^\u0000-\u001f\u007f]{1,200}$/;
/** A matcher value that is a variable reference: "$name" or "${name}". */
const REF = /^\$(?:([a-z][a-z0-9_]{0,31})|\{([a-z][a-z0-9_]{0,31})\})$/;

const m = () => getMessage();
const bad = (message: string) => new QueryDashboardError(400, "variables", message);

/** The variable a matcher value names, or null. */
export function variableRef(value: string): string | null {
	const match = REF.exec(value);
	return match ? (match[1] ?? match[2]) : null;
}

/** Check and normalize variable definitions from a request body. */
export function parseVariables(input: unknown): QdVariable[] {
	if (input === undefined || input === null) return [];
	if (!Array.isArray(input)) throw bad(m().QD_VARIABLES_INVALID);
	if (input.length > VARIABLE_LIMITS.variables) throw bad(m().QD_VARIABLES_TOO_MANY(VARIABLE_LIMITS.variables));
	const seen = new Set<string>();
	return input.map((raw, i) => {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad(m().QD_VARIABLE_INVALID(i + 1));
		const v = raw as Record<string, unknown>;
		const name = typeof v.name === "string" ? v.name.trim() : "";
		if (!NAME.test(name)) throw bad(m().QD_VARIABLE_BAD_NAME(i + 1));
		if (seen.has(name)) throw bad(m().QD_VARIABLE_DUPLICATE(name));
		seen.add(name);
		const label = typeof v.label === "string" && v.label.trim() ? v.label.trim() : name;
		if (label.length > VARIABLE_LIMITS.labelLength || !VALUE.test(label)) throw bad(m().QD_VARIABLE_INVALID(i + 1));
		if (!(VARIABLE_KINDS as readonly unknown[]).includes(v.kind)) throw bad(m().QD_VARIABLE_INVALID(i + 1));
		const out: QdVariable = { name, label, kind: v.kind as VariableKind, multi: v.multi === true, includeAll: v.includeAll === true };
		if (out.kind === "custom") {
			const values = Array.isArray(v.values) ? v.values.map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean) : [];
			if (!values.length || values.length > VARIABLE_LIMITS.options || values.some((x) => !VALUE.test(x))) throw bad(m().QD_VARIABLE_BAD_VALUES(name));
			out.values = Array.from(new Set(values));
		} else {
			const source = typeof v.source === "string" ? v.source.trim() : "";
			const labelKey = typeof v.labelKey === "string" ? v.labelKey.trim() : "";
			if (!SOURCE.test(source) || !LABEL_KEY.test(labelKey)) throw bad(m().QD_VARIABLE_BAD_SOURCE(name));
			out.source = source;
			out.labelKey = labelKey;
		}
		return out;
	});
}

/** The PromQL whose series' `labelKey` values a query variable offers (count per value over the last hour). */
export function variableOptionsExpr(v: QdVariable): string {
	if (v.kind !== "query" || !v.source || !v.labelKey) throw bad(m().QD_VARIABLE_BAD_SOURCE(v.name));
	return builderToPromQl({ source: v.source, fn: "count_over_time", range: "1h", aggregate: "count", by: [v.labelKey] });
}

/** A query variable's options from an engine result: distinct values, sorted, bounded. */
export function optionsFromSeries(series: readonly { labels: Record<string, string> }[], labelKey: string): string[] {
	const values = new Set<string>();
	for (const s of series) {
		const value = s.labels?.[labelKey];
		if (typeof value === "string" && value && VALUE.test(value)) values.add(value);
		if (values.size >= VARIABLE_LIMITS.options) break;
	}
	return Array.from(values).sort((a, b) => a.localeCompare(b));
}

/** RE2 metacharacters, escaped so a chosen value matches only itself. */
export const escapeRegex = (value: string) => value.replace(/[\\.^$|?*+()[\]{}]/g, "\\$&");

type Edit = { from: number; to: number; text: string };

type Node = ReturnType<typeof parser.parse>["topNode"];

function childrenOf(node: Node): Node[] {
	const out: Node[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) out.push(child);
	return out;
}

/** Every label matcher of an expression whose value is a variable reference, with its op and value positions. */
function variableMatchers(expr: string): { name: string; op: string; opFrom: number; valueTo: number }[] {
	const found: { name: string; op: string; opFrom: number; valueTo: number }[] = [];
	const tree = parser.parse(expr);
	tree.iterate({
		enter(ref) {
			if (ref.name !== "UnquotedLabelMatcher" && ref.name !== "QuotedLabelMatcher" && ref.name !== "LabelMatcher") return;
			const parts = childrenOf(ref.node);
			const opIndex = parts.findIndex((p) => p.name === "MatchOp");
			const value = opIndex >= 0 ? parts.slice(opIndex + 1).find((p) => p.name === "StringLiteral") : undefined;
			if (opIndex < 0 || !value) return false;
			let text: string;
			try {
				text = unquote(expr.slice(value.from, value.to));
			} catch {
				return false;
			}
			const name = variableRef(text);
			if (name) found.push({ name, op: expr.slice(parts[opIndex].from, parts[opIndex].to), opFrom: parts[opIndex].from, valueTo: value.to });
			return false;
		},
	});
	return found;
}

/** The variables an expression refers to. */
export function referencedVariables(expr: string): Set<string> {
	return new Set(variableMatchers(expr).map((x) => x.name));
}

/** The matcher text standing for a variable's chosen values. */
function matcherFor(op: string, values: readonly string[] | "all"): string {
	// All: no filter at all, whatever the operator.
	if (values === "all") return `=~${promString(".*")}`;
	const negative = op === "!=" || op === "!~";
	if (values.length === 1) {
		const value = op === "=~" || op === "!~" ? escapeRegex(values[0]) : values[0];
		return `${op}${promString(value)}`;
	}
	return `${negative ? "!~" : "=~"}${promString(values.map(escapeRegex).join("|"))}`;
}

/**
 * The chosen values of each variable, or "all": nothing chosen, All chosen,
 * or a variable allowing All with every value chosen. A variable that does
 * not allow All, with nothing chosen, takes its first option when it has one.
 */
export function resolvedValues(v: QdVariable, selection: VariableSelection, options?: readonly string[]): string[] | "all" {
	const chosen = (selection[v.name] || []).filter((x) => typeof x === "string" && x && x.length <= VARIABLE_LIMITS.valueLength);
	if (!chosen.length) {
		if (v.includeAll) return "all";
		const first = (options ?? v.values ?? [])[0];
		return first ? [first] : "all";
	}
	return v.multi ? Array.from(new Set(chosen)).slice(0, VARIABLE_LIMITS.options) : [chosen[0]];
}

/**
 * The expression with every variable matcher written out for the chosen
 * values. Throws a 400 for a reference to a variable the dashboard does not
 * define.
 */
export function substituteVariables(expr: string, variables: readonly QdVariable[], selection: VariableSelection, options: Record<string, readonly string[]> = {}): string {
	if (!expr.includes("$")) return expr;
	const byName = new Map(variables.map((v) => [v.name, v]));
	const edits: Edit[] = variableMatchers(expr).map(({ name, op, opFrom, valueTo }) => {
		const v = byName.get(name);
		if (!v) throw bad(m().QD_VARIABLE_UNKNOWN(name));
		return { from: opFrom, to: valueTo, text: matcherFor(op, resolvedValues(v, selection, options[name])) };
	});
	let out = expr;
	for (const edit of edits.sort((a, b) => b.from - a.from)) out = out.slice(0, edit.from) + edit.text + out.slice(edit.to);
	return out;
}
