// SHIELD: Command — the organization-wide summary: what its API answers.
//
// Pure and client-safe, so the page can share the types and the window list.
// Counts and labels only: never a snippet, an input, a prompt, a person or a
// computer. The one exception is recent logs, whose short message is what the
// Logs page already shows the same role in that project.

export const COMMAND_WINDOWS = { "1h": 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000 } as const;
export type CommandWindow = keyof typeof COMMAND_WINDOWS;
export const DEFAULT_COMMAND_WINDOW: CommandWindow = "24h";

export const isCommandWindow = (value: unknown): value is CommandWindow =>
	typeof value === "string" && Object.prototype.hasOwnProperty.call(COMMAND_WINDOWS, value);

/** The parts of the overview, each behind its own page's permission in each project. */
export type CommandOverviewSection = "incidents" | "alerts" | "uptime" | "issues" | "infrastructure";
/** The parts of the security summary, each behind its own page's permission in each project. */
export type CommandSecuritySection = "rasp" | "guard" | "ai_security" | "analyst";
/** Live connections and recent logs, each behind its own page's permission in each project. */
export type CommandActivitySection = "live" | "logs";
/** Every part a project status can name as restricted; the page shows each by its label. */
export type CommandSection = CommandOverviewSection | CommandSecuritySection | CommandActivitySection;
export const COMMAND_SECTIONS: readonly CommandSection[] = [
	"incidents",
	"alerts",
	"uptime",
	"issues",
	"infrastructure",
	"rasp",
	"guard",
	"ai_security",
	"analyst",
	"live",
	"logs",
];

export type CommandSeverity = "info" | "warning" | "critical";

/**
 * One project the summary read (or tried to). `unavailable`: it did not
 * answer in time or failed, and its numbers are missing from the totals.
 * `partial`: it answered, but an optional part (infrastructure) did not.
 * `restricted`: parts the caller's role may not see in this project.
 */
export type CommandProjectStatus = {
	projectId: string;
	projectName: string;
	/** Data sources (environments) of the project the caller may read. */
	environments: number;
	status: "ok" | "unavailable";
	partial: boolean;
	restricted: string[];
};

// ----------------------------------------------------------------- overview

export type CommandUptime = "up" | "down" | "unknown";
export type CommandInfrastructure = "ok" | "strained";

/**
 * Where an app's page is: its agent key (/agents/[agentKey]) and the
 * environment (database config) it was last seen in, which the page switches
 * to before opening it.
 */
export type CommandAgentLink = {
	agentKey: string;
	databaseConfigId: string;
	environment: string;
	/** SHIELD: a coding tool (Claude Code, Codex), not an app an SDK runs in: runtime protection does not apply to it. */
	coding?: boolean;
};

/**
 * One app (service.name) of one project. `app` is "" for what names no app.
 * A field is null when the caller may not see that part in this project, or
 * (uptime, infrastructure) when nothing reports it.
 */
export type CommandAppHealth = {
	projectId: string;
	projectName: string;
	app: string;
	openIncidents: number | null;
	firingAlerts: number | null;
	uptime: CommandUptime | null;
	monitors: { up: number; down: number; unknown: number } | null;
	openIssues: number | null;
	/** Issues first seen within the window. */
	newIssues: number | null;
	infrastructure: CommandInfrastructure | null;
	/** Its agent page, when the caller may view agents there and the app is a known agent; null otherwise. */
	agent: CommandAgentLink | null;
};

export type CommandOverviewTotals = {
	projects: number;
	unavailableProjects: number;
	apps: number;
	openIncidents: number;
	/** Firing alerts of the projects, plus the organization-wide ones when no project filter is set. */
	firingAlerts: number;
	/**
	 * Firing alerts that belong to no project (organization-wide); 0 under a
	 * project filter or without permission to view alerts; null when they
	 * could not be read in time (then not in `firingAlerts` either).
	 */
	organisationAlerts: number | null;
	appsDown: number;
	monitorsDown: number;
	openIssues: number;
	newIssues: number;
	strainedApps: number;
};

export type CommandOverview = {
	window: CommandWindow;
	generatedAt: string;
	totals: CommandOverviewTotals;
	/** Worst first: down, then incidents, alerts, new and open issues. */
	apps: CommandAppHealth[];
	/** More apps than `apps` holds; totals still count them all. */
	appsTruncated: boolean;
	/** Some per-app alert counts cover only each project's latest firing alerts. */
	alertsTruncated: boolean;
	projects: CommandProjectStatus[];
};

// ----------------------------------------------------------------- security

export type CommandAppRef = { projectId: string; projectName: string; app: string };

export type CommandRaspSummary = {
	events: number;
	blocked: number;
	monitored: number;
	byAttack: { attack: string; label: string; events: number; blocked: number; monitored: number }[];
	topApps: (CommandAppRef & { events: number; blocked: number; monitored: number })[];
	topRoutes: (CommandAppRef & { route: string; method: string; events: number; blocked: number })[];
};

export type CommandAiSecuritySummary = {
	events: number;
	/** Stopped or changed by the check (blocked, denied, stripped, redacted, dropped). */
	enforced: number;
	byCheck: { check: string; label: string; events: number; enforced: number }[];
	topApps: (CommandAppRef & { events: number; enforced: number })[];
};

export type CommandGuardSummary = {
	events: number;
	byOutcome: { blocked: number; redacted: number; warned: number; warnedSent: number; allowed: number };
	topApps: (CommandAppRef & { events: number; blocked: number })[];
};

