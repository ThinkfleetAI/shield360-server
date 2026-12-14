// SHIELD: AI system impact assessments — the shapes.
//
// ISO/IEC 42001 A.5.2–A.5.5 and the EU AI Act's deployer obligations (Art. 26,
// and the fundamental rights impact assessment of Art. 27) ask for a
// documented impact assessment of each AI system. Here an assessment belongs
// to one environment (database config) and one AI inventory asset (its key).
// It arrives pre-filled with what Shield360 observed about the asset over a
// chosen period — facts, each with its source and the page it came from — and
// a person judges: purpose and context, who is affected, the potential harms
// with their likelihood and severity, mitigations, residual risk, human
// oversight, societal impact and the decision.
//
// An assessment moves draft → in review → approved, and is superseded when a
// later version of the same asset is approved. Every version is kept.
//
// Kept free of server imports so the screens can use it too.

// SHIELD: EU AI Act Art. 27 — the fundamental rights list.
import type { FundamentalRight } from "@/lib/platform/governance/eu-ai-act/types";

export const ASSESSMENT_STATUSES = ["draft", "in_review", "approved", "superseded"] as const;
export type AssessmentStatus = (typeof ASSESSMENT_STATUSES)[number];
/** Statuses of a version still being worked on: at most one per asset. */
export const OPEN_STATUSES: readonly AssessmentStatus[] = ["draft", "in_review"];

export const ASSESSMENT_ACTIONS = ["update", "refresh_facts", "submit", "return", "approve"] as const;
export type AssessmentAction = (typeof ASSESSMENT_ACTIONS)[number];
/** What an event records: one of the actions, the creation, or the supersession by a later version. */
export type AssessmentEventAction = AssessmentAction | "create" | "supersede";

/** The days of observed data a pre-fill covers. */
export const PERIOD_DAYS = [7, 30, 90] as const;
export type PeriodDays = (typeof PERIOD_DAYS)[number];
export const DEFAULT_PERIOD_DAYS: PeriodDays = 30;

/**
 * The harm taxonomy. Written for Shield360, deliberately short: each is a
 * kind of consequence a person or group (or society) could suffer from the
 * system, rated on its own.
 */
export const HARM_CATEGORIES = ["privacy", "discrimination", "safety", "security", "misinformation", "intellectual_property", "environmental", "labour"] as const;
export type HarmCategory = (typeof HARM_CATEGORIES)[number];

/** Likelihood and severity, 1 (rare, minor) to 5 (almost certain, severe), as the risk register rates them. */
export const HARM_SCALE = [1, 2, 3, 4, 5] as const;
export const RESIDUAL_LEVELS = ["low", "medium", "high"] as const;
export type ResidualLevel = (typeof RESIDUAL_LEVELS)[number];

export const AFFECTED_GROUPS = ["customers", "employees", "job_applicants", "minors", "vulnerable_people", "general_public", "business_partners"] as const;
export type AffectedGroup = (typeof AFFECTED_GROUPS)[number];

export const OVERSIGHT_MODES = ["human_in_the_loop", "human_on_the_loop", "human_in_command", "none"] as const;
export type OversightMode = (typeof OVERSIGHT_MODES)[number];

export const SOCIETAL_LEVELS = ["none", "limited", "moderate", "significant"] as const;
export type SocietalLevel = (typeof SOCIETAL_LEVELS)[number];

export const DECISIONS = ["proceed", "proceed_with_conditions", "do_not_proceed"] as const;
export type Decision = (typeof DECISIONS)[number];

/** What a mitigation links to: a framework control, a sequence policy, or a guard setting. */
export const MITIGATION_KINDS = ["control", "policy", "guard"] as const;
export type MitigationKind = (typeof MITIGATION_KINDS)[number];
/** The guard settings a mitigation can name; each is a page under Policies. */
export const GUARD_SETTINGS = ["sensitive_data", "prompt_injection", "approved_models", "agent_guard", "coding_agents", "ai_tools"] as const;
export type GuardSetting = (typeof GUARD_SETTINGS)[number];

export const ASSESSMENT_LIMITS = {
	purpose: 2000,
	context: 2000,
	affectedNotes: 1000,
	harmNotes: 500,
	mitigationNotes: 2000,
	residualNotes: 1000,
	oversightNotes: 1000,
	societalNotes: 2000,
	decisionNotes: 1000,
	/** SHIELD: EU AI Act Art. 27 sections. */
	friaUsage: 1000,
	friaGovernance: 2000,
	friaNotification: 500,
	/** One rating per category at most. */
	harms: HARM_CATEGORIES.length,
	mitigations: 30,
	mitigationRef: 120,
	/** How far ahead the next review may be set. */
	nextReviewMaxDays: 3 * 366,
	/** Rows one list returns. */
	list: 2000,
	/** Versions kept per asset that one detail shows. */
	versions: 100,
} as const;

