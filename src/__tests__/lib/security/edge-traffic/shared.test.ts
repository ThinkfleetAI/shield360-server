import { buildEdgeTrafficQueries, parseEdgeTrafficFilters, toEdgeTraffic } from "@/lib/security/edge-traffic/shared";

// SHIELD: Shield360 Edge traffic — Edge's own request spans, bound filters,
// no request values.

const day = { start: new Date("2026-11-03T12:00:00.000Z"), end: new Date("2026-11-04T12:00:00.000Z") };

describe("Edge traffic queries", () => {
	it("reads Edge's server spans only, with every filter bound", () => {
		const f = parseEdgeTrafficFilters(new URLSearchParams("route=check'out&app=shop&host=app.shop.ai&bogus=1"));
		expect(f).toEqual({ route: undefined, app: "shop", host: "app.shop.ai" });
		const q = buildEdgeTrafficQueries("db.otel_traces", day, { route: "checkout", app: "shop", host: "app.shop.ai" });
		for (const b of Object.values(q)) {
			expect(b.sql).toContain("FROM db.otel_traces");
			expect(b.sql).toContain("ServiceName = {service:String}");
			expect(b.sql).toContain("SpanKind IN ('Server', 'SPAN_KIND_SERVER')");
			expect(b.params).toMatchObject({ service: "shield360-edge", route: "checkout", app: "shop", host: "app.shop.ai" });
			expect(b.sql).not.toMatch(/checkout|app\.shop\.ai|url\.full|http\.request\.header|body/);
		}
		expect(q.series.params.step).toBe(1800);
		expect(q.totals.sql).toContain("shield360.edge.upstream_ms");
	});

	it("shapes totals, routes and hosts; 0 app time before Edge 1.0.3", () => {
		const a = toEdgeTraffic(
			{
				totals: [{ requests: "100", answered: "7", s2: "80", s3: "5", s4: "12", s5: "3", p50: 4.2, p95: 120, p99: 400, up95: 0, edge95: 0, clients: 9 }],
				series: [{ at: "2026-11-04 10:00:00", key: "answered", count: 7 }],
				routes: [{ route: "shop", app: "shop", requests: 100, answered: 7, e4: 12, e5: 3, p50: 4.2, p95: 120, up95: 0, edge95: 0, last: "2026-11-04 11:59:00" }],
				hosts: [{ host: "app.shop.ai", requests: 100, e5: 3, p95: 120 }, { host: "", requests: 1 }],
				paths: [{ value: "/api", count: 60 }, { value: "", count: 1 }],
				clientKinds: [],
			},
			1800
		);
		expect(a.totals).toMatchObject({ requests: 100, answered: 7, byStatus: { "2xx": 80, "3xx": 5, "4xx": 12, "5xx": 3 }, upstreamP95Ms: 0, clients: 9 });
		expect(a.routes[0]).toMatchObject({ route: "shop", errors4xx: 12, errors5xx: 3 });
		expect(a.paths).toEqual([{ value: "/api", count: 60 }]);
	});
});
