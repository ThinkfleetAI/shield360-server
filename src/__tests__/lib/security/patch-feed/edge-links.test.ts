/**
 * @jest-environment node
 *
 * SHIELD: Known CVEs — Edge route → service links from traces (edge-links.ts).
 *
 * Covers: the query is bounded (per-route and total trace caps, row LIMIT),
 * every value is a bound parameter and only the environment's own traces
 * table is read; rows become links (Edge itself and blanks left out); links
 * add routes to services without removing Edge's own app routes; the read is
 * cached per environment and a failed read throws (named unavailable by the
 * caller, never "not behind Edge").
 */
const query = jest.fn();
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "tenant_db.otel_traces", where: "1 = 1" })),
	queryScopedTracesSql: (...a: unknown[]) => query(...a),
}));

import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { EDGE_LINK_MAX_ROWS, EDGE_LINK_MAX_TRACES, EDGE_LINK_TRACES_PER_ROUTE, edgeServiceLinksQuery, linksOf, readEdgeServiceLinks, withSameNameRoutes, withServiceRoutes } from "@/lib/security/patch-feed/edge-links";

const NOW = new Date("2026-12-01T12:00:00Z");

describe("edgeServiceLinksQuery", () => {
	it("reads the first app server span of the newest Edge traces per route, bounded and parameterized", () => {
		const { sql, params } = edgeServiceLinksQuery("tenant_db.otel_traces", NOW);
		expect(sql).toContain("FROM tenant_db.otel_traces");
		expect(sql).toContain(`LIMIT ${EDGE_LINK_TRACES_PER_ROUTE} BY SpanAttributes['shield360.edge.route'] LIMIT ${EDGE_LINK_MAX_TRACES}`);
		expect(sql).toContain(`LIMIT ${EDGE_LINK_MAX_ROWS}`);
		expect(sql).toContain("argMinIf(ServiceName, Timestamp, ServiceName != {service:String})");
		expect(sql).not.toContain(EDGE_SERVICE);
		expect(params).toEqual({ start: Math.floor(NOW.getTime() / 1000) - 86_400, end: Math.ceil(NOW.getTime() / 1000), service: EDGE_SERVICE });
	});
});

describe("linksOf and withServiceRoutes", () => {
	it("keeps real links only", () => {
		expect(linksOf([{ route: "base316-api", service: "base316-api", traces: "12" }, { route: "", service: "x", traces: 1 }, { route: "r", service: EDGE_SERVICE, traces: 3 }, { route: "r", service: "y", traces: 0 }])).toEqual([
			{ route: "base316-api", service: "base316-api", traces: 12 },
		]);
	});

	it("adds each service's routes beside Edge's product-level apps, never removing one", () => {
		const routes = withServiceRoutes({ base316: ["base316-api", "base316-app"], servflo: ["servflo-app"] }, [
			{ route: "base316-app", service: "base316-saas", traces: 20 },
			{ route: "base316-api", service: "base316-api", traces: 20 },
			{ route: "servflo-app", service: "servflo-saas", traces: 5 },
			{ route: "base316-docs", service: "base316", traces: 1 },
		]);
		expect(routes).toEqual({
			base316: ["base316-api", "base316-app", "base316-docs"],
			servflo: ["servflo-app"],
			"base316-saas": ["base316-app"],
			"base316-api": ["base316-api"],
			"servflo-saas": ["servflo-app"],
		});
		const same = { a: ["r"] };
		expect(withServiceRoutes(same, [])).toBe(same);
	});
});

describe("readEdgeServiceLinks", () => {
	beforeEach(() => query.mockReset());

	it("runs one bound read on the environment's own data source, cached", async () => {
		query.mockResolvedValue({ data: [{ route: "demo-app", service: "demo-api", traces: 4 }] });
		await expect(readEdgeServiceLinks("env-a", NOW)).resolves.toEqual([{ route: "demo-app", service: "demo-api", traces: 4 }]);
		await readEdgeServiceLinks("env-a", NOW);
		expect(query).toHaveBeenCalledTimes(1);
		const [, , configId, options] = query.mock.calls[0];
		expect(configId).toBe("env-a");
		expect(options.query_params.service).toBe(EDGE_SERVICE);
	});

	it("throws when the traces cannot be read, and does not keep the failure", async () => {
		query.mockResolvedValueOnce({ err: "boom" });
		await expect(readEdgeServiceLinks("env-b", NOW)).rejects.toThrow();
		query.mockResolvedValueOnce({ data: [] });
		await expect(readEdgeServiceLinks("env-b", NOW)).resolves.toEqual([]);
	});
});

describe("withSameNameRoutes", () => {
	it("gives a workload the Edge route named like it and keeps what was there", () => {
		const out = withSameNameRoutes({ base316: ["base316-api", "base316-app"] }, ["base316-api", "demo-api", ""]);
		expect(out).toEqual({ base316: ["base316-api", "base316-app"], "base316-api": ["base316-api"], "demo-api": ["demo-api"] });
	});

	it("adds nothing without route names", () => {
		expect(withSameNameRoutes({ a: ["r"] }, [])).toEqual({ a: ["r"] });
	});
});
