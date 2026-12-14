import getMessage from "@/constants/messages";
import { SPAN_RULE_LIMITS, SPAN_RULE_OPERATORS, isSpanRuleOperator, type SpanRuleOperator } from "@/lib/alerts/span-rules/fields";
import { allowedPersonalAttributes, isPersonalAttributeKey, isWellFormedAttributeKey } from "@/lib/alerts/span-rules/attributes";
import { LOG_LEVEL_SQL, LOG_SEVERITY_LEVELS, isLogSeverityLevel } from "@/lib/platform/logs/severity";
// SHIELD: query actions — the filter bar's clauses on a log rule.
import { parseRuleFilterClauses } from "@/lib/alerts/rules/filter-clauses";
import { compileFilterClauses } from "@/lib/platform/filter-query/sql";
import type { FilterClause } from "@/lib/platform/filter-query/model";

// SHIELD: application logs — windowed log rules (rule type log_health), the
// log twin of span_health (lib/alerts/span-rules/health.ts):
//
//   log_count        log records matching the rule's filters
//   error_log_count  of those, the ones at error or fatal
//   error_log_rate   error_log_count / log_count
//
// over the last 30 seconds to an hour, optionally per service, severity or
// environment, read from the data source's own otel_logs on the fast cadence
// (lib/alerts/rules/fast.ts). Filters match a log's service, severity (one of
// the six OpenTelemetry levels, or "at least" one), environment, scope, text
// in the body, or a log or resource attribute.
//
// The SQL is built from allowlisted fragments only. Every value a person
// typed — attribute keys, condition values, body text, thresholds, the
// window — is a bound ClickHouse parameter ({name:Type}), never text in the
// query. What an alert carries is counts and group values; a body is matched,
// never grouped by or copied into an alert.

export const LOG_HEALTH_METRICS = ["log_count", "error_log_count", "error_log_rate"] as const;
export type LogHealthMetric = (typeof LOG_HEALTH_METRICS)[number];

export const LOG_CONDITION_OPS = ["eq", "neq", "in", "not_in", "exists", "contains", "gte"] as const;
export type LogConditionOp = (typeof LOG_CONDITION_OPS)[number];

/** Built-in fields every log record has. */
export const LOG_STRING_FIELDS = ["service", "severity", "environment", "scope", "body"] as const;

/** Fields a log rule may group by without naming an attribute. The body never: an alert per message would carry the message. */
export const LOG_GROUP_FIELDS = ["service", "severity", "environment", "scope"] as const;

export type LogCondition = { field: string; op: LogConditionOp; values: string[] };

export type LogHealthParams = {
	metric: LogHealthMetric;
	operator: SpanRuleOperator;
	threshold: number;
	windowSec: number;
	groupBy: string[];
	conditions: LogCondition[];
	minSamples: number;
	/** SHIELD: query actions — the filter bar's clauses, when the rule was made from a query. */
	clauses?: FilterClause[];
};

export const LOG_HEALTH_DEFAULTS: LogHealthParams = {
	metric: "error_log_rate",
	operator: "gt",
	threshold: 0.1,
	windowSec: 300,
	groupBy: ["service"],
	conditions: [],
	minSamples: 20,
};

/** Common log attributes suggested in the rule form. */
export const LOG_ATTRIBUTE_SUGGESTIONS = ["exception.type", "code.function", "http.route", "http.response.status_code", "event.name", "service.version"] as const;

export const isLogHealthMetric = (value: unknown): value is LogHealthMetric =>
	typeof value === "string" && (LOG_HEALTH_METRICS as readonly string[]).includes(value);

export const isLogConditionOp = (value: unknown): value is LogConditionOp =>
	typeof value === "string" && (LOG_CONDITION_OPS as readonly string[]).includes(value);

const isBuiltinLogField = (field: string) => (LOG_STRING_FIELDS as readonly string[]).includes(field);

/** A field a log rule may name: a built-in one, or a well-formed, non-sensitive attribute (personal keys only when SHIELD360_SIGNAL_ATTRIBUTES lists them). */
export function isLogRuleField(field: unknown, env: Record<string, string | undefined> = process.env): field is string {
	if (typeof field !== "string") return false;
	if (isBuiltinLogField(field)) return true;
	if (!isWellFormedAttributeKey(field)) return false;
	return !isPersonalAttributeKey(field) || allowedPersonalAttributes(env).has(field);
}

type Result<T> = [string | null, T | null];

const numberIn = (value: unknown, min: number, max: number): number | null => {
	const n = typeof value === "string" && value.trim() ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max ? n : null;
};

