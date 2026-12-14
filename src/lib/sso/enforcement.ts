// SHIELD: SAML — "members must sign in with SSO".
//
// When an organisation enforces SSO, its members cannot sign in any other way:
// not with a password, not with Google or GitHub, not through the hosted
// sign-in page. One account is kept out of the rule — the break-glass account
// (by default the organisation's creator) — so that a broken or lost identity
// provider never locks the organisation out of its own settings.
//
// Somebody in two organisations is held to the stricter one: if either
// enforces SSO, they sign in through it.
//
// SHIELD: managed services — except where they are a monitoring provider's
// staff member. They work for several organisations and cannot sign in
// through each one's identity provider; they sign in under their own
// provider's policy, and what they may do there is read-only and audited
// (src/lib/managed).

import { PROVIDER_ROLE_KEY } from "@/lib/rbac/catalog";

const db = async () => (await import("@/lib/prisma")).default;

export type Enforcement = { organisationId: string } | null;

/** The organisation that requires this user to sign in through SAML, if any. */
export async function ssoRequiredFor(userId: string | null | undefined): Promise<Enforcement> {
	if (!userId) return null;
	const prisma = await db();
	const memberships = await prisma.organisationUser.findMany({
		where: {
			userId,
			role: { not: PROVIDER_ROLE_KEY },
			organisation: { ssoConfig: { is: { enforceSso: true, samlEnabled: true } } },
		},
		select: {
			organisationId: true,
			organisation: { select: { createdByUserId: true, ssoConfig: { select: { breakGlassUserId: true } } } },
		},
	});
	for (const m of memberships) {
		const breakGlass = m.organisation.ssoConfig?.breakGlassUserId || m.organisation.createdByUserId;
		if (breakGlass !== userId) return { organisationId: m.organisationId };
	}
	return null;
}

/** As ssoRequiredFor, by email, for a sign-in that has not resolved the user yet. */
export async function ssoRequiredForEmail(email: string | null | undefined): Promise<Enforcement> {
	if (!email) return null;
	const prisma = await db();
	const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() }, select: { id: true } });
	return user ? ssoRequiredFor(user.id) : null;
}
