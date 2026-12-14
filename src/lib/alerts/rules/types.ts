import getMessage from "@/constants/messages";
import { isAlertSeverity, isValidKind, type AlertSeverity } from "@/lib/alerts/kinds";
import { parseQuietHours, type QuietHours } from "@/lib/alerts/quiet-hours";
// SHIELD: hysteresis, flap detection and escalation limits.
import { MAX_FLAP_THRESHOLD, MAX_FLAP_WINDOW_MINUTES, MAX_STREAK, MIN_FLAP_WINDOW_MINUTES } from "@/lib/alerts/rules/hysteresis";
// SHIELD: span rules — single-span conditions checked as telemetry arrives.
import { parseConditions, parseGroupBy } from "@/lib/alerts/span-rules/params";
import type { SpanCondition } from "@/lib/alerts/span-rules/fields";
// SHIELD: windowed span-health rules, read on the fast cadence.
import { SPAN_HEALTH_DEFAULTS, parseSpanHealthParams, type SpanHealthParams } from "@/lib/alerts/span-rules/health";
// SHIELD: release tracking.
import { MAX_COMPARISON_HOURS, isReleaseMetric } from "@/lib/platform/releases/compare";
// SHIELD: forecast rules — a breach the forecast sees coming.
import { FORECAST_RULE_DEFAULTS, parseForecastRuleParams, type ForecastRuleParams } from "@/lib/alerts/rules/forecast-rule";
// SHIELD: cost per app — spend rules may be scoped to one app.
import { appNameOf } from "@/lib/platform/spend/app-cost-shared";
// SHIELD: application logs — windowed log rules, read on the fast cadence.
import { LOG_HEALTH_DEFAULTS, parseLogHealthParams, type LogHealthParams } from "@/lib/alerts/log-rules/health";
// SHIELD: infrastructure — metric threshold rules (CPU, memory, disk…), read on the fast cadence.
import { INFRA_METRIC_DEFAULTS, parseInfraMetricParams, type InfraMetricParams } from "@/lib/alerts/infra-rules/metric";
// SHIELD: anomaly rules and composite triggers.
import {
	BEHAVIOR_ANOMALY_DEFAULTS,
	COMPOSITE_DEFAULTS,
	parseBehaviorAnomalyParams,
	parseCompositeParams,
	type BehaviorAnomalyParams,
	type CompositeParams,
} from "@/lib/alerts/rules/anomaly";
// SHIELD: log-based metrics — a metric computed from logs, as a rule source.
import { LOG_METRIC_RULE_DEFAULTS, parseLogMetricRuleParams, type LogMetricRuleParams } from "@/lib/alerts/log-rules/metric";
// SHIELD: SLO burn-rate rules — an SLO's error budget spent too fast.
import { SLO_BURN_RULE_DEFAULTS, parseSloBurnRuleParams, type SloBurnRuleParams } from "@/lib/alerts/rules/slo-burn-rule";
// SHIELD: query-threshold rules — any query-engine PromQL (a migrated Datadog monitor).
import { QUERY_THRESHOLD_DEFAULTS, parseQueryThresholdParams, type QueryThresholdParams } from "@/lib/alerts/rules/query-threshold-shared";

// The rule types, their parameters, and how a rule is validated.
//
// Every metric rule reads one number from the same place its area's own page
// does (see rules/metrics.ts) for the rule's project and database config, and
// fires when the number crosses the rule's threshold. The "event" rule does no
// reading: it routes alerts features emit (lib/alerts/emit.ts) to channels.
//
// SHIELD: span rules. "span_match" is not read on a schedule: every span is
// checked against it as it arrives, in the collector for the bundled database
// and in the platform for the telemetry it writes (lib/alerts/span-rules).
// "span_health" reads error rate, latency, tokens or cost over a short window
// on the fast cadence (rules/fast.ts, every 15 seconds by default).

