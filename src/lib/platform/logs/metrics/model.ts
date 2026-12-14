import getMessage from "@/constants/messages";
import { isLogRuleField, parseLogConditions, parseLogGroupBy, type LogCondition } from "@/lib/alerts/log-rules/health";

// SHIELD: log-based metrics — what one is, and checking one before it is
// saved. Pure and client-safe apart from the environment read for personal
// attribute keys (the same rule as log alert rules).
//
// Filters and groups are the log alert rule's own (lib/alerts/log-rules/
// health.ts): the same fields, operators and limits, so a metric and a log
// rule over the same logs agree.

export const LOG_METRIC_AGGREGATIONS = ["count", "sum", "avg", "min", "max", "p50", "p95", "p99"] as const;
export type LogMetricAggregation = (typeof LOG_METRIC_AGGREGATIONS)[number];
export const isLogMetricAggregation = (v: unknown): v is LogMetricAggregation => typeof v === "string" && (LOG_METRIC_AGGREGATIONS as readonly string[]).includes(v);

export const LOG_METRIC_INTERVALS = [60, 300] as const;

export const LOG_METRIC_LIMITS = {
	perConfig: 50,
	groupBy: 3,
	nameLength: 80,
	descriptionLength: 280,
} as const;

/** Dashboards query a metric by this: lower case, digits, dots, dashes and underscores. */
const KEY = /^[a-z][a-z0-9_.-]{0,79}$/;

export type LogMetricDefinition = {
	key: string;
	name: string;
	description: string | null;
	aggregation: LogMetricAggregation;
	attribute: string | null;
	conditions: LogCondition[];
	groupBy: string[];
	intervalSec: number;
	enabled: boolean;
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * A definition from a request body. On update (`existing` given) anything
 * left out keeps its value, and the key cannot change.
 */
export function parseLogMetric(body: unknown, existing?: LogMetricDefinition, env: Record<string, string | undefined> = process.env): [string | null, LogMetricDefinition?] {
	const m = getMessage();
	if (!isObj(body)) return [m.MALFORMED_INPUTS];
	const pick = <K extends keyof LogMetricDefinition>(k: K): unknown => (body[k] === undefined && existing ? existing[k] : body[k]);

	const key = existing ? existing.key : body.key;
	if (existing && body.key !== undefined && body.key !== existing.key) return [m.LOG_METRIC_KEY_FIXED];
	if (typeof key !== "string" || !KEY.test(key)) return [m.LOG_METRIC_KEY_INVALID];

	const name = typeof pick("name") === "string" ? (pick("name") as string).trim() : "";
	if (!name || name.length > LOG_METRIC_LIMITS.nameLength) return [m.LOG_METRIC_NAME_INVALID(LOG_METRIC_LIMITS.nameLength)];

	const rawDescription = pick("description");
	const description = typeof rawDescription === "string" && rawDescription.trim() ? rawDescription.trim() : null;
	if (rawDescription !== undefined && rawDescription !== null && typeof rawDescription !== "string") return [m.LOG_METRIC_DESCRIPTION_INVALID(LOG_METRIC_LIMITS.descriptionLength)];
	if (description && description.length > LOG_METRIC_LIMITS.descriptionLength) return [m.LOG_METRIC_DESCRIPTION_INVALID(LOG_METRIC_LIMITS.descriptionLength)];

	const aggregation = pick("aggregation");
	if (!isLogMetricAggregation(aggregation)) return [m.LOG_METRIC_AGGREGATION_INVALID];
	let attribute: string | null = null;
	if (aggregation !== "count") {
		const raw = pick("attribute");
		// The body is text; a number is read from an attribute.
		if (typeof raw !== "string" || raw === "body" || !isLogRuleField(raw, env)) return [m.LOG_METRIC_ATTRIBUTE_INVALID];
		attribute = raw;
	}

	const [condErr, conditions] = parseLogConditions(pick("conditions") ?? [], env);
	if (condErr || !conditions) return [condErr || m.MALFORMED_INPUTS];
	const [groupErr, groupBy] = parseLogGroupBy(pick("groupBy") ?? [], env);
	if (groupErr || !groupBy) return [groupErr || m.MALFORMED_INPUTS];
	if (groupBy.length > LOG_METRIC_LIMITS.groupBy) return [m.ALERT_RULE_INVALID_GROUP_BY(LOG_METRIC_LIMITS.groupBy)];

	const intervalSec = pick("intervalSec") ?? 60;
	if (!(LOG_METRIC_INTERVALS as readonly unknown[]).includes(intervalSec)) return [m.LOG_METRIC_INTERVAL_INVALID];

	const enabled = pick("enabled");
	if (enabled !== undefined && typeof enabled !== "boolean") return [m.MALFORMED_INPUTS];

	return [null, { key, name, description, aggregation, attribute, conditions, groupBy, intervalSec: intervalSec as number, enabled: enabled !== false }];
}
