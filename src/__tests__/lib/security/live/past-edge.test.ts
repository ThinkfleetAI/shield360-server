/**
 * @jest-environment node
 *
 * SHIELD: live connection map past Edge — which app an Edge request reached
 * (a configured app, the rules engine's route -> app record, or the route's
 * name marked "app not identified"), the graph past Edge (app -> route ->
 * what the attack reached), "only threats" keeping the downstream path of a
 * suspicious client, the footer counts, and the node detail panel's answer
 * (every node kind, masking). All data is mocked: no ClickHouse, no database.
 */

import { composeDetail, requestDecision, type DetailRaw } from "@/lib/security/live/detail";
import { composeLiveMap, resolveEdgeApp, routeAppsOf, routeKey, ZERO_COUNTS, NO_LIVE_ACCESS, type EdgeAggRow, type LiveAccess, type LiveMapRaw } from "@/lib/security/live/shared";

const ALL: LiveAccess = { agents: true, contain: true, act: true, cases: true, clientIps: true };
const AT = "2026-11-20T12:00:00.000Z";
const filters = { group: "network" as const, app: null, actor: null, threatsOnly: false };
const edgeRow = (over: Partial<EdgeAggRow> & { c?: Partial<typeof ZERO_COUNTS> } = {}): EdgeAggRow => ({
	network: "203.0.113.0/24",
	country: "NL",
	kind: "browser",
	instance: "edge-prod",
	app: "base316",
	route: "base316-api",
	...over,
	counts: { ...ZERO_COUNTS, requests: 10, ...(over.c ?? {}) },
});
const raw = (over: Partial<LiveMapRaw> = {}): LiveMapRaw => ({
	at: AT,
	windowMs: 300_000,
	edge: [edgeRow()],
	rasp: [],
	agents: [],
	active: [],
	killed: [],
	setup: { edge: true, rasp: true, gateway: false },
	appRoutes: {},
	...over,
});

describe("which app an Edge request reached", () => {
	const known = routeAppsOf({ shop: ["shop-web", "shop-api"], billing: ["billing-api"] });

	it("1. takes the app configured on the Edge route", () => {
		expect(resolveEdgeApp({ app: "base316", route: "base316-api" }, known)).toEqual({ app: "base316", unidentified: false });
	});

	it("2. else the app the rules engine knows the route serves (Edge named the app after the route)", () => {
		expect(resolveEdgeApp({ app: "shop-api", route: "shop-api" }, known)).toEqual({ app: "shop", unidentified: false });
		expect(resolveEdgeApp({ app: "", route: "billing-api" }, known)).toEqual({ app: "billing", unidentified: false });
	});

	it("3. else the app whose own server spans share Edge's traces on the route", () => {
		expect(resolveEdgeApp({ app: "orders-api", route: "orders-api" }, known, { "orders-api": "orders" })).toEqual({ app: "orders", unidentified: false });
		// The rules engine's record wins over what the spans say.
		expect(resolveEdgeApp({ app: "shop-api", route: "shop-api" }, known, { "shop-api": "other" })).toEqual({ app: "shop", unidentified: false });
		expect(resolveEdgeApp({ app: "toString", route: "toString" }, known, {})).toEqual({ app: "toString", unidentified: true });
	});

	it("4. else the route's name, marked app not identified", () => {
		expect(resolveEdgeApp({ app: "legacy", route: "legacy" }, known)).toEqual({ app: "legacy", unidentified: true });
		expect(resolveEdgeApp({ app: "", route: "" }, known)).toEqual({ app: "", unidentified: false });
	});

	it("drops a route two apps claim rather than guess", () => {
		const both = routeAppsOf({ a: ["shared"], b: ["shared", "b-only"] });
		expect(both.has("shared")).toBe(false);
		expect(both.get("b-only")).toBe("b");
	});

	it("puts the resolved app on the map, flagged when unidentified", () => {
		const view = composeLiveMap({
			raw: raw({ edge: [edgeRow({ app: "shop-api", route: "shop-api" }), edgeRow({ app: "legacy", route: "legacy", network: "198.51.100.0/24" })], appRoutes: { shop: ["shop-api"] } }),
			filters,
			access: ALL,
			cachedSeconds: 8,
		});
		const shop = view.nodes.find((n) => n.id === "app:shop")!;
		expect(shop.unidentified).toBeUndefined();
		expect(view.nodes.find((n) => n.id === "app:legacy")!.unidentified).toBe(true);
		expect(view.nodes.some((n) => n.id === `route:${routeKey("shop", "shop-api")}`)).toBe(true);
		expect(view.apps).toEqual(["legacy", "shop"]);
	});
});

