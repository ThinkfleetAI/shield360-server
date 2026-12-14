import { appNameOf, isValidAppName } from "@/lib/security/app-identity";

// SHIELD: app identity — one app, whichever name each source gave it.
//
// SDKs, runtime protection and code scans name a service (`base316-saas`),
// while Edge names a route (`base316-app`) and the app its events carry,
// which is often the product the route belongs to (`base316`, fronting
// base316-app, base316-api, base316-docs, ...). Joined only by exact name, an
// app's page missed everything Edge recorded about it, and the apps list
// showed each route and product as an empty app of its own.
//
// This module maps every Edge route to the services behind it, from the
// strongest signal there is for that route:
//   1. trace links — the first app server span in the traces of the route's
//      requests (patch-feed/edge-links.ts readEdgeServiceLinks);
//   2. the route's upstream host, as Edge reports it in its heartbeat (a
//      Kubernetes service name such as base316-saas.base316-prod.svc),
//      matched against the services telemetry knows;
//   3. host links — the services whose own server spans answered the hosts
//      the route serves;
//   4. the route's own name, where a known service has it.
// A route with several services fronts them all (shared). Then an app's
// aliases are its own name, the Edge routes in front of it, and the Edge app
// names that stand only for it. An Edge app name that also fronts other apps
// (an umbrella such as `base316`) is "shared": a record that names only it,
// without a route, is shown on each app it fronts, labelled as shared, never
// dropped.
//
// Pure and client-safe. Every name is checked as app names are
// (app-identity.ts); nothing here builds SQL — callers bind the alias lists as
// array parameters.

/** At most this many names or routes are kept for one app. */
export const APP_ALIAS_MAX = 64;
/** Edge route names: lower-case letters, digits, `-` and `_` (Edge's own rule, a little longer). */
const ROUTE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Namespace suffixes that name an environment, not a product. */
const ENV_SUFFIX = /-(prod|production|staging|stage|qa|dev|development|test|preview)$/;
/** Service-name suffixes Kubernetes services often add to the app's own name. */
const SERVICE_SUFFIX = /-(service|svc)$/;

export const isEdgeRouteName = (value: unknown): value is string => typeof value === "string" && ROUTE_NAME.test(value);

/** One Edge route as the console knows it: from instances' heartbeats and from Edge's own events. */
export type EdgeRouteFact = { route: string; edgeApp?: string; upstreamHost?: string };
/** A route → service link, with how many traces (or spans) showed it. */
export type RouteServiceLink = { route: string; service: string; traces: number };

export type AppAliasInputs = {
	routes: EdgeRouteFact[];
	/** From traces of Edge requests (strongest). */
	traceLinks: RouteServiceLink[];
	/** From the hosts Edge and the services' own spans share. */
	hostLinks: RouteServiceLink[];
	/** The services telemetry knows. */
	services: Iterable<string>;
};

/** How the console maps Edge routes to services. Plain data, so it can be cached and sent. */
export type AppAliasIndex = {
	/** Route → the services it fronts, sorted; absent or empty: none known. */
	routeServices: Record<string, string[]>;
	/** Route → the Edge app name its events carry. */
	routeEdgeApp: Record<string, string>;
	/** Known services. */
	services: string[];
};

/** One app's names in every source. */
export type AppAliases = {
	/** The app's own name (the service, when the asked name was one of its routes or exclusive Edge names). */
	app: string;
	/** Names records about only this app carry: its own, and Edge names standing only for it. */
	names: string[];
	/** Edge routes in front of it (including routes it shares). */
	routes: string[];
	/** Edge app names that also front other apps: a record naming only one of them may be about this app. */
	sharedNames: string[];
	/** Edge routes in front of this app and others. */
	sharedRoutes: string[];
};

export const EMPTY_APP_ALIAS_INDEX: AppAliasIndex = { routeServices: {}, routeEdgeApp: {}, services: [] };

const uniqueSorted = (values: Iterable<string>) => Array.from(new Set(values)).sort();

