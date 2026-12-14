import { ORGANISATION_ID, auditSamlFailure, samlRateLimited, toSignInPage } from "@/lib/sso/saml/routes";
import { publicOrigin } from "@/lib/sso/settings";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SAML — the Assertion Consumer Service. The identity provider posts
// the signed response here (HTTP-POST binding), cross-site, so this route is
// outside the CSRF origin check (/api/auth/*); the response's signature,
// audience, validity window, InResponseTo and one-time use are what make it
// trustworthy (lib/sso/saml/service.ts).
//
// An accepted response does not become a session here. It becomes a
// one-minute, single-use code the sign-in page redeems through the `saml`
// provider, so the session is issued by NextAuth like every other sign-in.
//
// POST /api/auth/saml/{organisationId}/acs   (SAMLResponse, RelayState)

const FAILURE_CODES: Record<string, string> = {
	not_configured: "SamlNotConfigured",
	idp_initiated_disabled: "SamlIdpInitiatedDisabled",
	not_invited: "NotInvited",
	unverified_domain: "SamlUnverifiedDomain",
	deactivated: "SamlDeactivated",
	no_seat: "SamlNoSeat",
};

async function POSTRoute(request: Request, { params }: { params: { organisationId: string } }) {
	const limited = await samlRateLimited(request, "acs", 120);
	if (limited) return limited;
	const organisationId = params.organisationId;
	if (!ORGANISATION_ID.test(organisationId)) return toSignInPage("SamlNotConfigured");

	let samlResponse: string | null = null;
	let relayState: string | null = null;
	try {
		const form = await request.formData();
		const raw = form.get("SAMLResponse");
		const relay = form.get("RelayState");
		samlResponse = typeof raw === "string" && raw.length <= 1_000_000 ? raw : null;
		relayState = typeof relay === "string" ? relay : null;
	} catch {
		samlResponse = null;
	}
	if (!samlResponse) {
		await auditSamlFailure(request, organisationId, "malformed");
		return new Response(null, { status: 400 });
	}

	const service = await import("@/lib/sso/saml/service");
	const ctx = await service.samlContext(organisationId);
	if (!ctx) {
		await auditSamlFailure(request, organisationId, "not_configured");
		return toSignInPage(FAILURE_CODES.not_configured);
	}

	let identity;
	try {
		identity = await service.validateSamlResponse(ctx, samlResponse);
	} catch (error) {
		const reason = error instanceof service.SamlError ? error.reason : "invalid_response";
		await auditSamlFailure(request, organisationId, reason);
		return toSignInPage(FAILURE_CODES[reason] || "SamlFailed");
	}

	const { admitSamlUser } = await import("@/lib/sso/saml/admission");
	let admission;
	try {
		admission = await admitSamlUser(ctx, identity);
	} catch (error) {
		console.error("SAML admission failed:", error instanceof Error ? error.message : "unknown error");
		await auditSamlFailure(request, organisationId, "admission_failed", identity.email);
		return toSignInPage("SamlFailed");
	}
	if (!admission.admitted) {
		await auditSamlFailure(request, organisationId, admission.reason, identity.email);
		return toSignInPage(FAILURE_CODES[admission.reason] || "SamlFailed");
	}

	const code = await service.issueLoginCode(organisationId, admission.userId);
	const next = new URL("/auth/saml/complete", publicOrigin() || "http://localhost");
	next.searchParams.set("code", code);
	const state = service.safeRelayState(relayState);
	if (state) next.searchParams.set("state", state);
	return Response.redirect(next.toString(), 303);
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
