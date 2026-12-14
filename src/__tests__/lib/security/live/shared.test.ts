/**
 * @jest-environment node
 *
 * SHIELD: live security views — the pure parts: the threat of a set of
 * counts, the map built from the raw aggregate (filters, what a viewer may
 * see, folding into "others", caps), the plain-sentence callouts, the stable
 * layout, story parsing, and the stream and actor answers (masking).
 */

import { composeActor, composeStream, edgeRequestThreat, parseActorParams } from "@/lib/security/live/compose";
import {
	composeLiveMap,
	foldNodes,
	layoutLive,
	NO_LIVE_ACCESS,
	parseMapFilters,
	parseSince,
	parseStoryParams,
	routeKey,
	SLV_LIMITS,
	SLV_EXPANDED_CAP,
	SLV_NODE_CAPS,
	SLV_OTHER,
	stableOrder,
	storyBuckets,
	peakOf,
	threatOf,
	ZERO_COUNTS,
	type LiveAccess,
	type LiveMapRaw,
	type EdgeAggRow,
} from "@/lib/security/live/shared";

const ALL: LiveAccess = { agents: true, contain: true, act: true, cases: true, clientIps: true };
const AT = "2026-11-19T12:00:00.000Z";
const edgeRow = (over: Partial<EdgeAggRow> & { c?: Partial<typeof ZERO_COUNTS> } = {}): EdgeAggRow => ({
	network: "203.0.113.0/24",
	country: "NL",
	kind: "browser",
	instance: "edge-1",
	app: "payments-api",
	route: "/pay",
	...over,
	counts: { ...ZERO_COUNTS, requests: 100, ...(over.c ?? {}) },
});
const raw = (over: Partial<LiveMapRaw> = {}): LiveMapRaw => ({
	at: AT,
	windowMs: 300_000,
	edge: [edgeRow()],
	rasp: [{ app: "payments-api", route: "/pay", attack: "sql_injection", dest: "", blocked: 312, monitored: 0 }],
	agents: [{ agentId: "ag_1", agentName: "billing-bot", tool: "crm.delete", calls: 10, denied: 4, failed: 0, waiting: 0 }],
	active: [],
	killed: [],
	setup: { edge: true, rasp: true, gateway: true },
	...over,
});
const filters = { group: "network" as const, app: null, actor: null, threatsOnly: false };

describe("threats", () => {
	it("ranks an attack that got through over a block over anything flagged", () => {
		expect(threatOf({ ...ZERO_COUNTS, requests: 5 })).toBe("clean");
		expect(threatOf({ ...ZERO_COUNTS, flagged: 1 })).toBe("suspicious");
		expect(threatOf({ ...ZERO_COUNTS }, true)).toBe("suspicious");
		expect(threatOf({ ...ZERO_COUNTS, blocked: 2, flagged: 2 })).toBe("blocked");
		expect(threatOf({ ...ZERO_COUNTS, blocked: 2, attacks: 1 })).toBe("attack");
		expect(edgeRequestThreat(["waf.matched"], false)).toBe("attack");
		expect(edgeRequestThreat(["waf.blocked"], true)).toBe("blocked");
		expect(edgeRequestThreat(["ratelimit.exceeded"], false)).toBe("suspicious");
		expect(edgeRequestThreat([], false, "scanner")).toBe("suspicious");
	});
});

