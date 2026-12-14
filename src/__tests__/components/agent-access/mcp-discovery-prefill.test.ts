/**
 * @jest-environment node
 */
// SHIELD: MCP server catalog and discovery — what the "Add a service" form is
// filled with: a catalog entry as published, a discovered server by its
// catalog entry when it has one, otherwise by its host alone.

jest.mock("@/lib/platform/collector/queries", () => ({
	ch: (d: Date) => `parseDateTimeBestEffort('${d.toISOString().slice(0, 19).replace("T", " ")}')`,
	num: (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0),
	readCollector: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: jest.fn() }));

import { prefillFromCatalog, prefillFromDiscovered } from "@/components/(playground)/agent-access/mcp-discovery-panel";
import { MCP_SERVER_CATALOG } from "@/lib/platform/agent-gateway/server-catalog";

const github = MCP_SERVER_CATALOG.find((c) => c.id === "github")!;
const base = { remote: true, clients: [], machines: 1, people: 1, lastSeen: "", managedBy: null };

it("fills a catalog entry's address, transport and prefix, never a credential", () => {
	const prefill = prefillFromCatalog(github);
	expect(prefill).toEqual({ name: "GitHub", slug: "github", url: github.url, transport: "streamable-http", description: github.description });
});

it("uses the catalog entry for a discovered server on a known host", () => {
	expect(prefillFromDiscovered({ ...base, name: "gh-work", transport: "http", target: "api.githubcopilot.com", catalogId: "github" }, MCP_SERVER_CATALOG).url).toBe(github.url);
});

it("otherwise starts from the host and a prefix made from the name", () => {
	expect(prefillFromDiscovered({ ...base, name: "Internal Tools!", transport: "sse", target: "tools.corp.example:8443", catalogId: null }, MCP_SERVER_CATALOG)).toEqual({
		name: "Internal Tools!",
		slug: "internal_tools",
		url: "https://tools.corp.example:8443/",
		transport: "sse",
		description: "",
	});
});