export type CommandAnalystSummary = {
	open: number;
	bySeverity: { critical: number; warning: number; info: number };
};

/**
 * One app's security counts, so the tiles can follow the app filter. A part
 * is null when the caller may not see it in the app's project. Analyst
 * findings belong to no app and are not here.
 */
export type CommandAppSecurity = CommandAppRef & {
	rasp: { events: number; blocked: number; monitored: number } | null;
	guard: { events: number; blocked: number; redacted: number; warned: number } | null;
	aiSecurity: { events: number; enforced: number } | null;
};

/** SHIELD: Command center — runtime protection as the app last reported it (lib/command/protection.ts). */
export type CommandRuntimeProtection = "blocking" | "monitoring" | "off" | "not_reporting";
/** SHIELD: Command center — the AI guard as the app's SDK last reported it. */
export type CommandGuardProtection = "enforcing" | "not_enforcing" | "not_reporting";

/** SHIELD: Command center — whether one app is protected. Names, statuses and times only. */
export type CommandAppProtection = CommandAppRef & {
	runtime: CommandRuntimeProtection;
	/** ISO 8601: the SDK's last runtime protection report in the last 24 hours, or null. */
	runtimeLastSeen: string | null;
	guard: CommandGuardProtection;
	guardLastSeen: string | null;
};

export type CommandFeedType = "rasp" | "guard" | "ai_security" | "analyst";

/**
 * One item of the merged feed. The link is a path in the app; it opens in the
 * project that is current, so the page switches to `projectId` (and
 * `databaseConfigId`) before following it.
 */
export type CommandFeedItem = {
	id: string;
	type: CommandFeedType;
	app: string;
	projectId: string;
	projectName: string;
	databaseConfigId: string;
	environment: string;
	/** ISO 8601, UTC. */
	at: string;
	severity: CommandSeverity;
	title: string;
	link: string;
};

export type CommandSecurity = {
	window: CommandWindow;
	generatedAt: string;
	/** Null when the caller may see that part in none of the projects. */
	rasp: CommandRaspSummary | null;
	aiSecurity: CommandAiSecuritySummary | null;
	guard: CommandGuardSummary | null;
	analyst: CommandAnalystSummary | null;
	/** The latest items across the parts the caller may see, newest first. */
	feed: CommandFeedItem[];
	/** Per-app counts, busiest first; an app with no events in the window is not listed. */
	byApp: CommandAppSecurity[];
	/** More apps had events than `byApp` holds; an unlisted app's counts are unknown. */
	byAppTruncated: boolean;
	/**
	 * Parts whose per-app counts are incomplete: an environment returned as
	 * many grouped rows as that part reads, so some apps (or some of an app's
	 * rows) may be missing. Every app's count of such a part is unknown.
	 */
	byAppIncomplete: CommandSecuritySection[];
	/**
	 * SHIELD: Command center — each app's protection, from the projects where
	 * the caller may see runtime protection (`protectionProjects`); null when
	 * that is none. An app of such a project that is not listed reported
	 * neither way and has no settings: not reporting.
	 */
	protection: CommandAppProtection[] | null;
	protectionProjects: string[];
	projects: CommandProjectStatus[];
};

// --------------------------------------------------------- live connections

/** The live window: what is happening now, whatever the page's window. */
export const COMMAND_LIVE_WINDOW = "15m" as const;

/**
 * One connection of an agent (an SDK-instrumented app) to what it reached —
 * a model, tool, database, host, AI service or another agent — as Live
 * traffic draws it. Names and counts only.
 */
export type CommandLiveConnection = CommandAppRef & {
	id: string;
	databaseConfigId: string;
	environment: string;
	agentKey: string;
	kind: string;
	target: string;
	calls: number;
	errors: number;
	/** ISO 8601, UTC. */
	lastSeenAt: string;
};

export type CommandLive = {
	window: typeof COMMAND_LIVE_WINDOW;
	generatedAt: string;
	totals: { agents: number; targets: number; connections: number; calls: number; errors: number };
	/** Busiest first. */
	connections: CommandLiveConnection[];
	connectionsTruncated: boolean;
	/** An environment had more connections than are read: the totals are a floor. */
	totalsCapped: boolean;
	/** False when the caller may see live connections in none of the projects. */
	visible: boolean;
	projects: CommandProjectStatus[];
};

// ------------------------------------------------------------- recent logs

/**
 * One recent log record. The message is cut short and kept to one line; the
 * link opens the full record, after the page switches to `projectId` and
 * `databaseConfigId`.
 */
export type CommandLogItem = {
	id: string;
	projectId: string;
	projectName: string;
	databaseConfigId: string;
	environment: string;
	app: string;
	/** ISO 8601, UTC. */
	at: string;
	severity: CommandSeverity;
	/** As the app sent it (ERROR, warn, …). */
	level: string;
	message: string;
	link: string;
};

export type CommandLogs = {
	window: CommandWindow;
	generatedAt: string;
	/** The least severity returned: all, warning (and worse) or critical (errors and worse). */
	severity: "all" | "warning" | "critical";
	/** Newest first. */
	items: CommandLogItem[];
	/** More records matched than `items` holds. */
	truncated: boolean;
	/** False when the caller may see logs in none of the projects. */
	visible: boolean;
	projects: CommandProjectStatus[];
};
