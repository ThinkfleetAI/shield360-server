/** @jest-environment node */
import { blastRadiusOf, callsWithin2, chooseRoot, groupSignals, type Graph } from "@/lib/problems/group";
import { nodeId, type MapEdge, type MapNode } from "@/lib/apm/shared";
import type { ProblemSignal } from "@/lib/problems/shared";

// SHIELD: problems — grouping, root cause and blast radius on synthetic signal sets.

const T0 = Date.parse("2026-11-09T10:00:00Z");
const min = (n: number) => T0 + n * 60_000;

const svc = (name: string, extra: Partial<MapNode> = {}): MapNode => ({ id: nodeId("service", name), kind: "service", label: name, perSecond: 1, errorRate: 0, p95: 10, requests: 600, ...extra });
const db = (name: string, extra: Partial<MapNode> = {}): MapNode => ({ id: nodeId("database", name), kind: "database", label: name, perSecond: 1, errorRate: 0, p95: 5, requests: 300, ...extra });
const edge = (a: string, b: string, requests = 100, errorRate = 0): MapEdge => ({ source: a, target: b, requests, perSecond: requests / 900, errorRate, p95: 10 });
const S = (n: string) => nodeId("service", n);
const D = (n: string) => nodeId("database", n);

let seq = 0;
const sig = (node: string, at: number, extra: Partial<ProblemSignal> = {}): ProblemSignal => ({
	type: "alert",
	sourceId: `s${++seq}`,
	node,
	severity: "warning",
	title: "t",
	startedAt: at,
	lastAt: at + 60_000,
	...extra,
});

// web -> checkout -> orders -> postgres ; web -> search -> elastic
const shop: Graph = {
	nodes: [svc("web", { agentKey: "k-web" }), svc("checkout", { agentKey: "k-checkout" }), svc("orders"), svc("search"), db("postgresql"), db("elasticsearch")],
	edges: [
		edge(S("web"), S("checkout"), 500, 0.2),
		edge(S("checkout"), S("orders"), 400, 0.3),
		edge(S("orders"), D("postgresql"), 300, 0.4),
		edge(S("web"), S("search"), 200),
		edge(S("search"), D("elasticsearch"), 150),
	],
};

describe("grouping", () => {
	it("groups one fault into one problem with the most upstream node as root", () => {
		const problems = groupSignals(shop, [sig(S("orders"), min(0)), sig(S("checkout"), min(2)), sig(S("web"), min(3))]);
		expect(problems).toHaveLength(1);
		expect(problems[0].root.node).toBe(S("orders"));
		expect(problems[0].root.rule).toBe("deepest_first");
		expect(problems[0].affected).toEqual([S("checkout"), S("orders"), S("web")].sort());
		expect(problems[0].root.alternatives.map((a) => a.reason)).toEqual(["calls_affected", "calls_affected"]);
	});

	it("keeps two independent faults apart", () => {
		const problems = groupSignals(shop, [sig(S("orders"), min(0), { severity: "critical" }), sig(S("search"), min(1))]);
		expect(problems).toHaveLength(2);
		expect(problems.map((p) => p.root.node)).toEqual([S("orders"), S("search")]);
		expect(problems[0].severity).toBe("critical");
	});

	it("does not join two callers of a healthy shared dependency", () => {
		const g: Graph = { nodes: [svc("a"), svc("b"), db("redis")], edges: [edge(S("a"), D("redis")), edge(S("b"), D("redis"))] };
		expect(groupSignals(g, [sig(S("a"), min(0)), sig(S("b"), min(0))])).toHaveLength(2);
	});

	it("follows a cascade from a failing database up through a healthy hop", () => {
		// The database errors (dependency_errors, no start of its own), orders has no signal, checkout and web alert.
		const signals = [
			sig(D("postgresql"), min(-15), { type: "dependency_errors", sourceId: D("postgresql") }),
			sig(S("checkout"), min(5)),
			sig(S("web"), min(6)),
		];
		const problems = groupSignals(shop, signals);
		expect(problems).toHaveLength(1);
		expect(problems[0].root.node).toBe(D("postgresql"));
		expect(problems[0].root.kind).toBe("database");
		const blast = problems[0].blast.nodes.map((n) => [n.node, n.depth, n.affected]);
		expect(blast).toEqual([
			[S("orders"), 1, false],
			[S("checkout"), 2, true],
			[S("web"), 3, true],
		]);
		expect(problems[0].blast.requests).toBe(300);
		expect(problems[0].blast.failedRequests).toBe(120);
	});

	it("does not join nodes whose trouble started too far apart", () => {
		expect(groupSignals(shop, [sig(S("orders"), min(0)), sig(S("checkout"), min(40))])).toHaveLength(2);
	});

	it("opens nothing from dependency errors alone", () => {
		expect(groupSignals(shop, [sig(D("postgresql"), min(0), { type: "dependency_errors" })])).toEqual([]);
	});

	it("places a node the map does not know on its own", () => {
		const problems = groupSignals(shop, [sig(S("billing"), min(0), { type: "uptime" })]);
		expect(problems).toHaveLength(1);
		expect(problems[0].root).toMatchObject({ node: S("billing"), label: "billing", kind: "service", rule: "only_node" });
		expect(problems[0].blast.nodes).toEqual([]);
	});

	it("is deterministic whatever order the signals come in", () => {
		const signals = [sig(S("orders"), min(0)), sig(S("checkout"), min(2)), sig(S("search"), min(1)), sig(S("web"), min(3))];
		const a = groupSignals(shop, signals);
		const b = groupSignals(shop, signals.slice().reverse());
		expect(JSON.stringify(b)).toBe(JSON.stringify(a));
	});
});

