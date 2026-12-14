/**
 * @jest-environment node
 */

// SHIELD: Command — what the command view page does with the two summaries:
// request paths, the merged app filter, each app's severity and the filters.

import type { CommandAppHealth, CommandFeedItem, CommandOverview, CommandSecurity } from "@/lib/command/shared";
import {
	ALL_APPS,
	appKey,
	appSeverity,
	commandAppOptions,
	commandPath,
	filterApps,
	filterFeed,
	filterRefs,
	isCommandSeverityFilter,
	meetsSeverity,
	overviewTotalsFor,
	sectionLabels,
	securityTilesFor,
	commandLivePath,
} from "@/lib/command/view";

const app = (over: Partial<CommandAppHealth> = {}): CommandAppHealth => ({
	projectId: "p1",
	projectName: "Alpha",
	app: "checkout",
	openIncidents: 0,
	firingAlerts: 0,
	uptime: "up",
	monitors: { up: 1, down: 0, unknown: 0 },
	openIssues: 0,
	newIssues: 0,
	infrastructure: "ok",
	agent: null,
	...over,
});

const item = (over: Partial<CommandFeedItem> = {}): CommandFeedItem => ({
	id: "i1",
	type: "rasp",
	app: "checkout",
	projectId: "p1",
	projectName: "Alpha",
	databaseConfigId: "db1",
	environment: "production",
	at: "2026-10-30T00:00:00.000Z",
	severity: "critical",
	title: "SQL injection blocked",
	link: "/rasp",
	...over,
});

describe("commandPath", () => {
	it("asks for the window, and the project only when one is chosen", () => {
		expect(commandPath("overview", "24h", null)).toBe("/api/command/overview?window=24h");
		expect(commandPath("security", "1h", "p 1")).toBe("/api/command/security?window=1h&project=p+1");
	});
});

describe("appSeverity", () => {
	it("is critical when the app is down or has an open incident", () => {
		expect(appSeverity(app({ uptime: "down" }))).toBe("critical");
		expect(appSeverity(app({ openIncidents: 2 }))).toBe("critical");
	});

	it("is a warning for firing alerts, new issues or strained infrastructure", () => {
		expect(appSeverity(app({ firingAlerts: 1 }))).toBe("warning");
		expect(appSeverity(app({ newIssues: 3 }))).toBe("warning");
		expect(appSeverity(app({ infrastructure: "strained" }))).toBe("warning");
	});

	it("counts a part the role may not see as nothing", () => {
		expect(appSeverity(app({ openIncidents: null, firingAlerts: null, uptime: null, newIssues: null, infrastructure: null }))).toBe("info");
	});
});

describe("filters", () => {
	it("keeps a severity and everything worse", () => {
		expect(meetsSeverity("info", "all")).toBe(true);
		expect(meetsSeverity("info", "warning")).toBe(false);
		expect(meetsSeverity("critical", "warning")).toBe(true);
		expect(meetsSeverity("warning", "critical")).toBe(false);
		expect(isCommandSeverityFilter("warning")).toBe(true);
		expect(isCommandSeverityFilter("info")).toBe(false);
		expect(isCommandSeverityFilter("__proto__")).toBe(false);
	});

	it("tells the same app name in two projects apart", () => {
		const apps = [app(), app({ projectId: "p2", projectName: "Beta" })];
		expect(filterApps(apps, { app: appKey({ projectId: "p2", app: "checkout" }), severity: "all" })).toEqual([apps[1]]);
		expect(filterApps(apps, { app: ALL_APPS, severity: "all" })).toHaveLength(2);
	});

	it("narrows apps and feed by severity and app together", () => {
		const apps = [app(), app({ app: "search", uptime: "down" })];
		expect(filterApps(apps, { app: ALL_APPS, severity: "critical" }).map((a) => a.app)).toEqual(["search"]);
		const feed = [item(), item({ id: "i2", severity: "info" }), item({ id: "i3", app: "search", severity: "warning" })];
		expect(filterFeed(feed, { app: ALL_APPS, severity: "warning" }).map((i) => i.id)).toEqual(["i1", "i3"]);
		expect(filterFeed(feed, { app: appKey(item()), severity: "all" }).map((i) => i.id)).toEqual(["i1", "i2"]);
	});

	it("narrows top lists by app only", () => {
		const rows = [
			{ projectId: "p1", projectName: "Alpha", app: "checkout", events: 2 },
			{ projectId: "p1", projectName: "Alpha", app: "search", events: 1 },
		];
		expect(filterRefs(rows, appKey(rows[1]))).toEqual([rows[1]]);
		expect(filterRefs(rows, ALL_APPS)).toEqual(rows);
	});
});

describe("commandAppOptions", () => {
	it("merges the apps both summaries name, once each, sorted by project then app", () => {
		const overview = { apps: [app({ app: "search" }), app()] } as CommandOverview;
		const security = {
			feed: [item(), item({ projectId: "p0", projectName: "Aardvark", app: "" })],
			rasp: { topApps: [], topRoutes: [{ projectId: "p2", projectName: "Beta", app: "api", route: "/x", method: "GET", events: 1, blocked: 1 }] },
			aiSecurity: null,
			guard: null,
		} as unknown as CommandSecurity;
		expect(commandAppOptions(overview, security).map((o) => `${o.projectName}/${o.app}`)).toEqual([
			"Aardvark/",
			"Alpha/checkout",
			"Alpha/search",
			"Beta/api",
		]);
		expect(commandAppOptions(null, null)).toEqual([]);
	});
});

