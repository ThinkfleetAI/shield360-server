// The AI risk register's shapes. Kept free of server imports so the screens
// can use them too.

export const RISK_CATEGORIES = [
	"data_leakage",
	"unapproved_ai",
	"shadow_ai",
	"prompt_injection",
	"excessive_agency",
	"cost",
	"vendor",
	"compliance",
	"other",
] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];

export const RISK_STATUSES = ["open", "treating", "accepted", "closed"] as const;
export type RiskStatus = (typeof RISK_STATUSES)[number];

export const RISK_TREATMENTS = ["mitigate", "accept", "transfer", "avoid"] as const;
export type RiskTreatment = (typeof RISK_TREATMENTS)[number];

/** Likelihood and impact are each rated 1 (rare, minor) to 5 (almost certain, severe). */
export const RISK_SCALE = [1, 2, 3, 4, 5] as const;

/** The ids of the rules that raise risks from observed findings; "manual" for a risk entered by hand. */
export const RISK_RULES = [
	"rejected_in_use",
	"shadow_ai",
	"unapproved_model",
	"sensitive_data",
	"prompt_injection",
	"agent_sequence",
	"unowned_asset",
	"unused_access",
	"decision_lapsed",
	"key_hygiene",
	// SHIELD: a detection rule whose actions open a risk (lib/platform/detections/run.ts).
	"detection",
	// SHIELD: AI account identity — AI tools signed in to personal or other organisations' accounts.
	"personal_ai_account",
] as const;
export type RiskRule = (typeof RISK_RULES)[number];
export type RiskSource = "manual" | RiskRule;

/** Where a risk sits on the 5×5 grid: likelihood × impact, 1–25. */
export const riskScore = (likelihood: number, impact: number) => likelihood * impact;

export type RiskLevel = "low" | "medium" | "high" | "critical";

/** The usual bands of a 5×5 matrix: 1–4 low, 5–9 medium, 10–16 high, 20–25 critical. */
export function riskLevel(score: number): RiskLevel {
	if (score >= 20) return "critical";
	if (score >= 10) return "high";
	if (score >= 5) return "medium";
	return "low";
}

/** Still wants attention: open or being treated. Accepted and closed risks do not. */
export const isLive = (status: RiskStatus) => status === "open" || status === "treating";

/**
 * What a rule observed, as the register shows it. Counts and dates only, and
 * names of tools and models; never a prompt, a value a guard stopped, or the
 * people involved (their number, not who).
 */
export type RiskEvidence = {
	/** How many times it was observed in the window. */
	count: number;
	unit: "events" | "assets" | "grants" | "issues" | "decisions" | "accounts";
	first: string | null;
	last: string | null;
	/** How many people or machines were involved, when the source says. */
	people?: number;
	machines?: number;
	/** The window the counts cover, in days. */
	windowDays?: number;
	/** Where to look: the violations feed, an asset page, the access review. */
	link: string;
	/** Short, non-personal facts: "outcome: sent_anyway", "model: gpt-5". */
	facts: Record<string, string | number>;
};

export type AiRiskView = {
	id: string;
	title: string;
	description: string;
	category: RiskCategory;
	likelihood: number;
	impact: number;
	score: number;
	level: RiskLevel;
	status: RiskStatus;
	treatment: RiskTreatment | null;
	treatmentPlan: string;
	owner: string;
	reviewDate: string | null;
	assetKeys: string[];
	source: RiskSource;
	autoKey: string | null;
	evidence: RiskEvidence | null;
	evidenceLastAt: string | null;
	acceptedByUserId: string | null;
	acceptedAt: string | null;
	acceptanceExpiresAt: string | null;
	acceptanceRationale: string;
	/** Accepted once, and the acceptance has since run out. */
	acceptanceLapsed: boolean;
	createdByUserId: string | null;
	updatedByUserId: string | null;
	createdAt: string;
	updatedAt: string;
	closedAt: string | null;
};

export type RiskFilters = {
	status?: RiskStatus | "live";
	category?: RiskCategory;
	/** SHIELD: drill-down (C14) — "high_plus": high or critical, as the High tile counts. */
	level?: RiskLevel | "high_plus";
	/** SHIELD: drill-down (C14) — "overdue": live risks past their review date, as the Overdue tile counts. */
	review?: "overdue";
	source?: "manual" | "auto";
	/** Text the owner contains, or "unassigned". */
	owner?: string;
	/** An asset key the risk is linked to. */
	asset?: string;
	q?: string;
};

export type RiskSummary = {
	total: number;
	open: number;
	treating: number;
	accepted: number;
	closed: number;
	/** Live (open or treating) risks at high or critical. */
	highOrCritical: number;
	/** Live risks nobody owns. */
	unowned: number;
	/** Live risks whose review date has passed. */
	overdueReview: number;
	/** Accepted risks whose acceptance runs out in the next 30 days. */
	acceptanceExpiringSoon: number;
	/** Live risks raised from observed findings rather than entered by hand. */
	observed: number;
};

/** The 5×5 grid: cells[likelihood-1][impact-1] counts live risks. */
export type RiskHeatMap = number[][];
