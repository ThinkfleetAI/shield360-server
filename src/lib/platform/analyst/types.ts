// Types and constants the AI analyst's screens share with the server. Nothing
// here reaches a database, the network or a secret, so it is safe in the
// browser.

export const FINDING_KINDS = ["investigation", "auditor", "cost", "drift", "story", "narrative", "policy", "classification"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export const FINDING_STATUSES = ["new", "acknowledged", "dismissed", "resolved"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const FINDING_SEVERITIES = ["info", "warning", "critical"] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_CONFIDENCES = ["low", "medium", "high"] as const;
export type FindingConfidence = (typeof FINDING_CONFIDENCES)[number];

export const FINDING_FEEDBACK = ["useful", "noise"] as const;
export type FindingFeedback = (typeof FINDING_FEEDBACK)[number];

export const INVESTIGATION_STATUSES = ["pending", "running", "done", "skipped", "failed"] as const;
export type InvestigationStatus = (typeof INVESTIGATION_STATUSES)[number];

/** Why an investigation did not run or did not finish. */
export const INVESTIGATION_REASONS = [
	"duplicate",
	"storm_cap",
	"budget",
	"no_model",
	"disabled",
	"no_environment",
	"expired",
	"timeout",
	"error",
	// SHIELD: hosted fair use — the month's AI on Shield360's own model is used up.
	"plan_allowance",
	// SHIELD: another alert of the same incident was investigated; its finding is shared.
	"grouped",
] as const;
export type InvestigationReason = (typeof INVESTIGATION_REASONS)[number];

const oneOf =
	<T extends string>(values: readonly T[]) =>
	(value: unknown): value is T =>
		typeof value === "string" && (values as readonly string[]).includes(value);

export const isFindingKind = oneOf(FINDING_KINDS);
export const isFindingStatus = oneOf(FINDING_STATUSES);
export const isFindingSeverity = oneOf(FINDING_SEVERITIES);
export const isFindingConfidence = oneOf(FINDING_CONFIDENCES);
export const isFindingFeedback = oneOf(FINDING_FEEDBACK);

/** Ids are cuids, or the test fixtures' stand-ins: letters, digits, dash and underscore. */
export const isAnalystId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

/**
 * Settings defaults: what a missing row means. On by default, investigating
 * alerts at warning and above.
 *
 * SHIELD: the organization's own caps are optional, and off by default (null:
 * no cap). What limits the analyst is where its model comes from: on hosted
 * Shield360's own model, the plan's monthly allowance (lib/billing/fair-use);
 * on the organization's own provider key, or self-hosted, that key and its
 * provider. An administrator may still set any of the three.
 */
export const ANALYST_DEFAULTS = {
	enabled: true,
	severityFloor: "warning" as FindingSeverity,
	dailyTokenBudget: null as number | null,
	dailyCostBudgetUsd: null as number | null,
	hourlyRunCap: null as number | null,
	pseudonymise: true,
	/** SHIELD: AI analyst on demand — run the model on its own (new alerts and cases, the scheduled scan, the weekly briefing). Off: only when a person asks. */
	autoRun: false,
	/** The story pass: hours of signals it reads, stories it raises per pass at most (0 turns it off), and the score a story needs. */
	storyWindowHours: 24,
	storyTopN: 5,
	storyScoreFloor: 8,
};

export const ANALYST_LIMITS = {
	dailyTokenBudget: { min: 0, max: 100_000_000 },
	dailyCostBudgetUsd: { min: 0, max: 10_000 },
	hourlyRunCap: { min: 0, max: 500 },
	storyWindowHours: { min: 1, max: 168 },
	storyTopN: { min: 0, max: 20 },
	storyScoreFloor: { min: 1, max: 100 },
};

export type AnalystSettingsValues = typeof ANALYST_DEFAULTS;

/** The organization's optional caps: null means no cap. */
export const ANALYST_CAP_KEYS = ["dailyTokenBudget", "dailyCostBudgetUsd", "hourlyRunCap"] as const;
export type AnalystCapKey = (typeof ANALYST_CAP_KEYS)[number];

/** What one of the analyst's own checks (auditor or cost) says about its finding. */
export type CheckEvidence = {
	/** The check's id in the registry ("identical_durations", "idle_seats", …). */
	id: string;
	/** What to do about it: the check's own text, never names. */
	remediation: string;
	/** The check's section in the documentation. */
	docs: string | null;
	/** What an estimate or a verdict rests on, stated plainly. */
	assumptions: string[];
	/** Closed by a later scan because the condition cleared, not by a person. */
	autoResolved: boolean;
};

/** A cost finding's saving, per month, as a range: never more precise than the data. */
export type CostEstimate = { monthlyLow: number; monthlyHigh: number; currency: string };

/** A structured pointer to what a finding rests on. */
export type EvidenceRef = {
	/** A page in Shield360 ("/alerts?status=all#<id>"). */
	links: { label: string; href: string }[];
	counts: { label: string; value: number }[];
	timeRange: { start: string; end: string } | null;
	/** Subject keys as the text names them: aliases unless pseudonymisation is off. */
	subjects: string[];
	/** Present on the auditor's and the cost finder's findings. */
	check?: CheckEvidence;
	/** Present on cost findings. */
	estimate?: CostEstimate;
	/** Present on story findings: the subject's timeline and how it scored. */
	story?: StoryEvidence;
	/** Present on drift findings: what changed, dimension by dimension. */
	drift?: DriftEvidence;
	/** Present on policy tuning findings that propose a change. */
	suggestion?: PolicySuggestion;
	/** Present on unknown-AI classification findings. */
	classification?: ClassificationEvidence;
	/** Present on the weekly briefing. */
	narrative?: NarrativeEvidence;
};

/** The kinds the daily scan raises: the auditor, the cost finder, the story pass, behaviour drift, policy tuning and unknown-AI classification. */
export const CHECK_KINDS = ["auditor", "cost", "story", "drift", "policy", "classification"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];
export const isCheckKind = oneOf(CHECK_KINDS);

// ------------------------------------------------------------------ stories

/** Who or what a story or a drift finding is about. People and machines are aliased; agents and MCP servers are named. */
export const STORY_SUBJECT_TYPES = ["person", "machine", "agent", "mcp_server"] as const;
export type StorySubjectType = (typeof STORY_SUBJECT_TYPES)[number];

/** The kinds of risk signal a story is built from: each counts once, however many events it had. */
export const STORY_FAMILIES = [
	"detection",
	"alert",
	"tamper",
	"guard_blocked",
	"sent_anyway",
	"unapproved_model",
	"injection",
	"violation",
	"new_mcp_tool",
	"file_reads_spike",
	"outbound_new_domain",
	"permission_bypass",
	"collector_silent",
	"key_new_machine",
	"spend_spike",
	"inventory_change",
	"gateway_grant",
] as const;
export type StoryFamily = (typeof STORY_FAMILIES)[number];

/** The risky combinations the story pass knows by name, and the generic "several signals at once". */
export const STORY_PATTERNS = ["mcp_exfiltration", "blind_agent", "careless_data", "key_misuse", "multi_signal"] as const;
export type StoryPattern = (typeof STORY_PATTERNS)[number];

/** One family in a subject's timeline: how many events, when, and how many distinct destinations. */
export type StoryEvent = {
	family: StoryFamily;
	count: number;
	firstAt: string;
	lastAt: string;
	destinations: number;
	/** Where in Shield360 the events are. */
	href: string;
};

export type StoryEvidence = {
	subjectType: StorySubjectType;
	/** The agent's or MCP server's name; null for a person or machine, who are named through the finding's subjects. */
	subjectName: string | null;
	/** The score after the pattern's feedback weight, and before it. */
	score: number;
	rawScore: number;
	weight: number;
	floor: number;
	/** The pattern feedback on this story adjusts. */
	pattern: StoryPattern;
	patterns: StoryPattern[];
	/** The shortest stretch of time that touches every family, in minutes. */
	spanMinutes: number;
	/** Oldest first. */
	timeline: StoryEvent[];
	/** Families left out of the timeline by its cap. */
	truncated: number;
	/** Sources that could not be read this pass: the story may be missing their part. */
	sourcesUnavailable: string[];
};

// ------------------------------------------------------------------- drift

export const DRIFT_SUBJECT_TYPES = ["agent", "person", "mcp_server"] as const;
export type DriftSubjectType = (typeof DRIFT_SUBJECT_TYPES)[number];

export const DRIFT_DIMENSIONS = ["tool_mix", "destinations", "models", "error_rate", "retry_rate", "permission_bypass", "volume", "active_hours"] as const;
export type DriftDimension = (typeof DRIFT_DIMENSIONS)[number];

/** Tool-call categories the tool mix is counted in. */
export const TOOL_CATEGORIES = ["read", "write", "execute", "network", "mcp", "other"] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export type DriftDimensionView = {
	key: DriftDimension;
	/** The baseline's weekly value and this week's: a share (0–1), a rate (0–1) or a count, by dimension. */
	before: number;
	after: number;
	/** How far it moved, 0 (not at all) to 1 (completely). */
	change: number;
	changed: boolean;
	/** New values this week (destinations, models, hours), or for the tool mix the category that grew most. */
	added?: number;
	toward?: ToolCategory;
};

export type DriftEvidence = {
	subjectType: DriftSubjectType;
	subjectName: string | null;
	score: number;
	threshold: number;
	/** Weeks of the baseline with any activity. */
	baselineWeeks: number;
	week: { start: string; end: string };
	dimensions: DriftDimensionView[];
};

// ------------------------------------------------------------ policy tuning

/**
 * One change a policy suggestion proposes, in the terms of the screen that
 * makes it. The analyst never applies it: the screen opens with it filled in
 * and a person with that screen's own permission saves it.
 *
 *   enforcement      keys of the current environment's enforcement overrides to set
 *   approved_models  entries to add to or remove from the environment's approved list
 *   detection_rule   a detection rule's threshold (or baseline score) and cooldown
 */
export type SuggestionChange =
	| { target: "enforcement"; set: Record<string, string | boolean> }
	| { target: "approved_models"; addProviders: string[]; addModels: string[]; removeProviders: string[]; removeModels: string[] }
	| { target: "detection_rule"; ruleId: string; threshold?: number; cooldownMinutes?: number };
export type SuggestionTarget = SuggestionChange["target"];
export const SUGGESTION_TARGETS: readonly SuggestionTarget[] = ["enforcement", "approved_models", "detection_rule"];

/** What a detection change would have done over the backtest window: alerts raised before and after. */
export type SuggestionBacktest = { days: number; before: number; after: number };

/** One way to act on a suggestion ("mask" or "block"; "approve" or "block"). */
export type SuggestionOption = { id: string; change: SuggestionChange; backtest?: SuggestionBacktest };

export type PolicySuggestion = { options: SuggestionOption[] };

// ------------------------------------------------- unknown-AI classification

// SHIELD: installed_app is an installed application the collector reported
// (by bundle ID, executable or desktop-file id), not one seen in use by name.
export const CATALOG_KINDS = ["domain", "app", "mcp_server", "installed_app"] as const;
export type CatalogKind = (typeof CATALOG_KINDS)[number];
export const isCatalogKind = oneOf(CATALOG_KINDS);

export const AI_CATEGORIES = ["chat", "api", "coding", "image", "audio", "video", "agent_tool", "other"] as const;
export type AiCategory = (typeof AI_CATEGORIES)[number];
export const isAiCategory = oneOf(AI_CATEGORIES);

// SHIELD: built_in: an application with AI built in (Notion, Slack), not an AI tool.
export const CATALOG_DECISIONS = ["approve", "reject", "built_in"] as const;
export type CatalogDecision = (typeof CATALOG_DECISIONS)[number];

/** What the classification says about a destination, app or MCP server nobody has catalogued. */
export type ClassificationEvidence = {
	subjectKind: CatalogKind;
	/** The domain, application or MCP server: never a URL, a path or a person. */
	name: string;
	likelyAi: boolean;
	vendor: string;
	category: AiCategory;
	confidence: FindingConfidence;
	/** The deterministic hints that matched ("ai_tld", "api_path", …). */
	hints: string[];
	/** rules: the hints decided; analyst: the model decided an ambiguous one. */
	source: "rules" | "analyst";
	/** What a reviewer decided, once they have. SHIELD: built_in — AI built in, not an AI tool. */
	decision: "approved" | "rejected" | "built_in" | null;
	/** Aggregates when it was found: visits, seconds or calls; people; machines; the first sighting. */
	activity: number;
	people: number;
	machines: number;
	firstSeen: string;
	/** SHIELD: installed apps — the name the app gives itself (the subject's name is its identifier). */
	displayName?: string;
	/** SHIELD: installed apps — the AI signatures found inside it ("npm:openai"). */
	signatures?: string[];
};

// ------------------------------------------------------------ weekly briefing

export type NarrativeFramework = { id: string; name: string; met: number; gap: number; total: number; change: { met: number; gap: number } | null };

/**
 * The numbers a weekly briefing is written from, assembled before any model
 * sees them. A source that could not be read is null and named in
 * `unavailable`; the prose may use only these numbers.
 */
export type NarrativeFacts = {
	week: { start: string; end: string; label: string };
	currency: string;
	spend: { thisWeek: number; lastWeek: number; changePct: number | null } | null;
	risks: { live: number; highOrCritical: number; top: { title: string; score: number; level: string }[] } | null;
	controls: { frameworks: NarrativeFramework[] } | null;
	findings: {
		newThisWeek: number;
		byKind: Record<string, number>;
		notable: { title: string; kind: string; severity: string }[];
		savings: { monthlyLow: number; monthlyHigh: number; findings: number };
	} | null;
	violations: { thisWeek: number; lastWeek: number; blocked: number; sentAnyway: number } | null;
	inventory: { newAssets: number; total: number } | null;
	decisions: { withinDays: number; inventory: number; risks: number } | null;
};

export type NarrativeEvidence = {
	/** The week's Monday, yyyy-mm-dd. */
	week: string;
	facts: NarrativeFacts;
	/** analyst: the model wrote the prose and every number checked out; template: it did not, or could not. */
	source: "analyst" | "template";
	unavailable: string[];
};

export type NarrativeView = {
	finding: FindingView | null;
	canManage: boolean;
	nextManualRunAt: string | null;
	running: boolean;
};

/** The open cost findings' savings, summed: the low and high ends of their ranges. */
export type SavingsView = { monthlyLow: number; monthlyHigh: number; currency: string; findings: number };

export type CheckScanView = {
	startedAt: string | null;
	finishedAt: string | null;
	/** ok | partial | failed, or null while one runs for the first time. */
	outcome: string | null;
	trigger: string | null;
	running: boolean;
	raised: number;
	resolved: number;
	failedChecks: string[];
};

export type ChecksStatusView = {
	lastScan: CheckScanView | null;
	savings: SavingsView;
	canManage: boolean;
	/** When "Run checks now" may next be used, or null when it may now. */
	nextManualRunAt: string | null;
	checks: { id: string; kind: CheckKind; title: string }[];
};

export type SubjectView = {
	/** What the text calls it: "person-3", or the name itself when pseudonymisation was off. */
	alias: string;
	type: "person" | "machine";
	/** The real name; present only for a viewer allowed to see people. */
	key?: string;
};

export type FindingView = {
	id: string;
	kind: FindingKind;
	title: string;
	summary: string;
	severity: FindingSeverity;
	confidence: FindingConfidence;
	evidence: EvidenceRef;
	subjects: SubjectView[];
	/** Whether aliases in the text were replaced with names for this viewer. */
	revealed: boolean;
	sourceType: string;
	sourceId: string;
	alertEventId: string | null;
	status: FindingStatus;
	statusChangedAt: string | null;
	feedback: FindingFeedback | null;
	feedbackByEmail: string | null;
	feedbackAt: string | null;
	feedbackNote: string;
	model: string | null;
	createdAt: string;
	updatedAt: string;
};

export type InvestigationView = {
	alertId: string;
	/** "none" when the alert was never queued: below the floor, or raised while the analyst was off. */
	status: InvestigationStatus | "none";
	reason: InvestigationReason | null;
	trigger: "auto" | "manual" | null;
	queuedAt: string | null;
	finishedAt: string | null;
	finding: FindingView | null;
};

export type AnalystModelView = {
	configured: boolean;
	provider: string | null;
	model: string | null;
	/** True when the platform, not the customer, chose the model (the cloud's gateway). */
	managed: boolean;
};

export type AnalystUsageView = {
	today: { runs: number; tokens: number; costUsd: number };
	lastHour: { runs: number };
	month: { runs: number; tokens: number; costUsd: number; findings: number; useful: number; noise: number };
};

/**
 * SHIELD: where the analyst's limit comes from.
 *
 *   plan          hosted, on Shield360's own model: the plan's monthly AI
 *                 allowance. `allowed` null means the plan sets none; the
 *                 meter is null when it could not be read.
 *   provider_key  the organization's own provider key, or a self-hosted
 *                 install: the key's own provider limits it
 *   none          no model is configured
 */
export type AnalystLimitSource =
	| {
			kind: "plan";
			meter: { used: number; allowed: number | null; remaining: number | null; resetsAt: string } | null;
	  }
	| { kind: "provider_key" }
	| { kind: "none" };

export type AnalystSettingsView = AnalystSettingsValues & {
	canEdit: boolean;
	model: AnalystModelView;
	usage: AnalystUsageView;
	limitSource: AnalystLimitSource;
	updatedAt: string | null;
};

/** Whole money for a reader: "$1,240". Estimates are ranges; cents would claim a precision they lack. */
export function money(value: number, currency = "USD"): string {
	try {
		return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(Math.round(value));
	} catch {
		return `${Math.round(value).toLocaleString("en-US")} ${currency}`;
	}
}

/** A monthly range as text: "$120–$240", or one figure when the ends agree. */
export function moneyRange(estimate: { monthlyLow: number; monthlyHigh: number; currency: string }): string {
	const low = money(estimate.monthlyLow, estimate.currency);
	const high = money(estimate.monthlyHigh, estimate.currency);
	return low === high ? high : `${low}–${high}`;
}