export function parseLogConditions(raw: unknown, env: Record<string, string | undefined> = process.env): Result<LogCondition[]> {
	const m = getMessage();
	const list = raw === undefined || raw === null ? [] : raw;
	const invalid = m.ALERT_RULE_INVALID_CONDITIONS(SPAN_RULE_LIMITS.maxConditions);
	if (!Array.isArray(list) || list.length > SPAN_RULE_LIMITS.maxConditions) return [invalid, null];
	const out: LogCondition[] = [];
	for (const item of list) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return [invalid, null];
		const { field, op, values } = item as Record<string, unknown>;
		if (!isLogRuleField(field, env)) return [m.ALERT_RULE_INVALID_CONDITION_FIELD, null];
		if (!isLogConditionOp(op)) return [invalid, null];
		const rawValues = values === undefined ? [] : values;
		if (!Array.isArray(rawValues) || rawValues.length > SPAN_RULE_LIMITS.maxConditionValues) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
		const cleaned = rawValues.map((v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : null));
		if (cleaned.some((v) => v === null || v === "" || v.length > SPAN_RULE_LIMITS.maxValueLength)) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
		let vals = Array.from(new Set(cleaned as string[]));
		if (op === "exists") {
			if (vals.length || field === "body") return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
		} else {
			if (!vals.length) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
			if ((op === "contains" || op === "gte") && vals.length !== 1) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
			// Text in the body is searched for, never compared whole.
			if (field === "body" && op !== "contains") return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
			// "At least" is a severity's order; nothing else has one.
			if (op === "gte" && field !== "severity") return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
			if (field === "severity" && op !== "contains") {
				vals = vals.map((v) => v.toLowerCase());
				if (!vals.every(isLogSeverityLevel)) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
			}
		}
		out.push({ field, op, values: vals });
	}
	return [null, out];
}

export function parseLogGroupBy(raw: unknown, env: Record<string, string | undefined> = process.env): Result<string[]> {
	const m = getMessage();
	const list = raw === undefined || raw === null ? [] : raw;
	if (!Array.isArray(list) || list.length > SPAN_RULE_LIMITS.maxGroupBy) return [m.ALERT_RULE_INVALID_GROUP_BY(SPAN_RULE_LIMITS.maxGroupBy), null];
	const fields = Array.from(new Set(list));
	for (const field of fields) {
		const builtin = typeof field === "string" && (LOG_GROUP_FIELDS as readonly string[]).includes(field);
		if (!builtin && (field === "body" || !isLogRuleField(field, env))) return [m.ALERT_RULE_INVALID_GROUP_BY(SPAN_RULE_LIMITS.maxGroupBy), null];
	}
	return [null, fields as string[]];
}

export function parseLogHealthParams(raw: Record<string, unknown>, env: Record<string, string | undefined> = process.env): Result<LogHealthParams> {
	const m = getMessage();
	if (!isLogHealthMetric(raw.metric)) return [m.ALERT_RULE_INVALID_LOG_METRIC, null];
	if (!isSpanRuleOperator(raw.operator)) return [m.ALERT_RULE_INVALID_OPERATOR, null];
	const isRate = raw.metric === "error_log_rate";
	const threshold = numberIn(raw.threshold, 0, isRate ? 1 : 1e12);
	if (threshold === null) return [isRate ? m.ALERT_RULE_INVALID_RATE : m.ALERT_RULE_INVALID_THRESHOLD, null];
	const windowSec = numberIn(raw.windowSec, SPAN_RULE_LIMITS.minWindowSec, SPAN_RULE_LIMITS.maxWindowSec);
	if (windowSec === null || !Number.isInteger(windowSec)) return [m.ALERT_RULE_INVALID_WINDOW_SECONDS(SPAN_RULE_LIMITS.minWindowSec, SPAN_RULE_LIMITS.maxWindowSec), null];
	const minSamples = numberIn(raw.minSamples, 0, SPAN_RULE_LIMITS.maxMinSamples);
	if (minSamples === null || !Number.isInteger(minSamples)) return [m.ALERT_RULE_INVALID_MIN_SAMPLES(SPAN_RULE_LIMITS.maxMinSamples), null];
	const [condErr, conditions] = parseLogConditions(raw.conditions, env);
	if (condErr || !conditions) return [condErr, null];
	const [groupErr, groupBy] = parseLogGroupBy(raw.groupBy, env);
	if (groupErr || !groupBy) return [groupErr, null];
	const [clauseErr, clauses] = parseRuleFilterClauses(raw.clauses, "logs", env);
	if (clauseErr || !clauses) return [clauseErr, null];
	return [null, { metric: raw.metric, operator: raw.operator, threshold, windowSec, groupBy, conditions, minSamples, ...(clauses.length ? { clauses } : {}) }];
}

// ------------------------------------------------------------------ SQL

const RESOURCE_ENV = "ResourceAttributes['deployment.environment']";
const RESOURCE_ENV_NAME = "ResourceAttributes['deployment.environment.name']";

