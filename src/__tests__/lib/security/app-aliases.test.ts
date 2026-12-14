/**
 * @jest-environment node
 *
 * SHIELD: app identity — one app under every name each source gave it
 * (lib/security/app-aliases.ts).
 *
 * Covers: upstream hosts as service-name candidates (Kubernetes names, the
 * namespace naming the product, IPs and junk refused); route → service from
 * trace links first, then the upstream, then host links (known services only),
 * then the route's own name; an Edge app name standing only for one service is
 * an alias, one fronting several (an umbrella) is shared; a route or Edge name
 * opens its service; malformed names have no aliases and are never kept; how a
 * record matches (own, shared, not this app's).
 */
import { aliasNames, APP_ALIAS_MAX, appAliasesOf, appMatchOf, buildAppAliasIndex, canonicalAppName, ownAliases, upstreamServiceCandidates, type AppAliasInputs } from "@/lib/security/app-aliases";

// The prod shape that hid Base316's records: Edge routes named per site, Edge app
// "base316" over all of them, SDK services named per deployment.
const BASE316: AppAliasInputs = {
	routes: [
		{ route: "base316-app", edgeApp: "base316", upstreamHost: "base316-saas.base316-prod.svc.cluster.local" },
		{ route: "base316-api", edgeApp: "base316", upstreamHost: "base316-api.base316-prod.svc.cluster.local" },
		{ route: "base316-docs", edgeApp: "base316", upstreamHost: "base316-docs.base316-prod.svc.cluster.local" },
		{ route: "base316-billing-app", edgeApp: "base316-billing", upstreamHost: "base316-saas.base316-billing.svc.cluster.local" },
		{ route: "base316-billing-api", edgeApp: "base316-billing", upstreamHost: "base316-api.base316-billing.svc.cluster.local" },
	],
	traceLinks: [],
	hostLinks: [],
	services: ["base316-saas", "base316-api", "base316-scheduler", "base316-billing-saas", "base316-billing-api"],
};

describe("upstreamServiceCandidates", () => {
	it("reads a Kubernetes service name, the namespace naming the product", () => {
		expect(upstreamServiceCandidates("base316-saas.base316-prod.svc.cluster.local")).toEqual(["base316-saas"]);
		expect(upstreamServiceCandidates("base316-saas.base316-billing.svc.cluster.local")).toEqual(["base316-billing-saas", "base316-saas"]);
		expect(upstreamServiceCandidates("web-service.shop.svc")).toEqual(["shop-web-service", "shop-web", "web-service", "web"]);
		expect(upstreamServiceCandidates("Orders.Shop-Staging")).toEqual(["shop-orders", "orders"]);
	});

	it("stands for nothing when the host is an address or not a host", () => {
		for (const host of ["10.0.0.12", "", "x'y.svc", "a b", "bad_host!", 42, null, undefined, "a".repeat(300)]) expect(upstreamServiceCandidates(host)).toEqual([]);
	});
});

describe("buildAppAliasIndex", () => {
	it("maps each route to the service behind its upstream, among the services telemetry knows", () => {
		const index = buildAppAliasIndex(BASE316);
		expect(index.routeServices).toEqual({
			"base316-api": ["base316-api"],
			"base316-app": ["base316-saas"],
			"base316-billing-api": ["base316-billing-api"],
			"base316-billing-app": ["base316-billing-saas"],
		});
		// No service behind the docs site: the route stays its Edge app's.
		expect(index.routeServices["base316-docs"]).toBeUndefined();
		expect(index.routeEdgeApp["base316-docs"]).toBe("base316");
	});

	it("prefers trace links, then the upstream, then host links, then the route's own name", () => {
		const index = buildAppAliasIndex({
			routes: [
				{ route: "a", upstreamHost: "svc-up.ns.svc" },
				{ route: "b", upstreamHost: "svc-up.ns.svc" },
				{ route: "c" },
				{ route: "svc-named" },
			],
			traceLinks: [{ route: "a", service: "svc-traced", traces: 20 }],
			hostLinks: [
				{ route: "b", service: "svc-hosted", traces: 50 },
				{ route: "c", service: "svc-hosted", traces: 50 },
				// Host links name only services telemetry knows.
				{ route: "c", service: "stranger", traces: 500 },
			],
			services: ["ns-svc-up", "svc-hosted", "svc-named", "svc-traced"],
		});
		expect(index.routeServices).toEqual({ a: ["svc-traced"], b: ["ns-svc-up"], c: ["svc-hosted"], "svc-named": ["svc-named"] });
	});

	it("keeps every service a route fronts, but not one seen far less than the main one", () => {
		const index = buildAppAliasIndex({
			routes: [{ route: "site" }],
			traceLinks: [
				{ route: "site", service: "web", traces: 20 },
				{ route: "site", service: "api", traces: 10 },
				{ route: "site", service: "stray", traces: 1 },
			],
			hostLinks: [],
			services: [],
		});
		expect(index.routeServices.site).toEqual(["api", "web"]);
	});

	it("never keeps a malformed route, service or Edge name", () => {
		const index = buildAppAliasIndex({
			routes: [{ route: "Bad Route", edgeApp: "x" }, { route: "ok", edgeApp: "x'y" }, { route: "r2", edgeApp: " spaced " }],
			traceLinks: [
				{ route: "ok", service: "evil'); DROP", traces: 5 },
				{ route: "ok", service: "", traces: 5 },
				{ route: "ok", service: "fine", traces: 0 },
			],
			hostLinks: [],
			services: ["good", "bad\nname", 7 as unknown as string],
		});
		expect(index.services).toEqual(["good"]);
		expect(Object.keys(index.routeEdgeApp)).toEqual(["r2"]);
		expect(index.routeEdgeApp.r2).toBe("spaced");
		expect(index.routeServices).toEqual({});
	});
});

