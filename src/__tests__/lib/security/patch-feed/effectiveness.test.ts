/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — effectiveness, the pure part: which rules or
 * classes each protection is counted by, the two grouped queries (bounded,
 * bound parameters, the tenant predicate on the shared RASP table), the
 * aggregation of their rows into day counts (zero rows for quiet days, clients
 * only at Edge), and the 7- and 30-day view.
 */
import { aggregateStats, attemptsFor, edgeStatsQuery, MAX_STAT_TARGETS, raspStatsQuery, statTargets, statWindow, summarizeAttempts, type StatTarget } from "@/lib/security/patch-feed/effectiveness";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const EXPOSURE = {
	advisory: "CVE-2025-29927",
	protections: { edge: [{ id: "next-mw", ruleIds: [88000001, 88000002], messages: [] }], sdk: [{ id: "vp.next.middleware", title: "", severity: "high", matches: [] }] },
	generic: { sdk: ["ssrf", "path_traversal"], edge: [] },
} as never;
const NO_CLASS = { advisory: "CVE-2024-1", protections: { edge: [], sdk: [] }, generic: { sdk: [], edge: [] } } as never;

const NOW = new Date("2026-11-25T15:30:00Z");

describe("statTargets", () => {
	it("counts edge by pack rule ids, sdk by rule id and sdk_class by class (labeled class)", () => {
		const targets = statTargets(
			[
				{ id: "p1", advisory: "CVE-2025-29927", asset: "shop", layer: "edge" },
				{ id: "p2", advisory: "CVE-2025-29927", asset: "shop", layer: "sdk" },
				{ id: "p3", advisory: "CVE-2025-29927", asset: "api", layer: "sdk_class" },
			],
			[EXPOSURE]
		);
		expect(targets).toEqual([
			{ protectionId: "p1", advisory: "CVE-2025-29927", asset: "shop", layer: "edge", basis: "rule", keys: ["88000001", "88000002"] },
			{ protectionId: "p2", advisory: "CVE-2025-29927", asset: "shop", layer: "sdk", basis: "rule", keys: ["vp.next.middleware"] },
			{ protectionId: "p3", advisory: "CVE-2025-29927", asset: "api", layer: "sdk_class", basis: "class", keys: ["ssrf", "path_traversal"] },
		]);
	});

	it("leaves out other layers, unknown advisories and records with nothing to count by, and is bounded", () => {
		expect(
			statTargets(
				[
					{ id: "c", advisory: "CVE-2025-29927", asset: "shop", layer: "containment" },
					{ id: "x", advisory: "CVE-9999-0", asset: "shop", layer: "sdk" },
					{ id: "n", advisory: "CVE-2024-1", asset: "shop", layer: "edge" },
				],
				[EXPOSURE, NO_CLASS]
			)
		).toEqual([]);
		const many = Array.from({ length: MAX_STAT_TARGETS + 20 }, (_, i) => ({ id: `p${i}`, advisory: "CVE-2025-29927", asset: `a${i}`, layer: "sdk" }));
		expect(statTargets(many, [EXPOSURE])).toHaveLength(MAX_STAT_TARGETS);
	});
});

describe("statWindow", () => {
	it("is yesterday and today in UTC, from yesterday's start to now", () => {
		const w = statWindow(NOW);
		expect(w.days).toEqual(["2026-11-24", "2026-11-25"]);
		expect(w.start.toISOString()).toBe("2026-11-24T00:00:00.000Z");
		expect(w.end).toBe(NOW);
	});
});

const T: StatTarget[] = [
	{ protectionId: "p1", advisory: "CVE-A", asset: "shop", layer: "edge", basis: "rule", keys: ["1", "2"] },
	{ protectionId: "p2", advisory: "CVE-A", asset: "shop", layer: "sdk", basis: "rule", keys: ["vp.a"] },
	{ protectionId: "p3", advisory: "CVE-B", asset: "api", layer: "sdk_class", basis: "class", keys: ["sqli"] },
];

