import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";

// Who is asking, and which organisation, project and database config their
// alert requests act on.
//
// The organisation is the caller's current one and the config is the one the
// session (or a verified API key) resolves to — never an id from the request.
// The config must belong to a project of that organisation; anything else is
// refused. The route's own permission check (withRouteAccess) runs first; this
// only places the caller.

export type AlertScope = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string;
	email?: string;
	/** For presentation only; routes that change anything check alerts.manage themselves. */
	canManage: boolean;
};

export class AlertError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

export async function alertScope(request: Request): Promise<AlertScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new AlertError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new AlertError(m.NO_ORGANISATION_SELECTED, 403);

	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) throw new AlertError(tenantErr === "Unauthorized" ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, tenantErr === "Unauthorized" ? 401 : 403);

	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new AlertError(m.PROJECT_ACCESS_REQUIRED, 403);
	}

	const user = principal.kind === "user" ? await prisma.user.findUnique({ where: { id: principal.userId }, select: { email: true } }) : null;
	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId,
		email: user?.email || undefined,
		canManage: allows(principal.permissions, "alerts.manage"),
	};
}
