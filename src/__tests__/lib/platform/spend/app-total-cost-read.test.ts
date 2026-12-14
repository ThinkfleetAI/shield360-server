/**
 * @jest-environment node
 */
// SHIELD: cost to run each app — the reads: the bill's days for a period, the
// bill read bound and tenant-scoped, AI services kept apart, and one ledger
// failing without blanking the others.

jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/platform/compute-cost/read", () => ({ readComputeCosts: jest.fn() }));
jest.mock("@/lib/platform/spend/app-cost", () => ({ readAppUsage: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import { readComputeCosts } from "@/lib/platform/compute-cost/read";
import { readAppUsage } from "@/lib/platform/spend/app-cost";
import { billDaysOf, readAppTotalCosts, readBillForPeriod } from "@/lib/platform/spend/app-total-cost";

const collector = dataCollector as jest.Mock;
const DAY = { start: new Date("2026-12-01T12:00:00Z"), end: new Date("2026-12-02T12:00:00Z") };
const MONTH = { start: new Date("2026-11-02T00:00:00Z"), end: new Date("2026-12-02T00:00:00Z") };

beforeEach(() => {
	collector.mockReset();
	(readComputeCosts as jest.Mock).mockReset();
	(readAppUsage as jest.Mock).mockReset();
});

describe("the bill's days for a period", () => {
	it("reads a period of 7 days or more as Costs → Cloud does: its own days", () => {
		expect(billDaysOf(MONTH)).toEqual({ from: "2026-11-02", to: "2026-12-02", rate: false });
	});

	it("reads a shorter period as the daily rate of the last 7 complete days", () => {
		expect(billDaysOf(DAY)).toEqual({ from: "2026-11-25", to: "2026-12-01", rate: true });
	});
});

describe("the bill read", () => {
	it("binds the days, runs on the tenant's own data source with its predicate, and keeps AI services apart", async () => {
		collector.mockImplementation(({ query }: { query: string }) =>
			Promise.resolve(
				query.includes("uniqExact(day)")
					? { data: [{ days: 7 }] }
					: {
							data: [
								{ project: "", item: "Amazon Elastic Compute Cloud - Compute", amount: 70 },
								{ project: "base316", item: "Amazon Bedrock", amount: 14 },
							],
						}
			)
		);
		const bill = await readBillForPeriod("tenant-a", DAY);
		for (const [arg, kind, tenant] of collector.mock.calls) {
			expect(kind).toBe("query");
			expect(tenant).toBe("tenant-a");
			expect(arg.query).toContain("'tenant-a'");
			expect(arg.query).toContain("{from:String}");
			expect(arg.query).toContain("{to:String}");
			expect(arg.query_params).toEqual({ from: "2026-11-25", to: "2026-12-01" });
		}
		// 24 hours at the rate of 7 days: a seventh.
		expect(bill.lines).toEqual([{ project: "", service: "Amazon Elastic Compute Cloud - Compute", amount: 10 }]);
		expect(bill.aiServices).toBe(2);
		expect(bill.billedTotal).toBe(84);
		expect(bill.connected).toBe(true);
		expect(bill.rate).toBe(true);
	});

	it("refuses a malformed tenant before running anything", async () => {
		await expect(readBillForPeriod("x' OR 1=1 --", DAY)).rejects.toThrow();
		expect(collector).not.toHaveBeenCalled();
	});

	it("reads a data source with no costs table as no bill", async () => {
		collector.mockResolvedValue({ err: "UNKNOWN_TABLE shield360_vendor_costs_v2" });
		const bill = await readBillForPeriod("tenant-a", MONTH);
		expect(bill.connected).toBe(false);
		expect(bill.lines).toEqual([]);
	});
});

describe("the report", () => {
	it("reads every ledger for the caller's tenant and window", async () => {
		(readComputeCosts as jest.Mock).mockResolvedValue({
			apps: [{ app: "base316-api", namespaces: ["base316-prod"], pods: 1, cost: 1, servicesCost: 0, serversCost: 0 }],
			clusters: [],
			hours: 24,
			totals: { idle: 0, overhead: 0 },
			empty: false,
		});
		(readAppUsage as jest.Mock).mockResolvedValue([
			{ app: "base316-api", provider: "anthropic", model: "m", vendor: "anthropic", amount: 0.5, calls: 2, tokens: 10 },
			{ app: "base316-api", provider: "openai", model: "n", vendor: "openai", amount: 0.25, calls: 1, tokens: 10 },
		]);
		collector.mockResolvedValue({ data: [] });
		const report = await readAppTotalCosts("tenant-a", DAY);
		expect((readComputeCosts as jest.Mock).mock.calls[0][0]).toBe("tenant-a");
		expect((readAppUsage as jest.Mock).mock.calls[0][0]).toBe("tenant-a");
		expect(report.apps).toHaveLength(1);
		expect(report.apps[0].key).toBe("base316");
		expect(report.apps[0].ai).toBe(0.75);
		expect(report.apps[0].aiCalls).toBe(3);
		expect(report.bill.connected).toBe(false);
	});

	it("shows a ledger that failed as unavailable rather than failing the page", async () => {
		(readComputeCosts as jest.Mock).mockRejectedValue(new Error("timeout"));
		(readAppUsage as jest.Mock).mockResolvedValue([]);
		collector.mockResolvedValue({ data: [] });
		const report = await readAppTotalCosts("tenant-a", DAY);
		expect(report.compute.available).toBe(false);
		expect(report.ai.available).toBe(true);
		expect(report.bill.available).toBe(true);
	});

	it("refuses a malformed tenant before reading any ledger", async () => {
		await expect(readAppTotalCosts("../other", DAY)).rejects.toThrow();
		expect(readComputeCosts).not.toHaveBeenCalled();
		expect(readAppUsage).not.toHaveBeenCalled();
	});
});
