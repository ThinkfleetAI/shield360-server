import getMessage from "@/constants/messages";
import { BEHAVIOR_FINDING_KINDS, BEHAVIOR_SIGNALS } from "@/lib/behavior/shared";
import { isAlertSeverity, severityAtLeast, type AlertSeverity } from "@/lib/alerts/kinds";

// SHIELD: anomaly rules and composite triggers.
//
// behavior_anomaly  fires while the behavior engine holds at least `count`
//                   open findings of the rule's environment that match its
//                   kinds (spike, drop, drift, prediction, new pattern),
//                   signals, app and least severity, seen in the last
//                   ANOMALY_RECENT_MINUTES. The engine does the detecting
//                   (seasonal baselines); the rule turns its findings into an
//                   alert with the rule's own channels, hysteresis and actions.
// composite         fires while all (AND) or any (OR) of 2 to 5 other rules
//                   of the same project have an open, firing alert. Children
//                   cannot be composite, so composites never loop.
//
// Both may run auto-actions (auto-actions.ts) when they fire; every action is
// off unless turned on. The parsers are pure (rules/types.ts imports them);
// the readers load the database client when they run.

export const ANOMALY_RECENT_MINUTES = 30;
export const COMPOSITE_MIN_RULES = 2;
export const COMPOSITE_MAX_RULES = 5;
const RULE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const APP = /^[^\u0000-\u001f]{0,256}$/;
const HTTPS = /^https:\/\/[^\s]{1,2000}$/;

export type AutoActions = {
	openIncident: boolean;
	/** An https runbook link shown on the alert and in its notifications. */
	runbookUrl: string | null;
	/** Pull the kill switch of the gateway agent the alert names. */
	containAgent: boolean;
	/** Set by the server: who turned containment on; they must still hold the kill switch's permission when it runs. */
	containByUserId?: string | null;
};

export const NO_AUTO_ACTIONS: AutoActions = { openIncident: false, runbookUrl: null, containAgent: false };

export type BehaviorAnomalyParams = {
	findingKinds: string[];
	signals: string[];
	app: string;
	minSeverity: AlertSeverity;
	count: number;
	autoActions: AutoActions;
};

export type CompositeParams = { op: "and" | "or"; ruleIds: string[]; autoActions: AutoActions };

export const BEHAVIOR_ANOMALY_DEFAULTS = { findingKinds: ["*"], signals: ["*"], app: "", minSeverity: "warning", count: 1, autoActions: NO_AUTO_ACTIONS };
export const COMPOSITE_DEFAULTS = { op: "and", ruleIds: [], autoActions: NO_AUTO_ACTIONS };

type Result<T> = [string | null, T | null];

export function parseAutoActions(raw: unknown): Result<AutoActions> {
	const m = getMessage();
	if (raw === undefined || raw === null) return [null, { ...NO_AUTO_ACTIONS }];
	if (typeof raw !== "object" || Array.isArray(raw)) return [m.ALERT_RULE_INVALID_AUTO_ACTIONS, null];
	const r = raw as Record<string, unknown>;
	const unknownKeys = Object.keys(r).filter((k) => !["openIncident", "runbookUrl", "containAgent", "containByUserId"].includes(k));
	if (unknownKeys.length) return [m.ALERT_RULE_INVALID_AUTO_ACTIONS, null];
	const openIncident = r.openIncident ?? false;
	const containAgent = r.containAgent ?? false;
	if (typeof openIncident !== "boolean" || typeof containAgent !== "boolean") return [m.ALERT_RULE_INVALID_AUTO_ACTIONS, null];
	const url = r.runbookUrl === undefined || r.runbookUrl === null || r.runbookUrl === "" ? null : r.runbookUrl;
	if (url !== null && (typeof url !== "string" || !HTTPS.test(url.trim()))) return [m.ALERT_RULE_INVALID_RUNBOOK, null];
	// containByUserId is never taken from a request: the service sets it (service.ts).
	return [null, { openIncident, runbookUrl: url ? (url as string).trim() : null, containAgent }];
}

