/**
 * @jest-environment node
 *
 * SHIELD: agent authorization — enforcement at every point, end to end on an
 * in-memory store: the MCP gateway (tool and action scope, the kill switch,
 * on-behalf-of, request_access), the AI proxy's check API (models, spend,
 * destinations; agent token only) and the decision log (allow, deny and
 * needs-approval, with the reason, the policy version and both identities).
 * Then just-in-time elevation: separation of duties, a time-bound grant, and
 * the kill switch revoking everything at once. Tenancy throughout: another
 * environment's agent, tool or elevation is never reached.
 */
import { createFakeDb } from "../../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({ callRemoteTool: jest.fn(async () => ({ content: [{ type: "text", text: "ok" }], isError: false })), listRemoteTools: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/resources", () => ({
	remoteServerFor: jest.fn().mockResolvedValue({ url: "https://mcp.example", headers: {}, allowHttp: false, allowPrivateNetwork: false }),
	catalogOf: (row: { toolCatalog: unknown }) => (Array.isArray(row.toolCatalog) ? row.toolCatalog : []),
	apiTargetFor: jest.fn(),
	networkOf: () => ({ allowHttp: false, allowPrivateNetwork: false }),
}));
jest.mock("@/lib/platform/agent-gateway/documents", () => ({ DocumentAccessDenied: class extends Error {}, listFolder: jest.fn(), readDocument: jest.fn(), searchDocuments: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }) }));
jest.mock("@/lib/security/injection/gateway", () => ({
	...jest.requireActual("@/lib/security/injection/gateway"),
	gatewayInjectionPolicy: jest.fn(async () => ({ mode: "off" })),
	checkForInjection: jest.fn(async () => ({ action: "pass" })),
}));
jest.mock("@/lib/platform/sequence-policies/gateway", () => ({
	...jest.requireActual("@/lib/platform/sequence-policies/gateway"),
	checkGatewaySequence: jest.fn(async () => ({ action: "pass", eventId: null })),
	recordGatewayResult: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/data-gateway/store", () => ({ hasDataAccess: jest.fn(async () => false) }));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({ getApprovedModelsPolicy: jest.fn(async () => ({ enabled: false, providers: [], models: [] })) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));

import { hashAgentToken } from "@/lib/platform/agent-gateway/identity";
import { callRemoteTool } from "@/lib/platform/agent-gateway/mcp-client";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { POST as check } from "@/app/api/agent-authorization/check/route";
import { approverRefusal, decideElevation, onElevationRequested, ElevationError } from "@/lib/platform/agent-authorization/elevation";
import { killAgent, reinstateAgent, parseScopedGrant, AuthorizationError } from "@/lib/platform/agent-authorization/profiles";
import { submitReview, ReviewError } from "@/lib/platform/agent-authorization/review";
import { registerAgentIdentityResolver } from "@/lib/platform/agent-authorization/principal";

const TOKEN = "s360a_live-token-for-the-release-writer-0123456789";
const OTHER_TOKEN = "s360a_live-token-for-another-environment-0123456";
const AGENT = { id: "ag_release", name: "release-notes-writer", tenantId: "cfg_a" };
const OWNER = "user_owner";
const MEMBER = "user_member";
const VIEWER = "user_viewer";
const APPROVER = "user_approver";

function seed() {
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" }, { id: "proj_b", organisationId: "org_b" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	t("user").push({ id: OWNER, email: "owner@northwind.example" }, { id: MEMBER, email: "member@northwind.example" }, { id: VIEWER, email: "viewer@northwind.example" }, { id: APPROVER, email: "approver@northwind.example" });
	t("organisationUser").push(
		{ organisationId: "org_a", userId: OWNER, role: "member", roleId: null },
		{ organisationId: "org_a", userId: MEMBER, role: "member", roleId: null },
		{ organisationId: "org_a", userId: VIEWER, role: "viewer", roleId: null },
		{ organisationId: "org_a", userId: APPROVER, role: "compliance", roleId: null }
	);
	t("agentIdentity").push(
		{ id: AGENT.id, name: AGENT.name, databaseConfigId: "cfg_a", tokenHash: hashAgentToken(TOKEN), revokedAt: null, lastUsedAt: new Date() },
		{ id: "ag_other", name: "other-env-agent", databaseConfigId: "cfg_b", tokenHash: hashAgentToken(OTHER_TOKEN), revokedAt: null, lastUsedAt: new Date() }
	);
	t("toolResource").push(
		{ id: "res_github", databaseConfigId: "cfg_a", slug: "github", name: "GitHub", enabled: true, toolCatalog: [{ name: "list_pull_requests", description: "List PRs", inputSchema: { type: "object" } }, { name: "create_issue", description: "Open an issue", inputSchema: { type: "object" } }] },
		{ id: "res_other", databaseConfigId: "cfg_b", slug: "github", name: "GitHub (B)", enabled: true, toolCatalog: [{ name: "create_issue", description: "Open an issue", inputSchema: { type: "object" } }] }
	);
	t("agentGrant").push({ id: "g_read", databaseConfigId: "cfg_a", agentId: AGENT.id, resourceKind: "tool_resource", resourceId: "res_github", tools: [], allTools: true, scopes: [], actions: ["read"], purpose: "Read PRs", expiresAt: null, elevationId: null, createdAt: new Date(Date.now() - 86_400_000) });
	t("agentAuthorizationProfile").push({
		id: "prof_1",
		databaseConfigId: "cfg_a",
		agentId: AGENT.id,
		ownerUserId: OWNER,
		purpose: "Drafts release notes from merged pull requests.",
		riskTier: "low",
		models: ["gpt-4o-mini"],
		destinations: ["api.github.com"],
		dailySpendUsd: 1,
		monthlySpendUsd: 10,
		environments: ["production", "default"],
		requireKnownDelegator: false,
		elevationAllowed: true,
		reviewIntervalDays: 90,
		lastReviewedAt: null,
		reviewOverdueAlertedFor: null,
		killedAt: null,
		killedByUserId: null,
		killReason: "",
		createdAt: new Date(),
		updatedAt: new Date(),
	});
}

const call = (name: string, args: Record<string, unknown> = {}, context: Record<string, string> = {}) =>
	handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call_tool", arguments: { name, arguments: args } } }, { context }) as Promise<{
		result: { content: { text: string }[]; isError: boolean };
	}>;
const raw = (name: string, args: Record<string, unknown>, context: Record<string, string> = {}) =>
	handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { context }) as Promise<{ result: { content: { text: string }[]; isError: boolean } }>;
const decisions = () => fake.table("agentAuthorizationDecision");

beforeEach(() => {
	jest.clearAllMocks();
	seed();
});

describe("the MCP gateway", () => {
	it("runs a granted read, refuses a write the grant lacks, and logs both decisions with the policy version", async () => {
		const ok = await call("github.list_pull_requests");
		expect(ok.result.isError).toBe(false);
		const refused = await call("github.create_issue", { title: "x" });
		expect(refused.result.isError).toBe(true);
		expect(refused.result.content[0].text).toMatch(/does not include this action.*request_access/);
		expect(callRemoteTool).toHaveBeenCalledTimes(1);
		expect(decisions().map((d) => [d.point, d.target, d.action, d.outcome, d.reason])).toEqual([
			["mcp_gateway", "github.list_pull_requests", "read", "allow", "granted"],
			["mcp_gateway", "github.create_issue", "write", "needs_approval", "action_not_granted"],
		]);
		expect(decisions().every((d) => /^[0-9a-f]{12}$/.test(d.policyVersion) && d.databaseConfigId === "cfg_a")).toBe(true);
		// Names and codes only: never the arguments.
		expect(JSON.stringify(decisions())).not.toContain("title");
	});

	it("records both identities and takes the intersection when the agent acts for a person", async () => {
		fake.table("agentGrant")[0].actions = ["read", "write"];
		const forViewer = await call("github.create_issue", {}, { onBehalfOf: "viewer@northwind.example", environment: "production" });
		expect(forViewer.result.isError).toBe(true);
		const forMember = await call("github.create_issue", {}, { onBehalfOf: "member@northwind.example", environment: "production" });
		expect(forMember.result.isError).toBe(false);
		const forStranger = await call("github.list_pull_requests", {}, { onBehalfOf: "someone@elsewhere.example", environment: "production" });
		expect(forStranger.result.isError).toBe(false);
		const [viewer, member, stranger] = decisions();
		expect(viewer).toMatchObject({ outcome: "deny", reason: "delegator_not_permitted", onBehalfOfUserId: VIEWER, agentId: AGENT.id });
		expect(member).toMatchObject({ outcome: "allow", onBehalfOfUserId: MEMBER });
		// A person Shield360 does not know: a one-way reference, never the address.
		expect(stranger.onBehalfOfUserId).toBeNull();
		expect(stranger.onBehalfOfRef).toMatch(/^ref_[0-9a-f]{16}$/);
		expect(JSON.stringify(decisions())).not.toContain("someone@elsewhere.example");
	});

	it("refuses a run context the agent may not act in", async () => {
		const r = await call("github.list_pull_requests", {}, { environment: "staging" });
		expect(r.result.isError).toBe(true);
		expect(decisions()[0]).toMatchObject({ reason: "run_context", environment: "staging" });
	});

	it("lets the agent ask for a missing scope, once, and never across environments", async () => {
		const asked = await raw("request_access", { name: "github.create_issue", action: "write", justification: "Open follow-up issues for breaking changes.", hours: 4 });
		expect(asked.result.isError).toBe(false);
		const again = await raw("request_access", { name: "github.create_issue", action: "write", justification: "Open follow-up issues for breaking changes." });
		expect(JSON.parse(again.result.content[0].text).created).toBe(false);
		const elevations = fake.table("agentElevationRequest");
		expect(elevations).toHaveLength(1);
		// The accountable person is the owner: the agent itself never approves.
		expect(elevations[0]).toMatchObject({ requesterUserId: OWNER, resourceId: "res_github", tool: "create_issue", action: "write", requestedHours: 4, status: "submitted", databaseConfigId: "cfg_a" });
		expect(emitAlertEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "agent_authorization.elevation_requested", databaseConfigId: "cfg_a" }));
		const short = await raw("request_access", { name: "github.create_issue", justification: "x" });
		expect(short.result.isError).toBe(true);
		const unknown = await raw("request_access", { name: "nosuch.tool", justification: "Because it is needed today." });
		expect(unknown.result.isError).toBe(true);
		// Now the refused call points at the waiting request.
		await call("github.create_issue");
		expect(decisions().at(-1)).toMatchObject({ outcome: "needs_approval", elevationId: elevations[0].id });
	});
});

