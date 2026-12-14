import { clientAddress } from "@/lib/ratelimit/client-ip";
import { PORTAL_NO_STORE } from "@/lib/portal/http";
import { createPortalSession, portalTokenFromCookieHeader, revokePortalSession, sessionCookie } from "@/lib/portal/session";

// SHIELD: customer portal — finishing a sign-in: the old session the browser
// carried (if any) ends, a new one starts, and its token goes out only in the
// Set-Cookie header.

export const requestIp = (request: Request) => clientAddress(request.headers)?.slice(0, 64) || null;

export async function signedInResponse(request: Request, userId: string, body: unknown = { data: { signedIn: true } }): Promise<Response> {
	await revokePortalSession(portalTokenFromCookieHeader(request.headers.get("cookie"))).catch(() => undefined);
	const token = await createPortalSession(userId, { ip: requestIp(request), userAgent: request.headers.get("user-agent") });
	return Response.json(body, { status: 200, headers: { ...PORTAL_NO_STORE, "Set-Cookie": sessionCookie(token) } });
}

/** The same, finishing an SSO sign-in: a 303 to `location`, with any extra cookies (the SSO binding cleared). */
export async function signedInRedirect(request: Request, userId: string, location: string, extraCookies: string[] = []): Promise<Response> {
	await revokePortalSession(portalTokenFromCookieHeader(request.headers.get("cookie"))).catch(() => undefined);
	const token = await createPortalSession(userId, { ip: requestIp(request), userAgent: request.headers.get("user-agent") });
	const headers = new Headers({ ...PORTAL_NO_STORE, Location: location });
	headers.append("Set-Cookie", sessionCookie(token));
	for (const cookie of extraCookies) headers.append("Set-Cookie", cookie);
	return new Response(null, { status: 303, headers });
}