/**
 * The service names an upstream host may stand for, most specific first.
 * `base316-saas.base316-prod.svc.cluster.local` → base316-saas;
 * `base316-saas.base316-billing.svc` → base316-billing-saas, then base316-saas
 * (the namespace names the product the service belongs to);
 * `web-service.shop.svc` → shop-web-service, shop-web, web-service, web.
 * An IP address or anything not shaped like a host stands for nothing.
 */
export function upstreamServiceCandidates(host: unknown): string[] {
	if (typeof host !== "string") return [];
	const h = host.trim().toLowerCase();
	if (!h || h.length > 253 || !/^[a-z0-9.-]+$/.test(h) || /^[\d.]+$/.test(h)) return [];
	const labels = h.split(".");
	const svc = labels[0];
	if (!svc) return [];
	const kubernetes = labels.length === 2 || labels[2] === "svc";
	const ns = kubernetes && labels[1] ? labels[1].replace(ENV_SUFFIX, "") : "";
	const variants = Array.from(new Set([svc, svc.replace(SERVICE_SUFFIX, "")].filter(Boolean)));
	const out: string[] = [];
	if (ns && !svc.startsWith(ns)) {
		// Drop the leading segments the service shares with the namespace (the product), then prefix the namespace.
		for (const v of variants) {
			const a = v.split("-");
			const b = ns.split("-");
			let i = 0;
			while (i < a.length - 1 && i < b.length && a[i] === b[i]) i++;
			out.push(`${ns}-${a.slice(i).join("-")}`);
		}
	}
	out.push(svc, ...variants.filter((v) => v !== svc));
	return Array.from(new Set(out)).filter(isValidAppName);
}

/** The services a set of links names for each route; services seen far less often than the route's top one are left out. */
function linkedServices(links: RouteServiceLink[], services: Set<string> | null): Map<string, string[]> {
	const byRoute = new Map<string, Map<string, number>>();
	for (const l of links) {
		if (!isEdgeRouteName(l.route) || !isValidAppName(l.service) || !(l.traces > 0)) continue;
		if (services && !services.has(l.service)) continue;
		const counts = byRoute.get(l.route) ?? new Map<string, number>();
		counts.set(l.service, (counts.get(l.service) ?? 0) + l.traces);
		byRoute.set(l.route, counts);
	}
	const out = new Map<string, string[]>();
	for (const [route, counts] of Array.from(byRoute.entries())) {
		const top = Math.max(...Array.from(counts.values()));
		out.set(route, uniqueSorted(Array.from(counts.entries()).filter(([, n]) => n * 10 >= top).map(([s]) => s)).slice(0, APP_ALIAS_MAX));
	}
	return out;
}

/** Maps every route to the services it fronts. Pure. */
export function buildAppAliasIndex(inputs: AppAliasInputs): AppAliasIndex {
	const services = new Set<string>();
	for (const s of Array.from(inputs.services)) {
		const name = appNameOf(s);
		if (name) services.add(name);
	}
	const routeEdgeApp: Record<string, string> = {};
	const upstreams = new Map<string, string>();
	const routes = new Set<string>();
	for (const fact of inputs.routes) {
		if (!isEdgeRouteName(fact.route)) continue;
		routes.add(fact.route);
		const edgeApp = appNameOf(fact.edgeApp);
		if (edgeApp && !routeEdgeApp[fact.route]) routeEdgeApp[fact.route] = edgeApp;
		if (fact.upstreamHost && !upstreams.has(fact.route)) upstreams.set(fact.route, fact.upstreamHost);
	}
	const traced = linkedServices(inputs.traceLinks, null);
	// Host links only name services telemetry knows, and only stand in where nothing better does.
	const hosted = linkedServices(inputs.hostLinks, services);
	for (const route of Array.from(traced.keys()).concat(Array.from(hosted.keys()))) routes.add(route);

	const routeServices: Record<string, string[]> = {};
	for (const route of Array.from(routes).sort()) {
		const fromTraces = traced.get(route);
		if (fromTraces?.length) {
			routeServices[route] = fromTraces;
			continue;
		}
		const upstream = upstreamServiceCandidates(upstreams.get(route)).find((c) => services.has(c));
		if (upstream) {
			routeServices[route] = [upstream];
			continue;
		}
		const fromHosts = hosted.get(route);
		if (fromHosts?.length) {
			routeServices[route] = fromHosts;
			continue;
		}
		if (services.has(route)) routeServices[route] = [route];
	}
	return { routeServices, routeEdgeApp, services: Array.from(services).sort() };
}

