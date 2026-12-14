/**
 * @jest-environment node
 */
// SHIELD: cost per app — the one read of instrumented applications' priced
// usage by app. Its SQL binds every value a caller passes; its rows are split
// into what the total counts (vendors with no connected bill) and what is
// inside a connected bill; the Apps tab composes current, previous and daily
// rows into one report.

jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/platform/llm/cost", () => ({ getProviderKeyPath: () => ({ paths: [], keyPath: "SpanAttributes['gen_ai.system']" }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import { appSpend, composeAppCosts, readAppDaily, readAppUsage, readApplicationCosts, splitByApp, windowDays, type AppUsageRow } from "@/lib/platform/spend/app-cost";
import { appNameOf, appTracesHref } from "@/lib/platform/spend/app-cost-shared";

const window = { start: new Date("2026-10-10T00:00:00Z"), end: new Date("2026-10-13T00:00:00Z") };
const row = (app: string, vendor: string, amount: number, calls = 1, model = `${vendor}-model`): AppUsageRow => ({ app, provider: vendor, model, vendor, amount, calls, tokens: calls * 100 });

beforeEach(() => {
	(dataCollector as jest.Mock).mockReset();
	(dataCollector as jest.Mock).mockResolvedValue({ data: [], err: null });
});

describe("the app cost read", () => {
	it("binds the window, the app and the zone, and runs on the tenant's own data source", async () => {
		const hostile = "x' OR 1=1 --";
		await readAppUsage("tenant-a", window, { app: hostile });
		await readAppDaily("tenant-a", window, { app: hostile, zone: "Europe/London" });
		for (const [{ query, query_params }, type, tenant] of (dataCollector as jest.Mock).mock.calls) {
			expect(type).toBe("query");
			expect(tenant).toBe("tenant-a");
			expect(query).not.toContain(hostile);
			expect(query).not.toContain("2026-10-10");
			expect(query).toContain("{app:String}");
			expect(query_params).toEqual(expect.objectContaining({ app: hostile, start: window.start.toISOString(), end: window.end.toISOString() }));
			// Coding-agent usage is the collector's, not an app's.
			expect(query).toContain("coding_agent.client");
		}
		expect((dataCollector as jest.Mock).mock.calls[1][0].query_params.zone).toBe("Europe/London");
	});

	it("names the app from ServiceName, then service.name, then gen_ai.application_name", async () => {
		await readAppUsage("tenant-a", window);
		const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
		expect(query).toMatch(/coalesce\(nullIf\(ServiceName, ''\), nullIf\(ResourceAttributes\['service\.name'\], ''\), nullIf\(SpanAttributes\['gen_ai\.application_name'\], ''\), ''\)/);
		expect(query).not.toContain("{app:String}");
	});

	it("maps rows to billing vendors and sums one app", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({
			data: [
				{ app: "checkout", provider: "openai", model: "gpt-4o", amount: "1.5", calls: "3", tokens: "900" },
				{ app: "checkout", provider: "", model: "claude-sonnet-4", amount: 0.5, calls: 1, tokens: 100 },
			],
			err: null,
		});
		const rows = await readAppUsage("tenant-a", window);
		expect(rows.map((r) => r.vendor)).toEqual(["openai", "anthropic"]);
		expect(await appSpend("tenant-a", window, "checkout")).toBe(2);
	});

	it("throws on a failed read, and reads a missing table as no cost", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ data: null, err: "Code: 241. Memory limit" });
		await expect(readAppUsage("tenant-a", window)).rejects.toThrow();
		(dataCollector as jest.Mock).mockResolvedValue({ data: null, err: "UNKNOWN_TABLE otel_traces" });
		await expect(readAppUsage("tenant-a", window)).resolves.toEqual([]);
	});
});

describe("splitByApp", () => {
	it("counts usage on unbilled vendors and keeps billed usage inside the bill", () => {
		const split = splitByApp([row("a", "openai", 4, 2, "gpt-4o"), row("a", "mistral", 1, 1), row("b", "openai", 2)], new Set(["openai"]));
		expect(split).toEqual([
			expect.objectContaining({ app: "a", amount: 5, counted: 1, inBill: 4, calls: 3, topModel: "gpt-4o" }),
			expect.objectContaining({ app: "b", amount: 2, counted: 0, inBill: 2 }),
		]);
	});
});

describe("composeAppCosts", () => {
	it("adds the change on the period before, cost per call and a daily series", () => {
		const report = composeAppCosts({
			window,
			current: [row("a", "mistral", 6, 3), row("new", "mistral", 1)],
			previous: [row("a", "mistral", 4), row("gone", "mistral", 2)],
			daily: [
				{ app: "a", day: "2026-10-10", amount: 1 },
				{ app: "a", day: "2026-10-12", amount: 5 },
				{ app: "a", day: "2026-09-01", amount: 99 },
			],
			billedVendors: new Set(),
		});
		expect(report.basis).toBe("estimate");
		expect(report.days).toEqual(["2026-10-10", "2026-10-11", "2026-10-12"]);
		expect(report.apps[0]).toMatchObject({ app: "a", amount: 6, previous: 4, change: 0.5, costPerCall: 2, daily: [1, 0, 5] });
		expect(report.apps[1]).toMatchObject({ app: "new", change: null, daily: [0, 0, 0] });
		expect(report.totals).toMatchObject({ amount: 7, counted: 7, inBill: 0, previous: 6, calls: 4 });
		expect(report.previousWindow).toEqual({ start: "2026-10-07T00:00:00.000Z", end: "2026-10-10T00:00:00.000Z" });
	});

	it("covers the days a window touches, the last one in part", () => {
		expect(windowDays({ start: new Date("2026-10-10T18:00:00Z"), end: new Date("2026-10-11T06:00:00Z") })).toEqual(["2026-10-10", "2026-10-11"]);
	});
});

describe("readApplicationCosts", () => {
	it("reads the current, previous and daily rows and the connected bills, all for the caller's tenant", async () => {
		(dataCollector as jest.Mock).mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("count() AS amount")) return { data: [{ source: "openai_costs", amount: 3 }], err: null };
			if (query.includes("AS day")) return { data: [{ app: "a", day: "2026-10-11", amount: 2 }], err: null };
			if (query.includes("gen_ai.usage.cost")) return { data: [{ app: "a", provider: "openai", model: "gpt-4o", amount: 2, calls: 4, tokens: 10 }], err: null };
			return { data: [], err: null };
		});
		const report = await readApplicationCosts("tenant-a", window);
		expect(report.billedVendors).toEqual(["openai"]);
		expect(report.apps[0]).toMatchObject({ app: "a", amount: 2, inBill: 2, counted: 0, previous: 2, change: 0 });
		for (const [, , tenant] of (dataCollector as jest.Mock).mock.calls) expect(tenant).toBe("tenant-a");
	});
});

describe("app names", () => {
	it("accepts a service name and refuses empty, long or control-character names", () => {
		expect(appNameOf("  checkout-api ")).toBe("checkout-api");
		expect(appNameOf("")).toBeNull();
		expect(appNameOf("a".repeat(257))).toBeNull();
		expect(appNameOf("bad\u0007")).toBeNull();
		expect(appNameOf(7)).toBeNull();
	});

	it("links to the app's traces on the Telemetry filter", () => {
		expect(appTracesHref("checkout api")).toBe("/logs/traces?services=checkout+api");
	});
});
