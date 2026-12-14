import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows, allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";
import { ScheduleError } from "./schedule";
import type { ReportTarget } from "./gather";

// SHIELD: who is asking the AI spend & risk report's routes, and which
// organisation, project and environment the report covers: the caller's
// current organisation and the config their session (or a verified API key)
// resolves to, never an id from the request. The config must belong to a
// project of that organisation. Each route's own permission check
// (withRouteAccess) runs first; this only places the caller.

export type ReportCaller = ReportTarget & {
	userId: string;
	/** Whether the report names people: only for someone who may view the collector's people. */
	showPeople: boolean;
	/** For presentation; the schedule's change route checks reports.manage itself. */
	canManage: boolean;
};

export async function reportCaller(request: Request): Promise<ReportCaller> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new ScheduleError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new ScheduleError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new ScheduleError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } });
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) throw new ScheduleError(m.PROJECT_ACCESS_REQUIRED, 403);
	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId,
		showPeople: allows(principal.permissions, "collector.read"),
		canManage: allowsOrganisationWide(principal, "reports.manage"),
	};
}

const NO_STORE = { "Cache-Control": "private, no-store" };

export function reportError(err: unknown): Response {
	if (err instanceof ScheduleError) return Response.json({ err: err.message }, { status: err.status });
	consoleLog(`AI spend & risk report request failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}

export async function withReportCaller(request: Request, work: (caller: ReportCaller) => Promise<unknown>): Promise<Response> {
	try {
		const caller = await reportCaller(request);
		return Response.json({ data: await work(caller) }, { headers: NO_STORE });
	} catch (err) {
		return reportError(err);
	}
}
