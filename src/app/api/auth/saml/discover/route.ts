import getMessage from "@/constants/messages";
import { emailDomain, organisationForVerifiedDomain } from "@/lib/sso/domains";
import { samlRateLimited } from "@/lib/sso/saml/routes";
import { serviceProviderUrls } from "@/lib/sso/settings";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: SAML — which organisation's identity provider signs this email in.
//
// POST /api/auth/saml/discover  { email }
//   → { data: { loginUrl } } when a verified domain of an organisation with
//     SAML on matches, else { data: null }.
//
// Only the domain is looked at, and only verified domains answer. The answer
// says no more than the provider's own sign-in page would.

export async function POST(request: Request) {
	const m = getMessage();
	const limited = await samlRateLimited(request, "discover", 30);
	if (limited) return limited;
	const parsed = await parseJsonBody<{ email?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const email = typeof parsed.data?.email === "string" ? parsed.data.email.trim().toLowerCase() : "";
	if (!email || email.length > 320 || !email.includes("@")) return Response.json({ err: m.SAML_EMAIL_INVALID }, { status: 400 });

	const organisationId = await organisationForVerifiedDomain(emailDomain(email));
	if (!organisationId) return Response.json({ data: null }, { headers: { "Cache-Control": "no-store" } });
	const { samlContext } = await import("@/lib/sso/saml/service");
	const ctx = await samlContext(organisationId);
	if (!ctx) return Response.json({ data: null }, { headers: { "Cache-Control": "no-store" } });
	return Response.json({ data: { loginUrl: serviceProviderUrls(organisationId).loginUrl } }, { headers: { "Cache-Control": "no-store" } });
}
