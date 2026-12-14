/**
 * @jest-environment node
 */

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		agentIdentity: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) },
		agentGrant: { findMany: jest.fn(), upsert: jest.fn() },
		toolResource: { findMany: jest.fn(), findFirst: jest.fn() },
		// SHIELD: Copilot integration — no approval rules.
		gatewayApprovalRule: { findMany: async () => [] },
		// SHIELD: Shield Protect — observe mode, no policies, an in-memory ledger.
		...require("../../../fixtures/protect-db").protectModels(),
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({
	callRemoteTool: jest.fn(),
	listRemoteTools: jest.fn(),
}));
jest.mock("@/lib/platform/agent-gateway/resources", () => ({
	remoteServerFor: jest.fn().mockResolvedValue({ url: "https://mcp.example", headers: {}, allowHttp: false, allowPrivateNetwork: false }),
	catalogOf: (row: { toolCatalog: unknown }) => (Array.isArray(row.toolCatalog) ? row.toolCatalog : []),
	apiTargetFor: jest.fn(),
	networkOf: () => ({ allowHttp: false, allowPrivateNetwork: false }),
}));
jest.mock("@/lib/platform/agent-gateway/documents", () => ({
	DocumentAccessDenied: class extends Error {},
	listFolder: jest.fn(),
	readDocument: jest.fn(),
	searchDocuments: jest.fn(),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }),
}));

// SHIELD: agent authorization — decided and tested in agent-authorization/*; allowed here so these tests keep to the gateway.
jest.mock("@/lib/platform/agent-authorization/enforce", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/enforce"),
	authorizeGatewayCall: jest.fn().mockResolvedValue({ outcome: "allow", reason: "granted", dimension: "tool", message: "", policyVersion: "test", decisionId: null }),
	authorizeDataRead: jest.fn().mockResolvedValue({ outcome: "allow", reason: "data_authorized", dimension: "data", message: "", policyVersion: "test", decisionId: null }),
}));
jest.mock("@/lib/platform/agent-authorization/gateway", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/gateway"),
	elevatedTools: jest.fn().mockResolvedValue(new Map()),
}));
import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { callRemoteTool } from "@/lib/platform/agent-gateway/mcp-client";
import { authenticateAgent, hashAgentToken } from "@/lib/platform/agent-gateway/identity";
import { grant } from "@/lib/platform/agent-gateway/grants";
import { rankTools, tokenize } from "@/lib/platform/agent-gateway/rank";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";

const db = prisma as unknown as {
	agentIdentity: Record<string, jest.Mock>;
	agentGrant: Record<string, jest.Mock>;
	toolResource: Record<string, jest.Mock>;
};

const AGENT = { id: "ag1", name: "support-bot", tenantId: "tenant-a" };
const GITHUB = {
	id: "res1",
	databaseConfigId: "tenant-a",
	slug: "github",
	name: "GitHub",
	enabled: true,
	toolCatalog: [
		{ name: "create_issue", description: "Create a new issue in a repository", inputSchema: { type: "object" } },
		{ name: "list_pull_requests", description: "List pull requests", inputSchema: { type: "object" } },
		{ name: "delete_repository", description: "Delete a repository", inputSchema: { type: "object" } },
	],
};

beforeEach(() => jest.clearAllMocks());

const call = (method: string, params: Record<string, unknown> = {}) =>
	handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method, params }) as Promise<{
		result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[]; protocolVersion?: string };
		error?: { code: number };
	}>;
const textOf = (r: { result?: { content?: { text: string }[] } }) => r.result?.content?.[0]?.text || "";

describe("authenticating agents", () => {
	it("accepts a live token and refuses anything else", async () => {
		const token = "s360a_abcdefghijklmnopqrstuvwxyz0123456789ABCDEF";
		db.agentIdentity.findUnique.mockResolvedValue({
			id: "ag1",
			name: "support-bot",
			databaseConfigId: "tenant-a",
			tokenHash: hashAgentToken(token),
			revokedAt: null,
			lastUsedAt: new Date(),
		});
		await expect(authenticateAgent(`Bearer ${token}`)).resolves.toEqual(AGENT);
		expect(db.agentIdentity.findUnique).toHaveBeenCalledWith({ where: { tokenHash: hashAgentToken(token) } });
		await expect(authenticateAgent("Bearer not-an-agent-token")).resolves.toBeNull();
		await expect(authenticateAgent(null)).resolves.toBeNull();
	});

	it("refuses a revoked agent", async () => {
		const token = "s360a_revokedtokenrevokedtokenrevokedtoken00";
		db.agentIdentity.findUnique.mockResolvedValue({
			id: "ag1", name: "x", databaseConfigId: "t", tokenHash: hashAgentToken(token), revokedAt: new Date(),
		});
		await expect(authenticateAgent(`Bearer ${token}`)).resolves.toBeNull();
	});
});

