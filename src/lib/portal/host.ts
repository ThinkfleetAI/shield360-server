// SHIELD: customer portal — which host serves the portal, and what it serves.
//
// The portal (portal.shield360.ai) is the same Next.js app, chosen by host:
// SHIELD360_PORTAL_HOST names it, and unset means there is no portal. On the
// portal host only portal pages, portal APIs, static assets and the health
// probe answer; everything else is a 404. On every other host the portal does
// not exist: /portal and /api/portal are a 404 there.
//
// Pure and edge-safe: the middleware imports it. Nothing here reads a cookie
// or a database; the portal session is checked by the routes and pages.

type Env = Record<string, string | undefined>;
type HeaderSource = { get(name: string): string | null };

/** The configured portal host, lowercased (may carry a port), or null when the portal is off. */
export function configuredPortalHost(env: Env = { SHIELD360_PORTAL_HOST: process.env.SHIELD360_PORTAL_HOST }): string | null {
	const raw = (env.SHIELD360_PORTAL_HOST || "").trim().toLowerCase();
	if (!raw) return null;
	// A bare host[:port]; anything with a scheme, path or whitespace is not one.
	return /^[a-z0-9.-]+(:\d{1,5})?$/.test(raw) ? raw : null;
}

function hostMatches(candidate: string, portal: string): boolean {
	const host = candidate.trim().toLowerCase();
	if (!host) return false;
	if (host === portal) return true;
	// "portal.shield360.ai" configured, "portal.shield360.ai:443" asked for.
	return !portal.includes(":") && host.split(":")[0] === portal;
}

/**
 * Whether a request was addressed to the portal host: its Host header or any
 * X-Forwarded-Host entry names it. Either one is enough, so a request can
 * never be treated as the SaaS while naming the portal; what it can reach
 * there is portal routes only, and those take nothing but a portal session.
 */
export function isPortalHostRequest(headers: HeaderSource, env?: Env): boolean {
	const portal = configuredPortalHost(env);
	if (!portal) return false;
	const candidates = [headers.get("host") || "", ...(headers.get("x-forwarded-host") || "").split(",")];
	return candidates.some((candidate) => hostMatches(candidate, portal));
}

/** "/Portal//x" → "/portal/x": the form every check below compares. */
const normalise = (pathname: string) => pathname.toLowerCase().replace(/\/{2,}/g, "/");

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** /portal/** and /api/portal/**: the portal's own namespace, on any host. */
export function isPortalNamespace(pathname: string): boolean {
	const path = normalise(pathname);
	return under(path, "/portal") || under(path, "/api/portal");
}

/**
 * The portal's pages as the portal host shows them (no /portal prefix), each
 * served from the page under /portal. "/home" is the overview: the root page
 * (app/page.tsx) redirects "/" there on every host.
 */
export const PORTAL_PAGE_PATHS: Readonly<Record<string, string>> = Object.freeze({
	"/home": "/portal",
	"/sign-in": "/portal/sign-in",
	"/magic-link": "/portal/magic-link",
	"/forgot-password": "/portal/forgot-password",
	"/reset-password": "/portal/reset-password",
	"/accept-invite": "/portal/accept-invite",
	"/request-access": "/portal/request-access",
	"/downloads": "/portal/downloads",
	"/deployments": "/portal/deployments",
	"/support": "/portal/support",
	"/team": "/portal/team",
	// SHIELD: usage reporting.
	"/usage": "/portal/usage",
});

/** Pages with an id beneath them: /support/<ticket>. */
const PORTAL_PAGE_PREFIXES = ["/support"] as const;

export type PortalHostDecision = { kind: "pass" } | { kind: "rewrite"; pathname: string } | { kind: "not_found" };

/** What the portal host does with a path that reached the middleware. */
export function portalHostDecision(pathname: string): PortalHostDecision {
	const path = normalise(pathname);
	if (path.includes("..")) return { kind: "not_found" };
	if (under(path, "/portal") || under(path, "/api/portal")) return { kind: "pass" };
	if (path === "/api/health") return { kind: "pass" };
	if (under(path, "/_next") || under(path, "/static") || under(path, "/images") || path === "/favicon.ico") return { kind: "pass" };
	const trimmed = path.length > 1 ? path.replace(/\/$/, "") : path;
	const page = PORTAL_PAGE_PATHS[trimmed];
	if (page) return { kind: "rewrite", pathname: page };
	for (const prefix of PORTAL_PAGE_PREFIXES) {
		const rest = trimmed.slice(prefix.length);
		// One id segment, as the router would read it; the original case is kept.
		if (trimmed.startsWith(`${prefix}/`) && /^\/[a-z0-9_-]{1,64}$/.test(rest)) {
			const original = pathname.replace(/\/{2,}/g, "/").replace(/\/$/, "").slice(prefix.length);
			return { kind: "rewrite", pathname: `/portal${prefix}${original}` };
		}
	}
	return { kind: "not_found" };
}

/** https://<portal host><path>, for links in email. Null when the portal is off. */
export function portalUrl(path: string, env?: Env): string | null {
	const host = configuredPortalHost(env ?? { SHIELD360_PORTAL_HOST: process.env.SHIELD360_PORTAL_HOST });
	return host ? `https://${host}${path.startsWith("/") ? path : `/${path}`}` : null;
}
