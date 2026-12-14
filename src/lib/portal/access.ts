import getMessage from "@/constants/messages";
import { isCloudEdition } from "@/lib/edition";
import { configuredPortalHost, isPortalHostRequest } from "@/lib/portal/host";
import { portalError, portalNotFound } from "@/lib/portal/http";
import { portalTokenFromCookieHeader, resolvePortalSession, type PortalPrincipal } from "@/lib/portal/session";

// SHIELD: customer portal — who may call a portal API.
//
// Only a live portal session (lib/portal/session.ts) admits anyone. The SaaS
// session, API keys and Authorization headers are never read here, so a SaaS
// account — an organisation owner with "*" included — gets nothing from the
// portal, and a portal session gets nothing from the SaaS (its cookie is not
// sent there, and no SaaS route reads it).
//
// The portal exists only in the cloud edition with SHIELD360_PORTAL_HOST set,
// and answers only on that host (the middleware already 404s it elsewhere;
// this repeats the check where the data is). Every query a route makes is
// then scoped to principal.customer.id.

type Env = Record<string, string | undefined>;

export function portalEnabled(env: Env = process.env): boolean {
	return isCloudEdition() && configuredPortalHost({ SHIELD360_PORTAL_HOST: env.SHIELD360_PORTAL_HOST }) !== null;
}

/** The request's Host, falling back to its URL's host where a test or proxy left none. */
function hostHeadersOf(request: Request) {
	let urlHost = "";
	try {
		urlHost = new URL(request.url).host;
	} catch {
		urlHost = "";
	}
	return {
		get(name: string) {
			const value = request.headers.get(name);
			if (name.toLowerCase() === "host") return value || urlHost;
			return value;
		},
	};
}

export function onPortalHost(request: Request): boolean {
	return isPortalHostRequest(hostHeadersOf(request));
}

export type PortalAdmission = [Response, null] | [null, PortalPrincipal];

/** The portal's own gate: enabled, on the portal host, a live portal session; `owner` for team management. */
export async function admitPortal(request: Request, options: { owner?: boolean } = {}): Promise<PortalAdmission> {
	if (!portalEnabled() || !onPortalHost(request)) return [portalNotFound(), null];
	const token = portalTokenFromCookieHeader(request.headers.get("cookie"));
	const principal = await resolvePortalSession(token).catch(() => null);
	if (!principal) return [portalError(getMessage().PORTAL_SIGN_IN_REQUIRED, 401), null];
	if (options.owner && principal.user.role !== "owner") return [portalError(getMessage().PORTAL_OWNER_ONLY, 403), null];
	return [null, principal];
}

/** For the sign-in routes: the portal exists here, whoever is asking. */
export function refuseOutsidePortal(request: Request): Response | null {
	return portalEnabled() && onPortalHost(request) ? null : portalNotFound();
}

/** The signed-in portal person for a server component, or null. */
export async function currentPortalPrincipal(): Promise<PortalPrincipal | null> {
	if (!portalEnabled()) return null;
	const { cookies, headers } = await import("next/headers");
	if (!isPortalHostRequest(await headers())) return null;
	const token = (await cookies()).get("shield360_portal")?.value ?? null;
	return resolvePortalSession(token).catch(() => null);
}
