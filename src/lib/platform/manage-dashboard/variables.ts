// SHIELD: dashboard variables — $service, $model, $environment, $host and
// custom ones (a fixed list, or the values a query returns), saved with the
// board, chosen in a bar above its widgets, and substituted into widget SQL.
//
// Safety, in order:
// 1. Definitions are checked when saved: a name is a short identifier, a
//    query variable's SQL passes the same read-only statement check as widget
//    SQL, lists and counts are bounded.
// 2. A value chosen in the browser is never trusted. The query-run route
//    takes the board's saved definitions, works out each variable's allowed
//    values on the server (the built-in queries below, the saved query, or
//    the saved list), and keeps only chosen values that are on that list.
//    "All" (or nothing chosen) is the whole allowed list.
// 3. `$name` in widget SQL becomes a `{{filter.vars.name}}` placeholder,
//    which the widget binder turns into a ClickHouse query parameter: never
//    pasted into the statement. A `vars` key sent in the request's own
//    filter is dropped before the validated values are put there.
//
// Pure and client-safe: the editor, the bar and the server read it.

import { lexClickHouseSql, quotedContent } from "./sql-lexer";
import { MAX_WIDGET_SQL_LENGTH, validateWidgetSql } from "./widget-sql-safety";

export const VARIABLE_KINDS = ["service", "model", "environment", "host", "query", "custom"] as const;
export type VariableKind = (typeof VARIABLE_KINDS)[number];
export const BUILT_IN_KINDS: readonly VariableKind[] = ["service", "model", "environment", "host"];

export type DashboardVariable = {
	/** Referenced as $name in widget SQL. */
	name: string;
	label: string;
	kind: VariableKind;
	/** kind "query": a SELECT whose first column is the values. */
	query?: string;
	/** kind "custom": the values. */
	values?: string[];
	/** More than one value can be chosen; $name is then a list (use `IN $name`). */
	multi: boolean;
	/** "All" can be chosen; $name is then a list of every value. */
	includeAll: boolean;
};

/** What a viewer chose: values per variable name. Empty means All (or nothing yet). */
export type VariableSelection = Record<string, string[]>;

export const MAX_VARIABLES = 10;
export const MAX_OPTIONS = 200;
export const MAX_VALUE_LENGTH = 200;
export const MAX_LABEL_LENGTH = 60;
export const MAX_VARIABLE_QUERY_LENGTH = 10_000;
const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const VALUE = /^[^\u0000-\u001f\u007f]{1,200}$/;

/** The URL key a variable's chosen values travel under: ?var-service=checkout. */
export const urlKey = (name: string) => `var-${name}`;

/** Names $name may not take: they would shadow the filter's own keys. */
const RESERVED = new Set(["timelimit", "environment_filter", "vars", "limit", "offset"]);

export type VariableErrorCode = "not_list" | "too_many" | "name" | "duplicate" | "label" | "kind" | "query" | "values";
export type VariableError = { code: VariableErrorCode; index?: number; detail?: string };

/** Check and normalize definitions from a request body. */
export function parseVariables(input: unknown): { variables: DashboardVariable[] } | { error: VariableError } {
	if (!Array.isArray(input)) return { error: { code: "not_list" } };
	if (input.length > MAX_VARIABLES) return { error: { code: "too_many" } };
	const out: DashboardVariable[] = [];
	const seen = new Set<string>();
	for (let i = 0; i < input.length; i++) {
		const raw = input[i] as Record<string, unknown>;
		if (!raw || typeof raw !== "object") return { error: { code: "name", index: i } };
		const name = typeof raw.name === "string" ? raw.name.trim() : "";
		if (!NAME.test(name) || RESERVED.has(name)) return { error: { code: "name", index: i } };
		if (seen.has(name)) return { error: { code: "duplicate", index: i } };
		seen.add(name);
		const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : name;
		if (label.length > MAX_LABEL_LENGTH || !VALUE.test(label)) return { error: { code: "label", index: i } };
		const kind = raw.kind;
		if (typeof kind !== "string" || !(VARIABLE_KINDS as readonly string[]).includes(kind)) return { error: { code: "kind", index: i } };
		const v: DashboardVariable = { name, label, kind: kind as VariableKind, multi: raw.multi === true, includeAll: raw.includeAll === true };
		if (kind === "query") {
			const query = typeof raw.query === "string" ? raw.query.trim() : "";
			if (!query || query.length > MAX_VARIABLE_QUERY_LENGTH || query.length > MAX_WIDGET_SQL_LENGTH) return { error: { code: "query", index: i } };
			const check = validateWidgetSql(query);
			if (!check.valid) return { error: { code: "query", index: i, detail: check.error } };
			// A variable's query may use the dashboard filter, but not other variables.
			if (referencedVariables(query).size) return { error: { code: "query", index: i } };
			v.query = query;
		}
		if (kind === "custom") {
			const values = Array.isArray(raw.values) ? raw.values.map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean) : [];
			if (!values.length || values.length > MAX_OPTIONS || values.some((x) => !VALUE.test(x))) return { error: { code: "values", index: i } };
			v.values = Array.from(new Set(values));
		}
		out.push(v);
	}
	return { variables: out };
}

