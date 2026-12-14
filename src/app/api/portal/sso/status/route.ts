import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { portalError, portalJson } from "@/lib/portal/http";
import { ownerSsoStatus } from "@/lib/portal/sso/config";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO — GET /api/portal/sso/status. A customer's
// owners see whether SSO is on and enforced and which domains are verified,
// for their own customer only. No settings, certificates or secrets:
// configuration stays with Shield360 (super admin) in this phase.

export async function GET(request: Request) {
	const [refused, principal] = await admitPortal(request, { owner: true });
	if (refused) return refused;
	const status = await ownerSsoStatus(principal.customer.id, principal.user.id).catch(() => null);
	if (!status) return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	return portalJson({ data: status });
}