describe("root cause", () => {
	it("prefers the earliest start among upstream candidates", () => {
		// checkout calls both orders and payments; both fail, payments first.
		const g: Graph = { nodes: [svc("checkout"), svc("orders"), svc("payments")], edges: [edge(S("checkout"), S("orders")), edge(S("checkout"), S("payments"))] };
		const [p] = groupSignals(g, [sig(S("orders"), min(4)), sig(S("payments"), min(1)), sig(S("checkout"), min(5))]);
		expect(p.root.node).toBe(S("payments"));
		expect(p.root.alternatives.find((a) => a.node === S("orders"))?.reason).toBe("started_later");
	});

	it("breaks a tie on severity, then signal count, then name", () => {
		const g: Graph = { nodes: [svc("checkout"), svc("orders"), svc("payments")], edges: [edge(S("checkout"), S("orders")), edge(S("checkout"), S("payments"))] };
		const bySeverity = groupSignals(g, [sig(S("orders"), min(1)), sig(S("payments"), min(1), { severity: "critical" }), sig(S("checkout"), min(2))]);
		expect(bySeverity[0].root.node).toBe(S("payments"));
		expect(bySeverity[0].root.alternatives.find((a) => a.node === S("orders"))?.reason).toBe("tie_break");
		const byCount = groupSignals(g, [sig(S("orders"), min(1)), sig(S("orders"), min(1)), sig(S("payments"), min(1)), sig(S("checkout"), min(2))]);
		expect(byCount[0].root.node).toBe(S("orders"));
		const byName = groupSignals(g, [sig(S("payments"), min(1)), sig(S("orders"), min(1)), sig(S("checkout"), min(2))]);
		expect(byName[0].root.node).toBe(S("orders"));
	});

	it("falls back to the earliest node when the affected nodes form a loop", () => {
		const g: Graph = { nodes: [svc("a"), svc("b")], edges: [edge(S("a"), S("b")), edge(S("b"), S("a"))] };
		const [p] = groupSignals(g, [sig(S("a"), min(3)), sig(S("b"), min(1))]);
		expect(p.root).toMatchObject({ node: S("b"), rule: "cycle_first" });
	});

	it("chooseRoot and callsWithin2 agree with the graph", () => {
		const callees = new Map([[S("a"), new Set([S("b")])], [S("b"), new Set([S("c")])]]);
		expect(callsWithin2(callees, S("a"), S("c"))).toBe(true);
		expect(callsWithin2(callees, S("c"), S("a"))).toBe(false);
		const state = (id: string, at: number) => ({ id, startedAt: at, lastAt: at, severity: "warning" as const, signals: [] });
		expect(chooseRoot([state(S("a"), 0), state(S("c"), 5)], callees).root.id).toBe(S("c"));
	});
});

describe("blast radius", () => {
	it("uses an entry service's own requests when nothing calls it", () => {
		const nodes = new Map(shop.nodes.map((n) => [n.id, n]));
		const b = blastRadiusOf(S("web"), shop, new Set([S("web")]), nodes);
		expect(b.nodes).toEqual([]);
		expect(b.requests).toBe(600);
	});

	it("bounds the mini map and keeps the root in it", () => {
		const many: Graph = { nodes: [db("pg")], edges: [] };
		for (let i = 0; i < 60; i++) {
			many.nodes.push(svc(`s${String(i).padStart(2, "0")}`));
			many.edges.push(edge(S(`s${String(i).padStart(2, "0")}`), D("pg")));
		}
		const [p] = groupSignals(many, [sig(D("pg"), min(0), { type: "anomaly" })]);
		expect(p.blast.nodes.length).toBeLessThanOrEqual(40);
		expect(p.graph.nodes.length).toBeLessThanOrEqual(40);
		expect(p.graph.nodes.some((n) => n.root && n.id === D("pg"))).toBe(true);
	});
});
