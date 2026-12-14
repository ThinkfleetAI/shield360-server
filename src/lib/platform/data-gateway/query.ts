import getMessage from "@/constants/messages";
import { columnKind, maskMethod } from "./classify";
import { DATA_QUERY_CONTRACT_VERSION, DATA_QUERY_V1_REQUEST_KEYS, requestedContractVersion, type DataQueryReasonCode, type FieldDenialCode } from "./contract";
import {
	AGGREGATE_FNS,
	FILTER_OPS,
	LIMITS,
	NEVER_RELEASED,
	isIdentifier,
	type AggregateFn,
	type Authorization,
	type ColumnKind,
	type DataClass,
	type DictionaryColumn,
	type DictionaryTable,
	type FilterOp,
	type GovernedQuery,
	type MaskMethod,
	type QueryFilter,
	type QueryMetric,
	type Receipt,
} from "./types";

// SHIELD: agent data gateway — turning a governed query into SQL, or a refusal.
//
// Pure: no database, no session. Everything a query may touch is decided here
// against the dictionary and the caller's authorization objects, before any
// SQL exists:
//
//   - the query is a shape (table, fields, filters, limit, aggregate), never
//     SQL; anything else in it is refused, and so is a contract version this
//     gateway does not speak (contract.ts; none named means version 1)
//   - every refusal carries a stable reason code beside its words
//   - every identifier that reaches the SQL is a dictionary entry that also
//     matches a plain-identifier pattern, and is backtick-quoted besides
//   - every value is a bound parameter ({p0:String}); none is ever spliced in
//   - a field is returned clear, returned masked, or denied, by its data class
//     and the authorization; "secret" is never returned
//   - filtering or grouping on a field that is not returned clear is refused,
//     so a filter cannot be used to guess a masked or denied value
//   - min/max of a masked field are refused (each is one person's value), and
//     aggregate groups smaller than LIMITS.minGroupSize are left out
//   - the authorization's row filter is always applied and its row cap always
//     holds

export type Treatment = { kind: "clear" } | { kind: "masked"; method: MaskMethod; dataClass: DataClass } | { kind: "denied"; reason: string; code: FieldDenialCode };

export type OutputColumn = { key: string; field: string; treatment: Treatment; metric?: AggregateFn };

export type Plan = {
	sql: string;
	params: Record<string, unknown>;
	columns: OutputColumn[];
	authorization: Authorization;
	table: DictionaryTable;
	aggregate: boolean;
	/** Key of the row-count column an aggregate carries for the group-size rule. */
	groupCountKey: string | null;
	limit: number;
	filterFields: string[];
	receipt: Receipt;
};

export type Planned = { ok: true; plan: Plan } | { ok: false; receipt: Receipt };

// "in" is written as has(array, value) below.
const OP_SQL: Record<FilterOp, string> = { eq: "=", neq: "!=", gt: ">", gte: ">=", lt: "<", lte: "<=", in: "" };

const q = (identifier: string) => `\`${identifier}\``;

function emptyReceipt(purpose: string, table: string, requested: number | null): Receipt {
	return {
		contractVersion: DATA_QUERY_CONTRACT_VERSION,
		authorization: null,
		purpose,
		table,
		clear: [],
		masked: [],
		denied: [],
		rowFilter: null,
		limit: { requested, applied: 0, max: 0 },
		aggregate: null,
		rowCount: 0,
		outcome: "denied",
		reason: "",
		reasonCode: null,
		recordId: null,
	};
}

/** Why a query was refused: a stable code and the words for it. */
export type Refusal = { code: DataQueryReasonCode; reason: string };

function refuse(receipt: Receipt, refusal: Refusal): Planned {
	return { ok: false, receipt: { ...receipt, outcome: "denied", reason: refusal.reason, reasonCode: refusal.code } };
}

// ---------------------------------------------------------------- the shape

type Parsed = { ok: true; query: GovernedQuery } | ({ ok: false } & Refusal);

