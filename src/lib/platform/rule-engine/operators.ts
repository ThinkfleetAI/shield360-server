import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import type { RuleConditionDataType, RuleConditionOperator } from "@/types/rule-engine";

// SHIELD: the rule engine's condition operators, in one place.
//
// Match rules (evaluate.ts, which compares each condition inside ClickHouse)
// and detection rules (lib/platform/detections) use the same operators with
// the same meaning, so a condition written on either reads the same. This
// module has no server imports: the condition builder renders from it too.

export const STRING_OPERATORS: { value: RuleConditionOperator; label: string }[] = [
	{ value: "equals", label: "=" },
	{ value: "not_equals", label: "≠" },
	{ value: "contains", label: "contains" },
	{ value: "not_contains", label: "not contains" },
	{ value: "starts_with", label: "starts with" },
	{ value: "ends_with", label: "ends with" },
	{ value: "regex", label: "regex" },
	{ value: "in", label: "in" },
	{ value: "not_in", label: "not in" },
];

export const NUMBER_OPERATORS: { value: RuleConditionOperator; label: string }[] = [
	{ value: "equals", label: "=" },
	{ value: "not_equals", label: "≠" },
	{ value: "gt", label: ">" },
	{ value: "gte", label: "≥" },
	{ value: "lt", label: "<" },
	{ value: "lte", label: "≤" },
	{ value: "between", label: "between" },
];

export const BOOLEAN_OPERATORS: { value: RuleConditionOperator; label: string }[] = [
	{ value: "equals", label: "=" },
	{ value: "not_equals", label: "≠" },
];

/** Every operator a condition may use, whatever its type. */
export const RULE_CONDITION_OPERATORS: RuleConditionOperator[] = Array.from(
	new Set([...STRING_OPERATORS, ...NUMBER_OPERATORS].map((o) => o.value))
);

export function operatorsFor(dataType: RuleConditionDataType | string) {
	return dataType === "number" ? NUMBER_OPERATORS : dataType === "boolean" ? BOOLEAN_OPERATORS : STRING_OPERATORS;
}

export const isOperatorFor = (dataType: RuleConditionDataType | string, operator: unknown): operator is RuleConditionOperator =>
	operatorsFor(dataType).some((o) => o.value === operator);

/** A comma-separated value (in, not_in) as its parts. */
export const splitList = (value: string) =>
	value
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);

/** between's "low,high", or null when it is not two numbers. */
export function parseBetween(value: string): [number, number] | null {
	const parts = value.split(",").map((v) => Number(v.trim()));
	if (parts.length !== 2 || !parts.every(Number.isFinite)) return null;
	return [parts[0], parts[1]];
}

const lit = (value: string) => `'${esc(value)}'`;
const num = (value: string) => {
	const n = Number(value);
	if (!Number.isFinite(n)) throw new Error("A numeric condition was given a value that is not a number.");
	return String(n);
};

/**
 * ClickHouse SQL for one condition over `expr`, a column or expression the
 * caller wrote (never a request value). The value is always escaped or parsed
 * as a number; an operator the type does not have throws.
 */
export function conditionSql(expr: string, dataType: RuleConditionDataType, operator: RuleConditionOperator, value: string): string {
	if (!isOperatorFor(dataType, operator)) throw new Error("A condition used an operator its field does not have.");
	if (dataType === "boolean") {
		const truthy = value === "true" || value === "1";
		return `toUInt8(${expr}) ${operator === "equals" ? "=" : "!="} ${truthy ? 1 : 0}`;
	}
	if (dataType === "number") {
		const n = `toFloat64(${expr})`;
		switch (operator) {
			case "equals":
				return `${n} = ${num(value)}`;
			case "not_equals":
				return `${n} != ${num(value)}`;
			case "gt":
				return `${n} > ${num(value)}`;
			case "gte":
				return `${n} >= ${num(value)}`;
			case "lt":
				return `${n} < ${num(value)}`;
			case "lte":
				return `${n} <= ${num(value)}`;
			default: {
				const range = parseBetween(value);
				if (!range) throw new Error("between needs two numbers.");
				return `${n} BETWEEN ${range[0]} AND ${range[1]}`;
			}
		}
	}
	switch (operator) {
		case "equals":
			return `${expr} = ${lit(value)}`;
		case "not_equals":
			return `${expr} != ${lit(value)}`;
		case "contains":
			return `position(${expr}, ${lit(value)}) > 0`;
		case "not_contains":
			return `position(${expr}, ${lit(value)}) = 0`;
		case "starts_with":
			return `startsWith(${expr}, ${lit(value)})`;
		case "ends_with":
			return `endsWith(${expr}, ${lit(value)})`;
		case "regex":
			return `match(${expr}, ${lit(value)})`;
		case "in":
		case "not_in": {
			const list = splitList(value).map(lit).join(", ") || "''";
			return `${expr} ${operator === "in" ? "IN" : "NOT IN"} (${list})`;
		}
		default:
			throw new Error("A condition used an operator its field does not have.");
	}
}

/** The same condition evaluated in memory, for rows read from PostgreSQL. */
export function conditionMatches(
	actual: string | number | boolean | null | undefined,
	dataType: RuleConditionDataType,
	operator: RuleConditionOperator,
	value: string
): boolean {
	if (dataType === "boolean") {
		const truthy = value === "true" || value === "1";
		const is = actual === true || actual === 1 || actual === "1" || actual === "true";
		return operator === "equals" ? is === truthy : is !== truthy;
	}
	if (dataType === "number") {
		const n = Number(actual ?? 0);
		const v = Number(value);
		switch (operator) {
			case "equals":
				return n === v;
			case "not_equals":
				return n !== v;
			case "gt":
				return n > v;
			case "gte":
				return n >= v;
			case "lt":
				return n < v;
			case "lte":
				return n <= v;
			case "between": {
				const range = parseBetween(value);
				return !!range && n >= range[0] && n <= range[1];
			}
			default:
				return false;
		}
	}
	const s = actual === null || actual === undefined ? "" : String(actual);
	switch (operator) {
		case "equals":
			return s === value;
		case "not_equals":
			return s !== value;
		case "contains":
			return s.includes(value);
		case "not_contains":
			return !s.includes(value);
		case "starts_with":
			return s.startsWith(value);
		case "ends_with":
			return s.endsWith(value);
		case "regex":
			try {
				return new RegExp(value).test(s);
			} catch {
				return false;
			}
		case "in":
			return splitList(value).includes(s);
		case "not_in":
			return !splitList(value).includes(s);
		default:
			return false;
	}
}
