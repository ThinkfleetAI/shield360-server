// SHIELD: model testing and oversight — the shapes.
//
// What the NAIC AI Risk Evaluation Supplement asks of each high-risk AI
// model (Exhibit C): its testing and validation (10), proxy analysis (10a),
// the last test with its results and corrective actions (11), the compliance
// review (13) and regulatory actions taken over it (14); and, of the AIS
// program, how consumer complaints from AI systems are tracked (Exhibit B
// 3j). Every record belongs to one environment (database config) and one AI
// inventory asset, by its key.
//
// Kept free of server imports so the screens can use it too.

import type { DiscriminationRecord } from "./discrimination";
import type { DriftLevel } from "./drift";

// ---------------------------------------------------------------- registers

/** The registers, as their URL segment. */
export const REGISTERS = ["validations", "monitoring", "material-changes", "compliance-reviews", "regulatory-actions", "complaints"] as const;
export type Register = (typeof REGISTERS)[number];
export const isRegister = (value: unknown): value is Register => typeof value === "string" && (REGISTERS as readonly string[]).includes(value);

// ---------------------------------------------------------------- validations

/** Why the test was run (Exhibit C 10: before deployment, ongoing, after material changes; and periodic revalidation). */
export const VALIDATION_KINDS = ["pre_deployment", "ongoing_monitoring", "material_change", "periodic"] as const;
export type ValidationKind = (typeof VALIDATION_KINDS)[number];

/** The NAIC's "Validation Method": the source of the reference data used for validation. */
export const VALIDATION_METHODS = ["internal", "external", "both"] as const;
export type ValidationMethod = (typeof VALIDATION_METHODS)[number];

/** What the test covered: Exhibit C 10's list, with proxy analysis (10a). */
export const VALIDATION_SCOPES = ["accuracy", "model_drift", "performance_degradation", "unfair_trade_practices", "unfair_discrimination", "proxy_analysis", "other"] as const;
export type ValidationScope = (typeof VALIDATION_SCOPES)[number];

/** What was decided when the results were evaluated (Exhibit C 10: changes to the model, data, methodology or controls). */
export const VALIDATION_DECISIONS = ["no_action", "change_model", "change_data", "change_controls", "retire"] as const;
export type ValidationDecision = (typeof VALIDATION_DECISIONS)[number];

export const VALIDATION_STATUSES = ["draft", "in_review", "signed_off"] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

export const VALIDATION_ACTIONS = ["submit", "return", "sign_off"] as const;
export type ValidationAction = (typeof VALIDATION_ACTIONS)[number];

export type Attachment = { name: string; location: string };

/** Exhibit C 10a: the variables examined for proxy relationships, how, what was found and what was done. */
export type ProxyAnalysis = { variables: string[]; method: string; findings: string; action: string };

export type ValidationFields = {
	validatedOn: string;
	kind: ValidationKind;
	method: ValidationMethod;
	performedBy: string;
	independent: boolean;
	scope: ValidationScope[];
	scopeOther: string;
	methodology: string;
	results: string;
	materialDifferences: boolean;
	materialDifferencesNotes: string;
	decision: ValidationDecision | null;
	decisionNotes: string;
	findingIds: string[];
	attachments: Attachment[];
	discrimination: DiscriminationRecord | null;
	proxy: ProxyAnalysis | null;
};

export type ValidationView = ValidationFields & {
	id: string;
	assetKey: string;
	assetName: string;
	status: ValidationStatus;
	createdByUserId: string | null;
	submittedByUserId: string | null;
	submittedAt: string | null;
	signedOffByUserId: string | null;
	signedOffAt: string | null;
	signOffNotes: string;
	createdAt: string;
	updatedAt: string;
};

// ---------------------------------------------------------------- monitoring

export const MONITORING_METRICS = ["psi"] as const;
export type MonitoringMetric = (typeof MONITORING_METRICS)[number];

export type DriftBin = { label: string; expected: number; actual: number; contribution: number };

export type MonitoringView = {
	id: string;
	assetKey: string;
	assetName: string;
	measuredOn: string;
	metric: MonitoringMetric;
	variable: string;
	value: number;
	warnAt: number;
	actAt: number;
	level: DriftLevel;
	baselineLabel: string;
	currentLabel: string;
	bins: DriftBin[];
	notes: string;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
};

// ---------------------------------------------------------------- material changes