describe("queries", () => {
	const { start, end } = statWindow(NOW);

	it("reads Edge once, grouped by day and protection, with every value bound and a limit", () => {
		const q = edgeStatsQuery("db.otel_traces", T, start, end)!;
		expect(q.targets.map((t) => t.protectionId)).toEqual(["p1"]);
		expect(q.built.params).toMatchObject({ apps: ["shop"], keys: [["1", "2"]] });
		expect(q.built.sql).toContain("FROM db.otel_traces");
		expect(q.built.sql).toContain("GROUP BY day, p");
		expect(q.built.sql).toContain("LIMIT 2");
		expect(q.built.sql).toContain("uniqExactIf(ip, ip != '')");
		expect(q.built.sql).not.toContain("shop");
		expect(edgeStatsQuery("t", T.slice(1), start, end)).toBeNull();
	});

	it("reads RASP once under the tenant's predicate, by rule or by class", () => {
		const q = raspStatsQuery("cfg_a", T, start, end)!;
		expect(q.targets.map((t) => t.protectionId)).toEqual(["p2", "p3"]);
		expect(q.built.sql).toContain(tenantPredicate("cfg_a"));
		expect(q.built.params).toEqual({ apps: ["shop", "api"], keys: [["vp.a"], ["sqli"]], byClass: [0, 1] });
		expect(q.built.sql).toContain("LIMIT 4");
		expect(q.built.sql).not.toContain("vp.a");
		expect(raspStatsQuery("cfg_a", T.slice(0, 1), start, end)).toBeNull();
	});
});

describe("aggregateStats", () => {
	const days = ["2026-11-24", "2026-11-25"];

	it("gives every target a row per day, zero when quiet, clients at Edge only", () => {
		const rows = [
			{ day: "2026-11-25", p: "1", monitored: "3", blocked: "9", clients: "4" },
			{ day: "2026-11-20", p: 1, monitored: 100, blocked: 0, clients: 1 },
			{ day: "2026-11-25", p: 7, monitored: 1, blocked: 1 },
			{ day: "2026-11-24", p: 1, monitored: -5, blocked: "x" },
		];
		expect(aggregateStats(T.slice(0, 1), rows, days, true)).toEqual([
			{ protectionId: "p1", advisory: "CVE-A", asset: "shop", layer: "edge", basis: "rule", day: "2026-11-24", monitored: 0, blocked: 0, clients: 0 },
			{ protectionId: "p1", advisory: "CVE-A", asset: "shop", layer: "edge", basis: "rule", day: "2026-11-25", monitored: 3, blocked: 9, clients: 4 },
		]);
		const sdk = aggregateStats(T.slice(1), [{ day: "2026-11-24", p: 2, monitored: 6, blocked: 1 }], days, false);
		expect(sdk).toHaveLength(4);
		expect(sdk.find((s) => s.protectionId === "p3" && s.day === "2026-11-24")).toMatchObject({ basis: "class", monitored: 6, blocked: 1, clients: null });
	});
});

describe("summarizeAttempts", () => {
	it("totals 7 and 30 days per advisory, app and layer, with the peak daily clients and the last day with attempts", () => {
		const view = summarizeAttempts(
			[
				{ advisory: "CVE-A", asset: "shop", layer: "sdk", basis: "rule", day: "2026-11-25", monitored: 1, blocked: 0, clients: null },
				{ advisory: "CVE-A", asset: "shop", layer: "edge", basis: "rule", day: new Date("2026-11-25T00:00:00Z"), monitored: 2, blocked: 3, clients: 2 },
				{ advisory: "CVE-A", asset: "shop", layer: "edge", basis: "rule", day: "2026-11-19", monitored: 0, blocked: 0, clients: 0 },
				{ advisory: "CVE-A", asset: "shop", layer: "edge", basis: "rule", day: "2026-11-18", monitored: 10, blocked: 1, clients: 9 },
				{ advisory: "CVE-A", asset: "shop", layer: "edge", basis: "rule", day: "2026-10-01", monitored: 99, blocked: 99, clients: 99 },
				{ advisory: "CVE-A", asset: "shop", layer: "containment", basis: "rule", day: "2026-11-25", monitored: 1, blocked: 1, clients: null },
			],
			NOW
		);
		expect(view.through).toBe("2026-11-25");
		expect(view.rows).toEqual([
			{ advisory: "CVE-A", asset: "shop", layer: "edge", basis: "rule", d7: { monitored: 2, blocked: 3, peakClients: 2 }, d30: { monitored: 12, blocked: 4, peakClients: 9 }, lastDay: "2026-11-25" },
			{ advisory: "CVE-A", asset: "shop", layer: "sdk", basis: "rule", d7: { monitored: 1, blocked: 0, peakClients: null }, d30: { monitored: 1, blocked: 0, peakClients: null }, lastDay: "2026-11-25" },
		]);
		expect(attemptsFor(view, "CVE-A", "shop")).toHaveLength(2);
		expect(attemptsFor(view, "CVE-A", "api")).toEqual([]);
		expect(attemptsFor(null, "CVE-A", "shop")).toEqual([]);
	});
});
