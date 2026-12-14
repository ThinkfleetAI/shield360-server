/**
 * @jest-environment node
 */
// SHIELD: MCP server catalog and discovery — discovered servers are read for
// the tenant only, matched to registered services by host or name, told
// apart as remote or local, and linked to a catalog entry by host.

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { toolResource: { findMany: jest.fn() } } }));
jest.mock("@/lib/platform/collector/queries", () => ({
	ch: (d: Date) => `parseDateTimeBestEffort('${d.toISOString().slice(0, 19).replace("T", " ")}')`,
	num: (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0),
	readCollector: jest.fn(),
}));

import prisma from "@/lib/prisma";
import { readCollector } from "@/lib/platform/collector/queries";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { MCP_SERVER_CATALOG, catalogForHost, discoveredMcpServers } from "@/lib/platform/agent-gateway/server-catalog";
import { hostOf } from "@/lib/platform/collector/ide-mcp";

const TENANT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const read = readCollector as jest.Mock;
const services = (prisma as unknown as { toolResource: { findMany: jest.Mock } }).toolResource.findMany;

beforeEach(() => jest.clearAllMocks());

it("every catalog entry is an https address with a documentation link and a valid prefix", () => {
	const ids = new Set<string>();
	for (const entry of MCP_SERVER_CATALOG) {
		expect(new URL(entry.url).protocol).toBe("https:");
		expect(new URL(entry.docsUrl).protocol).toBe("https:");
		expect(entry.slug).toMatch(/^[a-z][a-z0-9_-]{0,31}$/);
		expect(ids.has(entry.id)).toBe(false);
		ids.add(entry.id);
	}
	expect(catalogForHost("api.githubcopilot.com")?.id).toBe("github");
	expect(catalogForHost("mcp.linear.app:443")?.id).toBe("linear");
	expect(catalogForHost("example.com")).toBeNull();
});

it("reads only this tenant's MCP servers, and marks the ones a registered service manages", async () => {
	read.mockResolvedValue([
		{ name: "github", transport: "http", target: "api.githubcopilot.com", clients: ["claude_code", "cursor"], machines: "12", people: "9", last_seen: "2026-11-03 10:00:00" },
		{ name: "Jira", transport: "sse", target: "mcp.atlassian.com", clients: ["vscode"], machines: 3, people: 3, last_seen: "2026-11-02 10:00:00" },
		{ name: "filesystem", transport: "stdio", target: "npx", clients: ["claude_desktop"], machines: 20, people: 18, last_seen: "2026-11-04 09:00:00" },
		{ name: "internal-tools", transport: "http", target: "tools.corp.example:8443", clients: [], machines: 1, people: 1, last_seen: "2026-11-01 09:00:00" },
	]);
	services.mockResolvedValue([
		{ id: "res_gh", name: "GitHub", slug: "gh", settings: { url: "https://api.githubcopilot.com/mcp/" } },
		{ id: "res_jira", name: "Jira", slug: "jira", settings: { url: "https://jira-proxy.corp.example/mcp" } },
	]);

	const found = await discoveredMcpServers(TENANT, new Date("2026-11-04T12:00:00Z"));
	const query = read.mock.calls[0][0] as string;
	expect(query).toContain(tenantPredicate(TENANT));
	expect(query).toContain("kind = 'mcp_server'");
	expect(read.mock.calls[0][1]).toBe(TENANT);
	expect(services).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: TENANT, kind: "mcp_server" } }));

	const by = Object.fromEntries(found.map((f) => [f.name, f]));
	expect(by.github).toMatchObject({ remote: true, managedBy: { id: "res_gh", name: "GitHub" }, catalogId: "github", machines: 12, people: 9, clients: ["claude_code", "cursor"] });
	// Matched by name when the host differs.
	expect(by.Jira.managedBy).toEqual({ id: "res_jira", name: "Jira" });
	expect(by.Jira.catalogId).toBe("atlassian");
	expect(by.filesystem).toMatchObject({ remote: false, managedBy: null, catalogId: null });
	expect(by["internal-tools"]).toMatchObject({ remote: true, managedBy: null, catalogId: null });
});

it("the host match ignores the port and case", () => {
	expect(hostOf("https://API.githubcopilot.com/mcp/")).toBe("api.githubcopilot.com");
});
