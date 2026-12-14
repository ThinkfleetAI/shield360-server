import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { isAlertSeverity, type AlertSeverity } from "@/lib/alerts/kinds";
import { queueNotification, raiseAlert, resolveAlert, type Route } from "@/lib/alerts/store";
import { RULE_TYPE_DEFINITIONS, isRuleType, type RuleParams, type RuleType } from "@/lib/alerts/rules/types";
import type { MetricSources } from "@/lib/alerts/rules/metrics";
import { consoleLog } from "@/utils/log";
// SHIELD: hysteresis (fire after N, resolve after M readings) and flap detection.
import { hysteresisConfig, hysteresisState, stepHysteresis } from "@/lib/alerts/rules/hysteresis";
// SHIELD: windowed span-health rules.
import { breaches, type HealthRow, type SpanHealthParams } from "@/lib/alerts/span-rules/health";
import { SPAN_RULE_LIMITS } from "@/lib/alerts/span-rules/fields";
// SHIELD: application logs — windowed log rules share the health path.
import { formatLogHealthValue, type LogHealthParams } from "@/lib/alerts/log-rules/health";
// SHIELD: infrastructure — metric threshold rules share the health path.
import { formatInfraValue, infraGroupFields, type InfraMetricParams } from "@/lib/alerts/infra-rules/metric";
// SHIELD: log-based metrics.
import type { LogMetricRuleParams } from "@/lib/alerts/log-rules/metric";
import { createHash } from "crypto";
// SHIELD: release tracking.
import { formatReleaseValue } from "@/lib/platform/releases/format";
import { LOGS_PATH } from "@/lib/platform/logs/links";

// The rule evaluator: run by the alerts job every few minutes.
//
// Each enabled metric rule whose turn has come is read once. A rule is claimed
// by moving its lastEvaluatedAt from the value this run read to now, so two
// runs that overlap — two workers, or a retried job — never both evaluate it.
//
// A threshold rule has at most one open alert, keyed "rule:<id>":
//
//   breached, nothing open   raise it and notify (unless the rule notified
//                            within its cooldown, which stops a flapping
//                            metric from paging every few minutes)
//   breached, already open   count the reading on it; notify again once the
//                            cooldown has passed
//   clear, alert open        resolve it, and tell the channels that were told
//                            it fired
//
// SHIELD: with hysteresis (rules/hysteresis.ts) "breached" and "clear" mean
// that many readings in a row; until then the rule is "pending" (breaching,
// not yet fired) or stays firing. A flapping rule's alerts are raised and
// resolved without notifying. A rise in the rule's severity notifies at once.
//
// The first-seen rule instead raises one alert per new tool or model. Its
// first run only learns what is already in use, so turning it on does not
// report every existing tool as new.

export type RuleRow = NonNullable<Awaited<ReturnType<typeof prisma.alertRule.findFirst>>>;

export type Reading = {
	value: number;
	breached: boolean;
	title: string;
	body?: string;
	link: string;
	attributes: Record<string, string | number | boolean>;
	/** first_seen only: the tools and models seen for the first time, as "tool:<name>" / "model:<name>". */
	firstSeen?: string[];
	/** What the rule remembers for next time. */
	state?: Record<string, unknown>;
};

const HOUR = 3_600_000;
const MAX_SEEN = 5_000;
const MAX_FIRST_SEEN_PER_RUN = 20;
/** A rule is due this long before its interval is up, so a job that runs a little early does not skip it. */
const DUE_SLACK_MS = 60_000;

/** SHIELD: one reading of a span-health rule. */
async function readSpanHealth(sources: MetricSources, tenant: string, p: SpanHealthParams, now: Date): Promise<HealthRow[]> {
	if (!sources.spanHealth) throw new Error("Span health is not available.");
	return sources.spanHealth(tenant, p, now);
}

const roundValue = (n: number) => Math.round(n * 10_000) / 10_000;

