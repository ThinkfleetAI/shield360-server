/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (access: unknown, handler: unknown) => Object.assign(handler as object, { access }),
}));
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: (_event: unknown, handler: unknown) => handler,
}));
jest.mock("@/lib/platform/coding-agents/auth", () => ({
	CodingAgentUnauthorizedError: class CodingAgentUnauthorizedError extends Error {},
}));
jest.mock("@/lib/platform/coding-agents/source", () => ({ requireCodingAgentQueryContext: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));
jest.mock("@/lib/platform/copilot/hooks", () => ({ copilotHookActivity: jest.fn() }));
jest.mock("@/lib/platform/copilot/read", () => {
	const actual = jest.requireActual("@/lib/platform/copilot/read");
	return { ...actual, copilotOverview: jest.fn() };
});

import { POST } from "@/app/api/coding-agents/copilot/route";
import { CodingAgentUnauthorizedError } from "@/lib/platform/coding-agents/auth";
import { requireCodingAgentQueryContext } from "@/lib/platform/coding-agents/source";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { copilotHookActivity } from "@/lib/platform/copilot/hooks";
import { copilotOverview } from "@/lib/platform/copilot/read";

const req = (body: string) => new Request("http://x/api/coding-agents/copilot", { method: "POST", body });

beforeEach(() => {
	jest.clearAllMocks();
	(requireCodingAgentQueryContext as jest.Mock).mockResolvedValue({ role: "viewer", dbConfigId: "db-1" });
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "tenant-1"]);
	(copilotOverview as jest.Mock).mockResolvedValue({ connected: true, users: [] });
	(copilotHookActivity as jest.Mock).mockResolvedValue([{ surface: "vscode", sessions: 2 }]);
});

describe("POST /api/coding-agents/copilot", () => {
	it("is guarded by the coding agents read permission", () => {
		expect((POST as unknown as { access: string }).access).toBe("coding_agents.read");
	});

	it("rejects malformed JSON and an unknown window with 400", async () => {
		expect((await POST(req("{nope"))).status).toBe(400);
		expect((await POST(req('{"window":5}'))).status).toBe(400);
		expect(copilotOverview).not.toHaveBeenCalled();
	});

	it("answers 401 when the caller has no coding-agents access", async () => {
		(requireCodingAgentQueryContext as jest.Mock).mockRejectedValue(new CodingAgentUnauthorizedError("no"));
		expect((await POST(req("{}"))).status).toBe(401);
	});

	it("refuses without a tenant rather than reading unscoped", async () => {
		(resolveCollectorTenant as jest.Mock).mockResolvedValue(["No database", null]);
		expect((await POST(req("{}"))).status).toBe(403);
		expect(copilotOverview).not.toHaveBeenCalled();
	});

	it("reads the tenant's figures as a viewer, with hook activity beside them", async () => {
		const res = await POST(req('{"window":7}'));
		expect(res.status).toBe(200);
		expect(copilotOverview).toHaveBeenCalledWith("tenant-1", 7, { isAdmin: false });
		expect(copilotHookActivity).toHaveBeenCalledWith("db-1", 7);
		expect((await res.json()).data.hooks[0].surface).toBe("vscode");
	});
});