describe("just-in-time elevation", () => {
	async function ask() {
		await raw("request_access", { name: "github.create_issue", action: "write", justification: "Open follow-up issues for breaking changes.", hours: 2 });
		return fake.table("agentElevationRequest")[0];
	}

	it("refuses self-approval: the requester, the agent's owner, the person it acts for, and anyone without the permission", async () => {
		const e = await ask();
		await expect(decideElevation("cfg_a", e.id, { decision: "approve" }, { userId: OWNER, canApprove: true })).rejects.toThrow(/cannot approve/);
		await expect(decideElevation("cfg_a", e.id, { decision: "approve" }, { userId: MEMBER, canApprove: false })).rejects.toThrow(/does not allow/);
		expect(approverRefusal({ requesterUserId: "u1", onBehalfOfUserId: "u2" }, "u3", { userId: "u2", canApprove: true })?.status).toBe(403);
		expect(approverRefusal({ requesterUserId: "u1", onBehalfOfUserId: "u2" }, "u3", { userId: "u3", canApprove: true })?.status).toBe(403);
		expect(approverRefusal({ requesterUserId: "u1", onBehalfOfUserId: "u2" }, "u3", { userId: "u4", canApprove: true })).toBeNull();
		// Another environment's approver never finds it.
		await expect(decideElevation("cfg_b", e.id, { decision: "approve" }, { userId: APPROVER, canApprove: true })).rejects.toBeInstanceOf(ElevationError);
		expect(fake.table("agentElevationRequest")[0].status).toBe("submitted");
	});

	it("approves for a limited time: the agent may write until it lapses, then not; a second decision is refused", async () => {
		const seen: string[] = [];
		const off = onElevationRequested((_t, el) => void seen.push(el.id));
		const e = await ask();
		off();
		expect(seen).toEqual([e.id]);
		const approved = await decideElevation("cfg_a", e.id, { decision: "approve", hours: 1, riskRating: "low" }, { userId: APPROVER, canApprove: true });
		expect(approved.status).toBe("approved");
		expect(new Date(approved.grantExpiresAt!).getTime() - Date.now()).toBeLessThanOrEqual(3_600_000);
		// The standing grant is not widened: the elevation itself allows the write.
		expect(fake.table("agentGrant")[0].actions).toEqual(["read"]);
		expect((await call("github.create_issue")).result.isError).toBe(false);
		expect(decisions().at(-1)).toMatchObject({ outcome: "allow", reason: "granted_by_elevation", elevationId: e.id });
		await expect(decideElevation("cfg_a", e.id, { decision: "reject", reason: "changed my mind" }, { userId: APPROVER, canApprove: true })).rejects.toThrow(/already been decided/);
		// Lapsed.
		fake.table("agentElevationRequest")[0].grantExpiresAt = new Date(Date.now() - 1000);
		expect((await call("github.create_issue")).result.isError).toBe(true);
	});

	it("creates a grant that lapses with the elevation when the agent held none on the service", async () => {
		fake.tables.agentGrant = [];
		const e = await ask();
		await decideElevation("cfg_a", e.id, { decision: "approve" }, { userId: APPROVER, canApprove: true });
		const [grant] = fake.table("agentGrant");
		expect(grant).toMatchObject({ resourceId: "res_github", tools: ["create_issue"], actions: ["write"], elevationId: e.id });
		expect(grant.expiresAt).toEqual(fake.table("agentElevationRequest")[0].grantExpiresAt);
	});

	it("lets only the requester withdraw", async () => {
		const e = await ask();
		await expect(decideElevation("cfg_a", e.id, { decision: "withdraw" }, { userId: APPROVER, canApprove: true })).rejects.toThrow(/Only the person accountable/);
		expect((await decideElevation("cfg_a", e.id, { decision: "withdraw" }, { userId: OWNER, canApprove: false })).status).toBe("withdrawn");
	});
});

