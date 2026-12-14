// SHIELD: shared filter bar — the one filter model the Logs, Traces/Spans and
// Metrics lists share. Pure and client-safe; the server compiles it to bound
// SQL in ./sql.ts.
//
// A clause is a field, an operator and values: `service is checkout, cart`,
// `attribute http.route contains /api`, `resource host.name exists`. Clauses
// live in the filter store under `selectedConfig.filterClauses`, beside the
// list filters that were there before (services, severities, the facets),
// and travel with the time range in one URL state (`fq`, with the existing
// `tr`/`ts`/`te`). A clause whose field a signal does not have stays in the
// state and is shown as inactive there, never dropped.

export const FILTER_SIGNALS = ["logs", "traces", "metrics"] as const;
export type FilterSignal = (typeof FILTER_SIGNALS)[number];
export const isFilterSignal = (v: unknown): v is FilterSignal => typeof v === "string" && (FILTER_SIGNALS as readonly string[]).includes(v);

/** Where a clause's key is looked up: a fixed column, the record's own attributes, or its resource. */
export const FILTER_SCOPES = ["field", "attribute", "resource"] as const;
export type FilterScope = (typeof FILTER_SCOPES)[number];

export const FILTER_OPS = ["is", "is_not", "contains", "not_contains", "exists", "not_exists"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export const isFilterOp = (v: unknown): v is FilterOp => typeof v === "string" && (FILTER_OPS as readonly string[]).includes(v);
/** Operators that take no values. */
export const VALUELESS_OPS: readonly FilterOp[] = ["exists", "not_exists"];

export type FilterClause = { scope: FilterScope; key: string; op: FilterOp; values: string[] };

/**
 * The fixed fields and the signals that have them. The column each maps to
 * is the server's (./sql.ts); the client needs only which signals apply.
 */
export const FILTER_FIELDS = {
	service: ["logs", "traces", "metrics"],
	severity: ["logs"],
	body: ["logs"],
	trace_id: ["logs", "traces"],
	span_id: ["logs", "traces"],
	span_name: ["traces"],
	span_kind: ["traces"],
	status: ["traces"],
	scope_name: ["logs", "traces", "metrics"],
	metric_name: ["metrics"],
	metric_unit: ["metrics"],
} as const satisfies Record<string, readonly FilterSignal[]>;
export type FilterField = keyof typeof FILTER_FIELDS;
export const isFilterField = (v: unknown): v is FilterField => typeof v === "string" && Object.prototype.hasOwnProperty.call(FILTER_FIELDS, v);

export const MAX_FILTER_CLAUSES = 20;
export const MAX_FILTER_VALUES = 20;
export const MAX_FILTER_KEY = 128;
export const MAX_FILTER_VALUE = 512;
/** Attribute keys: OTel-style names. No quotes, brackets, spaces or operators. */
export const FILTER_KEY_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_.\-/@]*$/;
// Control characters (NUL, newlines, escapes) are never part of a value a person picked.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u2028\u2029]/;

export type FilterParseError = "not_list" | "too_many" | "bad_clause" | "bad_scope" | "bad_key" | "bad_op" | "bad_values" | "bad_value";
export type FilterParseResult = { ok: true; clauses: FilterClause[] } | { ok: false; error: FilterParseError; index?: number };

/**
 * Strict parse of untrusted clauses. Every route that accepts them calls this
 * and answers 400 on failure; nothing is repaired or partly kept.
 */
export function parseFilterClauses(raw: unknown): FilterParseResult {
	if (raw === undefined || raw === null) return { ok: true, clauses: [] };
	if (!Array.isArray(raw)) return { ok: false, error: "not_list" };
	if (raw.length > MAX_FILTER_CLAUSES) return { ok: false, error: "too_many" };
	const clauses: FilterClause[] = [];
	for (let index = 0; index < raw.length; index += 1) {
		const item = raw[index];
		if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "bad_clause", index };
		const { scope, key, op, values } = item as Record<string, unknown>;
		if (!(FILTER_SCOPES as readonly string[]).includes(scope as string)) return { ok: false, error: "bad_scope", index };
		if (typeof key !== "string" || !key || key.length > MAX_FILTER_KEY) return { ok: false, error: "bad_key", index };
		if (scope === "field" ? !isFilterField(key) : !FILTER_KEY_PATTERN.test(key)) return { ok: false, error: "bad_key", index };
		if (!isFilterOp(op)) return { ok: false, error: "bad_op", index };
		const list = values === undefined ? [] : values;
		if (!Array.isArray(list) || list.length > MAX_FILTER_VALUES) return { ok: false, error: "bad_values", index };
		if (VALUELESS_OPS.includes(op) ? list.length !== 0 : list.length === 0) return { ok: false, error: "bad_values", index };
		for (const value of list) {
			if (typeof value !== "string" || !value || value.length > MAX_FILTER_VALUE || CONTROL_CHARS.test(value)) {
				return { ok: false, error: "bad_value", index };
			}
		}
		clauses.push({ scope: scope as FilterScope, key, op, values: Array.from(new Set(list as string[])) });
	}
	return { ok: true, clauses };
}

