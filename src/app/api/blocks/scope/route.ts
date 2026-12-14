import { withRouteAccess } from "@/lib/access/route-access";
import { blockCaller, json } from "@/lib/platform/blocking/http";
import { BLOCK_PERMISSION, environmentsOf } from "@/lib/platform/blocking/scope";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/blocks/scope — what the block dialog's scope picker offers:
// the current environment, the environments the caller may block in (grouped
// by project) and whether every project of the organization is allowed.
// Presentation only: POST /api/blocks checks the scope again.

async function GETHandler(request: Request) {
	const caller = await blockCaller(request);
	if (caller instanceof Response) return caller;
	const { allows, grantsInProjects } = await import("@/lib/rbac/permissions");
	const all = await environmentsOf(caller.organisationId);
	const grants = await grantsInProjects(caller.userId, caller.organisationId, Array.from(new Set(all.map((e) => e.projectId))));
	const allowed = all.filter((e) => {
		const g = grants.get(e.projectId) ?? (e.projectId === caller.projectId ? caller.permissions : undefined);
		return !!g && allows(g, BLOCK_PERMISSION);
	});
	return json({
		current: all.find((e) => e.databaseConfigId === caller.currentDatabaseConfigId) ?? null,
		currentProjectId: caller.projectId ?? null,
		environments: allowed.map((e) => ({ id: e.databaseConfigId, name: e.name, projectId: e.projectId, projectName: e.projectName })),
		canBlockOrganization: allows(caller.organisationPermissions ?? caller.permissions, BLOCK_PERMISSION),
	});
}

export const GET = withRouteAccess("collector.read", GETHandler);
