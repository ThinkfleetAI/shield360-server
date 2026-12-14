import { AUDITOR_ROLE_KEY, PROVIDER_ROLE_KEY, isDeclared, normalisePermission, PERMISSIONS } from "@/lib/rbac/catalog";
import getMessage from "@/constants/messages";
import {
	allows,
	currentPrincipal,
	grantsOf,
	permissionsForMembership,
	rolesForOrganisation,
	type Principal,
} from "@/lib/rbac/permissions";

// Managing roles: what a customer's administrator can create, change and give
// out.
//
// Two rules keep a role honest. It may only name permissions from the
// catalog, so a role cannot quietly grant something nobody can see in the
// picker; and the roles Shield360 ships cannot be edited, so "Viewer" means
// the same thing in every organisation and in every conversation about it.

const db = async () => (await import("@/lib/prisma")).default;

export type MemberDefaults = {
	/** The role somebody is given when they join. */
	defaultRoleId: string | null;
	/** manual: somebody has to invite them. automatic: signing in is enough. */
	memberProvisioning: "manual" | "automatic";
};

export type RoleView = {
	id: string;
	key: string;
	name: string;
	description: string;
	permissions: string[];
	isSystem: boolean;
	/** How many members hold it. */
	members: number;
};

export class RoleError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

/** The caller, when they may manage roles here. Throws otherwise. */
async function manager(permission: "organisation.roles" | "organisation.members", request?: Request) {
	const principal = await currentPrincipal(request);
	if (!principal) throw new RoleError("Sign in to continue.", 401);
	if (!principal.organisationId) throw new RoleError("Join an organization first.", 403);
	const { allows } = await import("@/lib/rbac/permissions");
	if (!allows(principal.permissions, permission)) {
		throw new RoleError("Your role does not allow this. Ask an administrator.", 403);
	}
	return principal;
}

/**
 * SHIELD: grant ceiling — the catalog permissions `grants` allow that the
 * caller's own grants do not, by name. Empty means the grants stay within
 * the caller's. Measured against the organization role, never a project
 * role, because the roles managed here apply across the organization.
 * Somebody who may manage members or roles must not be able to hand out,
 * or write into a role, more than they hold themselves.
 */
function grantsBeyond(callerGrants: Iterable<string>, grants: string[] | null | undefined): string[] {
	const own = Array.from(callerGrants);
	const given = grants || [];
	return PERMISSIONS.filter((p) => allows(given, p.key) && !allows(own, p.key)).map((p) => p.name);
}

function callerGrants(principal: Principal): Set<string> {
	return principal.organisationPermissions ?? principal.permissions;
}

function beyondError(beyond: string[]) {
	return new RoleError(getMessage().ROLE_BEYOND_YOUR_OWN(beyond.slice(0, 5).join(", "), beyond.length - 5), 403);
}

function refuseBeyondCaller(principal: Principal, grants: string[] | null | undefined) {
	const beyond = grantsBeyond(callerGrants(principal), grants);
	if (beyond.length) throw beyondError(beyond);
}

/** SHIELD: whether a member holds the organization's ownership (the membership's old role name). */
async function isOwnerOf(organisationId: string, userId: string): Promise<boolean> {
	const prisma = await db();
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { role: true },
	});
	return membership?.role === "owner";
}

const slug = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);

/** Keeps a role's grants to permissions that exist, in their canonical form. */
function cleanPermissions(input: unknown): string[] {
	const list = Array.isArray(input) ? input : [];
	const kept = new Set<string>();
	for (const raw of list) {
		if (typeof raw !== "string") continue;
		const key = normalisePermission(raw);
		if (isDeclared(key)) kept.add(key);
	}
	return Array.from(kept).sort();
}

export async function listRoles(
	request?: Request
): Promise<{ roles: RoleView[]; catalog: typeof PERMISSIONS; defaults: MemberDefaults }> {
	const principal = await manager("organisation.members", request);
	const prisma = await db();
	const roles = await rolesForOrganisation(principal.organisationId!);
	const counts = await prisma.organisationUser.groupBy({
		by: ["roleId"],
		where: { organisationId: principal.organisationId! },
		_count: { _all: true },
	});
	const held = new Map(counts.map((c) => [c.roleId, c._count._all]));
	const organisation = await prisma.organisation.findUnique({
		where: { id: principal.organisationId! },
		select: { defaultRoleId: true, memberProvisioning: true },
	});
	return {
		defaults: {
			defaultRoleId: organisation?.defaultRoleId ?? null,
			memberProvisioning: organisation?.memberProvisioning === "automatic" ? "automatic" : "manual",
		},
		roles: roles.map((role) => ({
			id: role.id,
			key: role.key,
			name: role.name,
			description: role.description || "",
			permissions: role.permissions,
			isSystem: role.isSystem,
			members: held.get(role.id) || 0,
		})),
		catalog: PERMISSIONS,
	};
}

