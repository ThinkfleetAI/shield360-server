import { allows, grantsInProjects } from "@/lib/rbac/permissions";
import { organisationTrafficSources, withTimeout, type TrafficSource } from "@/lib/platform/traffic/organisation";
import { consoleLog } from "@/utils/log";
import type { CommandProjectStatus } from "@/lib/command/shared";

// SHIELD: Command — which projects the organization-wide summary reads, and
// what the caller may see in each.
//
// The boundary is organisationTrafficSources, as for Live traffic: a data
// source (database config) is read only when its project belongs to the
// caller's current organisation, the caller is a member of that project and
// holds a grant on the config. A project is one the caller "may read" when at
// least one of its configs is. Project-level data (incidents, alerts, uptime)
// is read for those projects; data kept per environment (issues, collector
// tables, analyst findings) only for the configs themselves. Ids never come
// from the request, except the optional project filter, which must name one
// of these projects.
//
// What the caller may see in each project is the grants they would hold
// while working in it (grantsInProjects: organisation role plus any project
// role there), so a project role that narrows a part hides it there only.

export type CommandProject = {
	projectId: string;
	projectName: string;
	sources: TrafficSource[];
	grants: Set<string>;
};

/** cuid-shaped project ids, and nothing else. */
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isProjectIdShape = (value: string) => PROJECT_ID.test(value);

/** The projects the caller may read in their organisation, each with its sources and grants, by name. */
export async function commandProjects(userId: string, organisationId: string): Promise<CommandProject[]> {
	const sources = await organisationTrafficSources({ userId, organisationId });
	const byProject = new Map<string, CommandProject>();
	for (const source of sources) {
		const project = byProject.get(source.projectId) || { projectId: source.projectId, projectName: source.projectName, sources: [], grants: new Set<string>() };
		project.sources.push(source);
		byProject.set(source.projectId, project);
	}
	const projects = Array.from(byProject.values());
	const grants = await grantsInProjects(userId, organisationId, projects.map((p) => p.projectId));
	for (const project of projects) project.grants = grants.get(project.projectId) || new Set();
	return projects.sort((a, b) => a.projectName.localeCompare(b.projectName) || a.projectId.localeCompare(b.projectId));
}

export const may = (project: CommandProject, key: string) => allows(project.grants, key);

export const COMMAND_LIMITS = {
	/** Projects read at once. */
	parallel: 4,
	/** How long one project may take before it is reported unavailable. */
	projectTimeoutMs: 10_000,
} as const;

export type ProjectOutcome<T> = { project: CommandProject; ok: true; value: T } | { project: CommandProject; ok: false };

/**
 * Runs `work` for every project, at most COMMAND_LIMITS.parallel at a time,
 * each within the per-project timeout. A project that fails or runs out of
 * time is reported, never thrown: the rest still answer. Its signal is
 * aborted once it is given up on, so reads that honor it stop.
 */
export async function eachProject<T>(
	projects: CommandProject[],
	work: (project: CommandProject, signal: AbortSignal) => Promise<T>,
	limits: { parallel: number; projectTimeoutMs: number } = COMMAND_LIMITS
): Promise<ProjectOutcome<T>[]> {
	const results: ProjectOutcome<T>[] = new Array(projects.length);
	let next = 0;
	const worker = async () => {
		while (next < projects.length) {
			const index = next++;
			const project = projects[index];
			const controller = new AbortController();
			try {
				results[index] = { project, ok: true, value: await withTimeout(work(project, controller.signal), limits.projectTimeoutMs) };
			} catch (err) {
				// The error's name only: a driver message can carry a host or a query.
				consoleLog(`Command: project ${project.projectId} unavailable (${err instanceof Error ? err.name : "error"})`);
				results[index] = { project, ok: false };
			} finally {
				controller.abort();
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(limits.parallel, projects.length) }, worker));
	return results;
}

export function projectStatus(outcome: ProjectOutcome<unknown>, restricted: string[], partial = false): CommandProjectStatus {
	return {
		projectId: outcome.project.projectId,
		projectName: outcome.project.projectName,
		environments: outcome.project.sources.length,
		status: outcome.ok ? "ok" : "unavailable",
		partial: outcome.ok && partial,
		restricted,
	};
}
