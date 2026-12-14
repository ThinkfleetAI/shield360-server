import { refuseOutsidePortal } from "@/lib/portal/access";
import { isPortalId, portalNotFound } from "@/lib/portal/http";
import { portalSpMetadata } from "@/lib/portal/sso/saml";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO — the portal's SAML service-provider metadata
// for one customer: its entity ID and ACS URL, for identity providers that
// import metadata. Public: it holds no secrets and says nothing about whether
// the customer exists or has SSO on.
//
// GET /api/portal/sso/{customerId}/saml/metadata

type Context = { params: { customerId: string } | Promise<{ customerId: string }> };

async function GETRoute(request: Request, context: Context) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	const { customerId } = await context.params;
	if (!isPortalId(customerId)) return portalNotFound();
	const xml = portalSpMetadata(customerId);
	if (!xml) return portalNotFound();
	return new Response(xml, { headers: { "Content-Type": "application/samlmetadata+xml; charset=utf-8", "Cache-Control": "public, max-age=300" } });
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