describe("composeLiveMap", () => {
	it("draws who to Edge to app to route, RASP sinks, and agents through the gateway", () => {
		const view = composeLiveMap({ raw: raw(), filters, access: ALL, cachedSeconds: 8 });
		const ids = view.nodes.map((n) => n.id).sort();
		expect(ids).toEqual(
			["agent:ag_1", "app:payments-api", "client:203.0.113.0/24", "edge:edge-1", "gateway:gateway", `route:${routeKey("payments-api", "/pay")}`, "sink:database", "tool:crm.delete"].sort()
		);
		const sink = view.nodes.find((n) => n.id === "sink:database")!;
		expect(sink.threat).toBe("blocked");
		expect(view.edges.find((e) => e.from === "client:203.0.113.0/24")!.perSecond).toBeCloseTo(100 / 300);
		expect(view.nodes.find((n) => n.id === "client:203.0.113.0/24")!.act).toEqual({ blockTarget: "203.0.113.0/24", blockedUntil: undefined });
		expect(view.nodes.find((n) => n.id === "agent:ag_1")!.act).toEqual({ agentId: "ag_1", contained: false });
		expect(view.parts).toEqual({ edge: "ok", rasp: "ok", agents: "ok" });
	});

	it("leaves agents out, with no names, for a role that may not see them", () => {
		const view = composeLiveMap({ raw: raw(), filters, access: { ...ALL, agents: false }, cachedSeconds: 8 });
		expect(view.nodes.some((n) => n.kind === "agent" || n.kind === "tool")).toBe(false);
		expect(JSON.stringify(view)).not.toContain("billing-bot");
		expect(view.parts.agents).toBe("denied");
		expect(view.callouts.some((c) => c.kind === "agent_denied")).toBe(false);
	});

	it("never carries a full client address", () => {
		const view = composeLiveMap({ raw: raw(), filters, access: NO_LIVE_ACCESS, cachedSeconds: 8 });
		expect(JSON.stringify(view)).not.toMatch(/203\.0\.113\.\d{1,3}(?!\.\d|\/)/);
		expect(view.can).toEqual({ act: false, cases: false, contain: false });
	});

	it("narrows to one app, one actor, or only threats", () => {
		const r = raw({ edge: [edgeRow(), edgeRow({ app: "shop", route: "/cart", network: "198.51.100.0/24" })] });
		const byApp = composeLiveMap({ raw: r, filters: { ...filters, app: "shop" }, access: ALL, cachedSeconds: 8 });
		expect(byApp.nodes.some((n) => n.id === "app:payments-api")).toBe(false);
		expect(byApp.nodes.some((n) => n.kind === "agent")).toBe(false);
		expect(byApp.apps).toEqual(["payments-api", "shop"]);
		const byActor = composeLiveMap({ raw: r, filters: { ...filters, actor: "198.51.100.0/24" }, access: ALL, cachedSeconds: 8 });
		expect(byActor.nodes.filter((n) => n.kind === "client").map((n) => n.key)).toEqual(["198.51.100.0/24"]);
		expect(byActor.nodes.some((n) => n.kind === "sink")).toBe(false);
		const byAgent = composeLiveMap({ raw: r, filters: { ...filters, actor: "agent:ag_1" }, access: ALL, cachedSeconds: 8 });
		expect(byAgent.nodes.every((n) => ["agent", "gateway", "tool"].includes(n.kind))).toBe(true);
		const threats = composeLiveMap({ raw: r, filters: { ...filters, threatsOnly: true }, access: ALL, cachedSeconds: 8 });
		expect(threats.edges.every((e) => e.threat !== "clean")).toBe(true);
		expect(threats.nodes.some((n) => n.id === "client:198.51.100.0/24")).toBe(false);
	});

	it("groups clients by country or client type, and offers a block only for a network", () => {
		const view = composeLiveMap({ raw: raw(), filters: { ...filters, group: "country" }, access: ALL, cachedSeconds: 8 });
		const client = view.nodes.find((n) => n.kind === "client")!;
		expect(client.key).toBe("NL");
		expect(client.act).toBeUndefined();
	});

	it("folds many clients into one 'others' node and never draws more than the caps", () => {
		const many = Array.from({ length: 80 }, (_, i) => edgeRow({ network: `10.0.${i}.0/24`, route: `/r${i}`, c: { requests: 100 - i } }));
		const view = composeLiveMap({ raw: raw({ edge: many }), filters, access: ALL, cachedSeconds: 8 });
		const clients = view.nodes.filter((n) => n.kind === "client");
		expect(clients).toHaveLength(SLV_NODE_CAPS.client);
		const other = clients.find((n) => n.key === "__other__")!;
		expect(other.members).toBe(80 - (SLV_NODE_CAPS.client - 1));
		expect(view.nodes.length).toBeLessThanOrEqual(SLV_LIMITS.nodes);
		expect(view.folded).toEqual(expect.arrayContaining(["client", "route"]));
		// Every edge joins two drawn nodes.
		const ids = new Set(view.nodes.map((n) => n.id));
		for (const e of view.edges) expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
	});

	it("says what matters in plain sentences, worst first", () => {
		const r = raw({ rasp: [{ app: "payments-api", route: "/pay", attack: "sql_injection", dest: "", blocked: 312, monitored: 7 }] });
		const view = composeLiveMap({ raw: r, filters, access: ALL, cachedSeconds: 8 });
		expect(view.callouts[0]).toEqual(expect.objectContaining({ kind: "rasp_through", count: 7, subject: "payments-api", attack: "sql_injection" }));
		expect(view.callouts.map((c) => c.kind)).toContain("rasp_blocked");
		expect(view.callouts.length).toBeLessThanOrEqual(4);
	});

	it("says a source failed, is hidden or is not installed, rather than showing a zero", () => {
		const view = composeLiveMap({ raw: raw({ edge: null, rasp: [], setup: { edge: true, rasp: false, gateway: true } }), filters, access: ALL, cachedSeconds: 8 });
		expect(view.parts.edge).toBe("failed");
		expect(view.parts.rasp).toBe("not_installed");
	});

	it("draws outbound destinations RASP reported", () => {
		const view = composeLiveMap({ raw: raw({ rasp: [{ app: "a", route: "", attack: "outbound", dest: "evil.example", blocked: 0, monitored: 2 }] }), filters, access: ALL, cachedSeconds: 8 });
		expect(view.nodes.find((n) => n.id === "outbound:evil.example")!.threat).toBe("attack");
		expect(view.edges.some((e) => e.from === "app:a" && e.to === "outbound:evil.example")).toBe(true);
	});
});

