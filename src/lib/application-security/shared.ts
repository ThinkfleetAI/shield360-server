import type { CommandGuardProtection, CommandRuntimeProtection } from "@/lib/command/shared";
import { routeWafOverride, type EdgeWafMode, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import type { AppAliases } from "@/lib/security/app-aliases";

// SHIELD: Application security — the shapes the apps list, one app's page and
// their route share, and the rule that turns Edge's settings into one WAF
// status per app. Pure and client-safe.
//
// A route's effective mode is what Edge last reported on its events, because
// that is what actually ran: an instance that is not enrolled never receives
// the console's settings. Without a report the console's setting stands in
// (the route's own, else the defaults), and with neither it is unknown (null).
// A route the console switched off counts as off.
//
// None of it claims protection without a report: a route Edge has not reported
// on for 24 hours is not reporting, whatever its mode, as runtime protection is.
// These pages only show this; every setting lives on /waf-rasp.

export const APP_SECURITY_PARTS = ["runtime", "waf", "vulnerabilities", "code"] as const;
export type AppSecurityPart = (typeof APP_SECURITY_PARTS)[number];

export const APP_SECURITY_TABS = ["overview", "detections", "logs", "vulnerabilities", "code", "protection"] as const;
export type AppSecurityTab = (typeof APP_SECURITY_TABS)[number];
export const appSecurityTab = (value: string | null | undefined): AppSecurityTab =>
	(APP_SECURITY_TABS as readonly string[]).includes(value ?? "") ? (value as AppSecurityTab) : "overview";

/** Where this app's WAF and runtime protection are configured. */
export const wafRaspHref = (app: string) => `/waf-rasp?app=${encodeURIComponent(app)}`;

/** One app's page, on a tab. */
export const appSecurityHref = (app: string, tab: AppSecurityTab = "overview") =>
	`/application-security/${encodeURIComponent(app)}${tab === "overview" ? "" : `?tab=${tab}`}`;

export type AppWafMode = EdgeWafMode | "off";

export type AppWafRoute = {
	route: string;
	/** What applies, as far as anyone can tell; null: set on the instance and never reported. */
	mode: AppWafMode | null;
	/** What the console set; null: left to the instance's own file. */
	configured: AppWafMode | null;
	/** What Edge last reported on this route's events; null: no event in the window. */
	reported: EdgeWafMode | null;
	/** Edge served this route, or an instance listing it checked in, in the last 24 hours. */
	reporting: boolean;
	/** The route's last request through Edge, as ISO 8601, when there was one in the window. */
	lastSeen: string | null;
};

/** none: no Edge route serves the app. not_reporting: routes exist, none reported in 24 hours. unknown: reporting, but no mode is known. */
export type AppWafStatus = "block" | "monitor" | "mixed" | "off" | "unknown" | "not_reporting" | "none";

export type AppWaf = { status: AppWafStatus; routes: AppWafRoute[] };

export type ApplicationSecurityApp = {
	app: string;
	/** Its page under Agents, when telemetry knows it. */
	agentKey: string | null;
	/** Each part is null where the caller's role cannot read it, or it could not be read. */
	runtime: { status: CommandRuntimeProtection; lastSeen: string | null } | null;
	guard: { status: CommandGuardProtection; lastSeen: string | null } | null;
	waf: AppWaf | null;
	vulnerabilities: { open: number; reappeared: number } | null;
	code: { open: number; p1: number; secrets: number } | null;
	/** The agent identity linked to this app, which the kill switch acts on. */
	agent: { id: string; name: string; profile: { killedAt: string | null } | null } | null;
	/**
	 * SHIELD: app identity — every name and Edge route this app goes by
	 * (lib/security/app-aliases.ts), so its page shows records under any of them
	 * and labels those it shares with other apps. Always set by the route.
	 */
	aliases?: AppAliases;
};

export type ApplicationSecurityList = {
	apps: ApplicationSecurityApp[];
	/** Parts this role cannot read. */
	restricted: AppSecurityPart[];
	/** Parts that did not come back: their cells say so, the rest still answer. */
	unavailable: AppSecurityPart[];
	/** More open code findings than were counted (they are counted worst first). */
	codeTruncated: boolean;
	/** May pull an agent's kill switch; the route checks again. */
	canContain: boolean;
	generatedAt: string;
};

export function configuredRouteMode(settings: EdgeWafSettings, route: string): AppWafMode | null {
	// As Edge applies it: a route with values of its own does not read the defaults.
	const applied = routeWafOverride(settings, route) ?? settings.defaults;
	if (applied.enabled === false) return "off";
	return applied.mode ?? null;
}

export function appWafRoute(settings: EdgeWafSettings, route: string, reportedMode: string | undefined, activity: { reporting: boolean; lastSeen: string | null }): AppWafRoute {
	const configured = configuredRouteMode(settings, route);
	const reported = reportedMode === "block" || reportedMode === "monitor" ? reportedMode : null;
	return { route, mode: configured === "off" ? "off" : reported ?? configured, configured, reported, ...activity };
}

export function appWafStatus(routes: AppWafRoute[]): AppWafStatus {
	if (!routes.length) return "none";
	if (!routes.some((r) => r.reporting)) return "not_reporting";
	// A silent route beside reporting ones is a difference, not a match.
	const modes = new Set(routes.map((r) => (r.reporting ? r.mode : "silent")));
	if (modes.size > 1) return "mixed";
	return (Array.from(modes)[0] as AppWafMode | null) ?? "unknown";
}

/** No SDK protection and no reporting Edge in front: nothing is known to stop or even see an attack. A part the caller cannot read never counts. */
export function isUnprotected(app: Pick<ApplicationSecurityApp, "runtime" | "waf">): boolean {
	if (!app.runtime || !app.waf) return false;
	return (app.runtime.status === "off" || app.runtime.status === "not_reporting") && (app.waf.status === "none" || app.waf.status === "off" || app.waf.status === "not_reporting");
}