describe("tiles under the app filter", () => {
	const sec = (over: Partial<CommandSecurity> = {}) =>
		({
			rasp: { events: 9, blocked: 5, monitored: 4, byAttack: [], topApps: [], topRoutes: [] },
			guard: { events: 3, byOutcome: { blocked: 3, redacted: 0, warned: 0, warnedSent: 0, allowed: 0 }, topApps: [] },
			aiSecurity: { events: 1, enforced: 1, byCheck: [], topApps: [] },
			analyst: { open: 2, bySeverity: { critical: 1, warning: 1, info: 0 } },
			feed: [],
			byApp: [{ projectId: "p1", projectName: "Alpha", app: "checkout", rasp: { events: 4, blocked: 4, monitored: 0 }, guard: null, aiSecurity: { events: 1, enforced: 1 } }],
			byAppTruncated: false,
			projects: [{ projectId: "p1", projectName: "Alpha", environments: 1, status: "ok", partial: false, restricted: ["guard"] }],
			...over,
		}) as unknown as CommandSecurity;

	it("shows the organization's totals for every app", () => {
		const tiles = securityTilesFor(sec(), ALL_APPS);
		expect(tiles.rasp).toEqual({ state: "shown", value: { events: 9, blocked: 5, monitored: 4 } });
		expect(tiles.analyst).toEqual({ state: "shown", value: { open: 2, critical: 1, warning: 1 } });
	});

	it("shows one app's own counts, hides a part its project may not see, and says analyst findings are not per app", () => {
		const tiles = securityTilesFor(sec(), appKey({ projectId: "p1", app: "checkout" }));
		expect(tiles.rasp).toEqual({ state: "shown", value: { events: 4, blocked: 4, monitored: 0 } });
		expect(tiles.guard).toEqual({ state: "hidden" });
		expect(tiles.aiSecurity).toEqual({ state: "shown", value: { events: 1, enforced: 1 } });
		expect(tiles.analyst).toEqual({ state: "notPerApp" });
	});

	it("counts an unlisted app as zero, or unknown when the list was cut short", () => {
		const key = appKey({ projectId: "p2", app: "quiet" });
		expect(securityTilesFor(sec(), key).rasp).toEqual({ state: "shown", value: { events: 0, blocked: 0, monitored: 0 } });
		expect(securityTilesFor(sec({ byAppTruncated: true }), key).rasp).toEqual({ state: "unknown" });
		expect(securityTilesFor(sec({ rasp: null }), key).rasp).toEqual({ state: "hidden" });
	});

	it("says unknown, not zero, for an app whose project did not answer", () => {
		const data = sec({ byApp: [], projects: [{ projectId: "p2", projectName: "Beta", environments: 1, status: "unavailable", partial: false, restricted: [] }] } as Partial<CommandSecurity>);
		const tiles = securityTilesFor(data, appKey({ projectId: "p2", app: "quiet" }));
		expect(tiles.rasp).toEqual({ state: "unknown" });
		expect(tiles.guard).toEqual({ state: "unknown" });
		expect(tiles.aiSecurity).toEqual({ state: "unknown" });
	});

	it("says unknown for a part whose per-app counts were cut short, listed or not", () => {
		const data = sec({ byAppIncomplete: ["rasp"] } as Partial<CommandSecurity>);
		expect(securityTilesFor(data, appKey({ projectId: "p1", app: "checkout" })).rasp).toEqual({ state: "unknown" });
		expect(securityTilesFor(data, appKey({ projectId: "p2", app: "quiet" })).rasp).toEqual({ state: "unknown" });
		expect(securityTilesFor(data, appKey({ projectId: "p1", app: "checkout" })).aiSecurity).toEqual({ state: "shown", value: { events: 1, enforced: 1 } });
	});

	it("uses the app's health row for the health tiles, without organization-wide alerts", () => {
		const data = { totals: { apps: 7 }, apps: [app({ openIncidents: 2, firingAlerts: 1, uptime: "down", monitors: { up: 0, down: 2, unknown: 0 } })] } as unknown as CommandOverview;
		expect(overviewTotalsFor(data, ALL_APPS)).toBe(data.totals);
		expect(overviewTotalsFor(data, appKey(app()))).toMatchObject({ apps: 1, openIncidents: 2, firingAlerts: 1, organisationAlerts: 0, appsDown: 1, monitorsDown: 2 });
		expect(overviewTotalsFor(data, appKey({ projectId: "p9", app: "x" }))).toBeNull();
		expect(overviewTotalsFor(null, ALL_APPS)).toBeNull();
	});
});

describe("paths and labels", () => {
	it("builds the live and logs paths", () => {
		expect(commandLivePath(null)).toBe("/api/command/live");
		expect(commandLivePath("p 1")).toBe("/api/command/live?project=p+1");
		expect(commandPath("logs", "7d", "p1", "critical")).toBe("/api/command/logs?window=7d&severity=critical&project=p1");
	});

	it("names restricted parts by label, and an unknown key as is", () => {
		expect(sectionLabels(["ai_security", "new_part"], { ai_security: "AI app security" })).toBe("AI app security, new_part");
	});
});