/** Stored definitions (a JSON string column), read leniently: anything malformed reads as none. */
export function readStoredVariables(stored: unknown): DashboardVariable[] {
	let value = stored;
	if (typeof stored === "string") {
		try {
			value = JSON.parse(stored || "[]");
		} catch {
			return [];
		}
	}
	const parsed = parseVariables(value);
	return "variables" in parsed ? parsed.variables : [];
}

/**
 * The fixed SQL behind each built-in variable: the distinct values seen
 * recently, bounded by time and LIMIT. Read through the widget path, so the
 * trace ones are scoped to the caller's trace table and every one runs
 * read-only with the widget limits.
 */
export const BUILT_IN_QUERIES: Record<"service" | "model" | "environment" | "host", string> = {
	// ServiceName leads otel_traces' sort key, so a week of it is a cheap read.
	service: `SELECT DISTINCT ServiceName AS value FROM otel_traces WHERE Timestamp >= now() - INTERVAL 7 DAY AND ServiceName != '' ORDER BY value LIMIT ${MAX_OPTIONS}`,
	model: `SELECT DISTINCT SpanAttributes['gen_ai.request.model'] AS value FROM otel_traces WHERE Timestamp >= now() - INTERVAL 1 DAY AND value != '' ORDER BY value LIMIT ${MAX_OPTIONS}`,
	environment: `SELECT DISTINCT ResourceAttributes['deployment.environment'] AS value FROM otel_traces WHERE Timestamp >= now() - INTERVAL 1 DAY AND value != '' ORDER BY value LIMIT ${MAX_OPTIONS}`,
	host: `SELECT DISTINCT if(ResourceAttributes['host.name'] != '', ResourceAttributes['host.name'], ResourceAttributes['k8s.node.name']) AS value FROM otel_metrics_gauge WHERE MetricName IN ('system.cpu.utilization', 'system.memory.utilization', 'k8s.node.cpu.usage') AND TimeUnix >= now() - INTERVAL 1 DAY AND value != '' ORDER BY value LIMIT ${MAX_OPTIONS}`,
};

/** The SQL that lists a variable's values, or null for a fixed list. */
export function optionsSql(v: DashboardVariable): string | null {
	if (v.kind === "custom") return null;
	if (v.kind === "query") return v.query || null;
	return BUILT_IN_QUERIES[v.kind];
}

/** A query's rows as option values: the first column of each, as text, distinct, bounded. */
export function optionsFromRows(rows: unknown): string[] {
	if (!Array.isArray(rows)) return [];
	const out = new Set<string>();
	for (const row of rows) {
		const first = row && typeof row === "object" ? Object.values(row as Record<string, unknown>)[0] : row;
		if (first == null) continue;
		const text = String(first);
		if (VALUE.test(text)) out.add(text);
		if (out.size >= MAX_OPTIONS) break;
	}
	return Array.from(out);
}

/**
 * The values to bind for each variable, from what the viewer chose and what
 * is allowed. Chosen values off the allowed list are dropped. A multi or
 * All-capable variable binds a list (All, or nothing chosen, binds the whole
 * allowed list); a single one binds its value, or the first allowed value
 * when none (or none allowed) was chosen.
 */
