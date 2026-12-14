/**
 * @jest-environment node
 *
 * SHIELD: threat intel — in-memory matching: exact addresses and networks
 * containing them, whole reported networks, parent domains, URLs and hashes,
 * one hit per indicator and place with counts summed; and the Edge reads
 * that feed it (bounded, parameterised).
 */

import { buildIndex, lookupAny, lookupNetwork, matchObservations, type IndexedIndicator } from "@/lib/security/threat-intel/match";
import { buildEdgeObservationQueries, edgeObservations, egressObservation } from "@/lib/security/threat-intel/observe";
import { withDetection } from "@/lib/security/threat-intel/activity";
import { distinctValuesQuery } from "@/lib/platform/detections/query";
import { signalByKey } from "@/lib/platform/detections/signals";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

// SHIELD: threat intel outcome-first — what was involved and whether it was blocked travel from the read to the detection.
describe("involved and blocked", () => {
	const end = new Date("2027-02-15T10:00:00Z");

	it("the Edge reads take one app and the requests Edge answered itself, in the same grouped read", () => {
		const q = buildEdgeObservationQueries("otel_traces", new Date("2027-02-15T09:45:00Z"), end, 5000);
		for (const sql of [q.clients.sql, q.hosts.sql]) {
			expect(sql).toContain("AS app");
			expect(sql).toContain("countIf(SpanAttributes['shield360.edge.answered'] = 'true') AS answered");
		}
		expect(q.clients.sql).toContain("GROUP BY ip, network ORDER BY");
		const obs = edgeObservations([{ ip: "203.0.113.7", network: "", n: 5, last_ms: 1, app: "checkout", answered: 5 }], [{ host: "evil.example", n: 1 }], end);
		expect(obs[0]).toMatchObject({ involved: "checkout", involvedKind: "app", blocked: 5 });
		expect(obs[1].involved).toBeUndefined();
		expect(obs[1].blocked).toBeUndefined();
	});

	it("egress names the agent, else the computer, and counts blocked decisions", () => {
		expect(egressObservation({ val: "evil.example", n: 3, last_ms: 1, agent: "claude-code", machine: "laptop-1", blocked: 1 }, end)).toMatchObject({ involved: "claude-code", involvedKind: "agent", blocked: 1, count: 3 });
		expect(egressObservation({ val: "evil.example", n: 3, agent: "", machine: "laptop-1" }, end)).toMatchObject({ involved: "laptop-1", involvedKind: "computer" });
		expect(egressObservation({ val: "", n: 3 }, end)).toBeNull();
		const signal = signalByKey("openshell_decisions")!;
		const sql = distinctValuesQuery(signal, "domain", { tenantId: "db_a" }, new Date(end.getTime() - 900_000), end, 100, { agent: true, machine: true, blockedField: "decision" });
		expect(sql).toMatch(/anyIf\(.+\) AS agent/);
		expect(sql).toMatch(/anyIf\(.+\) AS machine/);
		expect(sql).toContain("AS blocked");
		expect(sql).toContain("GROUP BY val");
		// Without context, the read is as before.
		expect(distinctValuesQuery(signal, "domain", { tenantId: "db_a" }, new Date(end.getTime() - 900_000), end, 100)).not.toContain("AS agent");
	});

	it("a hit keeps the first involved and sums blocked", () => {
		const idx = buildIndex([{ id: "i1", type: "domain", value: "evil.example", confidence: 90, source: "feed" }]);
		const [hit] = matchObservations(idx, [
			{ field: "egress_domain", value: "a.evil.example", count: 2, lastAt: end, involved: "agent-1", involvedKind: "agent", blocked: 2 },
			{ field: "egress_domain", value: "b.evil.example", count: 3, lastAt: end, involved: "agent-2", involvedKind: "agent", blocked: 0 },
		]);
		expect(hit).toMatchObject({ count: 5, involved: "agent-1", blocked: 2 });
	});

	it("a match is blocked only when its detection says every sighting was", () => {
		const match = { id: "m1", indicatorId: "i1", type: "ip" as const, value: "203.0.113.7", field: "edge_client" as const, confidence: 90, source: "feed", count: 5, firstAt: "", lastAt: "" };
		expect(withDetection(match, { id: "a1", lastSeenAt: end, attributes: { matchId: "m1", involved: "checkout", involvedKind: "app", seen: 5, blocked: 5 } })).toMatchObject({ alertId: "a1", involved: "checkout", involvedKind: "app", blocked: true });
		expect(withDetection(match, { id: "a1", lastSeenAt: end, attributes: { seen: 5, blocked: 2, involvedKind: "planet", involved: "x" } })).toMatchObject({ blocked: false, involvedKind: null });
		expect(withDetection(match, undefined)).toMatchObject({ alertId: null, involved: null, involvedKind: null, blocked: null });
	});
});

