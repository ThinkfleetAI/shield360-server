import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal, type Principal } from "@/lib/rbac/permissions";

// SHIELD: adoption & ROI — who is asking, and which organisation, project and
// database config they read. The config is the one the caller's session (or
// a verified API key) resolves to, never an id from the request, and it must
// belong to a project of the caller's current organisation: the assumptions
// read with it are that organisation's. Each route's permission check
// (withRouteAccess) runs first.

export type AdoptionScope = { principal: Principal; organisationId: string; projectId: string; tenantId: string };

export class AdoptionScopeError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

export async function adoptionScope(request: Request): Promise<AdoptionScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new AdoptionScopeError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new AdoptionScopeError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) throw new AdoptionScopeError(tenantErr === "Unauthorized" ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, tenantErr === "Unauthorized" ? 401 : 403);
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } });
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) throw new AdoptionScopeError(m.PROJECT_ACCESS_REQUIRED, 403);
	return { principal, organisationId: principal.organisationId, projectId: config.projectId, tenantId };
}

/** The caller and their organisation only: for the organisation's assumptions. */
export async function adoptionOrganisation(request: Request): Promise<{ principal: Principal; organisationId: string }> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new AdoptionScopeError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new AdoptionScopeError(m.NO_ORGANISATION_SELECTED, 403);
	return { principal, organisationId: principal.organisationId };
}