/** The routes whose events carry Edge app name `edgeApp`. */
const routesOfEdgeApp = (index: AppAliasIndex, edgeApp: string) => Object.keys(index.routeEdgeApp).filter((r) => index.routeEdgeApp[r] === edgeApp);
const servicesOf = (index: AppAliasIndex, route: string) => index.routeServices[route] ?? [];

/**
 * The one service a name stands for when it is not a service itself: an Edge
 * route, or an Edge app name, all of whose routes front that service alone.
 * Otherwise the name itself.
 */
export function canonicalAppName(index: AppAliasIndex, name: string): string {
	if (index.services.includes(name)) return name;
	const direct = servicesOf(index, name);
	if (direct.length === 1) return direct[0];
	const routes = routesOfEdgeApp(index, name);
	if (!routes.length) return name;
	const fronted = new Set(routes.flatMap((r) => servicesOf(index, r)));
	return fronted.size === 1 && routes.every((r) => servicesOf(index, r).length === 1) ? Array.from(fronted)[0] : name;
}

/**
 * Every name and route of the app `name` stands for. A name that is not
 * well formed has no aliases (null); a name the index does not know is just
 * itself, as before.
 */
export function appAliasesOf(index: AppAliasIndex, name: unknown): AppAliases | null {
	const asked = appNameOf(name);
	if (!asked) return null;
	const app = canonicalAppName(index, asked);
	const routes = Object.keys(index.routeServices)
		.filter((r) => servicesOf(index, r).includes(app))
		.sort();
	const names = new Set<string>([app]);
	const shared = new Set<string>();
	for (const route of routes) {
		// A route name that is not a service of its own stands for what it fronts.
		if (servicesOf(index, route).length === 1 && route !== app && !index.services.includes(route) && isValidAppName(route)) names.add(route);
		const edgeApp = index.routeEdgeApp[route];
		if (!edgeApp || edgeApp === app || index.services.includes(edgeApp)) continue;
		const all = routesOfEdgeApp(index, edgeApp);
		const exclusive = all.every((r) => {
			const s = servicesOf(index, r);
			return s.length === 1 && s[0] === app;
		});
		(exclusive ? names : shared).add(edgeApp);
	}
	return {
		app,
		names: Array.from(names).slice(0, APP_ALIAS_MAX),
		routes: routes.slice(0, APP_ALIAS_MAX),
		sharedNames: uniqueSorted(shared).slice(0, APP_ALIAS_MAX),
		sharedRoutes: routes.filter((r) => servicesOf(index, r).length > 1).slice(0, APP_ALIAS_MAX),
	};
}

/** Just the name, as before: for a source with no index (it could not be read). */
export const ownAliases = (app: string): AppAliases => ({ app, names: [app], routes: [], sharedNames: [], sharedRoutes: [] });

/** The app names a record without an Edge route may carry: own names first, then shared ones. */
export const aliasNames = (a: AppAliases): string[] => Array.from(new Set([...a.names, ...a.sharedNames]));

/**
 * How a record relates to an app: "own", "shared" (it names only an Edge app
 * or route the app shares with others), or null (not this app's). With an
 * Edge route, the route decides; an Edge record whose route fronts nothing
 * known falls back to its app name, as one without a route does.
 */
export function appMatchOf(a: AppAliases, record: { apps: string[]; edgeRoute?: string }): "own" | "shared" | null {
	const key = (s: string) => s.trim().toLowerCase();
	const routes = new Set(a.routes);
	if (record.edgeRoute && routes.has(record.edgeRoute)) return a.sharedRoutes.includes(record.edgeRoute) ? "shared" : "own";
	const names = new Set(a.names.map(key));
	if (record.apps.some((n) => names.has(key(n)))) return "own";
	// A route-attributed Edge record on another known route is that route's app's, not a shared one.
	if (record.edgeRoute) return null;
	const shared = new Set(a.sharedNames.map(key));
	return record.apps.some((n) => shared.has(key(n))) ? "shared" : null;
}
