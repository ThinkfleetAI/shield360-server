/**
 * @jest-environment node
 *
 * SHIELD: release tracking from the release rollup.
 *
 *   1. The release rollup's view is filled by exactly the expressions and the
 *      filter the raw release reads use.
 *   2. A window is cut so the hours the rollup holds come from it and every
 *      other stretch from otel_traces, and raw is never more than seven days.
 *   3. The reads choose: no rollups -> 30 days raw as before; release rollup
 *      not built, unreadable, or a failed rollup read -> 7 days raw;
 *      otherwise the hybrid read. The rows the route returns keep their shape.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { DIMENSIONS } from "@/lib/platform/telemetry/trace-rollups/schema";
import { RELEASE_ROLLUP_WHERE, releaseFromSpansSelect } from "@/lib/platform/telemetry/trace-rollups/release-rollup";
import { coverageFromRows, emptyTargetCoverage, type TargetCoverage } from "@/lib/platform/telemetry/trace-rollups/coverage";
import { AI_CALL_WHERE, RELEASE_LOOKBACK_HOURS, RELEASE_SQL } from "@/lib/platform/releases/sql";
import {
	RELEASE_RAW_LIMIT_HOURS,
	appsRollupQuery,
	chooseReleaseSegments,
	planReleaseSegments,
	rawHours,
	releasesRollupQuery,
} from "@/lib/platform/releases/rollup-sql";
import { listReleaseApps, listReleases, planReleaseRead, type ReleaseReader, type ReleaseRollup } from "@/lib/platform/releases/read";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-11-18T12:30:00Z");

/** Coverage live from `liveFromMs` (whole hour), nothing older. */
const liveFrom = (liveFromMs: number): TargetCoverage => ({ ...emptyTargetCoverage(), liveFrom: Math.floor(liveFromMs / 1000) });

describe("the release rollup", () => {
	it("is filled by the releases' own expressions, for AI calls only", () => {
		expect(RELEASE_ROLLUP_WHERE).toBe(AI_CALL_WHERE);
		const select = releaseFromSpansSelect("otel_traces");
		expect(select).toContain(`toString(${RELEASE_SQL}) AS release`);
		expect(select).toContain(`WHERE ${AI_CALL_WHERE}`);
		expect(select).toContain("countIf(StatusCode IN ('Error', 'STATUS_CODE_ERROR')) AS errors");
	});

	it("leaves the shared rollups' dimensions as they were", () => {
		expect(DIMENSIONS.map((d) => d.column)).not.toContain("release");
		expect(DIMENSIONS[DIMENSIONS.length - 1].column).toBe("customer");
	});
});

describe("planReleaseSegments", () => {
	it("reads held hours from the rollup and the edges and unheld hours raw", () => {
		const start = Date.parse("2026-11-18T08:15:00Z");
		const end = Date.parse("2026-11-18T12:30:00Z");
		const segments = planReleaseSegments(start, end, liveFrom(Date.parse("2026-11-18T10:00:00Z")));
		expect(segments).toEqual([
			{ source: "raw", start, end: Date.parse("2026-11-18T10:00:00Z") },
			{ source: "hourly", start: Date.parse("2026-11-18T10:00:00Z"), end: Date.parse("2026-11-18T12:00:00Z") },
			{ source: "raw", start: Date.parse("2026-11-18T12:00:00Z"), end },
		]);
		expect(rawHours(segments)).toBeCloseTo(2.25);
	});

	it("is all raw within one hour", () => {
		const start = Date.parse("2026-11-18T12:05:00Z");
		expect(planReleaseSegments(start, NOW, liveFrom(0))).toEqual([{ source: "raw", start, end: NOW }]);
	});

	it("skips an hour marked stale", () => {
		const cov = coverageFromRows([
			{ target: "rollup_1h", kind: "live", day_s: 0, min_value: Math.floor(Date.parse("2026-11-17T00:00:00Z") / 1000), last_value: 0 },
			{ target: "rollup_1h", kind: "stale", day_s: Math.floor(Date.parse("2026-11-18T00:00:00Z") / 1000), min_value: 0, last_value: 1 },
		]).hourly;
		const segments = planReleaseSegments(Date.parse("2026-11-17T22:00:00Z"), Date.parse("2026-11-18T02:00:00Z"), cov);
		expect(segments.map((s) => s.source)).toEqual(["hourly", "raw"]);
	});
});