export const RULE_TYPES = [
	"spend_over",
	"spend_spike",
	"guard_blocked",
	"collector_silent",
	"first_seen",
	"failed_sign_ins",
	"gateway_denied",
	"evaluation_failures",
	"event",
	// SHIELD: span rules.
	"span_match",
	"span_health",
	// SHIELD: release tracking — a new release worse than the one before it.
	"release_regression",
	// SHIELD: forecast rules — the seasonal forecast crosses a threshold or uses up an error budget.
	"forecast_breach",
	// SHIELD: application logs.
	"log_health",
	// SHIELD: cost per end customer — a customer's AI cost passes a share of its revenue.
	"customer_margin",
	// SHIELD: infrastructure.
	"infra_metric",
	// SHIELD: anomaly rules — the behavior engine's findings as a condition.
	"behavior_anomaly",
	// SHIELD: composite triggers — AND/OR across other rules.
	"composite",
	// SHIELD: log-based metrics.
	"log_metric",
	// SHIELD: SLO burn-rate rules.
	"slo_burn_rate",
	// SHIELD: query-threshold rules.
	"query_threshold",
] as const;
export type RuleType = (typeof RULE_TYPES)[number];
export const isRuleType = (value: unknown): value is RuleType => typeof value === "string" && (RULE_TYPES as readonly string[]).includes(value);

export type RuleParams = {
	/** SHIELD: `app` scopes the rule to one app's estimated cost (its service name). */
	spend_over: { amount: number; windowHours: number; app?: string };
	spend_spike: { percent: number; windowHours: number; minAmount: number; app?: string };
	guard_blocked: { count: number; windowHours: number; action: "blocked" | "redacted" | "either" };
	collector_silent: { hours: number };
	first_seen: { what: "tool" | "model" | "either"; windowHours: number };
	failed_sign_ins: { count: number; windowHours: number };
	gateway_denied: { count: number; windowHours: number };
	evaluation_failures: { count: number; windowHours: number };
	event: { kinds: string[]; minSeverity: AlertSeverity };
	span_match: { conditions: SpanCondition[]; groupBy: string[] };
	span_health: SpanHealthParams;
	release_regression: { percent: number; minCalls: number; windowHours: number; metrics: string[]; app: string };
	forecast_breach: ForecastRuleParams;
	log_health: LogHealthParams;
	/** SHIELD: `percent` of revenue; absent uses the organisation's threshold (Costs → Customers). */
	customer_margin: { percent?: number };
	infra_metric: InfraMetricParams;
	behavior_anomaly: BehaviorAnomalyParams;
	composite: CompositeParams;
	log_metric: LogMetricRuleParams;
	slo_burn_rate: SloBurnRuleParams;
	query_threshold: QueryThresholdParams;
};

export type RuleTypeDefinition = {
	type: RuleType;
	/** The alert kind the rule raises; null for the event rule, which raises nothing itself. */
	kind: string | null;
	/** How often it is read. */
	everyMinutes: number;
	/**
	 * SHIELD: what reads it. "schedule": the evaluate job, every everyMinutes;
	 * "ingest": checked on every span as it arrives; "fast": the fast job
	 * (rules/fast.ts, seconds); "routing": reads nothing.
	 */
	cadence: "schedule" | "ingest" | "fast" | "routing";
	defaultSeverity: AlertSeverity;
	defaults: Record<string, unknown>;
};

