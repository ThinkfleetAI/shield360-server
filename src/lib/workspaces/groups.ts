import getMessage from "@/constants/messages";
import { WORKSPACE_IDS, isWorkspaceId, type WorkspaceId } from "@/lib/workspaces/catalog";
import { workspacesGranted } from "@/lib/workspaces/access";

// SHIELD: workspaces — access groups: people given workspaces together. A
// member reaches every workspace of every group they are in, added to their
// role's. People join by hand, or through a SCIM group whose display name the
// access group lists. Managing groups needs Manage members; nobody may hand
// out a workspace they cannot enter themselves.

const db = async () => (await import("@/lib/prisma")).default;

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_NAME = 80;
const MAX_DESCRIPTION = 500;
const MAX_MEMBERS = 5_000;
const MAX_DIRECTORY_GROUPS = 50;
const MAX_DIRECTORY_NAME = 256;

export type AccessGroupView = {
	id: string;
	name: string;
	description: string | null;
	workspaces: WorkspaceId[];
	directoryGroups: string[];
	memberIds: string[];
};

export type AccessGroupsPage = {
	groups: AccessGroupView[];
	/** The organisation's members, for the member picker. */
	members: { id: string; name: string | null; email: string | null }[];
	/** SCIM group names pushed by the identity provider, for the directory picker. */
	directoryGroups: string[];
};

export class AccessGroupError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

export type AccessGroupInput = {
	name?: unknown;
	description?: unknown;
	workspaces?: unknown;
	directoryGroups?: unknown;
	memberIds?: unknown;
};

/** The caller, when they may manage members here. Throws otherwise. */
async function manager(request?: Request) {
	const m = getMessage();
	const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal) throw new AccessGroupError(m.ACCESS_GROUP_SIGN_IN, 401);
	if (!principal.organisationId) throw new AccessGroupError(m.ACCESS_GROUP_NO_ORGANISATION, 403);
	const own = principal.organisationPermissions ?? principal.permissions;
	if (!allows(own, "organisation.members")) throw new AccessGroupError(m.ACCESS_GROUP_NOT_ALLOWED, 403);
	return { principal, own, organisationId: principal.organisationId };
}

/** Workspace ids, kept to real ones, in catalog order. */
export function cleanWorkspaces(input: unknown): WorkspaceId[] {
	const list = Array.isArray(input) ? input : [];
	return WORKSPACE_IDS.filter((id) => list.some((value) => value === id && isWorkspaceId(value)));
}

/** SCIM group names: trimmed, distinct, bounded. */
export function cleanDirectoryGroups(input: unknown): string[] {
	const list = Array.isArray(input) ? input : [];
	const kept = new Set<string>();
	for (const raw of list) {
		if (typeof raw !== "string") continue;
		const name = raw.trim();
		if (name && name.length <= MAX_DIRECTORY_NAME) kept.add(name);
		if (kept.size >= MAX_DIRECTORY_GROUPS) break;
	}
	return Array.from(kept);
}

/** Member ids that look like ids; throws on anything else, so a typo never drops someone silently. */
export function cleanMemberIds(input: unknown): string[] | undefined {
	if (input === undefined) return undefined;
	if (!Array.isArray(input) || input.length > MAX_MEMBERS) throw new AccessGroupError(getMessage().ACCESS_GROUP_BAD_MEMBERS);
	const ids = new Set<string>();
	for (const raw of input) {
		if (typeof raw !== "string" || !ID.test(raw)) throw new AccessGroupError(getMessage().ACCESS_GROUP_BAD_MEMBERS);
		ids.add(raw);
	}
	return Array.from(ids);
}

/** The workspaces of `wanted` the caller cannot enter themselves. */
export async function workspacesBeyond(own: Iterable<string>, wanted: readonly WorkspaceId[]): Promise<WorkspaceId[]> {
	// Measured against the caller's role, never their groups: a group cannot be used to grow another.
	const reached = workspacesGranted(own);
	return wanted.filter((id) => !reached.includes(id));
}

