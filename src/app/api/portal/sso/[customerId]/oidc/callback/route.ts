import getMessage from "@/constants/messages";
import { refuseOutsidePortal } from "@/lib/portal/access";
import { isPortalId, portalError } from "@/lib/portal/http";
import { activeSsoConfig } from "@/lib/portal/sso/config";
import { bindingFromRequest, sha256, ssoRateLimited, toPortalSignIn } from "@/lib/portal/sso/flow";
import { finishSsoSignIn, refuseSso } from "@/lib/portal/sso/finish";
import { completePortalOidc, OidcError, portalOidcContext } from "@/lib/portal/sso/oidc";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO — the OpenID Connect redirect URI for one
// customer. state must be one this customer issued to this browser and not
// yet used; the code is swapped with the PKCE verifier; the ID token is
// verified (signature, issuer, audience, expiry, nonce) in
// lib/portal/sso/oidc.ts. Then admission and a portal session (finish.ts).
//
// GET /api/portal/sso/{customerId}/oidc/callback?code=…&state=…

type Context = { params: { customerId: string } | Promise<{ customerId: string }> };

async function GETRoute(request: Request, context: Context) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	if (await ssoRateLimited(request, "callback", 120)) return portalError(getMessage().PORTAL_RATE_LIMITED, 429);
	const { customerId } = await context.params;
	if (!isPortalId(customerId)) return toPortalSignIn("unavailable");

	const config = await activeSsoConfig(customerId).catch(() => null);
	const ctx = config ? portalOidcContext(config) : null;
	if (!config || !ctx) return refuseSso(request, customerId, "oidc", "not_configured", "unavailable");

	const search = new URL(request.url).searchParams;
	// The provider refused (the person cancelled, or is not assigned the app).
	if (search.get("error")) return refuseSso(request, customerId, "oidc", "provider_error", "failed");

	const binding = bindingFromRequest(request);
	if (!binding) return refuseSso(request, customerId, "oidc", "no_binding", "browser");

	let identity;
	try {
		identity = await completePortalOidc(ctx, { state: search.get("state"), code: search.get("code") }, sha256(binding));
	} catch (error) {
		const reason = error instanceof OidcError ? error.reason : "failed";
		return refuseSso(request, customerId, "oidc", reason, reason === "no_email" ? "no_email" : reason === "state" ? "expired" : "failed");
	}
	return finishSsoSignIn(request, config, identity, "oidc");
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
