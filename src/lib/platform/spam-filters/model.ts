import getMessage from "@/constants/messages";

// SHIELD: spam filters — what a rule is, and checking one before it is saved
// or previewed. Pure and client-safe.
//
// A rule takes noisy telemetry out before it is stored: health-check spans,
// one service's debug logs, a chatty endpoint. It only ever removes records.
// It never adds or changes content, never sees past data retention's masking
// (rules run before retention and enrichment, which still apply to whatever
// is kept), and a record carrying Shield360's own security attributes
// (shield360.*) is never dropped.
//
// Until a rule exists everything passes. A new rule starts in monitor mode:
// it counts what it would drop and drops nothing.
//
// Every field, operator and value is from an allow-list with caps, and
// nothing a rule says is ever put into SQL as text: previews bind every value
// as a query parameter (preview.ts).

export const SPAM_FILTER_LIMITS = {
	rules: 50,
	conditions: 8,
	values: 20,
	valueLength: 256,
	keyLength: 128,
	nameLength: 80,
} as const;

export const SPAM_FILTER_SIGNALS = ["spans", "logs", "metrics"] as const;
export type SpamFilterSignal = (typeof SPAM_FILTER_SIGNALS)[number];

/**
 * What a condition reads. Resource-level fields apply to every signal; the
 * others to one signal each.
 */
export const SPAM_FILTER_FIELDS = [
	"service.name",
	"resource_attribute",
	"span.name",
	"http.route",
	"url.path",
	"span_attribute",
	"severity",
	"body",
	"log_attribute",
	"metric.name",
] as const;
export type SpamFilterField = (typeof SPAM_FILTER_FIELDS)[number];

export const FIELDS_BY_SIGNAL: Record<SpamFilterSignal, readonly SpamFilterField[]> = {
	spans: ["service.name", "span.name", "http.route", "url.path", "span_attribute", "resource_attribute"],
	logs: ["service.name", "severity", "body", "log_attribute", "resource_attribute"],
	metrics: ["service.name", "metric.name", "resource_attribute"],
};

/** Fields that name an attribute key. */
export const KEYED_FIELDS: readonly SpamFilterField[] = ["resource_attribute", "span_attribute", "log_attribute"];

export const SPAM_FILTER_OPS = ["equals", "not_equals", "contains", "starts_with", "ends_with", "in", "exists", "at_most"] as const;
export type SpamFilterOp = (typeof SPAM_FILTER_OPS)[number];

/** Severity compares levels; every other field compares text. */
export const SEVERITY_OPS: readonly SpamFilterOp[] = ["equals", "at_most"];
export const TEXT_OPS: readonly SpamFilterOp[] = ["equals", "not_equals", "contains", "starts_with", "ends_with", "in", "exists"];

export const SPAM_FILTER_SEVERITIES = ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"] as const;
export type SpamFilterSeverity = (typeof SPAM_FILTER_SEVERITIES)[number];
/** The OpenTelemetry severity numbers of each level: [first, last]. */
export const SEVERITY_RANGES: Record<SpamFilterSeverity, [number, number]> = {
	TRACE: [1, 4],
	DEBUG: [5, 8],
	INFO: [9, 12],
	WARN: [13, 16],
	ERROR: [17, 20],
	FATAL: [21, 24],
};

export const SPAM_FILTER_ACTIONS = ["drop", "sample"] as const;
export type SpamFilterAction = (typeof SPAM_FILTER_ACTIONS)[number];
export const SPAM_FILTER_MODES = ["monitor", "enforce"] as const;
export type SpamFilterMode = (typeof SPAM_FILTER_MODES)[number];

export type SpamFilterCondition = { field: SpamFilterField; key?: string; op: SpamFilterOp; value?: string; values?: string[] };

export type SpamFilterRuleInput = {
	name: string;
	signal: SpamFilterSignal;
	conditions: SpamFilterCondition[];
	action: SpamFilterAction;
	/** For "sample": the share kept, 1–99 percent. */
	keepPercent?: number;
	/** Failing records (error spans, ERROR and FATAL logs) are never dropped. */
	keepErrors: boolean;
	mode: SpamFilterMode;
	enabled: boolean;
};

export type SpamFilterRule = SpamFilterRuleInput & { id: string; position: number };

/** OpenTelemetry-style attribute names, bounded. */
const KEY = /^[A-Za-z0-9_.:@/-]{1,128}$/;
/** Ids are cuids from the database. */
export const RULE_ID = /^[a-z0-9]{8,40}$/;
/** Names Shield360 sets on security telemetry; a rule cannot target them. */
export const RESERVED_PREFIX = "shield360.";
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const isRuleId = (v: unknown): v is string => typeof v === "string" && RULE_ID.test(v);
export const isSpamFilterKey = (v: unknown): v is string => typeof v === "string" && KEY.test(v) && !v.startsWith(RESERVED_PREFIX);

function checkValue(v: unknown): v is string {
	return typeof v === "string" && v.length > 0 && v.length <= SPAM_FILTER_LIMITS.valueLength && !CONTROL.test(v);
}

