// SHIELD: shared filter bar — clauses as ClickHouse predicates. Nothing a
// person typed is ever written into the SQL: every key and value is a bound
// parameter ({name:Type}), and columns come only from the fixed maps below.

import { clauseApplies, parseFilterClauses, type FilterClause, type FilterField, type FilterSignal } from "./model";

/** The column each fixed field reads, per signal. */
const FIELD_COLUMNS: Record<FilterField, Partial<Record<FilterSignal, string>>> = {
	service: { logs: "ServiceName", traces: "ServiceName", metrics: "ServiceName" },
	severity: { logs: "lower(SeverityText)" },
	body: { logs: "Body" },
	trace_id: { logs: "TraceId", traces: "TraceId" },
	span_id: { logs: "SpanId", traces: "SpanId" },
	span_name: { traces: "SpanName" },
	span_kind: { traces: "SpanKind" },
	status: { traces: "StatusCode" },
	scope_name: { logs: "ScopeName", traces: "ScopeName", metrics: "ScopeName" },
	metric_name: { metrics: "MetricName" },
	metric_unit: { metrics: "MetricUnit" },
};

/** A fixed field's column on a signal, or null when the signal has no such field. */
export function fieldColumn(field: FilterField, signal: FilterSignal): string | null {
	return FIELD_COLUMNS[field]?.[signal] ?? null;
}

/** The map a clause's attributes live in, per signal. */
const ATTRIBUTE_MAP: Record<FilterSignal, string> = { logs: "LogAttributes", traces: "SpanAttributes", metrics: "Attributes" };
const RESOURCE_MAP = "ResourceAttributes";

/** Severity is compared without case, as the level filter does. */
const LOWERCASE_FIELDS = new Set<FilterField>(["severity"]);

function compileOne(clause: FilterClause, signal: FilterSignal, name: string, bound: Record<string, unknown>): string | null {
	let expr: string;
	let map: string | null = null;
	let values = clause.values;
	if (clause.scope === "field") {
		const column = FIELD_COLUMNS[clause.key as FilterField]?.[signal];
		if (!column) return null;
		expr = column;
		if (LOWERCASE_FIELDS.has(clause.key as FilterField)) values = values.map((v) => v.toLowerCase());
	} else {
		map = clause.scope === "resource" ? RESOURCE_MAP : ATTRIBUTE_MAP[signal];
		bound[`${name}_k`] = clause.key;
		expr = `${map}[{${name}_k:String}]`;
	}
	if (clause.op === "exists" || clause.op === "not_exists") {
		const has = map ? `mapContains(${map}, {${name}_k:String})` : `notEmpty(toString(${expr}))`;
		return clause.op === "exists" ? has : `NOT ${has}`;
	}
	bound[`${name}_v`] = values;
	const param = `{${name}_v:Array(String)}`;
	// SHIELD: unified explore — a positive test on an attribute checks the key
	// first, so the bloom filter on mapKeys(...) skips granules where no row
	// has it. A missing key reads as "", which no non-empty value is equal to
	// or contains, so this never changes which rows match; a clause that
	// includes "" keeps the plain test.
	const keyFirst = (sql: string) => (map && values.length && values.every((v) => v !== "") ? `(mapContains(${map}, {${name}_k:String}) AND ${sql})` : sql);
	switch (clause.op) {
		case "is":
			return keyFirst(`toString(${expr}) IN ${param}`);
		case "is_not":
			return `toString(${expr}) NOT IN ${param}`;
		case "contains":
			return keyFirst(`multiSearchAnyCaseInsensitiveUTF8(toString(${expr}), ${param})`);
		case "not_contains":
			return `NOT multiSearchAnyCaseInsensitiveUTF8(toString(${expr}), ${param})`;
	}
	return null;
}

/**
 * The predicates for a signal's applicable clauses, their values added to
 * `bound`. Clauses another signal owns are skipped (the bar shows them as
 * inactive). Input that does not parse matches nothing: routes refuse it
 * with a 400 first, so this only guards a caller that skipped the check.
 */
export function compileFilterClauses(raw: unknown, signal: FilterSignal, bound: Record<string, unknown>, prefix = "fq"): string[] {
	const parsed = parseFilterClauses(raw);
	if (!parsed.ok) return ["0 = 1"];
	const where: string[] = [];
	parsed.clauses.forEach((clause, index) => {
		if (!clauseApplies(clause, signal)) return;
		const sql = compileOne(clause, signal, `${prefix}${index}`, bound);
		if (sql) where.push(sql);
	});
	return where;
}

/** Whether a filter carries any clause (the rollups cannot answer those). */
export function hasFilterClauses(selectedConfig: unknown): boolean {
	const list = (selectedConfig as { filterClauses?: unknown } | null | undefined)?.filterClauses;
	return Array.isArray(list) && list.length > 0;
}