describe("appAliasesOf", () => {
	const index = buildAppAliasIndex(BASE316);

	it("gives the web app its Edge route, and the umbrella Edge name as shared", () => {
		expect(appAliasesOf(index, "base316-saas")).toEqual({ app: "base316-saas", names: ["base316-saas", "base316-app"], routes: ["base316-app"], sharedNames: ["base316"], sharedRoutes: [] });
		// A route named like its service adds no name; the umbrella is still shared.
		expect(appAliasesOf(index, "base316-api")).toEqual({ app: "base316-api", names: ["base316-api"], routes: ["base316-api"], sharedNames: ["base316"], sharedRoutes: [] });
	});

	it("keeps products apart: billing's web app is not the main web app", () => {
		expect(appAliasesOf(index, "base316-billing-saas")).toMatchObject({ routes: ["base316-billing-app"], sharedNames: ["base316-billing"] });
		expect(appAliasesOf(index, "base316-saas")?.routes).not.toContain("base316-billing-app");
	});

	it("leaves an umbrella name and an unknown name as themselves", () => {
		expect(appAliasesOf(index, "base316")).toEqual(ownAliases("base316"));
		expect(appAliasesOf(index, "base316-scheduler")).toEqual(ownAliases("base316-scheduler"));
	});

	it("opens a route's or an exclusive Edge name's service", () => {
		const solo = buildAppAliasIndex({ routes: [{ route: "shop-web", edgeApp: "shop", upstreamHost: "shop-frontend.shop-prod.svc" }], traceLinks: [], hostLinks: [], services: ["shop-frontend"] });
		expect(canonicalAppName(solo, "shop-web")).toBe("shop-frontend");
		expect(canonicalAppName(solo, "shop")).toBe("shop-frontend");
		expect(appAliasesOf(solo, "shop")).toEqual({ app: "shop-frontend", names: ["shop-frontend", "shop-web", "shop"], routes: ["shop-web"], sharedNames: [], sharedRoutes: [] });
		expect(canonicalAppName(index, "base316-app")).toBe("base316-saas");
		// An umbrella over several services stays itself.
		expect(canonicalAppName(index, "base316")).toBe("base316");
	});

	it("marks a route fronting several services as shared", () => {
		const fanout = buildAppAliasIndex({ routes: [{ route: "site", edgeApp: "site" }], traceLinks: [{ route: "site", service: "web", traces: 5 }, { route: "site", service: "api", traces: 5 }], hostLinks: [], services: ["web", "api"] });
		expect(appAliasesOf(fanout, "web")).toEqual({ app: "web", names: ["web"], routes: ["site"], sharedNames: ["site"], sharedRoutes: ["site"] });
	});

	it("has no aliases for a malformed name, and caps what it keeps", () => {
		for (const name of ["", " ", "x'y", "a\nb", null, 12]) expect(appAliasesOf(index, name)).toBeNull();
		const many = buildAppAliasIndex({ routes: Array.from({ length: 100 }, (_, i) => ({ route: `r${i}` })), traceLinks: Array.from({ length: 100 }, (_, i) => ({ route: `r${i}`, service: "svc", traces: 1 })), hostLinks: [], services: ["svc"] });
		const a = appAliasesOf(many, "svc")!;
		expect(a.routes).toHaveLength(APP_ALIAS_MAX);
		expect(a.names.length).toBeLessThanOrEqual(APP_ALIAS_MAX);
	});
});

describe("appMatchOf", () => {
	const saas = appAliasesOf(buildAppAliasIndex(BASE316), "base316-saas")!;

	it("attributes an Edge record by its route, whatever Edge app it names", () => {
		expect(appMatchOf(saas, { apps: ["base316"], edgeRoute: "base316-app" })).toBe("own");
		// The docs site's traffic carries the same Edge app but is not the web app's.
		expect(appMatchOf(saas, { apps: ["base316"], edgeRoute: "base316-docs" })).toBeNull();
		expect(appMatchOf(saas, { apps: ["base316"], edgeRoute: "base316-api" })).toBeNull();
	});

	it("shows a record naming only the umbrella as shared, and its own names as own", () => {
		expect(appMatchOf(saas, { apps: ["base316"] })).toBe("shared");
		expect(appMatchOf(saas, { apps: ["Base316-SaaS"] })).toBe("own");
		expect(appMatchOf(saas, { apps: ["base316-app"] })).toBe("own");
		expect(appMatchOf(saas, { apps: ["base316-billing"] })).toBeNull();
		expect(aliasNames(saas)).toEqual(["base316-saas", "base316-app", "base316"]);
	});
});
