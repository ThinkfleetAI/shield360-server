import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { refuseOutsidePortal } from "@/lib/portal/access";
import { auditPortalAuth } from "@/lib/portal/audit";
import { hashPassword, passwordProblem, redeemLoginToken, withinPortalLimits } from "@/lib/portal/auth";
import { portalError, readJsonObject } from "@/lib/portal/http";
import { revokeUserSessions } from "@/lib/portal/session";
import { requestIp, signedInResponse } from "@/lib/portal/sign-in";
import { MAX_NAME } from "@/lib/portal/team";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — POST /api/portal/auth/redeem
//   { purpose: "magic_link", token }
//   { purpose: "invite", token, password?, name? }
//   { purpose: "password_reset", token, password }
//
// Spends an emailed token and signs the person in. The link in the email
// opens a page that asks for a click (or a password) before this is called,
// so a mail scanner fetching the link does not spend it. The password is
// checked before the token is spent, so a too-short password does not cost
// the person their link. A reset ends every other session the person had.

const PURPOSES = ["magic_link", "invite", "password_reset"] as const;
type Purpose = (typeof PURPOSES)[number];

export async function POST(request: Request) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	const m = getMessage();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const purpose = body.purpose as Purpose;
	if (!(PURPOSES as readonly string[]).includes(purpose)) return portalError(m.PORTAL_INVALID_JSON, 400);
	if (!(await withinPortalLimits("redeem", null, requestIp(request)))) return portalError(m.PORTAL_RATE_LIMITED, 429);

	const password = typeof body.password === "string" && body.password ? body.password : null;
	if (purpose === "password_reset" || password) {
		const problem = passwordProblem(password);
		if (problem) return portalError(m.PORTAL_PASSWORD_PROBLEM(problem), 400);
	}
	let name: string | null = null;
	if (purpose === "invite" && typeof body.name === "string" && body.name.trim()) {
		if (body.name.trim().length > MAX_NAME) return portalError(m.PORTAL_TEAM_INVALID_NAME, 400);
		name = body.name.trim();
	}

	const user = await redeemLoginToken(body.token, [purpose]);
	// SHIELD: portal SSO — the customer requires sign-in through its identity provider.
	if (user === "sso_required") return portalError(m.PORTAL_SSO_REQUIRED, 403);
	if (!user) return portalError(m.PORTAL_LINK_INVALID, 400);

	if (purpose === "invite") {
		await prisma.portalUser.update({
			where: { id: user.id },
			data: { status: "active", lastLoginAt: new Date(), ...(password ? { passwordHash: hashPassword(password), failedLogins: 0, lockedUntil: null } : {}), ...(name ? { name } : {}) },
		});
		await auditPortalAuth(request, "portal.invite.accept", "success", { userId: user.id, email: user.email, customerId: user.customerId });
	} else if (purpose === "password_reset") {
		await prisma.portalUser.update({
			where: { id: user.id },
			data: { passwordHash: hashPassword(password as string), failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() },
		});
		await revokeUserSessions(user.id);
		await auditPortalAuth(request, "portal.password.reset", "success", { userId: user.id, email: user.email, customerId: user.customerId });
	} else {
		await prisma.portalUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
		await auditPortalAuth(request, "portal.sign_in.magic_link", "success", { userId: user.id, email: user.email, customerId: user.customerId });
	}
	return signedInResponse(request, user.id);
}
