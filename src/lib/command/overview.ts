import { firingAlertsByService } from "@/lib/alerts/service";
import { openIncidentsByService } from "@/lib/incidents/store";
import { strainByService, strainQueries } from "@/lib/infrastructure/read";
import { issueCountsByService, type IssueServiceCounts } from "@/lib/issues/store";
import { monitorStatusByService, type MonitorStatusCounts } from "@/lib/uptime/store";
import { COMMAND_LIMITS, eachProject, may, projectStatus, type CommandProject } from "@/lib/command/projects";
import { readConfig, ReadLimiter, type ReadContext } from "@/lib/command/clickhouse";
import { withTimeout } from "@/lib/platform/traffic/organisation";
import { AGENTS_SUMMARY_TABLE } from "@/lib/platform/agents/table-details";
import {
	COMMAND_WINDOWS,
	type CommandAgentLink,
	type CommandAppHealth,
	type CommandInfrastructure,
	type CommandOverview,
	type CommandOverviewSection,
	type CommandUptime,
	type CommandWindow,
} from "@/lib/command/shared";

// SHIELD: Command — the organization-wide health overview: per app of every
// project the caller may read, open incidents, firing alerts, uptime, error
// issues and a small infrastructure flag. Each part comes from the module
// that owns it, read with that project's own scope, and only where the
// caller's role in that project allows its page.

export const OVERVIEW_LIMITS = {
	/** App rows returned; the totals count every app. */
	apps: 500,
	/** App names looked up as agents per environment. */
	agentLookups: 500,
} as const;

/** Who may follow an app row to its agent page: the Agents page's permission. */
export const AGENT_LINK_ACCESS = "observability.read";

/** Each part of the overview and the permission of the page it summarises. */
export const OVERVIEW_SECTION_ACCESS: Record<CommandOverviewSection, string> = {
	incidents: "alerts.read",
	alerts: "alerts.read",
	uptime: "observability.read",
	issues: "observability.read",
	infrastructure: "observability.read",
};

const SECTIONS = Object.keys(OVERVIEW_SECTION_ACCESS) as CommandOverviewSection[];

type ProjectRead = {
	incidents: Map<string, number> | null;
	alerts: { total: number; byService: Map<string, number>; truncated: boolean } | null;
	uptime: Map<string, MonitorStatusCounts> | null;
	issues: Map<string, IssueServiceCounts> | null;
	infrastructure: Map<string, CommandInfrastructure> | null;
	/** Each app's agent page, by app name; null when the caller may not view agents here. */
	agents: Map<string, CommandAgentLink> | null;
	/** An optional part (infrastructure) did not answer. */
	partial: boolean;
};

/**
 * The agent key of each named app, per environment, from the agents summary
 * the Agents page reads: one bounded query per environment, for the app names
 * the project's other parts already returned (bound as a parameter).
 */
export function agentLookupQuery(): string {
	return `
		SELECT service_name AS service, argMax(agent_key, last_seen) AS agent_key, argMax(source, last_seen) AS source, toUnixTimestamp(max(last_seen)) AS last_seen_s
		FROM ${AGENTS_SUMMARY_TABLE} FINAL
		WHERE service_name IN {services:Array(String)}
		GROUP BY service_name
		LIMIT ${OVERVIEW_LIMITS.agentLookups}
	`;
}

/** The app's agent page in the environment it was seen in last. A lookup that fails leaves rows without a link. */
async function agentLinks(project: CommandProject, services: string[], context: ReadContext): Promise<Map<string, CommandAgentLink>> {
	const links = new Map<string, CommandAgentLink & { seen: number }>();
	const names = services.filter(Boolean).slice(0, OVERVIEW_LIMITS.agentLookups);
	if (!names.length) return new Map();
	const results = await Promise.allSettled(
		project.sources.map(async (source) => ({ source, rows: await readConfig(source, agentLookupQuery(), context, { params: { services: names } }) }))
	);
	for (const result of results) {
		if (result.status !== "fulfilled") continue;
		const { source, rows } = result.value;
		for (const row of rows) {
			const service = typeof row.service === "string" ? row.service : "";
			const agentKey = typeof row.agent_key === "string" ? row.agent_key : "";
			const seen = Number(row.last_seen_s) || 0;
			if (!service || !/^[A-Za-z0-9_-]{1,64}$/.test(agentKey)) continue;
			const known = links.get(service);
			if (!known || seen > known.seen) links.set(service, { agentKey, databaseConfigId: source.id, environment: source.environment, seen, ...(row.source === "coding" ? { coding: true } : {}) });
		}
	}
	return new Map(Array.from(links, ([service, { seen: _seen, ...link }]) => [service, link]));
}

