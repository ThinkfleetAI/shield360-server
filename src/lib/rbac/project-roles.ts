import getMessage from "@/constants/messages";
import { allows, currentPrincipal, rolesForOrganisation } from "@/lib/rbac/permissions";
import { AUDITOR_ROLE_KEY, PROVIDER_ROLE_KEY, systemRole } from "@/lib/rbac/catalog";
import { RoleError } from "@/lib/rbac/roles";

// SHIELD: project roles — the role a member holds in one project.
//
// A member's project role decides what they may do while they work in that
// project; without one they use their organisation role. How the two combine
// is decided in one place, combineGrants in permissions.ts:
//
//   - Permissions over the organisation as a whole (members, roles, billing
//     and licence, the audit log, the enforcement policy) always come from
//     the organisation role. A project role cannot grant or remove them, so a
//     project administrator cannot hand out roles or reach the subscription.
//   - Everything else comes from the project role, which may be narrower than
//     the organisation role or wider, but only ever in that project.
//   - An owner is never narrowed, so owners cannot be given a project role.
//
// Only somebody who may manage the organisation's members may assign one, and
// the project, the member and the role must all belong to the caller's
// current organisation.

const db = async () => (await import("@/lib/prisma")).default;

/** cuid-shaped ids, and nothing that could be read as anything else. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const isValidId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

export type ProjectMemberView = {
	userId: string;
	name: string | null;
	email: string | null;
	organisationRole: { id: string | null; key: string; name: string };
	/** Null when they use their organisation role here. */
	projectRoleId: string | null;
	isOwner: boolean;
};

async function caller(permission: "organisation.read" | "organisation.members", request?: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new RoleError(m.PROJECT_ROLE_SIGN_IN, 401);
	if (!principal.organisationId) throw new RoleError(m.PROJECT_ROLE_NO_ORGANISATION, 403);
	if (!allows(principal.permissions, permission)) throw new RoleError(m.PROJECT_ROLE_FORBIDDEN, 403);
	return principal as typeof principal & { organisationId: string };
}

/** The project, when it belongs to the organisation. Anything else reads as missing. */
async function projectIn(organisationId: string, projectId: unknown) {
	if (!isValidId(projectId)) throw new RoleError(getMessage().PROJECT_ROLE_INVALID_ID, 400);
	const prisma = await db();
	const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, organisationId: true } });
	if (!project || project.organisationId !== organisationId) {
		throw new RoleError(getMessage().PROJECT_ROLE_NO_PROJECT, 404);
	}
	return project;
}

/** The key of a membership's organisation role, as the resolver reads it. */
function organisationRoleKey(
	membership: { roleId: string | null; role: string },
	roles: { id: string; key: string }[]
) {
	const assigned = membership.roleId ? roles.find((r) => r.id === membership.roleId) : undefined;
	return assigned?.key || systemRole(membership.role)?.key || "member";
}

/** Everybody in a project, their organisation role, and the role they hold there. */
export async function listProjectMembers(projectId: unknown, request?: Request) {
	const principal = await caller("organisation.read", request);
	const project = await projectIn(principal.organisationId, projectId);
	const prisma = await db();
	const [roles, memberships] = await Promise.all([
		rolesForOrganisation(principal.organisationId),
		prisma.organisationUser.findMany({
			where: { organisationId: principal.organisationId },
			select: {
				id: true,
				userId: true,
				roleId: true,
				role: true,
				user: { select: { name: true, email: true } },
				projects: { where: { projectId: project.id }, select: { roleId: true } },
			},
			orderBy: { createdAt: "asc" },
		}),
	]);
	const members: ProjectMemberView[] = memberships
		.filter((membership) => membership.projects.length)
		.map((membership) => {
			const key = organisationRoleKey(membership, roles);
			const role = roles.find((r) => r.id === membership.roleId) || roles.find((r) => r.isSystem && r.key === key);
			return {
				userId: membership.userId,
				name: membership.user?.name ?? null,
				email: membership.user?.email ?? null,
				organisationRole: { id: role?.id ?? null, key, name: role?.name || key },
				projectRoleId: membership.projects[0]?.roleId ?? null,
				isOwner: key === "owner",
			};
		});
	return {
		projectId: project.id,
		members,
		roles: roles.map((r) => ({ id: r.id, key: r.key, name: r.name })),
		canManage: allows(principal.permissions, "organisation.members"),
	};
}

/**
 * Gives a member a role in one project, or (roleId null) returns them to their
 * organisation role there. Returns what changed, for the audit record.
 */
export async function assignProjectRole(projectId: unknown, userId: unknown, roleId: unknown, request?: Request) {
	const m = getMessage();
	const principal = await caller("organisation.members", request);
	if (!isValidId(userId)) throw new RoleError(m.PROJECT_ROLE_INVALID_ID, 400);
	if (roleId !== null && !isValidId(roleId)) throw new RoleError(m.PROJECT_ROLE_INVALID_ID, 400);
	const project = await projectIn(principal.organisationId, projectId);

	const prisma = await db();
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId: principal.organisationId, userId } },
		select: { id: true, roleId: true, role: true },
	});
	if (!membership) throw new RoleError(m.PROJECT_ROLE_NO_MEMBER, 404);
	// SHIELD: auditor access — an Auditor's grants are fixed and in one project only.
	if (membership.role === AUDITOR_ROLE_KEY) throw new RoleError(m.AUDITOR_ROLE_FIXED, 409);
	// SHIELD: managed services — so are a provider's, in every project.
	if (membership.role === PROVIDER_ROLE_KEY) throw new RoleError(m.PROVIDER_ROLE_FIXED, 409);

	if (roleId) {
		const role = await prisma.role.findUnique({ where: { id: roleId } });
		// A role of another organisation reads as missing, never as usable.
		if (!role || !(role.isSystem || role.organisationId === principal.organisationId)) {
			throw new RoleError(m.PROJECT_ROLE_NO_ROLE, 404);
		}
		// Owner means the organisation's owner; within a project, Administrator
		// already allows everything a project can.
		if (role.isSystem && role.key === "owner") throw new RoleError(m.PROJECT_ROLE_OWNER_NOT_PROJECT, 400);
		if (role.isSystem && role.key === AUDITOR_ROLE_KEY) throw new RoleError(m.AUDITOR_ROLE_NOT_ASSIGNABLE, 400);
		if (role.isSystem && role.key === PROVIDER_ROLE_KEY) throw new RoleError(m.PROVIDER_ROLE_NOT_ASSIGNABLE, 400);
	}

	const organisationRole = membership.roleId
		? await prisma.role.findUnique({ where: { id: membership.roleId }, select: { key: true } })
		: null;
	const key = organisationRole?.key || systemRole(membership.role)?.key || "member";
	if (key === "owner" && roleId) throw new RoleError(m.PROJECT_ROLE_OWNER_UNCHANGED, 409);

	const existing = await prisma.projectUser.findUnique({
		where: { projectId_organisationUserId: { projectId: project.id, organisationUserId: membership.id } },
		select: { roleId: true },
	});
	// Every member of an organisation is in each of its projects; a row that
	// is missing is made rather than refused.
	const saved = await prisma.projectUser.upsert({
		where: { projectId_organisationUserId: { projectId: project.id, organisationUserId: membership.id } },
		create: { projectId: project.id, organisationUserId: membership.id, userId, roleId: (roleId as string | null) || null },
		update: { roleId: (roleId as string | null) || null },
		select: { projectId: true, userId: true, roleId: true },
	});
	return { ...saved, previousRoleId: existing?.roleId ?? null, organisationId: principal.organisationId };
}