describe("the kill switch", () => {
	it("revokes the token, every grant, data authorization and elevation at once; reinstating gives nothing back", async () => {
		fake.table("dataAuthorization").push({ id: "da1", databaseConfigId: "cfg_a", agentId: AGENT.id, enabled: true, tables: ["orders"], clearClasses: [], maskedClasses: [], purposes: [], name: "x" });
		// SHIELD: agent model keys go with the switch too.
		fake.table("agentModelKey").push({ id: "mk1", databaseConfigId: "cfg_a", agentId: AGENT.id, revokedAt: null }, { id: "mk2", databaseConfigId: "cfg_b", agentId: AGENT.id, revokedAt: null });
		await raw("request_access", { name: "github.create_issue", action: "write", justification: "Open follow-up issues for breaking changes." });
		await expect(killAgent("cfg_a", AGENT.id, "u_admin", "")).rejects.toBeInstanceOf(AuthorizationError);
		await expect(killAgent("cfg_b", AGENT.id, "u_admin", "Leaked token")).rejects.toThrow(/No agent/);
		const result = await killAgent("cfg_a", AGENT.id, "u_admin", "Leaked token in a log");
		expect(result.revoked).toEqual({ grants: 1, dataAuthorizations: 1, mandates: 0, modelKeys: 1 });
		expect(fake.table("agentModelKey")[0].revokedAt).toBeInstanceOf(Date);
		expect(fake.table("agentModelKey")[1].revokedAt).toBeNull();
		expect(fake.table("agentIdentity")[0].revokedAt).toBeInstanceOf(Date);
		expect(fake.table("agentGrant")[0].expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
		expect(fake.table("dataAuthorization")[0].enabled).toBe(false);
		expect(fake.table("agentElevationRequest")[0].status).toBe("cancelled");
		expect(emitAlertEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "agent_authorization.kill_switch", severity: "critical" }));
		// Even if someone revives the token in Agent access, the switch holds.
		fake.table("agentIdentity")[0].revokedAt = null;
		fake.table("agentGrant")[0].expiresAt = null;
		const r = await call("github.list_pull_requests");
		expect(r.result.isError).toBe(true);
		expect(decisions().at(-1)).toMatchObject({ reason: "kill_switch", outcome: "deny" });
		expect(await reinstateAgent("cfg_a", AGENT.id, "u_admin")).toBe(true);
		expect(fake.table("dataAuthorization")[0].enabled).toBe(false);
	});
});