export function visibleSections(project: CommandProject): Set<CommandOverviewSection> {
	return new Set(SECTIONS.filter((s) => may(project, OVERVIEW_SECTION_ACCESS[s])));
}

async function readProject(organisationId: string, project: CommandProject, since: Date, now: Date, context: ReadContext): Promise<ProjectRead> {
	const can = visibleSections(project);
	const scope = { organisationId, projectId: project.projectId };
	const configIds = project.sources.map((s) => s.id);
	// Every read waits its turn in the request's limiter and stops with the project.
	const limited = <T,>(work: () => Promise<T>) => context.limiter.run(work, context.signal);
	// Infrastructure is the one part read from ClickHouse, per environment,
	// straight from the listed config (lib/command/clickhouse.ts): a database
	// without metrics, or one that is slow, leaves it out rather than taking
	// the project down.
	const infraRead = can.has("infrastructure")
		? Promise.allSettled(
				project.sources.map(async (source) => {
					const rows = await Promise.all(strainQueries(now).map((q) => readConfig(source, q.sql, context, { params: q.params })));
					return strainByService(rows.flat());
				})
			)
		: Promise.resolve(null);
	const [incidents, alerts, uptime, issues, infra] = await Promise.all([
		can.has("incidents") ? limited(() => openIncidentsByService(scope)) : null,
		can.has("alerts") ? limited(() => firingAlertsByService(organisationId, project.projectId)) : null,
		can.has("uptime") ? limited(() => monitorStatusByService(scope)) : null,
		can.has("issues") ? limited(() => issueCountsByService({ ...scope, databaseConfigIds: configIds }, since)) : null,
		infraRead,
	]);
	let infrastructure: Map<string, CommandInfrastructure> | null = null;
	let partial = false;
	if (infra) {
		infrastructure = new Map();
		for (const result of infra) {
			if (result.status === "rejected") {
				partial = true;
				continue;
			}
			for (const [service, state] of result.value) {
				if (state === "strained" || !infrastructure.has(service)) infrastructure.set(service, state);
			}
		}
	}
	const named = new Set<string>([
		...Array.from(incidents?.keys() || []),
		...Array.from(alerts?.byService.keys() || []),
		...Array.from(uptime?.keys() || []),
		...Array.from(issues?.keys() || []),
		...Array.from(infrastructure || []).filter(([, state]) => state === "strained").map(([service]) => service),
	]);
	const agents = may(project, AGENT_LINK_ACCESS) ? await agentLinks(project, Array.from(named), context) : null;
	return { incidents, alerts, uptime, issues, infrastructure, agents, partial };
}

/**
 * The organisation-wide (project-less) firing alerts, under the same timeout
 * as a project: a stalled read leaves them unavailable (null) rather than
 * stalling the answer.
 */
async function organisationAlertTotal(organisationId: string, limiter: ReadLimiter, timeoutMs: number): Promise<number | null> {
	const controller = new AbortController();
	try {
		return await withTimeout(
			limiter.run(() => firingAlertsByService(organisationId, null), controller.signal).then((r) => r.total),
			timeoutMs
		);
	} catch {
		return null;
	} finally {
		controller.abort();
	}
}

const uptimeOf = (m: MonitorStatusCounts): CommandUptime => (m.down > 0 ? "down" : m.up > 0 ? "up" : "unknown");

