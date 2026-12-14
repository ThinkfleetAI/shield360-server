// SHIELD: incidents and on-call — types and constants the screens share with
// the server. Nothing here reaches a database, the network or a secret, so it
// is safe in the browser.

export const INCIDENT_STATUSES = ["triggered", "acknowledged", "resolved"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
export const isIncidentStatus = (value: unknown): value is IncidentStatus =>
	typeof value === "string" && (INCIDENT_STATUSES as readonly string[]).includes(value);

export type IncidentStatusFilter = "open" | IncidentStatus | "all";
export const INCIDENT_STATUS_FILTERS: IncidentStatusFilter[] = ["open", "triggered", "acknowledged", "resolved", "all"];

/**
 * What one incident gathers: every alert about a service, of a kind, each
 * alert on its own, or (SHIELD: alert grouping) every alert about a service
 * with the same signature: error type, behavior signal or rule.
 */
export const INCIDENT_GROUP_BY = ["service", "kind", "alert", "signature"] as const;
export type IncidentGroupBy = (typeof INCIDENT_GROUP_BY)[number];

export const ESCALATION_TARGET_TYPES = ["channel", "user", "schedule"] as const;
export type EscalationTargetType = (typeof ESCALATION_TARGET_TYPES)[number];
export type EscalationTarget = { type: EscalationTargetType; id: string };
export type EscalationLevel = { delayMinutes: number; targets: EscalationTarget[] };

export const INCIDENT_LIMITS = {
	maxPoliciesPerProject: 50,
	maxSchedulesPerProject: 50,
	maxLevels: 5,
	maxTargetsPerLevel: 10,
	minDelayMinutes: 1,
	maxDelayMinutes: 24 * 60,
	maxRepeat: 3,
	maxParticipants: 50,
	maxOverridesPerSchedule: 100,
	maxOverrideDays: 90,
	maxNoteLength: 2000,
	maxKinds: 50,
	maxServices: 50,
	minRotationDays: 1,
	maxRotationDays: 28,
	/** SHIELD: alert grouping — an incident gathers alerts while its last one is at most this old. */
	minGroupWindowMinutes: 5,
	maxGroupWindowMinutes: 24 * 60,
} as const;

/** The timeline's entry types. */
export type IncidentEventType =
	| "triggered"
	| "alert_added"
	| "severity_raised"
	| "notified"
	| "escalated"
	| "acknowledged"
	| "resolved"
	| "reopened"
	| "note"
	// SHIELD: alert grouping — the group window passed; later alerts open a new incident.
	| "grouping_closed";

export type IncidentEventView = {
	id: string;
	type: IncidentEventType | string;
	actorType: "user" | "link" | "system" | string;
	actorEmail: string | null;
	message: string | null;
	detail: Record<string, string | number | boolean>;
	createdAt: string;
};

export type IncidentView = {
	id: string;
	title: string;
	service: string;
	severity: "info" | "warning" | "critical";
	status: IncidentStatus;
	policyId: string | null;
	policyName: string | null;
	escalationLevel: number;
	nextEscalationAt: string | null;
	alertCount: number;
	triggeredAt: string;
	lastAlertAt: string;
	acknowledgedAt: string | null;
	acknowledgedByEmail: string | null;
	resolvedAt: string | null;
	resolvedByEmail: string | null;
	autoResolved: boolean;
};

/** SHIELD: incident memory — how an incident was fixed, as the person resolving it said. */
export const FIX_KINDS = ["rollback", "flag_off", "config_change", "scaled", "fix_deployed", "dependency", "false_positive", "other"] as const;
export type FixKind = (typeof FIX_KINDS)[number];
export const isFixKind = (v: unknown): v is FixKind => typeof v === "string" && (FIX_KINDS as readonly string[]).includes(v);
export const RESOLUTION_NOTE_MAX = 1_000;

export type SimilarIncidentView = {
	incidentId: string;
	title: string;
	service: string;
	fixKind: FixKind;
	/** Only when the organization keeps free text. */
	note: string | null;
	resolvedAt: string;
	durationMinutes: number;
	matched: ("service" | "kind" | "signal" | "signature")[];
};

export type IncidentDetailView = IncidentView & {
	timeline: IncidentEventView[];
	alerts: { id: string; kind: string; severity: string; status: string; title: string; firedAt: string; resolvedAt: string | null; link: string | null }[];
	/** SHIELD: incident memory — how this incident was fixed, once resolved with a fix. */
	resolution: { fixKind: FixKind; note: string | null } | null;
	/** SHIELD: incident memory — similar past incidents of the project and how they were fixed. */
	similar: SimilarIncidentView[];
};

export type EscalationPolicyView = {
	id: string;
	name: string;
	enabled: boolean;
	kinds: string[];
	minSeverity: "info" | "warning" | "critical";
	services: string[];
	groupBy: IncidentGroupBy;
	/** SHIELD: alert grouping — minutes after an incident's last alert that a new one still joins it; null: until it resolves. */
	groupWindowMinutes: number | null;
	autoResolve: boolean;
	levels: EscalationLevel[];
	repeat: number;
	createdAt: string;
	updatedAt: string;
};

export type OnCallOverrideView = { id: string; userId: string; email: string | null; startsAt: string; endsAt: string };

export type OnCallScheduleView = {
	id: string;
	name: string;
	timeZone: string;
	rotationStart: string;
	rotationDays: number;
	participants: string[];
	overrides: OnCallOverrideView[];
	/** Who is on call now, and until when. */
	onCall: { userId: string; email: string | null; until: string | null; override: boolean } | null;
	createdAt: string;
	updatedAt: string;
};

export type OnCallMeta = {
	canManage: boolean;
	members: { id: string; name: string | null; email: string }[];
	channels: { id: string; name: string; type: string }[];
	schedules: { id: string; name: string }[];
	kinds: { kind: string; description: string }[];
};
