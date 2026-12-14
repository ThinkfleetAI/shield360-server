import getMessage from "@/constants/messages";
import { isAlertSeverity, isValidKind, severityAtLeast, type AlertSeverity } from "@/lib/alerts/kinds";
import {
	ESCALATION_TARGET_TYPES,
	INCIDENT_GROUP_BY,
	INCIDENT_LIMITS,
	type EscalationLevel,
	type EscalationTarget,
	type IncidentGroupBy,
} from "@/lib/incidents/shared";

// SHIELD: escalation policies — which alerts open incidents, how they group,
// and who is paged in turn. Pure.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SERVICE = /^[^\u0000-\u001f]{1,200}$/;

export type PolicyInput = {
	name: string;
	enabled: boolean;
	kinds: string[];
	minSeverity: AlertSeverity;
	services: string[];
	groupBy: IncidentGroupBy;
	groupWindowMinutes: number | null;
	autoResolve: boolean;
	levels: EscalationLevel[];
	repeat: number;
};

type Result<T> = [string | null, T | null];

export function parseLevels(raw: unknown): Result<EscalationLevel[]> {
	const m = getMessage();
	const invalid = m.INCIDENT_POLICY_INVALID_LEVELS(INCIDENT_LIMITS.maxLevels, INCIDENT_LIMITS.maxTargetsPerLevel);
	if (!Array.isArray(raw) || !raw.length || raw.length > INCIDENT_LIMITS.maxLevels) return [invalid, null];
	const levels: EscalationLevel[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return [invalid, null];
		const { delayMinutes, targets } = item as Record<string, unknown>;
		if (
			typeof delayMinutes !== "number" ||
			!Number.isInteger(delayMinutes) ||
			delayMinutes < INCIDENT_LIMITS.minDelayMinutes ||
			delayMinutes > INCIDENT_LIMITS.maxDelayMinutes
		) {
			return [m.INCIDENT_POLICY_INVALID_DELAY(INCIDENT_LIMITS.minDelayMinutes, INCIDENT_LIMITS.maxDelayMinutes), null];
		}
		if (!Array.isArray(targets) || !targets.length || targets.length > INCIDENT_LIMITS.maxTargetsPerLevel) return [invalid, null];
		const seen = new Set<string>();
		const clean: EscalationTarget[] = [];
		for (const t of targets) {
			const { type, id } = (t || {}) as Record<string, unknown>;
			if (!(ESCALATION_TARGET_TYPES as readonly unknown[]).includes(type) || typeof id !== "string" || !ID.test(id)) return [invalid, null];
			const key = `${type}:${id}`;
			if (seen.has(key)) continue;
			seen.add(key);
			clean.push({ type: type as EscalationTarget["type"], id });
		}
		levels.push({ delayMinutes, targets: clean });
	}
	return [null, levels];
}

/** A policy from a request body; on update, anything left out keeps its value. */
export function parsePolicyInput(body: unknown, existing?: PolicyInput): Result<PolicyInput> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	const keep = <K extends keyof PolicyInput>(key: K, fallback: PolicyInput[K]): unknown => (raw[key] === undefined ? existing?.[key] ?? fallback : raw[key]);

	const rawName = keep("name", "");
	const name = typeof rawName === "string" ? rawName.trim() : "";
	if (!name || name.length > 120) return [m.INCIDENT_POLICY_NAME_REQUIRED, null];

	const enabled = keep("enabled", true);
	if (typeof enabled !== "boolean") return [m.ALERT_RULE_INVALID_ENABLED, null];

	const kinds = keep("kinds", ["*"]);
	if (
		!Array.isArray(kinds) ||
		!kinds.length ||
		kinds.length > INCIDENT_LIMITS.maxKinds ||
		!kinds.every((k) => k === "*" || isValidKind(k))
	) {
		return [m.ALERT_RULE_INVALID_KINDS, null];
	}

	const minSeverity = keep("minSeverity", "critical");
	if (!isAlertSeverity(minSeverity)) return [m.ALERT_INVALID_SEVERITY, null];

	const services = keep("services", []);
	if (
		!Array.isArray(services) ||
		services.length > INCIDENT_LIMITS.maxServices ||
		!services.every((s) => typeof s === "string" && SERVICE.test(s.trim()))
	) {
		return [m.INCIDENT_POLICY_INVALID_SERVICES(INCIDENT_LIMITS.maxServices), null];
	}

	const groupBy = keep("groupBy", "service");
	if (!(INCIDENT_GROUP_BY as readonly unknown[]).includes(groupBy)) return [m.INCIDENT_POLICY_INVALID_GROUP_BY, null];

	// SHIELD: alert grouping — null keeps gathering until the incident resolves.
	const groupWindowMinutes = keep("groupWindowMinutes", null);
	if (
		groupWindowMinutes !== null &&
		(typeof groupWindowMinutes !== "number" ||
			!Number.isInteger(groupWindowMinutes) ||
			groupWindowMinutes < INCIDENT_LIMITS.minGroupWindowMinutes ||
			groupWindowMinutes > INCIDENT_LIMITS.maxGroupWindowMinutes)
	) {
		return [m.INCIDENT_POLICY_INVALID_GROUP_WINDOW(INCIDENT_LIMITS.minGroupWindowMinutes, INCIDENT_LIMITS.maxGroupWindowMinutes), null];
	}

	const autoResolve = keep("autoResolve", true);
	if (typeof autoResolve !== "boolean") return [m.ALERT_INVALID_BODY, null];

	const [levelsErr, levels] = parseLevels(keep("levels", []));
	if (levelsErr || !levels) return [levelsErr, null];

	const repeat = keep("repeat", 0);
	if (typeof repeat !== "number" || !Number.isInteger(repeat) || repeat < 0 || repeat > INCIDENT_LIMITS.maxRepeat) {
		return [m.INCIDENT_POLICY_INVALID_REPEAT(INCIDENT_LIMITS.maxRepeat), null];
	}

	return [
		null,
		{
			name,
			enabled,
			kinds: Array.from(new Set(kinds as string[])),
			minSeverity,
			services: Array.from(new Set((services as string[]).map((s) => s.trim()))),
			groupBy: groupBy as IncidentGroupBy,
			groupWindowMinutes: groupWindowMinutes as number | null,
			autoResolve,
			levels,
			repeat,
		},
	];
}

