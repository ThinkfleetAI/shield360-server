import { PROVIDER_ROLE_KEY, systemRole } from "@/lib/rbac/catalog";
import { grantsOf } from "@/lib/rbac/permissions";

const db = async () => (await import("@/lib/prisma")).default;

// One member's permissions in one organisation, whichever organisation they
// are currently working in. Kept apart from the request-scoped resolver so the
// organisation code can ask about a member without a request in hand.

export async function permissionsForUserInOrganisation(
	userId: string,
	organisationId: string
): Promise<string[] | null> {
	const prisma = await db();
	const membership = await Promise.resolve(prisma.organisationUser
		.findUnique({
			where: { organisationId_userId: { organisationId, userId } },
			select: { roleId: true, role: true },
		}))
		.catch(() => null);
	if (!membership) return null;
	// SHIELD: managed services — a provider's staff member holds their grants
	// only in a signed-in request, where the grant's expiry is checked
	// (rbac/permissions.ts); nothing that asks without one gets any.
	if (membership.role === PROVIDER_ROLE_KEY) return null;
	if (membership.roleId) {
		const role = await prisma.role.findUnique({ where: { id: membership.roleId } }).catch(() => null);
		// SHIELD: a system role grants what the catalog says, not what its row
		// held when it was copied (grantsOf), as in a signed-in request.
		if (role) return grantsOf(role);
	}
	return systemRole(membership.role)?.permissions ?? null;
}
