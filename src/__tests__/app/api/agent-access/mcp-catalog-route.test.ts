/**
 * @jest-environment node
 */
// SHIELD: MCP server catalog and discovery — the route reads the session's
// tenant only, and still returns the catalog when discovery cannot be read.

jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: jest.fn((_a: unknown, handler: unknown) => handler) }));
jest.mock("@/app/api/agent-access/shared", () => ({ adminContext: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/server-catalog", () => ({
	...jest.requireActual("@/lib/platform/agent-gateway/server-catalog"),
	discoveredMcpServers: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/collector/queries", () => ({
	ch: (d: Date) => `parseDateTimeBestEffort('${d.toISOString().slice(0, 19).replace("T", " ")}')`,
	num: (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0),
	readCollector: jest.fn(),
}));

import { withRouteAccess } from "@/lib/access/route-access";
import { adminContext } from "@/app/api/agent-access/shared";
import { MCP_SERVER_CATALOG, discoveredMcpServers } from "@/lib/platform/agent-gateway/server-catalog";
import { GET } from "@/app/api/agent-access/mcp-catalog/route";

const KEYS = (withRouteAccess as jest.Mock).mock.calls.map((c) => c[0]);
const req = () => new Request("http://localhost/api/agent-access/mcp-catalog");

beforeEach(() => {
	jest.clearAllMocks();
	(adminContext as jest.Mock).mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
});

it("needs the agent access view", () => expect(KEYS).toEqual(["agent_access.read"]));

it("refuses a caller without a tenant, reading nothing", async () => {
	(adminContext as jest.Mock).mockResolvedValue({ denied: Response.json({ err: "Unauthorized" }, { status: 401 }) });
	expect((await GET(req())).status).toBe(401);
	expect(discoveredMcpServers).not.toHaveBeenCalled();
});

it("returns the catalog and the tenant's discovered servers", async () => {
	(discoveredMcpServers as jest.Mock).mockResolvedValue([{ name: "github" }]);
	const body = await (await GET(req())).json();
	expect(discoveredMcpServers).toHaveBeenCalledWith("cfg1");
	expect(body.data).toEqual({ catalog: MCP_SERVER_CATALOG, discovered: [{ name: "github" }], discoveredError: false });
});

it("still returns the catalog when discovery cannot be read", async () => {
	(discoveredMcpServers as jest.Mock).mockRejectedValue(new Error("clickhouse down"));
	const body = await (await GET(req())).json();
	expect(body.data.catalog.length).toBeGreaterThan(0);
	expect(body.data).toMatchObject({ discovered: [], discoveredError: true });
});