const str = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Reads a governed query from untrusted input. Unknown keys are refused, not ignored; so is a contract version other than 1. */
export function parseGovernedQuery(input: unknown): Parsed {
	const m = getMessage();
	const no = (code: DataQueryReasonCode, reason: string): Parsed => ({ ok: false, code, reason });
	if (!input || typeof input !== "object" || Array.isArray(input)) return no("not_object", m.DATA_GATEWAY_REASON_NOT_OBJECT);
	const raw = input as Record<string, unknown>;
	// The version first: a later version may carry keys this one does not know.
	const version = requestedContractVersion(raw);
	if (!version.ok) return no("unsupported_version", m.DATA_GATEWAY_REASON_UNSUPPORTED_VERSION(version.asked, DATA_QUERY_CONTRACT_VERSION));
	const allowed = new Set<string>(DATA_QUERY_V1_REQUEST_KEYS);
	const extra = Object.keys(raw).filter((k) => !allowed.has(k));
	if (extra.length) return no("unknown_keys", m.DATA_GATEWAY_REASON_UNKNOWN_KEYS(extra.slice(0, 5).join(", ")));

	if (!isIdentifier(raw.table)) return no("table_required", m.DATA_GATEWAY_REASON_NAME_TABLE);
	const purpose = str(raw.purpose, LIMITS.purposeChars);
	if (!purpose) return no("purpose_required", m.DATA_GATEWAY_REASON_STATE_PURPOSE);

	let fields: string[] | undefined;
	if (raw.fields !== undefined) {
		if (!Array.isArray(raw.fields) || raw.fields.length > LIMITS.fieldsPerQuery) return no("invalid_fields", m.DATA_GATEWAY_REASON_FIELDS_LIST(LIMITS.fieldsPerQuery));
		if (!raw.fields.every(isIdentifier)) return no("invalid_fields", m.DATA_GATEWAY_REASON_FIELDS_NAMES);
		fields = Array.from(new Set(raw.fields as string[]));
	}

	let filters: QueryFilter[] | undefined;
	if (raw.filters !== undefined) {
		if (!Array.isArray(raw.filters) || raw.filters.length > LIMITS.filtersPerQuery) return no("invalid_filter", m.DATA_GATEWAY_REASON_FILTERS_LIST(LIMITS.filtersPerQuery));
		filters = [];
		for (const f of raw.filters) {
			const item = (f || {}) as Record<string, unknown>;
			if (!isIdentifier(item.field)) return no("invalid_filter", m.DATA_GATEWAY_REASON_FILTER_FIELD);
			const op = (FILTER_OPS as readonly string[]).includes(String(item.op)) ? (item.op as FilterOp) : null;
			if (!op) return no("invalid_filter", m.DATA_GATEWAY_REASON_FILTER_OP(FILTER_OPS.join(", ")));
			const value = item.value;
			if (op === "in") {
				if (!Array.isArray(value) || !value.length || value.length > LIMITS.inValues || !value.every((v) => typeof v === "string" || typeof v === "number")) {
					return no("invalid_filter", m.DATA_GATEWAY_REASON_IN_VALUES(LIMITS.inValues));
				}
			} else if (!["string", "number", "boolean"].includes(typeof value)) {
				return no("invalid_filter", m.DATA_GATEWAY_REASON_FILTER_VALUE);
			}
			filters.push({ field: item.field as string, op, value: value as QueryFilter["value"] });
		}
	}

	let limit: number | undefined;
	if (raw.limit !== undefined) {
		const n = Number(raw.limit);
		if (!Number.isInteger(n) || n < 1) return no("invalid_limit", m.DATA_GATEWAY_REASON_LIMIT);
		limit = n;
	}

	let aggregate: GovernedQuery["aggregate"];
	if (raw.aggregate !== undefined) {
		const agg = (raw.aggregate || {}) as Record<string, unknown>;
		const groupBy = agg.groupBy === undefined ? [] : agg.groupBy;
		if (!Array.isArray(groupBy) || groupBy.length > LIMITS.groupBy || !groupBy.every(isIdentifier)) {
			return no("invalid_aggregate", m.DATA_GATEWAY_REASON_GROUP_BY(LIMITS.groupBy));
		}
		if (!Array.isArray(agg.metrics) || !agg.metrics.length || agg.metrics.length > LIMITS.metrics) {
			return no("invalid_aggregate", m.DATA_GATEWAY_REASON_METRICS(LIMITS.metrics));
		}
		const metrics: QueryMetric[] = [];
		// Named `metric`, not `m`: the messages are `m`, and shadowing them made an unknown fn throw instead of being refused.
		for (const metric of agg.metrics) {
			const item = (metric || {}) as Record<string, unknown>;
			const fn = (AGGREGATE_FNS as readonly string[]).includes(String(item.fn)) ? (item.fn as AggregateFn) : null;
			if (!fn) return no("invalid_aggregate", m.DATA_GATEWAY_REASON_METRIC_FN(AGGREGATE_FNS.join(", ")));
			if (fn !== "count" && !isIdentifier(item.field)) return no("invalid_aggregate", m.DATA_GATEWAY_REASON_METRIC_FIELD(fn));
			metrics.push(fn === "count" ? { fn } : { fn, field: item.field as string });
		}
		aggregate = { groupBy: Array.from(new Set(groupBy as string[])), metrics };
	}

	return { ok: true, query: { table: raw.table as string, purpose, fields, filters, limit, aggregate } };
}