const ind = (id: string, type: IndexedIndicator["type"], value: string, confidence = 80): IndexedIndicator => ({ id, type, value, confidence, source: "feed" });
const index = buildIndex([
	ind("i1", "ip", "203.0.113.7"),
	ind("i2", "cidr", "198.51.100.0/24"),
	ind("i3", "cidr", "10.0.0.0/8"),
	ind("i4", "domain", "evil.example"),
	ind("i5", "url", "https://bad.example/login"),
	ind("i6", "sha256", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
	ind("i7", "cidr", "2001:db8::/32"),
]);
const ids = (list: IndexedIndicator[]) => list.map((i) => i.id).sort();

describe("lookups", () => {
	it("addresses: exact, and every network that contains them", () => {
		expect(ids(lookupAny(index, "203.0.113.7"))).toEqual(["i1"]);
		expect(ids(lookupAny(index, "198.51.100.200"))).toEqual(["i2"]);
		expect(ids(lookupAny(index, "10.9.8.7"))).toEqual(["i3"]);
		expect(ids(lookupAny(index, "2001:db8:1::5"))).toEqual(["i7"]);
		expect(lookupAny(index, "192.0.2.1")).toEqual([]);
	});

	it("networks: only indicators that contain the whole reported network", () => {
		expect(ids(lookupNetwork(index, "198.51.100.0/24"))).toEqual(["i2"]);
		expect(ids(lookupNetwork(index, "10.1.2.0/24"))).toEqual(["i3"]);
		// An address indicator inside a /24 is not a match for the whole /24.
		expect(lookupNetwork(index, "203.0.113.0/24")).toEqual([]);
	});

	it("domains: the host and its parents, never a lookalike", () => {
		expect(ids(lookupAny(index, "login.cdn.evil.example"))).toEqual(["i4"]);
		expect(lookupAny(index, "notevil.example")).toEqual([]);
		expect(lookupAny(index, "evil.example.com")).toEqual([]);
	});

	it("URLs and hashes", () => {
		expect(ids(lookupAny(index, "https://bad.example/login"))).toEqual(["i5"]);
		expect(ids(lookupAny(index, "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855"))).toEqual(["i6"]);
	});
});

describe("matchObservations", () => {
	it("one hit per indicator and place, counts summed, latest time kept", () => {
		const t1 = new Date("2027-02-15T10:00:00Z");
		const t2 = new Date("2027-02-15T10:05:00Z");
		const hits = matchObservations(index, [
			{ field: "edge_client", value: "198.51.100.1", count: 3, lastAt: t1 },
			{ field: "edge_client", value: "198.51.100.2", count: 4, lastAt: t2 },
			{ field: "edge_network", value: "10.1.2.0/24", count: 1, lastAt: t1 },
			{ field: "egress_domain", value: "api.evil.example", count: 9, lastAt: t1 },
			{ field: "edge_host", value: "shop.mine.example", count: 50, lastAt: t1 },
		]);
		expect(hits.map((h) => [h.indicator.id, h.field, h.count])).toEqual([
			["i2", "edge_client", 7],
			["i3", "edge_network", 1],
			["i4", "egress_domain", 9],
		]);
		expect(hits[0].lastAt).toEqual(t2);
		expect(matchObservations(buildIndex([]), [{ field: "edge_client", value: "1.2.3.4", count: 1, lastAt: t1 }])).toEqual([]);
	});

	it("scales: 50,000 indicators against 5,000 addresses in well under a second", () => {
		const many: IndexedIndicator[] = [];
		for (let i = 0; i < 50_000; i++) many.push(ind(`n${i}`, i % 2 ? "ip" : "cidr", i % 2 ? `11.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` : `12.${(i >> 8) & 255}.${i & 255}.0/24`));
		const big = buildIndex(many);
		const obs = Array.from({ length: 5000 }, (_, i) => ({ field: "edge_client" as const, value: `12.0.${i % 256}.9`, count: 1, lastAt: new Date() }));
		const started = Date.now();
		const hits = matchObservations(big, obs);
		expect(Date.now() - started).toBeLessThan(1000);
		expect(hits.length).toBeGreaterThan(0);
	});
});

describe("Edge reads", () => {
	it("are bounded by time, service and LIMIT, with every value a parameter", () => {
		const q = buildEdgeObservationQueries("otel_traces", new Date("2027-02-15T09:45:00Z"), new Date("2027-02-15T10:00:00Z"), 5000);
		expect(q.clients.sql).toContain("LIMIT {limit:UInt32}");
		expect(q.clients.sql).toContain("ServiceName = {service:String}");
		expect(q.clients.params).toMatchObject({ limit: 5000, service: "shield360-edge" });
		expect(q.hosts.params.limit).toBe(500);
	});

	it("uses the full address when Edge reports one, else the network", () => {
		const end = new Date();
		const obs = edgeObservations([{ ip: "203.0.113.7", network: "203.0.113.0/24", n: "4", last_ms: 1 }, { ip: "", network: "198.51.100.0/24", n: 2 }], [{ host: "evil.example", n: 1 }], end);
		expect(obs.map((o) => [o.field, o.value, o.count])).toEqual([
			["edge_client", "203.0.113.7", 4],
			["edge_network", "198.51.100.0/24", 2],
			["edge_host", "evil.example", 1],
		]);
	});
});
