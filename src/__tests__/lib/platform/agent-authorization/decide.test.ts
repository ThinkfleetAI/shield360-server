/**
 * @jest-environment node
 *
 * SHIELD: agent authorization — the single decision function. Default deny in
 * every dimension; the kill switch and a revoked token first; the run
 * context; the intersection with the person an agent acts for; tool grants
 * and their action scopes and expiry; time-bound elevations; data classes;
 * approved models, the environment's list and spend limits (through the one
 * spend function); destinations; resource types plugged in by type; and a
 * policy version that changes with the policy.
 */
import { decide, hostListed, modelListed, policyVersion, registerResourceType } from "@/lib/platform/agent-authorization/decide";
import { checkAgentSpend } from "@/lib/platform/agent-authorization/spend";
import { actionOfMethod, actionOfTool } from "@/lib/platform/agent-authorization/actions";
import { delegatedActions } from "@/lib/platform/agent-authorization/delegation";
import { delegatedScopeOf, resourceRefOf, type AgentState, type AuthzRequest, type AuthzTarget, type Delegator, type ProfileView } from "@/lib/platform/agent-authorization/types";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

const NOW = new Date("2026-10-14T12:00:00.000Z");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

const profile = (patch: Partial<ProfileView> = {}): ProfileView => ({
	agentId: "ag1",
	ownerUserId: "owner_1",
	purpose: "Drafts release notes from merged pull requests.",
	riskTier: "medium",
	models: ["gpt-4o-mini", "claude-*"],
	destinations: ["api.github.com", "*.example.com"],
	dailySpendUsd: 5,
	monthlySpendUsd: 50,
	environments: ["production"],
	requireKnownDelegator: false,
	elevationAllowed: true,
	reviewIntervalDays: 90,
	lastReviewedAt: null,
	killedAt: null,
	killedByUserId: null,
	killReason: "",
	createdAt: NOW.toISOString(),
	updatedAt: NOW.toISOString(),
	...patch,
});

const state = (patch: Partial<AgentState> = {}): AgentState => ({
	agent: { id: "ag1", name: "release-notes-writer", tenantId: "cfg_a", revokedAt: null },
	profile: profile(),
	grants: [{ id: "g1", resourceKind: "tool_resource", resourceId: "res_github", slug: "github", tools: ["list_pull_requests", "create_issue"], allTools: false, actions: ["read"], purpose: "Read PRs", expiresAt: null, elevationId: null }],
	dataAuthorizations: [{ id: "d1", name: "Support", tables: ["customers"], clearClasses: ["public", "customer"], maskedClasses: ["pii"], purposes: ["customer support"], enabled: true }],
	elevations: [],
	pending: [],
	orgModels: null,
	spend: { todayUsd: 0, monthUsd: 0 },
	...patch,
});

const tool = (name: string, action: "read" | "write" | "delete" = "read", resourceId = "res_github"): AuthzTarget => ({ kind: "tool", resourceKind: "tool_resource", resourceId, slug: "github", tool: name, action });
const req = (target: AuthzTarget, extra: Partial<AuthzRequest> = {}): AuthzRequest => ({ target, environment: "production", delegator: null, ...extra });
const person = (actions: Delegator["actions"], userId: string | null = "user_b"): Delegator => ({ label: "b@northwind.example", userId, actions });

