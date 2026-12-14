/**
 * @jest-environment node
 *
 * SHIELD: the Costs report for a person or a machine carries their total —
 * seats, charges (extra usage included) and metered usage — with basis
 * "scoped", instead of no total at all. The project view still reads the
 * shared total with the bills.
 */
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_key: string, handler: unknown) => handler }));
jest.mock("@/lib/audit/route", () => ({ withAccessLog: (_key: string, handler: unknown) => handler, reportScope: jest.fn() }));
jest.mock("@/lib/platform/collector/read-context", () => ({
	collectorRequestContext: jest.fn(async (request: Request) => ({ body: await request.json(), tenantId: "tenant-a" })),
	collectorReadError: jest.fn(),
}));
jest.mock("@/lib/platform/collector/queries", () => ({
	parseWindow: (body: { timeLimit: { start: string; end: string } }) => [null, { start: new Date(body.timeLimit.start), end: new Date(body.timeLimit.end) }],
}));
jest.mock("@/lib/platform/collector/spend-report", () => ({
	getSpendReport: jest.fn(async (_w: unknown, _t: string, scope: { userName?: string }) => ({
		scope,
		totals: { seatCost: scope.userName ? 495.36 : 700, chargedCost: 4.64, chargeCost: 295.36 },
	})),
}));
jest.mock("@/lib/platform/spend/ai-cost", () => ({
	...jest.requireActual("@/lib/platform/spend/ai-cost"),
	readAiCost: jest.fn(async () => ({ total: 999, basis: "billed" })),
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { POST } from "@/app/api/visibility/spend-report/route";
import { readAiCost } from "@/lib/platform/spend/ai-cost";

const post = (body: object) =>
	(POST as unknown as (r: Request) => Promise<Response>)(
		new Request("http://x/api/visibility/spend-report", {
			method: "POST",
			body: JSON.stringify({ timeLimit: { start: "2026-10-01T00:00:00Z", end: "2026-10-31T00:00:00Z" }, ...body }),
		})
	);

describe("POST /api/visibility/spend-report", () => {
	it("gives a person their own total, extra usage included", async () => {
		const res = await post({ userName: "ana" });
		const { data } = await res.json();
		expect(data[0].aiCost).toMatchObject({ total: 500, subscriptions: 495.36, estimated: 4.64, basis: "scoped", apiBilled: null, cloudAi: null });
		expect(readAiCost).not.toHaveBeenCalled();
	});

	it("gives a machine its total the same way", async () => {
		const { data } = await (await post({ hostName: "laptop" })).json();
		expect(data[0].aiCost.basis).toBe("scoped");
	});

	it("reads the shared total for the project", async () => {
		const { data } = await (await post({})).json();
		expect(data[0].aiCost).toEqual({ total: 999, basis: "billed" });
	});
});
