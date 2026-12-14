import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";

// Who is asking, and which organisation, project and database config their
// budget requests act on.
//
// The organisation is the caller's current one and the config is the one the
// session (or a verified API key) resolves to — never an id from the request.
// The config must belong to a project of that organisation; anything else is
// refused. The route's own permission check (withRouteAccess) runs first;
// this only places the caller.

export type BudgetCaller = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string;
	/** For presentation only; routes that change anything check budgets.manage themselves. */
	canManage: boolean;
};

export class BudgetError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

export async function budgetCaller(request: Request): Promise<BudgetCaller> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new BudgetError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new BudgetError(m.NO_ORGANISATION_SELECTED, 403);

	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new BudgetError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}

	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new BudgetError(m.PROJECT_ACCESS_REQUIRED, 403);
	}

	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId,
		canManage: allows(principal.permissions, "budgets.manage"),
	};
}