describe("folding and layout", () => {
	it("keeps rows stable between updates and 'others' last", () => {
		expect(stableOrder(["client:b", "client:a"], ["client:a", "client:b", "client:c"])).toEqual(["client:b", "client:a", "client:c"]);
		expect(stableOrder([], ["client:__other__", "client:z", "client:a"])).toEqual(["client:a", "client:z", "client:__other__"]);
		expect(stableOrder(["client:x", "client:y"], ["client:y"])).toEqual(["client:y"]);
	});

	it("lays columns out left to right, keeping the previous order", () => {
		const view = composeLiveMap({ raw: raw(), filters, access: ALL, cachedSeconds: 8 });
		const first = layoutLive(view.nodes, {}, { width: 1000, rowHeight: 50, nodeWidth: 150, pad: 10 });
		const second = layoutLive(view.nodes, first.columns, { width: 1000, rowHeight: 50, nodeWidth: 150, pad: 10 });
		expect(second.columns).toEqual(first.columns);
		expect(first.positions.get("client:203.0.113.0/24")!.x).toBeLessThan(first.positions.get("edge:edge-1")!.x);
		expect(first.positions.get("app:payments-api")!.x).toBeLessThan(first.positions.get("sink:database")!.x);
		// Clients sit above agents in the first column.
		expect(first.columns[0]).toEqual(["client:203.0.113.0/24", "agent:ag_1"]);
	});

	it("re-points edges to 'others' and merges them", () => {
		const nodes = Array.from({ length: 4 }, (_, i) => ({ id: `client:${i}`, kind: "client" as const, key: String(i), label: String(i), counts: { ...ZERO_COUNTS, requests: 10 - i }, threat: "clean" as const }));
		const app = { id: "app:a", kind: "app" as const, key: "a", label: "a", counts: { ...ZERO_COUNTS }, threat: "clean" as const };
		const edges = nodes.map((n) => ({ id: `${n.id}>app:a`, from: n.id, to: "app:a", counts: { ...ZERO_COUNTS, requests: 1 }, threat: "clean" as const, perSecond: 0, errorRate: 0, blockRate: 0 }));
		const out = foldNodes([...nodes, app], edges, { ...SLV_NODE_CAPS, client: 2 });
		expect(out.nodes.map((n) => n.id)).toEqual(["client:0", "client:__other__", "app:a"]);
		expect(out.edges.find((e) => e.from === "client:__other__")!.counts.requests).toBe(3);
	});
});

