jest.mock("@/lib/platform/collector/cost", () => {
	const actual = jest.requireActual("@/lib/platform/collector/cost");
	return { ...actual, loadSubscriptions: jest.fn() };
});
jest.mock("@/lib/platform/collector/pricing", () => {
	const actual = jest.requireActual("@/lib/platform/collector/pricing");
	return { ...actual, loadModelPrices: jest.fn() };
});
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
// cost.ts reaches ClickHouse through the collector query layer, which drags the
// session stack in; none of it is exercised here.
jest.mock("@/lib/platform/collector/queries", () => ({ readCollector: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { coverageFor, seatUserFor, sessionCoverage } from "@/lib/platform/coding-agents/coverage";
import { loadSubscriptions, type TenantSubscription } from "@/lib/platform/collector/cost";
import { loadModelPrices, type ModelPrice } from "@/lib/platform/collector/pricing";

// What a session's cost figure means, and who paid it — the same answer the
// Costs page gives for the same usage.

const claudeMax: TenantSubscription = {
	id: "sub-1",
	name: "Claude Max",
	vendor: "anthropic",
	plan: "Claude Max 20x",
	currency: "USD",
	seatCostMonthly: 200,
	seatsPurchased: 3,
	matchTools: ["claude-code"],
	matchPlans: ["claude_max"],
	seatUsers: new Set(["ryanrader"]),
};

const sonnet: ModelPrice = {
	modelId: "claude-sonnet-5",
	provider: "anthropic",
	input: 3,
	output: 15,
	cacheRead: 0.3,
	cacheWrite: 3.75,
};

const session = {
	tool: "claude-code",
	model: "claude-sonnet-5",
	cost_usd: 88.48,
	input_tokens: 1_000_000,
	output_tokens: 100_000,
	cache_read_tokens: 0,
	cache_write_tokens: 0,
	os_user: "ryanrader",
	user: "rrader26@gmail.com",
	billing_mode: "subscription",
	billing_plan: "claude_max",
	billing_overage: false,
};

describe("seatUserFor", () => {
	it("matches seats on the OS user, as the collector keeps them", () => {
		expect(seatUserFor({ os_user: "RyanRader" })).toBe("ryanrader");
	});

	it("falls back to the local part of an email from an older CLI", () => {
		expect(seatUserFor({ os_user: "", user: "ryanrader@example.com" })).toBe("ryanrader");
		expect(seatUserFor({ os_user: "", user: "unknown" })).toBe("");
	});
});

describe("coverageFor", () => {
	it("says a seat covered it, the vendor's figure is API-equivalent, and nothing was charged", () => {
		const result = coverageFor(session, [claudeMax], [sonnet]);
		expect(result).toMatchObject({
			apiEquivalentUsd: 88.48,
			priceBasis: "vendor",
			coverage: "subscription",
			chargedUsd: 0,
			subscription: { name: "Claude Max", seatUser: "ryanrader" },
			billingPlan: "claude_max",
			overageEnabled: false,
		});
	});

	it("flags a plan with no seat on file rather than calling it covered", () => {
		const result = coverageFor({ ...session, os_user: "someone-else" }, [claudeMax], [sonnet]);
		expect(result.coverage).toBe("untracked");
		expect(result.chargedUsd).toBeNull();
		expect(result.subscription).toBeUndefined();
	});

	it("treats an API key as metered: the API-equivalent figure is the charge", () => {
		const result = coverageFor({ ...session, billing_mode: "api_key", billing_plan: "" }, [claudeMax], [sonnet]);
		expect(result.coverage).toBe("metered");
		expect(result.chargedUsd).toBe(88.48);
	});

	it("does not guess when the tool said nothing about billing", () => {
		const result = coverageFor({ ...session, billing_mode: "", billing_plan: "" }, [claudeMax], [sonnet]);
		expect(result.coverage).toBe("unknown");
		expect(result.chargedUsd).toBeNull();
	});

	it("prices the tokens through the shared price book when the vendor stamped no cost", () => {
		const result = coverageFor({ ...session, cost_usd: 0 }, [claudeMax], [sonnet]);
		// 1M input at $3/M + 100k output at $15/M
		expect(result.apiEquivalentUsd).toBeCloseTo(4.5, 6);
		expect(result.priceBasis).toBe("exact");
	});

	it("says so when it cannot price a model, instead of inventing zero as a fact", () => {
		const result = coverageFor({ ...session, cost_usd: 0, model: "mystery-9000" }, [claudeMax], []);
		expect(result.apiEquivalentUsd).toBe(0);
		expect(result.priceBasis).toBe("unpriced");
	});
});

describe("sessionCoverage", () => {
	it("loads the tenant's seats and prices, scoped to the tenant asking", async () => {
		(loadSubscriptions as jest.Mock).mockResolvedValue([claudeMax]);
		(loadModelPrices as jest.Mock).mockResolvedValue([sonnet]);
		const result = await sessionCoverage("db-1", session);
		expect(result.coverage).toBe("subscription");
		expect(loadSubscriptions).toHaveBeenCalledWith("db-1");
		expect(loadModelPrices).toHaveBeenCalledWith("db-1");
	});
});
