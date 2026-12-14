import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { refuseOutsidePortal } from "@/lib/portal/access";
import { emailOf, portalError, portalJson, readJsonObject } from "@/lib/portal/http";
import { emailDomain } from "@/lib/sso/domains";
import { activeSsoConfig, customerForVerifiedDomain } from "@/lib/portal/sso/config";
import { ssoRateLimited } from "@/lib/portal/sso/flow";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO — "Sign in with your company": which customer's
// identity provider signs this email in.
//
// POST /api/portal/sso/discover { email }
//   → { data: { loginUrl, enforced } } when the email's domain is verified by
//     an active customer with SSO on, else { data: null }.
//
// Only the domain is looked at, and only verified domains answer: the
// answer says nothing about whether the address has an account.

export async function POST(request: Request) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	const m = getMessage();
	if (await ssoRateLimited(request, "discover", 30)) return portalError(m.PORTAL_RATE_LIMITED, 429);
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const email = emailOf(body.email);
	if (!email) return portalError(m.PORTAL_INVALID_EMAIL, 400);

	const customerId = await customerForVerifiedDomain(emailDomain(email)).catch(() => null);
	if (!customerId) return portalJson({ data: null });
	const [config, customer] = await Promise.all([activeSsoConfig(customerId), prisma.portalCustomer.findUnique({ where: { id: customerId } })]).catch(() => [null, null] as const);
	if (!config || !customer || customer.status !== "active") return portalJson({ data: null });
	const loginUrl = `/api/portal/sso/${encodeURIComponent(customerId)}/login?email=${encodeURIComponent(email)}`;
	return portalJson({ data: { loginUrl, enforced: config.enforced } });
}
