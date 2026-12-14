import prisma from "@/lib/prisma";
import { configComplete } from "@/lib/portal/sso/config";

// SHIELD: customer portal SSO — enforcement. When a customer's SSO is enabled,
// complete and enforced, its people sign in through their identity provider
// only: password sign-in, emailed sign-in links, password resets and
// invitation links are refused. The break-glass owner (one named active
// owner) keeps them, so a broken identity provider cannot lock the customer
// out of its own portal.

export async function ssoBlocksLocalSignIn(customerId: string, userId: string): Promise<boolean> {
	const row = await prisma.portalSsoConfig.findUnique({ where: { customerId } });
	if (!row || !row.enabled || !row.enforced || !configComplete(row)) return false;
	if (!row.breakGlassUserId || row.breakGlassUserId !== userId) return true;
	// Break-glass stays with an owner: demoted, it is an ordinary account again.
	const user = await prisma.portalUser.findUnique({ where: { id: userId } });
	return !(user && user.customerId === customerId && user.role === "owner");
}
