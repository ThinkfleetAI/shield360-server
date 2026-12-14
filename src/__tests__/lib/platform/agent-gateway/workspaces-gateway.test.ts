/**
 * @jest-environment node
 */
// SHIELD: gateway workspaces — a workspace narrows the agent's grants and
// never widens them; prompts and resources are served from it; a resource
// read crosses the same boundary as a tool call.

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		agentIdentity: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) },
		agentGrant: { findMany: jest.fn(), upsert: jest.fn() },
		toolResource: { findMany: jest.fn(), findFirst: jest.fn() },
		gatewayApprovalRule: { findMany: async () => [] },
		...require("../../../fixtures/protect-db").protectModels(),
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn().mockResolvedValue({ data: [], err: null }) }));
jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({ callRemoteTool: jest.fn(), listRemoteTools: jest.fn() }));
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
jest.mock("@/lib/platform/agent-gateway/contexts", () => ({
	listAgentContexts: jest.fn(),
	readAgentContext: jest.fn(),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }),
}));
jest.mock("@/lib/platform/agent-authorization/enforce", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/enforce"),
	authorizeGatewayCall: jest.fn().mockResolvedValue({ outcome: "allow", reason: "granted", dimension: "tool", message: "", policyVersion: "test", decisionId: null }),
}));
jest.mock("@/lib/platform/agent-authorization/gateway", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/gateway"),
	elevatedTools: jest.fn().mockResolvedValue(new Map()),
}));

import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { callRemoteTool } from "@/lib/platform/agent-gateway/mcp-client";
import { listAgentContexts, readAgentContext } from "@/lib/platform/agent-gateway/contexts";
import { authorizeGatewayCall } from "@/lib/platform/agent-authorization/enforce";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import type { ServedWorkspace } from "@/lib/platform/agent-gateway/workspaces";

const db = prisma as unknown as { agentGrant: Record<string, jest.Mock>; toolResource: Record<string, jest.Mock> };

const AGENT = { id: "ag1", name: "support-bot", tenantId: "tenant-a" };
const CONTEXT_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const GITHUB = {
	id: "res1",
	databaseConfigId: "tenant-a",
	slug: "github",
	name: "GitHub",
	enabled: true,
	toolCatalog: [
		{ name: "create_issue", description: "Create a new issue in a repository", inputSchema: { type: "object" } },
		{ name: "delete_repository", description: "Delete a repository", inputSchema: { type: "object" } },
	],
};
const JIRA = {
	id: "res2",
	databaseConfigId: "tenant-a",
	slug: "jira",
	name: "Jira",
	enabled: true,
	toolCatalog: [{ name: "create_ticket", description: "Create a Jira ticket", inputSchema: { type: "object" } }],
};

const WORKSPACE: ServedWorkspace = {
	id: "ws1",
	slug: "triage",
	name: "Triage",
	instructions: "Only file issues; never delete anything.",
	tools: ["github.create_issue", "contexts.*"],
	prompts: [
		{
			name: "weekly_summary",
			description: "Summarize a repository's week",
			arguments: [{ name: "repository", description: "", required: true }],
			template: "Summarize {{repository}} for the week.",
		},
	],
};

type Answer = {
	result?: {
		content?: { text: string }[];
		isError?: boolean;
		tools?: { name: string }[];
		instructions?: string;
		capabilities?: Record<string, unknown>;
		prompts?: { name: string; arguments: { name: string; required: boolean }[] }[];
		messages?: { role: string; content: { text: string } }[];
		resources?: { uri: string; name: string }[];
		contents?: { uri: string; text: string }[];
	};
	error?: { code: number; message: string };
};

/** null: the main endpoint, /api/mcp. */
const call = (method: string, params: Record<string, unknown> = {}, workspace: ServedWorkspace | null = WORKSPACE) =>
	handleGatewayMessage(AGENT, { jsonrpc: "2.0", id: 1, method, params }, { workspace: workspace ?? undefined }) as Promise<Answer>;
const textOf = (r: Answer) => r.result?.content?.[0]?.text || "";

beforeEach(() => {
	jest.clearAllMocks();
	db.agentGrant.findMany.mockResolvedValue([
		{ resourceKind: "tool_resource", resourceId: "res1", tools: [], allTools: true },
		{ resourceKind: "tool_resource", resourceId: "res2", tools: [], allTools: true },
		{ resourceKind: "contexts", resourceId: "*", tools: [], allTools: false },
	]);
	db.toolResource.findMany.mockResolvedValue([GITHUB, JIRA]);
	db.toolResource.findFirst.mockResolvedValue(GITHUB);
	(callRemoteTool as jest.Mock).mockResolvedValue({ content: [{ type: "text", text: "ok" }], isError: false });
	(listAgentContexts as jest.Mock).mockResolvedValue([{ id: CONTEXT_ID, name: "Runbook", description: "On-call steps", tags: [] }]);
	(readAgentContext as jest.Mock).mockResolvedValue({ id: CONTEXT_ID, name: "Runbook", description: "On-call steps", tags: [], content: "Step 1" });
});

