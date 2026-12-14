import getMessage from "@/constants/messages";
import { refuseOutsidePortal } from "@/lib/portal/access";
import { isPortalId, portalError } from "@/lib/portal/http";
import { activeSsoConfig } from "@/lib/portal/sso/config";
import { bindingFromRequest, sha256, ssoRateLimited, toPortalSignIn } from "@/lib/portal/sso/flow";
import { finishSsoSignIn, refuseSso } from "@/lib/portal/sso/finish";
import { portalSamlContext, validatePortalSamlResponse } from "@/lib/portal/sso/saml";
import { SamlError } from "@/lib/sso/saml/service";
import type { PortalSsoErrorCode } from "@/lib/portal/sso/types";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO — the SAML Assertion Consumer Service for one
// customer. The identity provider posts the signed response here cross-site
// (HTTP-POST binding), so the middleware's origin check exempts this exact
// path (middleware/check-csrf.ts); what makes the response trustworthy is
// lib/portal/sso/saml.ts: signature, audience, issuer, Recipient and
// Destination, validity window, InResponseTo for this customer and this
// browser, one-time use. Then admission and a portal session (finish.ts).
//
// POST /api/portal/sso/{customerId}/saml/acs   (SAMLResponse; RelayState ignored)

type Context = { params: { customerId: string } | Promise<{ customerId: string }> };

async function POSTRoute(request: Request, context: Context) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	if (await ssoRateLimited(request, "acs", 120)) return portalError(getMessage().PORTAL_RATE_LIMITED, 429);
	const { customerId } = await context.params;
	if (!isPortalId(customerId)) return toPortalSignIn("unavailable");

	let samlResponse: string | null = null;
	try {
		const form = await request.formData();
		const raw = form.get("SAMLResponse");
		samlResponse = typeof raw === "string" && raw.length <= 1_000_000 ? raw : null;
	} catch {
		samlResponse = null;
	}
	if (!samlResponse) return portalError(getMessage().PORTAL_INVALID_JSON, 400);

	const config = await activeSsoConfig(customerId).catch(() => null);
	const ctx = config ? portalSamlContext(config) : null;
	if (!config || !ctx) return refuseSso(request, customerId, "saml", "not_configured", "unavailable");

	const binding = bindingFromRequest(request);
	if (!binding) return refuseSso(request, customerId, "saml", "no_binding", "browser");

	let identity;
	try {
		identity = await validatePortalSamlResponse(ctx, samlResponse, sha256(binding));
	} catch (error) {
		const reason = error instanceof SamlError ? error.reason : "invalid_response";
		const code: PortalSsoErrorCode = reason === "no_email" ? "no_email" : "failed";
		return refuseSso(request, customerId, "saml", reason, code);
	}
	return finishSsoSignIn(request, config, identity, "saml");
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
