import getMessage from "@/constants/messages";
import {
	SPAN_RULE_LIMITS,
	isNumericSpanField,
	isSpanHealthMetric,
	isSpanRuleOperator,
	type SpanCondition,
	type SpanHealthMetric,
	type SpanRuleOperator,
} from "./fields";
import { parseConditions, parseGroupBy } from "./params";
// SHIELD: query actions — the filter bar's clauses on a span rule.
import { parseRuleFilterClauses } from "@/lib/alerts/rules/filter-clauses";
import { compileFilterClauses } from "@/lib/platform/filter-query/sql";
import type { FilterClause } from "@/lib/platform/filter-query/model";

// SHIELD: windowed span-health rules (rule type span_health) — error rate,
// error count, request count, p95 and average latency, tokens and cost over
// the last 30 seconds to an hour, optionally per group, read from the data
// source's own otel_traces on the fast cadence (lib/alerts/rules/fast.ts).
//
// The SQL is built from allowlisted fragments only. Every value a person
// typed — attribute keys, condition values, thresholds, the window — is a
// bound ClickHouse parameter ({name:Type}), never text in the query, so a
// rule cannot change what the query reads or where.

export type SpanHealthParams = {
	metric: SpanHealthMetric;
	operator: SpanRuleOperator;
	threshold: number;
	windowSec: number;
	groupBy: string[];
	conditions: SpanCondition[];
	minSamples: number;
	/** SHIELD: query actions — the filter bar's clauses, when the rule was made from a query. */
	clauses?: FilterClause[];
};

export const SPAN_HEALTH_DEFAULTS: SpanHealthParams = {
	metric: "error_rate",
	operator: "gt",
	threshold: 0.25,
	windowSec: 300,
	groupBy: ["service"],
	conditions: [],
	minSamples: 20,
};

type Result<T> = [string | null, T | null];

const numberIn = (value: unknown, min: number, max: number): number | null => {
	const n = typeof value === "string" && value.trim() ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max ? n : null;
};

export function parseSpanHealthParams(raw: Record<string, unknown>, env: Record<string, string | undefined> = process.env): Result<SpanHealthParams> {
	const m = getMessage();
	if (!isSpanHealthMetric(raw.metric)) return [m.ALERT_RULE_INVALID_METRIC, null];
	if (!isSpanRuleOperator(raw.operator)) return [m.ALERT_RULE_INVALID_OPERATOR, null];
	const threshold = numberIn(raw.threshold, 0, raw.metric === "error_rate" ? 1 : 1e12);
	if (threshold === null) return [raw.metric === "error_rate" ? m.ALERT_RULE_INVALID_RATE : m.ALERT_RULE_INVALID_THRESHOLD, null];
	const windowSec = numberIn(raw.windowSec, SPAN_RULE_LIMITS.minWindowSec, SPAN_RULE_LIMITS.maxWindowSec);
	if (windowSec === null || !Number.isInteger(windowSec)) return [m.ALERT_RULE_INVALID_WINDOW_SECONDS(SPAN_RULE_LIMITS.minWindowSec, SPAN_RULE_LIMITS.maxWindowSec), null];
	const minSamples = numberIn(raw.minSamples, 0, SPAN_RULE_LIMITS.maxMinSamples);
	if (minSamples === null || !Number.isInteger(minSamples)) return [m.ALERT_RULE_INVALID_MIN_SAMPLES(SPAN_RULE_LIMITS.maxMinSamples), null];
	const [condErr, conditions] = parseConditions(raw.conditions, env);
	if (condErr || !conditions) return [condErr, null];
	const [groupErr, groupBy] = parseGroupBy(raw.groupBy, env);
	if (groupErr || !groupBy) return [groupErr, null];
	const [clauseErr, clauses] = parseRuleFilterClauses(raw.clauses, "traces", env);
	if (clauseErr || !clauses) return [clauseErr, null];
	return [null, { metric: raw.metric, operator: raw.operator, threshold, windowSec, groupBy, conditions, minSamples, ...(clauses.length ? { clauses } : {}) }];
}

// ------------------------------------------------------------------ SQL

