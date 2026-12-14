export type OrganisationAccessAction =
	| "organisation.update"
	| "members.invite"
	| "members.remove"
	| "members.role_change";

type OrganisationAccessContext = {
	organisationId: string;
	userId: string;
	action: OrganisationAccessAction;
};

/**
 * Whether this member may manage the organisation.
 *
 * Undefined means "no opinion", and the caller falls back to its owner/admin
 * check. A role that names the permission answers yes; one that does not stays
 * silent rather than saying no, so a custom role never takes an owner's own
 * access away from them.
 */
export async function canManageOrganisation(
	context: OrganisationAccessContext
): Promise<boolean | undefined> {
	const { permissionsForUserInOrganisation } = await import("@/lib/rbac/organisation");
	const permission = context.action === "organisation.update" ? "organisation.manage" : "organisation.members";
	const granted = await permissionsForUserInOrganisation(context.userId, context.organisationId);
	if (!granted) return undefined;
	const { allows } = await import("@/lib/rbac/permissions");
	return allows(granted, permission) ? true : undefined;
}
