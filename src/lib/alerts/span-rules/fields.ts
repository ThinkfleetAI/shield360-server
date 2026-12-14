// SHIELD: the span-rule vocabulary, shared by the rule store, the evaluators
// and the rule form. Nothing here reaches a database, the network or a secret,
// so it is safe in the browser.
//
// Adapted from upstream OpenLIT 89aaf4f3e (src/client/src/lib/platform/
// realtime/rule-fields.ts), renamed. Keep in sync with the collector's
// shield360enrich processor (src/otel-collector/processor/
// shield360enrichprocessor/alerts_rules.go): the processor re-validates every
// rule and skips any it rejects, so drift here only drops a rule, never
// widens one.

/** What a windowed span-health rule measures (rule type span_health). */
export const SPAN_HEALTH_METRICS = [
	"error_rate",
	"error_count",
	"request_count",
	"p95_latency_ms",
	"avg_latency_ms",
	"total_tokens",
	"cost",
] as const;
export type SpanHealthMetric = (typeof SPAN_HEALTH_METRICS)[number];

export const SPAN_RULE_OPERATORS = ["gt", "gte", "lt", "lte"] as const;
export type SpanRuleOperator = (typeof SPAN_RULE_OPERATORS)[number];

export const SPAN_CONDITION_OPS = ["eq", "neq", "in", "not_in", "exists", "gt", "gte", "lt", "lte", "contains"] as const;
export type SpanConditionOp = (typeof SPAN_CONDITION_OPS)[number];

export const SPAN_NUMERIC_CONDITION_OPS = ["gt", "gte", "lt", "lte"] as const;

/** Built-in string fields: what every span is described by. */
export const SPAN_STRING_FIELDS = ["service", "model", "provider", "operation", "status", "span_name", "environment"] as const;

/** Built-in number fields. */
export const SPAN_NUMERIC_FIELDS = ["http_status", "duration_ms", "input_tokens", "output_tokens", "total_tokens", "cost"] as const;

/** Fields a rule may group by without naming a span attribute. */
export const SPAN_GROUP_FIELDS = ["service", "model", "provider", "operation", "span_name", "environment"] as const;

export const SPAN_RULE_LIMITS = {
	/** Enabled span rules (single-span and windowed together) per database config. */
	maxRulesPerConfig: 50,
	maxConditions: 10,
	maxConditionValues: 20,
	maxValueLength: 256,
	maxGroupBy: 3,
	minWindowSec: 30,
	maxWindowSec: 3600,
	maxMinSamples: 100_000,
	/** Groups one windowed rule may alert on per reading. */
	maxGroupsPerReading: 20,
} as const;

export type SpanCondition = { field: string; op: SpanConditionOp; values: string[] };

export const isSpanConditionOp = (value: unknown): value is SpanConditionOp =>
	typeof value === "string" && (SPAN_CONDITION_OPS as readonly string[]).includes(value);

export const isSpanHealthMetric = (value: unknown): value is SpanHealthMetric =>
	typeof value === "string" && (SPAN_HEALTH_METRICS as readonly string[]).includes(value);

export const isSpanRuleOperator = (value: unknown): value is SpanRuleOperator =>
	typeof value === "string" && (SPAN_RULE_OPERATORS as readonly string[]).includes(value);

export const isNumericSpanField = (field: string) => (SPAN_NUMERIC_FIELDS as readonly string[]).includes(field);
export const isStringSpanField = (field: string) => (SPAN_STRING_FIELDS as readonly string[]).includes(field);
