// Which AI accounts are the company's.
//
// The collector reports, per person, machine and tool, which account the tool
// is signed in to: a plan tier, the vendor's organisation, workspace or team
// id, the email or GitHub login, and fingerprints of any API key
// (cli/internal/collector/accountid). This decides what that account is:
//
//   company    a Team or Enterprise seat in an organisation the admin approved,
//              a company Copilot seat, or a company API key;
//   personal   a personal plan (Claude Max or Pro, ChatGPT Free, Plus or Pro,
//              Cursor Free or Pro) whatever the email, a Copilot login with no
//              company seat, or an API key the company's vendors do not list;
//   other_org  a Team or Enterprise seat in someone else's organisation — a
//              client's, a previous employer's — which is a risk too;
//   unknown    not enough to say.
//
// A personal plan is personal regardless of the email on it: a Claude Max
// subscription bought with a work address is still an account the company has
// no contract, retention terms or admin console for.

export const ACCOUNT_KINDS = ["company", "personal", "other_org", "unknown"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const AI_ACCOUNT_TOOLS = ["claude-code", "codex", "cursor", "copilot"] as const;
export type AiAccountTool = (typeof AI_ACCOUNT_TOOLS)[number];

export type ClassifyReason =
	| "personal_plan"
	| "approved_org"
	| "company_domain"
	| "other_org"
	| "company_seat"
	| "no_company_seat"
	| "company_key"
	| "unlisted_key"
	| "unreadable"
	| "not_enough";

export type AccountReading = {
	tool: string;
	authMode: string;
	plan: string;
	orgId: string;
	/** Lower-cased domain of the email, or "". */
	emailDomain: string;
	/** Lower-cased GitHub login, Copilot only. */
	login: string;
	/**
	 * The collector's keyed hash of the login, sent in its place when the
	 * organisation does not capture AI account emails.
	 */
	loginHash?: string;
	keyHintHashes: readonly string[];
	malformed?: boolean;
};

/** What the organisation has told Shield360 is its own. */
export type CompanyFacts = {
	anthropicOrgIds: ReadonlySet<string>;
	chatgptWorkspaceIds: ReadonlySet<string>;
	cursorTeamIds: ReadonlySet<string>;
	emailDomains: ReadonlySet<string>;
	/**
	 * Lower-cased GitHub logins holding a company Copilot seat, from the
	 * Copilot connector; null when there is no seat list to judge against.
	 */
	copilotSeats: ReadonlySet<string> | null;
	/** The same seats as the collector hashes a login (minimise.ts), when there is a fingerprint key. */
	copilotSeatHashes?: ReadonlySet<string> | null;
	/** Hint hashes of the company's own vendor keys; null when none are listed. */
	companyKeyHashes: ReadonlySet<string> | null;
};

/**
 * Plans a person buys for themselves, by tool, in the vendors' lower-case
 * names. Maintained as vendors add tiers: a tier on neither list reads as
 * unknown unless the organisation, workspace, team or domain is the company's.
 */
export const PERSONAL_PLANS: Readonly<Record<string, readonly string[]>> = Object.freeze({
	"claude-code": ["claude_max", "claude_pro", "claude_free", "free", "pro", "max"],
	// ChatGPT: free, Go, Plus, Pro and Pro Lite are bought by a person.
	codex: ["free", "go", "plus", "pro", "prolite"],
	cursor: ["free", "free_trial", "hobby", "pro", "pro_plus", "pro_trial", "ultra"],
	copilot: ["free", "individual", "pro", "pro_plus"],
});

/** Plans that belong to an organisation, by tool. */
export const ORG_PLANS: Readonly<Record<string, readonly string[]>> = Object.freeze({
	"claude-code": ["claude_team", "claude_enterprise", "team", "enterprise"],
	codex: ["team", "business", "enterprise", "edu", "education"],
	cursor: ["business", "enterprise", "team", "teams"],
	copilot: ["business", "enterprise"],
});

export type Classification = { kind: AccountKind; reason: ClassifyReason };

function planIn(list: Readonly<Record<string, readonly string[]>>, tool: string, plan: string): boolean {
	return Boolean(plan) && (list[tool] ?? []).includes(plan.toLowerCase());
}

function approvedOrgsFor(tool: string, facts: CompanyFacts): ReadonlySet<string> {
	switch (tool) {
		case "claude-code":
			return facts.anthropicOrgIds;
		case "codex":
			return facts.chatgptWorkspaceIds;
		case "cursor":
			return facts.cursorTeamIds;
		default:
			return new Set();
	}
}

export function isPersonalPlan(tool: string, plan: string): boolean {
	return planIn(PERSONAL_PLANS, tool, plan);
}

/** Whether a plan tier is a personal one for any tool, when the tool is not known. */
export function isPersonalPlanTier(plan: string): boolean {
	return Object.keys(PERSONAL_PLANS).some((tool) => planIn(PERSONAL_PLANS, tool, plan));
}

/** Decide whose account a reading is. Pure: the same reading and facts always give the same answer. */
export function classifyAccount(reading: AccountReading, facts: CompanyFacts): Classification {
	const tool = reading.tool;
	const plan = (reading.plan || "").toLowerCase();
	const orgId = (reading.orgId || "").trim();
	const domain = (reading.emailDomain || "").toLowerCase();

	if (reading.malformed) return { kind: "unknown", reason: "unreadable" };

	if (reading.authMode === "api_key") {
		const hashes = reading.keyHintHashes.filter(Boolean);
		if (!hashes.length || !facts.companyKeyHashes) return { kind: "unknown", reason: "not_enough" };
		return hashes.some((h) => facts.companyKeyHashes!.has(h))
			? { kind: "company", reason: "company_key" }
			: { kind: "personal", reason: "unlisted_key" };
	}

	if (tool === "copilot") {
		if (planIn(PERSONAL_PLANS, tool, plan)) return { kind: "personal", reason: "personal_plan" };
		const login = (reading.login || "").toLowerCase();
		if (login && facts.copilotSeats) {
			return facts.copilotSeats.has(login) ? { kind: "company", reason: "company_seat" } : { kind: "personal", reason: "no_company_seat" };
		}
		if (!login && reading.loginHash && facts.copilotSeatHashes) {
			return facts.copilotSeatHashes.has(reading.loginHash) ? { kind: "company", reason: "company_seat" } : { kind: "personal", reason: "no_company_seat" };
		}
		return { kind: "unknown", reason: "not_enough" };
	}

	// A personal plan is personal whatever the email or organisation says.
	if (planIn(PERSONAL_PLANS, tool, plan)) return { kind: "personal", reason: "personal_plan" };

	const approved = approvedOrgsFor(tool, facts);
	// Anthropic organisation ids are UUIDs, compared without case.
	const orgKey = tool === "claude-code" ? orgId.toLowerCase() : orgId;
	if (orgKey && approved.has(orgKey)) return { kind: "company", reason: "approved_org" };
	if (domain && facts.emailDomains.has(domain)) return { kind: "company", reason: "company_domain" };

	if (planIn(ORG_PLANS, tool, plan)) return { kind: "other_org", reason: "other_org" };
	return { kind: "unknown", reason: "not_enough" };
}

/** Personal and other-organisation accounts are the ones worth an administrator's attention. */
export function isRiskKind(kind: string): boolean {
	return kind === "personal" || kind === "other_org";
}

/** The facts for an organisation that has told Shield360 nothing yet. */
export function emptyCompanyFacts(): CompanyFacts {
	return {
		anthropicOrgIds: new Set(),
		chatgptWorkspaceIds: new Set(),
		cursorTeamIds: new Set(),
		emailDomains: new Set(),
		copilotSeats: null,
		companyKeyHashes: null,
	};
}
