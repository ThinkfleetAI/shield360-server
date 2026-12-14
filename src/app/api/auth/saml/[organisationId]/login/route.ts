import { ORGANISATION_ID, samlRateLimited, toSignInPage } from "@/lib/sso/saml/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SAML — SP-initiated sign-in. Sends the browser to the organisation's
// identity provider with a fresh AuthnRequest, recorded so its answer can be
// matched (InResponseTo) and used once.
//
// GET /api/auth/saml/{organisationId}/login[?callbackUrl=/path]

async function GETRoute(request: Request, { params }: { params: { organisationId: string } }) {
	const limited = await samlRateLimited(request, "login");
	if (limited) return limited;
	if (!ORGANISATION_ID.test(params.organisationId)) return toSignInPage("SamlNotConfigured");
	const { authorizeUrl, safeRelayState, samlContext } = await import("@/lib/sso/saml/service");
	const ctx = await samlContext(params.organisationId);
	if (!ctx) return toSignInPage("SamlNotConfigured");
	const relayState = safeRelayState(new URL(request.url).searchParams.get("callbackUrl"));
	try {
		return Response.redirect(await authorizeUrl(ctx, relayState), 302);
	} catch (error) {
		console.error("SAML sign-in could not start:", error instanceof Error ? error.message : "unknown error");
		return toSignInPage("SamlFailed");
	}
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
