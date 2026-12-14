// SHIELD: MSP partner — access checks for partner operations.

const db = async () => (await import("@/lib/prisma")).default;

/**
 * Whether the given organisation is a partner organisation.
 */
export async function isPartnerOrganisation(organisationId: string): Promise<boolean> {
	const prisma = await db();
	const org = await prisma.organisation.findUnique({
		where: { id: organisationId },
		select: { isPartner: true },
	});
	return org?.isPartner === true;
}

/**
 * Whether the user is an admin or owner of the given partner organisation.
 */
export async function isPartnerAdmin(
	organisationId: string,
	userId: string
): Promise<boolean> {
	const prisma = await db();
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: { organisationId, userId },
		},
		select: { role: true, roleId: true },
	});
	if (!membership) return false;
	if (membership.role === "owner" || membership.role === "admin") return true;

	if (membership.roleId) {
		const { permissionsForUserInOrganisation } = await import("@/lib/rbac/organisation");
		const { allows } = await import("@/lib/rbac/permissions");
		const granted = await permissionsForUserInOrganisation(userId, organisationId);
		if (granted && allows(granted, "partner.manage")) return true;
	}

	return false;
}

/**
 * Whether the user can view the partner dashboard (admin, owner, or partner.view permission).
 */
export async function canViewPartnerDashboard(
	organisationId: string,
	userId: string
): Promise<boolean> {
	const prisma = await db();
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: { organisationId, userId },
		},
		select: { role: true, roleId: true },
	});
	if (!membership) return false;
	if (membership.role === "owner" || membership.role === "admin") return true;

	if (membership.roleId) {
		const { permissionsForUserInOrganisation } = await import("@/lib/rbac/organisation");
		const { allows } = await import("@/lib/rbac/permissions");
		const granted = await permissionsForUserInOrganisation(userId, organisationId);
		if (granted && (allows(granted, "partner.manage") || allows(granted, "partner.view"))) return true;
	}

	return false;
}

/**
 * Whether the user can enter a client organisation (switch into it) from the partner dashboard.
 * Partner admins/owners can enter any client org; partner viewers cannot.
 */
export async function canEnterClientOrganisation(
	partnerOrgId: string,
	clientOrgId: string,
	userId: string
): Promise<boolean> {
	if (!(await isPartnerOrganisation(partnerOrgId))) return false;
	if (!(await isPartnerAdmin(partnerOrgId, userId))) return false;

	const prisma = await db();
	const clientOrg = await prisma.organisation.findUnique({
		where: { id: clientOrgId },
		select: { partnerOrganisationId: true },
	});
	return clientOrg?.partnerOrganisationId === partnerOrgId;
}
