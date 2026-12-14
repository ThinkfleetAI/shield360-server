import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows, allowsOrganisationWide, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";

// Who is asking the analyst's routes, and which organisation, project and
// database config they act on: the caller's current organisation and the
// config their session (or a verified API key) resolves to, never an id from
// the request. The config must belong to a project of that organisation.
// Each route's own permission check (withRouteAccess) runs first.

export type AnalystScope = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string;
	email: string | null;
	/** For presentation; changes check analyst.manage in their route. */
	canManage: boolean;
	/** Whether aliases in findings are shown as names: findings and people (collector.read) both. */
	canSeePeople: boolean;
	principal: Principal;
};

export class AnalystError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function analystScope(request: Request): Promise<AnalystScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new AnalystError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new AnalystError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		throw new AnalystError(tenantErr === "Unauthorized" ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, tenantErr === "Unauthorized" ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new AnalystError(m.PROJECT_ACCESS_REQUIRED, 403);
	}
	const user = principal.kind === "user" ? await prisma.user.findUnique({ where: { id: principal.userId }, select: { email: true } }) : null;
	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId,
		email: user?.email ?? null,
		canManage: allows(principal.permissions, "analyst.manage"),
		canSeePeople: allows(principal.permissions, "analyst.read") && allows(principal.permissions, "collector.read"),
		principal,
	};
}

/** Whether the organisation role alone allows it: for the organisation-wide settings. */
export const organisationAllows = (principal: Principal, key: string) => allowsOrganisationWide(principal, key);

export function analystError(err: unknown): Response {
	if (err instanceof AnalystError) return Response.json({ err: err.message }, { status: err.status });
	consoleLog(`AI analyst request failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
	return Response.json({ err: getMessage().ANALYST_REQUEST_FAILED }, { status: 500 });
}

/** Runs `work` in the caller's scope and answers `{ data }`, or the error's status. */
export async function withAnalystScope(request: Request, work: (scope: AnalystScope) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const scope = await analystScope(request);
		return Response.json({ data: await work(scope) }, { status, headers: NO_STORE });
	} catch (err) {
		return analystError(err);
	}
}
