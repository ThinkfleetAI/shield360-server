import type { ApplicationSecurityApp, AppSecurityPart, AppWafStatus } from "@/lib/application-security/shared";
import type { CommandRuntimeProtection } from "@/lib/command/shared";
import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import { routeWafOverride, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import type { RaspSettings } from "@/lib/security/rasp/types";
import type { FreeProtectionView } from "@/lib/billing/app-protection";

// SHIELD: WAF & RASP — one row per app: what each layer does, where that value
// comes from, and whether it is known to have reached the app. Pure and
// client-safe; the reads are in read.ts.
//
// What can be known, and what cannot:
//   WAF     Edge's heartbeat version does not cover the firewall settings
//           (edgeWaf stays out of the device policy's `version`), so the only
//           evidence is the mode Edge stamps on its events. Without an event
//           since the last change the state is unconfirmed, never applied.
//   RASP    The SDK stamps the signed config's version on its events ("local"
//           when it runs on its own options). The console cannot see
//           SHIELD360_RASP or code options, so such a mode is not shown.
// Protection is never claimed for a layer that is not reporting.

/** applied: reported in force. pending: reported, still the old value. unconfirmed: reporting, nothing yet proves the value. local: the console sets nothing here. */
export type ProtectionApply = "applied" | "pending" | "unconfirmed" | "local" | "not_reachable" | "not_enrolled";

/** Worst first: the row shows the first of these any route is in. */
const APPLY_ORDER: ProtectionApply[] = ["not_enrolled", "not_reachable", "pending", "unconfirmed", "local", "applied"];

export type WafValueSource = "app" | "environment" | "edge_file";
export type RaspValueSource = "app" | "default" | "sdk";

export type ProtectionRoute = {
	route: string;
	mode: AppWafStatus | null;
	source: WafValueSource;
	apply: ProtectionApply;
	lastReported: string | null;
};

export type ProtectionWaf = {
	effective: AppWafStatus;
	/** null when the routes differ or there are none. */
	source: WafValueSource | null;
	apply: ProtectionApply | null;
	lastReported: string | null;
	routes: ProtectionRoute[];
};

export type RaspEffective = "block" | "partial" | "monitor" | "off" | "none";

export type ProtectionRasp = {
	status: CommandRuntimeProtection;
	effective: RaspEffective;
	source: RaspValueSource | null;
	apply: ProtectionApply | null;
	lastReported: string | null;
};

export type ProtectionOverall = "block" | "monitor" | "not_reporting" | "unprotected";

export type ProtectionApp = {
	app: string;
	overall: ProtectionOverall;
	/** null: the caller's role cannot read this layer, or it could not be read. */
	waf: ProtectionWaf | null;
	rasp: ProtectionRasp | null;
	blocked24h: number;
	/** Attacks monitor mode let through in the last 24 hours that block would have stopped. */
	wouldBlock24h: number;
};

export type ProtectionTotals = { protected: number; monitor: number; block: number; notReporting: number; unprotected: number; blocks24h: number };

export type UnenrolledEdge = { name: string; routes: string[]; lastSeen: string };

export type ProtectionOverview = {
	apps: ProtectionApp[];
	totals: ProtectionTotals;
	/** Edge seen in telemetry that never enrolled: it receives no console settings. */
	unenrolled: UnenrolledEdge[];
	restricted: AppSecurityPart[];
	unavailable: AppSecurityPart[];
	/** The 24-hour counts could not be read, so they are not zero but unknown. */
	activityRead: boolean;
	generatedAt: string;
	/** SHIELD: free app protection — what the free tool includes; absent or null with the full module. */
	freeTier?: FreeProtectionView | null;
};

export const PROTECTION_VIEWS = ["all", "protected", "monitor", "block", "not_reporting", "unprotected", "blocks"] as const;
export type ProtectionView = (typeof PROTECTION_VIEWS)[number];
export const protectionView = (value: string | null | undefined): ProtectionView => ((PROTECTION_VIEWS as readonly string[]).includes(value ?? "") ? (value as ProtectionView) : "all");

export function appsInView(apps: ProtectionApp[], view: ProtectionView): ProtectionApp[] {
	switch (view) {
		case "all":
			return apps;
		case "protected":
			return apps.filter((a) => a.overall === "block" || a.overall === "monitor");
		case "blocks":
			return apps.filter((a) => a.blocked24h > 0);
		default:
			return apps.filter((a) => a.overall === view);
	}
}

export type RouteActivity = { route: string; app: string; blocked: number; monitored: number; mode: string; modeAt: string | null; lastSeen: string | null };
export type RaspActivity = { app: string; blocked: number; monitored: number; configVersion: string; lastEvent: string | null };

export type ProtectionInputs = {
	apps: ApplicationSecurityApp[];
	waf: { settings: EdgeWafSettings; updatedAt: string | null; instances: EdgeInstanceRow[]; unenrolled: UnenrolledEdge[] } | null;
	rasp: {
		settings: Map<string, RaspSettings>;
		updatedAt: Map<string, string>;
		versions: Map<string, string>;
		rulesUpdatedAt: string | null;
		/** SHIELD: RASP environment defaults — what an app with nothing saved gets. */
		fallback?: Pick<RaspSettings, "mode" | "attacks">;
	} | null;
	routeActivity: RouteActivity[];
	raspActivity: RaspActivity[];
};

const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
const after = (at: string | null, than: string | null) => Boolean(at && (!than || new Date(at).getTime() > new Date(than).getTime()));

function routeSource(settings: EdgeWafSettings, route: string): WafValueSource {
	const own = routeWafOverride(settings, route);
	if (own) return own.mode || own.enabled === false ? "app" : "edge_file";
	return settings.defaults.mode || settings.defaults.enabled === false ? "environment" : "edge_file";
}

function routeApply(route: string, configured: string | null, inputs: NonNullable<ProtectionInputs["waf"]>, activity: RouteActivity | undefined): { apply: ProtectionApply; lastReported: string | null } {
	const serving = inputs.instances.filter((i) => i.status !== "revoked" && i.routes.some((r) => r.name === route));
	const active = serving.filter((i) => i.status === "active");
	const lastReported = later(serving.reduce<string | null>((at, i) => later(at, i.lastSeenAt), null), activity?.lastSeen ?? null);
	if (!active.length) {
		const unenrolled = inputs.unenrolled.find((u) => u.routes.includes(route));
		if (unenrolled) return { apply: "not_enrolled", lastReported: later(lastReported, unenrolled.lastSeen) };
		return { apply: "not_reachable", lastReported };
	}
	if (!configured) return { apply: "local", lastReported };
	if (configured === "off") return { apply: "unconfirmed", lastReported };
	if (!activity?.mode) return { apply: "unconfirmed", lastReported };
	if (activity.mode === configured) return { apply: "applied", lastReported };
	return { apply: after(activity.modeAt, inputs.updatedAt) ? "pending" : "unconfirmed", lastReported };
}

function wafOf(app: ApplicationSecurityApp, inputs: ProtectionInputs): ProtectionWaf | null {
	const { waf } = inputs;
	if (!waf || !app.waf) return null;
	const routes = app.waf.routes.map((r): ProtectionRoute => {
		const { apply, lastReported } = routeApply(r.route, r.configured, waf, inputs.routeActivity.find((a) => a.route === r.route));
		return { route: r.route, mode: r.mode, source: routeSource(waf.settings, r.route), apply, lastReported };
	});
	const sources = new Set(routes.map((r) => r.source));
	return {
		effective: app.waf.status,
		source: sources.size === 1 ? routes[0].source : null,
		apply: APPLY_ORDER.find((state) => routes.some((r) => r.apply === state)) ?? null,
		lastReported: routes.reduce<string | null>((at, r) => later(at, r.lastReported), null),
		routes,
	};
}

function raspEffective(settings: RaspSettings | undefined, status: CommandRuntimeProtection, fallback?: Pick<RaspSettings, "mode" | "attacks">): RaspEffective {
	if (settings && (!settings.enabled || settings.killSwitch)) return "off";
	if (status === "not_reporting" && !settings) return "none";
	// SHIELD: RASP environment defaults — an app with nothing saved runs the defaults.
	const modes = settings ?? fallback;
	if (modes?.mode === "block") return "block";
	return modes && Object.values(modes.attacks).includes("block") ? "partial" : "monitor";
}

function raspOf(app: ApplicationSecurityApp, inputs: ProtectionInputs): ProtectionRasp | null {
	const { rasp } = inputs;
	if (!rasp || !app.runtime) return null;
	const settings = rasp.settings.get(app.app);
	const activity = inputs.raspActivity.find((a) => a.app === app.app);
	const reporting = app.runtime.status !== "not_reporting" || Boolean(activity);
	const lastReported = later(app.runtime.lastSeen, activity?.lastEvent ?? null);
	const local = activity?.configVersion === "local";
	const source: RaspValueSource | null = local ? "sdk" : settings ? "app" : reporting ? "default" : null;
	const effective = raspEffective(settings, app.runtime.status, rasp.fallback);
	const base = { status: app.runtime.status, effective, source, lastReported };
	if (!reporting) return { ...base, apply: effective === "none" ? null : "not_reachable" };
	if (local) return { ...base, apply: "local" };
	if (!activity?.configVersion) return { ...base, apply: "unconfirmed" };
	if (activity.configVersion === rasp.versions.get(app.app)) return { ...base, apply: "applied" };
	const changed = later(rasp.updatedAt.get(app.app) ?? null, rasp.rulesUpdatedAt);
	return { ...base, apply: after(activity.lastEvent, changed) ? "pending" : "unconfirmed" };
}

const wafLive = (waf: ProtectionWaf | null) =>
	Boolean(waf && waf.effective !== "none" && waf.effective !== "off" && waf.routes.some((r) => r.apply !== "not_reachable" && r.apply !== "not_enrolled"));
const raspLive = (rasp: ProtectionRasp | null) => Boolean(rasp && rasp.effective !== "off" && rasp.effective !== "none" && rasp.apply !== "not_reachable");

function overallOf(waf: ProtectionWaf | null, rasp: ProtectionRasp | null): ProtectionOverall {
	const wafOn = wafLive(waf);
	const raspOn = raspLive(rasp);
	if (wafOn || raspOn) {
		const liveRouteBlocks = wafOn && waf?.routes.some((r) => r.mode === "block" && r.apply !== "not_reachable" && r.apply !== "not_enrolled");
		return liveRouteBlocks || (raspOn && (rasp?.effective === "block" || rasp?.effective === "partial")) ? "block" : "monitor";
	}
	// Configured somewhere but silent is a different problem from nothing being set up.
	const configured = (waf && waf.routes.length > 0 && waf.effective !== "off") || rasp?.apply === "not_reachable";
	return configured ? "not_reporting" : "unprotected";
}

export function buildProtectionApps(inputs: ProtectionInputs): ProtectionApp[] {
	// A route's events may name the app it serves; it reads as that app's numbers.
	const blocked = new Map<string, number>();
	const wouldBlock = new Map<string, number>();
	const add = (map: Map<string, number>, app: string, n: number) => map.set(app, (map.get(app) ?? 0) + n);
	for (const a of inputs.routeActivity) {
		const owner = a.app || a.route;
		add(blocked, owner, a.blocked);
		add(wouldBlock, owner, a.monitored);
	}
	for (const a of inputs.raspActivity) {
		add(blocked, a.app, a.blocked);
		add(wouldBlock, a.app, a.monitored);
	}
	return inputs.apps.map((app) => {
		const waf = wafOf(app, inputs);
		const rasp = raspOf(app, inputs);
		return { app: app.app, overall: overallOf(waf, rasp), waf, rasp, blocked24h: blocked.get(app.app) ?? 0, wouldBlock24h: wouldBlock.get(app.app) ?? 0 };
	});
}

export function protectionTotals(apps: ProtectionApp[]): ProtectionTotals {
	const count = (overall: ProtectionOverall) => apps.filter((a) => a.overall === overall).length;
	const block = count("block");
	const monitor = count("monitor");
	return { protected: block + monitor, monitor, block, notReporting: count("not_reporting"), unprotected: count("unprotected"), blocks24h: apps.reduce((n, a) => n + a.blocked24h, 0) };
}
