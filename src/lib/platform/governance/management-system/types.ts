// SHIELD: internal audits (ISO/IEC 42001 clause 9.2) and management reviews
// (clause 9.3) — the shapes.
//
// An internal audit is one planned audit of a framework's controls in one
// environment (database config): its scope, criteria, planned date and lead
// auditor, and a conclusion per control once it runs. A nonconformity it finds
// can raise a finding (findings/), which records the audit it came from.
//
// A management review covers a period: who met and when, an input pack the
// platform generates from its own records for that period (input-pack.ts),
// what the reviewers say has changed, and the decisions and actions it takes.
// Signed off, it is kept as it was, input pack included, except for the
// status of its actions.
//
// Shield360 records the programme; the organisation runs it. Nothing here is
// a certification. Kept free of server imports so the screens can use it too.

export const AUDIT_STATUSES = ["planned", "in_progress", "reported"] as const;
export type AuditStatus = (typeof AUDIT_STATUSES)[number];

/** The steps that move an audit on. */
export const AUDIT_STEPS = ["start", "report"] as const;
export type AuditStep = (typeof AUDIT_STEPS)[number];

export const CONCLUSIONS = ["conforms", "minor_nc", "major_nc", "observation", "not_audited"] as const;
export type Conclusion = (typeof CONCLUSIONS)[number];
/** Conclusions that are nonconformities: each can raise a finding. */
export const NONCONFORMITIES: readonly Conclusion[] = ["minor_nc", "major_nc"];
/** Conclusions that count as the control having been audited. */
export const AUDITED: readonly Conclusion[] = ["conforms", "minor_nc", "major_nc", "observation"];

export const REVIEW_STATUSES = ["draft", "held", "signed_off"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const REVIEW_STEPS = ["hold", "sign_off"] as const;
export type ReviewStep = (typeof REVIEW_STEPS)[number];

export const ACTION_CATEGORIES = ["improvement", "aims_change", "resources", "other"] as const;
export type ActionCategory = (typeof ACTION_CATEGORIES)[number];

export const ACTION_STATUSES = ["open", "in_progress", "done", "cancelled"] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];
/** Statuses an action is finished in: nothing is due. */
export const ACTION_DONE: readonly ActionStatus[] = ["done", "cancelled"];

export const MS_LIMITS = {
	title: 160,
	scope: 1000,
	criteria: 1000,
	leadAuditorName: 200,
	overrideReason: 1000,
	/** An independence override needs at least this much reason. */
	overrideReasonMin: 10,
	summary: 4000,
	note: 500,
	/** Controls one audit may list (an empty list means all of the framework's). */
	controls: 500,
	/** Conclusions one request may record. */
	conclusionsPerRequest: 500,
	/** Each free-text section a management review's reviewers fill in. */
	reviewText: 4000,
	attendees: 50,
	externalAttendees: 20,
	externalName: 120,
	actionDescription: 500,
	actionOwner: 200,
	actionsPerReview: 100,
	/** The longest period one review covers: the control history's longest range. */
	periodMaxDays: 366,
	/** How far a planned audit or meeting date may be from today, either way. */
	dateRangeDays: 3 * 366,
	intervalMinMonths: 1,
	intervalMaxMonths: 36,
	intervalDefaultMonths: 12,
	/** Rows one list returns. */
	list: 1000,
} as const;

export type ConclusionCounts = Record<Conclusion, number>;

export type ConclusionView = {
	controlId: string;
	conclusion: Conclusion;
	note: string;
	/** The finding raised from it, when it was a nonconformity. */
	findingId: string | null;
	updatedAt: string;
};

export type InternalAuditView = {
	id: string;
	title: string;
	framework: string;
	/** As stored: empty means every control of the framework. */
	controlIds: string[];
	scope: string;
	criteria: string;
	/** yyyy-mm-dd. */
	plannedDate: string;
	leadAuditorUserId: string | null;
	leadAuditorName: string;
	/** What the lead auditor owned in scope when the audit was last saved: "control:A.6.2.7", "finding:<id>". */
	independenceConflicts: string[];
	independenceOverrideReason: string;
	status: AuditStatus;
	summary: string;
	startedAt: string | null;
	startedByUserId: string | null;
	reportedAt: string | null;
	reportedByUserId: string | null;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
	/** Still planned after its planned day ended. */
	overdue: boolean;
	/** Controls in scope. */
	controlsInScope: number;
	conclusionCounts: ConclusionCounts;
};

