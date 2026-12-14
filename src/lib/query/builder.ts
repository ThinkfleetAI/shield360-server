import { promString } from "@/lib/alerts/prometheus/promql";
import getMessage from "@/constants/messages";
import { QueryError } from "@/lib/query/errors";
import { durationSeconds } from "@/lib/query/promql/parse";

// SHIELD: query engine — the builder's form, written as PromQL.
//
// The builder is a form over the same engine: a source, filters, a function
// over a window, and an optional aggregation. It compiles to PromQL, which the
// server parses and checks like any typed query, so there is one path to the
// data and the editor can show the PromQL a form stands for. Pure.

export const BUILDER_FUNCTIONS = ["rate", "increase", "sum_over_time", "count_over_time", "avg_over_time", "min_over_time", "max_over_time", "last_over_time"] as const;
export type BuilderFunction = (typeof BUILDER_FUNCTIONS)[number];
export const BUILDER_AGGREGATIONS = ["sum", "avg", "min", "max", "count"] as const;
export type BuilderAggregation = (typeof BUILDER_AGGREGATIONS)[number];
export const BUILDER_OPS = ["=", "!=", "=~", "!~"] as const;

export type BuilderFilter = { label: string; op: (typeof BUILDER_OPS)[number]; value: string };

export type BuilderQuery = {
	source: string;
	filters?: BuilderFilter[];
	/** Null: the bare series (sampled metrics only). */
	fn?: BuilderFunction | null;
	/** The window of `fn`, a PromQL duration ("5m"). */
	range?: string;
	aggregate?: BuilderAggregation | null;
	by?: string[];
};

const IDENT = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LABEL = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const MAX_FILTERS = 20;

const labelText = (name: string) => (LABEL.test(name) ? name : promString(name));

function bad(): QueryError {
	return new QueryError(400, "malformed", getMessage().QUERY_BUILDER_INVALID);
}

/** The PromQL a builder form stands for; throws 400 on a form that is not one. */
export function builderToPromQl(input: unknown): string {
	if (!input || typeof input !== "object") throw bad();
	const q = input as Record<string, unknown>;
	if (typeof q.source !== "string" || !q.source || q.source.length > 256) throw bad();
	const filters = q.filters ?? [];
	if (!Array.isArray(filters) || filters.length > MAX_FILTERS) throw bad();
	const matchers = filters.map((f) => {
		const filter = f as Record<string, unknown>;
		if (typeof filter?.label !== "string" || !filter.label || filter.label.length > 128) throw bad();
		if (!(BUILDER_OPS as readonly unknown[]).includes(filter.op)) throw bad();
		if (typeof filter.value !== "string" || filter.value.length > 1024) throw bad();
		return `${labelText(filter.label)}${filter.op}${promString(filter.value)}`;
	});
	const source = q.source;
	let selector = IDENT.test(source) ? `${source}${matchers.length ? `{${matchers.join(", ")}}` : ""}` : `{${[promString(source), ...matchers].join(", ")}}`;
	const fn = q.fn ?? null;
	if (fn !== null && !(BUILDER_FUNCTIONS as readonly unknown[]).includes(fn)) throw bad();
	let expr = selector;
	if (fn) {
		const range = typeof q.range === "string" ? q.range.trim() : "";
		durationSeconds(range);
		selector = `${selector}[${range}]`;
		expr = `${fn}(${selector})`;
	}
	const aggregate = q.aggregate ?? null;
	if (aggregate !== null && !(BUILDER_AGGREGATIONS as readonly unknown[]).includes(aggregate)) throw bad();
	if (aggregate) {
		const by = q.by ?? [];
		if (!Array.isArray(by) || by.length > 10 || by.some((l) => typeof l !== "string" || !l || l.length > 128)) throw bad();
		expr = by.length ? `${aggregate} by (${(by as string[]).map(labelText).join(", ")}) (${expr})` : `${aggregate}(${expr})`;
	}
	return expr;
}
