import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { portalMe } from "@/lib/portal/customers";
import { portalError, portalJson } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — GET /api/portal/me: the signed-in person, their
// customer, its entitlement and how many installs are registered.

export async function GET(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	try {
		return portalJson({ data: await portalMe(principal) });
	} catch {
		return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	}
}