// SHIELD: expand others — a clicked "others" node opens its kind up to SLV_EXPANDED_CAP nodes.
describe("expanding others", () => {
	it("draws every client up to the expanded cap, the rest still folded", () => {
		const many = Array.from({ length: 50 }, (_, i) => edgeRow({ network: `203.0.${i}.0/24`, c: { requests: 100 - i } }));
		const view = composeLiveMap({ raw: raw({ edge: many }), filters: { ...filters, expand: ["client"] }, access: ALL, cachedSeconds: 8 });
		const clients = view.nodes.filter((n) => n.kind === "client");
		expect(clients).toHaveLength(SLV_EXPANDED_CAP);
		expect(clients.find((n) => n.key === SLV_OTHER)?.members).toBe(50 - SLV_EXPANDED_CAP + 1);
		const small = composeLiveMap({ raw: raw({ edge: many.slice(0, 20) }), filters: { ...filters, expand: ["client"] }, access: ALL, cachedSeconds: 8 });
		expect(small.nodes.filter((n) => n.kind === "client" && n.key === SLV_OTHER)).toHaveLength(0);
		expect(small.nodes.filter((n) => n.kind === "client")).toHaveLength(20);
	});

	it("reads ?expand= as known kinds only", () => {
		expect(parseMapFilters(new URLSearchParams("expand=client,route,client"))).toEqual({ ok: true, filters: { group: "network", app: null, actor: null, threatsOnly: false, expand: ["client", "route"] } });
		expect(parseMapFilters(new URLSearchParams("expand=client,nope"))).toEqual({ ok: false, field: "expand" });
	});
});

describe("parsing", () => {
	it("validates the map's filters", () => {
		expect(parseMapFilters(new URLSearchParams("group=country&app=shop&threats=1"))).toEqual({ ok: true, filters: { group: "country", app: "shop", actor: null, threatsOnly: true } });
		expect(parseMapFilters(new URLSearchParams("group=asn"))).toEqual({ ok: false, field: "group" });
		expect(parseMapFilters(new URLSearchParams("threats=yes"))).toEqual({ ok: false, field: "threats" });
		expect(parseMapFilters(new URLSearchParams("app=a'b"))).toEqual({ ok: false, field: "app" });
	});

	it("turns a node or an edge into its sources' filters, and refuses an 'others' node", () => {
		const route = parseStoryParams(new URLSearchParams({ node: `route:${routeKey("shop", "/cart")}` }));
		expect(route).toEqual({ ok: true, ids: [`route:${routeKey("shop", "/cart")}`], filter: { edge: { app: "shop", route: "/cart" }, rasp: { app: "shop", route: "/cart" }, agents: null } });
		const edge = parseStoryParams(new URLSearchParams({ node: "client:203.0.113.0/24", to: "edge:edge-1" }));
		expect(edge.ok && edge.filter).toEqual({ edge: { network: "203.0.113.0/24", instance: "edge-1" }, rasp: null, agents: null });
		const agent = parseStoryParams(new URLSearchParams({ node: "agent:ag_1" }));
		expect(agent.ok && agent.filter).toEqual({ edge: null, rasp: null, agents: { agentId: "ag_1" } });
		expect(parseStoryParams(new URLSearchParams({ node: "client:__other__" }))).toEqual({ ok: false, field: "node" });
		expect(parseStoryParams(new URLSearchParams({ node: "nonsense" }))).toEqual({ ok: false, field: "node" });
		expect(parseStoryParams(new URLSearchParams({ node: "app:a'b" }))).toEqual({ ok: false, field: "node" });
		expect(parseStoryParams(new URLSearchParams())).toEqual({ ok: false, field: "node" });
	});

	it("validates the actor", () => {
		expect(parseActorParams(new URLSearchParams("kind=network&value=203.0.113.0/24"))).toEqual({ ok: true, kind: "network", value: "203.0.113.0/24" });
		expect(parseActorParams(new URLSearchParams("kind=ip&value=203.0.113.7"))).toEqual({ ok: true, kind: "ip", value: "203.0.113.7" });
		expect(parseActorParams(new URLSearchParams("kind=network&value=203.0.113.7"))).toEqual({ ok: false, field: "value" });
		expect(parseActorParams(new URLSearchParams("kind=agent&value=a b"))).toEqual({ ok: false, field: "value" });
		expect(parseActorParams(new URLSearchParams("kind=host&value=x"))).toEqual({ ok: false, field: "kind" });
	});

	it("bounds `since` to the stream's window", () => {
		const now = Date.parse(AT);
		expect(parseSince(null, now)).toBeNull();
		expect(parseSince("nope", now)).toBe("invalid");
		expect((parseSince("2020-01-01T00:00:00Z", now) as Date).getTime()).toBe(now - 300_000);
	});
});