describe("default deny", () => {
	it("denies a tool, data, model and destination the agent holds nothing for", () => {
		const s = state({ grants: [], dataAuthorizations: [], profile: profile({ models: [], destinations: [], dailySpendUsd: null, monthlySpendUsd: null, elevationAllowed: false }) });
		expect(decide(s, req(tool("list_pull_requests")), NOW)).toMatchObject({ outcome: "deny", reason: "no_grant" });
		expect(decide(s, req({ kind: "data", table: "customers", dataClasses: [] }), NOW)).toMatchObject({ outcome: "deny", reason: "data_not_authorized" });
		expect(decide(s, req({ kind: "model", model: "gpt-4o", estimatedCostUsd: 0 }), NOW)).toMatchObject({ outcome: "deny", reason: "model_not_approved" });
		expect(decide(s, req({ kind: "destination", host: "api.github.com", action: "read" }), NOW)).toMatchObject({ outcome: "deny", reason: "destination_not_approved" });
	});

	it("denies a run context the profile does not list, and treats no context as 'default'", () => {
		expect(decide(state(), req(tool("list_pull_requests"), { environment: "staging" }), NOW)).toMatchObject({ outcome: "deny", reason: "run_context", dimension: "run_context" });
		expect(decide(state(), req(tool("list_pull_requests"), { environment: "" }), NOW).reason).toBe("run_context");
		expect(decide(state({ profile: profile({ environments: ["*"] }) }), req(tool("list_pull_requests"), { environment: "staging" }), NOW).outcome).toBe("allow");
		expect(decide(state({ profile: profile({ environments: [] }) }), req(tool("list_pull_requests")), NOW).reason).toBe("run_context");
	});

	it("denies models and destinations to an agent that is not enrolled, while its grants still decide its tools", () => {
		const s = state({ profile: null });
		expect(decide(s, req(tool("list_pull_requests"), { environment: "anything" }), NOW)).toMatchObject({ outcome: "allow", reason: "granted_unenrolled" });
		expect(decide(s, req(tool("create_issue", "write")), NOW)).toMatchObject({ outcome: "deny", reason: "action_not_granted" });
		expect(decide(s, req({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0 }), NOW)).toMatchObject({ outcome: "deny", reason: "not_enrolled" });
		expect(decide(s, req({ kind: "destination", host: "api.github.com", action: "read" }), NOW)).toMatchObject({ outcome: "deny", reason: "not_enrolled" });
	});

	it("denies a resource type nobody registered, and lets a registered one decide", () => {
		const target: AuthzTarget = { kind: "extension", resource: { type: "salesforce.object", id: "Account" }, action: "crm:read" };
		expect(decide(state(), req(target), NOW)).toMatchObject({ outcome: "deny", reason: "no_evaluator", dimension: "extension" });
		const off = registerResourceType("salesforce.object", (_s, t) => (t.resource.id === "Account" ? { allow: true } : { allow: false, elevatable: true }));
		try {
			expect(decide(state(), req(target), NOW)).toMatchObject({ outcome: "allow", reason: "granted_by_extension" });
			expect(decide(state(), req({ ...target, resource: { type: "salesforce.object", id: "Opportunity" } }), NOW)).toMatchObject({ outcome: "needs_approval", reason: "extension_denied" });
			// The kill switch and delegation still come first.
			expect(decide(state({ profile: profile({ killedAt: NOW.toISOString() }) }), req(target), NOW).reason).toBe("kill_switch");
			expect(decide(state(), req({ ...target, action: "crm:delete" }, { delegator: person(["read", "write"]) }), NOW).reason).toBe("delegator_not_permitted");
		} finally {
			off();
		}
		expect(decide(state(), req(target), NOW).reason).toBe("no_evaluator");
	});
});

describe("the kill switch and a revoked token", () => {
	it("deny everything, before any grant", () => {
		const killed = state({ profile: profile({ killedAt: iso(-HOUR) }) });
		for (const target of [tool("list_pull_requests"), { kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0 } as AuthzTarget, { kind: "data", table: "customers", dataClasses: [] } as AuthzTarget]) {
			expect(decide(killed, req(target), NOW)).toMatchObject({ outcome: "deny", reason: "kill_switch", dimension: "status" });
		}
		expect(decide(state({ agent: { id: "ag1", name: "x", tenantId: "cfg_a", revokedAt: iso(-HOUR) } }), req(tool("list_pull_requests")), NOW).reason).toBe("agent_revoked");
	});
});

