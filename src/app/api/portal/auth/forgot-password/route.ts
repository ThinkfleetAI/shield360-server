import getMessage from "@/constants/messages";
import { refuseOutsidePortal } from "@/lib/portal/access";
import { requestEmailLink } from "@/lib/portal/auth";
import { emailOf, portalError, portalJson, readJsonObject } from "@/lib/portal/http";
import { requestIp } from "@/lib/portal/sign-in";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — POST /api/portal/auth/forgot-password { email }.
// Emails a one-hour, single-use reset link to an active account. The answer
// is the same whether or not the address has one.

export async function POST(request: Request) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const email = emailOf(body.email);
	if (!email) return portalError(getMessage().PORTAL_INVALID_EMAIL, 400);
	await requestEmailLink("password_reset", email, requestIp(request)).catch(() => undefined);
	return portalJson({ data: { sent: true } });
}
