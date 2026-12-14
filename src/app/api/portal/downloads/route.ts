import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { currentEntitlement } from "@/lib/portal/entitlement";
import { portalError, portalJson } from "@/lib/portal/http";
import { listReleases, registryLoginState } from "@/lib/portal/registry";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — GET /api/portal/downloads: the self-hosted image
// releases (both variants), and whether this customer can get a registry
// login. Docs-only ("unavailable") when the registry cannot be read.

export async function GET(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	try {
		const entitlement = await currentEntitlement(principal.customer.id);
		return portalJson({ data: await listReleases(registryLoginState(entitlement)) });
	} catch {
		return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	}
}