describe("tools and action scopes", () => {
	it("allows only the actions a grant names, and only its tools", () => {
		expect(decide(state(), req(tool("list_pull_requests")), NOW)).toMatchObject({ outcome: "allow", reason: "granted", grantId: "g1" });
		expect(decide(state(), req(tool("create_issue", "write")), NOW)).toMatchObject({ outcome: "needs_approval", reason: "action_not_granted" });
		expect(decide(state(), req(tool("merge_pull_request", "write")), NOW).reason).toBe("no_grant");
		const all = state({ grants: [{ ...state().grants[0], tools: [], allTools: true }] });
		expect(decide(all, req(tool("merge_pull_request")), NOW).outcome).toBe("allow");
	});

	it("stops at a grant's expiry", () => {
		const s = state({ grants: [{ ...state().grants[0], expiresAt: iso(-1000) }] });
		expect(decide(s, req(tool("list_pull_requests")), NOW)).toMatchObject({ outcome: "needs_approval", reason: "grant_expired" });
		expect(decide(state({ grants: [{ ...state().grants[0], expiresAt: iso(HOUR) }] }), req(tool("list_pull_requests")), NOW).outcome).toBe("allow");
	});

	it("denies instead of asking when the profile turns elevation off, and points at a pending request", () => {
		expect(decide(state({ profile: profile({ elevationAllowed: false }) }), req(tool("create_issue", "write")), NOW)).toMatchObject({ outcome: "deny", reason: "action_not_granted" });
		const pending = state({ pending: [{ id: "el1", dimension: "tool", target: "github.create_issue", action: "write" }] });
		expect(decide(pending, req(tool("create_issue", "write")), NOW)).toMatchObject({ outcome: "needs_approval", pendingElevationId: "el1" });
	});

	it("allows an approved elevation until it lapses", () => {
		const elevation = { id: "el1", dimension: "tool" as const, resourceId: "res_github", tool: "create_issue", action: "write", target: "github.create_issue", expiresAt: iso(HOUR) };
		expect(decide(state({ elevations: [elevation] }), req(tool("create_issue", "write")), NOW)).toMatchObject({ outcome: "allow", reason: "granted_by_elevation", elevationId: "el1" });
		expect(decide(state({ elevations: [{ ...elevation, expiresAt: iso(-1) }] }), req(tool("create_issue", "write")), NOW).outcome).toBe("needs_approval");
		// Never for an agent that is not enrolled.
		expect(decide(state({ profile: null, elevations: [elevation] }), req(tool("create_issue", "write")), NOW).outcome).toBe("deny");
	});

	it("allows the data gateway's own tools only while a data authorization is enabled", () => {
		const data: AuthzTarget = { kind: "tool", resourceKind: "data", resourceId: "data", tool: "query", action: "read" };
		expect(decide(state(), req(data), NOW).outcome).toBe("allow");
		expect(decide(state({ dataAuthorizations: [] }), req(data), NOW).reason).toBe("data_not_authorized");
	});
});

describe("on behalf of a person", () => {
	it("is the intersection of the agent's grants and what the person may have an agent do", () => {
		const s = state({ grants: [{ ...state().grants[0], actions: ["read", "write"] }] });
		expect(decide(s, req(tool("create_issue", "write"), { delegator: person(["read", "write"]) }), NOW).outcome).toBe("allow");
		expect(decide(s, req(tool("create_issue", "write"), { delegator: person(["read"]) }), NOW)).toMatchObject({ outcome: "deny", reason: "delegator_not_permitted", dimension: "delegation" });
		// The person's permission never widens the agent's grant.
		expect(decide(state(), req(tool("create_issue", "write"), { delegator: person(["read", "write", "delete"]) }), NOW).reason).toBe("action_not_granted");
	});

	it("lets the agent's grants decide for a person Shield360 does not know, unless the profile requires a known one", () => {
		const unknown = person([], null);
		expect(decide(state(), req(tool("list_pull_requests"), { delegator: unknown }), NOW).outcome).toBe("allow");
		expect(decide(state({ profile: profile({ requireKnownDelegator: true }) }), req(tool("list_pull_requests"), { delegator: unknown }), NOW).reason).toBe("delegator_unknown");
	});

	it("reads the person's scopes from their role: a Viewer only reads, a Member reads and writes, an Auditor nothing", () => {
		const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
		expect(delegatedActions(role("viewer"))).toEqual(["read"]);
		expect(delegatedActions(role("member"))).toEqual(["read", "write"]);
		expect(delegatedActions(role("admin"))).toEqual(["read", "write", "delete"]);
		expect(delegatedActions(["*"])).toEqual(["read", "write", "delete"]);
		expect(delegatedActions(role("auditor"))).toEqual([]);
	});
});