async function refuseBeyond(own: Iterable<string>, wanted: readonly WorkspaceId[]) {
	const beyond = await workspacesBeyond(own, wanted);
	if (beyond.length) {
		const m = getMessage();
		throw new AccessGroupError(m.ACCESS_GROUP_BEYOND_YOUR_OWN(beyond.map((id) => m.WORKSPACE_NAMES[id]).join(", ")), 403);
	}
}

const viewOf = (row: {
	id: string;
	name: string;
	description: string | null;
	workspaces: string[];
	directoryGroups: string[];
	members: { userId: string }[];
}): AccessGroupView => ({
	id: row.id,
	name: row.name,
	description: row.description,
	workspaces: cleanWorkspaces(row.workspaces),
	directoryGroups: row.directoryGroups,
	memberIds: row.members.map((member) => member.userId),
});

const GROUP_SELECT = {
	id: true,
	name: true,
	description: true,
	workspaces: true,
	directoryGroups: true,
	members: { select: { userId: true } },
} as const;

/** Only members of the organisation may be added. */
async function membersOf(organisationId: string, ids: string[]): Promise<string[]> {
	if (!ids.length) return [];
	const prisma = await db();
	const rows = await prisma.organisationUser.findMany({ where: { organisationId, userId: { in: ids } }, select: { userId: true } });
	const found = new Set(rows.map((row) => row.userId));
	if (ids.some((id) => !found.has(id))) throw new AccessGroupError(getMessage().ACCESS_GROUP_NOT_A_MEMBER);
	return ids;
}

export async function listAccessGroups(request?: Request): Promise<AccessGroupsPage> {
	const { organisationId } = await manager(request);
	const prisma = await db();
	const [groups, memberships, directory] = await Promise.all([
		prisma.accessGroup.findMany({ where: { organisationId }, select: GROUP_SELECT, orderBy: { name: "asc" } }),
		prisma.organisationUser.findMany({ where: { organisationId }, select: { user: { select: { id: true, name: true, email: true } } } }),
		prisma.scimGroup.findMany({ where: { organisationId }, select: { displayName: true }, orderBy: { displayName: "asc" } }),
	]);
	return {
		groups: groups.map(viewOf),
		members: memberships.map(({ user }) => ({ id: user.id, name: user.name ?? null, email: user.email ?? null })),
		directoryGroups: directory.map((group) => group.displayName),
	};
}

export async function createAccessGroup(input: AccessGroupInput, request?: Request): Promise<AccessGroupView> {
	const m = getMessage();
	const { principal, own, organisationId } = await manager(request);
	const name = typeof input.name === "string" ? input.name.trim().slice(0, MAX_NAME) : "";
	if (!name) throw new AccessGroupError(m.ACCESS_GROUP_NAME_REQUIRED);
	const workspaces = cleanWorkspaces(input.workspaces);
	if (!workspaces.length) throw new AccessGroupError(m.ACCESS_GROUP_WORKSPACE_REQUIRED);
	await refuseBeyond(own, workspaces);
	const memberIds = await membersOf(organisationId, cleanMemberIds(input.memberIds) ?? []);
	const prisma = await db();
	const clash = await prisma.accessGroup.findFirst({ where: { organisationId, name }, select: { id: true } });
	if (clash) throw new AccessGroupError(m.ACCESS_GROUP_NAME_TAKEN, 409);
	const row = await prisma.accessGroup.create({
		data: {
			organisationId,
			name,
			description: typeof input.description === "string" ? input.description.trim().slice(0, MAX_DESCRIPTION) || null : null,
			workspaces,
			directoryGroups: cleanDirectoryGroups(input.directoryGroups),
			createdByUserId: principal.userId,
			members: { create: memberIds.map((userId) => ({ userId, addedByUserId: principal.userId })) },
		},
		select: GROUP_SELECT,
	});
	return viewOf(row);
}