describe("grants", () => {
	it("cannot grant another tenant's MCP service", async () => {
		db.agentIdentity.findFirst.mockResolvedValue({ id: "ag1" });
		db.toolResource.findFirst.mockResolvedValue(null);
		await expect(grant("tenant-a", "u1", "ag1", { resourceKind: "tool_resource", resourceId: "someone-elses" })).rejects.toThrow(/does not exist here/);
		expect(db.toolResource.findFirst).toHaveBeenCalledWith({ where: { id: "someone-elses", databaseConfigId: "tenant-a" } });
		expect(db.agentGrant.upsert).not.toHaveBeenCalled();
	});
});

describe("ranking", () => {
	it("splits names and stems words", () => {
		expect(tokenize("createIssue list_pull_requests")).toEqual(["create", "issue", "list", "pull", "request"]);
	});

	it("puts the tool that fits first, and leaves out what matches nothing", () => {
		const ranked = rankTools(GITHUB.toolCatalog, "open a new issue", 5);
		expect(ranked[0].name).toBe("create_issue");
		expect(ranked.map((t) => t.name)).not.toContain("delete_repository");
	});
});

describe("the gateway", () => {
	it("speaks MCP: initialize negotiates a version", async () => {
		const res = await call("initialize", { protocolVersion: "2025-03-26" });
		expect(res.result?.protocolVersion).toBe("2025-03-26");
		expect(await call("nope")).toMatchObject({ error: { code: -32601 } });
		// Notifications get no reply.
		await expect(handleGatewayMessage(AGENT, { jsonrpc: "2.0", method: "notifications/initialized" })).resolves.toBeNull();
	});

	it("denies everything to an agent with no grants", async () => {
		db.agentGrant.findMany.mockResolvedValue([]);
		const list = await call("tools/list");
		// SHIELD: agent authorization — request_access lets an agent ask for what it lacks.
		expect(list.result?.tools?.map((t) => t.name)).toEqual(["find_tools", "describe_tool", "call_tool", "request_access", "approval_status"]);
		expect(textOf(await call("tools/call", { name: "find_tools", arguments: { query: "issue" } }))).toMatch(/not been granted any tools/);
		const denied = await call("tools/call", { name: "call_tool", arguments: { name: "github.create_issue" } });
		expect(denied.result?.isError).toBe(true);
		expect(callRemoteTool).not.toHaveBeenCalled();
	});

	it("finds, describes and calls only the tools a grant allows", async () => {
		db.agentGrant.findMany.mockResolvedValue([
			{ resourceKind: "tool_resource", resourceId: "res1", tools: ["create_issue", "list_pull_requests"] },
		]);
		db.toolResource.findMany.mockResolvedValue([GITHUB]);
		db.toolResource.findFirst.mockResolvedValue(GITHUB);
		(callRemoteTool as jest.Mock).mockResolvedValue({ content: [{ type: "text", text: "issue #7" }], isError: false });

		const found = JSON.parse(textOf(await call("tools/call", { name: "find_tools", arguments: { query: "create an issue" } })));
		expect(found[0].name).toBe("github.create_issue");
		expect(found.map((t: { name: string }) => t.name)).not.toContain("github.delete_repository");

		const described = JSON.parse(textOf(await call("tools/call", { name: "describe_tool", arguments: { name: "github.create_issue" } })));
		expect(described.inputSchema).toEqual({ type: "object" });

		const ran = await call("tools/call", { name: "call_tool", arguments: { name: "github.create_issue", arguments: { title: "x" } } });
		expect(textOf(ran)).toBe("issue #7");
		// SHIELD: Shield Protect — the action id rides along as the idempotency key.
		expect(callRemoteTool).toHaveBeenCalledWith(expect.anything(), "create_issue", { title: "x" }, { "shield360/actionId": expect.any(String) });

		// Outside the grant's tool list: refused without reaching the server.
		(callRemoteTool as jest.Mock).mockClear();
		const refused = await call("tools/call", { name: "call_tool", arguments: { name: "github.delete_repository" } });
		expect(refused.result?.isError).toBe(true);
		expect(callRemoteTool).not.toHaveBeenCalled();
	});

	it("lists a small granted catalog directly, and records every call without its arguments", async () => {
		db.agentGrant.findMany.mockResolvedValue([{ resourceKind: "tool_resource", resourceId: "res1", tools: [], allTools: true }]);
		db.toolResource.findMany.mockResolvedValue([GITHUB]);
		db.toolResource.findFirst.mockResolvedValue(GITHUB);
		(callRemoteTool as jest.Mock).mockResolvedValue({ content: [{ type: "text", text: "ok" }], isError: false });

		const list = await call("tools/list");
		expect(list.result?.tools?.map((t) => t.name)).toContain("github.delete_repository");

		await call("tools/call", { name: "github.create_issue", arguments: { title: "secret title" } });
		const inserts = (dataCollector as jest.Mock).mock.calls.filter(([, mode]) => mode === "insert");
		const record = inserts[inserts.length - 1][0].values[0];
		expect(record).toMatchObject({ agent_id: "ag1", method: "call_tool", tool: "github.create_issue", outcome: "ok" });
		expect(JSON.stringify(record)).not.toContain("secret title");
		expect(record.args_bytes).toBeGreaterThan(0);
	});
});
