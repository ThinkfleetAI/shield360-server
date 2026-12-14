import prisma from "@/lib/prisma";

// SHIELD: agent identity coverage — who may be, and still is, an agent's
// owner. An owner is a member of the agent's organisation who is not an
// Auditor and whom the identity provider has not deactivated. Removing a
// member (by hand, by SCIM or by a mirrored team removal) deletes their
// membership; a SCIM record left inactive is checked as well, so an owner
// whose deprovisioning could not remove the membership (a protected member)
// still reads as gone while their provider says so.

/** The organisation an environment (database config) belongs to. */
export async function organisationOfTenant(tenantId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	return config?.project?.organisationId ?? null;
}

/** Of `userIds`, those who are active members of the organisation able to own an agent. */
export async function activeOwnerIds(organisationId: string | null, userIds: (string | null | undefined)[]): Promise<Set<string>> {
	const wanted = Array.from(new Set(userIds.filter((v): v is string => !!v)));
	if (!organisationId || !wanted.length) return new Set();
	const [members, deactivated] = await Promise.all([
		prisma.organisationUser.findMany({ where: { organisationId, userId: { in: wanted } }, select: { userId: true, role: true } }),
		prisma.scimUser.findMany({ where: { organisationId, userId: { in: wanted }, active: false }, select: { userId: true } }),
	]);
	const off = new Set(deactivated.map((d) => d.userId));
	return new Set(members.filter((m) => m.role !== "auditor" && !off.has(m.userId)).map((m) => m.userId));
}

export type OwnerState = "active" | "orphaned" | "none";

/** An owner's state: none recorded, still an active member, or gone (orphaned). */
export const ownerStateOf = (ownerUserId: string | null | undefined, active: Set<string>): OwnerState => (!ownerUserId ? "none" : active.has(ownerUserId) ? "active" : "orphaned");
