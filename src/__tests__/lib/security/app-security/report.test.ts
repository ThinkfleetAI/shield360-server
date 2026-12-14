/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { appListQueries, appSecurityQueries, getAppSecurityReport, listSecurityApps, mergeTrend } from "@/lib/security/app-security/report";

// SHIELD: security per app — the app's name is bound, never written into a
// query; collector tables keep the tenant's predicate; a section the caller
// may not read is never queried; a missing table is "not available yet".

const TENANT = "cfg-acme";
const WINDOW = { start: new Date("2026-10-20T00:00:00Z"), end: new Date("2026-10-27T00:00:00Z") };
const APP = "checkout-api";
const ALL = { guard: true, injection: true, evaluations: true, findings: true, calls: true };
const shared = intelligenceDataCollector as jest.Mock;
const own = connectorDataCollector as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
	shared.mockResolvedValue({ err: null, data: [] });
	own.mockResolvedValue({ err: null, data: [] });
});

describe("queries", () => {
	it("bind the app, and scope collector tables to the tenant", () => {
		const q = appSecurityQueries(TENANT, WINDOW);
		for (const [name, sql] of Object.entries(q)) {
			expect(sql).toContain("{app:String}");
			expect(sql).toMatch(/LIMIT|count|uniqExact/);
			if (/guard|injection|findings/.test(name)) expect(sql).toContain(`database_config_id = '${TENANT}'`);
		}
		expect(q.traffic).toContain("ServiceName = {app:String}");
		expect(q.evaluationsTotals).toContain("meta['service.name'] = {app:String}");
	});

	it("count no people or computers", () => {
		const all = Object.values(appSecurityQueries(TENANT, WINDOW)).join("\n");
		expect(all).not.toMatch(/user_name|host_name/);
	});

	it("refuse a tenant that is not one", () => {
		expect(() => appSecurityQueries("x'; DROP", WINDOW)).toThrow();
		expect(() => appListQueries("", WINDOW)).toThrow();
	});
});

describe("getAppSecurityReport", () => {
	it("passes the app as a parameter and never in the query text", async () => {
		const app = "Checkout API";
		await getAppSecurityReport(TENANT, WINDOW, app, ALL);
		const calls = [...shared.mock.calls, ...own.mock.calls];
		expect(calls.length).toBeGreaterThan(0);
		for (const [params, , tenant] of calls) {
			expect(params.query).not.toContain(app);
			expect(params.query_params).toEqual({ app });
			expect(tenant).toBe(TENANT);
		}
	});

	it("reads only the sections asked for", async () => {
		const report = await getAppSecurityReport(TENANT, WINDOW, APP, { guard: true, injection: false, evaluations: false, findings: false, calls: false });
		expect(own).not.toHaveBeenCalled();
		const queries = shared.mock.calls.map(([p]) => p.query).join("\n");
		expect(queries).not.toContain("shield360_injection_events");
		expect(report).toMatchObject({ injection: null, evaluations: null, findings: null, traffic: null });
	});

	it("shapes counts, and marks a missing table unavailable rather than failing", async () => {
		shared.mockImplementation(async ({ query }: { query: string }) =>
			/countIf\(action = 'block'\) AS blocked, countIf/.test(query) && query.includes("injection")
				? { err: null, data: [{ events: "3", blocked: "1", warned: "2" }] }
				: query.includes("SELECT count() AS events")
					? { err: null, data: [{ events: "5", blocked: "2", redacted: "1", warned: "2" }] }
					: { err: null, data: [] }
		);
		own.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("otel_traces")
				? { err: null, data: [{ calls: "40", requests: "12" }] }
				: { err: "Code: 60. DB::Exception: Table default.shield360_evaluation doesn't exist. (UNKNOWN_TABLE)", data: [] }
		);
		const report = await getAppSecurityReport(TENANT, WINDOW, APP, ALL);
		expect(report.guard).toMatchObject({ events: 5, blocked: 2, redacted: 1, warned: 2 });
		expect(report.traffic).toEqual({ calls: 40, requests: 12 });
		expect(report.evaluations).toBeNull();
		expect(report.unavailable).toEqual(expect.arrayContaining(["evaluations", "findings"]));
	});

	it("refuses an app that is not a well-formed name", async () => {
		await expect(getAppSecurityReport(TENANT, WINDOW, "x' OR 1=1", ALL)).rejects.toThrow();
		expect(shared).not.toHaveBeenCalled();
	});
});

describe("mergeTrend", () => {
	it("adds the three series into one, by bucket", () => {
		expect(mergeTrend([{ bucket: "2026/10/21", n: 2 }], [{ bucket: "2026/10/20", n: 1 }, { bucket: "2026/10/21", n: 3 }], [{ bucket: "2026/10/21", n: "4" }])).toEqual([
			{ bucket: "2026/10/20", guard: 0, injection: 1, evaluations: 0 },
			{ bucket: "2026/10/21", guard: 2, injection: 3, evaluations: 4 },
		]);
	});
});

describe("listSecurityApps", () => {
	it("merges apps from every source, keeps well-formed names only, and survives a missing table", async () => {
		shared.mockResolvedValueOnce({ err: null, data: [{ app: "billing" }, { app: "bad'name" }] });
		shared.mockResolvedValueOnce({ err: "UNKNOWN_TABLE", data: [] });
		shared.mockResolvedValueOnce({ err: null, data: [{ app: "billing" }] });
		own.mockResolvedValueOnce({ err: null, data: [{ app: "checkout-api" }] });
		expect(await listSecurityApps(TENANT, WINDOW)).toEqual(["billing", "checkout-api"]);
	});
});