export async function createRole(input: { name?: unknown; description?: unknown; permissions?: unknown }, request?: Request) {
	const principal = await manager("organisation.roles", request);
	const name = typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
	if (!name) throw new RoleError("Give the role a name.");
	const key = slug(name);
	if (!key) throw new RoleError("Give the role a name with some letters in it.");
	const permissions = cleanPermissions(input.permissions);
	if (!permissions.length) throw new RoleError("Choose at least one thing the role allows.");
	refuseBeyondCaller(principal, permissions);

	const prisma = await db();
	const clash = await prisma.role.findFirst({ where: { organisationId: principal.organisationId!, key } });
	if (clash) throw new RoleError("A role with that name already exists.", 409);

	return prisma.role.create({
		data: {
			organisationId: principal.organisationId!,
			key,
			name,
			description: typeof input.description === "string" ? input.description.trim().slice(0, 500) : null,
			permissions,
			createdByUserId: principal.userId,
		},
	});
}

export async function updateRole(id: string, input: { name?: unknown; description?: unknown; permissions?: unknown }, request?: Request) {
	const principal = await manager("organisation.roles", request);
	const prisma = await db();
	const role = await prisma.role.findUnique({ where: { id } });
	if (!role) throw new RoleError("No such role.", 404);
	// Checked before ownership: a system role belongs to no organisation, and
	// "you cannot change the provided roles" is the useful answer.
	if (role.isSystem) throw new RoleError("The roles Shield360 provides cannot be changed. Create your own instead.", 403);
	if (role.organisationId !== principal.organisationId) throw new RoleError("No such role.", 404);

	const permissions = input.permissions === undefined ? role.permissions : cleanPermissions(input.permissions);
	if (!permissions.length) throw new RoleError("A role has to allow something.");
	// SHIELD: grant ceiling — neither widen a role beyond the caller, nor
	// change one that already reaches further than they do.
	refuseBeyondCaller(principal, role.permissions);
	refuseBeyondCaller(principal, permissions);
	return prisma.role.update({
		where: { id },
		data: {
			name: typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 80) : role.name,
			description: typeof input.description === "string" ? input.description.trim().slice(0, 500) : role.description,
			permissions,
		},
	});
}

export async function deleteRole(id: string, request?: Request) {
	const principal = await manager("organisation.roles", request);
	const prisma = await db();
	const role = await prisma.role.findUnique({ where: { id } });
	if (!role) throw new RoleError("No such role.", 404);
	if (role.isSystem) throw new RoleError("The roles Shield360 provides cannot be deleted.", 403);
	if (role.organisationId !== principal.organisationId) throw new RoleError("No such role.", 404);
	// Deleting a role people hold would silently drop them to the fallback, so
	// they are moved deliberately first.
	// SHIELD: project roles — a role held in a project counts too; dropping it
	// would silently return that member to their organisation role there.
	const held =
		(await prisma.organisationUser.count({ where: { roleId: id } })) +
		(await prisma.projectUser.count({ where: { roleId: id } }));
	if (held) throw new RoleError(`${held} ${held === 1 ? "person holds" : "people hold"} this role. Give them another one first.`, 409);
	await prisma.role.delete({ where: { id } });
	return { deleted: true };
}