const list = (raw: unknown, allowed: readonly string[]): string[] | null => {
	if (!Array.isArray(raw) || !raw.length) return null;
	const values = Array.from(new Set(raw));
	if (values.includes("*")) return ["*"];
	return values.every((v) => typeof v === "string" && allowed.includes(v)) ? (values as string[]) : null;
};

export function parseBehaviorAnomalyParams(input: Record<string, unknown>): Result<Record<string, unknown>> {
	const m = getMessage();
	const findingKinds = list(input.findingKinds, BEHAVIOR_FINDING_KINDS);
	if (!findingKinds) return [m.ALERT_RULE_INVALID_FINDING_KINDS, null];
	const signals = list(input.signals, BEHAVIOR_SIGNALS);
	if (!signals) return [m.ALERT_RULE_INVALID_SIGNALS, null];
	const app = typeof input.app === "string" ? input.app.trim() : null;
	if (app === null || !APP.test(app)) return [m.ALERT_RULE_INVALID_APP, null];
	if (!isAlertSeverity(input.minSeverity)) return [m.ALERT_INVALID_SEVERITY, null];
	const count = typeof input.count === "number" && Number.isInteger(input.count) && input.count >= 1 && input.count <= 1000 ? input.count : null;
	if (count === null) return [m.ALERT_RULE_INVALID_COUNT, null];
	const [actionsErr, autoActions] = parseAutoActions(input.autoActions);
	if (actionsErr || !autoActions) return [actionsErr, null];
	return [null, { findingKinds, signals, app, minSeverity: input.minSeverity, count, autoActions }];
}

export function parseCompositeParams(input: Record<string, unknown>): Result<Record<string, unknown>> {
	const m = getMessage();
	if (input.op !== "and" && input.op !== "or") return [m.ALERT_RULE_INVALID_COMPOSITE_OP, null];
	const ruleIds = Array.isArray(input.ruleIds) ? Array.from(new Set(input.ruleIds)) : null;
	if (
		!ruleIds ||
		ruleIds.length < COMPOSITE_MIN_RULES ||
		ruleIds.length > COMPOSITE_MAX_RULES ||
		!ruleIds.every((id) => typeof id === "string" && RULE_ID.test(id))
	) {
		return [m.ALERT_RULE_INVALID_COMPOSITE_RULES(COMPOSITE_MIN_RULES, COMPOSITE_MAX_RULES), null];
	}
	const [actionsErr, autoActions] = parseAutoActions(input.autoActions);
	if (actionsErr || !autoActions) return [actionsErr, null];
	return [null, { op: input.op, ruleIds, autoActions }];
}

export const autoActionsOf = (params: unknown): AutoActions => {
	const raw = params && typeof params === "object" ? (params as Record<string, unknown>).autoActions : undefined;
	if (!raw || typeof raw !== "object") return { ...NO_AUTO_ACTIONS };
	const r = raw as Record<string, unknown>;
	return {
		openIncident: r.openIncident === true,
		runbookUrl: typeof r.runbookUrl === "string" && HTTPS.test(r.runbookUrl) ? r.runbookUrl : null,
		containAgent: r.containAgent === true,
		containByUserId: typeof r.containByUserId === "string" ? r.containByUserId : null,
	};
};

// ------------------------------------------------------------- readings

export type AnomalyReading = {
	value: number;
	breached: boolean;
	title: string;
	link: string;
	attributes: Record<string, string | number | boolean>;
};

const SEVERITIES: AlertSeverity[] = ["info", "warning", "critical"];

