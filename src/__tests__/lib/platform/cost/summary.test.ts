jest.mock("@/lib/platform/llm/cost", () => ({
	getTotalCost: jest.fn(),
}));

jest.mock("@/lib/platform/evaluation/analytics", () => ({
	getEvaluationAnalytics: jest.fn(),
}));

jest.mock("@/lib/platform/openground/cost-analytics", () => ({
	getOpengroundTotalCost: jest.fn(),
}));

jest.mock("@/lib/platform/coding-agents/cost", () => ({
	getCodingAgentsTotalCost: jest.fn(),
}));

jest.mock("@/lib/platform/chat/cost", () => ({
	getOtterTotalCost: jest.fn(),
}));

jest.mock("@/lib/platform/collector/cost", () => ({
	getCollectorSpend: jest.fn(),
}));

jest.mock("@/lib/platform/collector/spend-report", () => ({
	getSpendSummary: jest.fn(),
}));

jest.mock("@/lib/platform/spend/ai-cost", () => ({
	readAiCost: jest.fn(),
}));

import { getTotalCost } from "@/lib/platform/llm/cost";
import { getEvaluationAnalytics } from "@/lib/platform/evaluation/analytics";
import { getOpengroundTotalCost } from "@/lib/platform/openground/cost-analytics";
import { getCodingAgentsTotalCost } from "@/lib/platform/coding-agents/cost";
import { getOtterTotalCost } from "@/lib/platform/chat/cost";
import { getCollectorSpend } from "@/lib/platform/collector/cost";
import { getCostSummary } from "@/lib/platform/cost/summary";
import { getSpendSummary } from "@/lib/platform/collector/spend-report";
import { readAiCost } from "@/lib/platform/spend/ai-cost";

const mockedGetTotalCost = getTotalCost as jest.MockedFunction<typeof getTotalCost>;
const mockedGetEvaluationAnalytics =
	getEvaluationAnalytics as jest.MockedFunction<typeof getEvaluationAnalytics>;
const mockedGetOpengroundTotalCost =
	getOpengroundTotalCost as jest.MockedFunction<typeof getOpengroundTotalCost>;
const mockedGetCodingAgentsTotalCost =
	getCodingAgentsTotalCost as jest.MockedFunction<
		typeof getCodingAgentsTotalCost
	>;
const mockedGetOtterTotalCost = getOtterTotalCost as jest.MockedFunction<
	typeof getOtterTotalCost
>;

const params = {
	timeLimit: {
		start: new Date("2024-01-01"),
		end: new Date("2024-01-02"),
		type: "custom",
	},
};