describe("data", () => {
	it("allows the classes an authorization releases clear or masked, for its tables and purposes", () => {
		expect(decide(state(), req({ kind: "data", table: "customers", dataClasses: ["customer", "pii"], purpose: "customer support" }), NOW).outcome).toBe("allow");
		expect(decide(state(), req({ kind: "data", table: "customers", dataClasses: ["financial"] }), NOW).reason).toBe("data_class_not_authorized");
		expect(decide(state(), req({ kind: "data", table: "customers", dataClasses: [], purpose: "marketing" }), NOW).reason).toBe("data_class_not_authorized");
		expect(decide(state({ dataAuthorizations: [{ ...state().dataAuthorizations[0], enabled: false }] }), req({ kind: "data", table: "customers", dataClasses: [] }), NOW).reason).toBe("data_not_authorized");
	});
});

describe("models and spend", () => {
	const model = (name: string, cost = 0, provider?: string): AuthzTarget => ({ kind: "model", model: name, estimatedCostUsd: cost, provider });

	it("allows a listed model (patterns, provider prefixes) within the environment's list", () => {
		expect(decide(state(), req(model("claude-haiku-4-5")), NOW).reason).toBe("model_approved");
		expect(decide(state(), req(model("anthropic/claude-haiku-4-5")), NOW).outcome).toBe("allow");
		expect(decide(state(), req(model("gpt-4.1")), NOW)).toMatchObject({ outcome: "needs_approval", reason: "model_not_approved" });
		const org = state({ orgModels: { enabled: true, providers: ["openai"], models: ["gpt-4o-mini"] } });
		expect(decide(org, req(model("claude-haiku-4-5", 0, "anthropic")), NOW).reason).toBe("model_not_on_org_list");
		expect(decide(org, req(model("gpt-4o-mini", 0, "openai")), NOW).outcome).toBe("allow");
	});

	it("holds the daily and monthly limits, and denies spend with no limit at all", () => {
		expect(decide(state({ spend: { todayUsd: 4.9, monthUsd: 10 } }), req(model("gpt-4o-mini", 0.2)), NOW)).toMatchObject({ outcome: "deny", reason: "daily_limit", dimension: "spend" });
		expect(decide(state({ spend: { todayUsd: 0, monthUsd: 49.9 } }), req(model("gpt-4o-mini", 0.2)), NOW).reason).toBe("monthly_limit");
		expect(decide(state({ profile: profile({ dailySpendUsd: null, monthlySpendUsd: null }) }), req(model("gpt-4o-mini")), NOW).reason).toBe("no_spend_limit");
		expect(decide(state({ spend: { todayUsd: 4.8, monthUsd: 10 } }), req(model("gpt-4o-mini", 0.2)), NOW).outcome).toBe("allow");
	});

	it("is one spend function, shared", () => {
		expect(checkAgentSpend({ dailyUsd: null, monthlyUsd: null }, { todayUsd: 0, monthUsd: 0 }, 0)).toEqual({ allowed: false, reason: "no_spend_limit" });
		// A negative, missing or non-numeric cost is unknown, never free.
		expect(checkAgentSpend({ dailyUsd: 1, monthlyUsd: null }, { todayUsd: 0.5, monthUsd: 0 }, -10)).toEqual({ allowed: false, reason: "cost_unknown" });
		expect(checkAgentSpend({ dailyUsd: 1, monthlyUsd: null }, { todayUsd: 0.5, monthUsd: 0 }, null)).toEqual({ allowed: false, reason: "cost_unknown" });
		expect(checkAgentSpend({ dailyUsd: 1, monthlyUsd: null }, { todayUsd: 0.5, monthUsd: 0 }, Number.NaN)).toEqual({ allowed: false, reason: "cost_unknown" });
		// A price Shield360 knows to be zero is known.
		expect(checkAgentSpend({ dailyUsd: 1, monthlyUsd: null }, { todayUsd: 0.5, monthUsd: 0 }, 0)).toEqual({ allowed: true });
		expect(checkAgentSpend({ dailyUsd: null, monthlyUsd: 1 }, { todayUsd: 0, monthUsd: 0.9 }, 0.2)).toEqual({ allowed: false, reason: "monthly_limit" });
	});
});