describe("the graph past Edge", () => {
	const scanner = edgeRow({ network: "16.216.88.0/24", kind: "scanner", c: { requests: 6 } });
	const clean = edgeRow({ network: "192.0.2.0/24", app: "ispector", route: "ispector-api", c: { requests: 40 } });
	const attack = edgeRow({ network: "100.64.0.0/24", app: "demo", route: "demo-api", c: { requests: 3, attacks: 2, flagged: 2 } });
	const r = raw({
		edge: [scanner, clean, attack],
		rasp: [{ app: "demo", route: "demo-api", attack: "sql_injection", dest: "", blocked: 0, monitored: 2 }],
	});

	it("draws client -> Edge -> app -> route -> what the attack reached, colored the whole way", () => {
		const view = composeLiveMap({ raw: r, filters, access: ALL, cachedSeconds: 8 });
		const path = ["client:100.64.0.0/24>edge:edge-prod", "edge:edge-prod>app:demo", `app:demo>route:${routeKey("demo", "demo-api")}`, `route:${routeKey("demo", "demo-api")}>sink:database`];
		for (const id of path) expect(view.edges.find((e) => e.id === id)?.threat).toBe("attack");
	});

	it("only threats keeps a suspicious client's path past Edge: its app and route stay", () => {
		const view = composeLiveMap({ raw: r, filters: { ...filters, threatsOnly: true }, access: ALL, cachedSeconds: 8 });
		const ids = new Set(view.nodes.map((n) => n.id));
		expect(ids.has("client:16.216.88.0/24")).toBe(true);
		expect(ids.has("edge:edge-prod")).toBe(true);
		expect(ids.has("app:base316")).toBe(true);
		expect(ids.has(`route:${routeKey("base316", "base316-api")}`)).toBe(true);
		expect(view.edges.find((e) => e.id === "edge:edge-prod>app:base316")?.threat).toBe("suspicious");
		// The attack's path stays down to the database.
		expect(ids.has("app:demo") && ids.has("sink:database")).toBe(true);
		// Clean traffic goes.
		expect(ids.has("client:192.0.2.0/24")).toBe(false);
		expect(ids.has("app:ispector")).toBe(false);
		expect(view.totals.apps).toBe(2);
		expect(view.totals.clients).toBe(2);
	});

	it("counts apps on the footer (never 0 when apps are on the map)", () => {
		const view = composeLiveMap({ raw: r, filters, access: NO_LIVE_ACCESS, cachedSeconds: 8 });
		expect(view.totals.apps).toBe(3);
		expect(view.totals.clients).toBe(3);
		expect(view.totals.requests).toBe(49);
	});
});