describe("getCostSummary", () => {
	beforeEach(() => {
		mockedGetTotalCost.mockReset();
		mockedGetEvaluationAnalytics.mockReset();
		mockedGetOpengroundTotalCost.mockReset();
		mockedGetCodingAgentsTotalCost.mockReset();
		mockedGetOtterTotalCost.mockReset();
	});

	// SHIELD: without a tenant there is no collector or bill to read: the
	// total is the instrumented sources' recorded cost. Coding agents' figure
	// is API-rate value (plan-covered or not), so it is never in the total.
	it("sums llm, otter, evaluations, and openground costs, leaving coding agents' API-rate value out", async () => {
		mockedGetTotalCost.mockResolvedValue({
			data: [{ total_usage_cost: 1.5, previous_total_usage_cost: 1 }],
		});
		mockedGetCodingAgentsTotalCost.mockResolvedValue({
			data: [{ total_cost: 0.4, previous_total_cost: 0.2 }],
		});
		mockedGetOtterTotalCost.mockResolvedValue({
			data: [{ total_cost: 0.1, previous_total_cost: 0.05 }],
		});
		mockedGetEvaluationAnalytics.mockResolvedValue({
			configured: true,
			data: [{ total_cost: 0.25, previous_total_cost: 0.1 }],
		} as Awaited<ReturnType<typeof getEvaluationAnalytics>>);
		mockedGetOpengroundTotalCost.mockResolvedValue({
			data: [{ total_cost: 0.75, previous_total_cost: 0.5 }],
		});

		const res = await getCostSummary(params);

		expect(res.data[0]).toEqual({
			total_platform_cost: 2.6,
			previous_total_platform_cost: expect.closeTo(1.65, 10),
			llm_cost: 1.5,
			previous_llm_cost: 1,
			coding_agents_cost: 0.4,
			previous_coding_agents_cost: 0.2,
			otter_cost: 0.1,
			previous_otter_cost: 0.05,
			evaluations_cost: 0.25,
			previous_evaluations_cost: 0.1,
			openground_cost: 0.75,
			previous_openground_cost: 0.5,
			collector_cost: 0,
			previous_collector_cost: 0,
			collector_seat_cost: 0,
			collector_metered_cost: 0,
			collector_api_equivalent: 0,
			previous_collector_api_equivalent: 0,
		});
	});

	it("zeros every bucket when data rows are empty", async () => {
		mockedGetTotalCost.mockResolvedValue({ data: [] });
		mockedGetCodingAgentsTotalCost.mockResolvedValue({ data: [] });
		mockedGetOtterTotalCost.mockResolvedValue({ data: [] });
		mockedGetEvaluationAnalytics.mockResolvedValue({
			configured: true,
			data: [],
		} as Awaited<ReturnType<typeof getEvaluationAnalytics>>);
		mockedGetOpengroundTotalCost.mockResolvedValue({ data: [] });

		const res = await getCostSummary(params);

		expect(res.data[0]).toEqual({
			total_platform_cost: 0,
			previous_total_platform_cost: 0,
			llm_cost: 0,
			previous_llm_cost: 0,
			coding_agents_cost: 0,
			previous_coding_agents_cost: 0,
			otter_cost: 0,
			previous_otter_cost: 0,
			evaluations_cost: 0,
			previous_evaluations_cost: 0,
			openground_cost: 0,
			previous_openground_cost: 0,
			collector_cost: 0,
			previous_collector_cost: 0,
			collector_seat_cost: 0,
			collector_metered_cost: 0,
			collector_api_equivalent: 0,
			previous_collector_api_equivalent: 0,
		});
	});

	it("treats missing and NaN cost fields as zero", async () => {
		mockedGetTotalCost.mockResolvedValue({
			data: [{ total_usage_cost: "bad", previous_total_usage_cost: undefined }],
		});
		mockedGetCodingAgentsTotalCost.mockResolvedValue({
			data: [{ total_cost: null, previous_total_cost: Number.NaN }],
		});
		mockedGetOtterTotalCost.mockResolvedValue({
			data: [{} as { total_cost: number; previous_total_cost: number }],
		});
		mockedGetEvaluationAnalytics.mockResolvedValue({
			configured: true,
			data: [{ total_cost: "" as unknown as number, previous_total_cost: "x" as unknown as number }],
		} as unknown as Awaited<ReturnType<typeof getEvaluationAnalytics>>);
		mockedGetOpengroundTotalCost.mockResolvedValue({
			data: [{ total_cost: 0, previous_total_cost: false as unknown as number }],
		});

		const res = await getCostSummary(params);

		expect(res.data[0].total_platform_cost).toBe(0);
		expect(res.data[0].previous_total_platform_cost).toBe(0);
		expect(res.data[0].llm_cost).toBe(0);
		expect(res.data[0].coding_agents_cost).toBe(0);
		expect(res.data[0].otter_cost).toBe(0);
		expect(res.data[0].evaluations_cost).toBe(0);
		expect(res.data[0].openground_cost).toBe(0);
	});

	it("falls back when firstRow data is non-array or non-object", async () => {
		mockedGetTotalCost.mockResolvedValue({
			data: null as unknown as never[],
		});
		mockedGetCodingAgentsTotalCost.mockResolvedValue({
			data: [null] as unknown as never[],
		});
		mockedGetOtterTotalCost.mockResolvedValue({
			data: ["not-an-object"] as unknown as never[],
		});
		mockedGetEvaluationAnalytics.mockResolvedValue({
			configured: false,
			data: undefined as unknown as never[],
		} as Awaited<ReturnType<typeof getEvaluationAnalytics>>);
		mockedGetOpengroundTotalCost.mockResolvedValue({
			data: { total_cost: 99 } as unknown as never[],
		});

		const res = await getCostSummary(params);

		expect(res.data[0]).toEqual({
			total_platform_cost: 0,
			previous_total_platform_cost: 0,
			llm_cost: 0,
			previous_llm_cost: 0,
			coding_agents_cost: 0,
			previous_coding_agents_cost: 0,
			otter_cost: 0,
			previous_otter_cost: 0,
			evaluations_cost: 0,
			previous_evaluations_cost: 0,
			openground_cost: 0,
			previous_openground_cost: 0,
			collector_cost: 0,
			previous_collector_cost: 0,
			collector_seat_cost: 0,
			collector_metered_cost: 0,
			collector_api_equivalent: 0,
			previous_collector_api_equivalent: 0,
		});
	});
});

