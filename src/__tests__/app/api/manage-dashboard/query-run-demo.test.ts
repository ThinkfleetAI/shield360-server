/** @jest-environment node */
// SHIELD: demo — /api/manage-dashboard/query/run runs saved widgets only in
// the demo: no caller SQL, and filter values that cannot leave a quoted literal.
const mockSession = jest.fn();
jest.mock("next-auth/next", () => ({ getServerSession: () => mockSession() }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { organisationUser: { findFirst: async () => ({ organisationId: "customer-org-1" }) } },
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "u" })) }));
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: jest.fn(async () => null) }));
jest.mock("@/lib/platform/manage-dashboard/widget", () => ({ runWidgetQuery: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/posthog", () => ({ __esModule: true, default: { fireEvent: jest.fn() } }));

import getMessage from "@/constants/messages";
import { POST } from "@/app/api/manage-dashboard/query/run/route";
import { runWidgetQuery } from "@/lib/platform/manage-dashboard/widget";
import { plainDemoFilter } from "@/lib/demo/dashboard-query";

const DEMO_USER = "demouser_northwind01";
const saved = { ...process.env };
const run = (body: unknown, headers: Record<string, string> = {}) =>
	POST(new Request("http://x/api/manage-dashboard/query/run", { method: "POST", body: JSON.stringify(body), headers }) as never);
const savedWidget = {
	widgetId: "w1",
	filter: { timeLimit: { start: "2026-10-01T00:00:00.000Z", end: "2026-10-09 23:59:59", type: "7D" }, vendor: "claude-code", user: "Ana Souza", environment: "production" },
};

beforeEach(() => {
	jest.clearAllMocks();
	jest.spyOn(console, "log").mockImplementation(() => undefined);
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_DEMO_ORGANISATION_ID = "demoorg_northwind01";
	process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
	mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
});
afterEach(() => (console.log as jest.Mock).mockRestore());
afterAll(() => {
	process.env = saved;
});

describe("dashboard queries in the demo", () => {
	it("still renders saved widgets", async () => {
		const res = await run(savedWidget);
		expect(res.status).toBe(200);
		expect(runWidgetQuery).toHaveBeenCalledWith("w1", expect.objectContaining({ userQuery: undefined }));
	});

	it("refuses any caller-supplied query, structured query, source or signal", async () => {
		for (const extra of [
			{ userQuery: "SELECT count() FROM numbers(1000000000000) WHERE 'otel_traces' != ''" },
			{ structuredQuery: { signal: "traces" } },
			{ sourceId: "src-1" },
			{ signal: "logs" },
		]) {
			const res = await run({ ...savedWidget, ...extra });
			expect(res.status).toBe(403);
			expect((await res.json()).err).toBe(getMessage().DEMO_QUERY_REFUSED);
		}
		expect(runWidgetQuery).not.toHaveBeenCalled();
	});

	it("refuses filter values that could leave the saved SQL's quotes", async () => {
		for (const start of [
			"x') AS start_time, (SELECT count() FROM numbers(1000000000000)) AS boom, parseDateTimeBestEffort('x",
			"2026-10-01\\' OR 1=1 --",
			"a;b",
			"{{filter.user}}",
			"a/*b*/",
		]) {
			const res = await run({ widgetId: "w1", filter: { timeLimit: { start } } });
			expect([start, res.status]).toEqual([start, 400]);
		}
		const header = await run({ widgetId: "w1", filter: {} }, { "x-shield360-environment": "prod') OR ('1" });
		expect(header.status).toBe(400);
		expect(runWidgetQuery).not.toHaveBeenCalled();
	});

	it("leaves everybody outside the demo alone", async () => {
		mockSession.mockResolvedValue({ user: { id: "someone-else-1" } });
		const res = await run({ ...savedWidget, userQuery: "SELECT 1" });
		expect(res.status).toBe(200);
		expect(runWidgetQuery).toHaveBeenCalled();
	});

	it("knows a plain filter", () => {
		expect(plainDemoFilter(savedWidget.filter)).toBe(true);
		expect(plainDemoFilter({ ids: [1, 2, 3], on: true, none: null })).toBe(true);
		expect(plainDemoFilter({ a: { b: { c: { d: { e: "too deep" } } } } })).toBe(false);
		expect(plainDemoFilter({ n: Number.NaN })).toBe(false);
		expect(plainDemoFilter("x".repeat(257))).toBe(false);
	});
});