/** Teams with fewer people than this are counted together, so a count never points at one person. */
export const MIN_TEAM_SIZE = 3;

export type Harm = {
	category: HarmCategory;
	likelihood: number;
	severity: number;
	residual: ResidualLevel;
	notes: string;
};

export type Mitigation = { kind: MitigationKind; ref: string };

/** The parts a person writes. */
export type HumanSections = {
	purpose: string;
	context: string;
	affectedGroups: AffectedGroup[];
	affectedNotes: string;
	harms: Harm[];
	mitigations: Mitigation[];
	mitigationNotes: string;
	residualRisk: ResidualLevel | null;
	residualNotes: string;
	oversight: OversightMode | null;
	oversightNotes: string;
	societalImpact: SocietalLevel | null;
	societalNotes: string;
	decision: Decision | null;
	decisionNotes: string;
	/** SHIELD: EU AI Act Art. 27 — the fundamental rights the use may affect (eu-ai-act/types.ts). */
	fundamentalRights: FundamentalRight[];
	/** SHIELD: Art. 27(1)(b) — the period and frequency of use. */
	friaUsage: string;
	/** SHIELD: Art. 27(1)(f) — internal governance and complaint mechanisms if the risks materialise. */
	friaGovernance: string;
	/** SHIELD: Art. 27(3) — when and how the market surveillance authority was notified. */
	friaNotification: string;
};

export const SECTION_FIELDS = [
	"purpose",
	"context",
	"affectedGroups",
	"affectedNotes",
	"harms",
	"mitigations",
	"mitigationNotes",
	"residualRisk",
	"residualNotes",
	"oversight",
	"oversightNotes",
	"societalImpact",
	"societalNotes",
	"decision",
	"decisionNotes",
	// SHIELD: EU AI Act Art. 27.
	"fundamentalRights",
	"friaUsage",
	"friaGovernance",
	"friaNotification",
] as const;
export type SectionField = (typeof SECTION_FIELDS)[number];

export const EMPTY_SECTIONS = (): HumanSections => ({
	purpose: "",
	context: "",
	affectedGroups: [],
	affectedNotes: "",
	harms: [],
	mitigations: [],
	mitigationNotes: "",
	residualRisk: null,
	residualNotes: "",
	oversight: null,
	oversightNotes: "",
	societalImpact: null,
	societalNotes: "",
	decision: null,
	decisionNotes: "",
	fundamentalRights: [],
	friaUsage: "",
	friaGovernance: "",
	friaNotification: "",
});

// ---------------------------------------------------------------- facts

/** Where a pre-filled fact was read from. */
export const FACT_SOURCES = ["inventory", "directory", "data_protection", "prompt_injection", "agent_access", "evaluations", "risk_register"] as const;
export type FactSource = (typeof FACT_SOURCES)[number];

export const FACT_IDS = ["usage", "data_protection", "prompt_injection", "models", "agent_access", "evaluations", "risks", "decision"] as const;
export type FactId = (typeof FACT_IDS)[number];

export type UsageFact = {
	active: boolean;
	users: number;
	/** People by team, from the directory; teams under MIN_TEAM_SIZE are counted under "other". Never names. */
	usersByTeam: { team: string; users: number }[];
	/** People the directory could not place in a team. */
	usersWithoutTeam: number;
	/** False when the directory could not be read or is not connected. */
	teamsKnown: boolean;
	machines: number;
	requests: number;
	responses: number;
	calls: number;
	tokens: number;
	seconds: number;
	firstSeen: string | null;
	lastSeen: string | null;
};

export type DataProtectionFact = {
	events: number;
	blocked: number;
	masked: number;
	warned: number;
	sentAnyway: number;
	/** Kinds of sensitive data seen (the detectors' names), with how many events carried each. */
	kinds: { kind: string; events: number }[];
};

export type InjectionFact = { detections: number; blocked: number; warned: number; notEnforceable: number };

export type ModelsFact = {
	models: { key: string; name: string; status: string }[];
	vendors: { key: string; name: string; status: string }[];
};

export type AgentAccessFact = {
	/** Only an agent registered in the gateway has grants. */
	applicable: boolean;
	grants: number;
	resources: number;
	tools: number;
	calls: number;
	unusedGrants: number;
	unusedTools: number;
	broadGrants: number;
	idle: boolean;
	/** An agent sending traces that calls its tools from its own code, outside the gateway: `tools` is how many it named. */
	direct?: boolean;
};

export type EvaluationsFact = {
	/** Only an application or agent sending traces is evaluated. */
	applicable: boolean;
	runs: number;
	flagged: number;
	byType: { evaluation: string; runs: number; flagged: number }[];
};

/** Linked risks and findings, by id, level and status: never their titles, which are free text. */
export type RisksFact = {
	risks: { id: string; category: string; level: string; status: string }[];
	findings: { id: string; severity: string; status: string }[];
};