export const RULE_TYPE_DEFINITIONS: Record<RuleType, RuleTypeDefinition> = {
	spend_over: { type: "spend_over", kind: "spend.threshold", everyMinutes: 15, cadence: "schedule", defaultSeverity: "warning", defaults: { amount: 1000, windowHours: 24 } },
	spend_spike: { type: "spend_spike", kind: "spend.spike", everyMinutes: 15, cadence: "schedule", defaultSeverity: "warning", defaults: { percent: 50, windowHours: 24, minAmount: 10 } },
	guard_blocked: { type: "guard_blocked", kind: "guard.blocked", everyMinutes: 5, cadence: "schedule", defaultSeverity: "warning", defaults: { count: 10, windowHours: 1, action: "either" } },
	collector_silent: { type: "collector_silent", kind: "collector.silent", everyMinutes: 15, cadence: "schedule", defaultSeverity: "warning", defaults: { hours: 24 } },
	first_seen: { type: "first_seen", kind: "inventory.first_seen", everyMinutes: 15, cadence: "schedule", defaultSeverity: "info", defaults: { what: "either", windowHours: 24 } },
	failed_sign_ins: { type: "failed_sign_ins", kind: "auth.failed_sign_ins", everyMinutes: 5, cadence: "schedule", defaultSeverity: "warning", defaults: { count: 10, windowHours: 1 } },
	gateway_denied: { type: "gateway_denied", kind: "gateway.denied", everyMinutes: 5, cadence: "schedule", defaultSeverity: "warning", defaults: { count: 10, windowHours: 1 } },
	evaluation_failures: { type: "evaluation_failures", kind: "evaluation.failures", everyMinutes: 15, cadence: "schedule", defaultSeverity: "warning", defaults: { count: 5, windowHours: 24 } },
	event: { type: "event", kind: null, everyMinutes: 0, cadence: "routing", defaultSeverity: "warning", defaults: { kinds: ["*"], minSeverity: "warning" } },
	span_match: {
		type: "span_match",
		kind: "span.match",
		everyMinutes: 0,
		cadence: "ingest",
		defaultSeverity: "warning",
		defaults: { conditions: [{ field: "cost", op: "gt", values: ["1"] }], groupBy: ["model"] },
	},
	span_health: {
		type: "span_health",
		kind: "span.health",
		everyMinutes: 0,
		cadence: "fast",
		defaultSeverity: "warning",
		defaults: { ...SPAN_HEALTH_DEFAULTS },
	},
	// SHIELD: release tracking. Each regression is raised once per application, release and metric.
	release_regression: {
		type: "release_regression",
		kind: "release.regression",
		everyMinutes: 15,
		cadence: "schedule",
		defaultSeverity: "warning",
		defaults: { percent: 20, minCalls: 200, windowHours: 24, metrics: ["*"], app: "" },
	},
	// SHIELD: forecast rules — the behavior engine's hourly series, every 15 minutes.
	forecast_breach: { type: "forecast_breach", kind: "forecast.breach", everyMinutes: 15, cadence: "schedule", defaultSeverity: "warning", defaults: { ...FORECAST_RULE_DEFAULTS } },
	log_health: {
		type: "log_health",
		kind: "log.health",
		everyMinutes: 0,
		cadence: "fast",
		defaultSeverity: "warning",
		defaults: { ...LOG_HEALTH_DEFAULTS },
	},
	// SHIELD: cost per end customer — month to date, every hour.
	customer_margin: { type: "customer_margin", kind: "spend.customer_margin", everyMinutes: 60, cadence: "schedule", defaultSeverity: "warning", defaults: {} },
	infra_metric: {
		type: "infra_metric",
		kind: "infra.metric",
		everyMinutes: 0,
		cadence: "fast",
		defaultSeverity: "warning",
		defaults: { ...INFRA_METRIC_DEFAULTS },
	},
	// SHIELD: anomaly rules read the behavior engine's findings, which it writes every few minutes.
	behavior_anomaly: { type: "behavior_anomaly", kind: "behavior.anomaly", everyMinutes: 5, cadence: "schedule", defaultSeverity: "warning", defaults: { ...BEHAVIOR_ANOMALY_DEFAULTS } },
	// SHIELD: composite triggers follow their rules' alerts.
	composite: { type: "composite", kind: "rule.composite", everyMinutes: 5, cadence: "schedule", defaultSeverity: "critical", defaults: { ...COMPOSITE_DEFAULTS } },
	// SHIELD: log-based metrics — points are computed every minute; read on the fast cadence.
	log_metric: {
		type: "log_metric",
		kind: "log.metric",
		everyMinutes: 0,
		cadence: "fast",
		defaultSeverity: "warning",
		defaults: { ...LOG_METRIC_RULE_DEFAULTS },
	},
	// SHIELD: SLO burn-rate rules — every 5 minutes, the shortest window that matters for paging.
	slo_burn_rate: { type: "slo_burn_rate", kind: "slo.burn_rate", everyMinutes: 5, cadence: "schedule", defaultSeverity: "critical", defaults: { ...SLO_BURN_RULE_DEFAULTS } },
	// SHIELD: query-threshold rules — every 5 minutes, through the query engine and its limits.
	query_threshold: { type: "query_threshold", kind: "query.threshold", everyMinutes: 5, cadence: "schedule", defaultSeverity: "warning", defaults: { ...QUERY_THRESHOLD_DEFAULTS } },
};

