import type { ApplicationSecurityApp } from "@/lib/application-security/shared";
import { appWafRoute, appWafStatus } from "@/lib/application-security/shared";
import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import { emptyEdgeWaf, emptyRouteSettings, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { appsInView, buildProtectionApps, protectionTotals, protectionView, type ProtectionInputs, type RaspActivity, type RouteActivity } from "@/lib/security/protection/shared";
import { defaultRaspSettings, type RaspSettings } from "@/lib/security/rasp/types";

// SHIELD: WAF & RASP — each value says where it comes from, and protection is
// never claimed without evidence the layer is there and reporting.

const SAVED = "2026-11-07T10:00:00.000Z";
const LATER = "2026-11-07T11:00:00.000Z";
const EARLIER = "2026-11-07T09:00:00.000Z";

const instance = (over: Partial<EdgeInstanceRow>): EdgeInstanceRow =>
	({ id: "i", name: "edge", status: "active", routes: [{ name: "shop", ai: false }], lastSeenAt: LATER, counters: {}, ...over }) as EdgeInstanceRow;

function app(name: string, settings: EdgeWafSettings, routes: string[], runtime: "blocking" | "monitoring" | "off" | "not_reporting" = "not_reporting", reported: Record<string, string> = {}): ApplicationSecurityApp {
	const wafRoutes = routes.map((r) => appWafRoute(settings, r, reported[r], { reporting: true, lastSeen: null }));
	return { app: name, agentKey: null, runtime: { status: runtime, lastSeen: runtime === "not_reporting" ? null : LATER }, guard: null, waf: { status: appWafStatus(wafRoutes), routes: wafRoutes }, vulnerabilities: null, code: null, agent: null };
}

function inputs(over: Partial<ProtectionInputs> & { settings?: EdgeWafSettings; rasp?: ProtectionInputs["rasp"] }): ProtectionInputs {
	const settings = over.settings ?? emptyEdgeWaf();
	return {
		apps: [],
		waf: { settings, updatedAt: SAVED, instances: [instance({})], unenrolled: [] },
		rasp: { settings: new Map(), updatedAt: new Map(), versions: new Map(), rulesUpdatedAt: null },
		routeActivity: [],
		raspActivity: [],
		...over,
	};
}

const activity = (over: Partial<RouteActivity>): RouteActivity => ({ route: "shop", app: "", blocked: 0, monitored: 0, mode: "", modeAt: null, lastSeen: null, ...over });
const events = (over: Partial<RaspActivity>): RaspActivity => ({ app: "shop", blocked: 0, monitored: 0, configVersion: "", lastEvent: null, ...over });
const defaults = (mode: "monitor" | "block"): EdgeWafSettings => ({ ...emptyEdgeWaf(), defaults: { ...emptyRouteSettings(), enabled: true, mode } });

describe("where a WAF value comes from", () => {
	const row = (settings: EdgeWafSettings) => buildProtectionApps(inputs({ settings, apps: [app("shop", settings, ["shop"])] }))[0].waf;

	it("names the environment default, the app's override and Edge's own file", () => {
		expect(row(defaults("block"))?.source).toBe("environment");
		expect(row({ ...defaults("monitor"), routes: { shop: { ...emptyRouteSettings(), mode: "block" } } })?.source).toBe("app");
		expect(row(emptyEdgeWaf())?.source).toBe("edge_file");
	});

	it("does not mix the defaults into a route with values of its own, as Edge does not", () => {
		const settings: EdgeWafSettings = { ...emptyEdgeWaf(), defaults: { ...emptyRouteSettings(), enabled: false }, routes: { shop: { ...emptyRouteSettings(), mode: "block" } } };
		expect(appWafRoute(settings, "shop", undefined, { reporting: false, lastSeen: null }).configured).toBe("block");
	});
});

describe("whether a WAF setting is in force", () => {
	const apply = (over: Partial<ProtectionInputs>, settings = defaults("block")) => buildProtectionApps(inputs({ settings, apps: [app("shop", settings, ["shop"])], ...over }))[0].waf?.apply;
	const edge = (over: Partial<NonNullable<ProtectionInputs["waf"]>>) => ({ waf: { settings: defaults("block"), updatedAt: SAVED, instances: [instance({})], unenrolled: [], ...over } });

	it("is applied only when Edge reports that mode", () => {
		expect(apply({ routeActivity: [activity({ mode: "block", modeAt: LATER })] })).toBe("applied");
	});

	it("is pending when Edge reports the old mode after the change", () => {
		expect(apply({ routeActivity: [activity({ mode: "monitor", modeAt: LATER })] })).toBe("pending");
	});

	it("is unconfirmed, never applied, without an event since the change", () => {
		expect(apply({})).toBe("unconfirmed");
		expect(apply({ routeActivity: [activity({ mode: "monitor", modeAt: EARLIER })] })).toBe("unconfirmed");
	});

	it("says not reachable when no serving instance is active", () => {
		expect(apply(edge({ instances: [instance({ status: "stale" })] }))).toBe("not_reachable");
	});

	it("calls out Edge that never enrolled", () => {
		expect(apply(edge({ instances: [], unenrolled: [{ name: "edge-prod", routes: ["shop"], lastSeen: LATER }] }))).toBe("not_enrolled");
	});

	it("says the console does not manage a value left to the file", () => {
		expect(apply({}, emptyEdgeWaf())).toBe("local");
	});
});

describe("runtime protection", () => {
	const rasp = (settings: RaspSettings | null, versions: Record<string, string> = { shop: "v2" }) => ({
		settings: new Map(settings ? [["shop", settings]] : []),
		updatedAt: new Map(settings ? [["shop", SAVED]] : []),
		versions: new Map(Object.entries(versions)),
		rulesUpdatedAt: null,
	});
	const row = (runtime: "blocking" | "monitoring" | "off" | "not_reporting", settings: RaspSettings | null, raspActivity: RaspActivity[] = []) =>
		buildProtectionApps(inputs({ apps: [app("shop", emptyEdgeWaf(), [], runtime)], rasp: rasp(settings), raspActivity }))[0].rasp;
	const saved = (over: Partial<RaspSettings> = {}) => ({ ...defaultRaspSettings("shop"), ...over });

	it("is applied when the SDK reports the signed version", () => {
		expect(row("monitoring", saved(), [events({ configVersion: "v2", lastEvent: LATER })])).toMatchObject({ apply: "applied", source: "app", effective: "monitor" });
	});

	it("is pending when it reports an older version after the change", () => {
		expect(row("monitoring", saved(), [events({ configVersion: "v1", lastEvent: LATER })])?.apply).toBe("pending");
	});

	it("is unconfirmed when the last event predates the change", () => {
		expect(row("monitoring", saved(), [events({ configVersion: "v1", lastEvent: EARLIER })])?.apply).toBe("unconfirmed");
	});

	it("says the app runs on its own options when the SDK reports local", () => {
		expect(row("blocking", saved({ mode: "block" }), [events({ configVersion: "local", lastEvent: LATER })])).toMatchObject({ apply: "local", source: "sdk" });
	});

	it("never calls saved settings protection when the app is silent", () => {
		expect(row("not_reporting", saved({ mode: "block" }))).toMatchObject({ apply: "not_reachable", effective: "block" });
	});

	it("reads an app with neither settings nor reports as not turned on", () => {
		expect(row("not_reporting", null)).toMatchObject({ effective: "none", apply: null, source: null });
	});

	it("reads block on one attack type as partial", () => {
		expect(row("blocking", saved({ attacks: { sqli: "block" } } as Partial<RaspSettings>))?.effective).toBe("partial");
	});
});

// SHIELD: RASP environment defaults — an app with nothing saved runs them.
it("reads an app with nothing saved by the environment defaults", () => {
	const fallback = { mode: "block" as const, attacks: {} };
	const apps = buildProtectionApps(
		inputs({ rasp: { settings: new Map(), updatedAt: new Map(), versions: new Map(), rulesUpdatedAt: null, fallback }, apps: [app("bare", emptyEdgeWaf(), [], "monitoring")] })
	);
	expect(apps[0].rasp?.effective).toBe("block");
	const partial = buildProtectionApps(
		inputs({ rasp: { settings: new Map(), updatedAt: new Map(), versions: new Map(), rulesUpdatedAt: null, fallback: { mode: "monitor", attacks: { sql_injection: "block" } } }, apps: [app("bare", emptyEdgeWaf(), [], "monitoring")] })
	);
	expect(partial[0].rasp?.effective).toBe("partial");
});

describe("the overall status and tiles", () => {
	it("counts an app as protected only when a layer is live", () => {
		const settings = defaults("block");
		const apps = buildProtectionApps(
			inputs({
				settings,
				waf: { settings, updatedAt: SAVED, instances: [instance({ routes: [{ name: "live", ai: false }] }), instance({ status: "stale", routes: [{ name: "silent", ai: false }] })], unenrolled: [] },
				rasp: { settings: new Map([["saved", defaultRaspSettings("saved")]]), updatedAt: new Map(), versions: new Map(), rulesUpdatedAt: null },
				apps: [app("live", settings, ["live"]), app("silent", settings, ["silent"]), app("saved", emptyEdgeWaf(), []), app("bare", emptyEdgeWaf(), []), app("watching", emptyEdgeWaf(), [], "monitoring")],
				routeActivity: [activity({ route: "live", app: "live", blocked: 3, monitored: 2 })],
				raspActivity: [events({ app: "watching", monitored: 4, blocked: 1, lastEvent: LATER })],
			})
		);
		expect(Object.fromEntries(apps.map((a) => [a.app, a.overall]))).toEqual({ live: "block", silent: "not_reporting", saved: "not_reporting", bare: "unprotected", watching: "monitor" });
		expect(protectionTotals(apps)).toEqual({ protected: 2, monitor: 1, block: 1, notReporting: 2, unprotected: 1, blocks24h: 4 });
		expect(apps.find((a) => a.app === "live")).toMatchObject({ blocked24h: 3, wouldBlock24h: 2 });
		expect(appsInView(apps, "protected").map((a) => a.app)).toEqual(["live", "watching"]);
		expect(appsInView(apps, "blocks").map((a) => a.app)).toEqual(["live", "watching"]);
		expect(appsInView(apps, "not_reporting").map((a) => a.app)).toEqual(["silent", "saved"]);
	});

	it("reads an unknown filter as all", () => {
		expect(protectionView("nope")).toBe("all");
		expect(protectionView("block")).toBe("block");
	});
});
