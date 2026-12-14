// SHIELD: budget enforcement — types and pure helpers the Budgets screens, the
// decision route and the enforcement points (AI proxy, coding-agent hooks,
// browser extension) share. Nothing here reaches a database, the network or a
// secret, so it is safe in the browser.
//
// A budget alerts at its thresholds as it always has. Enforcement adds, per
// budget, what happens to new AI requests as spend crosses a percentage of the
// amount: warn (let it through and say so), throttle (a rate limit per person)
// or block. A grace margin lets throttle and block start a few percent late,
// as a warning first. An approved override lifts all three for a while.

/** What an enforcement rule does once spend reaches its percentage. */
export const ENFORCEMENT_ACTIONS = ["warn", "throttle", "block"] as const;
export type EnforcementAction = (typeof ENFORCEMENT_ACTIONS)[number];
export const isEnforcementAction = (value: unknown): value is EnforcementAction =>
	typeof value === "string" && (ENFORCEMENT_ACTIONS as readonly string[]).includes(value);

export type EnforcementRule = {
	/** Percentage of the budget's amount, 1–1000. */
	atPercent: number;
	action: EnforcementAction;
	/** Throttle only: requests a minute each person may still make. */
	requestsPerMinute?: number;
};

export type BudgetEnforcement = {
	/** Sorted by percentage; empty means alert only. */
	rules: EnforcementRule[];
	/** Throttle and block start this many percentage points late, warning in between. 0–100. */
	gracePercent: number;
	/** Whether people may ask for a time-boxed override. */
	overridable: boolean;
	/** With a block rule: when the decision cannot be read, enforcement points refuse rather than allow. */
	failClosed: boolean;
};

export const DEFAULT_ENFORCEMENT: BudgetEnforcement = { rules: [], gracePercent: 0, overridable: true, failClosed: false };

export const MAX_ENFORCEMENT_RULES = 6;
export const MAX_REQUESTS_PER_MINUTE = 10_000;
export const MAX_GRACE_PERCENT = 100;
/** The longest override an approver may grant: seven days. */
export const MAX_OVERRIDE_MINUTES = 7 * 24 * 60;
export const OVERRIDE_DURATIONS_MINUTES = [60, 240, 1440, 4320, 10080] as const;

/** Whether a budget does more than alert. */
export const enforces = (e: BudgetEnforcement | null | undefined) => !!e && e.rules.length > 0;

// ------------------------------------------------------------------ decision

/**
 * Who a request is for. An enforcement point fills what it knows; each limit
 * says which of these it is on. `agent` is for per-agent limits, which plug in
 * as another limit source (see limits.ts).
 */
export type SpendSubject = {
	person?: string | null;
	agent?: string | null;
	/** A vendor API key's id (never the key). */
	keyId?: string | null;
	/** The AI tool or vendor: "openai", "claude-code", … */
	tool?: string | null;
	model?: string | null;
	/** Filled by the server from the directory when the person has a department. */
	team?: string | null;
	/** SHIELD: cost per app — the instrumented application's service name (the SDK's budget check). */
	app?: string | null;
};

export const SPEND_VERDICTS = ["allow", "warn", "throttle", "block"] as const;
export type SpendVerdict = (typeof SPEND_VERDICTS)[number];
export const VERDICT_RANK: Record<SpendVerdict, number> = { allow: 0, warn: 1, throttle: 2, block: 3 };

/**
 * How the figure a decision acted on was made, so the message can say it and
 * an auditor can rebuild it: the last measurement, the run rate since, this
 * request's own estimate, and when.
 */
export type SpendFigure = {
	/** Always an estimate: vendor bills arrive late, so enforcement cannot wait for them. */
	basis: "estimate";
	amount: number;
	/** Spent at the last measurement (the Costs report or the ledger total, per the budget's basis). */
	measured: number;
	measuredAt: string | null;
	/** The run rate carried from the measurement to now. */
	sinceMeasured: number;
	/** What the enforcement point said this request may cost. */
	request: number;
	/** measured + sinceMeasured + request. */
	projected: number;
	/** projected / amount, as a percentage. */
	percent: number;
	periodKey: string | null;
	/** In words, for the message and the audit trail. */
	trail: string[];
};

export type SpendDecision = {
	action: SpendVerdict;
	/** A short code enforcement points log and put in errors: budget_warn, budget_throttle, budget_block, budget_ok, budget_override. */
	code: string;
	/** What the person reads: what happened, why, and what to do. */
	reason: string;
	/** The limit that decided, or null when none applies. */
	limit: {
		id: string;
		source: string;
		name: string;
		scope: string;
		rule: EnforcementRule | null;
		/** True when the hard action was softened to a warning by the grace margin. */
		inGrace: boolean;
	} | null;
	figure: SpendFigure | null;
	/** Who to ask. */
	contact: { name: string | null; email: string | null } | null;
	/** Where to ask for an override, when the limit allows one. */
	overrideUrl: string | null;
	throttle: { requestsPerMinute: number } | null;
	/** An approved override in force for this subject. */
	override: { id: string; expiresAt: string } | null;
	/** When this decision cannot be refreshed, refuse rather than allow. */
	failClosed: boolean;
	/** How long an enforcement point may reuse this decision. */
	ttlSeconds: number;
	/**
	 * What this subject may still spend, in USD, before any enforcing limit on
	 * it reaches a stricter action (warn, throttle, block, honouring the grace
	 * margin), from the projected figure without this request's own estimate.
	 * An enforcement point reuses the decision within ttlSeconds only while the
	 * requests since it (this one included) fit in it. null: spending cannot
	 * make it stricter (no enforcing limit applies, or each is already at its
	 * strictest). 0 or less: at or past a stricter action already.
	 */
	headroomUsd: number | null;
	decidedAt: string;
};

/** The decision when nothing applies. */
export function allowDecision(now: Date, ttlSeconds: number): SpendDecision {
	return {
		action: "allow",
		code: "budget_ok",
		reason: "",
		limit: null,
		figure: null,
		contact: null,
		overrideUrl: null,
		throttle: null,
		override: null,
		failClosed: false,
		ttlSeconds,
		headroomUsd: null,
		decidedAt: now.toISOString(),
	};
}

// ------------------------------------------------------------------ overrides

export const OVERRIDE_STATUSES = ["pending", "approved", "denied", "cancelled"] as const;
export type OverrideStatus = (typeof OVERRIDE_STATUSES)[number];

export type BudgetOverrideView = {
	id: string;
	budgetId: string;
	budgetName: string;
	subjectPerson: string | null;
	requestedByEmail: string | null;
	requestedByMe: boolean;
	reason: string;
	requestedMinutes: number;
	status: OverrideStatus;
	/** approved and not yet expired. */
	active: boolean;
	decidedByEmail: string | null;
	decidedAt: string | null;
	decisionNote: string | null;
	startsAt: string | null;
	expiresAt: string | null;
	createdAt: string;
};

export type OverrideList = { canApprove: boolean; overrides: BudgetOverrideView[] };

/** What the override request page shows before anyone asks. */
export type OverrideContext = {
	budget: { id: string; name: string; scope: string; overridable: boolean; ownerEmail: string | null; percent: number | null; periodKey: string | null };
	pending: BudgetOverrideView | null;
	active: BudgetOverrideView | null;
};
