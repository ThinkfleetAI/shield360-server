// SHIELD: findings (nonconformities) and corrective actions — the shapes.
//
// ISO/IEC 42001 clause 10.2: for each nonconformity, react to it, find and
// record its cause, act on it, review whether the action worked, and keep
// documented information of all of it. A finding is one nonconformity in one
// environment (database config); its status moves through those steps
// (workflow.ts), and each move is kept with who made it and when.
//
// Kept free of server imports so the screens can use it too.

export const FINDING_SOURCES = ["control_gap", "attestation_overdue", "internal_audit", "management_review", "manual", "external_audit", "security_case"] as const;
export type FindingSource = (typeof FINDING_SOURCES)[number];
/** SHIELD: security cases — sources only the server sets (a case escalated to a finding), never a request or the raise form. */
export const SERVER_ONLY_SOURCES: readonly FindingSource[] = ["security_case"];
/** The sources a suggestion raises; at most one live finding covers each control from them. */
export const SUGGESTED_SOURCES: readonly FindingSource[] = ["control_gap", "attestation_overdue"];

export const FINDING_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_STATUSES = [
	"open",
	"contained",
	"root_cause_recorded",
	"action_planned",
	"action_done",
	"effectiveness_verified",
	"closed",
	"accepted",
] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

/** Statuses a finding is finished in: nothing is due, and it no longer covers its controls for suggestions. */
export const DONE_STATUSES: readonly FindingStatus[] = ["closed"];
/** Statuses whose due date is the corrective action's: past it, the finding is overdue. */
export const DUE_STATUSES: readonly FindingStatus[] = ["open", "contained", "root_cause_recorded", "action_planned"];

export const FINDING_ACTIONS = [
	"contain",
	"record_root_cause",
	"plan_action",
	"complete_action",
	"verify_effectiveness",
	"close",
	"accept",
	"reopen",
] as const;
export type FindingAction = (typeof FINDING_ACTIONS)[number];
/** What an event records: one of the actions, or the finding's creation or a change to its details. */
export type FindingEventAction = FindingAction | "create" | "update";

export const EFFECTIVENESS_BASES = ["history", "manual"] as const;
export type EffectivenessBasis = (typeof EFFECTIVENESS_BASES)[number];

export const FINDING_LIMITS = {
	title: 160,
	description: 1000,
	owner: 200,
	containment: 1000,
	rootCause: 1000,
	actionPlan: 1000,
	effectivenessReason: 1000,
	acceptanceJustification: 1000,
	acceptanceApprover: 200,
	controls: 20,
	/** Default and bounds of the effectiveness review period, in days after the action is done. */
	reviewDaysDefault: 30,
	reviewDaysMin: 7,
	reviewDaysMax: 365,
	/** How far ahead a due date may be. */
	dueMaxDays: 3 * 366,
	/** A manual effectiveness judgement needs at least this much reason. */
	reasonMinLength: 10,
	/** Rows one list returns. */
	list: 2000,
} as const;

/** The editable details: what can change while a finding is not closed. */
export const DETAIL_FIELDS = ["title", "description", "severity", "owner", "dueDate", "framework", "controlIds", "riskId"] as const;
export type DetailField = (typeof DETAIL_FIELDS)[number];

export type FindingEvent = {
	id: string;
	action: FindingEventAction;
	fromStatus: FindingStatus | null;
	toStatus: FindingStatus;
	changed: string[];
	basis: EffectivenessBasis | null;
	actorUserId: string | null;
	at: string;
};

export type FindingView = {
	id: string;
	source: FindingSource;
	framework: string;
	controlIds: string[];
	riskId: string | null;
	title: string;
	description: string;
	severity: FindingSeverity;
	owner: string;
	/** yyyy-mm-dd. */
	dueDate: string;
	status: FindingStatus;
	containment: string;
	rootCause: string;
	actionPlan: string;
	actionDoneAt: string | null;
	effectivenessReviewAt: string | null;
	effectivenessBasis: EffectivenessBasis | null;
	effectivenessReason: string;
	acceptanceJustification: string;
	acceptanceApprover: string;
	suggestionKey: string | null;
	/** SHIELD: the internal audit or management review it was raised from (source internal_audit or management_review). */
	sourceRecordId: string | null;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
	closedAt: string | null;
	/** Past its due date with the corrective action not yet done. */
	overdue: boolean;
	/** The action is done and its effectiveness review date has passed. */
	reviewDue: boolean;
};

export type FindingsSummary = {
	total: number;
	/** Not closed and not accepted. */
	open: number;
	overdue: number;
	reviewDue: number;
	accepted: number;
	closed: number;
	bySeverity: Record<FindingSeverity, number>;
};

/** One linked control over the effectiveness review period, from the daily history. */
export type ControlEffectiveness = {
	controlId: string;
	days: number;
	met: number;
	gap: number;
	notRecorded: number;
	other: number;
};

/** Whether the action can be judged effective from the history, and why not. */
export type EffectivenessCheck = {
	/** The days judged: the day after the action was done to the day before the review date. */
	from: string | null;
	to: string | null;
	reviewAt: string | null;
	/** The review date has passed. */
	due: boolean;
	/** Every linked control was met on every day of the period. */
	met: boolean;
	/** Why history cannot settle it: no_controls | not_done | not_due | not_met. Null when it can. */
	blocked: "no_controls" | "not_done" | "not_due" | "not_met" | null;
	controls: ControlEffectiveness[];
};

export type FindingDetail = FindingView & {
	events: FindingEvent[];
	/** Only while the action is done and its effectiveness is not yet judged. */
	effectiveness: EffectivenessCheck | null;
};

/** A nonconformity the platform noticed, offered to be raised as a finding. Never created on its own. */
export type FindingSuggestion = {
	/** Stable while the condition holds: "control_gap:iso_42001:A.6.2.7". */
	key: string;
	source: "control_gap" | "attestation_overdue";
	framework: string;
	controlId: string;
	controlTitle: string;
	/** The first day of the current gap (yyyy-mm-dd), or when the attested review fell due. */
	since: string;
	/** Check ids behind the gap (history reason codes); empty for an overdue attestation. */
	reasons: string[];
	/** What the raise form starts with. Built from control ids and titles only. */
	prefill: { title: string; description: string; severity: FindingSeverity; source: FindingSource; framework: string; controlIds: string[]; dueDate: string; suggestionKey: string };
};

const has = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
export const isFindingStatus = (value: unknown): value is FindingStatus => has(FINDING_STATUSES, value);
export const isFindingSeverity = (value: unknown): value is FindingSeverity => has(FINDING_SEVERITIES, value);
export const isFindingSource = (value: unknown): value is FindingSource => has(FINDING_SOURCES, value);
export const isFindingAction = (value: unknown): value is FindingAction => has(FINDING_ACTIONS, value);

/** Finding ids are cuids; anything else is refused before a query is made. */
const ID = /^[a-z0-9]{20,40}$/;
export const isFindingId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

/** The route of a finding's page. */
export const findingHref = (id: string) => `/compliance/findings?finding=${encodeURIComponent(id)}`;
