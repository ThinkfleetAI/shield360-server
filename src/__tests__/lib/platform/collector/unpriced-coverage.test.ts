/**
 * @jest-environment node
 *
 * A model with no price is a gap only where its price changes the bill:
 * metered usage, or a plan's usage past its allowance when overage is on.
 * Codex signed in with ChatGPT runs models such as codex-auto-review that no
 * price list carries; the ChatGPT seat pays for it, so it is not "usage with
 * no price".
 */

const mockRows: { rows: unknown[] } = { rows: [] };
jest.mock("@/lib/platform/collector/queries", () => ({
	readCollector: jest.fn(async () => mockRows.rows),
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/platform/collector/pricing", () => ({
	...jest.requireActual("@/lib/platform/collector/pricing"),
	loadModelPrices: jest.fn(async () => [{ model: "gpt-5", inputPerMillion: 1.25, outputPerMillion: 10 }]),
}));
const mockSubscriptions = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { subscription: { findMany: (...a: unknown[]) => mockSubscriptions(...a) }, subscriptionCharge: { groupBy: async () => [], findMany: async () => [] } } }));

import { getCollectorSpend, priceMatters } from "@/lib/platform/collector/cost";

const WINDOW = { start: new Date("2026-09-30T00:00:00Z"), end: new Date("2026-10-01T00:00:00Z") } as never;

const row = (patch: Record<string, unknown>) => ({
	label: "",
	tool: "codex",
	model: "codex-auto-review",
	user_name: "ryanrader",
	auth_type: "subscription",
	plan: "chatgpt",
	responses: 64,
	input_tokens: 9_000_000,
	output_tokens: 440_000,
	cache_read_tokens: 0,
	cache_write_tokens: 0,
	overage_enabled: 0,
	...patch,
});

const CHATGPT_SEAT = {
	id: "s1",
	name: "ChatGPT Business",
	vendor: "openai",
	plan: "chatgpt-business",
	currency: "USD",
	seatCostMonthly: 30,
	seatsPurchased: 1,
	matchTools: "",
	matchPlans: "",
	seats: [{ userName: "ryanrader" }],
};

beforeEach(() => {
	mockSubscriptions.mockResolvedValue([CHATGPT_SEAT]);
});

describe("priceMatters", () => {
	it("is true for metered usage and for a plan with overage, false for anything a plan covers", () => {
		expect(priceMatters("metered", false)).toBe(true);
		expect(priceMatters("subscription", true)).toBe(true);
		expect(priceMatters("subscription", false)).toBe(false);
		expect(priceMatters("untracked", false)).toBe(false);
	});
});

describe("usage with no price", () => {
	it("leaves out Codex usage the ChatGPT seat covers", async () => {
		mockRows.rows = [row({})];
		const report = await getCollectorSpend(WINDOW, "cfg_1");
		expect(report.unpricedModels).toEqual([]);
		expect(JSON.stringify(report)).not.toMatch(/"unpriced_model"/);
		// Still named as missing from the API-price figure, not shown as $0.
		expect(report.unpricedAtApiModels).toEqual(["codex-auto-review"]);
		expect(report.groups[0].priceBasis).toBe("unpriced");
	});

	it("leaves out plan usage whose seat is not tracked: it is still not billed per token", async () => {
		mockSubscriptions.mockResolvedValue([]);
		mockRows.rows = [row({})];
		const report = await getCollectorSpend(WINDOW, "cfg_1");
		expect(report.unpricedModels).toEqual([]);
	});

	it("still lists the same model when it is billed per token, or past a plan's allowance", async () => {
		mockRows.rows = [row({ auth_type: "api_key", plan: "" })];
		expect((await getCollectorSpend(WINDOW, "cfg_1")).unpricedModels).toEqual(["codex-auto-review"]);

		mockRows.rows = [row({ overage_enabled: 1 })];
		expect((await getCollectorSpend(WINDOW, "cfg_1")).unpricedModels).toEqual(["codex-auto-review"]);
	});
});
