import getMessage from "@/constants/messages";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { ElevationError } from "./elevation";
import { MandateError } from "./mandates/store";
import { AuthorizationError } from "./profiles";
import { ReviewError } from "./review";
import { SimulateError } from "./simulate";

// SHIELD: agent authorization — shared plumbing for the admin routes: the
// environment the caller acts on (their current, project-scoped database
// config, never a body field), who they are and what they may do. The route
// wrapper (withRouteAccess) has already checked the route's own permission;
// these flags only shape what the screens offer, and each library function
// checks again what it needs.

export const NO_STORE = { "Cache-Control": "no-store" };

export type AuthzRouteContext = {
	tenantId: string;
	userId: string;
	canManage: boolean;
	canReview: boolean;
	canApprove: boolean;
	auditor: boolean;
};

export async function authzRouteContext(request: Request): Promise<{ denied: Response } | ({ denied?: undefined } & AuthzRouteContext)> {
	const m = getMessage();
	const [err, tenantId] = await storeRequestTenant(request);
	const principal = await currentPrincipal(request).catch(() => null);
	if (err || !tenantId || !principal) return { denied: Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 }) };
	const auditor = !!principal.auditor;
	return {
		tenantId,
		userId: principal.userId,
		canManage: !auditor && allows(principal.permissions, "agent_authorization.manage"),
		canReview: !auditor && allows(principal.permissions, "agent_authorization.review"),
		canApprove: !auditor && allows(principal.permissions, "agent_authorization.approve"),
		auditor,
	};
}

/** Maps the library's refusals to responses; anything else is rethrown. */
export function authzError(error: unknown): Response {
	if (error instanceof AuthorizationError || error instanceof ElevationError || error instanceof ReviewError || error instanceof SimulateError || error instanceof MandateError) {
		return Response.json({ err: error.message }, { status: error.status, headers: NO_STORE });
	}
	throw error;
}

export const ID = /^[A-Za-z0-9_-]{1,64}$/;
