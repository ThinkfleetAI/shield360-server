/**
 * SHIELD: one Live view — "Both" joins inbound and outbound only by a name
 * both sides carry, in the same environment, and lists the rest with why.
 */
import type { LiveAgentNode, LiveEdge as OutEdge, LiveTargetNode, OrganisationTraffic } from "@/lib/platform/traffic/live-shared";
import { DESTINATION_PREFIX, JOIN_MAX_DESTINATIONS, destinationNodeId, filterJoin, joinLive } from "@/lib/security/live/join";
import { SLV_OTHER, ZERO_COUNTS, type LiveEdge, type LiveMapView, type LiveNode } from "@/lib/security/live/shared";

const ENV = "db-1";
const node = (kind: LiveNode["kind"], key: string, over: Partial<LiveNode> = {}): LiveNode => ({ id: `${kind}:${key}`, kind, key, label: key, counts: { ...ZERO_COUNTS, requests: 10 }, threat: "clean", ...over });
const link = (from: string, to: string, over: Partial<LiveEdge> = {}): LiveEdge => ({ id: `${from}>${to}`, from, to, counts: { ...ZERO_COUNTS, requests: 10 }, threat: "clean", perSecond: 0.1, errorRate: 0, blockRate: 0, ...over });
const inbound = (nodes: LiveNode[], edges: LiveEdge[], folded: LiveMapView["folded"] = []): LiveMapView => ({
	generatedAt: "2026-12-01T00:00:00Z",
	windowSeconds: 300,
	nodes,
	edges,
	folded,
	totals: { ...ZERO_COUNTS, clients: 0, apps: 0 },
	callouts: [],
	parts: { edge: "ok", rasp: "ok", agents: "ok" },
	apps: [],
	filters: { group: "network", app: null, actor: null, threatsOnly: false },
	can: { act: false, cases: false, contain: false },
	cachedSeconds: 8,
});
const agent = (id: string, service: string, over: Partial<LiveAgentNode> = {}): LiveAgentNode => ({
	id,
	origin: "agent",
	service,
	environment: "prod",
	collectorId: "",
	agentKey: `k-${id}`,
	os: "",
	userName: "",
	hostName: "",
	sourceId: ENV,
	projectId: "p1",
	projectName: "Prod",
	isCurrentProject: true,
	calls: 5,
	errors: 0,
	cost: 0,
	lastSeenMs: 1,
	...over,
});
const target = (id: string, name: string, over: Partial<LiveTargetNode> = {}): LiveTargetNode => ({ id, kind: "service", target: name, provider: "", calls: 5, errors: 0, cost: 0, lastSeenMs: 1, ...over });
const call = (from: string, to: string, calls = 5, errors = 0): OutEdge => ({ id: `${from}->${to}`, from, to, kind: "service", calls, errors, p50Ms: 0, inputTokens: 0, outputTokens: 0, cost: 0, seconds: 0, via: [], lastSeenMs: 1 });
const outbound = (agents: LiveAgentNode[], targets: LiveTargetNode[], edges: OutEdge[], over: Partial<OrganisationTraffic> = {}): OrganisationTraffic => ({
	generatedAt: "2026-12-01T00:00:00Z",
	window: "5m",
	replay: false,
	includesComputers: true,
	sources: [],
	agents,
	targets,
	edges,
	events: [],
	eventsTruncated: false,
	violations: [],
	fanout: [],
	...over,
});

const edgeNode = node("edge", "edge-1");
const client = node("client", "203.0.113.0/24");
const checkout = node("app", "checkout", { threat: "attack", counts: { ...ZERO_COUNTS, requests: 40, attacks: 2 } });

