/**
 * @jest-environment node
 *
 * SHIELD: Shield360 Bot Check analytics — the query, the buckets, folding the
 * counts, and that every query stays in the caller's environment.
 */

const queries: Array<{ text: string; values: unknown[] }> = [];
const results: unknown[][] = [];
const sites = [
	{ id: "siteaaaaaaaaaaaaaaaaaaaa1", name: "Shop", databaseConfigId: "cfg_a" },
	{ id: "siteaaaaaaaaaaaaaaaaaaaa2", name: "Blog", databaseConfigId: "cfg_a" },
	{ id: "sitebbbbbbbbbbbbbbbbbbbb1", name: "Other", databaseConfigId: "cfg_b" },
];

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		botCheckSite: {
			findMany: async ({ where }: { where: { databaseConfigId: string } }) => sites.filter((s) => s.databaseConfigId === where.databaseConfigId).map(({ id, name }) => ({ id, name })),
		},
		$queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
			const { Prisma } = jest.requireActual("@prisma/client");
			const sql = Prisma.sql(strings, ...values);
			queries.push({ text: sql.sql, values: sql.values });
			return results.shift() ?? [];
		},
	},
}));

import { botCheckAnalytics, bucketOf, bucketStarts, foldSeries, parseAnalyticsQuery } from "@/lib/platform/bot-check/analytics";

const scope = { databaseConfigId: "cfg_a", userId: "user_1", organisationId: "org_a" };
const NOW = new Date("2026-11-09T12:34:56Z");

beforeEach(() => {
	queries.length = 0;
	results.length = 0;
});

describe("parseAnalyticsQuery", () => {
	it("defaults to the last 24 hours for every site", () => {
		expect(parseAnalyticsQuery(new URLSearchParams())).toEqual({ range: "24h", siteId: null });
	});
	it("reads a range and a site", () => {
		expect(parseAnalyticsQuery(new URLSearchParams("range=30d&site=siteaaaaaaaaaaaaaaaaaaaa1"))).toEqual({ range: "30d", siteId: "siteaaaaaaaaaaaaaaaaaaaa1" });
	});
	it.each(["range=1y", "range=toString", "range=__proto__", "site=../x", "site=SITE'--"])("refuses %s", (q) => {
		expect(parseAnalyticsQuery(new URLSearchParams(q))).toBeNull();
	});
});

describe("buckets", () => {
	it("uses hours up to 7 days and days for 30", () => {
		expect([bucketOf("24h"), bucketOf("7d"), bucketOf("30d")]).toEqual(["hour", "hour", "day"]);
	});
	it("covers the window from its first bucket to the current one", () => {
		const starts = bucketStarts(new Date(NOW.getTime() - 24 * 3_600_000), NOW, "hour");
		expect(starts).toHaveLength(25);
		expect(starts[0]).toBe("2026-11-08T12:00:00.000Z");
		expect(starts.at(-1)).toBe("2026-11-09T12:00:00.000Z");
		expect(bucketStarts(new Date("2026-11-01T05:00:00Z"), NOW, "day")).toHaveLength(9);
	});
});

describe("foldSeries", () => {
	it("adds counts into buckets and totals, by verdict and outcome", () => {
		const starts = ["2026-11-09T11:00:00.000Z", "2026-11-09T12:00:00.000Z"];
		const { series, totals } = foldSeries(
			[
				{ at: new Date(starts[0]), verdict: "human", success: true, count: BigInt(5) },
				{ at: new Date(starts[0]), verdict: "likely_bot", success: false, count: BigInt(2) },
				{ at: new Date(starts[1]), verdict: "made_up", success: true, count: 1 },
			],
			starts
		);
		expect(series[0]).toMatchObject({ at: starts[0], human: 5, likely_bot: 2, failed: 2 });
		expect(series[1]).toMatchObject({ at: starts[1], unknown: 1, failed: 0 });
		expect(totals).toMatchObject({ checks: 8, passed: 6, failed: 2 });
		expect(totals.byVerdict).toMatchObject({ human: 5, likely_bot: 2, unknown: 1, verified_agent: 0 });
	});
});

describe("botCheckAnalytics", () => {
	it("answers null for another environment's site, without querying events", async () => {
		expect(await botCheckAnalytics(scope, { range: "24h", siteId: "sitebbbbbbbbbbbbbbbbbbbb1" }, NOW)).toBeNull();
		expect(queries).toHaveLength(0);
	});

	it("scopes every query to the environment and shapes the answer", async () => {
		results.push(
			[{ at: new Date("2026-11-09T12:00:00Z"), verdict: "human", success: true, count: BigInt(3) }],
			[{ visitors: BigInt(2) }],
			[{ site_id: "siteaaaaaaaaaaaaaaaaaaaa2", checks: BigInt(3), failed: BigInt(1), bots: BigInt(1), redeemed: BigInt(3) }],
			[{ value: "blog.example.com", count: BigInt(3), failed: BigInt(1) }],
			[{ value: "bot-detected", count: BigInt(1) }],
			[{ value: "high_rate", count: BigInt(1) }],
			[],
			[],
			[{ at: new Date("2026-11-09T12:00:00Z"), site_id: "siteaaaaaaaaaaaaaaaaaaaa2", issued: BigInt(4) }]
		);
		const data = await botCheckAnalytics(scope, { range: "24h", siteId: null }, NOW);
		expect(queries).toHaveLength(9);
		for (const q of queries) {
			expect(q.text).toContain("database_config_id = ");
			expect(q.values).toContain("cfg_a");
			expect(q.values).not.toContain("cfg_b");
		}
		expect(data?.totals).toMatchObject({ checks: 3, passed: 3, visitors: 2, issued: 4, redeemed: 3 });
		expect(data?.series.find((r) => r.at === "2026-11-09T12:00:00.000Z")?.issued).toBe(4);
		expect(data?.sites.find((s) => s.name === "Blog")).toMatchObject({ issued: 4, redeemed: 3 });
		expect(data?.series).toHaveLength(25);
		expect(data?.sites.map((s) => [s.name, s.checks, s.likelyBots])).toEqual([
			["Blog", 3, 1],
			["Shop", 0, 0],
		]);
		expect(data?.hostnames).toEqual([{ value: "blog.example.com", count: 3, failed: 1 }]);
		expect(data?.errors).toEqual([{ value: "bot-detected", count: 1 }]);
	});

	it("counts completions only from when a site's challenges began to be counted", async () => {
		await botCheckAnalytics(scope, { range: "30d", siteId: null }, NOW);
		const siteQuery = queries.find((q) => q.text.includes("AS redeemed"));
		expect(siteQuery?.text).toMatch(/created_at >= COALESCE\(\(\s*SELECT min\(c\.hour\) FROM bot_check_challenge_counts c/);
		expect(siteQuery?.text).toContain("'infinity'::timestamptz");
	});

	it("narrows to one site as a bound value", async () => {
		const data = await botCheckAnalytics(scope, { range: "7d", siteId: "siteaaaaaaaaaaaaaaaaaaaa1" }, NOW);
		expect(queries.every((q) => q.values.includes("siteaaaaaaaaaaaaaaaaaaaa1") && !q.text.includes("siteaaaaaaaaaaaaaaaaaaaa1"))).toBe(true);
		expect(data?.sites.map((s) => s.name)).toEqual(["Shop"]);
		expect(data?.bucket).toBe("hour");
	});
});
