import getMessage from "@/constants/messages";
import { isPlatformAdminUser } from "@/lib/access/platform-admin";
import { isCloudEdition } from "@/lib/edition";
import { getCurrentUser } from "@/lib/session";

// SHIELD: licensing — who may issue licences: a platform administrator (the
// SaaS-wide super admin named in SHIELD360_PLATFORM_ADMIN_USER_IDS), in the
// cloud edition, and nobody else. An organisation's owner or admin role, or
// "*" permissions, grant nothing here: the check reads only the signed-in
// person's identity (lib/access/platform-admin.ts).
//
// Outside the cloud edition the issuer does not exist (404); the page and
// the Settings entry are presentation and follow canIssueLicenses().

export const ISSUER_NO_STORE = { "Cache-Control": "private, no-store" };

export type IssuerAdmission = [Response, null] | [null, { id: string; email: string }];

export async function admitLicenseIssuer(): Promise<IssuerAdmission> {
	const m = getMessage();
	if (!isCloudEdition()) return [Response.json({ err: m.LICENSE_ISSUER_NOT_AVAILABLE }, { status: 404, headers: ISSUER_NO_STORE }), null];
	const user = await getCurrentUser().catch(() => null);
	if (!user) return [Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: ISSUER_NO_STORE }), null];
	if (!(await isPlatformAdminUser(user))) {
		return [Response.json({ err: m.LICENSE_ISSUER_PLATFORM_ADMIN_ONLY }, { status: 403, headers: ISSUER_NO_STORE }), null];
	}
	return [null, { id: user.id, email: user.email }];
}

/** Whether the signed-in person sees the issuer at all. Presentation only. */
export async function canIssueLicenses(): Promise<boolean> {
	if (!isCloudEdition()) return false;
	const user = await getCurrentUser().catch(() => null);
	return isPlatformAdminUser(user);
}
