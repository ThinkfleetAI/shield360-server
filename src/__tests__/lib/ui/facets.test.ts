/**
 * @jest-environment node
 *
 * SHIELD: faceted lists — counts per facet over rows already read: each
 * facet ignores its own selection, multi-valued facets, fixed order and
 * kept-empty values, toggling, and the last-24-hours facet. Plus the facets
 * of Known CVEs, All detections and Edge events, built from the same rows or
 * the same answer (no read per facet).
 */
import { facetCounts, filterByFacets, recentValues, toggleFacet, type FacetDef } from "@/lib/ui/facets";
import { detectionFacetView } from "@/lib/detections/facets";
import type { Detection } from "@/lib/detections/unified";
import { exposureFacets } from "@/lib/security/patch-feed/exposure-facets";
import type { Exposure } from "@/lib/security/patch-feed/exposure";
import { appCounts, edgeFacetCounts, recentCount } from "@/lib/security/runtime-events/facets";

type Row = { sev: string; apps: string[] };
const rows: Row[] = [
	{ sev: "high", apps: ["a", "b"] },
	{ sev: "high", apps: ["a"] },
	{ sev: "low", apps: ["b"] },
	{ sev: "low", apps: [] },
];
const defs: FacetDef<Row>[] = [
	{ key: "sev", valuesOf: (r) => [r.sev], order: ["critical", "high", "low"], keepEmpty: true },
	{ key: "app", valuesOf: (r) => r.apps },
];
const NOW = new Date("2026-12-01T12:00:00Z");

describe("facetCounts", () => {
	it("counts each value with the other facets' selections, not its own", () => {
		const counts = facetCounts(rows, defs, { sev: "high" });
		expect(counts.sev.total).toBe(4);
		expect(counts.sev.values).toEqual([
			{ value: "critical", count: 0 },
			{ value: "high", count: 2 },
			{ value: "low", count: 2 },
		]);
		expect(counts.app).toEqual({
			total: 2,
			values: [
				{ value: "a", count: 2 },
				{ value: "b", count: 1 },
			],
		});
		expect(filterByFacets(rows, defs, { sev: "high", app: "b" })).toEqual([rows[0]]);
	});

	it("keeps a selected value that no row has, at zero", () => {
		expect(facetCounts(rows, defs, { app: "gone" }).app.values).toContainEqual({ value: "gone", count: 0 });
	});

	it("toggles a value and clears it on the second click", () => {
		expect(toggleFacet({}, "sev", "low")).toEqual({ sev: "low" });
		expect(toggleFacet({ sev: "low" }, "sev", "low")).toEqual({});
		expect(toggleFacet({ sev: "low" }, "sev", "high")).toEqual({ sev: "high" });
	});

	it("puts only rows of the last 24 hours in the time facet", () => {
		expect(recentValues("2026-12-01T00:00:00Z", NOW)).toEqual(["24h"]);
		expect(recentValues("2026-12-01 00:00:00", NOW)).toEqual(["24h"]);
		expect(recentValues("2026-11-29T00:00:00Z", NOW)).toEqual([]);
		expect(recentValues("2026-12-02T00:00:00Z", NOW)).toEqual([]);
		expect(recentValues("not a time", NOW)).toEqual([]);
		expect(recentValues("", NOW)).toEqual([]);
	});
});

describe("Known CVEs facets", () => {
	const e = (over: Partial<Exposure>) => ({ advisory: "X", severity: "high", resolved: false, coverage: "upgrade", kev: null, lastSeen: "2026-11-01T00:00:00Z", assets: [{ name: "shop" }], ...over }) as unknown as Exposure;
	it("counts status, severity, coverage, KEV, app and seen from the exposures read", () => {
		const list = [e({ kev: { dateAdded: null }, lastSeen: "2026-12-01T06:00:00Z" }), e({ resolved: true, severity: "", coverage: "patched", assets: [{ name: "api" }] as Exposure["assets"] })];
		const counts = facetCounts(list, exposureFacets(NOW), { status: "open" });
		expect(counts.status.values).toEqual([
			{ value: "open", count: 1 },
			{ value: "resolved", count: 1 },
		]);
		expect(counts.severity.values).toEqual([{ value: "high", count: 1 }]);
		expect(counts.kev.values).toEqual([{ value: "kev", count: 1 }]);
		expect(counts.seen.values).toEqual([{ value: "24h", count: 1 }]);
		expect(counts.coverage.values.find((v) => v.value === "upgrade")).toEqual({ value: "upgrade", count: 1 });
		expect(facetCounts(list, exposureFacets(NOW), {}).severity.values.map((v) => v.value)).toEqual(["high", "unknown"]);
	});
});

