/**
 * @jest-environment node
 *
 * SHIELD: agent authorization — the security review's findings, end to end on
 * the in-memory store: spend counted atomically and fail-closed, priced by
 * Shield360 rather than the agent; the on-behalf-of header asserted, never
 * accountable; elevations named literally; request_access rate-limited and
 * capped; approval and the kill switch serialized; MCP annotations deciding
 * a tool's action; a killed agent's token not rotated back; an unenrolled
 * agent killed for good.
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
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
jest.mock("@/lib/platform/otlp/enrich/pricing", () => ({
	priceTableFor: jest.fn(async () => [{ modelId: "gpt-4o-mini", provider: "openai", input: 0.15, output: 0.6, cacheRead: 0.075, cacheWrite: 0 }]),
}));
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
import { POST as checkRoute } from "@/app/api/agent-authorization/check/route";
import { approverRefusal, decideElevation, parseElevationAsk, requestElevation, ElevationError, MAX_OPEN_AGENT_REQUESTS } from "@/lib/platform/agent-authorization/elevation";
import { killAgent } from "@/lib/platform/agent-authorization/profiles";
import { rotateAgentToken } from "@/lib/platform/agent-gateway/identity";
import { toolTarget } from "@/lib/platform/agent-authorization/enforce";
import { MAX_BATCH } from "@/lib/platform/agent-gateway/server";
import { REQUEST_ACCESS_PER_HOUR } from "@/lib/platform/agent-authorization/gateway";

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
	mockConsume.mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 });
	seed();
	fake.table("agentIdentity")[0].createdByUserId = "user_creator";
	fake.table("agentAuthorizationProfile")[0].createdByUserId = "user_enroller";
	fake.db.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(fake.db));
});

const check = (body: unknown) =>
	checkRoute(new Request("http://localhost/api/agent-authorization/check", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, "X-Shield360-Environment": "production" }, body: JSON.stringify(body) }));
const lockTaken = () => fake.db.$executeRaw.mock.calls.some((c: unknown[]) => String((c[0] as string[]).join("?")).includes("pg_advisory_xact_lock"));

describe("spend: priced by Shield360, counted atomically, failing closed", () => {
	it("refuses a model call with no cost, and prices one from its tokens rather than trusting the agent", async () => {
		expect(await (await check({ kind: "model", model: "gpt-4o-mini" })).json()).toMatchObject({ outcome: "deny", reason: "cost_unknown" });
		expect(await (await check({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0 })).json()).toMatchObject({ outcome: "deny", reason: "cost_unknown" });
		// 1M input tokens at $0.15/M and 1M output at $0.60/M: $0.75, whatever the agent says.
		const priced = await (await check({ kind: "model", model: "gpt-4o-mini", provider: "openai", inputTokens: 1_000_000, maxOutputTokens: 1_000_000, estimatedCostUsd: 0.0001 })).json();
		expect(priced).toMatchObject({ outcome: "allow", countedCostUsd: 0.75 });
		expect(decisions().filter((d) => d.outcome === "allow").map((d) => d.costUsd)).toEqual([0.75]);
		// The next one would pass the $1 daily limit on Shield360's price.
		expect(await (await check({ kind: "model", model: "gpt-4o-mini", inputTokens: 1_000_000, maxOutputTokens: 1_000_000, estimatedCostUsd: 0.0001 })).json()).toMatchObject({ outcome: "deny", reason: "daily_limit" });
		expect((await check({ kind: "model", model: "gpt-4o-mini", inputTokens: -1 })).status).toBe(400);
	});

	it("decides and records under the agent's lock, so calls at once cannot both pass a limit", async () => {
		// Serialize transactions as the advisory lock does in Postgres.
		let chain: Promise<unknown> = Promise.resolve();
		fake.db.$transaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => {
			const run = chain.then(() => fn(fake.db));
			chain = run.catch(() => undefined);
			return run;
		});
		const answers = await Promise.all([check({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0.6 }), check({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0.6 })]);
		const outcomes = (await Promise.all(answers.map((a) => a.json()))).map((a: { outcome: string }) => a.outcome).sort();
		expect(outcomes).toEqual(["allow", "deny"]);
		expect(lockTaken()).toBe(true);
		expect(decisions().filter((d) => d.outcome === "allow")).toHaveLength(1);
	});

	it("denies an allowed call whose spend could not be recorded", async () => {
		fake.db.agentAuthorizationDecision.create.mockRejectedValueOnce(new Error("connection reset"));
		expect(await (await check({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0.1 })).json()).toMatchObject({ outcome: "deny", reason: "spend_unrecorded" });
		expect(decisions().filter((d) => d.outcome === "allow")).toHaveLength(0);
		expect(decisions().at(-1)).toMatchObject({ outcome: "deny", reason: "spend_unrecorded", costUsd: 0 });
	});

	it("sees a kill switch pulled after the state was read", async () => {
		const realTx = fake.db.$transaction.getMockImplementation();
		fake.db.$transaction.mockImplementationOnce(async (fn: (tx: unknown) => unknown) => {
			fake.table("agentAuthorizationProfile")[0].killedAt = new Date();
			return realTx!(fn);
		});
		expect(await (await check({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0.1 })).json()).toMatchObject({ outcome: "deny", reason: "kill_switch" });
	});

	it("denies when the approved-model list cannot be read", async () => {
		const { getApprovedModelsPolicy } = jest.requireMock("@/lib/platform/governance/approved-models-policy");
		getApprovedModelsPolicy.mockRejectedValueOnce(new Error("timeout"));
		expect(await (await check({ kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0.1 })).json()).toMatchObject({ outcome: "deny", reason: "org_list_unavailable" });
	});
});

describe("on behalf of: asserted, never accountable", () => {
	const askFor = (person: string) =>
		raw("request_access", { name: "github.create_issue", action: "write", justification: "Open follow-up issues for breaking changes." }, { onBehalfOf: person });

	it("makes the owner the requester and keeps the named person apart, unverified", async () => {
		await askFor("approver@northwind.example");
		const [e] = fake.table("agentElevationRequest");
		expect(e).toMatchObject({ requesterUserId: OWNER, onBehalfOfUserId: null, onBehalfOfAssertedUserId: APPROVER });
		// The person named cannot approve it, nor can the agent's creator or enroller.
		await expect(decideElevation("cfg_a", e.id, { decision: "approve" }, { userId: APPROVER, canApprove: true })).rejects.toThrow(/cannot approve/);
		await expect(decideElevation("cfg_a", e.id, { decision: "approve" }, { userId: "user_creator", canApprove: true })).rejects.toThrow(/cannot approve/);
		await expect(decideElevation("cfg_a", e.id, { decision: "approve" }, { userId: "user_enroller", canApprove: true })).rejects.toThrow(/cannot approve/);
		// A token holder naming someone else cannot then approve as themselves, if they are close to the agent.
		expect(approverRefusal({ requesterUserId: OWNER, onBehalfOfUserId: null, onBehalfOfAssertedUserId: MEMBER }, [OWNER, "user_creator"], { userId: "user_creator", canApprove: true })?.status).toBe(403);
		expect((await decideElevation("cfg_a", e.id, { decision: "approve" }, { userId: "user_other", canApprove: true })).status).toBe("approved");
	});

	it("prefers a verified person when the caller proved one", async () => {
		const { elevation } = await requestElevation(
			"cfg_a",
			AGENT.id,
			{ dimension: "model", target: "o3", action: "", justification: "Needs a reasoning model for the release.", hours: 1 },
			{ via: "agent", delegator: { label: MEMBER, userId: MEMBER, actions: ["read"], verified: true } }
		);
		expect(elevation).toMatchObject({ requesterUserId: MEMBER, onBehalfOfUserId: MEMBER, onBehalfOfAssertedUserId: null });
	});
});

describe("elevations name one thing", () => {
	it("refuses patterns and wildcards in what is asked for", () => {
		const ask = (dimension: string, target: string) => parseElevationAsk({ dimension, target, action: dimension === "model" ? "" : "read", justification: "Needed for the release this week." });
		for (const [d, t] of [["model", "*"], ["model", "claude-*"], ["model", "gpt-4?"], ["destination", "*.example.com"], ["destination", "*"], ["destination", "a(b).com"], ["tool", "github.*"], ["tool", "*"], ["tool", "github.create_[a-z]+"]]) {
			expect(ask(d, t)[0]).toBeTruthy();
		}
		expect(ask("model", "anthropic/claude-sonnet-4-5")[0]).toBeNull();
		expect(ask("destination", "API.Example.com.")[1]?.target).toBe("api.example.com");
		expect(ask("tool", "github.create_issue")[0]).toBeNull();
	});
});

describe("request_access: rate-limited and capped", () => {
	it("checks the per-agent hourly limit before anything is filed", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 30 * 60_000 });
		const r = await raw("request_access", { name: "github.create_issue", action: "write", justification: "Open follow-up issues for breaking changes." });
		expect(r.result.isError).toBe(true);
		expect(r.result.content[0].text).toMatch(/Too many access requests.*30 minutes/);
		expect(fake.table("agentElevationRequest")).toHaveLength(0);
		expect(mockConsume).toHaveBeenCalledWith(`agent-authz:request-access:${AGENT.id}`, REQUEST_ACCESS_PER_HOUR, 3_600_000);
	});

	it("refuses more open requests than the cap", async () => {
		for (let i = 0; i < MAX_OPEN_AGENT_REQUESTS; i++) {
			fake.table("agentElevationRequest").push({ id: `el_${i}`, databaseConfigId: "cfg_a", agentId: AGENT.id, status: "submitted", dimension: "model", target: `model-${i}`, action: "", requesterUserId: OWNER, createdAt: new Date() });
		}
		const r = await raw("request_access", { name: "github.create_issue", action: "write", justification: "Open follow-up issues for breaking changes." });
		expect(r.result.isError).toBe(true);
		expect(r.result.content[0].text).toMatch(/already has 20 access requests waiting/);
	});

	it("refuses a JSON-RPC batch larger than the cap, whole", async () => {
		const one = { jsonrpc: "2.0", method: "tools/call", params: { name: "request_access", arguments: { name: "github.create_issue", justification: "Open follow-up issues for breaking changes." } } };
		const answer = (await handleGatewayMessage(AGENT, Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ ...one, id: i })))) as { error: { code: number } };
		expect(answer.error.code).toBe(-32600);
		expect(fake.table("agentElevationRequest")).toHaveLength(0);
		expect(mockConsume).not.toHaveBeenCalled();
	});
});

describe("approval and the kill switch never interleave", () => {
	async function ask() {
		await raw("request_access", { name: "github.create_issue", action: "write", justification: "Open follow-up issues for breaking changes.", hours: 2 });
		return fake.table("agentElevationRequest")[0];
	}

	it("re-reads the kill switch under the agent's lock before approving", async () => {
		const e = await ask();
		fake.db.$transaction.mockImplementationOnce(async (fn: (tx: unknown) => unknown) => {
			// The kill committed while the approval waited for the lock.
			fake.table("agentAuthorizationProfile")[0].killedAt = new Date();
			return fn(fake.db);
		});
		await expect(decideElevation("cfg_a", e.id, { decision: "approve" }, { userId: APPROVER, canApprove: true })).rejects.toThrow(/kill switch/);
		expect(fake.table("agentElevationRequest")[0].status).toBe("submitted");
		expect(lockTaken()).toBe(true);
	});

	it("takes the same lock to kill", async () => {
		await killAgent("cfg_a", AGENT.id, APPROVER, "Leaked token in a log");
		expect(lockTaken()).toBe(true);
	});

	it("renews a lapsed grant for an approved elevation, so the tool is usable again", async () => {
		fake.table("agentGrant")[0].expiresAt = new Date(Date.now() - 60_000);
		const e = await ask();
		await decideElevation("cfg_a", e.id, { decision: "approve", hours: 1 }, { userId: APPROVER, canApprove: true });
		const [grant] = fake.table("agentGrant");
		expect(grant).toMatchObject({ id: "g_read", tools: ["create_issue"], actions: ["write"], elevationId: e.id });
		expect(grant.expiresAt).toEqual(fake.table("agentElevationRequest")[0].grantExpiresAt);
		expect(fake.table("agentElevationRequest")[0].grantId).toBe("g_read");
		expect((await call("github.create_issue")).result.isError).toBe(false);
	});
});

describe("the kill switch holds", () => {
	it("refuses to rotate a killed agent's token", async () => {
		fake.table("agentIdentity")[0].createdByUserId = OWNER;
		await killAgent("cfg_a", AGENT.id, APPROVER, "Leaked token in a log");
		await expect(rotateAgentToken("cfg_a", AGENT.id)).rejects.toMatchObject({ status: 409 });
		expect(fake.table("agentIdentity")[0].revokedAt).toBeInstanceOf(Date);
	});

	it("records the switch for an agent that was never enrolled", async () => {
		fake.tables.agentAuthorizationProfile = [];
		await killAgent("cfg_a", AGENT.id, APPROVER, "Leaked token in a log");
		const [profile] = fake.table("agentAuthorizationProfile");
		expect(profile).toMatchObject({ agentId: AGENT.id, ownerUserId: "user_creator", killedByUserId: APPROVER, elevationAllowed: false, databaseConfigId: "cfg_a" });
		expect(profile.killedAt).toBeInstanceOf(Date);
		await expect(rotateAgentToken("cfg_a", AGENT.id)).rejects.toMatchObject({ status: 409 });
		// Even with the token revived by hand, the gateway refuses it.
		fake.table("agentIdentity")[0].revokedAt = null;
		fake.table("agentGrant")[0].expiresAt = null;
		await call("github.list_pull_requests");
		expect(decisions().at(-1)).toMatchObject({ outcome: "deny", reason: "kill_switch" });
	});
});

describe("MCP annotations decide a tool's action", () => {
	it("are plumbed from the catalog to the decision", async () => {
		expect(toolTarget({ name: "github.update_cache", source: { kind: "mcp", resourceId: "res_github", remoteName: "update_cache", annotations: { readOnlyHint: true } } }).action).toBe("read");
		expect(toolTarget({ name: "github.get_page", source: { kind: "mcp", resourceId: "res_github", remoteName: "get_page", annotations: { destructiveHint: true } } }).action).toBe("delete");
		fake.table("toolResource")[0].toolCatalog.push(
			{ name: "refresh_index", description: "Reads only", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
			{ name: "get_and_update_record", description: "Writes", inputSchema: { type: "object" } }
		);
		expect((await call("github.refresh_index")).result.isError).toBe(false);
		expect((await call("github.get_and_update_record")).result.isError).toBe(true);
		expect(decisions().map((d) => [d.target, d.action, d.outcome])).toEqual([
			["github.refresh_index", "read", "allow"],
			["github.get_and_update_record", "write", "needs_approval"],
		]);
	});
});
