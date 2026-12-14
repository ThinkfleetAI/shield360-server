/**
 * @jest-environment node
 *
 * The cost waste finder's rules, each against fixtures: it fires where the
 * data shows money to save, stays quiet where it does not, holds its
 * thresholds at the boundary, gives a monthly range rather than a falsely
 * precise figure, states its assumptions, and names people only through the
 * pseudonymiser.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
	dataCollector: jest.fn(async () => ({ data: [] })),
	connectorDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import {
	idleSeats,
	lighterModel,
	missedPromptCaching,
	planFit,
	premiumModelOnLightWork,
	retryWaste,
	reworkedAiCode,
	UNDERUSED_DAYS,
} from "@/lib/platform/analyst/checks/cost";
import type { ActivityDays, HeldSubscription, RepeatedUsage, UsageSplit } from "@/lib/platform/analyst/checks/data";
import { createMemo, windowFor, type CheckContext, type CheckHit } from "@/lib/platform/analyst/checks/types";
import { priceUsage } from "@/lib/platform/analyst/checks/usage";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";
import type { TenantSubscription } from "@/lib/platform/collector/cost";
import type { ModelPrice } from "@/lib/platform/collector/pricing";

const NOW = new Date("2026-10-01T12:00:00Z");
const W30 = windowFor({ windowDays: 30 }, NOW);
const ctx = (): CheckContext => ({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", now: NOW, memo: createMemo() });
const LONG_AGO = new Date("2026-01-01T00:00:00Z");

function render(hit: CheckHit) {
	const p = new Pseudonymiser(true);
	const text = hit.render(p);
	return { ...text, all: `${text.title}\n${text.summary}`, subjects: p.subjects() };
}

const PRICES: ModelPrice[] = [
	{ modelId: "claude-opus-4-1", provider: "anthropic", input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
	{ modelId: "claude-sonnet-4-5", provider: "anthropic", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
	{ modelId: "claude-haiku-4-5", provider: "anthropic", input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
	{ modelId: "text-embedding-3-small", provider: "openai", input: 0.02, output: 0.02, cacheRead: 0, cacheWrite: 0 },
	{ modelId: "gpt-5", provider: "openai", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
	{ modelId: "gpt-5-nano", provider: "openai", input: 0.05, output: 0.4, cacheRead: 0.005, cacheWrite: 0 },
	{ modelId: "nocache-1", provider: "openai", input: 1, output: 4, cacheRead: 0, cacheWrite: 0 },
];

const noSmall = { responses: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
function usage(patch: Partial<UsageSplit>): UsageSplit {
	return {
		tool: "claude-code",
		model: "claude-opus-4-1",
		userName: "ana.lima",
		authType: "api_key",
		plan: "",
		overageEnabled: false,
		responses: 100,
		inputTokens: 0,
		outputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		small: noSmall,
		...patch,
	};
}

describe("idle and underused seats", () => {
	const sub = (patch: Partial<HeldSubscription> = {}): HeldSubscription => ({
		id: "sub_claude",
		name: "Claude Team",
		vendor: "anthropic",
		plan: "",
		currency: "USD",
		seatCostMonthly: 30,
		seatsPurchased: 5,
		managedBy: null,
		matchTools: [],
		matchPlans: [],
		seats: [
			{ userName: "ana.lima", assignedAt: LONG_AGO },
			{ userName: "bo.chen", assignedAt: LONG_AGO },
			{ userName: "cy.new", assignedAt: new Date("2026-09-28T00:00:00Z") },
		],
		...patch,
	});
	const used = (userName: string, n: number, source: ActivityDays["source"] = "usage", name = "claude-code"): ActivityDays => ({
		userName,
		source,
		name,
		days: Array.from({ length: n }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`),
	});

	it("prices idle and unassigned seats as the low end and adds the underused for the high end", () => {
		const [hit] = idleSeats.evaluate({ subscriptions: [sub()], days: [used("Bo.Chen", 2)], vendorSeats: [] }, ctx(), W30);
		expect(hit.estimate).toEqual({ monthlyLow: 90, monthlyHigh: 120, currency: "USD" });
		expect(hit.counts.map((c) => c.value)).toEqual([1, 1, 2]);
		expect(hit.confidence).toBe("medium");
		const text = render(hit);
		expect(text.all).not.toMatch(/ana|bo\.chen|cy\.new/i);
		expect(text.summary).toMatch(/person-1/);
		expect(text.summary).toMatch(/person-2: 2 days/);
		expect(hit.assumptions?.length).toBe(3);
	});

	it("counts website and app time on the vendor as use, and the vendor's own last-active date", () => {
		const days = [used("ana.lima", 10, "site", "Claude"), used("bo.chen", UNDERUSED_DAYS)];
		const [hit] = idleSeats.evaluate({ subscriptions: [sub({ seatsPurchased: 3 })], days, vendorSeats: [] }, ctx(), W30);
		expect(hit).toBeUndefined();
		const viaConnector = idleSeats.evaluate(
			{ subscriptions: [sub({ seatsPurchased: 3 })], days: [used("bo.chen", 9)], vendorSeats: [{ product: "claude_team", user: "ana.lima@acme.test", lastActiveAt: "2026-09-20 10:00:00" }] },
			ctx(),
			W30
		);
		expect(viaConnector).toEqual([]);
	});

	it("leaves seats assigned in the last fortnight, free seats and use of another vendor alone", () => {
		expect(idleSeats.evaluate({ subscriptions: [sub({ seatCostMonthly: 0 })], days: [], vendorSeats: [] }, ctx(), W30)).toEqual([]);
		const [hit] = idleSeats.evaluate({ subscriptions: [sub({ seatsPurchased: 3 })], days: [used("ana.lima", 20, "usage", "codex"), used("bo.chen", 20)], vendorSeats: [] }, ctx(), W30);
		// ana used Codex, not Claude: still idle; cy is new and not counted.
		expect(hit.counts.map((c) => c.value)).toEqual([1, 0, 0]);
	});
});

describe("premium models on light work", () => {
	const light = (patch: Partial<UsageSplit> = {}) =>
		usage({ responses: 3_000, inputTokens: 9_000_000, outputTokens: 900_000, small: { responses: 1_500, inputTokens: 3_000_000, outputTokens: 300_000, cacheReadTokens: 0, cacheWriteTokens: 0 }, ...patch });

	it("picks the same provider's next tier down, never a non-chat model", () => {
		// Sonnet, not Haiku: the most capable model at most 40% of Opus's price.
		expect(lighterModel(PRICES[0], PRICES)?.modelId).toBe("claude-sonnet-4-5");
		expect(lighterModel(PRICES[1], PRICES)?.modelId).toBe("claude-haiku-4-5");
		expect(lighterModel(PRICES[4], PRICES.filter((p) => p.modelId !== "nocache-1"))?.modelId).toBe("gpt-5-nano");
		expect(lighterModel(PRICES[4], [PRICES[4], PRICES[3]])).toBeNull();
	});

	it("estimates the saving of moving the small requests, as a range", () => {
		const [hit] = premiumModelOnLightWork.evaluate({ usage: priceUsage([light()], PRICES, []), prices: PRICES }, ctx(), W30);
		// Small requests: $45 + $22.50 on Opus, $9 + $4.50 on Sonnet.
		expect(hit.estimate).toEqual({ monthlyLow: 27, monthlyHigh: 54, currency: "USD" });
		expect(render(hit).title).toContain("claude-sonnet-4-5");
	});

	it("does not fire below the share of small requests, on plan usage, or under the minimum", () => {
		expect(premiumModelOnLightWork.evaluate({ usage: priceUsage([light({ small: { ...light().small, responses: 1_170 } })], PRICES, []), prices: PRICES }, ctx(), W30)).toEqual([]);
		const seat: TenantSubscription = { id: "s", name: "Max", vendor: "anthropic", plan: "", currency: "USD", seatCostMonthly: 200, seatsPurchased: 1, matchTools: [], matchPlans: [], seatUsers: new Set(["ana.lima"]) };
		expect(premiumModelOnLightWork.evaluate({ usage: priceUsage([light({ authType: "subscription" })], PRICES, [seat]), prices: PRICES }, ctx(), W30)).toEqual([]);
		const tiny = light({ small: { responses: 1_500, inputTokens: 300_000, outputTokens: 30_000, cacheReadTokens: 0, cacheWriteTokens: 0 } });
		expect(premiumModelOnLightWork.evaluate({ usage: priceUsage([tiny], PRICES, []), prices: PRICES }, ctx(), W30)).toEqual([]);
	});
});

describe("missed prompt caching", () => {
	const row = (patch: Partial<UsageSplit>) => usage({ tool: "codex", model: "gpt-5", inputTokens: 40_000_000, ...patch });

	it("estimates 20–50% of uncached input moved to the cache-read price", () => {
		const [hit] = missedPromptCaching.evaluate(priceUsage([row({})], PRICES, []), ctx(), W30);
		expect(hit.estimate).toEqual({ monthlyLow: 9, monthlyHigh: 22.5, currency: "USD" });
		expect(render(hit).summary).toMatch(/0% of its input is read from the cache/);
	});

	it("does not fire with caching in use, too little input, or no cache price", () => {
		expect(missedPromptCaching.evaluate(priceUsage([row({ cacheReadTokens: 2_200_000 })], PRICES, []), ctx(), W30)).toEqual([]);
		expect(missedPromptCaching.evaluate(priceUsage([row({ inputTokens: 4_999_999 })], PRICES, []), ctx(), W30)).toEqual([]);
		expect(missedPromptCaching.evaluate(priceUsage([row({ model: "nocache-1" })], PRICES, []), ctx(), W30)).toEqual([]);
	});
});

describe("retries and loops", () => {
	const repeats = (patch: Partial<RepeatedUsage> = {}): RepeatedUsage => ({
		tool: "claude-code",
		model: "claude-opus-4-1",
		userName: "ana.lima",
		authType: "api_key",
		plan: "",
		repeats: 60,
		inputTokens: 600_000,
		outputTokens: 60_000,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		...patch,
	});
	const data = (r: RepeatedUsage, total = 1_000, subs: TenantSubscription[] = []) => ({ repeats: [r], usage: priceUsage([usage({ responses: total })], PRICES, subs), prices: PRICES, subscriptions: subs });

	it("prices the repeats beyond the first", () => {
		const [hit] = retryWaste.evaluate(data(repeats()), ctx(), W30);
		expect(hit.estimate).toEqual({ monthlyLow: 6.75, monthlyHigh: 13.5, currency: "USD" });
		expect(render(hit).summary).toMatch(/60 metered requests.*\(6% of its requests/);
	});

	it("does not fire under the minimum repeats or share, or for plan usage", () => {
		expect(retryWaste.evaluate(data(repeats({ repeats: 49 })), ctx(), W30)).toEqual([]);
		expect(retryWaste.evaluate(data(repeats(), 4_000), ctx(), W30)).toEqual([]);
		const seat: TenantSubscription = { id: "s", name: "Max", vendor: "anthropic", plan: "", currency: "USD", seatCostMonthly: 200, seatsPurchased: 1, matchTools: [], matchPlans: [], seatUsers: new Set(["ana.lima"]) };
		expect(retryWaste.evaluate(data(repeats({ authType: "subscription" }), 1_000, [seat]), ctx(), W30)).toEqual([]);
	});
});

describe("the right plan", () => {
	const maxSub: HeldSubscription = {
		id: "sub_max",
		name: "Claude Max",
		vendor: "anthropic",
		plan: "",
		currency: "USD",
		seatCostMonthly: 200,
		seatsPurchased: 1,
		managedBy: null,
		matchTools: [],
		matchPlans: [],
		seats: [{ userName: "bo.chen", assignedAt: LONG_AGO }],
	};
	const tenantSub: TenantSubscription = { id: "sub_max", name: "Claude Max", vendor: "anthropic", plan: "", currency: "USD", seatCostMonthly: 200, seatsPurchased: 1, matchTools: [], matchPlans: [], seatUsers: new Set(["bo.chen"]) };

	it("recommends a seat when metered use reaches one and a half times the vendor's top plan", () => {
		const rows = priceUsage([usage({ inputTokens: 20_000_000 })], PRICES, []);
		const [hit] = planFit.evaluate({ usage: rows, subscriptions: [], days: [] }, ctx(), W30);
		expect(hit.subjectKey).toBe("ana.lima|anthropic|seat");
		expect(hit.estimate).toEqual({ monthlyLow: 50, monthlyHigh: 100, currency: "USD" });
		expect(render(hit).title).toMatch(/^person-1 would pay less on Claude Max 20x/);
		expect(planFit.evaluate({ usage: priceUsage([usage({ inputTokens: 19_999_000 })], PRICES, []), subscriptions: [], days: [] }, ctx(), W30)).toEqual([]);
		expect(planFit.evaluate({ usage: rows, subscriptions: [{ ...maxSub, seats: [{ userName: "ana.lima", assignedAt: LONG_AGO }] }], days: [] }, ctx(), W30)).toEqual([]);
	});

	it("suggests paying by the token for a seat whose covered use is worth a fraction of it, with nothing as the low end", () => {
		const rows = priceUsage([usage({ userName: "bo.chen", authType: "subscription", inputTokens: 1_000_000 })], PRICES, [tenantSub]);
		const [hit] = planFit.evaluate({ usage: rows, subscriptions: [maxSub], days: [] }, ctx(), W30);
		expect(hit.subjectKey).toBe("bo.chen|sub_max|metered");
		expect(hit.estimate).toEqual({ monthlyLow: 0, monthlyHigh: 185, currency: "USD" });
		expect(hit.confidence).toBe("low");
	});

	it("leaves a seat alone when its holder uses the vendor's website, uses it heavily, or not at all", () => {
		const covered = (input: number) => priceUsage([usage({ userName: "bo.chen", authType: "subscription", inputTokens: input })], PRICES, [tenantSub]);
		const web: ActivityDays[] = [{ userName: "bo.chen", source: "site", name: "Claude", days: ["2026-09-02"] }];
		expect(planFit.evaluate({ usage: covered(1_000_000), subscriptions: [maxSub], days: web }, ctx(), W30)).toEqual([]);
		expect(planFit.evaluate({ usage: covered(4_000_000), subscriptions: [maxSub], days: [] }, ctx(), W30)).toEqual([]);
		expect(planFit.evaluate({ usage: [], subscriptions: [maxSub], days: [] }, ctx(), W30)).toEqual([]);
	});
});

describe("reworked AI code", () => {
	const settings = { hourlyRate: 100, minutesPerLine: 3 };
	const repo = (written: number, reworked: number) => ({ repoKey: "acme/api", aiLinesWritten: written, aiLinesReworked: reworked, reworkEvents: 10 });

	it("flags a repository and a person over the thresholds, with the rework cost as the high end", () => {
		const hits = reworkedAiCode.evaluate({ repos: [repo(1_000, 250)], people: [{ key: "ana.lima", aiLinesWritten: 1_000, aiLinesReworked: 300 }], settings }, ctx(), W30);
		expect(hits.map((h) => h.subjectKey)).toEqual(["repo|acme/api", "person|ana.lima"]);
		expect(hits[0].estimate).toEqual({ monthlyLow: 0, monthlyHigh: 1250, currency: "USD" });
		expect(hits[0].severity).toBe("warning");
		expect(render(hits[1]).title).toBe("person-1: 30% of AI-written code reworked");
	});

	it("does not fire below the lines or the rate, and says when there is no hourly rate", () => {
		expect(reworkedAiCode.evaluate({ repos: [repo(1_000, 199), repo(2_000, 380)], people: [{ key: "ana", aiLinesWritten: 1_000, aiLinesReworked: 299 }], settings }, ctx(), W30)).toEqual([]);
		const [hit] = reworkedAiCode.evaluate({ repos: [repo(1_000, 250)], people: [], settings: { hourlyRate: 0, minutesPerLine: 3 } }, ctx(), W30);
		expect(hit.estimate?.monthlyHigh).toBe(0);
		expect(hit.assumptions?.join(" ")).toMatch(/No hourly rate/);
	});
});
