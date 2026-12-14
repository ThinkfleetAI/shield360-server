/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		agentIdentity: { findMany: jest.fn() },
		toolResource: { findMany: jest.fn() },
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));

import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { AgentInput, assessAccess, CallInput, grantedToolName, leastPrivilege } from "@/lib/platform/agent-gateway/least-privilege";

const NOW = new Date("2026-09-27T00:00:00Z");
const OLD = new Date("2026-05-01T00:00:00Z");
const names = new Map([["res-gh", "GitHub"]]);

const agent = (overrides: Partial<AgentInput> = {}): AgentInput => ({
	id: "a1",
	name: "release-bot",
	createdAt: OLD,
	lastUsedAt: new Date("2026-09-25T00:00:00Z"),
	grants: [{ id: "g1", resourceKind: "tool_resource", resourceId: "res-gh", tools: ["create_issue", "list_issues"], createdAt: OLD }],
	...overrides,
});

const call = (overrides: Partial<CallInput> = {}): CallInput => ({
	agentId: "a1",
	resourceKind: "tool_resource",
	resourceId: "res-gh",
	tool: "github.create_issue",
	lastAt: "2026-09-25 10:00:00",
	...overrides,
});

describe("reading a called tool's granted name", () => {
	it("drops the service slug the gateway prefixes", () => {
		expect(grantedToolName("github.create_issue")).toBe("create_issue");
		expect(grantedToolName("github.repos.list")).toBe("repos.list");
		expect(grantedToolName("bare")).toBe("bare");
	});
});

describe("granted against used", () => {
	it("reports nothing when every granted tool was called", () => {
		const calls = [call(), call({ tool: "github.list_issues" })];
		expect(assessAccess([agent()], calls, names, NOW)).toEqual([]);
	});

	it("names the tools on a grant that were never called", () => {
		const [finding] = assessAccess([agent()], [call()], names, NOW);
		expect(finding).toMatchObject({ issue: "unused-tools", resourceName: "GitHub", tools: ["list_issues"], lastUsedAt: "2026-09-25T10:00:00.000Z" });
	});

	it("suggests narrowing a grant to every tool down to the ones called", () => {
		const everything = agent({ grants: [{ ...agent().grants[0], tools: [], allTools: true }] });
		const [finding] = assessAccess([everything], [call(), call({ tool: "github.create_issue" })], names, NOW);
		expect(finding).toMatchObject({ issue: "all-tools", tools: ["create_issue"] });
	});

	it("reports a grant nothing was called on", () => {
		const two = agent({
			grants: [...agent().grants, { id: "g2", resourceKind: "documents", resourceId: "drive-1", tools: [], createdAt: OLD }],
		});
		const findings = assessAccess([two], [call(), call({ tool: "github.list_issues" })], names, NOW);
		expect(findings).toEqual([expect.objectContaining({ issue: "unused-grant", grantId: "g2", resourceName: "drive-1", lastUsedAt: null })]);
	});

	it("counts any context call as use of a contexts grant, since calls do not say which context", () => {
		const ctx = agent({ grants: [{ id: "g3", resourceKind: "contexts", resourceId: "ctx-9", tools: [], createdAt: OLD }] });
		expect(assessAccess([ctx], [call({ resourceKind: "contexts", resourceId: "", tool: "contexts.read" })], names, NOW)).toEqual([]);
	});

	it("reports an idle agent once, instead of each of its grants", () => {
		const idle = agent({ lastUsedAt: new Date("2026-03-01T00:00:00Z") });
		const findings = assessAccess([idle], [], names, NOW);
		expect(findings).toEqual([{ agentId: "a1", agentName: "release-bot", issue: "idle-agent", lastUsedAt: "2026-03-01T00:00:00.000Z" }]);
	});

	it("counts a recent call as use even when the token's last-used date lags", () => {
		const lagging = agent({ lastUsedAt: null });
		const findings = assessAccess([lagging], [call(), call({ tool: "github.list_issues" })], names, NOW);
		expect(findings).toEqual([]);
	});

	it("gives a new agent and a new grant time to be used", () => {
		const fresh = agent({
			createdAt: new Date("2026-09-20T00:00:00Z"),
			lastUsedAt: null,
			grants: [{ ...agent().grants[0], createdAt: new Date("2026-09-20T00:00:00Z") }],
		});
		expect(assessAccess([fresh], [], names, NOW)).toEqual([]);
	});

	it("does not credit one agent's calls to another", () => {
		const findings = assessAccess([agent({ lastUsedAt: null })], [call({ agentId: "someone-else" })], names, NOW);
		expect(findings.map((f) => f.issue)).toEqual(["idle-agent"]);
	});
});

describe("reading the evidence", () => {
	const TENANT = "cfg1";
	const findAgents = prisma.agentIdentity.findMany as jest.Mock;
	const findResources = prisma.toolResource.findMany as jest.Mock;
	const read = dataCollector as jest.Mock;

	beforeEach(() => {
		jest.clearAllMocks();
		findAgents.mockResolvedValue([agent()]);
		findResources.mockResolvedValue([{ id: "res-gh", name: "GitHub" }]);
		read.mockResolvedValue({ data: [{ agent_id: "a1", resource_kind: "tool_resource", resource_id: "res-gh", tool: "github.create_issue", last_at: "2026-09-25 10:00:00" }], err: null });
	});

	it("keeps every read inside the tenant, and leaves out revoked agents and expired grants", async () => {
		await leastPrivilege(TENANT, NOW);
		const where = findAgents.mock.calls[0][0];
		expect(where.where).toEqual({ databaseConfigId: TENANT, revokedAt: null });
		expect(where.select.grants.where).toEqual({ databaseConfigId: TENANT, OR: [{ expiresAt: null }, { expiresAt: { gt: NOW } }] });
		expect(findResources.mock.calls[0][0].where).toEqual({ databaseConfigId: TENANT });
		const { query } = read.mock.calls[0][0];
		expect(query).toContain(tenantPredicate(TENANT));
		expect(query).toContain("method = 'call_tool'");
		expect(query).toContain("2026-06-29 00:00:00");
	});

	it("reports what it read", async () => {
		const report = await leastPrivilege(TENANT, NOW);
		expect(report).toMatchObject({ lookbackDays: 90, agents: 1, grants: 1 });
		expect(report.findings.map((f) => [f.issue, f.tools])).toEqual([["unused-tools", ["list_issues"]]]);
	});

	it("reads a tenant without the call log yet as no calls", async () => {
		read.mockResolvedValue({ data: null, err: "UNKNOWN_TABLE shield360_agent_tool_calls" });
		const report = await leastPrivilege(TENANT, NOW);
		// The token was used recently, so the agent is live; its grant simply shows no calls.
		expect(report.findings.map((f) => f.issue)).toEqual(["unused-grant"]);
	});

	it("refuses to build a query for an invalid tenant", async () => {
		await expect(leastPrivilege("x' OR 1=1 --", NOW)).rejects.toThrow();
	});
});