// ------------------------------------------------------------- matching

export type AlertForIncident = {
	id: string;
	kind: string;
	severity: string;
	dedupeKey: string;
	attributes: unknown;
	/** SHIELD: alert grouping — the rule that raised it, for its signature. */
	ruleId?: string | null;
};

const SERVICE_ATTRIBUTES = ["service", "service.name", "app", "application", "monitor"];

/** The app or service an alert is about, from its attributes; "" when it names none. */
export function serviceOf(alert: Pick<AlertForIncident, "attributes">): string {
	const attrs = alert.attributes && typeof alert.attributes === "object" && !Array.isArray(alert.attributes) ? (alert.attributes as Record<string, unknown>) : {};
	for (const key of SERVICE_ATTRIBUTES) {
		const value = attrs[key];
		if (typeof value === "string" && value.trim()) return value.trim().slice(0, 200);
	}
	return "";
}

export type PolicyLike = { id: string; enabled: boolean; kinds: string[]; minSeverity: string; services: string[]; groupBy: string };

/** Whether an alert opens (or joins) an incident under this policy. */
export function policyMatches(policy: PolicyLike, alert: AlertForIncident): boolean {
	if (!policy.enabled || !isAlertSeverity(alert.severity)) return false;
	if (!policy.kinds.includes("*") && !policy.kinds.includes(alert.kind)) return false;
	const floor = isAlertSeverity(policy.minSeverity) ? policy.minSeverity : "critical";
	if (!severityAtLeast(alert.severity, floor)) return false;
	if (policy.services.length) {
		const service = serviceOf(alert);
		if (!policy.services.some((s) => s.toLowerCase() === service.toLowerCase())) return false;
	}
	return true;
}

/** What groups the alert into an open incident under this policy. */
export function groupKeyOf(policy: PolicyLike, alert: AlertForIncident): string {
	const service = serviceOf(alert);
	switch (policy.groupBy) {
		case "kind":
			return `p:${policy.id}:k:${alert.kind}`.slice(0, 256);
		case "alert":
			return `p:${policy.id}:a:${alert.dedupeKey}`.slice(0, 256);
		case "signature":
			// SHIELD: alert grouping — the same service and the same thing going wrong.
			return `p:${policy.id}:g:${service.toLowerCase()}:${signatureOf(alert)}`.slice(0, 256);
		default:
			// An alert naming no service groups by its kind instead.
			return service ? `p:${policy.id}:s:${service.toLowerCase()}`.slice(0, 256) : `p:${policy.id}:k:${alert.kind}`.slice(0, 256);
	}
}

/**
 * SHIELD: alert grouping — what an alert says went wrong, for grouping by
 * signature: an error group's type, a behavior finding's kind and signal, a
 * signal, its rule, or else its kind.
 */
export function signatureOf(alert: AlertForIncident): string {
	const attrs = alert.attributes && typeof alert.attributes === "object" && !Array.isArray(alert.attributes) ? (alert.attributes as Record<string, unknown>) : {};
	const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().toLowerCase().slice(0, 120) : null);
	const signal = s(attrs.signal);
	return (
		s(attrs.fingerprint) ??
		s(attrs.exception) ??
		s(attrs.exception_type) ??
		(s(attrs.findingKind) && signal ? `${s(attrs.findingKind)}:${signal}` : null) ??
		signal ??
		(alert.ruleId ? `rule:${alert.ruleId}` : null) ??
		`kind:${alert.kind}`
	);
}

/** Whether an open incident still gathers alerts: its last alert is within the policy's group window. */
export function withinGroupWindow(lastAlertAt: Date, groupWindowMinutes: number | null | undefined, now: Date): boolean {
	if (!groupWindowMinutes) return true;
	return now.getTime() - lastAlertAt.getTime() <= groupWindowMinutes * 60_000;
}

/** The first matching policy, in the order given (oldest first). */
export function choosePolicy<P extends PolicyLike>(policies: P[], alert: AlertForIncident): P | null {
	return policies.find((p) => policyMatches(p, alert)) ?? null;
}

/** The level paged after `level` (on loop `loop`), or null when the policy has nothing more to page. */
export function stepAfter(levels: EscalationLevel[], level: number, loop: number, repeat: number): { level: number; loop: number } | null {
	if (!levels[level]) return null;
	if (level + 1 < levels.length) return { level: level + 1, loop };
	if (loop < repeat) return { level: 0, loop: loop + 1 };
	return null;
}

/**
 * When the step after `level` is due: `level`'s delay after `from` (when it
 * was paged), or null when nothing comes after it.
 */
export function escalationDueAt(levels: EscalationLevel[], level: number, loop: number, repeat: number, from: Date): Date | null {
	if (!stepAfter(levels, level, loop, repeat)) return null;
	return new Date(from.getTime() + levels[level].delayMinutes * 60_000);
}

export function readLevels(value: unknown): EscalationLevel[] {
	const [, levels] = parseLevels(value);
	return levels ?? [];
}
