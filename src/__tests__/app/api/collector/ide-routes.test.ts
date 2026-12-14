/**
 * @jest-environment node
 */

// SHIELD: the routes the Shield360 VS Code extension and its setup card use.
// The approved MCP servers are read with the device token, from the device's
// own environment only; the extensions policy needs a signed-in session with
// the collector read permission and its current environment.

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { toolResource: { findMany: jest.fn() } } }));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	COLLECTOR_TOKEN_HEADER: "x-shield360-collector-token",
	authenticateCollector: jest.fn(),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/platform/collector/policy", () => ({ getCollectorPolicy: jest.fn() }));
jest.mock("@/lib/rbac/current", () => {
	const permissions: string[] = [];
	return {
		permissions,
		withCurrentOrganisationPermission: (permission: string, handler: unknown) => {
			permissions.push(permission);
			return handler;
		},
	};
});

class TestResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

import prisma from "@/lib/prisma";
import { GET as MCP_SERVERS } from "@/app/api/collector/device/mcp-servers/route";
import { GET as IDE_POLICY } from "@/app/api/collector/ide-policy/route";
import { authenticateCollector } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { hostOf } from "@/lib/platform/collector/ide-mcp";

const findMany = (prisma as unknown as { toolResource: { findMany: jest.Mock } }).toolResource.findMany;

function request(token?: string) {
	return {
		url: "https://s360.example/api/collector/device/mcp-servers?db=other",
		headers: { get: (k: string) => (k.toLowerCase() === "x-shield360-collector-token" ? token ?? null : null) },
	} as unknown as Request;
}

beforeEach(() => jest.clearAllMocks());

describe("GET /api/collector/device/mcp-servers", () => {
	it("refuses a missing or unknown token", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(null);
		const res = (await MCP_SERVERS(request())) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(findMany).not.toHaveBeenCalled();
	});

	it("lists the enabled gateway MCP servers of the device's own environment, host only", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ id: "dev-1", databaseConfigId: "db-1", hostname: "h", kind: "ide" });
		findMany.mockResolvedValue([
			{ name: "GitHub", slug: "github", settings: { url: "https://api.githubcopilot.com/mcp/?key=secret" } },
			{ name: "Local", slug: "local", settings: { url: "file:///tmp/x" } },
			{ name: "Bare", slug: "bare", settings: null },
		]);
		const res = (await MCP_SERVERS(request("s360c_tok"))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "db-1", kind: "mcp_server", enabled: true });
		const body = (await res.json()) as { servers: unknown[] };
		expect(body.servers).toEqual([
			{ name: "GitHub", slug: "github", host: "api.githubcopilot.com" },
			{ name: "Local", slug: "local", host: "" },
			{ name: "Bare", slug: "bare", host: "" },
		]);
		expect(JSON.stringify(body)).not.toContain("secret");
	});

	it("answers 500, not an empty list, when the list cannot be read", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ id: "dev-1", databaseConfigId: "db-1", hostname: "h", kind: "ide" });
		findMany.mockRejectedValue(new Error("db down"));
		const res = (await MCP_SERVERS(request("s360c_tok"))) as unknown as TestResponse;
		expect(res.status).toBe(500);
	});

	it("reads hosts only from http(s) URLs", () => {
		expect(hostOf("https://MCP.Example.com:8443/x")).toBe("mcp.example.com");
		expect(hostOf("javascript:alert(1)")).toBe("");
		expect(hostOf(42)).toBe("");
	});
});

describe("GET /api/collector/ide-policy", () => {
	it("needs the collector read permission", () => {
		expect((jest.requireMock("@/lib/rbac/current") as { permissions: string[] }).permissions).toEqual(["collector.read"]);
	});

	it("refuses without a collector session", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([TestResponse.json({ err: "no" }, { status: 401 }), null]);
		const res = (await (IDE_POLICY as unknown as () => Promise<TestResponse>)()) as TestResponse;
		expect(res.status).toBe(401);
		expect(getCollectorPolicy).not.toHaveBeenCalled();
	});

	it("builds the policy from the current environment's AI tools policy", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u-1", databaseConfigId: "db-1" }]);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ aiTools: { github: "block" } });
		const res = (await (IDE_POLICY as unknown as () => Promise<TestResponse>)()) as TestResponse;
		expect(res.status).toBe(200);
		expect(getCollectorPolicy).toHaveBeenCalledWith("db-1");
		const body = (await res.json()) as Record<string, unknown>;
		expect(body.allowed).toEqual({ "*": true, "github.copilot": false, "github.copilot-chat": false });
		expect(String(body.windowsReg)).toContain("AllowedExtensions");
		expect(String(body.macosPlist)).toContain("AllowedExtensions");
		expect(JSON.parse(String(body.settingsJson))["extensions.allowed"]).toEqual(body.allowed);
	});

	it("answers 500 when the policy cannot be read", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u-1", databaseConfigId: "db-1" }]);
		(getCollectorPolicy as jest.Mock).mockRejectedValue(new Error("db down"));
		const res = (await (IDE_POLICY as unknown as () => Promise<TestResponse>)()) as TestResponse;
		expect(res.status).toBe(500);
	});
});