/** Whether a signal has the clause's field. Attributes and resources apply everywhere. */
export function clauseApplies(clause: FilterClause, signal: FilterSignal): boolean {
	if (clause.scope !== "field") return true;
	return isFilterField(clause.key) && (FILTER_FIELDS[clause.key] as readonly FilterSignal[]).includes(signal);
}

export function partitionClauses(clauses: readonly FilterClause[], signal: FilterSignal) {
	const active: FilterClause[] = [];
	const inactive: FilterClause[] = [];
	for (const clause of clauses) (clauseApplies(clause, signal) ? active : inactive).push(clause);
	return { active, inactive };
}

const sameField = (a: { scope: FilterScope; key: string }, b: { scope: FilterScope; key: string }) => a.scope === b.scope && a.key === b.key;

/**
 * Include (`is`) or exclude (`is not`) one value: the hover +/- on a value.
 * The value joins an existing clause of that kind for the field and leaves
 * the opposite one, so including then excluding a value flips it.
 */
export function applyValueFilter(
	clauses: readonly FilterClause[],
	target: { scope: FilterScope; key: string; value: string },
	mode: "include" | "exclude"
): FilterClause[] {
	const want: FilterOp = mode === "include" ? "is" : "is_not";
	const other: FilterOp = mode === "include" ? "is_not" : "is";
	let placed = false;
	const next: FilterClause[] = [];
	for (const clause of clauses) {
		if (!sameField(clause, target)) {
			next.push(clause);
			continue;
		}
		if (clause.op === other) {
			const values = clause.values.filter((v) => v !== target.value);
			if (values.length) next.push({ ...clause, values });
			continue;
		}
		if (clause.op === want && !placed) {
			placed = true;
			next.push(clause.values.includes(target.value) ? clause : { ...clause, values: [...clause.values, target.value].slice(0, MAX_FILTER_VALUES) });
			continue;
		}
		next.push(clause);
	}
	if (!placed) next.push({ scope: target.scope, key: target.key, op: want, values: [target.value] });
	return next.slice(0, MAX_FILTER_CLAUSES);
}

/** The clause a value already has, for marking it included or excluded. */
export function valueFilterState(clauses: readonly FilterClause[], target: { scope: FilterScope; key: string; value: string }): "include" | "exclude" | null {
	for (const clause of clauses) {
		if (!sameField(clause, target) || !clause.values.includes(target.value)) continue;
		if (clause.op === "is") return "include";
		if (clause.op === "is_not") return "exclude";
	}
	return null;
}

/**
 * The older custom attribute filters (equality only), as clauses. Kept so an
 * old link or saved view opens as chips in the bar.
 */
const LEGACY_FIELD_COLUMNS: Record<string, FilterField> = {
	ServiceName: "service",
	SpanName: "span_name",
	SpanKind: "span_kind",
	StatusCode: "status",
	TraceId: "trace_id",
	SpanId: "span_id",
	SeverityText: "severity",
	ScopeName: "scope_name",
	MetricName: "metric_name",
	MetricUnit: "metric_unit",
	Body: "body",
};
export function legacyCustomFiltersToClauses(legacy: unknown): FilterClause[] {
	if (!Array.isArray(legacy)) return [];
	const out: FilterClause[] = [];
	for (const item of legacy) {
		if (!item || typeof item !== "object") continue;
		const { attributeType, key, value } = item as Record<string, unknown>;
		if (typeof key !== "string" || typeof value !== "string" || !key || !value) continue;
		let clause: FilterClause | null = null;
		if (attributeType === "ResourceAttributes") clause = { scope: "resource", key, op: "is", values: [value] };
		else if (attributeType === "Field") clause = LEGACY_FIELD_COLUMNS[key] ? { scope: "field", key: LEGACY_FIELD_COLUMNS[key], op: "is", values: [value] } : null;
		else if (["SpanAttributes", "LogAttributes", "Attributes"].includes(String(attributeType))) clause = { scope: "attribute", key, op: "is", values: [value] };
		if (clause && parseFilterClauses([clause]).ok) out.push(clause);
	}
	return out.slice(0, MAX_FILTER_CLAUSES);
}

/** The filter store's signal key (Telemetry tabs) as a filter signal; null where the bar does not apply. */
export function filterSignalFor(key: string): FilterSignal | null {
	if (key === "logs") return "logs";
	if (key === "metrics") return "metrics";
	if (key === "traces" || key === "spans" || key === "exceptions") return "traces";
	return null;
}
