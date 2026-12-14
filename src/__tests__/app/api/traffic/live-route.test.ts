/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: jest.fn(),
	allows: (grants: Set<string>, wanted: string) => grants.has(wanted) || grants.has("*"),
}));
jest.mock("@/lib/organisation", () => ({ getCurrentProjectForOrganisation: jest.fn() }));
jest.mock("@/lib/platform/traffic/organisation", () => ({
	isLiveWindow: (v: unknown) => ["1m", "5m", "15m", "1h"].includes(v as string),
	organisationTrafficSources: jest.fn(),
	getOrganisationTraffic: jest.fn(),
}));
// SHIELD: one Live view — the environment selected in the header, for scope=environment.
const mockCurrentConfig = jest.fn();
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: (...args: unknown[]) => mockCurrentConfig(...args) }));
jest.mock("@/lib/platform/agents/logger", () => ({
	agentsLogger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import { GET } from "@/app/api/traffic/live/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { getCurrentProjectForOrganisation } from "@/lib/organisation";
import { getOrganisationTraffic, organisationTrafficSources } from "@/lib/platform/traffic/organisation";

const wrapCalls = [...(withRouteAccess as jest.Mock).mock.calls];
const principal = currentPrincipal as jest.Mock;
const sources = organisationTrafficSources as jest.Mock;
const traffic = getOrganisationTraffic as jest.Mock;

function call(query = "", headers: Record<string, string> = {}) {
	return (GET as unknown as (r: Request) => Promise<Response>)(
		new Request(`http://localhost/api/traffic/live${query}`, { headers })
	);
}

beforeEach(() => {
	jest.clearAllMocks();
	principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", roleKey: "member", permissions: new Set() });
	(getCurrentProjectForOrganisation as jest.Mock).mockResolvedValue({ id: "p-1" });
	sources.mockResolvedValue([]);
	traffic.mockResolvedValue({ agents: [], targets: [], edges: [], events: [], sources: [] });
});

describe("GET /api/traffic/live", () => {
	it("needs permission to view telemetry, and is not pinned to one database", () => {
		expect(wrapCalls).toHaveLength(1);
		expect(wrapCalls[0][0]).toBe("observability.read");
		expect(wrapCalls[0][2]).toBeUndefined();
	});

	it("refuses an unknown window", async () => {
		const res = await call("?window=1y");
		expect(res.status).toBe(400);
		expect(sources).not.toHaveBeenCalled();
	});

	it("refuses an API key, which is bound to one database", async () => {
		principal.mockResolvedValue({ kind: "api_key", userId: "u-1", organisationId: "org-1", roleKey: "member", permissions: new Set() });
		const res = await call("?window=5m", { authorization: "Bearer k" });
		expect(res.status).toBe(403);
		expect(sources).not.toHaveBeenCalled();
	});

	it("refuses someone outside any organization", async () => {
		principal.mockResolvedValue({ kind: "user", userId: "u-1", roleKey: "none", permissions: new Set() });
		const res = await call();
		expect(res.status).toBe(401);
		expect(sources).not.toHaveBeenCalled();
	});

	it("lists sources for the signed-in person and their current organization only", async () => {
		const res = await call("?window=15m&organisationId=org-2&dbConfigId=db-evil");
		expect(res.status).toBe(200);
		expect(sources).toHaveBeenCalledWith({ userId: "u-1", organisationId: "org-1", currentProjectId: "p-1" });
		expect(traffic).toHaveBeenCalledWith([], "15m", { replay: false, includeComputers: false, violations: { sensitiveData: false, guard: false, injection: false, policy: false } });
	});

	it("still answers when the current project cannot be resolved", async () => {
		(getCurrentProjectForOrganisation as jest.Mock).mockRejectedValue(new Error("no project"));
		const res = await call();
		expect(res.status).toBe(200);
		expect(sources).toHaveBeenCalledWith({ userId: "u-1", organisationId: "org-1", currentProjectId: null });
	});

	it("includes computers only for a role that may view computers and people", async () => {
		principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", roleKey: "admin", permissions: new Set(["observability.read", "collector.read"]) });
		await call("?window=5m");
		expect(traffic).toHaveBeenCalledWith([], "5m", { replay: false, includeComputers: true, violations: { sensitiveData: false, guard: false, injection: false, policy: false } });
	});

	it("shows each kind of violation only with the permission of its own page", async () => {
		principal.mockResolvedValue({
			kind: "user",
			userId: "u-1",
			organisationId: "org-1",
			roleKey: "x",
			permissions: new Set(["observability.read", "inspection.view", "compliance.read"]),
		});
		await call("?window=5m");
		expect(traffic).toHaveBeenCalledWith([], "5m", {
			replay: false,
			includeComputers: false,
			violations: { sensitiveData: true, guard: false, injection: false, policy: true },
		});
	});

	it("passes a replay request through and refuses a malformed one", async () => {
		await call("?window=1h&replay=1");
		expect(traffic).toHaveBeenCalledWith([], "1h", { replay: true, includeComputers: false, violations: { sensitiveData: false, guard: false, injection: false, policy: false } });
		const res = await call("?window=1h&replay=yes");
		expect(res.status).toBe(400);
	});

	it("hides internal errors", async () => {
		sources.mockRejectedValue(new Error("password=hunter2 at host"));
		const res = await call();
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("hunter2");
	});

	// SHIELD: one Live view — the outbound direction's scope picker.
	describe("scope", () => {
		const source = (id: string) => ({ id, projectId: "p-1", projectName: "P", environment: "prod", isCurrentProject: true, config: {} });
		beforeEach(() => {
			sources.mockResolvedValue([source("db-1"), source("db-2")]);
			mockCurrentConfig.mockResolvedValue({ id: "db-2" });
		});

		it("reads every source of the organization by default and for scope=organization", async () => {
			await call("?window=5m");
			await call("?window=5m&scope=organization");
			expect(traffic.mock.calls.map((c) => c[0].map((s: { id: string }) => s.id))).toEqual([
				["db-1", "db-2"],
				["db-1", "db-2"],
			]);
			expect(mockCurrentConfig).not.toHaveBeenCalled();
		});

		it("reads only the environment selected in the header for scope=environment", async () => {
			const res = await call("?window=5m&scope=environment&dbConfigId=db-1");
			expect(res.status).toBe(200);
			expect(mockCurrentConfig).toHaveBeenCalledWith(true);
			expect(traffic.mock.calls[0][0].map((s: { id: string }) => s.id)).toEqual(["db-2"]);
		});

		it("reads nothing when the selected environment is not one of the caller's sources", async () => {
			mockCurrentConfig.mockResolvedValue({ id: "db-evil" });
			await call("?window=5m&scope=environment");
			expect(traffic.mock.calls[0][0]).toEqual([]);
		});

		it("answers 404 when no environment is selected", async () => {
			mockCurrentConfig.mockRejectedValue(new Error("none"));
			const res = await call("?window=5m&scope=environment");
			expect(res.status).toBe(404);
			expect(traffic).not.toHaveBeenCalled();
		});

		it("refuses an unknown scope", async () => {
			const res = await call("?window=5m&scope=org-2");
			expect(res.status).toBe(400);
			expect(sources).not.toHaveBeenCalled();
		});
	});
});