describe("joinLive", () => {
	it("joins an app that received requests to the service of the same name that called out, as one path", () => {
		const j = joinLive(
			inbound([client, edgeNode, checkout], [link(client.id, edgeNode.id), link(edgeNode.id, checkout.id)]),
			outbound([agent("a1", "checkout")], [target("t1", "api.openai.com")], [call("a1", "t1", 7, 1)], {
				violations: [{ id: "v1", timestampMs: 1, source: "guard", category: "credential", severity: "high", action: "", from: "a1", to: "t1", originName: "checkout", projectName: "Prod", isCurrentProject: true, spanId: "", eventId: "" }],
			}),
			ENV
		);
		expect(j.paths).toHaveLength(1);
		const p = j.paths[0];
		expect(p).toMatchObject({ service: "checkout", inboundNodeId: "app:checkout", inboundKind: "app", sources: ["edge:edge-1"], outboundIds: ["a1"], calls: 5, violations: 1, threat: "attack" });
		expect(p.destinations).toEqual([{ id: "t1", kind: "service", target: "api.openai.com", calls: 7, errors: 1, violations: 1 }]);
		// The graph keeps the inbound map and adds the call out, from the app node itself.
		expect(j.graph.nodes.map((n) => n.id)).toEqual(["client:203.0.113.0/24", "edge:edge-1", "app:checkout", destinationNodeId("t1")]);
		const out = j.graph.edges.find((e) => e.to === destinationNodeId("t1"))!;
		expect(out).toMatchObject({ from: "app:checkout", counts: expect.objectContaining({ requests: 7, errors: 1, flagged: 1 }), threat: "suspicious" });
		expect(out.perSecond).toBeCloseTo(7 / 300);
		expect(j.inboundOnly).toEqual([]);
		expect(j.outboundOnly).toEqual([]);
	});

	it("joins a gateway agent by its name, and one service running as two agents into one path", () => {
		const bot = node("agent", "ag-9", { label: "support-bot" });
		const j = joinLive(inbound([bot], []), outbound([agent("a1", "support-bot"), agent("a2", "support-bot", { environment: "eu" })], [target("t1", "mcp.example.com")], [call("a1", "t1"), call("a2", "t1", 3)]), ENV);
		expect(j.paths).toHaveLength(1);
		expect(j.paths[0]).toMatchObject({ service: "support-bot", inboundNodeId: "agent:ag-9", inboundKind: "agent", outboundIds: ["a1", "a2"], calls: 10 });
		expect(j.paths[0].destinations[0].calls).toBe(8);
	});

	it("never links by a near name: case, spacing inside the name and prefixes do not match", () => {
		const j = joinLive(inbound([node("app", "Checkout"), node("app", "checkout-api")], []), outbound([agent("a1", "checkout"), agent("a2", "checkout api")], [], []), ENV);
		expect(j.paths).toEqual([]);
		expect(j.outboundOnly.map((o) => [o.name, o.reason])).toEqual([
			["checkout", "no_match"],
			["checkout api", "no_match"],
		]);
		expect(j.inboundOnly.map((o) => [o.name, o.reason])).toEqual([
			["Checkout", "no_match"],
			["checkout-api", "no_match"],
		]);
	});

	it("trims surrounding spaces, and nothing more", () => {
		const j = joinLive(inbound([node("app", "checkout")], []), outbound([agent("a1", " checkout ")], [], []), ENV);
		expect(j.paths.map((p) => p.service)).toEqual(["checkout"]);
	});

	it("leaves computers, other environments, ambiguous names and unknown apps unlinked, with the reason", () => {
		const j = joinLive(
			inbound(
				[node("app", "search"), node("agent", "ag-1", { label: "search" }), node("app", "/login", { unidentified: true }), node("app", SLV_OTHER, { members: 3 })],
				[]
			),
			outbound(
				[agent("c1", "laptop-7", { origin: "computer", os: "darwin" }), agent("a1", "search"), agent("a2", "billing", { sourceId: "db-other" }), agent("a3", "ledger")],
				[],
				[]
			),
			ENV
		);
		expect(j.paths).toEqual([]);
		const why = Object.fromEntries(j.outboundOnly.map((o) => [o.name, o.reason]));
		expect(why).toEqual({ "laptop-7": "computer", search: "ambiguous", billing: "other_environment", ledger: "no_match" });
		expect(j.inboundOnly).toEqual(
			expect.arrayContaining([
				{ nodeId: "app:/login", kind: "app", name: "/login", reason: "unidentified" },
				{ nodeId: "app:search", kind: "app", name: "search", reason: "ambiguous" },
				{ nodeId: "agent:ag-1", kind: "agent", name: "search", reason: "ambiguous" },
			])
		);
	});

	it("says a service may be inside an inbound 'others' group rather than that it has no match", () => {
		const j = joinLive(inbound([node("app", "a"), node("app", SLV_OTHER, { members: 9 })], [], ["app"]), outbound([agent("a1", "z")], [], []), ENV);
		expect(j.outboundOnly[0].reason).toBe("folded");
	});

	it("links nothing when the environment the inbound map read is unknown", () => {
		const j = joinLive(inbound([node("app", "checkout")], []), outbound([agent("a1", "checkout")], [], []), null);
		expect(j.paths).toEqual([]);
		expect(j.outboundOnly[0].reason).toBe("other_environment");
	});

	it("draws at most the busiest destinations and folds the rest into one node", () => {
		const targets = Array.from({ length: JOIN_MAX_DESTINATIONS + 3 }, (_, i) => target(`t${i}`, `host-${i}.example`));
		const edges = targets.map((t, i) => call("a1", t.id, 100 - i));
		const j = joinLive(inbound([node("app", "checkout")], []), outbound([agent("a1", "checkout")], targets, edges), ENV);
		const drawn = j.graph.nodes.filter((n) => n.id.startsWith(DESTINATION_PREFIX));
		expect(drawn).toHaveLength(JOIN_MAX_DESTINATIONS);
		const other = drawn.find((n) => n.members !== undefined)!;
		expect(other.members).toBe(4);
		expect(j.paths[0].destinations).toHaveLength(JOIN_MAX_DESTINATIONS + 3);
	});

	it("joins nothing when either side is empty", () => {
		expect(joinLive(inbound([], []), outbound([], [], []), ENV)).toMatchObject({ paths: [], inboundOnly: [], outboundOnly: [], graph: { nodes: [], edges: [] } });
	});
});

