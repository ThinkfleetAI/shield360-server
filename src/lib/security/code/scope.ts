import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

// SHIELD: code security — who is asking, and which environment the Code
// page's reads and status changes act on.
//
// The environment is the one the session (or a verified API key) resolves to,
// checked to belong to a project of the caller's current organization; never
// an id from the request. The route's own permission check (withRouteAccess,
// ai_security.read or ai_security.manage) runs first; `canManage` is for the
// screen only, and the status route checks it again.

export const NO_STORE = { "Cache-Control": "private, no-store" };

export class CodeSecurityError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

export type CodeSecurityScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string | null; canManage: boolean };

export async function codeSecurityScope(request: Request): Promise<CodeSecurityScope> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new CodeSecurityError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new CodeSecurityError(m.NO_ORGANISATION_SELECTED, 403);
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		const unauthorised = tenantErr === "Unauthorized";
		throw new CodeSecurityError(unauthorised ? m.UNAUTHORIZED_USER : m.PROJECT_ACCESS_REQUIRED, unauthorised ? 401 : 403);
	}
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== principal.organisationId) {
		throw new CodeSecurityError(m.PROJECT_ACCESS_REQUIRED, 403);
	}
	return {
		organisationId: principal.organisationId,
		projectId: config.projectId,
		databaseConfigId: tenantId,
		userId: principal.userId ?? null,
		canManage: allows(principal.permissions, "ai_security.manage"),
	};
}

/** An error as its response; an unexpected error's text never reaches the caller. */
export function codeSecurityErrorResponse(err: unknown, fallback: string): Response {
	if (err instanceof CodeSecurityError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`Code security request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: fallback }, { status: 500, headers: NO_STORE });
}