const attr = (map: "SpanAttributes" | "ResourceAttributes", key: string) => `${map}['${key}']`;
/** The first non-empty of these span attributes (keys are constants, not input). */
const firstOf = (...keys: string[]): string =>
	keys.length === 1 ? attr("SpanAttributes", keys[0]) : `if(${attr("SpanAttributes", keys[0])} != '', ${attr("SpanAttributes", keys[0])}, ${firstOf(...keys.slice(1))})`;

const IS_ERROR = `StatusCode IN ('Error', 'STATUS_CODE_ERROR')`;

/** Built-in text fields, as SQL over a trace row. Fixed strings only. */
const STRING_SQL: Record<string, string> = {
	service: "ServiceName",
	model: firstOf("gen_ai.request.model", "gen_ai.response.model"),
	provider: firstOf("gen_ai.provider.name", "gen_ai.system"),
	operation: attr("SpanAttributes", "gen_ai.operation.name"),
	span_name: "SpanName",
	environment: `if(${attr("ResourceAttributes", "deployment.environment")} != '', ${attr("ResourceAttributes", "deployment.environment")}, ${attr("ResourceAttributes", "deployment.environment.name")})`,
	status: `multiIf(${IS_ERROR}, 'error', StatusCode IN ('Ok', 'STATUS_CODE_OK'), 'ok', 'unset')`,
};

const TOTAL_TOKENS_SQL = `coalesce(toFloat64OrNull(${attr("SpanAttributes", "gen_ai.usage.total_tokens")}), toFloat64OrZero(${attr("SpanAttributes", "gen_ai.usage.input_tokens")}) + toFloat64OrZero(${attr("SpanAttributes", "gen_ai.usage.output_tokens")}))`;

/** Built-in number fields, as SQL (Nullable(Float64)). Fixed strings only. */
const NUMBER_SQL: Record<string, string> = {
	http_status: `toFloat64OrNull(${firstOf("http.response.status_code", "http.status_code")})`,
	duration_ms: "Duration / 1e6",
	input_tokens: `toFloat64OrNull(${attr("SpanAttributes", "gen_ai.usage.input_tokens")})`,
	output_tokens: `toFloat64OrNull(${attr("SpanAttributes", "gen_ai.usage.output_tokens")})`,
	total_tokens: TOTAL_TOKENS_SQL,
	cost: `toFloat64OrNull(${attr("SpanAttributes", "gen_ai.usage.cost")})`,
};

/** What each metric aggregates. Fixed strings only. */
const METRIC_SQL: Record<SpanHealthMetric, string> = {
	error_rate: `countIf(${IS_ERROR}) / greatest(count(), 1)`,
	error_count: `countIf(${IS_ERROR})`,
	request_count: "count()",
	p95_latency_ms: "quantile(0.95)(Duration) / 1e6",
	avg_latency_ms: "avg(Duration) / 1e6",
	total_tokens: `sum(ifNull(${TOTAL_TOKENS_SQL}, 0))`,
	cost: `sum(ifNull(${NUMBER_SQL.cost}, 0))`,
};

const OPERATOR_SQL: Record<string, string> = { gt: ">", gte: ">=", lt: "<", lte: "<=" };

class Params {
	readonly values: Record<string, unknown> = {};
	private n = 0;
	add(type: string, value: unknown): string {
		const name = `p${this.n++}`;
		this.values[name] = value;
		return `{${name}:${type}}`;
	}
}

/** A field as text SQL. Attribute keys are bound: span attribute first, then resource. */
function stringSql(field: string, params: Params): string {
	if (STRING_SQL[field]) return STRING_SQL[field];
	if (NUMBER_SQL[field]) return `ifNull(toString(${NUMBER_SQL[field]}), '')`;
	const key = params.add("String", field);
	return `if(mapContains(SpanAttributes, ${key}), SpanAttributes[${key}], ResourceAttributes[${key}])`;
}

function numberSql(field: string, params: Params): string {
	if (NUMBER_SQL[field]) return NUMBER_SQL[field];
	return `toFloat64OrNull(${stringSql(field, params)})`;
}

