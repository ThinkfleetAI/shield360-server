import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { portalError, portalJson } from "@/lib/portal/http";
import { listCustomerUsage } from "@/lib/portal/usage";

export const dynamic = "force-dynamic";

// SHIELD: usage reporting — GET /api/portal/usage/reports: what the signed-in
// customer's installs reported, per install and month (this month and the 12
// before). Owners and members alike; scoped to the session's customer.

export async function GET(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	try {
		return portalJson({ data: await listCustomerUsage(principal.customer.id) });
	} catch {
		return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	}
}