describe("destinations", () => {
	it("matches exact hosts and subdomain wildcards, never the wildcard's apex or a look-alike", () => {
		expect(hostListed(["*.example.com"], "api.example.com")).toBe(true);
		expect(hostListed(["*.example.com"], "example.com")).toBe(false);
		expect(hostListed(["*.example.com"], "evil-example.com")).toBe(false);
		expect(hostListed(["api.github.com"], "API.GitHub.com.")).toBe(true);
		expect(modelListed(["claude-*"], "claude-x")).toBe(true);
		expect(decide(state(), req({ kind: "destination", host: "uploads.example.com", action: "write" }), NOW).outcome).toBe("allow");
		expect(decide(state(), req({ kind: "destination", host: "pastebin.com", action: "write" }), NOW).reason).toBe("destination_not_approved");
	});
});

describe("identifiers and versions", () => {
	it("names every target as a typed resource, and maps namespaced actions to a scope", () => {
		expect(resourceRefOf(tool("create_issue", "write"))).toEqual({ type: "mcp_tool", id: "github.create_issue" });
		expect(resourceRefOf({ kind: "extension", resource: { type: "spiffe.workload", id: "x" }, action: "read" })).toEqual({ type: "spiffe.workload", id: "x" });
		expect(delegatedScopeOf("crm:delete")).toBe("delete");
		expect(delegatedScopeOf("crm:export")).toBe("write");
		expect(delegatedScopeOf("read")).toBe("read");
	});

	it("classifies a tool's action from its annotations, HTTP method, then name — unknown is never read", () => {
		expect(actionOfTool({ name: "list_issues" })).toBe("read");
		expect(actionOfTool({ name: "delete_repository" })).toBe("delete");
		expect(actionOfTool({ name: "create_issue" })).toBe("write");
		expect(actionOfTool({ name: "frobnicate" })).toBe("write");
		expect(actionOfTool({ name: "get_x", annotations: { destructiveHint: true } })).toBe("delete");
		expect(actionOfTool({ name: "run", annotations: { readOnlyHint: true } })).toBe("read");
		expect(actionOfTool({ name: "list", http: { method: "POST" } })).toBe("write");
		expect(actionOfMethod("DELETE")).toBe("delete");
		expect(actionOfMethod(undefined)).toBe("read");
	});

	it("changes the policy version when the policy changes, and only then", () => {
		const v = policyVersion(state());
		expect(v).toMatch(/^[0-9a-f]{12}$/);
		expect(policyVersion(state())).toBe(v);
		expect(policyVersion(state({ spend: { todayUsd: 3, monthUsd: 3 } }))).toBe(v);
		expect(policyVersion(state({ grants: [{ ...state().grants[0], actions: ["read", "write"] }] }))).not.toBe(v);
		expect(policyVersion(state({ profile: profile({ killedAt: NOW.toISOString() }) }))).not.toBe(v);
		expect(decide(state(), req(tool("list_pull_requests")), NOW).policyVersion).toBe(v);
	});
});