export async function updateAccessGroup(id: string, input: AccessGroupInput, request?: Request): Promise<AccessGroupView> {
	const m = getMessage();
	if (!ID.test(id)) throw new AccessGroupError(m.ACCESS_GROUP_NOT_FOUND, 404);
	const { principal, own, organisationId } = await manager(request);
	const prisma = await db();
	const group = await prisma.accessGroup.findUnique({ where: { id }, select: { organisationId: true, name: true, workspaces: true } });
	if (!group || group.organisationId !== organisationId) throw new AccessGroupError(m.ACCESS_GROUP_NOT_FOUND, 404);
	// Neither change a group that already reaches further than the caller, nor widen one beyond them.
	await refuseBeyond(own, cleanWorkspaces(group.workspaces));
	const workspaces = input.workspaces === undefined ? undefined : cleanWorkspaces(input.workspaces);
	if (workspaces && !workspaces.length) throw new AccessGroupError(m.ACCESS_GROUP_WORKSPACE_REQUIRED);
	if (workspaces) await refuseBeyond(own, workspaces);
	const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, MAX_NAME) : undefined;
	if (name && name !== group.name) {
		const clash = await prisma.accessGroup.findFirst({ where: { organisationId, name, NOT: { id } }, select: { id: true } });
		if (clash) throw new AccessGroupError(m.ACCESS_GROUP_NAME_TAKEN, 409);
	}
	const cleanIds = cleanMemberIds(input.memberIds);
	const memberIds = cleanIds === undefined ? undefined : await membersOf(organisationId, cleanIds);
	const row = await prisma.$transaction(async (tx) => {
		if (memberIds) {
			await tx.accessGroupMember.deleteMany({ where: { groupId: id, userId: { notIn: memberIds } } });
			const existing = await tx.accessGroupMember.findMany({ where: { groupId: id }, select: { userId: true } });
			const have = new Set(existing.map((member) => member.userId));
			const added = memberIds.filter((userId) => !have.has(userId));
			if (added.length) await tx.accessGroupMember.createMany({ data: added.map((userId) => ({ groupId: id, userId, addedByUserId: principal.userId })) });
		}
		return tx.accessGroup.update({
			where: { id },
			data: {
				...(name ? { name } : {}),
				...(typeof input.description === "string" ? { description: input.description.trim().slice(0, MAX_DESCRIPTION) || null } : {}),
				...(workspaces ? { workspaces } : {}),
				...(input.directoryGroups !== undefined ? { directoryGroups: cleanDirectoryGroups(input.directoryGroups) } : {}),
			},
			select: GROUP_SELECT,
		});
	});
	return viewOf(row);
}

export async function deleteAccessGroup(id: string, request?: Request): Promise<{ deleted: true }> {
	const m = getMessage();
	if (!ID.test(id)) throw new AccessGroupError(m.ACCESS_GROUP_NOT_FOUND, 404);
	const { own, organisationId } = await manager(request);
	const prisma = await db();
	const group = await prisma.accessGroup.findUnique({ where: { id }, select: { organisationId: true, workspaces: true } });
	if (!group || group.organisationId !== organisationId) throw new AccessGroupError(m.ACCESS_GROUP_NOT_FOUND, 404);
	await refuseBeyond(own, cleanWorkspaces(group.workspaces));
	await prisma.accessGroup.delete({ where: { id } });
	return { deleted: true };
}

/**
 * The workspaces a person's groups give them in an organisation: groups they
 * were added to, and groups listing a SCIM group they are in. Empty when
 * nothing can be read: a group only ever adds, so an outage takes nothing
 * the role gives.
 */
export async function groupWorkspacesFor(organisationId: string, userId: string): Promise<WorkspaceId[]> {
	if (!ID.test(organisationId) || !ID.test(userId)) return [];
	try {
		const prisma = await db();
		const scim = await prisma.scimGroupMember.findMany({
			where: { scimUser: { organisationId, userId, active: true } },
			select: { group: { select: { displayName: true } } },
		});
		const directory = scim.map((row) => row.group.displayName);
		const groups = await prisma.accessGroup.findMany({
			where: {
				organisationId,
				OR: [{ members: { some: { userId } } }, ...(directory.length ? [{ directoryGroups: { hasSome: directory } }] : [])],
			},
			select: { workspaces: true },
		});
		return cleanWorkspaces(groups.flatMap((group) => group.workspaces));
	} catch {
		return [];
	}
}
