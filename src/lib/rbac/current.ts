import { requireRouteAccess } from "@/lib/access/route-access";

// The organisation-scoped half of the same check.
//
// These routes name their permission with a colon (`vault:read`); the catalog
// spells it with a dot. They mean the same thing, so both go through one
// resolver rather than two that could disagree.

type RouteHandler = (
	request: any,
	context: any
) => Promise<Response> | Response;

export async function requireCurrentOrganisationPermission(permission: string, request?: Request) {
	return requireRouteAccess(permission, request);
}

/**
 * A permission that also needs the organisation's plan to include the feature.
 *
 * The permission is checked here. Whether the plan covers `featureId` is asked
 * of the subscription provider, which in a self-hosted deployment says yes to
 * everything — an enterprise running its own copy has already paid for it.
 */
export async function requireCurrentOrganisationEntitledPermission(
	featureId: string,
	permission: string,
	request?: Request
) {
	const denied = await requireRouteAccess(permission, request);
	if (denied) return denied;
	const { entitled } = await import("@/lib/rbac/entitlements");
	return entitled(featureId, request);
}

export function withCurrentOrganisationPermission<THandler extends RouteHandler>(
	permission: string,
	handler: THandler
): THandler {
	const wrapped = async (request: Request, context: any) => {
		const denied = await requireCurrentOrganisationPermission(permission, request);
		if (denied) return denied;
		// SHIELD: licensing — an unlicensed self-hosted deployment refuses changes
		// (never reads); inert elsewhere. See lib/licensing/enforcement.ts.
		const { refuseChangeForAccess } = await import("@/lib/licensing/enforcement");
		const unlicensed = await refuseChangeForAccess(request, permission);
		if (unlicensed) return unlicensed;
		return handler(request, context);
	};
	return wrapped as unknown as THandler;
}