// ---------------------------------------------------------------- treatment

export function treatmentOf(column: DictionaryColumn | undefined, table: string, field: string, auth: Authorization): Treatment {
	const m = getMessage();
	if (!column) return { kind: "denied", reason: m.DATA_GATEWAY_REASON_NOT_IN_DICTIONARY, code: "not_in_dictionary" };
	const kind = columnKind(column.type);
	if (kind === "unsupported") return { kind: "denied", reason: m.DATA_GATEWAY_REASON_TYPE_NOT_OFFERED(column.type), code: "type_not_offered" };
	if (auth.deniedFields.includes(`${table}.${field}`)) return { kind: "denied", reason: m.DATA_GATEWAY_REASON_DENIED_BY_AUTHORIZATION, code: "denied_field" };
	if (NEVER_RELEASED.includes(column.dataClass)) return { kind: "denied", reason: m.DATA_GATEWAY_REASON_NEVER_RELEASED(column.dataClass), code: "never_released" };
	if (auth.clearClasses.includes(column.dataClass)) return { kind: "clear" };
	if (auth.maskedClasses.includes(column.dataClass)) return { kind: "masked", method: maskMethod(field, kind), dataClass: column.dataClass };
	return { kind: "denied", reason: m.DATA_GATEWAY_REASON_CLASS_NOT_ALLOWED(column.dataClass), code: "class_not_allowed" };
}

/** Picks the authorization for the stated purpose and table, or says why there is none. */
export function chooseAuthorization(auths: Authorization[], purpose: string, table: string): { auth: Authorization } | Refusal {
	const m = getMessage();
	const enabled = auths.filter((a) => a.enabled);
	if (!enabled.length) return { code: "no_authorization", reason: m.DATA_GATEWAY_REASON_NO_AUTHORIZATION };
	const wanted = purpose.trim().toLowerCase();
	const forPurpose = enabled.filter((a) => a.purposes.some((p) => p.trim().toLowerCase() === wanted));
	if (!forPurpose.length) {
		const known = Array.from(new Set(enabled.flatMap((a) => a.purposes))).slice(0, 10);
		return { code: "purpose_not_authorized", reason: m.DATA_GATEWAY_REASON_PURPOSE_NOT_AUTHORIZED(purpose, known.join(", ")) };
	}
	const forTable = forPurpose.filter((a) => a.tables.includes(table)).sort((a, b) => a.name.localeCompare(b.name));
	if (!forTable.length) return { code: "table_not_authorized", reason: m.DATA_GATEWAY_REASON_TABLE_NOT_AUTHORIZED(table, purpose) };
	return { auth: forTable[0] };
}

// ---------------------------------------------------------------- values

type Bound = { sql: string; param: [string, unknown] };