describe("the AI proxy's check API", () => {
	const ask = (body: unknown, token: string | null = TOKEN, headers: Record<string, string> = {}) =>
		check(new Request("http://localhost/api/agent-authorization/check", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), "X-Shield360-Environment": "production", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));

	it("needs the agent's own token and well-formed JSON", async () => {
		expect((await ask({ kind: "model", model: "gpt-4o-mini" }, null)).status).toBe(401);
		expect((await ask({ kind: "model", model: "gpt-4o-mini" }, "s360a_unknown")).status).toBe(401);
		expect((await ask("{not json")).status).toBe(400);
		expect((await ask({ kind: "teleport" })).status).toBe(400);
	});

	it("decides models against the list and counts allowed spend against the limit", async () => {
		expect(await (await ask({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0.6 })).json()).toMatchObject({ outcome: "allow", reason: "model_approved" });
		expect(await (await ask({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0.6 })).json()).toMatchObject({ outcome: "deny", reason: "daily_limit" });
		expect(await (await ask({ kind: "model", model: "o3", estimatedCostUsd: 0 })).json()).toMatchObject({ outcome: "needs_approval", reason: "model_not_approved" });
		const spent = decisions().filter((d) => d.dimension === "model" && d.outcome === "allow");
		expect(spent.map((d) => d.costUsd)).toEqual([0.6]);
		expect(decisions().every((d) => d.point === "ai_proxy")).toBe(true);
	});

	it("decides destinations with the action their method needs, in the agent's own environment only", async () => {
		expect(await (await ask({ kind: "destination", host: "api.github.com", method: "POST" })).json()).toMatchObject({ outcome: "allow" });
		expect(await (await ask({ kind: "destination", host: "pastebin.com", method: "POST" })).json()).toMatchObject({ outcome: "needs_approval", reason: "destination_not_approved" });
		// Another environment's agent is decided by its own (absent) profile, never this one's.
		expect(await (await ask({ kind: "destination", host: "api.github.com" }, OTHER_TOKEN)).json()).toMatchObject({ outcome: "deny", reason: "not_enrolled" });
		expect(decisions().filter((d) => d.agentId === "ag_other").every((d) => d.databaseConfigId === "cfg_b")).toBe(true);
	});

	it("accepts an external agent identity through a registered resolver", async () => {
		const off = registerAgentIdentityResolver({
			name: "test-oidc",
			resolve: async ({ headers }) => (headers.get("x-test-workload") === "spiffe://northwind/release" ? { ...AGENT, via: "test-oidc" } : null),
		});
		try {
			expect((await ask({ kind: "destination", host: "api.github.com" }, null, { "X-Test-Workload": "spiffe://northwind/release" })).status).toBe(200);
		} finally {
			off();
		}
		expect((await ask({ kind: "destination", host: "api.github.com" }, null, { "X-Test-Workload": "spiffe://northwind/release" })).status).toBe(401);
	});
});

