import { ORGANISATION_ID } from "@/lib/sso/saml/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SAML — Shield360's service-provider metadata for one organisation:
// its entity ID and ACS URL, for identity providers that import metadata.
// Public: it holds no secrets, and says nothing about whether SAML is on.
//
// GET /api/auth/saml/{organisationId}/metadata

async function GETRoute(_request: Request, { params }: { params: { organisationId: string } }) {
	if (!ORGANISATION_ID.test(params.organisationId)) return new Response(null, { status: 404 });
	const { serviceProviderMetadata } = await import("@/lib/sso/saml/service");
	return new Response(serviceProviderMetadata({ organisationId: params.organisationId }), {
		headers: { "Content-Type": "application/samlmetadata+xml; charset=utf-8", "Cache-Control": "public, max-age=300" },
	});
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
