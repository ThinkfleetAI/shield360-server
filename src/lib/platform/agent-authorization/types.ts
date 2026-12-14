// SHIELD: agent authorization — the shapes. Kept free of server imports so the
// screens can use them too.
//
// One permission model per agent identity, across six dimensions:
//
//   tools        MCP services and their tools, with action scopes (read, write,
//                delete) — the agent's grants (AgentGrant) plus approved
//                elevations
//   data         data-gateway tables and data classes — the agent's data
//                authorizations (DataAuthorization)
//   models       approved model names or patterns — the profile
//   destinations external hosts it may reach — the profile
//   spend        daily and monthly limits in USD — the profile
//   run context  deployment environments it may act in — the profile
//
// Default deny everywhere: nothing is allowed that is not listed, and an
// agent's kill switch denies everything at once.

export const ACTIONS = ["read", "write", "delete"] as const;
export type ToolAction = (typeof ACTIONS)[number];
export const isToolAction = (value: unknown): value is ToolAction => typeof value === "string" && (ACTIONS as readonly string[]).includes(value);

export const DIMENSIONS = ["tool", "data", "model", "destination", "extension", "spend", "run_context", "delegation", "status"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** The dimensions a request can ask about. */
export const REQUEST_KINDS = ["tool", "data", "model", "destination"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

/** The dimensions an agent may ask to be elevated in. */
export const ELEVATABLE: readonly RequestKind[] = ["tool", "model", "destination"];

export const OUTCOMES = ["allow", "deny", "needs_approval"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** The enforcement points that ask for a decision. */
export const POINTS = ["mcp_gateway", "data_gateway", "ai_proxy", "payments", "agent_passports", "simulate"] as const;
export type EnforcementPoint = (typeof POINTS)[number];

export const RISK_TIERS = ["low", "medium", "high"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

/** Why a decision went the way it did. Stable codes: the log and exports keep them. */
export const REASONS = [
	// allow
	"granted",
	"granted_by_elevation",
	"granted_unenrolled",
	"data_authorized",
	"model_approved",
	"destination_approved",
	// deny / needs approval
	"agent_revoked",
	"kill_switch",
	"not_enrolled",
	"run_context",
	"delegator_unknown",
	// SHIELD: delegation through hand-offs — a delegation token that does not verify.
	"delegation_invalid",
	"delegator_not_permitted",
	"no_grant",
	"grant_expired",
	"action_not_granted",
	"data_not_authorized",
	"data_class_not_authorized",
	"model_not_approved",
	"model_not_on_org_list",
	"org_list_unavailable",
	"no_spend_limit",
	"cost_unknown",
	"spend_unrecorded",
	"daily_limit",
	"monthly_limit",
	"destination_not_approved",
	"elevation_pending",
	// extension resource types (decide.ts registerResourceType)
	"granted_by_extension",
	"no_evaluator",
	"extension_denied",
	// payments under a person's mandate (mandates/)
	"mandate_granted",
	"mandate_none",
	"mandate_currency",
	"mandate_counterparty",
	"mandate_per_payment",
	"mandate_exhausted",
	"mandate_approval",
] as const;
export type Reason = (typeof REASONS)[number];

export type ProfileView = {
	agentId: string;
	ownerUserId: string;
	purpose: string;
	riskTier: RiskTier;
	models: string[];
	destinations: string[];
	dailySpendUsd: number | null;
	monthlySpendUsd: number | null;
	environments: string[];
	requireKnownDelegator: boolean;
	elevationAllowed: boolean;
	reviewIntervalDays: number;
	lastReviewedAt: string | null;
	killedAt: string | null;
	killedByUserId: string | null;
	killReason: string;
	createdAt: string;
	updatedAt: string;
};

/** A tool grant as the decision reads it. `allTools` covers every tool of the service; otherwise only `tools`. */
export type GrantState = {
	id: string;
	resourceKind: string;
	resourceId: string;
	/** The service's slug, as agents see its tools ("github"). */
	slug: string | null;
	tools: string[];
	allTools: boolean;
	actions: ToolAction[];
	purpose: string;
	expiresAt: string | null;
	elevationId: string | null;
};

export type DataAuthorizationState = {
	id: string;
	name: string;
	tables: string[];
	clearClasses: string[];
	maskedClasses: string[];
	purposes: string[];
	enabled: boolean;
};

/** An approved elevation that has not lapsed. */
export type ElevationGrant = {
	id: string;
	dimension: RequestKind;
	resourceId: string | null;
	tool: string | null;
	action: string;
	target: string;
	expiresAt: string;
};

export type PendingElevation = { id: string; dimension: RequestKind; target: string; action: string };

/**
 * A person's mandate for the agent to pay on their behalf, as the decision
 * reads it (mandates/). Amounts are in the currency's minor units (cents).
 */
export type MandateState = {
	id: string;
	grantorUserId: string;
	currency: string;
	perPaymentMinor: number;
	totalMinor: number;
	usedMinor: number;
	/** Payments above this need the grantor's (or an approver's) yes, one by one; null never. */
	approvalAboveMinor: number | null;
	/** Merchants or payees it may pay: host names, "*.example.com", or payee ids. */
	counterparties: string[];
	expiresAt: string;
	revokedAt: string | null;
};

/** Everything one decision reads about one agent, loaded once (state.ts). */
export type AgentState = {
	agent: { id: string; name: string; tenantId: string; revokedAt: string | null };
	profile: ProfileView | null;
	grants: GrantState[];
	dataAuthorizations: DataAuthorizationState[];
	elevations: ElevationGrant[];
	pending: PendingElevation[];
	/**
	 * The environment's approved-model list, when it is on. `unavailable` when
	 * it could not be read: the decision then denies (fails closed).
	 */
	orgModels: { enabled: boolean; providers: string[]; models: string[]; unavailable?: boolean } | null;
	spend: { todayUsd: number; monthUsd: number };
	/** Its mandates (mandates/), when the decision is a payment; absent otherwise. */
	mandates?: MandateState[];
};

/** The person an agent acts for. */
export type Delegator = {
	/** As the caller named them: an email or a user id. Never logged as given. */
	label: string;
	/** Set when the person is a member of the environment's organisation. */
	userId: string | null;
	/**
	 * True only when the caller proved who the person is (an OAuth-verified
	 * caller). A name in the X-Shield360-On-Behalf-Of header is asserted by
	 * whoever holds the agent's token, so it narrows what the agent may do but
	 * never makes that person accountable for, or able to approve, anything.
	 */
	verified?: boolean;
	/** The actions they may have an agent take (agent_delegation.*). */
	actions: ToolAction[];
	/** SHIELD: delegation through hand-offs — the agents that handed the work on, first to last. */
	chain?: string[];
	/** SHIELD: set when a delegation token was presented and did not verify: the call is refused. */
	invalid?: string;
};

/** What kind of grant a gateway tool comes from; "data" is the data gateway's own tools. */
export type ToolResourceKind = "tool_resource" | "documents" | "contexts" | "data";
export type ToolTarget = { kind: "tool"; resourceKind?: ToolResourceKind; resourceId: string; slug?: string | null; tool: string; action: ToolAction };
export type DataTarget = { kind: "data"; table: string; dataClasses: string[]; purpose?: string };
/**
 * A model call. `estimatedCostUsd` is what the call is counted as against the
 * spend limits: priced server-side from the model and token counts where
 * Shield360 has a price, else the caller's estimate. Null when neither is
 * known, which never counts as free (spend.ts).
 */
export type ModelTarget = { kind: "model"; model: string; provider?: string; estimatedCostUsd: number | null };
export type DestinationTarget = { kind: "destination"; host: string; action: ToolAction };
/**
 * A resource as a typed identifier: `{ type: "mcp_tool", id: "github.create_issue" }`,
 * `{ type: "salesforce.object", id: "Account" }`. Built-in targets map to one
 * (resourceRefOf); new resource types (enterprise connectors, brokered
 * credentials) arrive as ExtensionTargets with an evaluator registered for
 * their type (decide.ts registerResourceType), without changing this file.
 */
export type ResourceRef = { type: string; id: string };
/**
 * A namespaced action: "read", "write", "delete", or "<namespace>:<verb>"
 * such as "crm:export". Its last segment decides which on-behalf-of scope it
 * needs (delegatedScopeOf).
 */
export type ActionId = string;
/**
 * `attributes` are facts the enforcement point established about the request
 * (a payment's amount and currency), never taken from the agent unchecked.
 */
export type ExtensionTarget = { kind: "extension"; resource: ResourceRef; action: ActionId; attributes?: Record<string, string | number | boolean> };
export type AuthzTarget = ToolTarget | DataTarget | ModelTarget | DestinationTarget | ExtensionTarget;

/** The typed identifier of any target, for logs and for resource-type plug-ins. */
export function resourceRefOf(target: AuthzTarget): ResourceRef {
	switch (target.kind) {
		case "tool":
			return { type: target.resourceKind === "data" ? "data_tool" : target.resourceKind === "documents" ? "document_source" : target.resourceKind === "contexts" ? "context" : "mcp_tool", id: target.slug ? `${target.slug}.${target.tool}` : target.tool };
		case "data":
			return { type: "data_table", id: target.table };
		case "model":
			return { type: "model", id: target.model };
		case "destination":
			return { type: "destination", id: target.host.toLowerCase() };
		default:
			return target.resource;
	}
}

/** The on-behalf-of scope an action needs: its last segment when built in, else write (never read for an unknown verb). */
export function delegatedScopeOf(action: ActionId): ToolAction {
	const last = action.split(/[:.]/).pop() ?? "";
	return isToolAction(last) ? last : "write";
}

export type AuthzRequest = {
	target: AuthzTarget;
	/** The deployment environment the call runs in; "" when not said. */
	environment: string;
	delegator: Delegator | null;
};

export type Decision = {
	outcome: Outcome;
	reason: Reason;
	dimension: Dimension;
	/** A sentence for the agent or the person reading the log. */
	message: string;
	policyVersion: string;
	/** The grant or elevation that allowed it. */
	grantId?: string;
	elevationId?: string;
	/** A pending elevation for the same scope. */
	pendingElevationId?: string;
};

/** The environment label a call that names none is decided in. */
export const DEFAULT_ENVIRONMENT = "default";

export const LIMITS = {
	purpose: 500,
	listEntries: 100,
	entry: 200,
	justification: 1000,
	notes: 2000,
	reason: 500,
	maxSpendUsd: 1_000_000,
	minReviewDays: 7,
	maxReviewDays: 365,
	/** The longest an elevation may run. */
	maxElevationHours: 24 * 30,
	defaultElevationHours: 8,
	decisionsShown: 200,
	/** Decision log rows older than this are deleted by the daily job. */
	decisionRetentionDays: 400,
} as const;

export const agentAuthorizationHref = (agentId?: string) => (agentId ? `/agent-authorization?agent=${encodeURIComponent(agentId)}` : "/agent-authorization");