describe("the node detail panel", () => {
	const facets = [
		{ facet: "all", value: "", requests: 6, blocked: 2, attacks: 1, errors: 0, flagged: 5 },
		{ facet: "path", value: "/wp-admin", requests: 4, blocked: 2, attacks: 0, errors: 0 },
		{ facet: "path", value: "/.env", requests: 2, blocked: 0, attacks: 1, errors: 0 },
		{ facet: "route", value: "base316-api\u0001base316", requests: 6, blocked: 2, attacks: 1, errors: 1, p95_ms: 41.5 },
		{ facet: "method", value: "GET", requests: 6 },
		{ facet: "status", value: "403", requests: 2 },
		{ facet: "kind", value: "tool", requests: 6 },
		{ facet: "asorg", value: "Example Hosting", requests: 6 },
		{ facet: "rule", value: "waf.matched", requests: 3 },
		{ facet: "rule", value: "deception.hit", requests: 1 },
		{ facet: "rule", value: "challenge.issued", requests: 1 },
		{ facet: "attack", value: "lfi", requests: 3 },
		{ facet: "wafrule", value: "930120", requests: 3 },
		{ facet: "mode", value: "base316-api\u0001block", requests: 6 },
	];
	const recent = [
		{ time: "2026-11-20 11:59:00.000", trace_id: "t1", span_id: "s1", method: "GET", path: "/wp-admin", status: 403, answered: "true", findings: ["waf.blocked"], attacks: ["lfi"], waf_rules: ["930120"], route: "base316-api", app: "base316", network: "16.216.88.0/24", ip: "16.216.88.7", kind: "tool", country: "US" },
		{ time: "2026-11-20 11:58:00.000", trace_id: "t2", span_id: "s2", method: "GET", path: "/", status: 200, answered: "false", findings: [], attacks: [], waf_rules: [], route: "base316-api", app: "base316", network: "16.216.88.0/24", ip: "16.216.88.8", kind: "tool", country: "US" },
	];
	const client: DetailRaw = { at: AT, edgeFacets: facets, edgeRecent: recent, rasp: [{ attack: "path_traversal", route: "base316-api", app: "base316", decision: "monitored", dest: "", count: 1 }], raspByTrace: true };

	it("client: says why, as chips, with the traffic breakdown and recent requests", () => {
		const d = composeDetail(client, ALL, 15);
		expect(d.edge!.totals).toEqual({ requests: 6, blocked: 2, attacks: 1, errors: 0, challenged: 1, flagged: 5 });
		expect(d.edge!.paths.map((p) => p.value)).toEqual(["/wp-admin", "/.env"]);
		expect(d.edge!.routes[0]).toEqual(expect.objectContaining({ route: "base316-api", app: "base316", errors: 1, p95Ms: 41.5 }));
		expect(d.edge!.modes).toEqual([{ route: "base316-api", mode: "block" }]);
		const kinds = d.reasons.map((r) => `${r.kind}:${r.key}`);
		expect(kinds).toEqual(expect.arrayContaining(["waf:waf.matched", "waf:attack:lfi", "decoy:deception.hit", "client_kind:tool"]));
		expect(kinds[0].startsWith("waf:")).toBe(true);
		expect(d.edge!.recent[0]).toEqual(expect.objectContaining({ decision: "blocked", threat: "blocked", client: "16.216.88.7", path: "/wp-admin", spanId: "s1" }));
		expect(d.edge!.recent[1].decision).toBe("allowed");
		expect(d.rasp).toEqual(expect.objectContaining({ byTrace: true, total: 1, monitored: 1 }));
		// An Edge that records neither user agents nor sizes is asked to upgrade; nothing says "not recorded" otherwise.
		expect(d.notes).toEqual(["edge_upgrade"]);
		expect(d.edge!.sizes).toBeNull();
		expect(d.app).toBeNull();
		expect(d.firewall).toBeNull();
	});

	it("shows user agents, sizes, the request id and the app's own span for each request", () => {
		const withCorrelation: DetailRaw = {
			...client,
			edgeFacets: [
				...facets.map((f) => (f.facet === "all" ? { ...f, sized: 6, req_bytes: 6144, resp_bytes: 120000, req_p95: 2048, resp_p95: 40000 } : f)),
				{ facet: "ua", value: "curl/8.4.0", requests: 4 },
				{ facet: "ua", value: "x".repeat(400), requests: 2 },
			],
			edgeRecent: [{ ...recent[0], request_id: "3f2a9c0d1e4b5a6978c0d1e2f3a4b5c6", user_agent: "curl/8.4.0", req_bytes: 0, resp_bytes: 512 }, { ...recent[1], request_id: "aa2a9c0d1e4b5a6978c0d1e2f3a4b5c6", user_agent: "curl/8.4.0", req_bytes: 120, resp_bytes: 2048 }],
			appSpans: [
				{ trace_id: "t2", service: "base316-web", route: "/", status: 200, ms: 12.5, request_id: "aa2a9c0d1e4b5a6978c0d1e2f3a4b5c6" },
				{ trace_id: "t2", service: "base316-web", route: "/", status: 200, ms: 99, request_id: "" },
			],
		};
		const d = composeDetail(withCorrelation, ALL, 15);
		expect(d.notes).not.toContain("edge_upgrade");
		expect(d.edge!.userAgents.map((u) => u.value)).toEqual(["curl/8.4.0", "x".repeat(256)]);
		expect(d.edge!.sizes).toEqual({ requestBytes: 6144, responseBytes: 120000, requestP95: 2048, responseP95: 40000 });
		expect(d.edge!.recent[0]).toEqual(expect.objectContaining({ requestId: "3f2a9c0d1e4b5a6978c0d1e2f3a4b5c6", userAgent: "curl/8.4.0", reqBytes: 0, respBytes: 512, appSpan: null }));
		expect(d.edge!.recent[1].appSpan).toEqual({ service: "base316-web", route: "/", status: 200, ms: 12.5 });
		expect(d.app).toEqual({ state: "ok", traced: 1, of: 2, services: [{ service: "base316-web", requests: 1, errors: 0, p95Ms: 12.5, routes: ["/"] }] });
	});

	it("says when the app reported no span for the same requests", () => {
		const d = composeDetail({ ...client, appSpans: [] }, ALL, 15);
		expect(d.app).toEqual(expect.objectContaining({ traced: 0, of: 2 }));
		expect(d.notes).toContain("no_app_spans");
		expect(composeDetail({ ...client, appSpans: null }, ALL, 15).app?.state).toBe("failed");
	});

	it("an Edge instance shows its top denied firewall sources and ports, addresses masked", () => {
		const netfw = [
			{ network: "198.51.100.0/24", ip: "198.51.100.9", direction: "in", protocol: "tcp", port: "3389", decision: "blocked", flows: 40 },
			{ network: "198.51.100.0/24", ip: "198.51.100.9", direction: "in", protocol: "tcp", port: "22", decision: "blocked", flows: 10 },
			{ network: "203.0.113.0/24", ip: "203.0.113.5", direction: "in", protocol: "tcp", port: "443", decision: "allowed", flows: 90 },
		];
		const d = composeDetail({ at: AT, edgeFacets: [], edgeRecent: [], netfw }, NO_LIVE_ACCESS, 15);
		expect(d.firewall).toEqual(
			expect.objectContaining({
				state: "ok",
				flows: 140,
				denied: 50,
				sources: [
					{ value: "198.51.100.0/24", flows: 50, denied: 50 },
					{ value: "203.0.113.0/24", flows: 90, denied: 0 },
				],
			})
		);
		expect(d.firewall!.ports[0]).toEqual({ value: "tcp/3389", flows: 40, denied: 40 });
		expect(JSON.stringify(d.firewall)).not.toContain("198.51.100.9");
		expect(composeDetail({ at: AT, netfw }, ALL, 15).firewall!.sources[0].value).toBe("198.51.100.9");
	});

	it("masks client addresses for viewers who may not see them", () => {
		const d = composeDetail(client, { ...ALL, clientIps: false }, 15);
		for (const r of d.edge!.recent) expect(r.client).toBe("16.216.88.0/24");
		const noNetwork = composeDetail({ ...client, edgeRecent: [{ ...recent[0], network: "" }] }, NO_LIVE_ACCESS, 15);
		expect(noNetwork.edge!.recent[0].client).not.toContain("16.216.88.7");
		expect(JSON.stringify(noNetwork)).not.toContain("16.216.88.7");
	});

	it("app: Edge and RASP attacks apart, protection status, and the SDK note when nothing reports", () => {
		const app = composeDetail({ at: AT, edgeFacets: facets, edgeRecent: [], rasp: [{ attack: "sql_injection", route: "/pay", app: "base316", decision: "blocked", dest: "", count: 4 }], protection: { enabled: true, mode: "block", killSwitch: false } }, ALL, 15);
		expect(app.edge!.wafAttacks.map((a) => a.value)).toEqual(["lfi"]);
		expect(app.rasp!.byClass).toEqual([{ sinkClass: "database", blocked: 4, monitored: 0 }]);
		expect(app.protection).toEqual({ state: "saved", enabled: true, mode: "block", killSwitch: false });
		expect(app.notes).not.toContain("no_sdk");
		const bare = composeDetail({ at: AT, edgeFacets: [], edgeRecent: [], rasp: [], protection: null }, ALL, 15);
		expect(bare.protection!.state).toBe("none");
		expect(bare.notes).toEqual(expect.arrayContaining(["no_sdk", "no_edge"]));
	});

	it("route and outbound: scoped RASP rows keep the destination", () => {
		const d = composeDetail({ at: AT, rasp: [{ attack: "ssrf", route: "/fetch", app: "shop", decision: "blocked", dest: "169.254.169.254", count: 2 }] }, ALL, 15);
		expect(d.edge).toBeNull();
		expect(d.rasp!.rows[0]).toEqual(expect.objectContaining({ dest: "169.254.169.254", sinkClass: "network", blocked: 2 }));
	});

	it("edge instance and links: allowed / challenged / blocked come from the same totals", () => {
		const d = composeDetail({ at: AT, edgeFacets: facets, edgeRecent: recent, rasp: [], raspByTrace: true }, ALL, 15);
		expect(d.edge!.totals.requests - d.edge!.totals.blocked).toBe(4);
		expect(d.edge!.totals.challenged).toBe(1);
	});

	it("agents: calls, denials and reasons, only for viewers who may read agents", () => {
		const rows = [
			{ agentId: "ag_1", agentName: "billing-bot", tool: "crm.delete", status: "denied", reasonCodes: ["authz:no_grant"] },
			{ agentId: "ag_1", agentName: "billing-bot", tool: "crm.read", status: "succeeded", reasonCodes: [] },
		];
		const d = composeDetail({ at: AT, agents: rows }, ALL, 15);
		expect(d.agents).toEqual(expect.objectContaining({ calls: 2, denied: 1, reasons: [{ value: "authz:no_grant", count: 1 }] }));
		const denied = composeDetail({ at: AT, agents: rows }, NO_LIVE_ACCESS, 15);
		expect(denied.agents).toBeNull();
		expect(denied.notes).toContain("agents_denied");
	});

	it("names a failed part as failed, never as empty", () => {
		const d = composeDetail({ at: AT, edgeFacets: null, edgeRecent: [], rasp: null }, ALL, 15);
		expect(d.edge!.state).toBe("failed");
		expect(d.rasp!.state).toBe("failed");
	});

	it("tells a browser check from a block", () => {
		expect(requestDecision(["challenge.issued"], true)).toBe("challenged");
		expect(requestDecision(["waf.blocked"], true)).toBe("blocked");
		expect(requestDecision(["reputation.flagged"], false)).toBe("flagged");
		expect(requestDecision([], false)).toBe("allowed");
	});
});