/** SHIELD: a span-health value in its metric's unit. */
export function formatHealthValue(metric: SpanHealthParams["metric"], n: number): string {
	switch (metric) {
		case "error_rate":
			return `${(n * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
		case "p95_latency_ms":
		case "avg_latency_ms":
			return `${Math.round(n).toLocaleString("en-US")} ms`;
		case "cost":
			return money(n);
		default:
			return Math.round(n).toLocaleString("en-US");
	}
}

/** SHIELD: one reading of a log-health rule. */
async function readLogHealth(sources: MetricSources, tenant: string, p: LogHealthParams, now: Date): Promise<HealthRow[]> {
	if (!sources.logHealth) throw new Error("Log health is not available.");
	return sources.logHealth(tenant, p, now);
}

function logHealthTitle(p: LogHealthParams, value: number, group: Record<string, string>): string {
	const m = getMessage();
	const groupText = Object.entries(group)
		.map(([k, v]) => `${k}=${v || "—"}`)
		.join(", ");
	return m.ALERT_TITLE_LOG_HEALTH(
		m.LOG_HEALTH_METRIC_LABELS[p.metric] || p.metric,
		formatLogHealthValue(p.metric, value),
		m.ALERTS_CONDITION_OP_LABELS[p.operator] || p.operator,
		formatLogHealthValue(p.metric, p.threshold),
		p.windowSec,
		groupText
	);
}

/** SHIELD: the windowed health rules (spans and logs): how each is read, titled and linked. */
type HealthKind = {
	read: (sources: MetricSources, tenant: string, now: Date) => Promise<HealthRow[]>;
	title: (value: number, group: Record<string, string>) => string;
	params: Pick<SpanHealthParams, "groupBy" | "operator" | "threshold" | "windowSec"> & { metric: string };
	link: string;
};

function healthKindOf(rule: Pick<RuleRow, "type" | "params">): HealthKind | null {
	if (rule.type === "span_health") {
		const p = rule.params as SpanHealthParams;
		return { read: (s, t, n) => readSpanHealth(s, t, p, n), title: (v, g) => spanHealthTitle(p, v, g), params: p, link: "/telemetry" };
	}
	if (rule.type === "log_health") {
		const p = rule.params as LogHealthParams;
		return { read: (s, t, n) => readLogHealth(s, t, p, n), title: (v, g) => logHealthTitle(p, v, g), params: p, link: LOGS_PATH };
	}
	// SHIELD: log-based metrics. Grouped by the metric's own groups (its labels).
	if (rule.type === "log_metric") {
		const p = rule.params as LogMetricRuleParams;
		return {
			read: (s, t, n) => {
				if (!s.logMetric) throw new Error("Log metrics are not available.");
				return s.logMetric(t, p, n);
			},
			title: (v, g) => logMetricTitle(p, v, g),
			// Every group of the metric reads separately; an ungrouped metric is one row.
			params: { ...p, metric: p.metricId, groupBy: ["*"] },
			link: LOGS_PATH,
		};
	}
	// SHIELD: infrastructure. Grouped by host (or container) and its service, so alerts group into the app's incidents.
	if (rule.type === "infra_metric") {
		const p = rule.params as InfraMetricParams;
		return {
			read: (s, t, n) => {
				if (!s.infraMetric) throw new Error("Infrastructure metrics are not available.");
				return s.infraMetric(t, p, n);
			},
			title: (v, g) => infraMetricTitle(p, v, g),
			params: { ...p, groupBy: infraGroupFields(p) },
			link: "/telemetry/infrastructure",
		};
	}
	return null;
}

/** SHIELD: log-based metrics — "Sum of checkout.errors 42 (> 10) over the last 5 minutes for service=pay". */
function logMetricTitle(p: LogMetricRuleParams, value: number, group: Record<string, string>): string {
	const m = getMessage();
	const groupText = Object.entries(group)
		.map(([k, v]) => `${k}=${v || "—"}`)
		.join(", ");
	const n = (x: number) => roundValue(x).toLocaleString("en-US");
	return m.ALERT_TITLE_LOG_METRIC(m.LOG_METRIC_WINDOW_AGGREGATE_LABELS[p.aggregate] || p.aggregate, n(value), m.ALERTS_CONDITION_OP_LABELS[p.operator] || p.operator, n(p.threshold), p.windowSec, groupText);
}

/** SHIELD: infrastructure — "CPU 93% > 90% for 300s (host=web-1, service=checkout)". */
function infraMetricTitle(p: InfraMetricParams, value: number, group: Record<string, string>): string {
	const m = getMessage();
	const groupText = Object.entries(group)
		.filter(([, v]) => v)
		.map(([k, v]) => `${k}=${v}`)
		.join(", ");
	return m.ALERT_TITLE_INFRA_METRIC(
		m.INFRA_METRIC_LABELS[p.metric] || p.metric,
		formatInfraValue(p.metric, value),
		m.ALERTS_CONDITION_OP_LABELS[p.operator] || p.operator,
		formatInfraValue(p.metric, p.threshold),
		p.windowSec,
		groupText
	);
}

function spanHealthTitle(p: SpanHealthParams, value: number, group: Record<string, string>): string {
	const m = getMessage();
	const groupText = Object.entries(group)
		.map(([k, v]) => `${k}=${v || "—"}`)
		.join(", ");
	return m.ALERT_TITLE_SPAN_HEALTH(
		m.SPAN_HEALTH_METRIC_LABELS[p.metric] || p.metric,
		formatHealthValue(p.metric, value),
		m.ALERTS_CONDITION_OP_LABELS[p.operator] || p.operator,
		formatHealthValue(p.metric, p.threshold),
		p.windowSec,
		groupText
	);
}

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const windowOf = (hours: number, now: Date) => ({ start: new Date(now.getTime() - hours * HOUR), end: now });

/** SHIELD: cost per app — the spend a rule reads: one app's estimated cost, or the project's spend. */
function spendReader(sources: MetricSources, tenant: string, app: string | undefined) {
	if (!app) return (window: { start: Date; end: Date }) => sources.spend(tenant, window);
	return (window: { start: Date; end: Date }) => {
		if (!sources.appSpend) throw new Error("App spend is not available.");
		return sources.appSpend(tenant, window, app);
	};
}

const appCostLink = "/costs?tab=apps";

/** Reads a rule's number and says whether it crosses the threshold. Pure apart from `sources`. */
export async function readRule(
	rule: Pick<RuleRow, "type" | "params" | "organisationId" | "databaseConfigId" | "state"> & Partial<Pick<RuleRow, "id" | "projectId">>,
	sources: MetricSources,
	now: Date
): Promise<Reading> {
	const m = getMessage();
	// SHIELD: anomaly rules and composite triggers read Postgres, not a metric source.
	if (rule.type === "behavior_anomaly") {
		const { readBehaviorAnomaly } = await import("@/lib/alerts/rules/anomaly");
		return readBehaviorAnomaly(rule, now);
	}
	if (rule.type === "composite") {
		const { readComposite } = await import("@/lib/alerts/rules/anomaly");
		return readComposite(rule as typeof rule & { id: string; projectId: string });
	}
	// SHIELD: forecast rules read the behavior engine's series.
	if (rule.type === "forecast_breach") {
		const { readForecastRule } = await import("@/lib/alerts/rules/forecast-rule");
		return readForecastRule(rule, now);
	}
	// SHIELD: query-threshold rules read the query engine, as the person who made them.
	if (rule.type === "query_threshold") {
		const { readQueryThresholdRule } = await import("@/lib/alerts/rules/query-threshold");
		return readQueryThresholdRule(rule as typeof rule & { name?: string; createdByUserId?: string | null }, now);
	}
	// SHIELD: SLO burn-rate rules read their SLO.
	if (rule.type === "slo_burn_rate") {
		const { readSloBurnRule } = await import("@/lib/alerts/rules/slo-burn-rule");
		return readSloBurnRule(rule, now);
	}
	const type = rule.type as Exclude<RuleType, "event" | "span_match" | "span_health" | "log_health" | "release_regression" | "infra_metric" | "behavior_anomaly" | "composite" | "forecast_breach" | "log_metric" | "slo_burn_rate" | "query_threshold">;
	// SHIELD: an ungrouped span- or log-health rule is one number, like any threshold rule.
	const health = healthKindOf(rule);
	if (health) {
		const p = health.params;
		const rows = await health.read(sources, rule.databaseConfigId || "", now);
		const row = rows[0];
		const value = row ? row.value : 0;
		return {
			value,
			breached: !!row && breaches(p, value),
			title: health.title(value, {}),
			link: health.link,
			attributes: { metric: p.metric, value: roundValue(value), threshold: p.threshold, windowSec: p.windowSec, samples: row?.samples ?? 0 },
		};
	}
	const tenant = rule.databaseConfigId || "";
	switch (type) {
		case "spend_over": {
			const p = rule.params as RuleParams["spend_over"];
			const spent = await spendReader(sources, tenant, p.app)(windowOf(p.windowHours, now));
			return {
				value: spent,
				breached: spent > p.amount,
				title: p.app
					? m.ALERT_TITLE_APP_SPEND_OVER(p.app, money(spent), money(p.amount), p.windowHours)
					: m.ALERT_TITLE_SPEND_OVER(money(spent), money(p.amount), p.windowHours),
				link: p.app ? appCostLink : "/costs",
				attributes: { spent: Math.round(spent * 100) / 100, threshold: p.amount, windowHours: p.windowHours, ...(p.app ? { app: p.app, basis: "estimate" } : {}) },
			};
		}
		case "spend_spike": {
			const p = rule.params as RuleParams["spend_spike"];
			const current = windowOf(p.windowHours, now);
			const previous = { start: new Date(current.start.getTime() - p.windowHours * HOUR), end: current.start };
			const readSpend = spendReader(sources, tenant, p.app);
			const [now_, before] = await Promise.all([readSpend(current), readSpend(previous)]);
			const increase = before > 0 ? ((now_ - before) / before) * 100 : now_ > 0 ? Infinity : 0;
			const breached = now_ >= p.minAmount && increase >= p.percent;
			return {
				value: Number.isFinite(increase) ? Math.round(increase) : 100_000,
				breached,
				title: p.app
					? Number.isFinite(increase)
						? m.ALERT_TITLE_APP_SPEND_SPIKE(p.app, Math.round(increase), money(now_), money(before), p.windowHours)
						: m.ALERT_TITLE_APP_SPEND_FROM_NOTHING(p.app, money(now_), p.windowHours)
					: Number.isFinite(increase)
						? m.ALERT_TITLE_SPEND_SPIKE(Math.round(increase), money(now_), money(before), p.windowHours)
						: m.ALERT_TITLE_SPEND_FROM_NOTHING(money(now_), p.windowHours),
				link: p.app ? appCostLink : "/costs",
				attributes: {
					spent: Math.round(now_ * 100) / 100,
					previous: Math.round(before * 100) / 100,
					windowHours: p.windowHours,
					...(p.app ? { app: p.app, basis: "estimate" } : {}),
				},
			};
		}
		case "guard_blocked": {
			const p = rule.params as RuleParams["guard_blocked"];
			const { blocked, redacted } = await sources.guardEvents(tenant, windowOf(p.windowHours, now));
			const value = p.action === "blocked" ? blocked : p.action === "redacted" ? redacted : blocked + redacted;
			return {
				value,
				breached: value >= p.count,
				title: m.ALERT_TITLE_GUARD(value, p.action, p.windowHours),
				link: "/compliance/data-protection",
				attributes: { blocked, redacted, threshold: p.count, windowHours: p.windowHours },
			};
		}
		case "collector_silent": {
			const p = rule.params as RuleParams["collector_silent"];
			const silent = await sources.silentCollectors(tenant, new Date(now.getTime() - p.hours * HOUR));
			return {
				value: silent,
				breached: silent > 0,
				title: m.ALERT_TITLE_COLLECTOR_SILENT(silent, p.hours),
				link: "/visibility/computers",
				attributes: { computers: silent, hours: p.hours },
			};
		}
		case "first_seen": {
			const p = rule.params as RuleParams["first_seen"];
			const { tools, models } = await sources.inventory(tenant, windowOf(p.windowHours, now));
			const current = [
				...(p.what !== "model" ? tools.map((t) => `tool:${t}`) : []),
				...(p.what !== "tool" ? models.map((x) => `model:${x}`) : []),
			];
			const state = (rule.state || {}) as { seen?: unknown; baselined?: unknown };
			const seen = Array.isArray(state.seen) ? (state.seen as string[]) : [];
			if (!state.baselined) {
				return {
					value: 0,
					breached: false,
					title: "",
					link: "/costs",
					attributes: {},
					firstSeen: [],
					state: { baselined: true, seen: Array.from(new Set(current)).slice(-MAX_SEEN) },
				};
			}
			const known = new Set(seen);
			const fresh = Array.from(new Set(current.filter((key) => !known.has(key))));
			return {
				value: fresh.length,
				breached: fresh.length > 0,
				title: "",
				link: "/costs",
				attributes: {},
				firstSeen: fresh.slice(0, MAX_FIRST_SEEN_PER_RUN),
				// Everything new is remembered, including any past this run's cap,
				// so a burst of new tools is reported once rather than every run.
				state: { baselined: true, seen: [...seen, ...fresh].slice(-MAX_SEEN) },
			};
		}
		case "failed_sign_ins": {
			const p = rule.params as RuleParams["failed_sign_ins"];
			const failed = await sources.failedSignIns(rule.organisationId, windowOf(p.windowHours, now));
			return {
				value: failed,
				breached: failed >= p.count,
				title: m.ALERT_TITLE_FAILED_SIGN_INS(failed, p.windowHours),
				link: "/compliance/audit-log",
				attributes: { failed, threshold: p.count, windowHours: p.windowHours },
			};
		}
		case "gateway_denied": {
			const p = rule.params as RuleParams["gateway_denied"];
			const denied = await sources.gatewayDenied(tenant, windowOf(p.windowHours, now));
			return {
				value: denied,
				breached: denied >= p.count,
				title: m.ALERT_TITLE_GATEWAY_DENIED(denied, p.windowHours),
				link: "/agent-access?tab=activity",
				attributes: { denied, threshold: p.count, windowHours: p.windowHours },
			};
		}
		// SHIELD: cost per end customer.
		case "customer_margin": {
			const p = rule.params as RuleParams["customer_margin"];
			if (!sources.customersOverShare) throw new Error("Customer margin is not available.");
			const { threshold, over } = await sources.customersOverShare(tenant, now, p.percent === undefined ? undefined : p.percent / 100);
			const top = over[0];
			return {
				value: over.length,
				breached: over.length > 0,
				title: top ? m.ALERT_TITLE_CUSTOMER_MARGIN(over.length, top.name || top.customer, Math.round(top.costShare * 100), Math.round(threshold * 100)) : "",
				link: "/costs?tab=customers",
				attributes: {
					customers: over.length,
					threshold: Math.round(threshold * 10_000) / 100,
					basis: "estimate",
					// The customers by id (as stored, never an end user), largest share first.
					over: over.slice(0, 10).map((o) => `${o.customer}:${Math.round(o.costShare * 100)}%`).join(", "),
				},
			};
		}
		case "evaluation_failures": {
			const p = rule.params as RuleParams["evaluation_failures"];
			const failed = await sources.evaluationFailures(tenant, windowOf(p.windowHours, now));
			return {
				value: failed,
				breached: failed >= p.count,
				title: m.ALERT_TITLE_EVALUATION_FAILURES(failed, p.windowHours),
				link: "/evaluations",
				attributes: { failed, threshold: p.count, windowHours: p.windowHours },
			};
		}
	}
}

export type RuleOutcome = "fired" | "renotified" | "firing" | "pending" | "resolved" | "clear" | "first_seen" | "error" | "skipped";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 300);

const severityOf = (value: string): AlertSeverity => (isAlertSeverity(value) ? value : "warning");

/** Whether the rule may notify now, given when it last did. */
export function cooledDown(rule: Pick<RuleRow, "lastNotifiedAt" | "cooldownMinutes">, now: Date): boolean {
	return !rule.lastNotifiedAt || now.getTime() - rule.lastNotifiedAt.getTime() >= rule.cooldownMinutes * 60_000;
}

/** Whether the rule reads from a config that belongs to its own project. */
async function configBelongs(rule: RuleRow): Promise<boolean> {
	if (rule.type === "failed_sign_ins") return true; // read from the organisation's audit log
	if (!rule.databaseConfigId) return false;
	const config = await prisma.databaseConfig.findUnique({ where: { id: rule.databaseConfigId }, select: { projectId: true } });
	return !!config && config.projectId === rule.projectId;
}

/** Evaluates one claimed rule. Never throws: a failure is recorded on the rule. */
export async function evaluateRule(rule: RuleRow, sources: MetricSources, now: Date): Promise<RuleOutcome> {
	const route: Route = { ruleId: rule.id, channelIds: rule.channelIds, quietHours: rule.quietHours, projectId: rule.projectId };
	const kind = isRuleType(rule.type) ? RULE_TYPE_DEFINITIONS[rule.type].kind : null;
	if (!kind) return "skipped";
	try {
		if (!(await configBelongs(rule))) {
			await prisma.alertRule.update({ where: { id: rule.id }, data: { lastError: getMessage().ALERT_RULE_CONFIG_MISMATCH } });
			return "error";
		}
		// SHIELD: a grouped span- or log-health rule holds one alert per breaching group.
		const health = healthKindOf(rule);
		if (health && (health.params?.groupBy || []).length) {
			return await evaluateGroupedHealth(rule, health, sources, now, route, kind);
		}
		// SHIELD: release tracking — one alert per application, release and metric.
		if (rule.type === "release_regression") {
			return await evaluateReleaseRegression(rule, sources, now, route, kind);
		}
		const reading = await readRule(rule, sources, now);
		const base = {
			organisationId: rule.organisationId,
			projectId: rule.projectId,
			databaseConfigId: rule.databaseConfigId,
			ruleId: rule.id,
			kind,
			severity: severityOf(rule.severity),
			occurredAt: now,
		};

		if (rule.type === "first_seen") {
			let notified = false;
			const m = getMessage();
			for (const key of reading.firstSeen || []) {
				const [what, ...rest] = key.split(":");
				const name = rest.join(":");
				const { alert, created } = await raiseAlert({
					...base,
					title: what === "model" ? m.ALERT_TITLE_FIRST_SEEN_MODEL(name) : m.ALERT_TITLE_FIRST_SEEN_TOOL(name),
					link: reading.link,
					dedupeKey: `rule:${rule.id}:${key}`.slice(0, 256),
					attributes: { [what === "model" ? "model" : "tool"]: name.slice(0, 256) },
					value: 1,
					windowMinutes: 24 * 60,
				});
				if (created && (await queueNotification(alert, [route], "fire", now))) notified = true;
			}
			await prisma.alertRule.update({
				where: { id: rule.id },
				data: {
					lastValue: reading.value,
					lastError: null,
					state: (reading.state || {}) as object,
					...(notified ? { lastNotifiedAt: now } : {}),
				},
			});
			return reading.firstSeen?.length ? "first_seen" : "clear";
		}

		const dedupeKey = `rule:${rule.id}`;
		const open = await prisma.alertEvent.findUnique({
			where: { organisationId_openKey: { organisationId: rule.organisationId, openKey: dedupeKey } },
		});
		let outcome: RuleOutcome = "clear";
		let notifiedAt: Date | undefined;
		// SHIELD: hysteresis and flap detection decide what this reading means.
		const step = stepHysteresis(hysteresisConfig(rule), hysteresisState(rule), reading.breached, !!open, now);
		const flapRoute: Route = { ...route, flapping: step.state.flapping };
		let alertId: string | null = open?.id ?? null;
		let alertFlapping = !!open?.flapping;

		if (reading.breached && !step.firing) {
			outcome = "pending";
		} else if (reading.breached) {
			const { alert, created, escalated } = await raiseAlert({
				...base,
				title: reading.title,
				body: reading.body,
				link: reading.link,
				dedupeKey,
				attributes: reading.attributes,
				value: reading.value,
				windowMinutes: null,
			});
			outcome = created ? "fired" : "firing";
			alertId = alert.id;
			// SHIELD: auto-actions run once, when the alert first fires.
			if (created && (rule.type === "behavior_anomaly" || rule.type === "composite")) {
				const { autoActionsOf } = await import("@/lib/alerts/rules/anomaly");
				const actions = autoActionsOf(rule.params);
				if (actions.openIncident || actions.containAgent) {
					const { runAutoActions } = await import("@/lib/alerts/rules/auto-actions");
					await runAutoActions(rule, actions, alert, now);
				}
			}
			alertFlapping = !!alert.flapping;
			if ((escalated || cooledDown(rule, now)) && (await queueNotification(alert, [flapRoute], "fire", now))) {
				notifiedAt = now;
				if (!created) outcome = "renotified";
			}
		} else if (open && step.firing) {
			// SHIELD: clear, but not for long enough to resolve.
			outcome = "firing";
		} else if (open) {
			const resolved = await resolveAlert(open.id, now);
			outcome = "resolved";
			// Only channels that were told it fired are told it is over — SHIELD:
			// including the escalation channels, when it was escalated.
			const escalation: Route[] = open.escalatedAt && rule.escalationChannelIds?.length ? [{ ...route, channelIds: rule.escalationChannelIds }] : [];
			if (resolved && open.notifications > 0) await queueNotification(resolved, [route, ...escalation], "resolve", now);
		}
		// SHIELD: the open alert shows whether its rule is flapping.
		if (alertId && alertFlapping !== step.state.flapping && outcome !== "resolved") {
			await prisma.alertEvent.update({ where: { id: alertId }, data: { flapping: step.state.flapping } });
		}

		await prisma.alertRule.update({
			where: { id: rule.id },
			data: {
				lastValue: Number.isFinite(reading.value) ? reading.value : null,
				lastError: null,
				...(notifiedAt ? { lastNotifiedAt: notifiedAt } : {}),
				...step.state,
			},
		});
		return outcome;
	} catch (err) {
		consoleLog(`Alert rule ${rule.id} could not be evaluated: ${errorText(err)}`);
		await prisma.alertRule
			.update({ where: { id: rule.id }, data: { lastError: getMessage().ALERT_RULE_READ_FAILED } })
			.catch(() => undefined);
		return "error";
	}
}

/**
 * SHIELD: a span-health rule with group-by. Each breaching group (at most
 * SPAN_RULE_LIMITS.maxGroupsPerReading per reading) holds its own alert,
 * keyed "rule:<id>:g:<hash of the group>"; a group no longer breaching (or
 * no longer with enough samples) is resolved, and channels that were told it
 * fired are told it is over. New groups are always notified; a group still
 * firing is notified again once the rule's cooldown has passed. Grouped rules
 * act on each reading: hysteresis and flap detection apply to ungrouped ones.
 */
async function evaluateGroupedHealth(rule: RuleRow, health: HealthKind, sources: MetricSources, now: Date, route: Route, kind: string): Promise<RuleOutcome> {
	const p = health.params;
	const rows = await health.read(sources, rule.databaseConfigId || "", now);
	const breaching = rows.filter((row) => breaches(p, row.value)).slice(0, SPAN_RULE_LIMITS.maxGroupsPerReading);
	const prefix = `rule:${rule.id}:g:`;
	// SHIELD: log-based metrics group by the metric's own labels ("*"): the group is keyed by all of them.
	const groupValues = (group: Record<string, string>) => (p.groupBy[0] === "*" ? Object.entries(group).sort(([x], [y]) => x.localeCompare(y)) : p.groupBy.map((f) => group[f] ?? ""));
	const keyOf = (group: Record<string, string>) =>
		`${prefix}${createHash("sha256").update(JSON.stringify(groupValues(group))).digest("hex").slice(0, 24)}`;

	const open = (
		await prisma.alertEvent.findMany({ where: { organisationId: rule.organisationId, ruleId: rule.id, status: "firing", openKey: { not: null } } })
	).filter((a) => a.openKey?.startsWith(prefix));
	const openByKey = new Map(open.map((a) => [a.openKey!, a]));

	let outcome: RuleOutcome = "clear";
	let notified = false;
	const renotify = cooledDown(rule, now);
	const still = new Set<string>();
	for (const row of breaching) {
		const dedupeKey = keyOf(row.group);
		still.add(dedupeKey);
		const { alert, created, escalated } = await raiseAlert({
			organisationId: rule.organisationId,
			projectId: rule.projectId,
			databaseConfigId: rule.databaseConfigId,
			ruleId: rule.id,
			kind,
			severity: severityOf(rule.severity),
			title: health.title(row.value, row.group),
			link: health.link,
			dedupeKey,
			attributes: { ...row.group, metric: p.metric, value: roundValue(row.value), threshold: p.threshold, windowSec: p.windowSec, samples: row.samples },
			value: row.value,
			occurredAt: now,
			windowMinutes: null,
		});
		if (created) outcome = "fired";
		else if (outcome === "clear") outcome = "firing";
		if ((created || escalated || renotify) && (await queueNotification(alert, [route], "fire", now))) {
			notified = true;
			if (!created && outcome !== "fired") outcome = "renotified";
		}
	}
	for (const [key, alert] of Array.from(openByKey.entries())) {
		if (still.has(key)) continue;
		const resolved = await resolveAlert(alert.id, now);
		if (outcome === "clear") outcome = "resolved";
		if (resolved && alert.notifications > 0) await queueNotification(resolved, [route], "resolve", now);
	}
	const top = breaching[0]?.value ?? rows[0]?.value ?? 0;
	await prisma.alertRule.update({
		where: { id: rule.id },
		data: { lastValue: Number.isFinite(top) ? top : null, lastError: null, ...(notified ? { lastNotifiedAt: now } : {}) },
	});
	return outcome;
}

/** SHIELD: how many application, release and metric keys a rule remembers. */
const MAX_REPORTED = 2_000;

/**
 * SHIELD: release tracking. Each regression found (lib/platform/releases/
 * regressions.ts) is raised once per application, release and metric, keyed
 * "rule:<id>:r:<hash>", and remembered in the rule's state so a regression
 * that persists is never raised again for the same release; a later release
 * is a new key. The alert stays open until someone resolves it. Like
 * first_seen, a new finding always notifies.
 */
async function evaluateReleaseRegression(rule: RuleRow, sources: MetricSources, now: Date, route: Route, kind: string): Promise<RuleOutcome> {
	if (!sources.releaseRegressions) throw new Error("Release tracking is not available.");
	const p = rule.params as RuleParams["release_regression"];
	const found = await sources.releaseRegressions(rule.databaseConfigId || "", p, now);
	const state = (rule.state || {}) as { reported?: unknown };
	const reported = Array.isArray(state.reported) ? (state.reported as string[]) : [];
	const known = new Set(reported);
	const m = getMessage();
	const fresh: string[] = [];
	let notified = false;
	for (const r of found) {
		const key = createHash("sha256").update(JSON.stringify([r.app, r.release, r.metric])).digest("hex").slice(0, 24);
		if (known.has(key)) continue;
		known.add(key);
		fresh.push(key);
		const percent = r.percent === null ? null : Math.round(r.percent);
		const { alert, created } = await raiseAlert({
			organisationId: rule.organisationId,
			projectId: rule.projectId,
			databaseConfigId: rule.databaseConfigId,
			ruleId: rule.id,
			kind,
			severity: severityOf(rule.severity),
			title: m.ALERT_TITLE_RELEASE_REGRESSION(
				r.app,
				r.release,
				m.RELEASES_METRIC_LABELS[r.metric] || r.metric,
				formatReleaseValue(r.metric, r.previous),
				formatReleaseValue(r.metric, r.current),
				r.previousRelease
			),
			link: `/releases?app=${encodeURIComponent(r.app)}&release=${encodeURIComponent(r.release)}`,
			dedupeKey: `rule:${rule.id}:r:${key}`,
			attributes: {
				app: r.app.slice(0, 256),
				release: r.release.slice(0, 256),
				previousRelease: r.previousRelease.slice(0, 256),
				metric: r.metric,
				previous: roundValue(r.previous),
				current: roundValue(r.current),
				...(percent === null ? {} : { percent }),
				threshold: p.percent,
				calls: r.calls,
				previousCalls: r.previousCalls,
			},
			value: roundValue(r.current),
			occurredAt: now,
			windowMinutes: 24 * 60,
		});
		if (created && (await queueNotification(alert, [route], "fire", now))) notified = true;
	}
	await prisma.alertRule.update({
		where: { id: rule.id },
		data: {
			lastValue: found.length,
			lastError: null,
			state: { reported: [...reported, ...fresh].slice(-MAX_REPORTED) } as object,
			...(notified ? { lastNotifiedAt: now } : {}),
		},
	});
	return fresh.length ? "fired" : "clear";
}

export type EvaluationSummary = { considered: number; evaluated: number; outcomes: Partial<Record<RuleOutcome, number>> };

// SHIELD: only the rules this job reads; span rules are checked as spans arrive.
const METRIC_TYPES = Object.values(RULE_TYPE_DEFINITIONS)
	.filter((d) => d.kind && d.cadence === "schedule")
	.map((d) => d.type);

/** Whether a rule's turn has come. */
export function isDue(rule: Pick<RuleRow, "type" | "lastEvaluatedAt">, now: Date): boolean {
	if (!isRuleType(rule.type) || !RULE_TYPE_DEFINITIONS[rule.type].kind) return false;
	if (RULE_TYPE_DEFINITIONS[rule.type].cadence !== "schedule") return false;
	if (!rule.lastEvaluatedAt) return true;
	const every = RULE_TYPE_DEFINITIONS[rule.type].everyMinutes * 60_000;
	return now.getTime() - rule.lastEvaluatedAt.getTime() >= every - DUE_SLACK_MS;
}

/**
 * Claims a rule for this run: moves lastEvaluatedAt from what this run read
 * to now. Only one of two overlapping runs can make that move.
 */
export async function claimRule(rule: Pick<RuleRow, "id" | "lastEvaluatedAt">, now: Date): Promise<boolean> {
	const { count } = await prisma.alertRule.updateMany({
		where: { id: rule.id, enabled: true, lastEvaluatedAt: rule.lastEvaluatedAt },
		data: { lastEvaluatedAt: now },
	});
	return count === 1;
}

export async function runRuleEvaluation(
	sources: MetricSources,
	{ now = new Date(), limit = 200 }: { now?: Date; limit?: number } = {}
): Promise<EvaluationSummary> {
	const rules = await prisma.alertRule.findMany({
		where: { enabled: true, type: { in: METRIC_TYPES } },
		orderBy: [{ lastEvaluatedAt: { sort: "asc", nulls: "first" } }],
		take: limit,
	});
	const summary: EvaluationSummary = { considered: rules.length, evaluated: 0, outcomes: {} };
	for (const rule of rules) {
		if (!isDue(rule, now)) continue;
		if (!(await claimRule(rule, now))) continue;
		summary.evaluated += 1;
		const outcome = await evaluateRule(rule, sources, now);
		summary.outcomes[outcome] = (summary.outcomes[outcome] || 0) + 1;
	}
	return summary;
}