describe("story", () => {
	it("zero-fills 15 minute buckets and names the busiest minute against the rest", () => {
		const end = Date.parse(AT);
		const b = storyBuckets([{ at: "2026-11-19T11:58:10.000Z", key: "requests", value: 40 }, { at: "2026-11-19T11:50:00.000Z", key: "requests", value: 10 }], end);
		expect(b).toHaveLength(15);
		const peak = peakOf(b)!;
		expect(peak.value).toBe(40);
		expect(peak.ratio).toBeCloseTo(40 / (10 / 14));
		expect(peakOf(storyBuckets([], end))).toBeNull();
	});
});

describe("stream and actor answers", () => {
	const streamRaw = {
		at: AT,
		edge: [{ time: "2026-11-19 11:59:00.000", trace_id: "t1", network: "203.0.113.0/24", ip: "203.0.113.7", kind: "scanner", app: "shop", route: "/x", answered: "false", findings: ["waf.matched"] }],
		rasp: [{ event_id: "e1", occurred: "2026-11-19 11:59:30.000", app: "shop", route: "/x", attack: "sql_injection", decision: "monitored", count: 3, trace_id: "t1" }],
		agents: [{ id: "g1", createdAt: "2026-11-19T11:58:00.000Z", agentId: "ag_1", agentName: "billing-bot", tool: "crm.delete", status: "denied", reasonCodes: ["authz:no_grant"] }],
		rules: [{ id: "r1", createdAt: "2026-11-19T11:57:00.000Z", targetKind: "client_ip", target: "203.0.113.7", outcome: "blocked", ruleName: "Burst" }],
	};

	it("masks client addresses for viewers who may not block them, and hides agents from those who may not see them", () => {
		const view = composeStream(streamRaw, NO_LIVE_ACCESS, null, 5);
		const text = JSON.stringify(view);
		expect(text).not.toContain("203.0.113.7");
		expect(text).not.toContain("billing-bot");
		expect(view.parts.agents).toBe("denied");
		expect(view.events.map((e) => e.layer)).toEqual(["rasp", "edge", "rules"]);
		const full = composeStream(streamRaw, ALL, null, 5);
		expect(full.events.find((e) => e.layer === "edge")!.actor).toBe("203.0.113.7");
		expect(full.events.find((e) => e.layer === "agents")!.actorKey).toBe("agent:ag_1");
	});

	it("returns only what is newer than `since`", () => {
		const view = composeStream(streamRaw, ALL, new Date("2026-11-19T11:58:30.000Z"), 5);
		expect(view.events.map((e) => e.id)).toEqual(["rasp:e1", "edge:t1:2026-11-19T11:59:00.000Z"]);
	});

	it("tells an actor's story: what it touched, what got through, and what to do next", () => {
		const view = composeActor(
			{
				at: AT,
				kind: "ip",
				value: "203.0.113.7",
				edge: [{ time: "2026-11-19 11:59:00.000", trace_id: "t1", instance: "edge-1", app: "shop", route: "/x", method: "POST", status: 200, answered: "false", findings: ["waf.matched"], attacks: ["sqli"], kind: "scanner", country: "NL", network: "203.0.113.0/24" }],
				rasp: [{ event_id: "e1", occurred: "2026-11-19 11:59:01.000", app: "shop", route: "/x", attack: "sql_injection", rule: "sqli.userinput", decision: "monitored", count: 1, trace_id: "t1" }],
				rules: [],
				agent: undefined,
			},
			{ ...ALL, clientIps: false },
			15
		);
		expect(view.actor).toBe("203.0.113.0/24");
		expect(JSON.stringify(view)).not.toContain("203.0.113.7");
		expect(view.summary).toEqual(expect.objectContaining({ requests: 1, through: 1, findings: 1, findingsBlocked: 0, apps: ["shop"] }));
		expect(view.next.map((n) => n.id)).toEqual(["block", "rasp_block", "case"]);
		expect(view.act.blockTarget).toBe("203.0.113.0/24");
		expect(view.graph.nodes.map((n) => n.kind)).toEqual(expect.arrayContaining(["client", "edge", "app", "route", "sink"]));
	});
});
