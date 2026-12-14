import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";

// SHIELD: behavior engine — who is asking the Behavior routes and which
// environment they act on: the caller's current organisation and the database
// config their session (or a verified API key) resolves to, never an id from
// the request. The config must belong to a project of that organisation. The
// route's own permission check (withRouteAccess) runs first.
//
// Security findings (runtime protection, IAST) are shown only where the
// organisation holds the Security module and the caller may view runtime
// protection (the same permission as its own pages); everywhere else they do
// not exist, for reading and for triage alike.

/** Reading findings: the Telemetry hub's permission. */
export const BEHAVIOR_READ_ACCESS = "observability.read";
/** Acknowledging and resolving them, and the organisation's settings: alert management. */
export const BEHAVIOR_MANAGE_ACCESS = "alerts.manage";
/** Seeing security findings: the runtime protection pages' permission. */
export const BEHAVIOR_SECURITY_ACCESS = "compliance.dataprotection.view";

export type BehaviorScope = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string;
	principal: Principal;
	/** For presentation; the change routes check alerts.manage themselves. */
	canManage: boolean;
	includeSecurity: boolean;
};

export class BehaviorError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

export const BEHAVIOR_HEADERS = { "Cache-Control": "private, no-store" } as const;

/** Whether this organisation and caller may see security findings. */
export async function maySeeSecurity(organisationId: string, permissions: Principal["permissions"]): Promise<boolean> {
	if (!allows(permissions, BEHAVIOR_SECURITY_ACCESS)) return false;
	const { holdsModule } = await import("@/lib/modules/entitlements");
	return holdsModule(organisationId, "security", "deny").catch(() => false);
}

export async function behaviorScope(request: Request): Promise<BehaviorScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new BehaviorError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new BehaviorError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		throw new BehaviorError(tenantErr === "Unauthorized" ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, tenantErr === "Unauthorized" ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new BehaviorError(m.PROJECT_ACCESS_REQUIRED, 403);
	}
	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId,
		principal,
		canManage: allows(principal.permissions, BEHAVIOR_MANAGE_ACCESS),
		includeSecurity: await maySeeSecurity(principal.organisationId, principal.permissions),
	};
}

export function behaviorError(err: unknown): Response {
	if (err instanceof BehaviorError) return Response.json({ err: err.message }, { status: err.status, headers: BEHAVIOR_HEADERS });
	consoleLog(`Behavior request failed (${err instanceof Error ? err.name : "error"})`);
	return Response.json({ err: getMessage().BEHAVIOR_ERROR_LOAD_FAILED }, { status: 500, headers: BEHAVIOR_HEADERS });
}

/** Runs `work` in the caller's scope and answers `{ data }`, or the error's status. */
export async function withBehaviorScope(request: Request, work: (scope: BehaviorScope) => Promise<unknown>): Promise<Response> {
	try {
		const scope = await behaviorScope(request);
		return Response.json({ data: await work(scope) }, { headers: BEHAVIOR_HEADERS });
	} catch (err) {
		return behaviorError(err);
	}
}