function conditionSql(c: SpanCondition, params: Params): string {
	if (c.op === "gt" || c.op === "gte" || c.op === "lt" || c.op === "lte") {
		return `ifNull(${numberSql(c.field, params)} ${OPERATOR_SQL[c.op]} ${params.add("Float64", Number(c.values[0]))}, 0)`;
	}
	if (c.op === "exists") {
		return isNumericSpanField(c.field) ? `ifNull(${numberSql(c.field, params)}, 0) != 0` : `${stringSql(c.field, params)} NOT IN ('', '0')`;
	}
	const text = `lower(${stringSql(c.field, params)})`;
	const values = c.values.map((v) => v.toLowerCase());
	switch (c.op) {
		case "eq":
		case "in":
			return `has(${params.add("Array(String)", values)}, ${text})`;
		case "neq":
			return `NOT has(${params.add("Array(String)", values)}, ${text})`;
		case "not_in":
			return `(${text} != '' AND NOT has(${params.add("Array(String)", values)}, ${text}))`;
		case "contains":
			return `positionCaseInsensitiveUTF8(${stringSql(c.field, params)}, ${params.add("String", c.values[0])}) > 0`;
	}
	return "0";
}

/** The most groups one reading returns, breaching or not. */
export const MAX_GROUPS_READ = 200;

/**
 * The query for one reading of a rule over [now - windowSec, now], and its
 * bound parameters. `table` is the data source's own qualified otel_traces
 * (lib/platform/traces/clickhouse-read.ts), never input.
 */
export function buildSpanHealthQuery(p: SpanHealthParams, table: string, now: Date): { sql: string; params: Record<string, unknown> } {
	const params = new Params();
	const until = params.add("Int64", now.getTime());
	const since = params.add("Int64", now.getTime() - p.windowSec * 1000);
	const groups = p.groupBy.map((field, i) => `${stringSql(field, params)} AS g${i}`);
	const where = [
		`Timestamp >= fromUnixTimestamp64Milli(${since})`,
		`Timestamp <= fromUnixTimestamp64Milli(${until})`,
		...p.conditions.map((c) => `(${conditionSql(c, params)})`),
		// SHIELD: query actions — the bar's clauses, by the lists' own compiler (bound parameters).
		...(p.clauses?.length ? compileFilterClauses(p.clauses, "traces", params.values, "fq").map((c) => `(${c})`) : []),
	];
	const having = p.minSamples > 0 ? `HAVING samples >= ${params.add("UInt64", p.minSamples)}` : "";
	const sql = [
		`SELECT ${[...groups, "count() AS samples", `${METRIC_SQL[p.metric]} AS value`].join(", ")}`,
		`FROM ${table}`,
		`WHERE ${where.join(" AND ")}`,
		p.groupBy.length ? `GROUP BY ${p.groupBy.map((_, i) => `g${i}`).join(", ")}` : "",
		having,
		`ORDER BY value ${p.operator === "lt" || p.operator === "lte" ? "ASC" : "DESC"}`,
		`LIMIT ${MAX_GROUPS_READ}`,
	]
		.filter(Boolean)
		.join("\n");
	return { sql, params: params.values };
}

export type HealthRow = { group: Record<string, string>; samples: number; value: number };

/** Rows from ClickHouse, made safe to use. */
export function healthRows(p: Pick<SpanHealthParams, "groupBy">, data: unknown): HealthRow[] {
	if (!Array.isArray(data)) return [];
	return data.map((row: Record<string, unknown>) => {
		const group: Record<string, string> = {};
		p.groupBy.forEach((field, i) => (group[field] = String(row[`g${i}`] ?? "").slice(0, 256)));
		const value = Number(row.value);
		return { group, samples: Number(row.samples) || 0, value: Number.isFinite(value) ? value : 0 };
	});
}

export function breaches(p: Pick<SpanHealthParams, "operator" | "threshold">, value: number): boolean {
	switch (p.operator) {
		case "gt":
			return value > p.threshold;
		case "gte":
			return value >= p.threshold;
		case "lt":
			return value < p.threshold;
		case "lte":
			return value <= p.threshold;
	}
}
