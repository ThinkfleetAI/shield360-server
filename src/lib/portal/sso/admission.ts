import prisma from "@/lib/prisma";
import { emailDomain } from "@/lib/sso/domains";
import type { SsoConfigRow } from "@/lib/portal/sso/config";

// SHIELD: customer portal SSO — whether somebody a customer's identity
// provider has authenticated may be signed in, and as whom.
//
// A customer's provider speaks only for addresses on that customer's own
// verified domains: an address on any other domain is refused, even one with
// an account at this customer. So one customer's provider can never sign in
// another customer's people (their addresses are on domains it has not
// verified, and a domain belongs to one customer at most), and an account at
// another customer is refused outright.
//
// - The customer must be active (a suspended customer's people are refused).
// - An existing account must belong to this customer and not be disabled;
//   an invited one becomes active (the provider has proved the address).
// - Nobody new joins unless the customer turned on just-in-time provisioning,
//   and then only as a member.

export type PortalSsoAdmission =
	| { admitted: true; userId: string; created: boolean }
	| { admitted: false; reason: "suspended" | "unverified_domain" | "other_customer" | "disabled" | "not_provisioned"; userId?: string };

export async function admitPortalSsoUser(config: Pick<SsoConfigRow, "customerId" | "jitProvisioning">, identity: { email: string; name: string | null }, now = new Date()): Promise<PortalSsoAdmission> {
	const { customerId } = config;
	const email = identity.email.trim().toLowerCase();

	const customer = await prisma.portalCustomer.findUnique({ where: { id: customerId } });
	if (!customer || customer.status !== "active") return { admitted: false, reason: "suspended" };

	const domain = emailDomain(email);
	const owned = domain ? await prisma.portalSsoDomain.findFirst({ where: { domain, customerId, verifiedAt: { not: null } } }) : null;
	if (!owned) return { admitted: false, reason: "unverified_domain" };

	const existing = await prisma.portalUser.findUnique({ where: { email } });
	if (existing) {
		if (existing.customerId !== customerId) return { admitted: false, reason: "other_customer" };
		if (existing.status === "disabled") return { admitted: false, reason: "disabled", userId: existing.id };
		await prisma.portalUser.update({
			where: { id: existing.id },
			data: {
				status: "active",
				lastLoginAt: now,
				failedLogins: 0,
				lockedUntil: null,
				...(!existing.name && identity.name ? { name: identity.name } : {}),
			},
		});
		return { admitted: true, userId: existing.id, created: false };
	}

	if (!config.jitProvisioning) return { admitted: false, reason: "not_provisioned" };
	try {
		const created = await prisma.portalUser.create({
			data: { customerId, email, name: identity.name, role: "member", status: "active", lastLoginAt: now },
		});
		return { admitted: true, userId: created.id, created: true };
	} catch {
		// Somebody else took the address at the same moment: refuse rather than guess.
		return { admitted: false, reason: "other_customer" };
	}
}
