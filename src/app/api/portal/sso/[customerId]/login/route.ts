import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { refuseOutsidePortal } from "@/lib/portal/access";
import { emailOf, isPortalId, portalError } from "@/lib/portal/http";
import { activeSsoConfig } from "@/lib/portal/sso/config";
import { bindingCookie, newBinding, safeReturnTo, sha256, ssoRateLimited, toPortalSignIn } from "@/lib/portal/sso/flow";
import { portalOidcAuthorizeUrl, portalOidcContext } from "@/lib/portal/sso/oidc";
import { portalSamlAuthorizeUrl, portalSamlContext } from "@/lib/portal/sso/saml";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO — starts a sign-in through the customer's
// identity provider (SAML AuthnRequest or OIDC authorization request with
// PKCE), bound to this browser by the shield360_portal_sso cookie.
//
// GET /api/portal/sso/{customerId}/login[?next=/deployments][&email=…]
//   `next` is a portal page to land on (anything else lands on /home);
//   `email` is passed to an OIDC provider as login_hint.

type Context = { params: { customerId: string } | Promise<{ customerId: string }> };

async function GETRoute(request: Request, context: Context) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	if (await ssoRateLimited(request, "login")) return portalError(getMessage().PORTAL_RATE_LIMITED, 429);
	const { customerId } = await context.params;
	if (!isPortalId(customerId)) return toPortalSignIn("unavailable");

	const [config, customer] = await Promise.all([activeSsoConfig(customerId), prisma.portalCustomer.findUnique({ where: { id: customerId } })]).catch(() => [null, null] as const);
	if (!config || !customer || customer.status !== "active") return toPortalSignIn("unavailable");

	const search = new URL(request.url).searchParams;
	const returnTo = safeReturnTo(search.get("next"));
	const binding = newBinding();
	let location: string;
	try {
		if (config.protocol === "oidc") {
			const ctx = portalOidcContext(config);
			if (!ctx) return toPortalSignIn("unavailable");
			location = await portalOidcAuthorizeUrl(ctx, sha256(binding), returnTo, {}, emailOf(search.get("email")));
		} else {
			const ctx = portalSamlContext(config);
			if (!ctx) return toPortalSignIn("unavailable");
			location = await portalSamlAuthorizeUrl(ctx, sha256(binding), returnTo);
		}
	} catch (error) {
		console.error("Portal SSO sign-in could not start:", error instanceof Error ? error.name : "unknown error");
		return toPortalSignIn("failed");
	}
	return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "private, no-store", "Set-Cookie": bindingCookie(binding) } });
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
