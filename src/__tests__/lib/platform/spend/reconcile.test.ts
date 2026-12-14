/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
jest.mock("@/helpers/server/platform", () => ({ getFilterWhereCondition: () => "1 = 1" }));
jest.mock("@/helpers/server/trace", () => ({ getTraceMappingKeyFullPath: (key: string) => `gen_ai.usage.${key}` }));
jest.mock("@/lib/platform/collector/spend-report", () => ({ getSpendReport: jest.fn() }));
jest.mock("@/lib/platform/llm/cost", () => ({ getCostByModel: jest.fn() }));
jest.mock("@/lib/platform/chat/cost", () => ({ getOtterTotalCost: jest.fn() }));
jest.mock("@/lib/platform/evaluation/analytics", () => ({ getEvaluationAnalytics: jest.fn() }));
jest.mock("@/lib/platform/openground/cost-analytics", () => ({ getOpengroundTotalCost: jest.fn() }));
jest.mock("@/lib/platform/spend/attribution", () => ({ attributeKeySpend: jest.fn(), spendByPerson: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import { getSpendReport } from "@/lib/platform/collector/spend-report";
import { getCostByModel } from "@/lib/platform/llm/cost";
import { getOtterTotalCost } from "@/lib/platform/chat/cost";
import { getEvaluationAnalytics } from "@/lib/platform/evaluation/analytics";
import { getOpengroundTotalCost } from "@/lib/platform/openground/cost-analytics";
import { attributeKeySpend, spendByPerson } from "@/lib/platform/spend/attribution";
import { modelFamily, reconcileSpend, vendorOfModel, vendorOfSource } from "@/lib/platform/spend/reconcile";

const read = dataCollector as jest.Mock;
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-03T00:00:00Z") };
const params = { timeLimit: { start: window.start.toISOString(), end: window.end.toISOString(), type: "CUSTOM" } };

describe("modelFamily", () => {
	it("reduces a bill's line item and a trace's model name to the same family", () => {
		expect(modelFamily("gpt-4o-2024-08-06, input")).toBe("gpt-4o");
		expect(modelFamily("gpt-4o")).toBe("gpt-4o");
		expect(modelFamily("gpt-4o-mini, output")).toBe("gpt-4o-mini");
		expect(modelFamily("claude-3-5-sonnet-20241022")).toBe("claude-3-5-sonnet");
		expect(modelFamily("Claude Sonnet 4 input tokens")).toBe("claude-sonnet-4");
		expect(modelFamily("us.anthropic.claude-sonnet-4-20250514-v1:0")).toBe("claude-sonnet-4");
		expect(modelFamily("gpt-5, cached input")).toBe("gpt-5");
		expect(modelFamily("")).toBe("");
	});
});

describe("vendors", () => {
	it("names the vendor of a connector's rows and of a model family", () => {
		expect(vendorOfSource("openai_costs", "OpenAI API")).toBe("openai");
		expect(vendorOfSource("anthropic_costs", "Anthropic API")).toBe("anthropic");
		expect(vendorOfSource("azure_openai", "Azure OpenAI")).toBe("azure");
		expect(vendorOfSource("aws_bedrock", "Amazon Bedrock")).toBe("aws");
		expect(vendorOfSource("cursor", "Cursor usage")).toBe("cursor");
		expect(vendorOfModel("gpt-4o")).toBe("openai");
		expect(vendorOfModel("o3-mini")).toBe("openai");
		expect(vendorOfModel("claude-sonnet-4")).toBe("anthropic");
		expect(vendorOfModel("gemini-2.5-pro")).toBe("google");
		expect(vendorOfModel("llama-3-70b")).toBe("aws");
		expect(vendorOfModel("mystery")).toBe("other");
	});
});

describe("reconcileSpend", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		read.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("GROUP BY source, product, item")) {
				return { err: null, data: [{ source: "openai_costs", product: "OpenAI API", item: "gpt-4o-2024-08-06, input", amount: "60" }, { source: "anthropic_costs", product: "Anthropic API", item: "claude-sonnet-4-20250514", amount: "40" }] };
			}
			if (query.includes("GROUP BY source, product")) {
				return { err: null, data: [{ source: "openai_costs", product: "OpenAI API", currency: "USD", amount: "60" }, { source: "anthropic_costs", product: "Anthropic API", currency: "USD", amount: "40" }] };
			}
			if (query.includes("GROUP BY day")) {
				if (query.includes("otel_traces")) return { err: null, data: [{ day: "2026-09-01", cost: "10" }] };
				return { err: null, data: [{ day: "2026-09-01", amount: "70" }, { day: "2026-09-02", amount: "30" }] };
			}
			if (query.includes("item = 'seats'")) return { err: null, data: [{ amount: "380" }] };
			return { err: null, data: [] };
		});
		(getSpendReport as jest.Mock).mockResolvedValue({
			totals: { chargedCost: 50, seatCost: 400, unpricedResponses: 12, untrackedValue: 5 },
			byModel: { rows: [{ key: "gpt-4o", chargedCost: 30 }, { key: "claude-sonnet-4-20250514", chargedCost: 20 }] },
			byPerson: { rows: [{ key: "ana", chargedCost: 35 }, { key: "bob", chargedCost: 15 }] },
			overTime: [{ bucket: "2026-09-01 10:00", chargedCost: 20 }, { bucket: "2026-09-01 11:00", chargedCost: 10 }, { bucket: "2026-09-02", chargedCost: 20 }],
		});
		(getCostByModel as jest.Mock).mockResolvedValue({ data: [{ model: "gpt-4o", cost: "10" }] });
		(getOtterTotalCost as jest.Mock).mockResolvedValue({ data: [{ total_cost: 3 }] });
		(getEvaluationAnalytics as jest.Mock).mockResolvedValue({ data: [{ total_cost: 2 }] });
		(getOpengroundTotalCost as jest.Mock).mockResolvedValue({ data: [{ total_cost: 0 }] });
		(attributeKeySpend as jest.Mock).mockResolvedValue({
			keys: [{ amount: 55, attribution: "observed" }, { amount: 25, attribution: "vendor" }, { amount: 8, attribution: "none" }],
			unkeyed: 12,
			unknownKeys: [{}],
		});
		(spendByPerson as jest.Mock).mockReturnValue([{ userName: "Ana", amount: 55, keys: 1 }]);
	});

	it("puts the bill beside the estimate on the API basis, by vendor, model, day and person, with the reasons", async () => {
		const r = await reconcileSpend("db-1", window, params as never);
		expect(r.connected).toBe(true);
		// bill 100; estimate = collector 50 + apps 10 + platform 5
		expect(r.api).toEqual({ actual: 100, estimate: 65, variance: 35, variancePct: 0.35 });
		expect(r.estimateParts).toEqual({ collectorCharged: 50, sdkApps: 10, platform: 5 });
		expect(r.seats).toEqual({ actual: 380, configured: 400, variance: -20 });

		const openai = r.byVendor.find((v) => v.vendor === "openai");
		expect(openai).toMatchObject({ label: "OpenAI", actual: 60, estimate: 40 });
		expect(r.byVendor.find((v) => v.vendor === "anthropic")).toMatchObject({ actual: 40, estimate: 20 });

		expect(r.byModel.find((m) => m.family === "gpt-4o")).toMatchObject({ actual: 60, estimate: 40, actualItems: ["gpt-4o-2024-08-06, input"] });
		expect(r.byModel.find((m) => m.family === "claude-sonnet-4")).toMatchObject({ actual: 40, estimate: 20 });

		// hourly estimate buckets fold into days; the app cost lands on its day
		expect(r.byDay).toEqual([
			{ day: "2026-09-01", actual: 70, estimate: 40, variance: 30, variancePct: 0.4286 },
			{ day: "2026-09-02", actual: 30, estimate: 20, variance: 10, variancePct: 0.3333 },
		]);

		expect(r.byPerson).toEqual([
			{ userName: "ana", keys: 1, actual: 55, estimate: 35, variance: 20, variancePct: 0.3636 },
			{ userName: "bob", keys: 0, actual: 0, estimate: 15, variance: -15, variancePct: null },
		]);

		expect(r.reasons).toEqual({ unseenKeySpend: 33, unseenKeys: 2, unkeyedSpend: 12, unpricedResponses: 12, untrackedValue: 5, unknownKeys: 1 });
	});

	it("reads as not connected, with zeros, before any vendor has billed", async () => {
		read.mockResolvedValue({ err: null, data: [] });
		(attributeKeySpend as jest.Mock).mockResolvedValue(null);
		const r = await reconcileSpend("db-1", window, params as never);
		expect(r.connected).toBe(false);
		expect(r.api.actual).toBe(0);
		expect(r.api.variancePct).toBeNull();
		expect(r.byVendor.find((v) => v.vendor === "openai")?.estimate).toBe(40);
	});

	it("refuses to run a vendor query without its tenant filter", async () => {
		await expect(reconcileSpend("not a tenant!", window, params as never)).rejects.toThrow();
	});
});