describe("grants and reviews", () => {
	it("needs an action and a purpose on every new grant: default deny", () => {
		expect(() => parseScopedGrant({ resourceId: "res_github", allTools: true, purpose: "Read PRs" })).toThrow(AuthorizationError);
		expect(() => parseScopedGrant({ resourceId: "res_github", allTools: true, actions: ["read", "launch"], purpose: "Read PRs" })).toThrow(AuthorizationError);
		expect(() => parseScopedGrant({ resourceId: "res_github", allTools: true, actions: ["read"] })).toThrow(AuthorizationError);
		expect(() => parseScopedGrant({ resourceId: "res_github", allTools: true, actions: ["read"], purpose: "Read PRs", expiresAt: "2000-01-01" })).toThrow(AuthorizationError);
		// SHIELD: Shield Protect — every tool is said, never implied by naming none.
		expect(() => parseScopedGrant({ resourceId: "res_github", actions: ["read"], purpose: "Read PRs" })).toThrow(/every tool/);
		expect(parseScopedGrant({ resourceId: "res_github", tools: ["list_pull_requests"], actions: ["write", "read"], purpose: "Read PRs" })).toMatchObject({ allTools: false, tools: ["list_pull_requests"], actions: ["read", "write"] });
		expect(parseScopedGrant({ resourceId: "res_github", allTools: true, actions: ["read"], purpose: "Read PRs" })).toMatchObject({ allTools: true, tools: [] });
	});

	it("lets the owner or a reviewer attest, removes only this agent's grants, and restarts the clock", async () => {
		await expect(submitReview("cfg_a", AGENT.id, { removeGrantIds: [], notes: "" }, { userId: MEMBER, canReview: false })).rejects.toBeInstanceOf(ReviewError);
		fake.table("agentGrant").push({ id: "g_other", databaseConfigId: "cfg_b", agentId: "ag_other", resourceKind: "tool_resource", resourceId: "res_other", tools: [], allTools: true, actions: ["read"], expiresAt: null });
		await expect(submitReview("cfg_a", AGENT.id, { removeGrantIds: ["g_other"], notes: "" }, { userId: OWNER, canReview: false })).rejects.toThrow(/not this agent/);
		expect(fake.table("agentGrant")).toHaveLength(2);
		const review = await submitReview("cfg_a", AGENT.id, { removeGrantIds: ["g_read"], notes: "Unused." }, { userId: OWNER, canReview: false });
		expect(review).toMatchObject({ outcome: "changed", removedGrants: 1, reviewerUserId: OWNER });
		expect(review.policyVersion).toMatch(/^[0-9a-f]{12}$/);
		expect(fake.table("agentAuthorizationProfile")[0].lastReviewedAt).toBeInstanceOf(Date);
		expect(fake.table("agentGrant").map((g) => g.id)).toEqual(["g_other"]);
	});
});
