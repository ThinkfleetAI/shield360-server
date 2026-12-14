// SHIELD: model testing and oversight — what its routes share. The route
// wrapper (withRouteAccess) has already checked the permission; this resolves
// the environment the caller acts on (their own, never a request field) and
// whether to offer the forms. Every change checks the permission itself.

import getMessage from "@/constants/messages";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { isAuditorPrincipal } from "@/lib/platform/governance/user-names";
import { consoleLog } from "@/utils/log";

export const NO_STORE = { "Cache-Control": "no-store" };
/** The permission that changes these records: the one AI impact assessments use. */
export const MANAGE = "compliance.impact.manage";

export type ReadContext = { tenantId: string; canManage: boolean; auditor: boolean; userId: string | null };

export async function readContext(request: Request): Promise<{ denied: Response } | ({ denied?: undefined } & ReadContext)> {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return { denied: Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 }) };
	}
	const principal = await currentPrincipal(request).catch(() => null);
	return {
		tenantId,
		canManage: !!principal && allows(principal.permissions, MANAGE),
		auditor: isAuditorPrincipal(principal),
		userId: principal?.kind === "user" ? principal.userId : null,
	};
}

export function failed(what: string, err: unknown): Response {
	consoleLog(`Model testing: ${what}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}