describe("filterJoin", () => {
	const quiet = node("app", "quiet");
	const j = joinLive(
		inbound([client, edgeNode, checkout, quiet], [link(client.id, edgeNode.id), link(edgeNode.id, checkout.id), link(edgeNode.id, quiet.id)]),
		outbound([agent("a1", "checkout"), agent("a2", "quiet"), agent("c1", "laptop", { origin: "computer" })], [target("t1", "api.openai.com"), target("t2", "db.internal")], [call("a1", "t1"), call("a2", "t2")]),
		ENV
	);

	it("keeps only paths with a threat on either side", () => {
		const f = filterJoin(j, { threatsOnly: true, service: null });
		expect(f.paths.map((p) => p.service)).toEqual(["checkout"]);
		expect(f.graph.nodes.map((n) => n.id)).toEqual(["client:203.0.113.0/24", "edge:edge-1", "app:checkout", destinationNodeId("t1")]);
		// A computer with no failing calls is not a threat.
		expect(f.outboundOnly).toEqual([]);
	});

	it("keeps one service and its two sides", () => {
		const f = filterJoin(j, { threatsOnly: false, service: "quiet" });
		expect(f.paths.map((p) => p.service)).toEqual(["quiet"]);
		expect(f.graph.nodes.map((n) => n.id)).toContain(destinationNodeId("t2"));
		expect(f.graph.nodes.map((n) => n.id)).not.toContain("app:checkout");
		expect(f.outboundOnly).toEqual([]);
	});

	it("changes nothing without filters", () => {
		expect(filterJoin(j, { threatsOnly: false, service: null })).toBe(j);
	});
});