export type DecisionFact = {
	status: string;
	approval: string;
	riskRating: string | null;
	hasOwner: boolean;
	reviewedAt: string | null;
	decidedAt: string | null;
	decisionExpiresAt: string | null;
	hasConditions: boolean;
};

type FactData = {
	usage: UsageFact;
	data_protection: DataProtectionFact;
	prompt_injection: InjectionFact;
	models: ModelsFact;
	agent_access: AgentAccessFact;
	evaluations: EvaluationsFact;
	risks: RisksFact;
	decision: DecisionFact;
};

export type ImpactFact<K extends FactId = FactId> = {
	id: K;
	source: FactSource;
	/** The page the fact comes from. */
	href: string;
	/** False when the source could not be read; data is then null. */
	available: boolean;
	data: FactData[K] | null;
};

export type ImpactFacts = {
	computedAt: string;
	period: { days: number; from: string; to: string };
	asset: { key: string; type: string; name: string; vendor: string; found: boolean };
	/** Sources that could not be read; their facts say unavailable. */
	unavailable: FactSource[];
	facts: ImpactFact[];
};

// ---------------------------------------------------------------- records

export type AssessmentEvent = {
	id: string;
	action: AssessmentEventAction;
	fromStatus: AssessmentStatus | null;
	toStatus: AssessmentStatus;
	changed: string[];
	actorUserId: string | null;
	at: string;
};

export type AssessmentView = HumanSections & {
	id: string;
	assetKey: string;
	assetName: string;
	assetType: string;
	version: number;
	status: AssessmentStatus;
	periodDays: number;
	facts: ImpactFacts | null;
	factsAt: string | null;
	/** Set at approval: the facts are frozen from then on. */
	factsFrozenAt: string | null;
	createdByUserId: string | null;
	submittedByUserId: string | null;
	submittedAt: string | null;
	approvedByUserId: string | null;
	approvedAt: string | null;
	/** yyyy-mm-dd. */
	nextReviewDate: string | null;
	supersededAt: string | null;
	supersededById: string | null;
	/** Risks created in the register at approval. */
	riskIds: string[];
	createdAt: string;
	updatedAt: string;
	/** Approved and past its next review date. */
	overdue: boolean;
};

export type AssessmentDetail = AssessmentView & {
	events: AssessmentEvent[];
	/** Every version of the asset's assessment, newest first, without their sections. */
	versions: { id: string; version: number; status: AssessmentStatus; approvedAt: string | null; nextReviewDate: string | null; supersededAt: string | null; createdAt: string }[];
};

/** One asset in the list: its current approved version, the version being worked on, and whether it is in scope. */
export type AssetAssessmentRow = {
	assetKey: string;
	assetName: string;
	assetType: string;
	/** Needs a current approved assessment for the ISO/IEC 42001 A.5 checks (scope.ts). */
	inScope: boolean;
	current: { id: string; version: number; approvedAt: string | null; nextReviewDate: string | null; overdue: boolean; residualRisk: ResidualLevel | null } | null;
	open: { id: string; version: number; status: AssessmentStatus } | null;
	/** latest version's status, or null when the asset was never assessed. */
	latestStatus: AssessmentStatus | null;
	versions: number;
};

export type AssessmentSummary = {
	inScope: number;
	/** In scope with a current approved assessment. */
	assessed: number;
	/** In scope and never assessed, or with no approved version. */
	missing: number;
	overdue: number;
	inReview: number;
	drafts: number;
};

const has = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
export const isAssessmentStatus = (value: unknown): value is AssessmentStatus => has(ASSESSMENT_STATUSES, value);
export const isAssessmentAction = (value: unknown): value is AssessmentAction => has(ASSESSMENT_ACTIONS, value);
export const isHarmCategory = (value: unknown): value is HarmCategory => has(HARM_CATEGORIES, value);
export const isResidualLevel = (value: unknown): value is ResidualLevel => has(RESIDUAL_LEVELS, value);

/** Assessment ids are cuids; anything else is refused before a query is made. */
const ID = /^[a-z0-9]{20,40}$/;
export const isAssessmentId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

export const isPeriodDays = (value: unknown): value is PeriodDays => typeof value === "number" && (PERIOD_DAYS as readonly number[]).includes(value);

/** The route of an assessment's page. */
export const assessmentHref = (id: string) => `/compliance/impact-assessments?assessment=${encodeURIComponent(id)}`;
/** The list, opened on one asset. */
export const assetAssessmentsHref = (assetKey: string) => `/compliance/impact-assessments?asset=${encodeURIComponent(assetKey)}`;

const startOfUtcDay = (date: Date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

/** Approved, and its next review day has ended. */
export function isOverdue(status: AssessmentStatus, nextReviewDate: string | null, now: Date): boolean {
	if (status !== "approved" || !nextReviewDate) return false;
	const due = Date.parse(`${nextReviewDate}T00:00:00.000Z`);
	return Number.isFinite(due) && due < startOfUtcDay(now);
}
