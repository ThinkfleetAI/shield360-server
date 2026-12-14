import getMessage from "@/constants/messages";
import { requireRouteAccess } from "@/lib/access/route-access";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { LIVE_DIRECTION_ACCESS } from "@/lib/security/live/directions-access";

export const dynamic = "force-dynamic";

// GET /api/security/live/directions
//
// SHIELD: one Live view — which directions of Security → Live the caller may
// open: inbound (the live connection map's permission) and outbound (the
// organization traffic map's permission, signed-in people only, as that route
// asks). Each answer is the same check the direction's own data route makes,
// so a tab is shown exactly when its read would be allowed; the data routes
// still check on every read. About the caller only, and no data is read, so
// it is cheap; the browser may keep it for a minute.

async function allowed(key: string, request: Request): Promise<boolean> {
	try {
		return (await requireRouteAccess(key, request)) === null;
	} catch {
		// Not knowing is not permission.
		return false;
	}
}

export async function GET(request: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request).catch(() => null);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: { "Cache-Control": "no-store" } });
	if (!principal.organisationId) return Response.json({ err: m.LIVE_VIEW_NO_ORGANIZATION }, { status: 403, headers: { "Cache-Control": "no-store" } });
	const [inbound, outbound] = await Promise.all([allowed(LIVE_DIRECTION_ACCESS.inbound, request), allowed(LIVE_DIRECTION_ACCESS.outbound, request)]);
	return Response.json({ data: { inbound, outbound: outbound && principal.kind === "user" } }, { headers: { "Cache-Control": "private, max-age=60" } });
}