describe("the collector bucket", () => {
	const window = {
		timeLimit: {
			start: "2026-09-01T00:00:00.000Z",
			end: "2026-09-15T00:00:00.000Z",
			type: "CUSTOM",
		},
	} as never;

	const spend = getCollectorSpend as jest.Mock;

	beforeEach(() => {
		jest.clearAllMocks();
		for (const mock of [
			mockedGetTotalCost,
			mockedGetEvaluationAnalytics,
			mockedGetOpengroundTotalCost,
			mockedGetCodingAgentsTotalCost,
			mockedGetOtterTotalCost,
		]) {
			(mock as jest.Mock).mockResolvedValue({ data: [{}] });
		}
		spend.mockResolvedValue({
			billed: 200,
			seatCost: 180,
			meteredCost: 20,
			apiEquivalent: 640,
		});
		(getSpendSummary as jest.Mock).mockResolvedValue({ totals: { seatCost: 180, chargedCost: 20, chargedByVendor: { anthropic: 20 } } });
		(readAiCost as jest.Mock).mockResolvedValueOnce({ total: 200 }).mockResolvedValueOnce({ total: 150 });
	});

	// SHIELD: the buckets overlap (the collector and the coding-agent spans
	// both see Claude Code), so the total is the shared definition, not a sum.
	it("is the shared total AI cost, not the sum of overlapping buckets", async () => {
		(mockedGetCodingAgentsTotalCost as jest.Mock).mockResolvedValue({ data: [{ total_cost: 90, previous_total_cost: 0 }] });
		const result = await getCostSummary(window, { tenantId: "db-1" });
		const row = result.data[0];
		expect(row.collector_cost).toBe(200);
		expect(row.collector_seat_cost).toBe(180);
		expect(row.collector_metered_cost).toBe(20);
		expect(row.coding_agents_cost).toBe(90);
		expect(row.total_platform_cost).toBe(200);
		expect(row.previous_total_platform_cost).toBe(150);
	});

	// The API-equivalent figure is what the tokens would have cost, not what
	// anyone was charged. In the total it would be invented spend.
	it("keeps the API-equivalent figure out of the total", async () => {
		const row = (await getCostSummary(window, { tenantId: "db-1" })).data[0];
		expect(row.collector_api_equivalent).toBe(640);
		expect(row.total_platform_cost).toBe(200);
	});

	it("compares against the window before it", async () => {
		await getCostSummary(window, { tenantId: "db-1" });
		const [[current], [previous]] = spend.mock.calls;
		expect(current.start.toISOString()).toBe("2026-09-01T00:00:00.000Z");
		// Fourteen days of window, so fourteen days before it.
		expect(previous.start.toISOString()).toBe("2026-08-18T00:00:00.000Z");
		expect(previous.end.toISOString()).toBe("2026-09-01T00:00:00.000Z");
	});

	it("leaves the bucket out rather than running it unscoped", async () => {
		const row = (await getCostSummary(window)).data[0];
		expect(spend).not.toHaveBeenCalled();
		expect(row.collector_cost).toBe(0);
	});

	// One bucket failing must not blank every tile on the page.
	it("reports zero when the collector bucket fails", async () => {
		spend.mockRejectedValue(new Error("clickhouse down"));
		(getSpendSummary as jest.Mock).mockRejectedValue(new Error("clickhouse down"));
		const row = (await getCostSummary(window, { tenantId: "db-1" })).data[0];
		expect(row.collector_cost).toBe(0);
		expect(row.total_platform_cost).toBe(0);
	});
});