function bindValue(name: string, column: string, kind: ColumnKind, op: FilterOp, value: QueryFilter["value"]): Bound | Refusal {
	const m = getMessage();
	const col = q(column);
	const sqlOp = OP_SQL[op];
	if (op === "in") {
		const list = value as (string | number)[];
		if (kind === "number") {
			const nums = list.map(Number);
			if (!nums.every(Number.isFinite)) return { code: "invalid_filter_value", reason: m.DATA_GATEWAY_REASON_COMPARES_NUMBERS(column) };
			return { sql: `has({${name}:Array(Float64)}, toFloat64(${col}))`, param: [name, nums] };
		}
		return { sql: `has({${name}:Array(String)}, toString(${col}))`, param: [name, list.map((v) => String(v).slice(0, LIMITS.filterValueChars))] };
	}
	if (kind === "number") {
		const n = typeof value === "number" ? value : Number(value);
		if (!Number.isFinite(n)) return { code: "invalid_filter_value", reason: m.DATA_GATEWAY_REASON_COMPARES_NUMBERS(column) };
		return { sql: `toFloat64(${col}) ${sqlOp} {${name}:Float64}`, param: [name, n] };
	}
	if (kind === "bool") {
		if (op !== "eq" && op !== "neq") return { code: "invalid_filter_value", reason: m.DATA_GATEWAY_REASON_EQ_ONLY(column) };
		const b = value === true || value === "true" || value === 1 || value === "1";
		return { sql: `${col} ${sqlOp} {${name}:Bool}`, param: [name, b] };
	}
	if (kind === "date") {
		const text = String(value).slice(0, 40);
		if (Number.isNaN(Date.parse(text))) return { code: "invalid_filter_value", reason: m.DATA_GATEWAY_REASON_COMPARES_DATES(column) };
		return { sql: `${col} ${sqlOp} parseDateTime64BestEffort({${name}:String})`, param: [name, text] };
	}
	return { sql: `toString(${col}) ${sqlOp} {${name}:String}`, param: [name, String(value).slice(0, LIMITS.filterValueChars)] };
}

// ---------------------------------------------------------------- the plan

export type PlanContext = {
	dictionary: DictionaryTable[];
	/** The caller's own authorization objects (already scoped to tenant and principal). */
	authorizations: Authorization[];
	/** A cap below the authorization's own (the try-it panel). */
	rowCap?: number;
};

