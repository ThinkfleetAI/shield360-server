/**
 * @jest-environment node
 *
 * SHIELD: POST /api/costs/repositories — malformed JSON and an over-long
 * window are 400s; the tenant and project are the caller's own (from
 * budgetCaller, never the body); AI code and other projects follow the
 * caller's permissions.
 */
const mockRead = jest.fn();
const mockCaller = jest.fn();
const mockPrincipal = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_key: string, handler: unknown) => handler }));
jest.mock("@/lib/budgets/scope", () => ({ budgetCaller: (...a: unknown[]) => mockCaller(...a) }));
jest.mock("@/lib/budgets/route", () => ({ budgetError: jest.fn(() => Response.json({ err: "failed" }, { status: 500 })) }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => mockPrincipal(...a),
	allows: (permissions: Set<string>, key: string) => permissions.has(key),
	allowsOrganisationWide: (principal: { orgWide?: boolean }) => !!principal.orgWide,
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/finance/repo-cost/read", () => ({ MAX_REPO_WINDOW_DAYS: 92, readRepoCosts: (...a: unknown[]) => mockRead(...a) }));

import { POST } from "@/app/api/costs/repositories/route";

const post = (body: string) => new Request("http://localhost/api/costs/repositories", { method: "POST", body });

beforeEach(() => {
	jest.clearAllMocks();
	mockCaller.mockResolvedValue({ organisationId: "o1", projectId: "p1", databaseConfigId: "tenant-a", userId: "u1", canManage: false });
	mockPrincipal.mockResolvedValue({ permissions: new Set(["costs.read"]), orgWide: false });
	mockRead.mockResolvedValue({ rows: [] });
});

describe("POST /api/costs/repositories", () => {
	it("refuses malformed JSON", async () => {
		const response = await POST(post("{not json"));
		expect(response.status).toBe(400);
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("refuses a window longer than the tab reads", async () => {
		const response = await POST(post(JSON.stringify({ timeLimit: { start: "2026-01-01T00:00:00Z", end: "2026-11-01T00:00:00Z" } })));
		expect(response.status).toBe(400);
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("reads for the caller's own config and passes the caller's access", async () => {
		const response = await POST(post(JSON.stringify({ timeLimit: { start: "2026-11-01T00:00:00Z", end: "2026-11-08T00:00:00Z" }, databaseConfigId: "someone-else" })));
		expect(response.status).toBe(200);
		const [caller, window, viewer] = mockRead.mock.calls[0];
		expect(caller.databaseConfigId).toBe("tenant-a");
		expect(window.start.toISOString()).toBe("2026-11-01T00:00:00.000Z");
		expect(viewer).toEqual({ canReadAiCode: false, organisationWide: false });
	});

	it("opens AI code and every project to those who hold them", async () => {
		mockPrincipal.mockResolvedValue({ permissions: new Set(["costs.read", "ai_code.read"]), orgWide: true });
		await POST(post(""));
		expect(mockRead.mock.calls[0][2]).toEqual({ canReadAiCode: true, organisationWide: true });
	});
});
