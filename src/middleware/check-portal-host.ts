import { NextFetchEvent, NextMiddleware, NextRequest, NextResponse } from "next/server";
import { isPortalHostRequest, isPortalNamespace, portalHostDecision } from "@/lib/portal/host";

// SHIELD: customer portal — host-based routing (lib/portal/host.ts).
//
// Runs after checkCsrf (the portal's own POSTs are origin-checked like the
// SaaS's) and before the SaaS checks. On the portal host it answers every
// request itself: portal pages are rewritten to /portal/..., portal APIs and
// the health probe pass, everything else is a 404 — so the SaaS's session
// redirects, onboarding gates and API-key handling never run there, and no
// SaaS route is reachable from it. On any other host /portal and /api/portal
// are a 404, and everything else continues down the SaaS chain unchanged.

const MIDDLEWARE_SUBREQUEST_HEADER = "x-middleware-subrequest";
/** Headers the SaaS believes from its own middleware only; a portal request never carries them onward. */
const STRIPPED = [MIDDLEWARE_SUBREQUEST_HEADER, "x-database-config-id", "x-shield360-database-config-id", "authorization"];

const notFound = () => new NextResponse("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });

export default function checkPortalHost(next: NextMiddleware) {
	return async (request: NextRequest, event: NextFetchEvent) => {
		const { pathname } = request.nextUrl;
		const env = { SHIELD360_PORTAL_HOST: process.env.SHIELD360_PORTAL_HOST };
		if (!isPortalHostRequest(request.headers, env)) {
			if (isPortalNamespace(pathname)) return notFound();
			return next(request, event);
		}

		const decision = portalHostDecision(pathname);
		if (decision.kind === "not_found") return notFound();
		const headers = new Headers(request.headers);
		for (const name of STRIPPED) headers.delete(name);
		if (decision.kind === "rewrite") {
			const url = request.nextUrl.clone();
			url.pathname = decision.pathname;
			return NextResponse.rewrite(url, { request: { headers } });
		}
		return NextResponse.next({ request: { headers } });
	};
}