/** Gives a member a role, or clears it back to what their membership says. */
export async function assignRole(userId: string, roleId: string | null, request?: Request) {
	const principal = await manager("organisation.members", request);
	const prisma = await db();
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId: principal.organisationId!, userId } },
	});
	if (!membership) throw new RoleError("They are not in this organization.", 404);
	// SHIELD: auditor access — an Auditor is invited with an environment and an
	// expiry and removed to end it; their role never changes, and nobody else
	// is given theirs.
	if (membership.role === AUDITOR_ROLE_KEY) throw new RoleError(getMessage().AUDITOR_ROLE_FIXED, 409);
	// SHIELD: managed services — a provider's staff member is let in by a grant and removed by revoking it.
	if (membership.role === PROVIDER_ROLE_KEY) throw new RoleError(getMessage().PROVIDER_ROLE_FIXED, 409);

	if (roleId) {
		const role = await prisma.role.findUnique({ where: { id: roleId } });
		const usable = role && (role.isSystem || role.organisationId === principal.organisationId);
		if (!usable) throw new RoleError("No such role.", 404);
		if (role.isSystem && role.key === AUDITOR_ROLE_KEY) throw new RoleError(getMessage().AUDITOR_ROLE_NOT_ASSIGNABLE, 400);
		if (role.isSystem && role.key === PROVIDER_ROLE_KEY) throw new RoleError(getMessage().PROVIDER_ROLE_NOT_ASSIGNABLE, 400);
	}

	// SHIELD: ownership and the grant ceiling. Only an owner makes an owner or
	// changes an owner's role, as with invitations. Otherwise the caller may
	// give only a role within their own grants, and only to somebody whose
	// current role is within them too, so a member manager cannot promote
	// themselves or reshape somebody above them.
	const target = roleId ? await prisma.role.findUnique({ where: { id: roleId } }) : null;
	const touchesOwnership = membership.role === "owner" || (target?.isSystem && target.key === "owner");
	if (touchesOwnership && !(await isOwnerOf(principal.organisationId!, principal.userId))) {
		throw new RoleError(getMessage().ROLE_OWNER_CHANGE_ONLY_BY_OWNER, 403);
	}
	const current = await permissionsForMembership({ roleId: membership.roleId, role: membership.role });
	if (grantsBeyond(callerGrants(principal), current.permissions).length) {
		throw new RoleError(getMessage().ROLE_MEMBER_ABOVE_YOU, 403);
	}
	if (target) refuseBeyondCaller(principal, grantsOf(target));

	// The last owner keeps their role: an organisation nobody can administer
	// needs support to rescue, and that is a worse outcome than refusing.
	if (membership.role === "owner" && roleId) {
		const role = await prisma.role.findUnique({ where: { id: roleId } });
		if (role?.key !== "owner") {
			const owners = await prisma.organisationUser.count({
				where: { organisationId: principal.organisationId!, role: "owner" },
			});
			if (owners <= 1) throw new RoleError("This is the only owner. Make somebody else an owner first.", 409);
		}
	}

	// The membership's old name still decides who may manage the organisation
	// itself, so giving somebody a role Shield360 ships keeps the two in step.
	// A role of the organisation's own leaves it alone: it says nothing about
	// ownership.
	const assigned = roleId ? await prisma.role.findUnique({ where: { id: roleId } }) : null;
	// SHIELD: any other role makes the old name "member", except for an owner,
	// whose ownership a role never takes away (only an owner may change it,
	// above). The old name still decides inviting, removing members,
	// organization settings and SSO break-glass, so an Administrator moved to
	// Viewer or to an organization's own role used to keep all of that.
	const legacy = assigned
		? assigned.isSystem && ["owner", "admin", "member"].includes(assigned.key)
			? assigned.key
			: membership.role === "owner"
				? undefined
				: "member"
		: undefined;

	return prisma.organisationUser.update({
		where: { organisationId_userId: { organisationId: principal.organisationId!, userId } },
		data: { roleId, ...(legacy ? { role: legacy } : {}) },
	});
}

/**
 * How this organisation admits people.
 *
 * `automatic` matters for enterprises: somebody who signs in through the
 * organisation's own identity provider is admitted with the default role,
 * rather than waiting for an invitation. It is off unless asked for, because
 * turning it on means anybody the provider will authenticate becomes a member.
 */
export async function setMemberDefaults(
	input: { defaultRoleId?: unknown; memberProvisioning?: unknown },
	request?: Request
): Promise<MemberDefaults> {
	const principal = await manager("organisation.members", request);
	const prisma = await db();

	let defaultRoleId: string | null | undefined;
	if (input.defaultRoleId !== undefined) {
		defaultRoleId = typeof input.defaultRoleId === "string" && input.defaultRoleId ? input.defaultRoleId : null;
		if (defaultRoleId) {
			const role = await prisma.role.findUnique({ where: { id: defaultRoleId } });
			if (!role || !(role.isSystem || role.organisationId === principal.organisationId)) {
				throw new RoleError("No such role.", 404);
			}
			// A default that lets a stranger administer the organisation is a
			// mistake worth refusing rather than recording.
			const grants = grantsOf(role);
			if (allows(grants, "organisation.members") || allows(grants, "organisation.roles")) {
				throw new RoleError("A default role cannot be one that manages the organization.", 400);
			}
			// SHIELD: grant ceiling — nor one that allows more than the caller.
			refuseBeyondCaller(principal, grants);
			// SHIELD: auditor access — Auditors are only ever invited as such.
			if (role.isSystem && role.key === AUDITOR_ROLE_KEY) throw new RoleError(getMessage().AUDITOR_ROLE_NOT_ASSIGNABLE, 400);
			// SHIELD: managed services — nor are a provider's staff.
			if (role.isSystem && role.key === PROVIDER_ROLE_KEY) throw new RoleError(getMessage().PROVIDER_ROLE_NOT_ASSIGNABLE, 400);
		}
	}

	const provisioning =
		input.memberProvisioning === "automatic" ? "automatic" : input.memberProvisioning === "manual" ? "manual" : undefined;

	const organisation = await prisma.organisation.update({
		where: { id: principal.organisationId! },
		data: {
			...(defaultRoleId !== undefined ? { defaultRoleId } : {}),
			...(provisioning ? { memberProvisioning: provisioning } : {}),
		},
		select: { defaultRoleId: true, memberProvisioning: true },
	});
	return {
		defaultRoleId: organisation.defaultRoleId,
		memberProvisioning: organisation.memberProvisioning === "automatic" ? "automatic" : "manual",
	};
}

