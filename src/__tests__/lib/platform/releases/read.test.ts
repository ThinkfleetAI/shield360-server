jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { appsQuery, releaseMetricsQuery, releasesQuery, securityEventsQuery } from "@/lib/platform/releases/sql";
import { compareRelease, listReleases, type ReleaseReader } from "@/lib/platform/releases/read";
import { findReleaseRegressions } from "@/lib/platform/releases/regressions";

// SHIELD: release tracking — the SQL binds every caller value, and the reads
// compare the right releases over the right windows.

const NOW = new Date("2026-10-29T12:00:00Z");
const HOUR = 3_600_000;
const HOSTILE = "x' OR 1=1 --";

describe("release SQL", () => {
	const window = { start: new Date(NOW.getTime() - 24 * HOUR), end: NOW };

	it("binds the application, release and times rather than interpolating them", () => {
		for (const { sql, params } of [
			releasesQuery("otel_traces", HOSTILE, window),
			releaseMetricsQuery("otel_traces", HOSTILE, HOSTILE, window),
			securityEventsQuery("shield360_guard_events", "cfg_a", HOSTILE, window, "guard"),
		]) {
			expect(sql).not.toContain(HOSTILE);
			expect(Object.values(params)).toContain(HOSTILE);
			expect(sql).toMatch(/\{p\d+:String\}/);
			expect(sql).toMatch(/fromUnixTimestamp64Milli\(\{p\d+:Int64\}\)/);
		}
	});

	it("reads AI calls only, never coding agents, and bounds every list", () => {
		const { sql } = appsQuery("otel_traces", window);
		expect(sql).toContain("gen_ai.request.model");
		expect(sql).toContain("coding_agent.client");
		expect(sql).toMatch(/LIMIT \d+/);
		expect(releasesQuery("otel_traces", "a", window).sql).toMatch(/LIMIT \d+/);
	});

	it("scopes security events to the tenant", () => {
		const { sql, params } = securityEventsQuery("shield360_guard_events", "cfg_a", "checkout", window, "guard");
		expect(sql).toMatch(/database_config_id = \{p0:String\}/);
		expect(params.p0).toBe("cfg_a");
	});
});

type Rows = Record<string, unknown>[];

function reader(releases: Rows, metrics: (release: string, start: number) => Rows = () => [{ calls: 1000, costed: 1000, cost: 10, tokens_per_call: 500, p50_ms: 300, p95_ms: 900, errors: 10 }]): ReleaseReader & {
	calls: { sql: string; params: Record<string, unknown> }[];
} {
	const calls: { sql: string; params: Record<string, unknown> }[] = [];
	return {
		calls,
		tracesTable: async () => "otel_traces",
		traces: async (_tenant, q) => {
			calls.push(q);
			if (q.sql.includes("AS app")) return [{ app: "checkout", calls: 5000, releases: releases.length }];
			if (q.sql.includes("AS release")) return releases;
			const release = String(Object.values(q.params)[1]);
			const start = Number(Object.values(q.params)[2]);
			return metrics(release, start);
		},
		tenantTable: async (_tenant, q) => {
			calls.push(q);
			return [];
		},
	};
}

const releases = [
	{ release: "2.0.0", first_seen: "2026-10-29 06:00:00.000", last_seen: "2026-10-29 11:59:00.000", calls: 1000, errors: 10, revision: "" },
	{ release: "1.9.0", first_seen: "2026-10-20 00:00:00.000", last_seen: "2026-10-29 07:00:00.000", calls: 9000, errors: 20, revision: "" },
	{ release: "1.8.0", first_seen: "2026-10-10 00:00:00.000", last_seen: "2026-10-19 23:00:00.000", calls: 9000, errors: 20, revision: "" },
];

describe("compareRelease", () => {
	it("compares with the release before, over equal windows either side of its first sighting", async () => {
		const r = reader(releases);
		const c = await compareRelease("cfg_a", "checkout", "2.0.0", { hours: 24, thresholdPercent: 20, minCalls: 100 }, NOW, r);
		expect(c?.previous?.release).toBe("1.9.0");
		expect(c?.windows).toEqual({
			current: { start: "2026-10-29T06:00:00.000Z", end: "2026-10-29T12:00:00.000Z" },
			previous: { start: "2026-10-29T00:00:00.000Z", end: "2026-10-29T06:00:00.000Z" },
			hours: 6,
		});
		expect(c?.costBasis).toBe("estimate");
		expect(c?.deltas.every((d) => !d.regressed)).toBe(true);
	});

	it("reads an older baseline over its own last stretch", async () => {
		const r = reader(releases);
		const c = await compareRelease("cfg_a", "checkout", "2.0.0", { hours: 24, thresholdPercent: 20, minCalls: 100, baseline: "1.8.0" }, NOW, r);
		expect(c?.previous?.release).toBe("1.8.0");
		expect(c?.windows.previous.end).toBe("2026-10-19T23:00:00.001Z");
		expect(c?.windows.previous.start).toBe("2026-10-19T17:00:00.001Z");
	});

	it("is null for a release not seen, and has no deltas for the earliest one", async () => {
		const r = reader(releases);
		expect(await compareRelease("cfg_a", "checkout", "9.9.9", { hours: 24, thresholdPercent: 20, minCalls: 100 }, NOW, r)).toBeNull();
		const first = await compareRelease("cfg_a", "checkout", "1.8.0", { hours: 24, thresholdPercent: 20, minCalls: 100 }, NOW, r);
		expect(first?.previous).toBeNull();
		expect(first?.deltas).toEqual([]);
	});

	it("refuses a read without a valid tenant", async () => {
		await expect(listReleases("bad tenant!", "checkout", NOW, reader(releases))).rejects.toThrow(/tenant/);
	});
});

describe("findReleaseRegressions", () => {
	it("reports each metric the newest release made worse", async () => {
		const r = reader(releases, (release) => [
			{ calls: 1000, costed: 1000, cost: release === "2.0.0" ? 20 : 10, tokens_per_call: 500, p50_ms: 300, p95_ms: 900, errors: 10 },
		]);
		const found = await findReleaseRegressions("cfg_a", { percent: 20, minCalls: 100, windowHours: 24, metrics: ["*"], app: "" }, NOW, r);
		expect(found).toEqual([
			expect.objectContaining({ app: "checkout", release: "2.0.0", previousRelease: "1.9.0", metric: "cost_per_call", previous: 0.01, current: 0.02, percent: 100 }),
		]);
		const unwatched = await findReleaseRegressions("cfg_a", { percent: 20, minCalls: 100, windowHours: 24, metrics: ["error_rate"], app: "" }, NOW, r);
		expect(unwatched).toEqual([]);
		const elsewhere = await findReleaseRegressions("cfg_a", { percent: 20, minCalls: 100, windowHours: 24, metrics: ["*"], app: "billing" }, NOW, r);
		expect(elsewhere).toEqual([]);
	});
});
