import getMessage from "@/constants/messages";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { DataGatewayError } from "./store";

// SHIELD: agent data gateway — shared plumbing for its admin routes: the
// environment the caller acts on (their current, project-scoped database
// config, never a body field), who they are, and error mapping. The route
// wrapper (withRouteAccess) has already checked the permission.

export const NO_STORE = { "Cache-Control": "no-store" };

export type RouteContext = { tenantId: string; userId: string | null; canManage: boolean; canExport: boolean };

export async function routeContext(request: Request): Promise<{ denied: Response } | ({ denied?: undefined } & RouteContext)> {
	const m = getMessage();
	const [err, tenantId] = await storeRequestTenant(request);
	const principal = await currentPrincipal(request).catch(() => null);
	if (err || !tenantId || !principal) return { denied: Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 }) };
	return {
		tenantId,
		userId: principal.kind === "user" ? principal.userId : null,
		canManage: allows(principal.permissions, "data_gateway.manage"),
		// Exporting the access log takes the data-protection export permission as well as data_gateway.read.
		canExport: allows(principal.permissions, "compliance.dataprotection.export"),
	};
}

export function dataGatewayError(error: unknown): Response {
	if (error instanceof DataGatewayError) return Response.json({ err: error.message }, { status: error.status });
	throw error;
}
