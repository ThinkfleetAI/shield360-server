import { buildEdgeInstancesQuery, buildEdgeLiveQuery, edgeLogsHref, mergeEdgeInstances, parseEdgeLiveFilters, toEdgeInstance, toEdgeLiveRow } from "@/lib/security/edge-instances/shared";

// SHIELD: Shield360 Edge instances and live requests.

const NOW = new Date("2026-11-04T18:00:00.000Z").getTime();

describe("Edge instances and live requests", () => {
	it("reads Edge's server spans only, grouped by instance, filters bound", () => {
		const q = buildEdgeInstancesQuery("db.otel_traces", { start: new Date(NOW - 86_400_000), end: new Date(NOW) });
		expect(q.sql).toContain("ServiceName = {service:String}");
		expect(q.sql).toContain("ResourceAttributes['service.instance.id']");
		expect(q.params.service).toBe("shield360-edge");
		const live = buildEdgeLiveQuery("db.otel_traces", { instance: "edge'1", route: "shop", host: "a.b", since: new Date(NOW - 60_000) });
		expect(live.params).toMatchObject({ instance: "edge'1", route: "shop", host: "a.b", since: (NOW - 60_000) * 1_000_000 });
		expect(live.sql).not.toMatch(/edge'1|url\.full|http\.request\.header|body/);
		expect(live.sql).toContain("LIMIT 100");
	});

	it("looks back at most an hour, keeps milliseconds of a nanosecond time, refuses odd values", () => {
		const f = parseEdgeLiveFilters(new URLSearchParams("since=2026-11-04T17:59:58.123456789Z&instance=edge-prod&host=a b"), NOW);
		expect(f.since?.toISOString()).toBe("2026-11-04T17:59:58.123Z");
		expect(f).toMatchObject({ instance: "edge-prod", host: undefined });
		expect(parseEdgeLiveFilters(new URLSearchParams("since=2020-01-01T00:00:00Z"), NOW).since?.getTime()).toBe(NOW - 3_600_000);
		expect(parseEdgeLiveFilters(new URLSearchParams(""), NOW).since?.getTime()).toBe(NOW - 900_000);
	});

	it("merges enrolled instances with the ones seen, by name", () => {
		const seen = [toEdgeInstance({ name: "edge-prod", version: "1.0.4", requests: "10", routes: ["b", "a"] })];
		const merged = mergeEdgeInstances(seen, [
			{ id: "i1", name: "edge-prod", version: "1.0.4", health: "ok", status: "active", policyVersion: "p1", enrolledAt: "x", lastSeenAt: "y", routes: [], counters: { blocked: 3 } },
			{ id: "i2", name: "edge-qa", version: "1.0.2", health: "unknown", status: "stale", policyVersion: "", enrolledAt: "x", lastSeenAt: null, routes: [{ name: "w" }], counters: {} },
		]);
		expect(merged).toHaveLength(2);
		expect(merged[0]).toMatchObject({ name: "edge-prod", routes: ["a", "b"], enrolled: { id: "i1", blocked: 3 } });
		expect(merged[1]).toMatchObject({ name: "edge-qa", requests: 0, routes: ["w"], enrolled: { id: "i2", blocked: 0 } });
	});

	it("shapes live rows and links an instance's logs", () => {
		const r = toEdgeLiveRow({ time: "2026-11-04 17:59:58.1", span_id: "s", status: "403", answered: "true", duration_ms: "1.5", upstream_ms: "0", findings: ["waf.blocked", ""] });
		expect(r).toMatchObject({ status: 403, answered: true, durationMs: 1.5, findings: ["waf.blocked"] });
		expect(edgeLogsHref("edge-prod")).toBe("/logs?services=shield360-edge&q=edge-prod");
	});
});