export function planGovernedQuery(input: unknown, ctx: PlanContext): Planned {
	const m = getMessage();
	const raw = (input || {}) as Record<string, unknown>;
	const base = emptyReceipt(str(raw.purpose, LIMITS.purposeChars), typeof raw.table === "string" ? raw.table.slice(0, 128) : "", Number.isInteger(raw.limit) ? Number(raw.limit) : null);

	const parsed = parseGovernedQuery(input);
	if (!parsed.ok) return refuse(base, parsed);
	const query = parsed.query;

	const chosen = chooseAuthorization(ctx.authorizations, query.purpose, query.table);
	if ("reason" in chosen) return refuse(base, chosen);
	const auth = chosen.auth;
	const receipt: Receipt = { ...base, authorization: auth.name };

	const table = ctx.dictionary.find((t) => t.tableName === query.table);
	if (!table || !isIdentifier(table.tableName)) return refuse(receipt, { code: "table_not_in_dictionary", reason: m.DATA_GATEWAY_REASON_TABLE_NOT_IN_DICTIONARY(query.table) });
	const byName = new Map(table.columns.filter((c) => isIdentifier(c.name)).map((c) => [c.name, c]));
	const treat = (field: string) => treatmentOf(byName.get(field), table.tableName, field, auth);

	const max = Math.max(1, Math.min(auth.maxRows, LIMITS.maxRows, ctx.rowCap ?? LIMITS.maxRows));
	const applied = Math.min(query.limit ?? Math.min(10, max), max);
	receipt.limit = { requested: query.limit ?? null, applied, max, authorized: auth.maxRows };

	const where: string[] = [];
	const params: Record<string, unknown> = {};
	const filterFields: string[] = [];
	let n = 0;

	for (const filter of query.filters || []) {
		const t = treat(filter.field);
		if (t.kind !== "clear") {
			return refuse(receipt, {
				code: "filter_not_clear",
				reason: m.DATA_GATEWAY_REASON_FILTER_NOT_CLEAR(filter.field, t.kind === "denied" ? t.reason : m.DATA_GATEWAY_REASON_MASKED_CLASS(t.dataClass)),
			});
		}
		const bound = bindValue(`p${n++}`, filter.field, columnKind(byName.get(filter.field)!.type), filter.op, filter.value);
		if ("reason" in bound) return refuse(receipt, bound);
		where.push(bound.sql);
		params[bound.param[0]] = bound.param[1];
		filterFields.push(`${filter.field}:${filter.op}`);
	}

	if (auth.rowFilter && auth.rowFilter.table === table.tableName) {
		const column = byName.get(auth.rowFilter.column);
		if (!column || !isIdentifier(auth.rowFilter.column)) return refuse(receipt, { code: "row_filter_misconfigured", reason: m.DATA_GATEWAY_REASON_ROW_FILTER_COLUMN });
		where.push(`toString(${q(auth.rowFilter.column)}) = {rf:String}`);
		params.rf = auth.rowFilter.value;
		receipt.rowFilter = `${auth.rowFilter.column} = ${auth.rowFilter.value}`;
	}

	const from = `FROM ${q(table.tableName)}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;

	if (query.aggregate) {
		const groupBy = query.aggregate.groupBy || [];
		const columns: OutputColumn[] = [];
		for (const field of groupBy) {
			const t = treat(field);
			if (t.kind !== "clear") return refuse(receipt, { code: "group_not_clear", reason: m.DATA_GATEWAY_REASON_GROUP_NOT_CLEAR(field) });
			columns.push({ key: field, field, treatment: t });
		}
		const select: string[] = groupBy.map((f) => q(f));
		for (const metric of query.aggregate.metrics) {
			if (metric.fn === "count") {
				columns.push({ key: "count", field: "*", treatment: { kind: "clear" }, metric: "count" });
				continue;
			}
			const field = metric.field as string;
			const t = treat(field);
			if (t.kind === "denied") return refuse(receipt, { code: "aggregate_field_denied", reason: m.DATA_GATEWAY_REASON_AGGREGATE_DENIED(field, t.reason) });
			if (columnKind(byName.get(field)!.type) !== "number") return refuse(receipt, { code: "aggregate_field_not_numeric", reason: m.DATA_GATEWAY_REASON_NUMERIC_FIELD(metric.fn, field) });
			if (t.kind === "masked" && (metric.fn === "min" || metric.fn === "max")) {
				return refuse(receipt, { code: "masked_min_max", reason: m.DATA_GATEWAY_REASON_MASKED_MIN_MAX(metric.fn, field) });
			}
			const key = `${metric.fn}_${field}`;
			if (columns.some((c) => c.key === key)) continue;
			select.push(`${metric.fn}(toFloat64(${q(field)})) AS ${q(key)}`);
			// Aggregates of a masked class are released as numbers: the group-size rule protects them.
			columns.push({ key, field, treatment: { kind: "clear" }, metric: metric.fn });
			if (t.kind === "masked") receipt.masked.push({ field, dataClass: t.dataClass, method: "aggregated" });
		}
		const groupCountKey = "__group_rows";
		select.push(`count() AS ${q(groupCountKey)}`);
		const groups = groupBy.length ? ` GROUP BY ${groupBy.map(q).join(", ")}` : "";
		// Small groups are dropped after the read, so fetch beyond the limit to fill it.
		const sql = `SELECT ${select.join(", ")} ${from}${groups} ORDER BY ${q(groupCountKey)} DESC LIMIT ${Math.min(applied * 5, 1000)}`;
		receipt.clear = Array.from(new Set(groupBy.concat(columns.filter((c) => c.metric && !receipt.masked.some((m) => m.field === c.field)).map((c) => c.key))));
		receipt.aggregate = { suppressedGroups: 0, minGroupSize: LIMITS.minGroupSize };
		return {
			ok: true,
			plan: { sql, params, columns, authorization: auth, table, aggregate: true, groupCountKey, limit: applied, filterFields, receipt },
		};
	}

	if (auth.aggregateOnly) return refuse(receipt, { code: "aggregates_only", reason: m.DATA_GATEWAY_REASON_AGGREGATES_ONLY(auth.name) });

	const requested = query.fields?.length ? query.fields : table.columns.map((c) => c.name);
	const columns: OutputColumn[] = [];
	for (const field of requested) {
		const t = treat(field);
		if (t.kind === "denied") {
			receipt.denied.push({ field, reason: t.reason, code: t.code });
			continue;
		}
		columns.push({ key: field, field, treatment: t });
		if (t.kind === "masked") receipt.masked.push({ field, dataClass: t.dataClass, method: t.method });
		else receipt.clear.push(field);
	}
	if (!columns.length) return refuse(receipt, { code: "no_fields_allowed", reason: m.DATA_GATEWAY_REASON_NO_FIELDS });

	const sql = `SELECT ${columns.map((c) => q(c.field)).join(", ")} ${from} LIMIT ${applied}`;
	return {
		ok: true,
		plan: { sql, params, columns, authorization: auth, table, aggregate: false, groupCountKey: null, limit: applied, filterFields, receipt },
	};
}