/**
 * SHIELD: span rules, whose cooldown may be as short as a minute. Log rules
 * read telemetry on the same fast cadence, so they share the cooldown and
 * the per-data-source limit (SPAN_RULE_LIMITS.maxRulesPerConfig).
 */
export const SPAN_RULE_TYPES: readonly RuleType[] = ["span_match", "span_health", "log_health", "infra_metric", "log_metric"];
export const isSpanRuleType = (type: unknown) => typeof type === "string" && (SPAN_RULE_TYPES as readonly string[]).includes(type);

const MAX_WINDOW_HOURS = 24 * 30;

type Result<T> = [string | null, T | null];

const numberIn = (value: unknown, min: number, max: number): number | null => {
	const n = typeof value === "string" && value.trim() ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max ? n : null;
};

const intIn = (value: unknown, min: number, max: number): number | null => {
	const n = numberIn(value, min, max);
	return n !== null && Number.isInteger(n) ? n : null;
};

/** A rule's parameters, checked for its type. Missing values take the type's defaults. */
export function parseRuleParams(type: RuleType, raw: unknown): Result<Record<string, unknown>> {
	const m = getMessage();
	const input = { ...RULE_TYPE_DEFINITIONS[type].defaults, ...((raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as object) } as Record<string, unknown>;
	const windowHours = () => intIn(input.windowHours, 1, MAX_WINDOW_HOURS);
	const count = () => intIn(input.count, 1, 1_000_000);
	// SHIELD: cost per app — absent or empty is the whole project; anything else must be a service name.
	const appOf = (): Result<{ app?: string }> => {
		if (input.app === undefined || input.app === null || input.app === "") return [null, {}];
		const app = appNameOf(input.app);
		return app ? [null, { app }] : [m.ALERT_RULE_INVALID_APP, null];
	};

	switch (type) {
		case "spend_over": {
			const amount = numberIn(input.amount, 0.01, 1e9);
			if (amount === null) return [m.ALERT_RULE_INVALID_AMOUNT, null];
			if (windowHours() === null) return [m.ALERT_RULE_INVALID_WINDOW(MAX_WINDOW_HOURS), null];
			const [appErr, app] = appOf();
			if (appErr || !app) return [appErr, null];
			return [null, { amount, windowHours: windowHours(), ...app }];
		}
		case "spend_spike": {
			const percent = numberIn(input.percent, 1, 100_000);
			const minAmount = numberIn(input.minAmount, 0, 1e9);
			if (percent === null) return [m.ALERT_RULE_INVALID_PERCENT, null];
			if (minAmount === null) return [m.ALERT_RULE_INVALID_AMOUNT, null];
			if (windowHours() === null) return [m.ALERT_RULE_INVALID_WINDOW(MAX_WINDOW_HOURS), null];
			const [appErr, app] = appOf();
			if (appErr || !app) return [appErr, null];
			return [null, { percent, windowHours: windowHours(), minAmount, ...app }];
		}
		case "guard_blocked": {
			const action = input.action;
			if (action !== "blocked" && action !== "redacted" && action !== "either") return [m.ALERT_RULE_INVALID_GUARD_ACTION, null];
			if (count() === null) return [m.ALERT_RULE_INVALID_COUNT, null];
			if (windowHours() === null) return [m.ALERT_RULE_INVALID_WINDOW(MAX_WINDOW_HOURS), null];
			return [null, { count: count(), windowHours: windowHours(), action }];
		}
		case "collector_silent": {
			const hours = intIn(input.hours, 1, MAX_WINDOW_HOURS);
			if (hours === null) return [m.ALERT_RULE_INVALID_WINDOW(MAX_WINDOW_HOURS), null];
			return [null, { hours }];
		}
		case "first_seen": {
			const what = input.what;
			if (what !== "tool" && what !== "model" && what !== "either") return [m.ALERT_RULE_INVALID_FIRST_SEEN, null];
			if (windowHours() === null) return [m.ALERT_RULE_INVALID_WINDOW(MAX_WINDOW_HOURS), null];
			return [null, { what, windowHours: windowHours() }];
		}
		case "failed_sign_ins":
		case "gateway_denied":
		case "evaluation_failures": {
			if (count() === null) return [m.ALERT_RULE_INVALID_COUNT, null];
			if (windowHours() === null) return [m.ALERT_RULE_INVALID_WINDOW(MAX_WINDOW_HOURS), null];
			return [null, { count: count(), windowHours: windowHours() }];
		}
		case "span_match": {
			const [conditionsErr, conditions] = parseConditions(input.conditions, process.env, { required: true });
			if (conditionsErr || !conditions) return [conditionsErr, null];
			const [groupErr, groupBy] = parseGroupBy(input.groupBy);
			if (groupErr || !groupBy) return [groupErr, null];
			return [null, { conditions, groupBy }];
		}
		case "span_health":
			return parseSpanHealthParams(input);
		case "release_regression": {
			const percent = numberIn(input.percent, 1, 10_000);
			if (percent === null) return [m.ALERT_RULE_INVALID_PERCENT, null];
			const minCalls = intIn(input.minCalls, 10, 10_000_000);
			if (minCalls === null) return [m.ALERT_RULE_INVALID_MIN_CALLS, null];
			const releaseWindow = intIn(input.windowHours, 1, MAX_COMPARISON_HOURS);
			if (releaseWindow === null) return [m.ALERT_RULE_INVALID_WINDOW(MAX_COMPARISON_HOURS), null];
			const metrics = Array.isArray(input.metrics) ? Array.from(new Set(input.metrics)) : null;
			if (!metrics || !metrics.length || !metrics.every((k) => k === "*" || isReleaseMetric(k))) return [m.ALERT_RULE_INVALID_RELEASE_METRICS, null];
			const app = typeof input.app === "string" ? input.app.trim() : null;
			if (app === null || app.length > 256) return [m.ALERT_RULE_INVALID_RELEASE_APP, null];
			return [null, { percent, minCalls, windowHours: releaseWindow, metrics: metrics.includes("*") ? ["*"] : metrics, app }];
		}
		case "log_health":
			return parseLogHealthParams(input);
		case "forecast_breach":
			return parseForecastRuleParams(input);
		case "customer_margin": {
			if (input.percent === undefined || input.percent === null || input.percent === "") return [null, {}];
			const percent = numberIn(input.percent, 1, 1000);
			if (percent === null) return [m.ALERT_RULE_INVALID_CUSTOMER_SHARE, null];
			return [null, { percent }];
		}
		case "infra_metric":
			return parseInfraMetricParams(input);
		case "behavior_anomaly":
			return parseBehaviorAnomalyParams(input);
		case "composite":
			return parseCompositeParams(input);
		case "log_metric":
			return parseLogMetricRuleParams(input);
		// SHIELD: SLO burn-rate rules.
		case "slo_burn_rate":
			return parseSloBurnRuleParams(input);
		// SHIELD: query-threshold rules.
		case "query_threshold":
			return parseQueryThresholdParams(input);
		case "event": {
			const kinds = Array.isArray(input.kinds) ? Array.from(new Set(input.kinds)) : null;
			if (!kinds || !kinds.length || kinds.length > 50 || !kinds.every((k) => k === "*" || isValidKind(k))) {
				return [m.ALERT_RULE_INVALID_KINDS, null];
			}
			if (!isAlertSeverity(input.minSeverity)) return [m.ALERT_INVALID_SEVERITY, null];
			return [null, { kinds, minSeverity: input.minSeverity }];
		}
	}
}

export type RuleInput = {
	name: string;
	type: RuleType;
	params: Record<string, unknown>;
	severity: AlertSeverity;
	enabled: boolean;
	channelIds: string[];
	cooldownMinutes: number;
	quietHours: QuietHours | null;
	/** SHIELD: hysteresis and flap detection (threshold rules only; event rules keep the defaults). */
	fireAfter: number;
	resolveAfter: number;
	flapThreshold: number | null;
	flapWindowMinutes: number;
	/** SHIELD: the escalation step; null minutes turns it off. */
	escalateAfterMinutes: number | null;
	escalationChannelIds: string[];
	escalationRepeatMinutes: number | null;
};

export const ESCALATION_MIN_MINUTES = 5;
export const ESCALATION_MAX_MINUTES = 7 * 24 * 60;

const CHANNEL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A rule from a request body. On update (`existing` given) anything left out
 * keeps its current value; the type of a rule cannot change.
 */
export function parseRuleInput(body: unknown, existing?: RuleInput): Result<RuleInput> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;

	const name = raw.name === undefined && existing ? existing.name : typeof raw.name === "string" ? raw.name.trim() : "";
	if (!name || name.length > 120) return [m.ALERT_RULE_NAME_REQUIRED, null];

	const type = existing ? existing.type : raw.type;
	if (!isRuleType(type)) return [m.ALERT_RULE_INVALID_TYPE, null];
	if (existing && raw.type !== undefined && raw.type !== existing.type) return [m.ALERT_RULE_TYPE_FIXED, null];

	const [paramsErr, params] = parseRuleParams(type, raw.params === undefined && existing ? existing.params : raw.params);
	if (paramsErr || !params) return [paramsErr, null];

	const severity = raw.severity === undefined ? existing?.severity ?? RULE_TYPE_DEFINITIONS[type].defaultSeverity : raw.severity;
	if (!isAlertSeverity(severity)) return [m.ALERT_INVALID_SEVERITY, null];

	const enabled = raw.enabled === undefined ? existing?.enabled ?? true : raw.enabled;
	if (typeof enabled !== "boolean") return [m.ALERT_RULE_INVALID_ENABLED, null];

	const channelIds = raw.channelIds === undefined ? existing?.channelIds ?? [] : raw.channelIds;
	if (!Array.isArray(channelIds) || channelIds.length > 20 || !channelIds.every((id) => typeof id === "string" && CHANNEL_ID.test(id))) {
		return [m.ALERT_RULE_INVALID_CHANNELS, null];
	}

	// SHIELD: a span rule may repeat as often as once a minute.
	const cooldown = raw.cooldownMinutes === undefined ? existing?.cooldownMinutes ?? 60 : intIn(raw.cooldownMinutes, isSpanRuleType(type) ? 1 : 5, 7 * 24 * 60);
	if (cooldown === null) return [m.ALERT_RULE_INVALID_COOLDOWN, null];

	let quietHours: QuietHours | null = existing?.quietHours ?? null;
	if (raw.quietHours !== undefined) {
		if (raw.quietHours === null) quietHours = null;
		else {
			quietHours = parseQuietHours(raw.quietHours);
			const zone = (raw.quietHours as { timeZone?: unknown })?.timeZone;
			if (!quietHours || (zone !== undefined && quietHours.timeZone !== zone)) return [m.ALERT_RULE_INVALID_QUIET_HOURS, null];
		}
	}

	// SHIELD: hysteresis and flap detection apply to threshold rules only.
	const threshold = type !== "event" && type !== "first_seen" && type !== "span_match" && type !== "release_regression";
	const keep = <T,>(key: keyof RuleInput, fallback: T) => (raw[key] === undefined ? ((existing?.[key] as T | undefined) ?? fallback) : raw[key]);
	const fireAfter = intIn(keep("fireAfter", 1), 1, MAX_STREAK);
	const resolveAfter = intIn(keep("resolveAfter", 1), 1, MAX_STREAK);
	if (fireAfter === null || resolveAfter === null) return [m.ALERT_RULE_INVALID_STREAK(MAX_STREAK), null];
	const rawFlap = keep<number | null>("flapThreshold", null);
	const flapThreshold = rawFlap === null ? null : intIn(rawFlap, 2, MAX_FLAP_THRESHOLD);
	if (rawFlap !== null && flapThreshold === null) return [m.ALERT_RULE_INVALID_FLAP_THRESHOLD(MAX_FLAP_THRESHOLD), null];
	const flapWindowMinutes = intIn(keep("flapWindowMinutes", 60), MIN_FLAP_WINDOW_MINUTES, MAX_FLAP_WINDOW_MINUTES);
	if (flapWindowMinutes === null) return [m.ALERT_RULE_INVALID_FLAP_WINDOW(MIN_FLAP_WINDOW_MINUTES, MAX_FLAP_WINDOW_MINUTES), null];

	const rawAfter = keep<number | null>("escalateAfterMinutes", null);
	const escalateAfterMinutes = rawAfter === null ? null : intIn(rawAfter, ESCALATION_MIN_MINUTES, ESCALATION_MAX_MINUTES);
	const rawRepeat = keep<number | null>("escalationRepeatMinutes", null);
	const escalationRepeatMinutes = rawRepeat === null ? null : intIn(rawRepeat, ESCALATION_MIN_MINUTES, ESCALATION_MAX_MINUTES);
	if ((rawAfter !== null && escalateAfterMinutes === null) || (rawRepeat !== null && escalationRepeatMinutes === null)) {
		return [m.ALERT_RULE_INVALID_ESCALATION_MINUTES(ESCALATION_MIN_MINUTES, ESCALATION_MAX_MINUTES), null];
	}
	const escalationChannelIds = keep<string[]>("escalationChannelIds", []);
	if (
		!Array.isArray(escalationChannelIds) ||
		escalationChannelIds.length > 20 ||
		!escalationChannelIds.every((id) => typeof id === "string" && CHANNEL_ID.test(id)) ||
		(escalateAfterMinutes !== null && !escalationChannelIds.length)
	) {
		return [m.ALERT_RULE_INVALID_ESCALATION_CHANNELS, null];
	}

	return [
		null,
		{
			name,
			type,
			params,
			severity,
			enabled,
			channelIds: Array.from(new Set(channelIds as string[])),
			cooldownMinutes: cooldown,
			quietHours,
			fireAfter: threshold ? fireAfter : 1,
			resolveAfter: threshold ? resolveAfter : 1,
			flapThreshold: threshold ? flapThreshold : null,
			flapWindowMinutes,
			escalateAfterMinutes,
			escalationChannelIds: escalateAfterMinutes === null ? [] : Array.from(new Set(escalationChannelIds as string[])),
			escalationRepeatMinutes: escalateAfterMinutes === null ? null : escalationRepeatMinutes,
		},
	];
}
