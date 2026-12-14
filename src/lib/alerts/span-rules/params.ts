import getMessage from "@/constants/messages";
import { isSpanRuleField } from "./attributes";
import {
	SPAN_GROUP_FIELDS,
	SPAN_RULE_LIMITS,
	isNumericSpanField,
	isSpanConditionOp,
	isStringSpanField,
	type SpanCondition,
} from "./fields";

// SHIELD: checking a span rule's conditions and group-by. Used when a rule is
// saved (lib/alerts/rules/types.ts) and again when rules are handed to the
// collector (store.ts), so a rule saved before SHIELD360_SIGNAL_ATTRIBUTES
// changed cannot name a key the deployment no longer allows.

type Result<T> = [string | null, T | null];

const NUMERIC_OPS = new Set(["gt", "gte", "lt", "lte"]);
const STATUS_VALUES = new Set(["ok", "error", "unset"]);

export function parseConditions(raw: unknown, env: Record<string, string | undefined> = process.env, { required = false } = {}): Result<SpanCondition[]> {
	const m = getMessage();
	const list = raw === undefined || raw === null ? [] : raw;
	if (!Array.isArray(list) || list.length > SPAN_RULE_LIMITS.maxConditions) return [m.ALERT_RULE_INVALID_CONDITIONS(SPAN_RULE_LIMITS.maxConditions), null];
	if (required && !list.length) return [m.ALERT_RULE_CONDITIONS_REQUIRED, null];
	const out: SpanCondition[] = [];
	for (const item of list) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return [m.ALERT_RULE_INVALID_CONDITIONS(SPAN_RULE_LIMITS.maxConditions), null];
		const { field, op, values } = item as Record<string, unknown>;
		if (!isSpanRuleField(field, env)) return [m.ALERT_RULE_INVALID_CONDITION_FIELD, null];
		if (!isSpanConditionOp(op)) return [m.ALERT_RULE_INVALID_CONDITIONS(SPAN_RULE_LIMITS.maxConditions), null];
		const rawValues = values === undefined ? [] : values;
		if (!Array.isArray(rawValues) || rawValues.length > SPAN_RULE_LIMITS.maxConditionValues) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
		const cleaned = rawValues.map((v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : null));
		if (cleaned.some((v) => v === null || v === "" || v.length > SPAN_RULE_LIMITS.maxValueLength)) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
		const vals = Array.from(new Set(cleaned as string[]));
		if (NUMERIC_OPS.has(op)) {
			// A number compared with a number: never a built-in text field.
			if (isStringSpanField(field) || vals.length !== 1 || !Number.isFinite(Number(vals[0]))) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
		} else if (op === "exists") {
			if (vals.length) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
		} else {
			if (!vals.length) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
			if (op === "contains" && vals.length !== 1) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
			if (field === "status" && !vals.every((v) => STATUS_VALUES.has(v.toLowerCase()))) return [m.ALERT_RULE_INVALID_CONDITION_VALUES, null];
		}
		out.push({ field, op, values: vals });
	}
	return [null, out];
}

export function parseGroupBy(raw: unknown, env: Record<string, string | undefined> = process.env): Result<string[]> {
	const m = getMessage();
	const list = raw === undefined || raw === null ? [] : raw;
	if (!Array.isArray(list) || list.length > SPAN_RULE_LIMITS.maxGroupBy) return [m.ALERT_RULE_INVALID_GROUP_BY(SPAN_RULE_LIMITS.maxGroupBy), null];
	const fields = Array.from(new Set(list));
	for (const field of fields) {
		const builtin = typeof field === "string" && (SPAN_GROUP_FIELDS as readonly string[]).includes(field);
		// Numbers make poor groups (every latency its own alert): built-in ones are refused.
		if (!builtin && (!isSpanRuleField(field, env) || isNumericSpanField(field as string) || isStringSpanField(field as string))) {
			return [m.ALERT_RULE_INVALID_GROUP_BY(SPAN_RULE_LIMITS.maxGroupBy), null];
		}
	}
	return [null, fields as string[]];
}