export async function readBehaviorAnomaly(
	rule: { organisationId: string; databaseConfigId: string | null; params: unknown },
	now: Date
): Promise<AnomalyReading> {
	const m = getMessage();
	const { default: prisma } = await import("@/lib/prisma");
	const p = rule.params as BehaviorAnomalyParams;
	const tenant = rule.databaseConfigId || "";
	const where = {
		organisationId: rule.organisationId,
		databaseConfigId: tenant,
		status: "open",
		lastSeenAt: { gte: new Date(now.getTime() - ANOMALY_RECENT_MINUTES * 60_000) },
		severity: { in: SEVERITIES.filter((s) => severityAtLeast(s, p.minSeverity)) },
		...(p.findingKinds.includes("*") ? {} : { kind: { in: p.findingKinds } }),
		...(p.signals.includes("*") ? {} : { signal: { in: p.signals } }),
		...(p.app ? { entity: p.app } : {}),
	};
	const [count, top] = await Promise.all([
		prisma.behaviorFinding.count({ where }),
		prisma.behaviorFinding.findFirst({ where, orderBy: [{ lastSeenAt: "desc" }], select: { id: true, kind: true, signal: true, entity: true, severity: true } }),
	]);
	return {
		value: count,
		breached: count >= p.count,
		title: top ? m.ALERT_TITLE_BEHAVIOR_ANOMALY(count, top.kind, top.signal, top.entity) : "",
		link: top ? `/telemetry/behavior?finding=${encodeURIComponent(top.id)}` : "/telemetry/behavior",
		attributes: {
			findings: count,
			threshold: p.count,
			...(top ? { app: top.entity, signal: top.signal, findingKind: top.kind } : {}),
			...(p.autoActions?.runbookUrl ? { runbook: p.autoActions.runbookUrl } : {}),
		},
	};
}

export async function readComposite(
	rule: { id: string; organisationId: string; projectId: string; params: unknown }
): Promise<AnomalyReading & { childAlertIds: string[] }> {
	const m = getMessage();
	const { default: prisma } = await import("@/lib/prisma");
	const p = rule.params as CompositeParams;
	// Only the project's own rules, never a composite, never itself.
	const children = await prisma.alertRule.findMany({
		where: { id: { in: p.ruleIds.filter((id) => id !== rule.id) }, organisationId: rule.organisationId, projectId: rule.projectId, type: { not: "composite" } },
		select: { id: true, name: true },
	});
	const firing = children.length
		? await prisma.alertEvent.findMany({
				where: { organisationId: rule.organisationId, ruleId: { in: children.map((c) => c.id) }, status: "firing", openKey: { not: null } },
				select: { id: true, ruleId: true, attributes: true },
				orderBy: { lastSeenAt: "desc" },
				take: 50,
			})
		: [];
	const firingRules = new Set(firing.map((f) => f.ruleId));
	const firingCount = children.filter((c) => firingRules.has(c.id)).length;
	// A child that no longer exists counts as not firing, so an AND with a deleted child never fires.
	const breached = p.op === "and" ? children.length === p.ruleIds.length && firingCount === children.length : firingCount > 0;
	const names = children.filter((c) => firingRules.has(c.id)).map((c) => c.name);
	const first = firing[0]?.attributes && typeof firing[0].attributes === "object" ? (firing[0].attributes as Record<string, unknown>) : {};
	const inherited: Record<string, string> = {};
	for (const key of ["app", "service", "signal", "agentId"]) if (typeof first[key] === "string") inherited[key] = (first[key] as string).slice(0, 200);
	return {
		value: firingCount,
		breached,
		title: m.ALERT_TITLE_COMPOSITE(p.op, firingCount, p.ruleIds.length, names.slice(0, 3).join(", ")),
		link: "/alerts/rules",
		attributes: {
			op: p.op,
			firing: firingCount,
			rules: p.ruleIds.length,
			...inherited,
			...(p.autoActions?.runbookUrl ? { runbook: p.autoActions.runbookUrl } : {}),
		},
		childAlertIds: firing.map((f) => f.id),
	};
}