/** A material change to the model, the data or the use (Exhibit C 10). */
export const CHANGE_KINDS = ["model", "data", "use"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export type MaterialChangeView = {
	id: string;
	assetKey: string;
	assetName: string;
	changedOn: string;
	kinds: ChangeKind[];
	description: string;
	revalidateBy: string;
	resolvedByValidationId: string | null;
	resolvedAt: string | null;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
};

// ---------------------------------------------------------------- compliance reviews

/** Exhibit C 13: the laws the review considered. */
export const REVIEW_LAWS = ["unfair_trade_practices", "unfair_claims_settlement", "unfair_discrimination", "other"] as const;
export type ReviewLaw = (typeof REVIEW_LAWS)[number];

export const REVIEW_CONCLUSIONS = ["no_issues", "issues_remediated", "issues_open", "inconclusive"] as const;
export type ReviewConclusion = (typeof REVIEW_CONCLUSIONS)[number];

export type ComplianceReviewView = {
	id: string;
	assetKey: string;
	assetName: string;
	reviewedOn: string;
	reviewer: string;
	laws: ReviewLaw[];
	lawsOther: string;
	conclusion: ReviewConclusion;
	notes: string;
	findingIds: string[];
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
};

// ---------------------------------------------------------------- regulatory actions

/** Exhibit C 14's list of actions, in its order. */
export const REGULATORY_ACTION_TYPES = [
	"informal_agreement",
	"voluntary_compliance_plan",
	"administrative_complaint",
	"third_party_monitoring",
	"cease_and_desist",
	"remediation",
	"restitution",
	"fine_penalty",
	"investigation",
	"consent_order",
	"other",
] as const;
export type RegulatoryActionType = (typeof REGULATORY_ACTION_TYPES)[number];

export const REGULATORY_STATUSES = ["open", "closed"] as const;
export type RegulatoryStatus = (typeof REGULATORY_STATUSES)[number];

export type RegulatoryActionView = {
	id: string;
	assetKey: string;
	assetName: string;
	actionType: RegulatoryActionType;
	jurisdiction: string;
	openedOn: string;
	closedOn: string | null;
	status: RegulatoryStatus;
	reference: string;
	summary: string;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
};

// ---------------------------------------------------------------- complaints

export const COMPLAINT_CATEGORIES = ["claims", "underwriting", "pricing", "marketing", "customer_service", "privacy", "discrimination", "other"] as const;
export type ComplaintCategory = (typeof COMPLAINT_CATEGORIES)[number];

export const COMPLAINT_OUTCOMES = ["pending", "upheld", "partially_upheld", "not_upheld", "withdrawn"] as const;
export type ComplaintOutcome = (typeof COMPLAINT_OUTCOMES)[number];

export type ComplaintView = {
	id: string;
	assetKey: string;
	assetName: string;
	externalRef: string;
	receivedOn: string;
	category: ComplaintCategory;
	outcome: ComplaintOutcome;
	remediation: string;
	resolvedOn: string | null;
	createdByUserId: string | null;
	createdAt: string;
	updatedAt: string;
};

export type RegisterView = {
	validations: ValidationView;
	monitoring: MonitoringView;
	"material-changes": MaterialChangeView;
	"compliance-reviews": ComplianceReviewView;
	"regulatory-actions": RegulatoryActionView;
	complaints: ComplaintView;
};

// ---------------------------------------------------------------- cadence and status

export const DEFAULT_CADENCE_MONTHS = 12;
export const DEFAULT_REVALIDATE_DAYS = 30;
/** The cadence row that holds the environment's default. */
export const DEFAULT_CADENCE_KEY = "*";

export type Cadence = { months: number; revalidateDays: number; custom: boolean };

/** never: no signed-off validation; overdue: past its next due date; due_soon: due within 30 days. */
export const SCHEDULE_STATES = ["never", "overdue", "due_soon", "current"] as const;
export type ScheduleState = (typeof SCHEDULE_STATES)[number];
export const DUE_SOON_DAYS = 30;

export type SystemSchedule = {
	/** yyyy-mm-dd of the latest signed-off validation, or null. */
	lastValidated: string | null;
	lastValidationId: string | null;
	lastDecision: ValidationDecision | null;
	/** yyyy-mm-dd, or null when never validated. */
	nextDue: string | null;
	/** What set the next due date. */
	dueReason: "cadence" | "material_change" | null;
	state: ScheduleState;
	/** Material changes not yet resolved by a signed-off revalidation. */
	openChanges: number;
	cadence: Cadence;
};

export type SystemRow = {
	assetKey: string;
	assetName: string;
	assetType: string;
	/** The asset is in the inventory now. */
	found: boolean;
	schedule: SystemSchedule;
	counts: {
		validations: number;
		inReview: number;
		monitoring: number;
		reviews: number;
		actionsOpen: number;
		complaints: number;
		complaintsOpen: number;
	};
	/** The latest drift measurement's level. */
	driftLevel: DriftLevel | null;
	/** The latest compliance review. */
	lastReview: { reviewedOn: string; conclusion: ReviewConclusion } | null;
};

export type TestingSummary = {
	systems: number;
	never: number;
	overdue: number;
	dueSoon: number;
	openChanges: number;
	inReview: number;
	driftAct: number;
	actionsOpen: number;
	complaintsOpen: number;
};

// ---------------------------------------------------------------- limits and checks

export const LIMITS = {
	shortText: 200,
	text: 4000,
	notes: 2000,
	reference: 120,
	attachments: 20,
	findingIds: 20,
	proxyVariables: 50,
	variable: 120,
	groups: 50,
	groupLabel: 80,
	bins: 50,
	/** Rows one complaint import may carry. */
	importRows: 500,
	/** Rows one list returns. */
	list: 2000,
	cadenceMonths: 60,
	revalidateDays: 365,
} as const;

/** Record ids are cuids; anything else is refused before a query is made. */
const ID = /^[a-z0-9]{20,40}$/;
export const isRecordId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day, yyyy-mm-dd. */
export function isDay(value: unknown): value is string {
	if (typeof value !== "string" || !DAY.test(value)) return false;
	const t = Date.parse(`${value}T00:00:00.000Z`);
	return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

export const ROUTE = "/compliance/model-testing";
/** The page, opened on one system. */
export const systemHref = (assetKey: string) => `${ROUTE}?asset=${encodeURIComponent(assetKey)}`;
