/**
 * @jest-environment node
 *
 * The plausibility auditor's checks, each against fixtures: it fires on
 * figures that cannot be right, stays quiet on figures that can, and its
 * thresholds hold at the boundary. Rendered text names people and machines
 * only through the pseudonymiser. The reads carry the tenant predicate,
 * bound their windows and rows, and escape what a person chose.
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

import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import {
	collectorClockSkew,
	connectorVsCollector,
	duplicateEnrolment,
	heartbeatsWithoutData,
	identicalDurations,
	closeTimes,
	missingPrices,
	planUsagePricedAsMetered,
	timeExceedsWallClock,
	usageWithoutSeat,
	IDENTICAL_MIN_MINUTES,
	SEATLESS_MIN_HOURS,
	UNPRICED_MIN_RESPONSES,
	UNPRICED_MIN_TOKENS,
} from "@/lib/platform/analyst/checks/auditor";
import { activityDays, clockSkewByCollector, collectorFeeds, enrolmentsByMachine, siteTimeByDay, usageSplit, vendorApiBills } from "@/lib/platform/analyst/checks/data";
import { priceUsage } from "@/lib/platform/analyst/checks/usage";
import { createMemo, windowFor, type CheckContext, type CheckHit } from "@/lib/platform/analyst/checks/types";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";
import type { ModelPrice } from "@/lib/platform/collector/pricing";
import type { TenantSubscription } from "@/lib/platform/collector/cost";
import type { UsageSplit } from "@/lib/platform/analyst/checks/data";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-01T12:00:00Z");
const ctx = (): CheckContext => ({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", now: NOW, memo: createMemo() });
const W7 = windowFor({ windowDays: 7 }, NOW);

/** A hit rendered with pseudonymisation on, so the names must not appear. */
function render(hit: CheckHit) {
	const p = new Pseudonymiser(true);
	const text = hit.render(p);
	return { ...text, all: `${text.title}\n${text.summary}`, subjects: p.subjects() };
}

const site = (day: string, userName: string, hostName: string, name: string, minutes: number) => ({ day, userName, hostName, name, seconds: minutes * 60 });

