import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import type { SavedViewScope } from "@/lib/platform/saved-views/scope";
import { emptyDefinition, parseDefinition, type DashboardDefinition } from "@/lib/query-dashboards/definition";
import { QueryDashboardError } from "@/lib/query-dashboards/errors";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

// SHIELD: query dashboards — stored in Postgres, per environment and workspace.
//
// Every read and write is scoped by the caller's own environment (the
// database config their session resolves to, saved-views/scope.ts) and by the
// workspace the request is made from: a dashboard of another organization,
// project or workspace reads as not found. Saves are versioned: an update
// names the version it was based on, and a newer one in between is a 409, not
// a silent overwrite. Definitions arrive here already checked (validate.ts).

export const MAX_DASHBOARDS_PER_WORKSPACE = 200;

export type QueryDashboardSummary = {
	id: string;
	workspace: WorkspaceId;
	title: string;
	description: string;
	panels: number;
	starter: boolean;
	version: number;
	updatedAt: string;
};

export type QueryDashboardView = QueryDashboardSummary & { definition: DashboardDefinition; createdAt: string };

type Row = {
	id: string;
	workspace: string;
	title: string;
	description: string | null;
	definition: unknown;
	version: number;
	starter: string | null;
	createdAt: Date;
	updatedAt: Date;
};

/** A stored definition, read leniently: one that no longer parses reads as empty rather than breaking the page. */
function storedDefinition(value: unknown): DashboardDefinition {
	try {
		return parseDefinition(value);
	} catch {
		return emptyDefinition();
	}
}

function toView(row: Row): QueryDashboardView {
	const definition = storedDefinition(row.definition);
	return {
		id: row.id,
		workspace: row.workspace as WorkspaceId,
		title: row.title,
		description: row.description ?? "",
		panels: definition.panels.length,
		starter: !!row.starter,
		version: row.version,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		definition,
	};
}

const scoped = (scope: Pick<SavedViewScope, "organisationId" | "databaseConfigId">, workspace: WorkspaceId) => ({
	organisationId: scope.organisationId,
	databaseConfigId: scope.databaseConfigId,
	workspace,
});

const notFound = () => new QueryDashboardError(404, "not_found", getMessage().QD_NOT_FOUND);

export async function listQueryDashboards(scope: SavedViewScope, workspace: WorkspaceId): Promise<QueryDashboardSummary[]> {
	const rows = await prisma.queryDashboard.findMany({ where: scoped(scope, workspace), orderBy: { updatedAt: "desc" }, take: MAX_DASHBOARDS_PER_WORKSPACE });
	return rows.map((row) => {
		const { definition: _definition, createdAt: _createdAt, ...summary } = toView(row);
		return summary;
	});
}

export async function getQueryDashboard(scope: SavedViewScope, workspace: WorkspaceId, id: string): Promise<QueryDashboardView> {
	const row = await prisma.queryDashboard.findFirst({ where: { id, ...scoped(scope, workspace) } });
	if (!row) throw notFound();
	return toView(row);
}

export async function createQueryDashboard(
	scope: SavedViewScope,
	workspace: WorkspaceId,
	input: { title: string; description: string; definition: DashboardDefinition; starter?: boolean }
): Promise<QueryDashboardView> {
	const count = await prisma.queryDashboard.count({ where: scoped(scope, workspace) });
	if (count >= MAX_DASHBOARDS_PER_WORKSPACE) throw new QueryDashboardError(409, "limit", getMessage().QD_TOO_MANY_DASHBOARDS(MAX_DASHBOARDS_PER_WORKSPACE));
	if (input.starter) {
		// One starter per workspace: asking again opens the one already made.
		const existing = await prisma.queryDashboard.findFirst({ where: { ...scoped(scope, workspace), starter: workspace } });
		if (existing) return toView(existing);
	}
	const row = await prisma.queryDashboard.create({
		data: {
			...scoped(scope, workspace),
			projectId: scope.projectId,
			title: input.title,
			description: input.description || null,
			definition: input.definition as unknown as object,
			starter: input.starter ? workspace : null,
			createdByUserId: scope.userId,
			updatedByUserId: scope.userId,
		},
	});
	return toView(row);
}

/** Replace a dashboard's title, description and definition, if it is still at `baseVersion`. */
export async function updateQueryDashboard(
	scope: SavedViewScope,
	workspace: WorkspaceId,
	id: string,
	input: { title: string; description: string; definition: DashboardDefinition; baseVersion: number }
): Promise<QueryDashboardView> {
	const { count } = await prisma.queryDashboard.updateMany({
		where: { id, ...scoped(scope, workspace), version: input.baseVersion },
		data: {
			title: input.title,
			description: input.description || null,
			definition: input.definition as unknown as object,
			version: { increment: 1 },
			updatedByUserId: scope.userId,
		},
	});
	if (!count) {
		const exists = await prisma.queryDashboard.findFirst({ where: { id, ...scoped(scope, workspace) }, select: { id: true } });
		if (!exists) throw notFound();
		throw new QueryDashboardError(409, "conflict", getMessage().QD_CONFLICT);
	}
	return getQueryDashboard(scope, workspace, id);
}

/** Add one panel to the end of a dashboard ("Add to dashboard" from a Query page). Retries once on a concurrent save. */
export async function appendQueryPanel(scope: SavedViewScope, workspace: WorkspaceId, id: string, place: (current: DashboardDefinition) => DashboardDefinition): Promise<QueryDashboardView> {
	for (let attempt = 0; ; attempt++) {
		const current = await getQueryDashboard(scope, workspace, id);
		try {
			return await updateQueryDashboard(scope, workspace, id, { title: current.title, description: current.description, definition: place(current.definition), baseVersion: current.version });
		} catch (err) {
			if (attempt < 2 && err instanceof QueryDashboardError && err.code === "conflict") continue;
			throw err;
		}
	}
}

export async function deleteQueryDashboard(scope: SavedViewScope, workspace: WorkspaceId, id: string): Promise<{ id: string }> {
	const { count } = await prisma.queryDashboard.deleteMany({ where: { id, ...scoped(scope, workspace) } });
	if (!count) throw notFound();
	return { id };
}

