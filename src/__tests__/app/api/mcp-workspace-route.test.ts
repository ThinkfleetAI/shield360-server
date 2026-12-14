/**
 * @jest-environment node
 */
// SHIELD: gateway workspaces — /api/mcp/w/<slug> authenticates like /api/mcp,
// looks the workspace up in the caller's own tenant, and answers an unknown,
// disabled or closed workspace alike.

jest.mock("@/lib/platform/agent-gateway/oauth", () => {
	const actual = jest.requireActual("@/lib/platform/agent-gateway/oauth");
	return { ...actual, authenticateGatewayCaller: jest.fn() };
});
jest.mock("@/lib/platform/agent-gateway/server", () => ({ handleGatewayMessage: jest.fn().mockResolvedValue({ jsonrpc: "2.0", id: 1, result: {} }) }));
jest.mock("@/lib/platform/sequence-policies/gateway", () => ({ gatewaySessionId: (agentId: string) => agentId }));
jest.mock("@/lib/platform/agent-gateway/workspaces", () => ({ workspaceForAgent: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { authenticateGatewayCaller } from "@/lib/platform/agent-gateway/oauth";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { workspaceForAgent } from "@/lib/platform/agent-gateway/workspaces";
import { POST } from "@/app/api/mcp/w/[workspace]/route";

const auth = authenticateGatewayCaller as jest.Mock;
const lookup = workspaceForAgent as jest.Mock;
const CALLER = { id: "ag1", name: "a", tenantId: "tenant-a", userId: null, via: "agent_token", scope: "mcp" };
const WORKSPACE = { id: "ws1", slug: "triage", name: "Triage", instructions: "", tools: ["github.*"], prompts: [] };
const rpc = (body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}') =>
	new Request("https://app.example/api/mcp/w/triage", { method: "POST", body, headers: { authorization: "Bearer s360a_x" } });

beforeAll(() => {
	process.env.SHIELD360_PUBLIC_URL = "https://app.example";
});
beforeEach(() => jest.clearAllMocks());

it("answers 401 without looking up the workspace", async () => {
	auth.mockResolvedValue(null);
	expect((await POST(rpc(), { params: Promise.resolve({ workspace: "triage" }) })).status).toBe(401);
	expect(lookup).not.toHaveBeenCalled();
});

it("answers 404 for a workspace this agent cannot use, without reaching the gateway", async () => {
	auth.mockResolvedValue(CALLER);
	lookup.mockResolvedValue(null);
	const res = await POST(rpc(), { params: Promise.resolve({ workspace: "triage" }) });
	expect(res.status).toBe(404);
	expect(lookup).toHaveBeenCalledWith("tenant-a", "ag1", "triage");
	expect(handleGatewayMessage).not.toHaveBeenCalled();
});

it("serves the gateway narrowed to the workspace", async () => {
	auth.mockResolvedValue(CALLER);
	lookup.mockResolvedValue(WORKSPACE);
	const res = await POST(rpc(), { params: Promise.resolve({ workspace: "triage" }) });
	expect(res.status).toBe(200);
	expect(handleGatewayMessage).toHaveBeenCalledWith(CALLER, expect.anything(), expect.objectContaining({ workspace: WORKSPACE }));
});

it("answers 400 to malformed JSON", async () => {
	auth.mockResolvedValue(CALLER);
	lookup.mockResolvedValue(WORKSPACE);
	expect((await POST(rpc("{nope"), { params: Promise.resolve({ workspace: "triage" }) })).status).toBe(400);
});
