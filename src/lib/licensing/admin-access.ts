import getMessage from "@/constants/messages";
import { requireRouteAccess } from "@/lib/access/route-access";
import { isPlatformAdminUser, platformAdminsConfigured } from "@/lib/access/platform-admin";
import { getCurrentUser } from "@/lib/session";

// SHIELD: licensing — who may change this deployment's licence and its
// revocation list (Settings → Licence, self-hosted).
//
// Changing the licence needs `billing.manage`: it is the self-hosted
// counterpart of the subscription, and the system roles give it to the owner
// only. Where platform administrators are configured, the caller must also be one of
// those people, because a licence covers the whole deployment and anyone may
// be the owner of an organisation they created themselves.

export const LICENSE_MANAGE_ACCESS = "billing.manage";

/** A 401/403 response when the caller may not change the licence, else null. */
export async function refuseUnlessLicenseAdmin(request: Request): Promise<Response | null> {
	const denied = await requireRouteAccess(LICENSE_MANAGE_ACCESS, request);
	if (denied) return denied;
	if (platformAdminsConfigured()) {
		const user = await getCurrentUser().catch(() => null);
		if (!(await isPlatformAdminUser(user))) {
			return Response.json({ err: getMessage().LICENSE_PLATFORM_ADMIN_ONLY }, { status: 403 });
		}
	}
	return null;
}