function parseCondition(raw: unknown, signal: SpamFilterSignal): [string | null, SpamFilterCondition?] {
	const m = getMessage();
	if (!isObj(raw)) return [m.SPAM_FILTER_CONDITION_INVALID];
	const field = raw.field as SpamFilterField;
	const op = raw.op as SpamFilterOp;
	if (!FIELDS_BY_SIGNAL[signal].includes(field)) return [m.SPAM_FILTER_FIELD_INVALID];
	const allowed = field === "severity" ? SEVERITY_OPS : TEXT_OPS;
	if (!allowed.includes(op)) return [m.SPAM_FILTER_OP_INVALID];
	const condition: SpamFilterCondition = { field, op };
	if (KEYED_FIELDS.includes(field)) {
		if (!isSpamFilterKey(raw.key)) return [m.SPAM_FILTER_KEY_INVALID];
		condition.key = raw.key;
	}
	if (op === "exists") return [null, condition];
	if (op === "in") {
		const values = raw.values;
		if (!Array.isArray(values) || !values.length || values.length > SPAM_FILTER_LIMITS.values || !values.every(checkValue)) {
			return [m.SPAM_FILTER_VALUES_INVALID(SPAM_FILTER_LIMITS.values, SPAM_FILTER_LIMITS.valueLength)];
		}
		condition.values = Array.from(new Set(values as string[]));
		return [null, condition];
	}
	if (field === "severity") {
		if (!SPAM_FILTER_SEVERITIES.includes(raw.value as SpamFilterSeverity)) return [m.SPAM_FILTER_SEVERITY_INVALID];
		condition.value = raw.value as string;
		return [null, condition];
	}
	if (!checkValue(raw.value)) return [m.SPAM_FILTER_VALUE_INVALID(SPAM_FILTER_LIMITS.valueLength)];
	condition.value = raw.value;
	return [null, condition];
}

/** Checks one rule from a request body. The answer is a message to show, or the rule as it will be saved. */
export function parseSpamFilterRule(body: unknown): [string | null, SpamFilterRuleInput?] {
	const m = getMessage();
	if (!isObj(body)) return [m.MALFORMED_INPUTS];
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > SPAM_FILTER_LIMITS.nameLength || CONTROL.test(name)) return [m.SPAM_FILTER_NAME_INVALID(SPAM_FILTER_LIMITS.nameLength)];
	const signal = body.signal as SpamFilterSignal;
	if (!SPAM_FILTER_SIGNALS.includes(signal)) return [m.SPAM_FILTER_SIGNAL_INVALID];
	const list = body.conditions;
	// A rule with no condition would drop everything; that is never what anyone means.
	if (!Array.isArray(list) || !list.length || list.length > SPAM_FILTER_LIMITS.conditions) return [m.SPAM_FILTER_CONDITIONS_INVALID(SPAM_FILTER_LIMITS.conditions)];
	const conditions: SpamFilterCondition[] = [];
	for (const raw of list) {
		const [err, condition] = parseCondition(raw, signal);
		if (err || !condition) return [err || m.SPAM_FILTER_CONDITION_INVALID];
		conditions.push(condition);
	}
	const action = body.action as SpamFilterAction;
	if (!SPAM_FILTER_ACTIONS.includes(action)) return [m.SPAM_FILTER_ACTION_INVALID];
	// Metric points have no trace to sample consistently by; a metric is kept or dropped.
	if (action === "sample" && signal === "metrics") return [m.SPAM_FILTER_ACTION_INVALID];
	let keepPercent: number | undefined;
	if (action === "sample") {
		const p = body.keepPercent;
		if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > 99) return [m.SPAM_FILTER_PERCENT_INVALID];
		keepPercent = p;
	}
	const mode = body.mode === undefined ? "monitor" : (body.mode as SpamFilterMode);
	if (!SPAM_FILTER_MODES.includes(mode)) return [m.SPAM_FILTER_MODE_INVALID];
	for (const flag of ["keepErrors", "enabled"] as const) {
		if (body[flag] !== undefined && typeof body[flag] !== "boolean") return [m.MALFORMED_INPUTS];
	}
	return [
		null,
		{
			name,
			signal,
			conditions,
			action,
			...(keepPercent !== undefined ? { keepPercent } : {}),
			// Both default to the safe side: errors kept, and the rule on.
			keepErrors: body.keepErrors !== false,
			mode,
			enabled: body.enabled !== false,
		},
	];
}

/** What is stored, read back: a rule that no longer checks is not run. */
export function storedSpamFilterRule(row: {
	id: string;
	position: number;
	name: string;
	signal: string;
	conditions: unknown;
	action: string;
	keepPercent: number | null;
	keepErrors: boolean;
	mode: string;
	enabled: boolean;
}): SpamFilterRule | null {
	const [, parsed] = parseSpamFilterRule({
		name: row.name,
		signal: row.signal,
		conditions: row.conditions,
		action: row.action,
		keepPercent: row.keepPercent ?? undefined,
		keepErrors: row.keepErrors,
		mode: row.mode,
		enabled: row.enabled,
	});
	return parsed ? { ...parsed, id: row.id, position: row.position } : null;
}