describe("a workspace narrows the catalog", () => {
	it("lists only granted tools the workspace picks", async () => {
		const names = (await call("tools/list")).result?.tools?.map((t) => t.name) || [];
		expect(names).toContain("github.create_issue");
		expect(names).toContain("contexts.read");
		expect(names).not.toContain("github.delete_repository");
		expect(names).not.toContain("jira.create_ticket");
	});

	it("the main endpoint still lists everything granted", async () => {
		const names = (await call("tools/list", {}, null)).result?.tools?.map((t) => t.name) || [];
		expect(names).toEqual(expect.arrayContaining(["github.create_issue", "github.delete_repository", "jira.create_ticket"]));
	});

	it("refuses a granted tool the workspace leaves out, before anything runs", async () => {
		const res = await call("tools/call", { name: "call_tool", arguments: { name: "github.delete_repository", arguments: {} } });
		expect(res.result?.isError).toBe(true);
		expect(textOf(res)).toMatch(/not been granted/);
		expect(callRemoteTool).not.toHaveBeenCalled();
		expect(authorizeGatewayCall).not.toHaveBeenCalled();
	});

	it("find_tools and describe_tool see only the workspace", async () => {
		const found = JSON.parse(textOf(await call("tools/call", { name: "find_tools", arguments: { query: "create" } })));
		expect(found.map((t: { name: string }) => t.name)).not.toContain("jira.create_ticket");
		const described = await call("tools/call", { name: "describe_tool", arguments: { name: "jira.create_ticket" } });
		expect(described.result?.isError).toBe(true);
	});

	it("never widens: a workspace tool the agent is not granted stays out", async () => {
		db.agentGrant.findMany.mockResolvedValue([{ resourceKind: "tool_resource", resourceId: "res2", tools: [], allTools: true }]);
		db.toolResource.findMany.mockResolvedValue([JIRA]);
		const names = (await call("tools/list")).result?.tools?.map((t) => t.name) || [];
		expect(names).not.toContain("github.create_issue");
		const res = await call("tools/call", { name: "call_tool", arguments: { name: "github.create_issue", arguments: {} } });
		expect(res.result?.isError).toBe(true);
		expect(callRemoteTool).not.toHaveBeenCalled();
	});

	it("runs a workspace tool through the usual boundary", async () => {
		const res = await call("tools/call", { name: "call_tool", arguments: { name: "github.create_issue", arguments: { title: "x" } } });
		expect(res.result?.isError).toBe(false);
		expect(authorizeGatewayCall).toHaveBeenCalled();
		expect(callRemoteTool).toHaveBeenCalledWith(expect.anything(), "create_issue", { title: "x" }, expect.anything());
	});
});

describe("initialize", () => {
	it("adds the workspace's instructions and offers prompts and resources", async () => {
		const res = await call("initialize", { protocolVersion: "2025-06-18" });
		expect(res.result?.instructions).toMatch(/Use find_tools/);
		expect(res.result?.instructions).toMatch(/never delete anything/);
		expect(res.result?.capabilities).toMatchObject({ tools: {}, prompts: {}, resources: {} });
	});
});

describe("prompts", () => {
	it("lists the workspace's prompts and their arguments", async () => {
		const res = await call("prompts/list");
		expect(res.result?.prompts).toEqual([
			{ name: "weekly_summary", description: "Summarize a repository's week", arguments: [{ name: "repository", description: "", required: true }] },
		]);
	});

	it("the main endpoint has none", async () => {
		expect((await call("prompts/list", {}, null)).result?.prompts).toEqual([]);
	});

	it("fills a prompt in, and records it without its arguments", async () => {
		const res = await call("prompts/get", { name: "weekly_summary", arguments: { repository: "acme/api" } });
		expect(res.result?.messages).toEqual([{ role: "user", content: { type: "text", text: "Summarize acme/api for the week." } }]);
		const recorded = JSON.stringify((dataCollector as jest.Mock).mock.calls);
		expect(recorded).toContain("get_prompt");
		expect(recorded).not.toContain("acme/api");
	});

	it("refuses a missing argument and an unknown prompt", async () => {
		expect(await call("prompts/get", { name: "weekly_summary", arguments: {} })).toMatchObject({ error: { code: -32602 } });
		expect(await call("prompts/get", { name: "nope" })).toMatchObject({ error: { code: -32602 } });
	});
});

describe("resources", () => {
	it("lists granted contexts as resources", async () => {
		const res = await call("resources/list");
		expect(res.result?.resources).toEqual([
			{ uri: `shield360://contexts/${CONTEXT_ID}`, name: "Runbook", description: "On-call steps", mimeType: "application/json" },
		]);
	});

	it("lists none when the workspace leaves contexts out", async () => {
		const res = await call("resources/list", {}, { ...WORKSPACE, tools: ["github.*"] });
		expect(res.result?.resources).toEqual([]);
		expect(listAgentContexts).not.toHaveBeenCalled();
	});

	it("reads a context through the tool-call boundary", async () => {
		const uri = `shield360://contexts/${CONTEXT_ID}`;
		const res = await call("resources/read", { uri });
		expect(res.result?.contents?.[0]?.uri).toBe(uri);
		expect(JSON.parse(res.result?.contents?.[0]?.text || "{}")).toMatchObject({ id: CONTEXT_ID, content: "Step 1" });
		expect(authorizeGatewayCall).toHaveBeenCalledWith(AGENT, expect.objectContaining({ name: "contexts.read" }), expect.anything(), expect.anything());
	});

	it("refuses a read the workspace does not allow, or an address it does not know", async () => {
		const outside = await call("resources/read", { uri: `shield360://contexts/${CONTEXT_ID}` }, { ...WORKSPACE, tools: ["github.*"] });
		expect(outside).toMatchObject({ error: { code: -32002 } });
		expect(readAgentContext).not.toHaveBeenCalled();
		expect(await call("resources/read", { uri: "file:///etc/passwd" })).toMatchObject({ error: { code: -32002 } });
		expect(await call("resources/read", { uri: "shield360://contexts/%E0%A4%A" })).toMatchObject({ error: { code: -32002 } });
	});
});