describe("security review hardening", () => {
	const model = (name: string, cost: number | null = 0.01, provider?: string): AuthzTarget => ({ kind: "model", model: name, estimatedCostUsd: cost, provider });

	it("never counts a missing cost as free when a limit exists", () => {
		expect(decide(state(), req(model("gpt-4o-mini", null)), NOW)).toMatchObject({ outcome: "deny", reason: "cost_unknown", dimension: "spend" });
		expect(decide(state(), req(model("gpt-4o-mini", 0.01)), NOW).outcome).toBe("allow");
	});

	it("denies every model call when the environment's approved-model list cannot be read", () => {
		const s = state({ orgModels: { enabled: true, providers: [], models: [], unavailable: true } });
		expect(decide(s, req(model("gpt-4o-mini")), NOW)).toMatchObject({ outcome: "deny", reason: "org_list_unavailable" });
	});

	it("needs the call's provider when the environment's list names providers", () => {
		const org = state({ orgModels: { enabled: true, providers: ["openai"], models: [] } });
		expect(decide(org, req(model("gpt-4o-mini")), NOW).reason).toBe("model_not_on_org_list");
		expect(decide(org, req(model("gpt-4o-mini", 0.01, "openai")), NOW).outcome).toBe("allow");
		expect(decide(org, req(model("openai/gpt-4o-mini")), NOW).outcome).toBe("allow");
		// A prefix and a provider that disagree match neither the agent's bare names nor any provider list.
		expect(decide(org, req(model("openai/gpt-4o-mini", 0.01, "acme")), NOW).outcome).not.toBe("allow");
		const listedByName = state({ profile: profile({ models: ["openai/gpt-4o-mini"] }), orgModels: { enabled: true, providers: ["openai"], models: [] } });
		expect(decide(listedByName, req(model("openai/gpt-4o-mini", 0.01, "acme")), NOW).outcome).not.toBe("allow");
	});

	it("matches a provider-qualified pattern only for that provider, and a bare one never across a contradicted provider", () => {
		expect(modelListed(["openai/gpt-4o"], "gpt-4o", "openai")).toBe(true);
		expect(modelListed(["openai/gpt-4o"], "openai/gpt-4o")).toBe(true);
		expect(modelListed(["openai/gpt-4o"], "evil/gpt-4o")).toBe(false);
		expect(modelListed(["openai/gpt-4o"], "gpt-4o")).toBe(false);
		expect(modelListed(["openai/gpt-4o"], "gpt-4o", "acme")).toBe(false);
		expect(modelListed(["anthropic/*"], "claude-x", "anthropic")).toBe(true);
		expect(modelListed(["gpt-4o"], "openrouter/gpt-4o")).toBe(true);
		expect(modelListed(["gpt-4o"], "openai/gpt-4o", "acme")).toBe(false);
	});

	it("matches elevations literally: a pattern stored as a target never widens a decision", () => {
		const until = iso(HOUR);
		const elevated = (dimension: "model" | "destination", target: string, action = "") =>
			state({ profile: profile({ models: [], destinations: [] }), elevations: [{ id: "e1", dimension, resourceId: null, tool: null, action, target, expiresAt: until }] });
		expect(decide(elevated("model", "o3"), req(model("o3")), NOW).outcome).toBe("allow");
		expect(decide(elevated("model", "*"), req(model("o3")), NOW).outcome).not.toBe("allow");
		expect(decide(elevated("model", "o*"), req(model("o3")), NOW).outcome).not.toBe("allow");
		expect(decide(elevated("destination", "api.example.com", "write"), req({ kind: "destination", host: "API.example.com.", action: "write" }), NOW).outcome).toBe("allow");
		expect(decide(elevated("destination", "*.example.com", "write"), req({ kind: "destination", host: "api.example.com", action: "write" }), NOW).outcome).not.toBe("allow");
	});

	it("changes the policy version when a data authorization's purposes change", () => {
		const v = policyVersion(state());
		expect(policyVersion(state({ dataAuthorizations: [{ ...state().dataAuthorizations[0], purposes: ["marketing"] }] }))).not.toBe(v);
	});

	it("classifies by name as read only when the whole name only reads", () => {
		expect(actionOfTool({ name: "get_issue" })).toBe("read");
		expect(actionOfTool({ name: "searchCode" })).toBe("read");
		expect(actionOfTool({ name: "get_and_update_record" })).toBe("write");
		expect(actionOfTool({ name: "list_and_send_report" })).toBe("write");
		expect(actionOfTool({ name: "export_customers" })).toBe("write");
		expect(actionOfTool({ name: "read_then_fix_config" })).toBe("write");
		expect(actionOfTool({ name: "searchAndPostComment" })).toBe("write");
		expect(actionOfTool({ name: "list_then_delete_branches" })).toBe("delete");
		expect(actionOfTool({ name: "status" })).toBe("write");
		expect(actionOfTool({ name: "download_file" })).toBe("write");
		// A server's annotations decide first.
		expect(actionOfTool({ name: "update_cache", annotations: { readOnlyHint: true } })).toBe("read");
		expect(actionOfTool({ name: "get_x", annotations: { readOnlyHint: false } })).toBe("read");
	});
});
