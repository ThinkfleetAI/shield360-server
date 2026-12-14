// SHIELD: Command — what the command view page does with the two summaries:
// build the request paths, merge the apps both name into one filter, rank
// each app's health and narrow everything to the chosen app and severity.
//
// Pure and client-safe. The server decides what the caller may see; this only
// narrows what came back.

import type {
	CommandAppHealth,
	CommandAppProtection,
	CommandAppRef,
	CommandAppSecurity,
	CommandFeedItem,
	CommandLiveConnection,
	CommandLogItem,
	CommandOverview,
	CommandOverviewTotals,
	CommandProjectStatus,
	CommandSecurity,
	CommandSeverity,
	CommandWindow,
} from "@/lib/command/shared";

/** How often the page asks again while it is visible. */
export const COMMAND_POLL_MS = 30_000;
/** The longest wait between attempts after repeated failures. */
export const COMMAND_MAX_BACKOFF_MS = 5 * 60_000;

export type CommandSeverityFilter = "all" | "warning" | "critical";
export const COMMAND_SEVERITY_FILTERS: readonly CommandSeverityFilter[] = ["all", "warning", "critical"];
export const isCommandSeverityFilter = (value: unknown): value is CommandSeverityFilter =>
	typeof value === "string" && (COMMAND_SEVERITY_FILTERS as readonly string[]).includes(value);

/** The value of the app filter that keeps every app. */
export const ALL_APPS = "";

const RANK: Record<CommandSeverity, number> = { info: 0, warning: 1, critical: 2 };

export function commandPath(part: "overview" | "security" | "logs" | "behavior", window: CommandWindow, projectId: string | null, severity?: CommandSeverityFilter): string {
	const query = new URLSearchParams({ window });
	if (severity) query.set("severity", severity);
	if (projectId) query.set("project", projectId);
	return `/api/command/${part}?${query.toString()}`;
}

/** Live connections have their own fixed window. */
export const commandLivePath = (projectId: string | null) => (projectId ? `/api/command/live?${new URLSearchParams({ project: projectId }).toString()}` : "/api/command/live");

/** An agent's page. */
export const agentPath = (agentKey: string) => `/agents/${encodeURIComponent(agentKey)}`;

/** One app of one project; the same app name in two projects is two apps. */
export const appKey = (ref: Pick<CommandAppRef, "projectId" | "app">) => `${ref.projectId}\u0000${ref.app}`;

export type CommandAppOption = CommandAppRef & { key: string };

/** Every app either summary names, sorted by project then app, once each. */
export function commandAppOptions(overview: CommandOverview | null, security: CommandSecurity | null): CommandAppOption[] {
	const refs: CommandAppRef[] = [
		...(overview?.apps ?? []),
		...(security?.feed ?? []),
		...(security?.rasp?.topApps ?? []),
		...(security?.rasp?.topRoutes ?? []),
		...(security?.aiSecurity?.topApps ?? []),
		...(security?.guard?.topApps ?? []),
	];
	const byKey = new Map<string, CommandAppOption>();
	for (const ref of refs) {
		const key = appKey(ref);
		if (!byKey.has(key)) byKey.set(key, { key, projectId: ref.projectId, projectName: ref.projectName, app: ref.app });
	}
	return [...byKey.values()].sort(
		(a, b) => a.projectName.localeCompare(b.projectName) || a.app.localeCompare(b.app) || a.projectId.localeCompare(b.projectId)
	);
}

/**
 * How bad one app looks: down or with an open incident is critical; firing
 * alerts, new issues or strained infrastructure is a warning; anything else
 * is info. A part the caller may not see (null) counts as nothing.
 */
export function appSeverity(app: CommandAppHealth): CommandSeverity {
	if (app.uptime === "down" || (app.openIncidents ?? 0) > 0) return "critical";
	if ((app.firingAlerts ?? 0) > 0 || (app.newIssues ?? 0) > 0 || app.infrastructure === "strained") return "warning";
	return "info";
}

export const meetsSeverity = (severity: CommandSeverity, filter: CommandSeverityFilter) =>
	filter === "all" || RANK[severity] >= RANK[filter];

const matchesApp = (ref: Pick<CommandAppRef, "projectId" | "app">, app: string) => app === ALL_APPS || appKey(ref) === app;

export type CommandFilters = { app: string; severity: CommandSeverityFilter };