/**
 * The role a new member starts with: the organisation's default, or Member.
 * Used when an invitation is accepted and when somebody is admitted by their
 * identity provider.
 */
export async function defaultRoleFor(organisationId: string): Promise<string | null> {
	const prisma = await db();
	const organisation = await prisma.organisation.findUnique({
		where: { id: organisationId },
		select: { defaultRoleId: true },
	});
	if (organisation?.defaultRoleId) return organisation.defaultRoleId;
	const member = await prisma.role.findFirst({ where: { isSystem: true, key: "member" } });
	return member?.id ?? null;
}

/**
 * SHIELD: invitations with a role — the role an invitation may carry, checked
 * when it is made. Null means "the organisation's default". Refused: a role
 * that is neither a system role nor this organisation's own, the Auditor and
 * provider roles (each has its own invitation), and Owner unless the inviter
 * is an owner: somebody who manages members must not mint owners above them.
 */
export async function invitationRoleFor(organisationId: string, roleId: unknown, inviterUserId: string): Promise<string | null> {
	if (roleId === undefined || roleId === null || roleId === "") return null;
	if (typeof roleId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(roleId)) throw new RoleError("No such role.", 400);
	const prisma = await db();
	const role = await prisma.role.findUnique({ where: { id: roleId } });
	const usable = role && (role.isSystem || role.organisationId === organisationId);
	if (!usable) throw new RoleError("No such role.", 404);
	if (role.isSystem && role.key === AUDITOR_ROLE_KEY) throw new RoleError(getMessage().AUDITOR_ROLE_NOT_ASSIGNABLE, 400);
	if (role.isSystem && role.key === PROVIDER_ROLE_KEY) throw new RoleError(getMessage().PROVIDER_ROLE_NOT_ASSIGNABLE, 400);
	const inviter = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId: inviterUserId } },
		select: { role: true, roleId: true },
	});
	if (role.isSystem && role.key === "owner") {
		if (inviter?.role !== "owner") throw new RoleError(getMessage().INVITE_OWNER_ONLY_BY_OWNER, 403);
		return role.id;
	}
	// SHIELD: grant ceiling — an invitation carries no more than the inviter holds.
	const inviterGrants = inviter ? (await permissionsForMembership(inviter)).permissions : [];
	const beyond = grantsBeyond(inviterGrants, grantsOf(role));
	if (beyond.length) throw beyondError(beyond);
	return role.id;
}

/**
 * The membership fields a joining person gets: the role their invitation
 * carried when it still exists and may be used here, otherwise the
 * organisation's default. `role` keeps the old name in step for the roles
 * Shield360 ships, as assignRole does.
 */
export async function joiningRoleFields(organisationId: string, invitedRoleId?: string | null): Promise<{ role: string; roleId: string | null }> {
	const prisma = await db();
	if (invitedRoleId) {
		const role = await prisma.role.findUnique({ where: { id: invitedRoleId } });
		const usable =
			role &&
			(role.isSystem || role.organisationId === organisationId) &&
			!(role.isSystem && (role.key === AUDITOR_ROLE_KEY || role.key === PROVIDER_ROLE_KEY));
		if (usable) {
			const legacy = role.isSystem && ["owner", "admin", "member"].includes(role.key) ? role.key : "member";
			return { role: legacy, roleId: role.id };
		}
	}
	return { role: "member", roleId: await defaultRoleFor(organisationId) };
}
