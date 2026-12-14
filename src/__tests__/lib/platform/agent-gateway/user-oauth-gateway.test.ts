/**
 * @jest-environment node
 */
// SHIELD: per-person OAuth — the gateway calls a per-person service with the
// OAuth-verified person only; an asserted X-Shield360-On-Behalf-Of never
// selects whose account is used, and a missing connection is a clear refusal.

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
import { callRemoteTool } from "@/lib/platform/agent-gateway/mcp-client";
import { remoteServerFor } from "@/lib/platform/agent-gateway/resources";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { UserConnectionRequired } from "@/lib/platform/agent-gateway/user-oauth";

const db = prisma as unknown as { agentGrant: Record<string, jest.Mock>; toolResource: Record<string, jest.Mock> };
const AGENT = { id: "ag1", name: "support-bot", tenantId: "tenant-a" };
const GITHUB = {
	id: "res1",
	databaseConfigId: "tenant-a",
	slug: "github",
	name: "GitHub",
	enabled: true,
	toolCatalog: [{ name: "list_issues", description: "List issues", inputSchema: { type: "object" } }],
};

type Answer = { result?: { content?: { text: string }[]; isError?: boolean } };
const callAs = (context: Record<string, unknown>) =>
	handleGatewayMessage(
		AGENT,
		{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call_tool", arguments: { name: "github.list_issues", arguments: {} } } },
		{ context }
	) as Promise<Answer>;

beforeEach(() => {
	jest.clearAllMocks();
	db.agentGrant.findMany.mockResolvedValue([{ resourceKind: "tool_resource", resourceId: "res1", tools: [], allTools: true }]);
	db.toolResource.findMany.mockResolvedValue([GITHUB]);
	db.toolResource.findFirst.mockResolvedValue(GITHUB);
	(callRemoteTool as jest.Mock).mockResolvedValue({ content: [{ type: "text", text: "ok" }], isError: false });
});

it("passes the OAuth-verified person to the service", async () => {
	const res = await callAs({ verifiedUserId: "u1", onBehalfOf: "someone.else@example.com" });
	expect(res.result?.isError).toBe(false);
	expect(remoteServerFor).toHaveBeenCalledWith(expect.objectContaining({ id: "res1" }), "u1");
});

it("never lets an asserted on-behalf-of header choose whose account is used", async () => {
	await callAs({ onBehalfOf: "u1" });
	expect(remoteServerFor).toHaveBeenCalledWith(expect.objectContaining({ id: "res1" }), null);
});

it("refuses with what to do when the person has not connected, and calls nothing", async () => {
	(remoteServerFor as jest.Mock).mockRejectedValueOnce(new UserConnectionRequired("The person this agent works for has not connected their GitHub account."));
	const res = await callAs({ verifiedUserId: "u1" });
	expect(res.result?.isError).toBe(true);
	expect(res.result?.content?.[0]?.text).toMatch(/has not connected their GitHub account/);
	expect(callRemoteTool).not.toHaveBeenCalled();
});
