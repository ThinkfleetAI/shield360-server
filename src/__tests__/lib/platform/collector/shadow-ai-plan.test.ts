/**
 * @jest-environment node
 */
// SHIELD: plan use with no seat is told apart from plan use with no
// subscription on record, so the Shadow AI table says which fix applies.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));
jest.mock("@/lib/platform/collector/queries", () => ({
	readCollector: jest.fn(async () => []),
}));

import type { TenantSubscription } from "@/lib/platform/collector/cost";
import { getShadowAI, type PricedUsage } from "@/lib/platform/collector/shadow-ai";

const team: TenantSubscription = {
	id: "team",
	name: "ChatGPT Team",
	vendor: "openai",
	plan: "team",
	currency: "USD",
	seatCostMonthly: 30,
	seatsPurchased: 2,
	matchTools: ["chatgpt", "chatgpt-desktop"],
	matchPlans: ["team"],
	seatUsers: new Set(["alma"]),
};

const usage = (user: string, plan: string, coverage: PricedUsage["coverage"]): PricedUsage => ({
	row: { tool: "chatgpt-desktop", plan, user_name: user, first_seen: "2026-10-12 09:00:00", last_seen: "2026-10-12 10:00:00" },
	label: `${user}-mac`,
	responses: 1,
	tokens: 1000,
	coverage,
	apiEquivalent: 0.5,
});

const window = { start: new Date("2026-10-11T00:00:00Z"), end: new Date("2026-10-12T23:59:59Z") };

describe("Shadow AI plan items", () => {
	it("names the subscription on record when the people using the plan hold no seat on it", async () => {
		const report = await getShadowAI(window, "t1", {}, [team], [usage("alma", "team", "subscription"), usage("bo", "team", "untracked")]);
		const plan = report.items.find((item) => item.kind === "plan");
		expect(plan).toMatchObject({ status: "shadow", subscription: "ChatGPT Team", people: ["bo"], plan: "team" });
	});

	it("leaves the subscription out when no tracked subscription pays for that plan", async () => {
		const report = await getShadowAI(window, "t1", {}, [team], [usage("bo", "plus", "untracked")]);
		const plan = report.items.find((item) => item.kind === "plan");
		expect(plan?.status).toBe("shadow");
		expect(plan?.subscription).toBeUndefined();
	});
});
