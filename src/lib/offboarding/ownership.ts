import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";

// Who may export or close an organisation: its owner, and nobody else.
//
// Both are irreversible in their own way — an export hands every record the
// organisation holds to whoever downloads it, and a closure ends the service —
// so neither is a permission an organisation can grant through a role. An
// owner is a member whose membership says "owner" (or whose assigned role is
// the system owner role), or the member who created the organisation.
//
// The organisation is always the caller's *current* one, resolved from their
// session, never an id from the request: a caller can only ever act on the
// organisation they are signed in to.

export type OrganisationOwner = {
	organisationId: string;
	userId: string;
	email?: string;
};

export async function isOrganisationOwner(organisationId: string, userId: string): Promise<boolean> {
	if (!organisationId || !userId) return false;
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: {
			role: true,
			assignedRole: { select: { key: true, isSystem: true } },
			organisation: { select: { createdByUserId: true } },
		},
	});
	if (!membership) return false;
	if (membership.role === "owner") return true;
	if (membership.assignedRole?.isSystem && membership.assignedRole.key === "owner") return true;
	return membership.organisation?.createdByUserId === userId;
}

/** The signed-in owner of their current organisation, or null. */
export async function currentOrganisationOwner(): Promise<OrganisationOwner | null> {
	const user = await Promise.resolve()
		.then(() => getCurrentUser())
		.catch(() => null);
	if (!user?.id) return null;
	const membership = await prisma.organisationUser.findFirst({
		where: { userId: user.id, isCurrent: true },
		select: { organisationId: true },
	});
	if (!membership) return null;
	if (!(await isOrganisationOwner(membership.organisationId, user.id))) return null;
	return { organisationId: membership.organisationId, userId: user.id, email: user.email || undefined };
}

/** The signed-in member's current organisation, whatever their role. */
export async function currentOrganisationMember(): Promise<{ organisationId: string; userId: string; email?: string } | null> {
	const user = await Promise.resolve()
		.then(() => getCurrentUser())
		.catch(() => null);
	if (!user?.id) return null;
	const membership = await prisma.organisationUser.findFirst({
		where: { userId: user.id, isCurrent: true },
		select: { organisationId: true },
	});
	if (!membership) return null;
	return { organisationId: membership.organisationId, userId: user.id, email: user.email || undefined };
}
