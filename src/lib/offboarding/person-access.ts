
// Who may export or delete one person's data: an administrator of the
// organisation holding the permission that governs what is collected about
// people in the first place. Checked on the server for every request.

export const PERSON_DATA_PERMISSION = "collector.policy";

export type PersonDataAdmin = { organisationId: string; userId: string; email?: string };

export async function personDataAdmin(request?: Request): Promise<PersonDataAdmin | null> {
	// Loaded here rather than at the top: the permission name above is read
	// by routes that must not pull in the session stack to learn it.
	const { getCurrentUser } = await import("@/lib/session");
	const prisma = (await import("@/lib/prisma")).default;
	const user = await Promise.resolve()
		.then(() => getCurrentUser())
		.catch(() => null);
	if (!user?.id) return null;
	const membership = await prisma.organisationUser.findFirst({
		where: { userId: user.id, isCurrent: true },
		select: { organisationId: true },
	});
	if (!membership) return null;
	const { currentPrincipal, allowsOrganisationWide } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal || principal.kind !== "user" || principal.organisationId !== membership.organisationId) return null;
	// SHIELD: project roles — every database of the organisation is searched,
	// so only the organisation role counts.
	if (!allowsOrganisationWide(principal, PERSON_DATA_PERMISSION)) return null;
	return { organisationId: membership.organisationId, userId: user.id, email: user.email || undefined };
}
