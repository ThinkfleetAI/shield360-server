/**
 * @jest-environment node
 *
 * SHIELD: POST /api/ai-code/value — the AI cost is read only for someone who
 * may read costs; without that the panel still gets hours, and the spend
 * report is never read.
 */
const mockPrincipal = jest.fn();
const mockSpend = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_key: string, handler: unknown) => handler }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/app/api/ai-code/context", () => ({
	aiCodeRequestContext: jest.fn(async () => ({ body: {}, tenantId: "tenant-a", projectId: "p1" })),
}));
jest.mock("@/lib/platform/collector/read-context", () => ({ collectorReadError: jest.fn(() => Response.json({ err: "failed" }, { status: 500 })) }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => mockPrincipal(...a),
	allows: (permissions: Set<string>, key: string) => permissions.has(key),
}));
jest.mock("@/lib/platform/ai-code/settings", () => ({ readAiCodeSettings: jest.fn(async () => ({ hourlyRate: 100, minutesPerWrittenLine: 1 })) }));
jest.mock("@/lib/platform/ai-code/queries", () => ({
	windowFrom: () => ({ since: new Date("2026-10-01T00:00:00Z"), until: new Date("2026-10-31T00:00:00Z") }),
	summariseAiCode: jest.fn(async () => ({ aiLinesWritten: 120, reworkHours: 1, measuredShare: null, repos: [{ repoKey: "github.com/acme/shop", aiLinesWritten: 120, reworkHours: 1 }] })),
}));
jest.mock("@/lib/platform/collector/spend-report", () => ({ getSpendReport: (...a: unknown[]) => mockSpend(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { POST } from "@/app/api/ai-code/value/route";
import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";

const post = () => new Request("http://localhost/api/ai-code/value", { method: "POST", body: "{}" });

beforeEach(() => {
	jest.clearAllMocks();
	clearCommandCenterCache();
	mockSpend.mockResolvedValue({ output: [{ repository: "https://github.com/acme/shop", withSubscriptions: 50, withoutSubscriptions: 80 }] });
});

describe("POST /api/ai-code/value", () => {
	it("nets the AI cost of the same repositories for someone who may read costs", async () => {
		mockPrincipal.mockResolvedValue({ permissions: new Set(["ai_code.read", "costs.read"]) });
		const body = await (await POST(post())).json();
		// 120 lines × 1 min = 2 h; − 1 h = 1 h × $100 = $100; − $50 = $50.
		expect(body.data).toMatchObject({ hoursSaved: 1, value: 100, aiCost: 50, net: 50, aiCostState: "available" });
		expect(mockSpend.mock.calls[0][1]).toBe("tenant-a");
	});

	it("leaves the AI cost out, and never reads spend, without cost access", async () => {
		mockPrincipal.mockResolvedValue({ permissions: new Set(["ai_code.read"]) });
		const body = await (await POST(post())).json();
		expect(body.data).toMatchObject({ hoursSaved: 1, value: 100, aiCost: null, net: null, aiCostState: "no_access" });
		expect(mockSpend).not.toHaveBeenCalled();
	});

	it("keeps the hours when spend cannot be read", async () => {
		mockPrincipal.mockResolvedValue({ permissions: new Set(["ai_code.read", "costs.read"]) });
		mockSpend.mockRejectedValue(new Error("timeout"));
		const body = await (await POST(post())).json();
		expect(body.data).toMatchObject({ hoursSaved: 1, aiCostState: "unavailable" });
	});
});
