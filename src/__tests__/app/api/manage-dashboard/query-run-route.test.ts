// These suites test what the handler does, not who may call it: authorisation
// has its own suite. An owner is signed in so the route's permission check
// passes and the handler runs.
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => ({
		kind: "user",
		userId: "test-user",
		organisationId: "test-org",
		roleKey: "owner",
		permissions: new Set(["*"]),
	})),
}));


jest.mock("@/lib/session", () => ({
	getCurrentUser: jest.fn(),
}));
jest.mock("@/lib/platform/manage-dashboard/widget", () => ({
	runWidgetQuery: jest.fn(),
	// SHIELD: dashboard variables — the options queries.
	runDashboardSql: jest.fn(),
}));
const mockBoardVariables = jest.fn();
jest.mock("@/lib/platform/manage-dashboard/board", () => ({
	getBoardVariables: (...a: unknown[]) => mockBoardVariables(...a),
}));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: async () => ({ id: "cfg_a" }) }));
jest.mock("@/lib/posthog", () => ({
	__esModule: true,
	default: { fireEvent: jest.fn() },
}));

import { POST } from "@/app/api/manage-dashboard/query/run/route";
import { getCurrentUser } from "@/lib/session";
import { runWidgetQuery } from "@/lib/platform/manage-dashboard/widget";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { runDashboardSql } from "@/lib/platform/manage-dashboard/widget";
import { clearVariableOptionsCache } from "@/lib/platform/manage-dashboard/variable-options";

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({
		status: init?.status ?? 200,
		json: async () => body,
	}),
};

function jsonRequest(body: unknown) {
	return {
		json: jest.fn().mockResolvedValue(body),
	} as unknown as Request;
}

function invalidJsonRequest() {
	return {
		json: jest.fn().mockRejectedValue(new Error("bad json")),
	} as unknown as Request;
}

describe("manage-dashboard query/run route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		setLimiter(new MemoryLimiter());
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "user1" });
		(runWidgetQuery as jest.Mock).mockResolvedValue({ data: [] });
		mockBoardVariables.mockResolvedValue([]);
		clearVariableOptionsCache();
	});

	// SHIELD: dashboard variables.
	it("drops a vars filter the caller sent, so only validated values ever bind", async () => {
		await POST(jsonRequest({ widgetId: "w1", filter: { vars: { service: "x' OR 1=1" } } }) as never);
		expect((runWidgetQuery as jest.Mock).mock.calls[0][1].filter).not.toHaveProperty("vars");
	});

	it("binds only chosen values on each variable's allowed list, worked out on the server", async () => {
		const BOARD = "11111111-2222-3333-4444-555555555555";
		mockBoardVariables.mockResolvedValue([
			{ name: "service", label: "Service", kind: "service", multi: true, includeAll: true },
			{ name: "tier", label: "Tier", kind: "custom", values: ["gold", "free"], multi: false, includeAll: false },
		]);
		(runDashboardSql as jest.Mock).mockResolvedValue({ data: [{ value: "checkout" }, { value: "search" }] });
		await POST(
			jsonRequest({ widgetId: "w1", filter: {}, boardId: BOARD, variables: { service: ["checkout", "evil"], tier: ["platinum"] } }) as never
		);
		expect(mockBoardVariables).toHaveBeenCalledWith(BOARD);
		expect((runDashboardSql as jest.Mock).mock.calls[0][0]).toContain("SELECT DISTINCT ServiceName");
		expect((runWidgetQuery as jest.Mock).mock.calls[0][1].filter.vars).toEqual({ service: ["checkout"], tier: "gold" });
	});

	it("ignores a board id that is not a UUID", async () => {
		await POST(jsonRequest({ widgetId: "w1", filter: {}, boardId: "x' OR 1=1", variables: {} }) as never);
		expect(mockBoardVariables).not.toHaveBeenCalled();
	});

	it("requires authentication", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue(null);

		const response = await POST(
			jsonRequest({
				widgetId: "w1",
				filter: {},
			}) as never
		);

		expect(response.status).toBe(401);
		expect(runWidgetQuery).not.toHaveBeenCalled();
	});

	it("rejects invalid JSON", async () => {
		const response = await POST(invalidJsonRequest() as never);
		expect(response.status).toBe(400);
		expect(runWidgetQuery).not.toHaveBeenCalled();
	});

	it("rejects a missing widgetId", async () => {
		const response = await POST(jsonRequest({ filter: {} }) as never);
		expect(response.status).toBe(400);
		expect(runWidgetQuery).not.toHaveBeenCalled();
	});

	it("rejects a non-string userQuery", async () => {
		const response = await POST(
			jsonRequest({ widgetId: "w1", filter: {}, userQuery: { sql: "SELECT 1" } }) as never
		);
		expect(response.status).toBe(400);
		expect(runWidgetQuery).not.toHaveBeenCalled();
	});

	it("limits ad-hoc SQL per person and answers 429 past the limit", async () => {
		const body = { widgetId: "w1", filter: {}, userQuery: "SELECT 1" };
		for (let i = 0; i < 60; i++) {
			expect((await POST(jsonRequest(body) as never)).status).toBe(200);
		}
		const limited = await POST(jsonRequest(body) as never);
		expect(limited.status).toBe(429);
		expect(runWidgetQuery).toHaveBeenCalledTimes(60);

		// Another person has their own allowance, and saved widgets still run.
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "user2" });
		expect((await POST(jsonRequest(body) as never)).status).toBe(200);
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "user1" });
		expect((await POST(jsonRequest({ widgetId: "w1", filter: {} }) as never)).status).toBe(200);
	});

	it("limits saved-widget runs per person", async () => {
		process.env.SHIELD360_DASHBOARD_QUERY_RUNS_PER_MINUTE = "3";
		try {
			for (let i = 0; i < 3; i++) {
				expect((await POST(jsonRequest({ widgetId: "w1", filter: {} }) as never)).status).toBe(200);
			}
			expect((await POST(jsonRequest({ widgetId: "w1", filter: {} }) as never)).status).toBe(429);
		} finally {
			delete process.env.SHIELD360_DASHBOARD_QUERY_RUNS_PER_MINUTE;
		}
	});

	it("runs the widget query when authenticated", async () => {
		const response = await POST(
			jsonRequest({
				widgetId: "w1",
				filter: { timeLimit: { start: "", end: "" } },
				sourceId: "src-1",
				signal: "traces",
			}) as never
		);

		expect(response.status).toBe(200);
		expect(runWidgetQuery).toHaveBeenCalledWith("w1", {
			userQuery: undefined,
			filter: {
				timeLimit: { start: "", end: "" },
				environment: undefined,
			},
			sourceId: "src-1",
			signal: "traces",
		});
	});

	it("passes the widget id as the PostHog sample key", async () => {
		const PostHogServer = (await import("@/lib/posthog")).default;

		await POST(
			jsonRequest({
				widgetId: "w1",
				filter: {},
			}) as never
		);

		expect(PostHogServer.fireEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "DASHBOARD_QUERY_RUN_SUCCESS",
				sampleKey: "w1",
			})
		);
	});
});