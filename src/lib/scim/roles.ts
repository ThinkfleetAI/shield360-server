import { roleKeyForGroups } from "@/lib/sso/config";
import { getSsoSettings, roleMapObject } from "@/lib/sso/settings";

// SHIELD: SCIM — group membership drives roles, through the organisation's
// group-to-role mapping (the same one SAML sign-in reads).
//
// A person in a mapped group gets that group's role. A person who leaves every
// mapped group, and whose role was one the mapping gives, goes back to the
// organisation's default role: losing the group loses the access. A role an
// administrator gave by hand, outside the mapping, is left alone.

const db = async () => (await import("@/lib/prisma")).default;

export async function syncScimRoles(organisationId: string, scimUserIds: string[]): Promise<number> {
	if (!scimUserIds.length) return 0;
	const prisma = await db();
	const roleMap = roleMapObject((await getSsoSettings(organisationId)).roleMap);
	if (!Object.keys(roleMap).length) return 0;

	const users = await prisma.scimUser.findMany({
		where: { organisationId, id: { in: scimUserIds }, active: true },
		select: { userId: true, groups: { select: { group: { select: { displayName: true } } } } },
	});
	const mappedRoleKeys = new Set(Object.values(roleMap));
	const { applyMappedRole, isProtectedMember } = await import("@/lib/sso/membership");
	let changed = 0;
	for (const user of users) {
		const groups = user.groups.map((g) => g.group.displayName);
		if (roleKeyForGroups(groups, roleMap)) {
			if ((await applyMappedRole(organisationId, user.userId, groups, roleMap)).changed) changed += 1;
			continue;
		}
		if (await isProtectedMember(organisationId, user.userId)) continue;
		const membership = await prisma.organisationUser.findUnique({
			where: { organisationId_userId: { organisationId, userId: user.userId } },
			select: { id: true, assignedRole: { select: { key: true } } },
		});
		if (!membership?.assignedRole || !mappedRoleKeys.has(membership.assignedRole.key)) continue;
		const { defaultRoleFor } = await import("@/lib/rbac/roles");
		const roleId = await defaultRoleFor(organisationId);
		await prisma.organisationUser.update({ where: { id: membership.id }, data: { roleId } });
		changed += 1;
	}
	return changed;
}
