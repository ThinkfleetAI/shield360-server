import { roleKeyForGroups } from "@/lib/sso/config";

// SHIELD: SAML and SCIM — adding, re-roling and removing members on the
// identity provider's word.
//
// The organisation's owner (its creator, or a member holding the owner role)
// and its break-glass account are never changed or removed this way: the
// identity provider manages the workforce, not the account that is the way
// back in when the provider is wrong.

const db = async () => (await import("@/lib/prisma")).default;

/** Whether the identity provider may not change or remove this member. */
export async function isProtectedMember(organisationId: string, userId: string): Promise<boolean> {
	const prisma = await db();
	const organisation = await prisma.organisation.findUnique({
		where: { id: organisationId },
		select: { createdByUserId: true, ssoConfig: { select: { breakGlassUserId: true } } },
	});
	if (!organisation) return true;
	if (organisation.createdByUserId === userId || organisation.ssoConfig?.breakGlassUserId === userId) return true;
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { role: true },
	});
	return membership?.role === "owner";
}

export type MembershipResult = { status: "existing" | "created" } | { status: "no_seat" };

/** Makes the user a member (with the mapped or default role) unless they already are. */
export async function ensureMembership(
	organisationId: string,
	userId: string,
	groups: string[],
	roleMap: Record<string, string>
): Promise<MembershipResult> {
	const prisma = await db();
	const existing = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { id: true },
	});
	if (existing) return { status: "existing" };

	const { checkPlanLimit } = await import("@/lib/billing/limits");
	if (await checkPlanLimit(organisationId, "seats")) return { status: "no_seat" };

	const { roleForGroups } = await import("@/lib/sso/provision");
	const { roleId } = await roleForGroups(organisationId, groups, roleMap);
	const hasCurrent = await prisma.organisationUser.findFirst({ where: { userId, isCurrent: true }, select: { id: true } });
	await prisma.organisationUser.create({
		data: { organisationId, userId, role: "member", roleId, isCurrent: !hasCurrent },
	});
	const { shareOrganisationDatabaseConfigs } = await import("@/lib/organisation");
	try {
		await shareOrganisationDatabaseConfigs(organisationId, userId);
	} catch {
		// The member exists either way; sharing can be repeated from the project.
	}
	return { status: "created" };
}

/**
 * Re-applies the mapping to an existing member. Only a group that is mapped
 * changes anything: somebody in no mapped group keeps the role they have,
 * rather than being dropped to the default by a provider that sent no groups.
 */
export async function applyMappedRole(
	organisationId: string,
	userId: string,
	groups: string[],
	roleMap: Record<string, string>
): Promise<{ changed: boolean; roleKey?: string }> {
	if (!roleKeyForGroups(groups, roleMap)) return { changed: false };
	if (await isProtectedMember(organisationId, userId)) return { changed: false };
	const { roleForGroups } = await import("@/lib/sso/provision");
	const { roleId, roleKey } = await roleForGroups(organisationId, groups, roleMap);
	if (!roleId) return { changed: false };
	const prisma = await db();
	const result = await prisma.organisationUser.updateMany({
		where: { organisationId, userId, NOT: { roleId } },
		data: { roleId },
	});
	return { changed: result.count > 0, roleKey };
}

export type Deprovisioned =
	| { status: "removed"; revokedApiKeys: number; sessionsRevoked: boolean }
	| { status: "not_member" }
	| { status: "protected" };

/**
 * Removes a member the identity provider has deactivated or deleted: their
 * links to the organisation's databases, their API keys for it, and the
 * membership, together — as removing a member by hand does — and then their
 * sessions.
 *
 * Sessions are global, not per organisation, so they are ended only where
 * this organisation speaks for the person: it has verified their email
 * domain, or it was their only organisation. Otherwise one organisation's
 * provider could sign somebody out of everywhere else.
 */
export async function deprovisionMember(organisationId: string, userId: string): Promise<Deprovisioned> {
	if (await isProtectedMember(organisationId, userId)) return { status: "protected" };
	const prisma = await db();
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { id: true, isCurrent: true },
	});
	if (!membership) return { status: "not_member" };

	const { revokeMemberAPIKeys } = await import("@/lib/organisation");
	const revokedApiKeys = await prisma.$transaction(async (tx) => {
		await tx.databaseConfigUser.deleteMany({
			where: { userId, databaseConfig: { project: { organisationId } } },
		});
		const revoked = await revokeMemberAPIKeys(tx, organisationId, userId, null);
		await tx.organisationUser.delete({ where: { id: membership.id } });
		if (membership.isCurrent) {
			const next = await tx.organisationUser.findFirst({ where: { userId }, orderBy: { createdAt: "asc" } });
			if (next) await tx.organisationUser.update({ where: { id: next.id }, data: { isCurrent: true } });
		}
		return revoked;
	});

	const remaining = await prisma.organisationUser.count({ where: { userId } });
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
	const { organisationOwnsEmail } = await import("@/lib/sso/domains");
	const speaksForThem = remaining === 0 || (!!user && (await organisationOwnsEmail(organisationId, user.email)));
	if (speaksForThem) {
		const { revokeUserSessions } = await import("@/lib/sso/sessions");
		await revokeUserSessions(userId);
	}
	// SHIELD: agent identity coverage — agents the member owned here are now orphaned.
	try {
		const { onMemberLeftOrganisation } = await import("@/lib/platform/agent-authorization/ownership");
		await onMemberLeftOrganisation(organisationId, userId);
	} catch {
		// The member is removed either way; the daily job raises what this missed.
	}
	return { status: "removed", revokedApiKeys, sessionsRevoked: speaksForThem };
}
