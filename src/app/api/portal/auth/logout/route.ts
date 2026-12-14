import { refuseOutsidePortal } from "@/lib/portal/access";
import { PORTAL_NO_STORE } from "@/lib/portal/http";
import { clearedSessionCookie, portalTokenFromCookieHeader, revokePortalSession } from "@/lib/portal/session";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — POST /api/portal/auth/logout. Revokes the session
// in the database (the token stops working everywhere, not just here) and
// clears the cookie.

export async function POST(request: Request) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	await revokePortalSession(portalTokenFromCookieHeader(request.headers.get("cookie"))).catch(() => undefined);
	return Response.json({ data: { signedOut: true } }, { headers: { ...PORTAL_NO_STORE, "Set-Cookie": clearedSessionCookie() } });
}
