import type { SamlContext, SamlIdentity } from "@/lib/sso/saml/service";

// SHIELD: SAML — whether somebody an organisation's identity provider has
// authenticated may be signed in, and as whom.
//
// The provider is trusted to say who works for its organisation, not who
// works anywhere. Its assertion only ever counts for an email on a domain
// this organisation has verified (DNS) — whether or not that account is
// already a member. Given that, it may sign somebody in when:
//
//   - they are already a member of this organisation; or
//   - the organisation admits newcomers (automatic provisioning, an
//     invitation, or an active SCIM record).
//
// Without the verified domain the provider could assert any address — an
// account that lives in another organisation, or one that merely shares a
// membership here — and sign in as it.

const db = async () => (await import("@/lib/prisma")).default;

export type SamlAdmission =
	| { admitted: true; userId: string; created: boolean }
	| { admitted: false; reason: "not_invited" | "unverified_domain" | "deactivated" | "no_seat" | "demo_account" };

export async function admitSamlUser(ctx: SamlContext, identity: SamlIdentity): Promise<SamlAdmission> {
	const prisma = await db();
	const { organisationId } = ctx;
	const email = identity.email.toLowerCase().trim();

	const { organisationOwnsEmail } = await import("@/lib/sso/domains");
	const ownsDomain = await organisationOwnsEmail(organisationId, email);

	const existing = await prisma.user.findUnique({ where: { email }, select: { id: true, name: true } });
	const { isDemoAccountId } = await import("@/lib/demo/config");
	if (existing && isDemoAccountId(existing.id)) return { admitted: false, reason: "demo_account" };

	// SHIELD: security — no assertion counts for an address outside this
	// organisation's verified domains, members included.
	if (!ownsDomain) return { admitted: false, reason: "unverified_domain" };

	const membership = existing
		? await prisma.organisationUser.findUnique({
				where: { organisationId_userId: { organisationId, userId: existing.id } },
				select: { id: true },
			})
		: null;

	// A SCIM-deactivated person stays out until the provider reactivates them.
	const scim = existing
		? await prisma.scimUser.findUnique({
				where: { organisationId_userId: { organisationId, userId: existing.id } },
				select: { active: true },
			})
		: null;
	if (scim && !scim.active) return { admitted: false, reason: "deactivated" };

	if (!membership) {
		const organisation = await prisma.organisation.findUnique({
			where: { id: organisationId },
			select: { memberProvisioning: true },
		});
		const invitation = await prisma.organisationInvitedUser.findUnique({
			where: { organisationId_email: { organisationId, email } },
			select: { id: true, role: true },
		});
		// SHIELD: managed services — a provider's invitation admits nobody through the organisation's SSO either.
		const { isFixedAccessRole } = await import("@/lib/rbac/catalog");
		const invited = !!invitation && !isFixedAccessRole(invitation.role);
		if (organisation?.memberProvisioning !== "automatic" && !invited && !scim?.active) {
			return { admitted: false, reason: "not_invited" };
		}
	}

	let userId = existing?.id;
	let created = false;
	if (!userId) {
		const { createFederatedUser } = await import("@/lib/user");
		const user = await createFederatedUser({ email, name: identity.name });
		userId = user.id;
		created = true;
	} else if (!existing?.name && identity.name) {
		await prisma.user.update({ where: { id: userId }, data: { name: identity.name } });
	}

	const { ensureMembership, applyMappedRole } = await import("@/lib/sso/membership");
	const result = await ensureMembership(organisationId, userId, identity.groups, ctx.roleMap);
	if (result.status === "no_seat") return { admitted: false, reason: "no_seat" };
	if (result.status === "created") {
		await prisma.organisationInvitedUser.deleteMany({ where: { organisationId, email } });
	} else if (ctx.syncRolesOnLogin) {
		await applyMappedRole(organisationId, userId, identity.groups, ctx.roleMap);
	}

	// They signed in through this organisation, so it is the one they land in.
	await prisma.$transaction([
		prisma.organisationUser.updateMany({ where: { userId, NOT: { organisationId } }, data: { isCurrent: false } }),
		prisma.organisationUser.updateMany({ where: { userId, organisationId }, data: { isCurrent: true } }),
	]);
	return { admitted: true, userId, created };
}