export const filterApps = (apps: CommandAppHealth[], filters: CommandFilters) =>
	apps.filter((a) => matchesApp(a, filters.app) && meetsSeverity(appSeverity(a), filters.severity));

export const filterFeed = (feed: CommandFeedItem[], filters: CommandFilters) =>
	feed.filter((item) => matchesApp(item, filters.app) && meetsSeverity(item.severity, filters.severity));

/** Rows of a top-N list (apps or routes) for the chosen app; severity does not apply to counts. */
export const filterRefs = <T extends CommandAppRef>(rows: T[], app: string) => rows.filter((row) => matchesApp(row, app));

export const filterLive = (rows: CommandLiveConnection[], app: string) => rows.filter((row) => matchesApp(row, app));

export const filterLogs = (items: CommandLogItem[], app: string) => items.filter((item) => matchesApp(item, app));

/**
 * The health tiles for the chosen app: its own row, or the organization's
 * totals when every app is shown. Null when the app has no health row (it
 * appears only in security, or fell past the row limit): then the tiles show
 * nothing rather than a wrong number. Organization-wide alerts belong to no
 * app and are left out under an app filter.
 */
export function overviewTotalsFor(data: CommandOverview | null, app: string): CommandOverviewTotals | null {
	if (!data) return null;
	if (app === ALL_APPS) return data.totals;
	const row = data.apps.find((a) => appKey(a) === app);
	if (!row) return null;
	return {
		projects: 1,
		unavailableProjects: 0,
		apps: 1,
		openIncidents: row.openIncidents ?? 0,
		firingAlerts: row.firingAlerts ?? 0,
		organisationAlerts: 0,
		appsDown: row.uptime === "down" ? 1 : 0,
		monitorsDown: row.monitors?.down ?? 0,
		openIssues: row.openIssues ?? 0,
		newIssues: row.newIssues ?? 0,
		strainedApps: row.infrastructure === "strained" ? 1 : 0,
	};
}

/**
 * One security tile's value for the chosen app: `hidden` where the caller may
 * not see that part (in no project, or not in the app's project), `unknown`
 * when the app is past the per-app limit, otherwise the counts (zero when the
 * app had no events).
 */
export type TileValue<T> = { state: "shown"; value: T } | { state: "hidden" } | { state: "unknown" };

export type CommandSecurityTiles = {
	rasp: TileValue<{ events: number; blocked: number; monitored: number }>;
	guard: TileValue<{ blocked: number; redacted: number; warned: number }>;
	aiSecurity: TileValue<{ events: number; enforced: number }>;
	/** Analyst findings belong to no app: `notPerApp` under an app filter. */
	analyst: TileValue<{ open: number; critical: number; warning: number }> | { state: "notPerApp" };
};

const shown = <T,>(value: T): TileValue<T> => ({ state: "shown", value });
const HIDDEN = { state: "hidden" } as const;
const UNKNOWN = { state: "unknown" } as const;

export function securityTilesFor(data: CommandSecurity, app: string): CommandSecurityTiles {
	if (app === ALL_APPS) {
		return {
			rasp: data.rasp ? shown({ events: data.rasp.events, blocked: data.rasp.blocked, monitored: data.rasp.monitored }) : HIDDEN,
			guard: data.guard ? shown({ blocked: data.guard.byOutcome.blocked, redacted: data.guard.byOutcome.redacted, warned: data.guard.byOutcome.warned }) : HIDDEN,
			aiSecurity: data.aiSecurity ? shown({ events: data.aiSecurity.events, enforced: data.aiSecurity.enforced }) : HIDDEN,
			analyst: data.analyst
				? shown({ open: data.analyst.open, critical: data.analyst.bySeverity.critical, warning: data.analyst.bySeverity.warning })
				: HIDDEN,
		};
	}
	const row: CommandAppSecurity | undefined = (data.byApp ?? []).find((r) => appKey(r) === app);
	const projectId = app.split("\u0000")[0];
	const status: CommandProjectStatus | undefined = data.projects.find((p) => p.projectId === projectId);
	const restricted = new Set(status?.restricted ?? []);
	// The app's project did not answer: its counts are missing, not zero.
	const unavailable = status?.status === "unavailable";
	const incomplete = new Set<string>(data.byAppIncomplete ?? []);
	const part = <K extends "rasp" | "guard" | "aiSecurity", T>(key: K, section: string, whole: unknown, zero: T, pick: (r: NonNullable<CommandAppSecurity[K]>) => T): TileValue<T> => {
		if (!whole || restricted.has(section)) return HIDDEN;
		if (unavailable || incomplete.has(section)) return UNKNOWN;
		if (row) return row[key] ? shown(pick(row[key] as NonNullable<CommandAppSecurity[K]>)) : HIDDEN;
		return data.byAppTruncated ? UNKNOWN : shown(zero);
	};
	return {
		rasp: part("rasp", "rasp", data.rasp, { events: 0, blocked: 0, monitored: 0 }, (r) => ({ events: r.events, blocked: r.blocked, monitored: r.monitored })),
		guard: part("guard", "guard", data.guard, { blocked: 0, redacted: 0, warned: 0 }, (r) => ({ blocked: r.blocked, redacted: r.redacted, warned: r.warned })),
		aiSecurity: part("aiSecurity", "ai_security", data.aiSecurity, { events: 0, enforced: 0 }, (r) => ({ events: r.events, enforced: r.enforced })),
		analyst: { state: "notPerApp" },
	};
}