describe("chooseReleaseSegments", () => {
	it("keeps the 30 days when the rollup holds them", () => {
		const chosen = chooseReleaseSegments(NOW, liveFrom(NOW - 40 * 24 * HOUR))!;
		expect(chosen.hours).toBe(RELEASE_LOOKBACK_HOURS);
		expect(rawHours(chosen.segments)).toBeLessThanOrEqual(1);
	});

	it("shrinks to seven days when the rollup holds too little of them", () => {
		const chosen = chooseReleaseSegments(NOW, liveFrom(NOW - 3 * 24 * HOUR))!;
		expect(chosen.hours).toBe(RELEASE_RAW_LIMIT_HOURS);
		expect(chosen.segments[0].start).toBe(NOW - RELEASE_RAW_LIMIT_HOURS * HOUR);
		expect(rawHours(chosen.segments)).toBeLessThanOrEqual(RELEASE_RAW_LIMIT_HOURS);
	});

	it("is null when the rollup holds none of it", () => {
		expect(chooseReleaseSegments(NOW, emptyTargetCoverage())).toBeNull();
	});
});

describe("release rollup SQL", () => {
	const tables = { traces: "otel_traces", release: "shield360_trace_release_1h" };
	const segments = planReleaseSegments(NOW - 48 * HOUR, NOW, liveFrom(NOW - 24 * HOUR));
	const HOSTILE = "x' OR 1=1 --";

	it("reads the rollup for held hours and otel_traces with the raw WHERE for the rest", () => {
		const { sql } = appsRollupQuery(tables, segments);
		expect(sql).toContain("FROM shield360_trace_release_1h");
		expect(sql).toContain(AI_CALL_WHERE);
		expect(sql).toContain("sum(calls)");
		expect(sql).toMatch(/LIMIT 100$/);
	});

	it("binds the app and every time", () => {
		const { sql, params } = releasesRollupQuery(tables, HOSTILE, segments);
		expect(sql).not.toContain(HOSTILE);
		expect(Object.values(params)).toContain(HOSTILE);
		expect(sql).toContain("min(first_seen)");
		expect(sql).toContain("sum(errors) AS errors");
		expect(sql).toContain("HAVING release != ''");
		expect(sql).not.toMatch(/'\d{4}-\d\d-\d\d/);
	});


});

type Call = { sql: string; params: Record<string, unknown> };

function fakeReader(opts: { rollup?: ReleaseRollup | null | "throws"; failRollupRead?: boolean; rows?: Record<string, unknown>[] }) {
	const calls: Call[] = [];
	const reader: ReleaseReader = {
		tracesTable: async () => "otel_traces",
		tenantTable: async () => [],
		traces: async (_tenant, q) => {
			calls.push(q);
			const rollupRead = q.sql.includes("shield360_trace_release_1h");
			if (rollupRead && opts.failRollupRead) throw new Error("Timeout exceeded");
			if (q.sql.includes("AS app")) return [{ app: "checkout", calls: 10, releases: 2 }];
			return opts.rows ?? [];
		},
		...(opts.rollup === undefined
			? {}
			: {
					rollup: async () => {
						if (opts.rollup === "throws") throw new Error("boom");
						return opts.rollup as ReleaseRollup | null;
					},
				}),
	};
	return { reader, calls };
}

const rollup = (over: Partial<ReleaseRollup> = {}): ReleaseRollup => ({
	tables: { traces: "otel_traces", release: "shield360_trace_release_1h" },
	release: liveFrom(NOW - 40 * 24 * HOUR),
	rollupsInstalled: true,
	...over,
});

const windowHours = (call: Call) => {
	const times = Object.values(call.params).filter((v): v is number => typeof v === "number" && v > 1e12);
	return (Math.max(...times) - Math.min(...times)) / HOUR;
};

describe("which read the release lists use", () => {
	it("reads 30 days of spans, as before, with no rollup to read", async () => {
		const { reader, calls } = fakeReader({});
		expect(await planReleaseRead("cfg_a", "otel_traces", new Date(NOW), reader)).toEqual({ kind: "raw", table: "otel_traces", hours: RELEASE_LOOKBACK_HOURS });
		await listReleaseApps("cfg_a", new Date(NOW), reader);
		expect(calls[0].sql).not.toContain("shield360_trace_release_1h");
		expect(windowHours(calls[0])).toBe(RELEASE_LOOKBACK_HOURS);
	});

	it("reads 30 days of spans, as before, on a database with no rollups at all", async () => {
		const { reader, calls } = fakeReader({ rollup: rollup({ release: emptyTargetCoverage(), rollupsInstalled: false }) });
		await listReleaseApps("cfg_a", new Date(NOW), reader);
		expect(windowHours(calls[0])).toBe(RELEASE_LOOKBACK_HOURS);
	});

	it("reads 7 days of spans when the release rollup is not built here", async () => {
		const { reader, calls } = fakeReader({ rollup: rollup({ release: emptyTargetCoverage() }) });
		await listReleaseApps("cfg_a", new Date(NOW), reader);
		expect(calls[0].sql).not.toContain("shield360_trace_release_1h");
		expect(windowHours(calls[0])).toBe(RELEASE_RAW_LIMIT_HOURS);
	});

	it("reads 7 days of spans when the rollup state cannot be read", async () => {
		const { reader, calls } = fakeReader({ rollup: "throws" });
		await listReleaseApps("cfg_a", new Date(NOW), reader);
		expect(windowHours(calls[0])).toBe(RELEASE_RAW_LIMIT_HOURS);
	});

	it("reads the rollup when it holds the hours, and keeps the apps' shape", async () => {
		const { reader, calls } = fakeReader({ rollup: rollup() });
		expect(await listReleaseApps("cfg_a", new Date(NOW), reader)).toEqual([{ app: "checkout", calls: 10, releases: 2 }]);
		expect(calls).toHaveLength(1);
		expect(calls[0].sql).toContain("shield360_trace_release_1h");
	});

	it("falls back to 7 days of spans when the rollup read fails", async () => {
		const { reader, calls } = fakeReader({ rollup: rollup(), failRollupRead: true });
		await listReleaseApps("cfg_a", new Date(NOW), reader);
		expect(calls).toHaveLength(2);
		expect(calls[1].sql).not.toContain("shield360_trace_release_1h");
		expect(windowHours(calls[1])).toBe(RELEASE_RAW_LIMIT_HOURS);
	});
});

describe("listReleases from the rollup", () => {
	it("takes exact first and last spans and the commit from the rollup, in the same row shape", async () => {
		const rows = [{ release: "2.0.0", first_ms: Date.parse("2026-11-10T09:17:00Z"), last_ms: NOW - 60_000, calls: 100, errors: 2, revision: "abc", cost: 1.5 }];
		const { reader, calls } = fakeReader({ rollup: rollup(), rows });
		expect(await listReleases("cfg_a", "checkout", new Date(NOW), reader)).toEqual([
			{ release: "2.0.0", firstSeen: "2026-11-10T09:17:00.000Z", lastSeen: new Date(NOW - 60_000).toISOString(), calls: 100, errors: 2, revision: "abc", cost: 1.5 },
		]);
		expect(calls).toHaveLength(1);
	});

	it("keeps the raw row shape on the fallback", async () => {
		const rows = [{ release: "1.0", first_seen: "2026-11-18 01:00:00.000", last_seen: "2026-11-18 02:00:00.000", calls: 1, errors: 0, revision: "", cost: 0 }];
		const { reader } = fakeReader({ rollup: rollup({ release: emptyTargetCoverage() }), rows });
		expect((await listReleases("cfg_a", "checkout", new Date(NOW), reader))[0]).toMatchObject({ firstSeen: "2026-11-18T01:00:00.000Z", lastSeen: "2026-11-18T02:00:00.000Z" });
	});
});