/** Built-in fields as SQL over an otel_logs row. Fixed strings only. */
const STRING_SQL: Record<string, string> = {
	service: "ServiceName",
	severity: LOG_LEVEL_SQL,
	environment: `if(${RESOURCE_ENV} != '', ${RESOURCE_ENV}, ${RESOURCE_ENV_NAME})`,
	scope: "ScopeName",
	body: "Body",
};

/** The six levels in order, as a ClickHouse array literal. Fixed strings only. */
const SEVERITY_ORDER_SQL = `[${LOG_SEVERITY_LEVELS.map((l) => `'${l}'`).join(", ")}]`;

const IS_ERROR = `${LOG_LEVEL_SQL} IN ('error', 'fatal')`;

/** What each metric aggregates. Fixed strings only. */
const METRIC_SQL: Record<LogHealthMetric, string> = {
	log_count: "count()",
	error_log_count: `countIf(${IS_ERROR})`,
	error_log_rate: `countIf(${IS_ERROR}) / greatest(count(), 1)`,
};

/** SHIELD: log metrics build their queries from the same fragments. */
export class Params {
	readonly values: Record<string, unknown> = {};
	private n = 0;
	add(type: string, value: unknown): string {
		const name = `p${this.n++}`;
		this.values[name] = value;
		return `{${name}:${type}}`;
	}
}

/** A field as text SQL. Attribute keys are bound: the log record's attribute first, then the resource's. */
export function stringSql(field: string, params: Params): string {
	if (STRING_SQL[field]) return STRING_SQL[field];
	const key = params.add("String", field);
	return `if(mapContains(LogAttributes, ${key}), LogAttributes[${key}], ResourceAttributes[${key}])`;
}

export function conditionSql(c: LogCondition, params: Params): string {
	if (c.op === "exists") return `${stringSql(c.field, params)} != ''`;
	if (c.op === "contains") return `positionCaseInsensitiveUTF8(${stringSql(c.field, params)}, ${params.add("String", c.values[0])}) > 0`;
	if (c.op === "gte") {
		// severity only (parseLogConditions): at least this level, by its place in the order.
		const rank = (LOG_SEVERITY_LEVELS as readonly string[]).indexOf(c.values[0]) + 1;
		return `indexOf(${SEVERITY_ORDER_SQL}, ${LOG_LEVEL_SQL}) >= ${params.add("UInt8", Math.max(rank, 1))}`;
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
	}
	return "0";
}

/** The most groups one reading returns, breaching or not. */
export const MAX_LOG_GROUPS_READ = 200;

/** The table a reading names; the read path rewrites it to the config's own logs table. */
export const LOG_RULE_TABLE = "otel_logs";

/**
 * The query for one reading of a rule over [now - windowSec, now], and its
 * bound parameters.
 */
export function buildLogHealthQuery(p: LogHealthParams, now: Date, table: string = LOG_RULE_TABLE): { sql: string; params: Record<string, unknown> } {
	const params = new Params();
	const until = params.add("Int64", now.getTime());
	const since = params.add("Int64", now.getTime() - p.windowSec * 1000);
	const groups = p.groupBy.map((field, i) => `${stringSql(field, params)} AS g${i}`);
	const where = [
		`Timestamp >= fromUnixTimestamp64Milli(${since})`,
		`Timestamp <= fromUnixTimestamp64Milli(${until})`,
		...p.conditions.map((c) => `(${conditionSql(c, params)})`),
		// SHIELD: query actions — the bar's clauses, by the lists' own compiler (bound parameters).
		...(p.clauses?.length ? compileFilterClauses(p.clauses, "logs", params.values, "fq").map((c) => `(${c})`) : []),
	];
	const having = p.minSamples > 0 ? `HAVING samples >= ${params.add("UInt64", p.minSamples)}` : "";
	const sql = [
		`SELECT ${[...groups, "count() AS samples", `${METRIC_SQL[p.metric]} AS value`].join(", ")}`,
		`FROM ${table}`,
		`WHERE ${where.join(" AND ")}`,
		p.groupBy.length ? `GROUP BY ${p.groupBy.map((_, i) => `g${i}`).join(", ")}` : "",
		having,
		`ORDER BY value ${p.operator === "lt" || p.operator === "lte" ? "ASC" : "DESC"}`,
		`LIMIT ${MAX_LOG_GROUPS_READ}`,
	]
		.filter(Boolean)
		.join("\n");
	return { sql, params: params.values };
}

/** A log-health value in its metric's unit. */
export function formatLogHealthValue(metric: LogHealthMetric, n: number): string {
	if (metric === "error_log_rate") return `${(n * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
	return Math.round(n).toLocaleString("en-US");
}

export { SPAN_RULE_OPERATORS as LOG_RULE_OPERATORS };
