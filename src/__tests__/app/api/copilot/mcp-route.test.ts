/**
 * @jest-environment node
 */
// SHIELD: Copilot integration — /api/mcp accepts OAuth access tokens and
// API-key headers, points clients at its OAuth metadata, and takes the
// Copilot profile.

jest.mock("@/lib/platform/agent-gateway/oauth", () => {
	const actual = jest.requireActual("@/lib/platform/agent-gateway/oauth");
	return { ...actual, authenticateGatewayCaller: jest.fn() };
});
jest.mock("@/lib/platform/agent-gateway/server", () => ({ handleGatewayMessage: jest.fn().mockResolvedValue({ jsonrpc: "2.0", id: 1, result: {} }) }));
jest.mock("@/lib/platform/sequence-policies/gateway", () => ({ gatewaySessionId: (agentId: string) => agentId }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { authenticateGatewayCaller } from "@/lib/platform/agent-gateway/oauth";
import { handleGatewayMessage } from "@/lib/platform/agent-gateway/server";
import { authorizationServerMetadata, protectedResourceMetadata } from "@/lib/platform/agent-gateway/oauth-metadata";
import { POST } from "@/app/api/mcp/route";

class HeaderResponse {
	status: number;
	headers: { get: (name: string) => string | null };
	private body: unknown;
	constructor(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		const map = new Map(Object.entries(init?.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
		this.body = body;
		this.status = init?.status || 200;
		this.headers = { get: (name: string) => map.get(name.toLowerCase()) ?? null };
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new HeaderResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
const OriginalResponse = globalThis.Response;
beforeAll(() => {
	(globalThis as unknown as { Response: unknown }).Response = HeaderResponse;
	process.env.SHIELD360_PUBLIC_URL = "https://app.example";
});
afterAll(() => {
	globalThis.Response = OriginalResponse;
});

const auth = authenticateGatewayCaller as jest.Mock;
const rpc = (url = "https://app.example/api/mcp", body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}') =>
	({ url, headers: new Headers({ "x-api-key": "s360a_x" }), json: async () => JSON.parse(body) }) as unknown as Request;

beforeEach(() => jest.clearAllMocks());

it("answers 401 with the protected-resource metadata address", async () => {
	auth.mockResolvedValue(null);
	const res = await POST(rpc());
	expect(res.status).toBe(401);
	expect(res.headers.get("www-authenticate")).toBe('Bearer realm="shield360-gateway", resource_metadata="https://app.example/.well-known/oauth-protected-resource/api/mcp"');
});

it("refuses an OAuth token issued only for the Copilot agent API", async () => {
	auth.mockResolvedValue({ id: "ag1", name: "a", tenantId: "t", userId: "u1", via: "oauth", scope: "copilot" });
	expect((await POST(rpc())).status).toBe(401);
	expect(handleGatewayMessage).not.toHaveBeenCalled();
});

it("passes the caller and the Copilot profile to the gateway", async () => {
	const caller = { id: "ag1", name: "a", tenantId: "t", userId: null, via: "agent_token", scope: "mcp copilot offline_access" };
	auth.mockResolvedValue(caller);
	const res = await POST(rpc("https://app.example/api/mcp?profile=copilot"));
	expect(res.status).toBe(200);
	expect(handleGatewayMessage).toHaveBeenCalledWith(caller, expect.anything(), expect.objectContaining({ profile: "copilot" }));
});

it("answers 400 to malformed JSON", async () => {
	auth.mockResolvedValue({ id: "ag1", name: "a", tenantId: "t", userId: null, via: "agent_token", scope: "mcp" });
	const res = await POST(rpc(undefined, "{nope"));
	expect(res.status).toBe(400);
});

it("publishes OAuth metadata from the configured address only", () => {
	expect(authorizationServerMetadata({ SHIELD360_PUBLIC_URL: "https://app.example" })).toMatchObject({
		issuer: "https://app.example",
		authorization_endpoint: "https://app.example/api/mcp/oauth/authorize",
		token_endpoint: "https://app.example/api/mcp/oauth/token",
		code_challenge_methods_supported: ["S256"],
	});
	expect(protectedResourceMetadata({ SHIELD360_PUBLIC_URL: "https://app.example" })).toMatchObject({ resource: "https://app.example/api/mcp", authorization_servers: ["https://app.example"] });
	expect(authorizationServerMetadata({})).toBeNull();
});

// SHIELD: agent authorization — an OAuth caller proved the person it acts
// for; the asserted X-Shield360-On-Behalf-Of header cannot stand in for them.
it("passes an OAuth caller's signed-in person as the verified delegator", async () => {
	const caller = { id: "ag1", name: "a", tenantId: "t", userId: "u1", via: "oauth", scope: "mcp" };
	auth.mockResolvedValue(caller);
	const request = rpc();
	request.headers.set("x-shield360-on-behalf-of", "someone.else@example.com");
	await POST(request);
	expect(handleGatewayMessage).toHaveBeenCalledWith(
		caller,
		expect.anything(),
		expect.objectContaining({ context: expect.objectContaining({ verifiedUserId: "u1", onBehalfOf: "someone.else@example.com" }) })
	);
});

it("leaves an agent token's delegator unverified", async () => {
	auth.mockResolvedValue({ id: "ag1", name: "a", tenantId: "t", userId: null, via: "agent_token", scope: "mcp" });
	await POST(rpc());
	expect(handleGatewayMessage).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ context: expect.objectContaining({ verifiedUserId: null }) }));
});
