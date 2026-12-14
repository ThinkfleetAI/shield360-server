import getMessage from "@/constants/messages";
import { refuseOutsidePortal } from "@/lib/portal/access";
import { auditPortalAuth } from "@/lib/portal/audit";
import { passwordSignIn } from "@/lib/portal/auth";
import { emailOf, portalError, readJsonObject } from "@/lib/portal/http";
import { requestIp, signedInResponse } from "@/lib/portal/sign-in";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — POST /api/portal/auth/login { email, password }.
// The refusal is the same for an unknown address, a wrong password, a
// disabled person and a locked account (lib/portal/auth.ts). The password is
// never logged or audited.

export async function POST(request: Request) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	const m = getMessage();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const email = emailOf(body.email);
	const password = typeof body.password === "string" ? body.password : "";
	if (!email || !password || password.length > 1024) return portalError(m.PORTAL_SIGN_IN_FAILED, 401);

	const outcome = await passwordSignIn(email, password, requestIp(request));
	if (!outcome.ok) {
		if (outcome.reason === "rate_limited") return portalError(m.PORTAL_RATE_LIMITED, 429);
		// SHIELD: portal SSO — the right password, but the customer requires SSO.
		if (outcome.reason === "sso_required") {
			await auditPortalAuth(request, "portal.sign_in.sso_required", "denied", { userId: outcome.userId, customerId: outcome.customerId });
			return portalError(m.PORTAL_SSO_REQUIRED, 403);
		}
		if (outcome.userId) {
			await auditPortalAuth(request, outcome.locked ? "portal.sign_in.locked" : "portal.sign_in", "denied", { userId: outcome.userId, customerId: outcome.customerId });
		}
		return portalError(m.PORTAL_SIGN_IN_FAILED, 401);
	}
	await auditPortalAuth(request, "portal.sign_in", "success", { userId: outcome.userId, email: outcome.email, customerId: outcome.customerId });
	return signedInResponse(request, outcome.userId);
}