export function resolveSelection(variables: DashboardVariable[], allowed: Record<string, string[]>, chosen: unknown): Record<string, string | string[]> {
	const picked = isSelection(chosen) ? chosen : {};
	const out: Record<string, string | string[]> = {};
	for (const v of variables) {
		const options = allowed[v.name] || [];
		const ok = new Set(options);
		const values = (picked[v.name] || []).filter((x) => ok.has(x));
		if (v.multi || v.includeAll) {
			const list = values.length ? (v.multi ? values : values.slice(0, 1)) : v.includeAll || !options.length ? options : options.slice(0, 1);
			out[v.name] = list;
		} else {
			out[v.name] = values[0] ?? options[0] ?? "";
		}
	}
	return out;
}

/** A selection from a request body: names to string lists, bounded. */
export function isSelection(value: unknown): value is VariableSelection {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const entries = Object.entries(value as Record<string, unknown>);
	if (entries.length > MAX_VARIABLES) return false;
	return entries.every(([k, v]) => NAME.test(k) && Array.isArray(v) && v.length <= MAX_OPTIONS && v.every((x) => typeof x === "string" && x.length <= MAX_VALUE_LENGTH));
}

const REFERENCE = /\$\{([a-z][a-z0-9_]{0,31})\}|\$([a-z][a-z0-9_]{0,31})\b/g;

/** The variable names SQL references as $name or ${name}, outside literals and comments. */
export function referencedVariables(sql: string): Set<string> {
	const names = new Set<string>();
	const { segments } = lexClickHouseSql(sql);
	for (const s of segments) {
		const text = s.kind === "code" ? s.text : s.kind === "single" ? quotedContent(s) : "";
		const match = s.kind === "single" ? /^\$\{?([a-z][a-z0-9_]{0,31})\}?$/.exec(text) : null;
		if (match) names.add(match[1]);
		if (s.kind !== "code") continue;
		for (const m of Array.from(text.matchAll(REFERENCE))) names.add(m[1] || m[2]);
	}
	return names;
}

/**
 * Widget SQL with each `$name` / `${name}` of a defined variable turned into
 * a `{{filter.vars.name}}` placeholder (and `'$name'` into
 * `'{{filter.vars.name}}'`), for the widget binder to bind as a parameter.
 * Anything else — `$` in a literal, an unknown name, a comment — is left as
 * it was.
 */
export function substituteVariables(sql: string, names: Iterable<string>): string {
	const known = new Set(names);
	if (!known.size || !sql.includes("$")) return sql;
	// `$` outside a literal makes the lexer report "unsupported" (it is how
	// heredoc strings start); the segments are still right, and a `$` left
	// after substitution is refused by the statement check.
	const { segments, error } = lexClickHouseSql(sql);
	if (error === "unterminated") return sql;
	let out = "";
	for (const s of segments) {
		if (s.kind === "single") {
			const whole = /^\$\{?([a-z][a-z0-9_]{0,31})\}?$/.exec(quotedContent(s));
			out += whole && known.has(whole[1]) ? `'{{filter.vars.${whole[1]}}}'` : s.text;
			continue;
		}
		if (s.kind !== "code") {
			out += s.text;
			continue;
		}
		out += s.text.replace(REFERENCE, (m, a?: string, b?: string) => {
			const name = (a || b) as string;
			return known.has(name) ? `{{filter.vars.${name}}}` : m;
		});
	}
	return out;
}

/** The selection a URL carries (?var-service=a&var-service=b). */
export function selectionFromQuery(q: URLSearchParams, variables: DashboardVariable[]): VariableSelection {
	const out: VariableSelection = {};
	for (const v of variables) {
		const values = q.getAll(urlKey(v.name)).filter((x) => VALUE.test(x)).slice(0, MAX_OPTIONS);
		if (values.length) out[v.name] = v.multi ? values : values.slice(0, 1);
	}
	return out;
}

/** The URL query with `selection` written in, keeping every other key. */
export function queryWithSelection(q: URLSearchParams, variables: DashboardVariable[], selection: VariableSelection): string {
	const next = new URLSearchParams(q.toString());
	for (const key of Array.from(next.keys())) if (key.startsWith("var-")) next.delete(key);
	for (const v of variables) for (const value of selection[v.name] || []) next.append(urlKey(v.name), value);
	return next.toString();
}