/** A project note's restricted parts, by their labels; a key without one shows as is. */
export const sectionLabels = (keys: string[], labels: Record<string, string>) => keys.map((k) => labels[k] ?? k).join(", ");

// ------------------------------------------------- SHIELD: Command center

/**
 * One row of the apps grid: an app's health, security counts and protection
 * together. Any part is null where it is unknown: health when telemetry does
 * not name the app, security when it had no events, protection when the
 * caller cannot see runtime protection in its project.
 */
export type CommandAppRow = CommandAppRef & {
	key: string;
	health: CommandAppHealth | null;
	security: CommandAppSecurity | null;
	protection: CommandAppProtection | null;
	severity: CommandSeverity;
	/** Runtime protection or AI security saw attacks in the window. */
	underAttack: boolean;
	/** Neither runtime protection nor the AI guard is on: known only where protection is visible. */
	unprotected: boolean;
	/** Attacks went through in monitor mode and wait for a person. */
	needsDecision: boolean;
	attention: boolean;
};

export type CommandAppView = "all" | "attention" | "unprotected" | "attacked";
export const COMMAND_APP_VIEWS: readonly CommandAppView[] = ["all", "attention", "unprotected", "attacked"];

const unprotectedOf = (p: CommandAppProtection | null) =>
	Boolean(p) && (p!.runtime === "not_reporting" || p!.runtime === "off") && p!.guard !== "enforcing";

/** Every app either summary names, with protection filled in where it is visible; worst first. */
export function commandAppRows(overview: CommandOverview | null, security: CommandSecurity | null): CommandAppRow[] {
	const rows = new Map<string, CommandAppRow>();
	const row = (ref: CommandAppRef) => {
		const key = appKey(ref);
		let r = rows.get(key);
		if (!r) {
			r = { projectId: ref.projectId, projectName: ref.projectName, app: ref.app, key, health: null, security: null, protection: null, severity: "info", underAttack: false, unprotected: false, needsDecision: false, attention: false };
			rows.set(key, r);
		}
		return r;
	};
	for (const health of overview?.apps ?? []) row(health).health = health;
	for (const counts of security?.byApp ?? []) row(counts).security = counts;
	for (const p of security?.protection ?? []) row(p).protection = p;
	const visible = new Set(security?.protection ? security.protectionProjects : []);
	// SHIELD: apps that need attention, then what belongs to the project as a whole, then the rest.
	const order = (r: CommandAppRow) => (!r.app ? 1 : r.attention ? 0 : 2);
	return Array.from(rows.values())
		.map((r) => {
			// Apps of a project where protection is visible that reported neither way: not
			// reporting. SHIELD: a coding tool runs no SDK, so it has no such status at all.
			const protection =
				r.protection ?? (visible.has(r.projectId) && r.app && !r.health?.agent?.coding ? { projectId: r.projectId, projectName: r.projectName, app: r.app, runtime: "not_reporting" as const, runtimeLastSeen: null, guard: "not_reporting" as const, guardLastSeen: null } : null);
			const attacks = (r.security?.rasp?.events ?? 0) + (r.security?.aiSecurity?.events ?? 0);
			const needsDecision = (r.security?.rasp?.monitored ?? 0) > 0;
			const unprotected = unprotectedOf(protection);
			const health = r.health ? appSeverity(r.health) : "info";
			const severity: CommandSeverity = health === "critical" || needsDecision ? "critical" : health === "warning" || attacks > 0 || unprotected ? "warning" : "info";
			return { ...r, protection, severity, underAttack: attacks > 0, unprotected, needsDecision, attention: severity !== "info" };
		})
		.sort((a, b) => order(a) - order(b) || RANK[b.severity] - RANK[a.severity] || a.projectName.localeCompare(b.projectName) || a.app.localeCompare(b.app));
}

