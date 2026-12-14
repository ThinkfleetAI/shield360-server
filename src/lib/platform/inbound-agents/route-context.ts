import getMessage from "@/constants/messages";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";

// SHIELD: inbound agents — shared plumbing for the console routes: the
// environment the caller acts on (their current, project-scoped database
// config, never a body or query field), who they are and what they may do.
// The route wrapper (withRouteAccess) has already checked the route's own
// permission; these flags only shape what the screen offers.

export const NO_STORE = { "Cache-Control": "no-store" };

/** Exporting the inbound decision log is exporting compliance evidence. */
export const INBOUND_EXPORT_ACCESS = "compliance.evidence.export";

export type InboundRouteContext = { tenantId: string; userId: string | null; canManage: boolean; canExport: boolean };

export async function inboundRouteContext(request: Request): Promise<{ denied: Response } | ({ denied?: undefined } & InboundRouteContext)> {
	const m = getMessage();
	const [err, tenantId] = await storeRequestTenant(request);
	const principal = await currentPrincipal(request).catch(() => null);
	if (err || !tenantId || !principal) return { denied: Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE }) };
	const auditor = !!principal.auditor;
	return {
		tenantId,
		userId: principal.kind === "user" ? principal.userId : null,
		canManage: !auditor && allows(principal.permissions, "agent_authorization.manage"),
		canExport: allows(principal.permissions, INBOUND_EXPORT_ACCESS),
	};
}
