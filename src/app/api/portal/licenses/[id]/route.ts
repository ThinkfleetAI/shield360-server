import { admitPortal } from "@/lib/portal/access";
import { getCustomerLicense } from "@/lib/portal/deployments";
import { isPortalId, portalJson, portalNotFound } from "@/lib/portal/http";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — GET /api/portal/licenses/[id]: one of the
// customer's licences with its licence string, to download again. Another
// customer's licence, or one issued outside the portal, is "not found".

type Context = { params: { id: string } | Promise<{ id: string }> };

async function GETRoute(request: Request, context: Context) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const found = await getCustomerLicense(principal.customer.id, id).catch(() => null);
	if (!found) return portalNotFound();
	return portalJson({ data: found });
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