export type InternalAuditDetail = InternalAuditView & {
	/** Every control in scope, with its title; concluded or not. */
	controls: { controlId: string; title: string }[];
	conclusions: ConclusionView[];
};

/** The audit programme: audits per year and when each control was last audited. */
export type AuditProgramme = {
	framework: string;
	frequencyMonths: number;
	years: { year: number; planned: number; reported: number }[];
	/** notApplicable: excluded in the Statement of Applicability, so never due. */
	controls: { controlId: string; title: string; lastAudited: string | null; lastConclusion: Conclusion | null; due: boolean; notApplicable?: boolean }[];
	/** Controls not audited within the frequency. */
	due: number;
};

export type ReviewActionView = {
	id: string;
	category: ActionCategory;
	description: string;
	owner: string;
	/** yyyy-mm-dd. */
	dueDate: string;
	status: ActionStatus;
	findingId: string | null;
	completedAt: string | null;
	overdue: boolean;
	createdAt: string;
	updatedAt: string;
};

export type ActionCounts = { total: number; open: number; done: number; cancelled: number; overdue: number };

export type ManagementReviewView = {
	id: string;
	title: string;
	periodFrom: string;
	periodTo: string;
	meetingDate: string;
	attendeeUserIds: string[];
	externalAttendees: string[];
	status: ReviewStatus;
	issuesChanges: string;
	interestedParties: string;
	improvementOpportunities: string;
	heldAt: string | null;
	heldByUserId: string | null;
	signedOffAt: string | null;
	signedOffByUserId: string | null;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
	actionCounts: ActionCounts;
};

export type ManagementSystemSettingsView = {
	reviewIntervalMonths: number;
	auditFrequencyMonths: number;
	/** The last review held or signed off: its meeting date. */
	lastReviewDate: string | null;
	/** When the next review falls due; null until a review is held or the settings are saved. */
	nextReviewDue: string | null;
	reviewOverdue: boolean;
};

const has = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
export const isAuditStatus = (v: unknown): v is AuditStatus => has(AUDIT_STATUSES, v);
export const isConclusion = (v: unknown): v is Conclusion => has(CONCLUSIONS, v);
export const isReviewStatus = (v: unknown): v is ReviewStatus => has(REVIEW_STATUSES, v);
export const isActionCategory = (v: unknown): v is ActionCategory => has(ACTION_CATEGORIES, v);
export const isActionStatus = (v: unknown): v is ActionStatus => has(ACTION_STATUSES, v);

/** Record ids are cuids; anything else is refused before a query is made. */
const ID = /^[a-z0-9]{20,40}$/;
export const isRecordId = (value: unknown): value is string => typeof value === "string" && ID.test(value);
/** User ids (uuids, or cuids in older rows). */
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isUserId = (value: unknown): value is string => typeof value === "string" && USER_ID.test(value);

export const emptyConclusionCounts = (): ConclusionCounts => Object.fromEntries(CONCLUSIONS.map((c) => [c, 0])) as ConclusionCounts;

/** The route of an audit's page, and of a review's. */
export const auditHref = (id: string) => `/compliance/internal-audits?audit=${encodeURIComponent(id)}`;
export const reviewHref = (id: string) => `/compliance/management-review?review=${encodeURIComponent(id)}`;

// ---------------------------------------------------------------- days

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Midnight UTC of a yyyy-mm-dd day, or null when it is not a real day. */
export function dayOf(value: unknown): Date | null {
	if (typeof value !== "string" || !DAY.test(value)) return null;
	const date = new Date(`${value}T00:00:00.000Z`);
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}
export const dayKey = (date: Date) => date.toISOString().slice(0, 10);
export const startOfUtcDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);
/** Days from `from` to `to`, both included. */
export const daysBetween = (from: Date, to: Date) => Math.round((startOfUtcDay(to).getTime() - startOfUtcDay(from).getTime()) / DAY_MS) + 1;

/** `months` calendar months after a UTC day; the 31st of a shorter month becomes its last day. */
export function addMonths(date: Date, months: number): Date {
	const y = date.getUTCFullYear();
	const m = date.getUTCMonth() + months;
	const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
	return new Date(Date.UTC(y, m, Math.min(date.getUTCDate(), last)));
}

/** Whether a UTC day (yyyy-mm-dd or a date) has ended at `now`. */
export const dayEnded = (day: Date | string, now: Date) => {
	const start = typeof day === "string" ? Date.parse(`${day}T00:00:00.000Z`) : startOfUtcDay(day).getTime();
	return now.getTime() >= start + DAY_MS;
};