const PRICES: ModelPrice[] = [
	{ modelId: "claude-opus-4-1", provider: "anthropic", input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
	{ modelId: "claude-haiku-4-5", provider: "anthropic", input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
	{ modelId: "gpt-5", provider: "openai", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
];

function usage(patch: Partial<UsageSplit>): UsageSplit {
	return {
		tool: "claude-code",
		model: "claude-opus-4-1",
		userName: "ana.lima",
		authType: "api_key",
		plan: "",
		overageEnabled: false,
		responses: 100,
		inputTokens: 1_000_000,
		outputTokens: 100_000,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		small: { responses: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
		...patch,
	};
}

beforeEach(() => {
	mockHolder.db = createAnalystDb();
	mocked(intelligenceDataCollector).mockReset().mockResolvedValue({ data: [] });
	mocked(dataCollector).mockReset().mockResolvedValue({ data: [] });
});

describe("identical durations", () => {
	const ev = (rows: ReturnType<typeof site>[], apps: ReturnType<typeof site>[] = []) => identicalDurations.evaluate({ site: rows, apps }, ctx(), W7);

	it("fires when two AI services have the same minutes for one person and machine on a day, the Gemini and AI Studio case", () => {
		const hits = ev([
			site("2026-09-30", "ana.lima", "ana-mac", "Gemini", 96),
			site("2026-09-30", "ana.lima", "ana-mac", "Google AI Studio", 96),
			site("2026-09-29", "ana.lima", "ana-mac", "Gemini", 40),
			site("2026-09-29", "ana.lima", "ana-mac", "Google AI Studio", 40),
		]);
		expect(hits).toHaveLength(1);
		expect(hits[0].confidence).toBe("high");
		expect(hits[0].counts).toEqual(expect.arrayContaining([{ label: expect.any(String), value: 2 }]));
		const text = render(hits[0]);
		expect(text.title).toContain("Gemini + Google AI Studio");
		expect(text.all).not.toMatch(/ana\b|ana\.lima|ana-mac/i);
		expect(text.subjects.map((s) => s.alias)).toEqual(["person-1", "machine-1"]);
	});

	it("does not fire for different minutes, different people, or one service", () => {
		expect(
			ev([
				site("2026-09-30", "ana.lima", "ana-mac", "Gemini", 96),
				site("2026-09-30", "ana.lima", "ana-mac", "ChatGPT", 98),
				site("2026-09-30", "bo.chen", "bo-pc", "Claude", 96),
			])
		).toEqual([]);
	});

	it("matches times within a minute of each other, as QA's Gemini and AI Studio day was (1,050s and 1,025s)", () => {
		const secs = (name: string, seconds: number) => ({ day: "2026-09-22", userName: "a", hostName: "h", name, seconds });
		const hits = ev([secs("Gemini", 1050), secs("Google AI Studio", 1025)]);
		expect(hits).toHaveLength(1);
		expect(render(hits[0]).title).toContain("Gemini + Google AI Studio");
		expect(ev([secs("Gemini", 1050), secs("Google AI Studio", 900)])).toEqual([]);
		expect(ev([secs("Gemini", 1050), secs("Google AI Studio", 1111)])).toEqual([]);
		// A service is never matched with itself, and both must reach the minimum.
		expect(ev([secs("Gemini", 1050)], [secs("Gemini", 1)])).toEqual([]);
		expect(ev([secs("Gemini", IDENTICAL_MIN_MINUTES * 60 + 30), secs("ChatGPT", IDENTICAL_MIN_MINUTES * 60 - 20)])).toEqual([]);
	});

	it("groups close times in one pass, each group anchored at its shortest time", () => {
		// C is 70s after A, so it starts its own group, which nothing joins.
		expect(closeTimes([["F", 5000], ["C", 1070], ["A", 1000], ["E", 2030], ["B", 1050], ["D", 2000]])).toEqual([
			{ names: ["A", "B"], seconds: 1000 },
			{ names: ["D", "E"], seconds: 2000 },
		]);
		const many: [string, number][] = Array.from({ length: 5000 }, (_, i) => [`s${i}`, 1000 + i * 120]);
		expect(closeTimes(many)).toEqual([]);
	});

	it("ignores coincidences under the minimum, and counts from the minimum", () => {
		const below = IDENTICAL_MIN_MINUTES - 1;
		expect(ev([site("2026-09-30", "a", "h", "Gemini", below), site("2026-09-30", "a", "h", "ChatGPT", below)])).toEqual([]);
		expect(ev([site("2026-09-30", "a", "h", "Gemini", IDENTICAL_MIN_MINUTES), site("2026-09-30", "a", "h", "ChatGPT", IDENTICAL_MIN_MINUTES)])).toHaveLength(1);
	});

	it("compares AI apps with AI websites", () => {
		const hits = ev([site("2026-09-30", "a", "h", "ChatGPT", 30)], [site("2026-09-30", "a", "h", "Claude", 30)]);
		expect(hits).toHaveLength(1);
		expect(hits[0].confidence).toBe("medium");
	});
});

describe("usage without a seat or key", () => {
	const subs = (users: string[]) => [{ id: "sub_1", name: "ChatGPT Business", vendor: "openai", plan: "", currency: "USD", seatCostMonthly: 30, seatsPurchased: 0, managedBy: null, matchTools: [], matchPlans: [], seats: users.map((userName) => ({ userName, assignedAt: new Date("2026-01-01") })) }];
	const hours = (h: number) => h * 60;

	it("flags real shadow AI where the vendor's addresses are its own, and says so", () => {
		const [hit, ...rest] = usageWithoutSeat.evaluate(
			{ site: [site("2026-09-30", "ana.lima", "ana-mac", "ChatGPT", hours(2))], apps: [], usage: [], subscriptions: subs(["someone.else"]), seats: [] },
			ctx(),
			W7
		);
		expect(rest).toEqual([]);
		expect(hit.subjectKey).toBe("openai");
		expect(hit.severity).toBe("warning");
		const text = render(hit);
		expect(text.title).toMatch(/shadow AI/);
		expect(text.summary).toMatch(/Likely real shadow AI/);
		expect(text.summary).toMatch(/tracks 1 OpenAI seat/);
		expect(text.all).not.toMatch(/ana/i);
	});

	it("calls a shared-address vendor's time likely misattribution", () => {
		const [hit] = usageWithoutSeat.evaluate({ site: [site("2026-09-30", "ana", "m", "Gemini", hours(3))], apps: [], usage: [], subscriptions: [], seats: [] }, ctx(), W7);
		expect(hit.severity).toBe("info");
		expect(hit.confidence).toBe("low");
		expect(render(hit).summary).toMatch(/Likely misattribution/);
	});

	it("does not fire for a seat holder, a person with tool usage, a connector seat, or a vendor without seat prices", () => {
		const data = (patch: object) => ({ site: [site("2026-09-30", "Ana", "m", "ChatGPT", hours(2))], apps: [], usage: [], subscriptions: [], seats: [], ...patch });
		expect(usageWithoutSeat.evaluate(data({ subscriptions: subs(["ana"]) }), ctx(), W7)).toEqual([]);
		expect(usageWithoutSeat.evaluate(data({ usage: priceUsage([usage({ tool: "codex", model: "gpt-5", userName: "ana" })], PRICES, []) }), ctx(), W7)).toEqual([]);
		expect(usageWithoutSeat.evaluate(data({ seats: [{ product: "chatgpt_enterprise", user: "ANA", lastActiveAt: null }] }), ctx(), W7)).toEqual([]);
		expect(usageWithoutSeat.evaluate(data({ site: [site("2026-09-30", "ana", "m", "Perplexity", hours(5))] }), ctx(), W7)).toEqual([]);
	});

	it("needs at least the minimum time", () => {
		const below = SEATLESS_MIN_HOURS * 60 - 1;
		expect(usageWithoutSeat.evaluate({ site: [site("2026-09-30", "ana", "m", "ChatGPT", below)], apps: [], usage: [], subscriptions: [], seats: [] }, ctx(), W7)).toEqual([]);
		expect(usageWithoutSeat.evaluate({ site: [site("2026-09-30", "ana", "m", "ChatGPT", below + 1)], apps: [], usage: [], subscriptions: [], seats: [] }, ctx(), W7)).toHaveLength(1);
	});
});

describe("plan usage priced as metered, and metered usage at zero", () => {
	it("flags a tool that reported a plan its sign-in was not read as", () => {
		const rows = priceUsage([usage({ tool: "codex", model: "codex-auto-review", authType: "chatgpt", plan: "chatgpt", responses: 40 })], PRICES, []);
		const [hit] = planUsagePricedAsMetered.evaluate(rows, ctx(), W7);
		expect(hit.subjectKey).toBe("plan_reported|codex|codex-auto-review");
		expect(render(hit).summary).toMatch(/reported the plan "chatgpt"/);
	});

	it("flags metered tokens that priced to zero", () => {
		const cacheOnly = usage({ model: "claude-haiku-4-5", inputTokens: 0, outputTokens: 0, cacheReadTokens: 5_000, responses: 30 });
		const zeroPrice: ModelPrice[] = [{ modelId: "claude-haiku-4-5", provider: "anthropic", input: 1, output: 5, cacheRead: 0, cacheWrite: 0 }];
		const [hit] = planUsagePricedAsMetered.evaluate(priceUsage([cacheOnly], zeroPrice, []), ctx(), W7);
		expect(hit.subjectKey).toBe("zero_cost|claude-code|claude-haiku-4-5");
	});

	it("leaves subscription-covered and correctly priced usage alone, and needs enough responses", () => {
		const sub: TenantSubscription = { id: "s", name: "Max", vendor: "anthropic", plan: "", currency: "USD", seatCostMonthly: 200, seatsPurchased: 1, matchTools: [], matchPlans: [], seatUsers: new Set(["ana.lima"]) };
		const covered = priceUsage([usage({ authType: "subscription", plan: "claude_max" })], PRICES, [sub]);
		expect(planUsagePricedAsMetered.evaluate(covered, ctx(), W7)).toEqual([]);
		expect(planUsagePricedAsMetered.evaluate(priceUsage([usage({})], PRICES, []), ctx(), W7)).toEqual([]);
		expect(planUsagePricedAsMetered.evaluate(priceUsage([usage({ plan: "x", responses: 19 })], PRICES, []), ctx(), W7)).toEqual([]);
		expect(planUsagePricedAsMetered.evaluate(priceUsage([usage({ plan: "x", responses: 20 })], PRICES, []), ctx(), W7)).toHaveLength(1);
	});
});

describe("one machine enrolled many times", () => {
	const group = (ids: number, overlapDays: number) => ({ hostName: "ana-mac", userName: "ana", mode: "watch", collectorIds: Array.from({ length: ids }, (_, i) => `c${i}`), overlapDays });
	const device = (n: number) => Array.from({ length: n }, () => ({ hostname: "ANA-MAC", username: "ana", kind: "machine", lastSeenAt: NOW, enrolledAt: NOW }));

	it("fires on three ids, or two that overlap on two days, or three active enrollments", () => {
		expect(duplicateEnrolment.evaluate({ groups: [group(3, 0)], devices: [] }, ctx(), W7)).toHaveLength(1);
		expect(duplicateEnrolment.evaluate({ groups: [group(2, 2)], devices: [] }, ctx(), W7)).toHaveLength(1);
		const [hit] = duplicateEnrolment.evaluate({ groups: [group(2, 2)], devices: device(3) }, ctx(), W7);
		expect(hit.subjectKey).toBe("ana-mac|ana");
		expect(render(hit).title).toBe("machine-1 is enrolled 3 times");
	});

	it("does not fire on a reinstall: two ids overlapping one day, or two enrollments", () => {
		expect(duplicateEnrolment.evaluate({ groups: [group(2, 1)], devices: device(2) }, ctx(), W7)).toEqual([]);
	});
});

describe("time exceeding the wall clock", () => {
	const active = (day: string, h: number) => ({ day, userName: "ana", hostName: "m", seconds: h * 3600 });

	it("fires when AI website time passes the machine's own active time, or a day", () => {
		const [hit] = timeExceedsWallClock.evaluate({ site: [site("2026-09-30", "ana", "m", "ChatGPT", 5 * 60)], active: [active("2026-09-30", 3)] }, ctx(), W7);
		expect(hit.severity).toBe("warning");
		expect(render(hit).summary).toMatch(/5 hours on AI websites but only 3 hours/);
		const [day] = timeExceedsWallClock.evaluate({ site: [site("2026-09-30", "ana", "m", "ChatGPT", 25 * 60)], active: [] }, ctx(), W7);
		expect(day.severity).toBe("critical");
		const [apps] = timeExceedsWallClock.evaluate({ site: [], active: [active("2026-09-30", 26)] }, ctx(), W7);
		expect(render(apps).summary).toMatch(/26 hours of application time/);
	});

	it("allows the tolerance, and never compares with a machine that reports no application time", () => {
		// 24h + 10 minutes is within tolerance.
		expect(timeExceedsWallClock.evaluate({ site: [site("2026-09-30", "ana", "m", "ChatGPT", 24 * 60 + 10)], active: [] }, ctx(), W7)).toEqual([]);
		expect(timeExceedsWallClock.evaluate({ site: [site("2026-09-30", "ana", "m", "ChatGPT", 2 * 60)], active: [active("2026-09-30", 2)] }, ctx(), W7)).toEqual([]);
		expect(timeExceedsWallClock.evaluate({ site: [site("2026-09-30", "ana", "m", "ChatGPT", 8 * 60)], active: [] }, ctx(), W7)).toEqual([]);
	});
});

describe("collector clocks and silent collectors", () => {
	const skew = (ahead: number, behind: number) => ({ collectorId: "c1", hostName: "m", userName: "ana", aheadSeconds: ahead, behindSeconds: behind, heartbeats: 10 });

	it("flags a clock fast by more than fifteen minutes, or slow by more than a day", () => {
		expect(collectorClockSkew.evaluate([skew(15 * 60, 0)], ctx(), W7)).toEqual([]);
		const [ahead] = collectorClockSkew.evaluate([skew(15 * 60 + 1, 0)], ctx(), W7);
		expect(ahead.subjectKey).toBe("c1|ahead");
		expect(render(ahead).title).toBe("machine-1 is reporting from the future");
		expect(collectorClockSkew.evaluate([skew(0, 24 * 3600)], ctx(), W7)).toEqual([]);
		expect(collectorClockSkew.evaluate([skew(0, 24 * 3600 + 1)], ctx(), W7)[0].subjectKey).toBe("c1|behind");
	});

	it("flags heartbeats on three or more days with no data, not two, and not with data", () => {
		const feed = (days: number, dataRows: number) => ({ collectorId: "c1", hostName: "m", userName: "ana", heartbeatDays: days, lastHeartbeat: "", dataRows });
		expect(heartbeatsWithoutData.evaluate([feed(2, 0)], ctx(), W7)).toEqual([]);
		expect(heartbeatsWithoutData.evaluate([feed(3, 1)], ctx(), W7)).toEqual([]);
		expect(heartbeatsWithoutData.evaluate([feed(3, 0)], ctx(), W7)).toHaveLength(1);
	});
});

describe("the vendor's bill against the collector", () => {
	const metered = priceUsage([usage({ tool: "codex", model: "gpt-5", inputTokens: 40_000_000, outputTokens: 5_000_000 })], PRICES, []);
	// 40M × $1.25 + 5M × $10 = $100.

	it("fires when the collector's metered estimate is above the bill beyond the tolerance", () => {
		const [hit] = connectorVsCollector.evaluate({ bills: [{ source: "openai_costs", amount: 50, currency: "USD" }], usage: metered }, ctx(), W7);
		expect(hit.subjectKey).toBe("openai");
		expect(render(hit).summary).toMatch(/\$100.*\$50/);
	});

	it("does not fire within the tolerance, when the bill is higher, or without a connector", () => {
		expect(connectorVsCollector.evaluate({ bills: [{ source: "openai_costs", amount: 80, currency: "USD" }], usage: metered }, ctx(), W7)).toEqual([]);
		expect(connectorVsCollector.evaluate({ bills: [{ source: "openai_costs", amount: 500, currency: "USD" }], usage: metered }, ctx(), W7)).toEqual([]);
		expect(connectorVsCollector.evaluate({ bills: [], usage: metered }, ctx(), W7)).toEqual([]);
	});
});

describe("prices missing for significant metered spend", () => {
	it("fires on an unpriced model at either bound, not below, and not for plan usage", () => {
		const row = (patch: Partial<UsageSplit>) => usage({ model: "mystery-1", responses: 10, inputTokens: 10, outputTokens: 10, ...patch });
		expect(missingPrices.evaluate(priceUsage([row({ responses: UNPRICED_MIN_RESPONSES - 1 })], PRICES, []), ctx(), W7)).toEqual([]);
		expect(missingPrices.evaluate(priceUsage([row({ responses: UNPRICED_MIN_RESPONSES })], PRICES, []), ctx(), W7)).toHaveLength(1);
		const [hit] = missingPrices.evaluate(priceUsage([row({ inputTokens: UNPRICED_MIN_TOKENS })], PRICES, []), ctx(), W7);
		expect(hit.subjectKey).toBe("mystery-1");
		expect(missingPrices.links()).toEqual([expect.objectContaining({ href: "/costs?tab=models" })]);
		const sub: TenantSubscription = { id: "s", name: "Max", vendor: "anthropic", plan: "", currency: "USD", seatCostMonthly: 200, seatsPurchased: 1, matchTools: [], matchPlans: [], seatUsers: new Set(["ana.lima"]) };
		expect(missingPrices.evaluate(priceUsage([row({ authType: "subscription", responses: 1_000 })], PRICES, [sub]), ctx(), W7)).toEqual([]);
	});
});

describe("the reads", () => {
	const queries = () => mocked(intelligenceDataCollector).mock.calls.map(([arg]) => (arg as { query: string }).query);

	it("carry the tenant predicate, a bounded window and a LIMIT", async () => {
		await siteTimeByDay("cfg_a", W7);
		await enrolmentsByMachine("cfg_a", W7);
		await clockSkewByCollector("cfg_a", W7);
		await collectorFeeds("cfg_a", W7);
		await usageSplit("cfg_a", W7);
		await activityDays("cfg_a", W7);
		const sent = queries();
		expect(sent.length).toBeGreaterThanOrEqual(8);
		for (const q of sent) {
			expect(q).toContain("database_config_id = 'cfg_a'");
			expect(q).toMatch(/LIMIT \d+/);
			expect(q).toContain("parseDateTimeBestEffort('2026-09-24 12:00:00')");
		}
		for (const call of mocked(intelligenceDataCollector).mock.calls) expect(call[2]).toBe("cfg_a");
	});

	it("refuses a tenant id that is not one", async () => {
		await expect(siteTimeByDay("cfg' OR 1=1 --", W7)).rejects.toThrow();
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("escapes the AI app names it filters on", async () => {
		await activityDays("cfg_a", W7);
		expect(queries().join("\n")).toContain("'Otter.ai'");
	});

	it("reads the vendor bills with the tenant predicate, and treats a missing table as no connector", async () => {
		mocked(dataCollector).mockResolvedValueOnce({ err: "Code: 60. DB::Exception: UNKNOWN_TABLE" });
		await expect(vendorApiBills("cfg_a", W7)).resolves.toEqual([]);
		const [{ query }] = mocked(dataCollector).mock.calls[0] as [{ query: string }];
		expect(query).toContain("database_config_id = 'cfg_a'");
		expect(query).toContain("day >= '2026-09-24'");
		mocked(dataCollector).mockResolvedValueOnce({ err: "boom" });
		await expect(vendorApiBills("cfg_a", W7)).rejects.toThrow();
	});

	it("never aliases a usage sum to a column its conditional sums read", async () => {
		// ClickHouse resolves a column in sumIf's condition to a SELECT alias of the
		// same name: `sum(input_tokens) AS input_tokens` next to
		// `sumIf(output_tokens, input_tokens <= …)` nests sum() in sumIf() and fails.
		mocked(intelligenceDataCollector).mockResolvedValueOnce({
			data: [{ tool: "claude-code", model: "m", user_name: "ana", auth_type: "api_key", plan: "", overage: 1, responses: 3, total_input: 10, total_output: 20, total_cache_read: 30, total_cache_write: 40, small_responses: 2, small_input: 5, small_output: 6, small_cache_read: 7, small_cache_write: 8 }],
		});
		const [row] = await usageSplit("cfg_a", W7);
		const query = queries()[0];
		for (const column of ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "overage_enabled"]) {
			expect(query).not.toContain(`AS ${column}`);
		}
		expect(row).toEqual(
			expect.objectContaining({ overageEnabled: true, responses: 3, inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40, small: { responses: 2, inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8 } })
		);
	});

	it("shares one priced-usage read between the checks of a scan", async () => {
		const context = ctx();
		await Promise.all([missingPrices.load(context, W7), planUsagePricedAsMetered.load(context, W7)]);
		const usageReads = queries().filter((q) => q.includes("small_responses"));
		expect(usageReads).toHaveLength(1);
	});
});