export function filterAppRows(rows: CommandAppRow[], view: CommandAppView, filters: CommandFilters): CommandAppRow[] {
	return rows.filter(
		(r) =>
			matchesApp(r, filters.app) &&
			meetsSeverity(r.severity, filters.severity) &&
			(view === "all" || (view === "attention" && r.attention) || (view === "unprotected" && r.unprotected) || (view === "attacked" && r.underAttack))
	);
}

/** How many apps each view holds, for the chips. */
export function appViewCounts(rows: CommandAppRow[], filters: CommandFilters): Record<CommandAppView, number> {
	return Object.fromEntries(COMMAND_APP_VIEWS.map((v) => [v, filterAppRows(rows, v, filters).length])) as Record<CommandAppView, number>;
}

/**
 * The threat map: what the security summary saw, by OWASP category — the Top
 * 10 for LLM applications (2025) and the web Top 10 (2021). Each category
 * lists the attack types, AI security checks or guard outcomes that count
 * toward it, and where its events are worked.
 */
export type ThreatCategory = { id: string; family: "llm" | "web" | "own"; source: "rasp" | "ai_security" | "guard"; keys: readonly string[]; link: string };

export const THREAT_CATEGORIES: readonly ThreatCategory[] = [
	{ id: "LLM01", family: "llm", source: "ai_security", keys: ["indirect_injection", "jailbreak"], link: "/compliance/prompt-injection" },
	{ id: "LLM02", family: "llm", source: "guard", keys: ["blocked", "redacted", "warned"], link: "/compliance/data-protection" },
	{ id: "LLM05", family: "llm", source: "ai_security", keys: ["output"], link: "/agents" },
	{ id: "LLM06", family: "llm", source: "ai_security", keys: ["tool_permission", "mcp"], link: "/agents" },
	{ id: "LLM08", family: "llm", source: "ai_security", keys: ["rag"], link: "/agents" },
	{ id: "LLM10", family: "llm", source: "ai_security", keys: ["limits"], link: "/agents" },
	{ id: "A01", family: "web", source: "rasp", keys: ["path_traversal", "file_write"], link: "/compliance/rasp-decisions" },
	{ id: "A03", family: "web", source: "rasp", keys: ["sql_injection", "nosql_injection", "command_injection", "shell_spawn", "code_injection", "xss"], link: "/compliance/rasp-decisions" },
	{ id: "A05", family: "web", source: "rasp", keys: ["xxe", "baseline"], link: "/compliance/rasp-decisions" },
	{ id: "A06", family: "web", source: "rasp", keys: ["virtual_patch"], link: "/compliance/rasp-decisions" },
	{ id: "A08", family: "web", source: "rasp", keys: ["deserialization"], link: "/compliance/rasp-decisions" },
	{ id: "A10", family: "web", source: "rasp", keys: ["ssrf", "outbound"], link: "/compliance/rasp-decisions" },
	{ id: "CUSTOM", family: "own", source: "rasp", keys: ["custom_rule", "deception"], link: "/compliance/rasp-decisions" },
];

/** Events per category; null where the caller cannot see the part it counts. */
export function threatCounts(security: CommandSecurity): { category: ThreatCategory; events: number | null }[] {
	const rasp = new Map((security.rasp?.byAttack ?? []).map((a) => [a.attack, a.events]));
	const ai = new Map((security.aiSecurity?.byCheck ?? []).map((c) => [c.check, c.events]));
	const g = security.guard?.byOutcome;
	const guard = new Map<string, number>(g ? [["blocked", g.blocked], ["redacted", g.redacted], ["warned", g.warned + g.warnedSent]] : []);
	return THREAT_CATEGORIES.map((category) => {
		const part = category.source === "rasp" ? security.rasp : category.source === "ai_security" ? security.aiSecurity : security.guard;
		if (!part) return { category, events: null };
		const counts = category.source === "rasp" ? rasp : category.source === "ai_security" ? ai : guard;
		return { category, events: category.keys.reduce((n, key) => n + (counts.get(key) ?? 0), 0) };
	});
}
