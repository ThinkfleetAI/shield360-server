import prisma from "@/lib/prisma";
import type { LayerEnvironment } from "./layers";
import type { BlockScope } from "./model";

// SHIELD: block everywhere — which environments a block reaches, and whether
// the caller may block there. Organisation → Project → Database configuration
// (AGENTS.md): every environment must belong to the caller's organization,
// and the caller needs the block permission (collector.manage) in each
// project it reaches, as their role there grants it. Every project of the
// organization needs that permission from the organization role itself: a
// project role cannot reach across the organization.

export const BLOCK_PERMISSION = "collector.manage";

export type ScopePrincipal = {
	userId: string;
	organisationId: string;
	/** The current project's grants (organization role combined with a project role). */
	permissions: Set<string>;
	organisationPermissions?: Set<string>;
	projectId?: string;
};

export type ScopeResult = { ok: true; environments: LayerEnvironment[] } | { ok: false; status: 400 | 403 | 404; reason: "foreign" | "forbidden" | "organization_forbidden" | "no_environment" | "no_project" };

export type ScopeDeps = {
	allows: (grants: Iterable<string>, wanted: string) => boolean;
	grantsInProjects: (userId: string, organisationId: string, projectIds: string[]) => Promise<Map<string, Set<string>>>;
};

async function liveScopeDeps(): Promise<ScopeDeps> {
	const { allows, grantsInProjects } = await import("@/lib/rbac/permissions");
	return { allows, grantsInProjects };
}

/** Environments of the organization, optionally only some ids or one project. */
export async function environmentsOf(organisationId: string, filter: { ids?: string[]; projectId?: string } = {}): Promise<LayerEnvironment[]> {
	const projects = await prisma.project.findMany({ where: { organisationId, ...(filter.projectId ? { id: filter.projectId } : {}) }, select: { id: true, name: true }, take: 500 });
	if (!projects.length) return [];
	const names = new Map(projects.map((p) => [p.id, p.name]));
	const configs = await prisma.databaseConfig.findMany({
		where: { projectId: { in: projects.map((p) => p.id) }, ...(filter.ids ? { id: { in: filter.ids } } : {}) },
		select: { id: true, name: true, projectId: true },
		take: 2000,
	});
	return configs
		.filter((c) => c.projectId && names.has(c.projectId))
		.map((c) => ({ databaseConfigId: c.id, projectId: c.projectId as string, organisationId, name: c.name, projectName: names.get(c.projectId as string) as string }));
}

/** May the caller block in every project these environments belong to? */
export async function mayBlockIn(principal: ScopePrincipal, environments: LayerEnvironment[], deps: ScopeDeps): Promise<boolean> {
	const projects = Array.from(new Set(environments.map((e) => e.projectId)));
	if (!projects.length) return false;
	const grants = await deps.grantsInProjects(principal.userId, principal.organisationId, projects);
	return projects.every((p) => {
		const g = grants.get(p) ?? (p === principal.projectId ? principal.permissions : undefined);
		return !!g && deps.allows(g, BLOCK_PERMISSION);
	});
}

export async function resolveScope(principal: ScopePrincipal, scope: BlockScope, currentDatabaseConfigId: string | null, injected?: ScopeDeps): Promise<ScopeResult> {
	const deps = injected ?? (await liveScopeDeps());
	if (scope.kind === "organization") {
		if (!deps.allows(principal.organisationPermissions ?? principal.permissions, BLOCK_PERMISSION)) return { ok: false, status: 403, reason: "organization_forbidden" };
		const environments = await environmentsOf(principal.organisationId);
		return environments.length ? { ok: true, environments } : { ok: false, status: 404, reason: "no_environment" };
	}
	let environments: LayerEnvironment[];
	if (scope.kind === "environment") {
		if (!currentDatabaseConfigId) return { ok: false, status: 404, reason: "no_environment" };
		environments = await environmentsOf(principal.organisationId, { ids: [currentDatabaseConfigId] });
		if (!environments.length) return { ok: false, status: 404, reason: "no_environment" };
	} else if (scope.kind === "environments") {
		const ids = scope.databaseConfigIds ?? [];
		environments = await environmentsOf(principal.organisationId, { ids });
		if (environments.length !== ids.length) return { ok: false, status: 400, reason: "foreign" };
	} else {
		const projectId = scope.projectId ?? principal.projectId;
		if (!projectId) return { ok: false, status: 404, reason: "no_project" };
		environments = await environmentsOf(principal.organisationId, { projectId });
		if (!environments.length) return { ok: false, status: 404, reason: scope.projectId ? "foreign" : "no_environment" };
	}
	if (!(await mayBlockIn(principal, environments, deps))) return { ok: false, status: 403, reason: "forbidden" };
	return { ok: true, environments };
}
