/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: jest.fn(),
	allows: (grants: Set<string>, wanted: string) => grants.has(wanted),
}));
jest.mock("@/lib/organisation", () => ({ getCurrentProjectForOrganisation: jest.fn().mockResolvedValue({ id: "p-1" }) }));
jest.mock("@/lib/platform/traffic/organisation", () => ({
	isLiveWindow: (v: unknown) => ["1m", "5m", "15m", "1h"].includes(v as string),
	organisationTrafficSources: jest.fn(),
}));
jest.mock("@/lib/platform/traffic/node-detail", () => ({
	...jest.requireActual("@/lib/platform/traffic/node-detail"),
	getLiveNodeDetail: jest.fn(),
}));
jest.mock("@/lib/platform/agents/logger", () => ({ agentsLogger: { error: jest.fn() } }));
// The coding-agents session SQL module imports its audit tables from a migration that reaches the auth stack.
jest.mock("@/clickhouse/migrations/create-coding-agents-audit-migration", () => ({
	CODING_AGENT_AUDIT_LOG_TABLE: "coding_agent_audit_log",
	CODING_AGENT_DISPUTES_TABLE: "coding_agent_disputes",
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));

import { GET } from "@/app/api/traffic/live/node/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { organisationTrafficSources } from "@/lib/platform/traffic/organisation";
import { getLiveNodeDetail } from "@/lib/platform/traffic/node-detail";

const wrapCalls = [...(withRouteAccess as jest.Mock).mock.calls];
const principal = currentPrincipal as jest.Mock;
const sources = organisationTrafficSources as jest.Mock;
const detail = getLiveNodeDetail as jest.Mock;

const call = (q: string) => (GET as unknown as (r: Request) => Promise<Response>)(new Request(`http://localhost/api/traffic/live/node?${q}`));

beforeEach(() => {
	jest.clearAllMocks();
	principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", permissions: new Set(["observability.read"]) });
	sources.mockResolvedValue([{ id: "db-a" }]);
	detail.mockResolvedValue({ summary: {} });
});

describe("GET /api/traffic/live/node", () => {
	it("needs permission to view telemetry", () => {
		expect(wrapCalls[0][0]).toBe("observability.read");
	});

	it("refuses a malformed node or window before reading anything", async () => {
		expect((await call("window=5m&type=agent&source=db-a")).status).toBe(400);
		expect((await call("window=1y&type=target&kind=tool&target=Bash")).status).toBe(400);
		expect(sources).not.toHaveBeenCalled();
	});

	it("refuses an API key", async () => {
		principal.mockResolvedValue({ kind: "api_key", userId: "u-1", organisationId: "org-1", permissions: new Set() });
		expect((await call("window=5m&type=target&kind=tool&target=Bash")).status).toBe(403);
	});

	it("refuses a computer to a role that can't view computers and people", async () => {
		expect((await call("window=5m&type=computer&source=db-a&collector=c-1")).status).toBe(403);
		expect(detail).not.toHaveBeenCalled();
	});

	it("reads through the caller's own sources, and 404s a node outside them", async () => {
		detail.mockResolvedValue(null);
		const res = await call("window=5m&type=agent&source=db-other&env=production&service=x");
		expect(res.status).toBe(404);
		expect(sources).toHaveBeenCalledWith({ userId: "u-1", organisationId: "org-1", currentProjectId: "p-1" });
		expect(detail).toHaveBeenCalledWith(expect.objectContaining({ sourceId: "db-other" }), "5m", [{ id: "db-a" }], false, {
			includeSessions: false,
		});
	});

	it("includes collector data for a role that may view computers", async () => {
		principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", permissions: new Set(["observability.read", "collector.read"]) });
		expect((await call("window=15m&type=computer&source=db-a&collector=c-1")).status).toBe(200);
		expect(detail).toHaveBeenCalledWith(expect.objectContaining({ type: "computer" }), "15m", [{ id: "db-a" }], true, {
			includeSessions: false,
		});
	});

	it("lists sessions only for a role that may view coding agents, through the same sources", async () => {
		principal.mockResolvedValue({
			kind: "user",
			userId: "u-1",
			organisationId: "org-1",
			permissions: new Set(["observability.read", "coding_agents.read"]),
		});
		expect((await call("window=5m&type=agent&source=db-a&env=production&service=claude-code")).status).toBe(200);
		expect(sources).toHaveBeenCalledWith({ userId: "u-1", organisationId: "org-1", currentProjectId: "p-1" });
		expect(detail).toHaveBeenCalledWith(expect.objectContaining({ sourceId: "db-a" }), "5m", [{ id: "db-a" }], false, {
			includeSessions: true,
		});
	});

	it("still 404s sessions for an agent in a database the caller was not given", async () => {
		principal.mockResolvedValue({
			kind: "user",
			userId: "u-1",
			organisationId: "org-1",
			permissions: new Set(["observability.read", "coding_agents.read"]),
		});
		detail.mockResolvedValue(null);
		expect((await call("window=5m&type=agent&source=db-other&env=production&service=claude-code")).status).toBe(404);
	});
});