/** The rows of one project: one per app any visible part names. */
export function projectApps(project: CommandProject, read: ProjectRead): CommandAppHealth[] {
	const apps = new Set<string>([
		...Array.from(read.incidents?.keys() || []),
		...Array.from(read.alerts?.byService.keys() || []),
		...Array.from(read.uptime?.keys() || []),
		...Array.from(read.issues?.keys() || []),
	]);
	// Infrastructure alone does not make an app worth a row unless it is strained.
	for (const [service, state] of read.infrastructure || []) if (state === "strained") apps.add(service);
	return Array.from(apps).map((app) => {
		const monitors = read.uptime?.get(app);
		const issues = read.issues?.get(app);
		return {
			projectId: project.projectId,
			projectName: project.projectName,
			app,
			openIncidents: read.incidents ? read.incidents.get(app) || 0 : null,
			firingAlerts: read.alerts ? read.alerts.byService.get(app) || 0 : null,
			uptime: read.uptime ? (monitors ? uptimeOf(monitors) : null) : null,
			monitors: read.uptime ? (monitors ? { ...monitors } : null) : null,
			openIssues: read.issues ? issues?.open || 0 : null,
			newIssues: read.issues ? issues?.new || 0 : null,
			infrastructure: read.infrastructure ? read.infrastructure.get(app) || null : null,
			agent: read.agents?.get(app) ?? null,
		};
	});
}

/** Worst first: down, incidents, alerts, strained, new issues, open issues; then by project and app. */
export function compareApps(a: CommandAppHealth, b: CommandAppHealth): number {
	const score = (x: CommandAppHealth) => [
		x.uptime === "down" ? 1 : 0,
		x.openIncidents || 0,
		x.firingAlerts || 0,
		x.infrastructure === "strained" ? 1 : 0,
		x.newIssues || 0,
		x.openIssues || 0,
	];
	const sa = score(a);
	const sb = score(b);
	for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sb[i] - sa[i];
	return a.projectName.localeCompare(b.projectName) || a.app.localeCompare(b.app);
}

export async function getCommandOverview(params: {
	organisationId: string;
	projects: CommandProject[];
	window: CommandWindow;
	/** Count the organisation-wide (project-less) firing alerts: no project filter, and the caller may view alerts. */
	includeOrganisationAlerts: boolean;
	now?: Date;
	limits?: { parallel: number; projectTimeoutMs: number };
	limiter?: ReadLimiter;
}): Promise<CommandOverview> {
	const now = params.now ?? new Date();
	const since = new Date(now.getTime() - COMMAND_WINDOWS[params.window]);
	const limits = params.limits ?? COMMAND_LIMITS;
	const limiter = params.limiter ?? new ReadLimiter();
	const [outcomes, organisationAlerts] = await Promise.all([
		eachProject(params.projects, (project, signal) => readProject(params.organisationId, project, since, now, { signal, limiter }), limits),
		params.includeOrganisationAlerts ? organisationAlertTotal(params.organisationId, limiter, limits.projectTimeoutMs) : Promise.resolve(0),
	]);

	const apps: CommandAppHealth[] = [];
	const totals = {
		projects: params.projects.length,
		unavailableProjects: 0,
		apps: 0,
		openIncidents: 0,
		firingAlerts: organisationAlerts ?? 0,
		organisationAlerts,
		appsDown: 0,
		monitorsDown: 0,
		openIssues: 0,
		newIssues: 0,
		strainedApps: 0,
	};
	let alertsTruncated = false;
	const projects = outcomes.map((outcome) => {
		const restricted = SECTIONS.filter((s) => !visibleSections(outcome.project).has(s));
		if (!outcome.ok) {
			totals.unavailableProjects++;
			return projectStatus(outcome, restricted);
		}
		const read = outcome.value;
		// The project's alert total is exact even where per-app counts are capped.
		totals.firingAlerts += read.alerts?.total || 0;
		alertsTruncated ||= !!read.alerts?.truncated;
		for (const row of projectApps(outcome.project, read)) {
			apps.push(row);
			totals.openIncidents += row.openIncidents || 0;
			totals.openIssues += row.openIssues || 0;
			totals.newIssues += row.newIssues || 0;
			totals.monitorsDown += row.monitors?.down || 0;
			if (row.uptime === "down") totals.appsDown++;
			if (row.infrastructure === "strained") totals.strainedApps++;
		}
		return projectStatus(outcome, restricted, read.partial);
	});
	totals.apps = apps.length;
	apps.sort(compareApps);
	return {
		window: params.window,
		generatedAt: now.toISOString(),
		totals,
		apps: apps.slice(0, OVERVIEW_LIMITS.apps),
		appsTruncated: apps.length > OVERVIEW_LIMITS.apps,
		alertsTruncated,
		projects,
	};
}