describe("All detections facets", () => {
	const d = (over: Partial<Detection>) => ({ id: Math.random().toString(), source: "waf", severity: "warning", status: "open", app: "", at: "2026-11-20T00:00:00Z", ...over }) as Detection;
	it("counts every source in the layer facet and only the picked sources elsewhere", () => {
		const items = [d({ source: "waf", app: "shop" }), d({ source: "analyst", severity: "critical", at: "2026-12-01T10:00:00Z" }), d({ source: "waf", apps: ["shop", "api"] })];
		const { counts, shown } = detectionFacetView(items, new Set(["waf"] as const), { layer: "waf" }, NOW);
		expect(counts.layer.values).toEqual([
			{ value: "analyst", count: 1 },
			{ value: "waf", count: 2 },
		]);
		expect(counts.severity.values.find((v) => v.value === "critical")?.count).toBe(0);
		expect(counts.app.values).toEqual([
			{ value: "shop", count: 2 },
			{ value: "api", count: 1 },
		]);
		expect(shown).toHaveLength(2);
		expect(detectionFacetView(items, new Set(["waf", "analyst"] as const), { seen: "24h" }, NOW).shown.map((x) => x.source)).toEqual(["analyst"]);
	});
});

describe("Edge events facets", () => {
	const answer = {
		summary: { total: 30, byKey: [{ key: "monitored", count: 10 }, { key: "blocked", count: 20 }], top: [] },
		series: [
			{ at: "2026-12-01 11:00:00", key: "blocked", count: 4 },
			{ at: "2026-11-30 11:00:00", key: "blocked", count: 6 },
		],
		stepSeconds: 60,
		insights: {
			byCategory: [{ value: "waf", count: 25 }, { value: "bot", count: 5 }],
			rules: [],
			routes: [
				{ route: "/a", app: "shop", count: 7, blocked: 0, monitored: 7 },
				{ route: "/b", app: "shop", count: 3, blocked: 0, monitored: 3 },
				{ route: "/c", app: "", count: 9, blocked: 0, monitored: 9 },
				{ route: "/d", app: "api", count: 8, blocked: 0, monitored: 8 },
			],
			clients: [],
			hosts: [],
			paths: [],
			clientKinds: [],
			wouldBlock: 0,
			distinctClients: 0,
			distinctApps: 0,
		},
	};
	it("takes decision, category and app from the answer's aggregates", () => {
		const c = edgeFacetCounts(answer, NOW, 7 * 86_400_000);
		expect(c.total).toBe(30);
		expect(c.decision).toEqual([
			{ value: "blocked", count: 20 },
			{ value: "monitored", count: 10 },
		]);
		expect(c.category?.[0]).toEqual({ value: "waf", count: 25 });
		expect(appCounts(answer.insights.routes)).toEqual([
			{ value: "shop", count: 10 },
			{ value: "api", count: 8 },
		]);
		expect(c.recent).toBe(4);
		expect(edgeFacetCounts({ ...answer, insights: undefined }, NOW, 86_400_000)).toMatchObject({ category: null, app: null, recent: 30 });
	});

	it("tells the last 24 hours only when the buckets allow it", () => {
		expect(recentCount(answer.series, 60, NOW, 86_400_000, 30)).toBe(30);
		expect(recentCount(answer.series, 300, NOW, 7 * 86_400_000, 30)).toBe(4);
		expect(recentCount(answer.series, 3 * 3600, NOW, 7 * 86_400_000, 30)).toBeNull();
	});
});
