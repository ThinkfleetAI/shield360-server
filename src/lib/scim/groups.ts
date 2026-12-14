import type { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import {
	SCHEMA,
	isRecord,
	listResponse,
	pagination,
	parseEqFilter,
	parsePatch,
	scimError,
	scimJson,
	scimString,
} from "@/lib/scim/protocol";
import type { Outcome } from "@/lib/scim/users";

// SHIELD: SCIM 2.0 Groups for one organisation. A group's name is what the
// group-to-role mapping matches; every change to who is in a group re-applies
// the mapping to the people it touched (lib/scim/roles.ts).

const db = async () => (await import("@/lib/prisma")).default;

type Row = Prisma.ScimGroupGetPayload<{ include: { members: { select: { scimUser: { select: { id: true; userName: true } } } } } }>;
const INCLUDE = { members: { select: { scimUser: { select: { id: true, userName: true } } } } } as const;
const UUID = /^[0-9a-f-]{36}$/i;
const MAX_MEMBERS_PER_REQUEST = 1000;

export function groupResource(row: Row, baseUrl: string, withMembers = true) {
	return {
		schemas: [SCHEMA.group],
		id: row.id,
		...(row.externalId ? { externalId: row.externalId } : {}),
		displayName: row.displayName,
		...(withMembers
			? { members: row.members.map((m) => ({ value: m.scimUser.id, display: m.scimUser.userName, $ref: `${baseUrl}/Users/${m.scimUser.id}` })) }
			: {}),
		meta: {
			resourceType: "Group",
			created: row.createdAt.toISOString(),
			lastModified: row.updatedAt.toISOString(),
			location: `${baseUrl}/Groups/${row.id}`,
		},
	};
}

async function findRow(organisationId: string, id: string): Promise<Row | null> {
	if (!UUID.test(id)) return null;
	const prisma = await db();
	return prisma.scimGroup.findFirst({ where: { id, organisationId }, include: INCLUDE });
}

const withoutMembers = (url: URL) => /(^|,)\s*members\s*(,|$)/i.test(url.searchParams.get("excludedAttributes") || "");

export async function listGroups(organisationId: string, url: URL, baseUrl: string): Promise<Response> {
	const filter = parseEqFilter(url.searchParams.get("filter"), ["displayName", "externalId"]);
	if (filter === "invalid") return scimError(400, getMessage().SCIM_INVALID_FILTER, "invalidFilter");
	const { startIndex, count } = pagination(url);
	const where: Prisma.ScimGroupWhereInput = { organisationId };
	if (filter?.attribute === "displayName") where.displayName = { equals: filter.value, mode: "insensitive" };
	if (filter?.attribute === "externalId") where.externalId = filter.value;
	const prisma = await db();
	const [total, rows] = await Promise.all([
		prisma.scimGroup.count({ where }),
		count === 0
			? Promise.resolve([] as Row[])
			: prisma.scimGroup.findMany({ where, include: INCLUDE, orderBy: { createdAt: "asc" }, skip: startIndex - 1, take: count }),
	]);
	const members = !withoutMembers(url);
	return listResponse(rows.map((r) => groupResource(r, baseUrl, members)), total, startIndex);
}

export async function getGroup(organisationId: string, id: string, url: URL, baseUrl: string): Promise<Response> {
	const row = await findRow(organisationId, id);
	return row ? scimJson(groupResource(row, baseUrl, !withoutMembers(url))) : scimError(404, getMessage().SCIM_NOT_FOUND);
}

/** Member ids from a `members` value, all of which must be this organisation's SCIM users. */
async function memberIds(organisationId: string, value: unknown): Promise<string[] | null> {
	const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
	if (list.length > MAX_MEMBERS_PER_REQUEST) return null;
	const ids: string[] = [];
	for (const item of list) {
		const id = isRecord(item) ? item.value : item;
		if (typeof id !== "string" || !UUID.test(id)) return null;
		if (!ids.includes(id)) ids.push(id);
	}
	if (!ids.length) return [];
	const prisma = await db();
	const found = await prisma.scimUser.count({ where: { organisationId, id: { in: ids } } });
	return found === ids.length ? ids : null;
}

async function sync(organisationId: string, scimUserIds: string[]) {
	const { syncScimRoles } = await import("@/lib/scim/roles");
	return syncScimRoles(organisationId, Array.from(new Set(scimUserIds)));
}

export async function createGroup(organisationId: string, body: unknown, baseUrl: string): Promise<Outcome> {
	const m = getMessage();
	if (!isRecord(body)) return { response: scimError(400, m.SCIM_MALFORMED, "invalidSyntax") };
	const displayName = scimString(body.displayName);
	if (!displayName) return { response: scimError(400, m.SCIM_GROUP_NAME_REQUIRED, "invalidValue") };
	const externalId = scimString(body.externalId);
	if (externalId === undefined && body.externalId !== undefined) return { response: scimError(400, m.SCIM_INVALID_VALUE("externalId"), "invalidValue") };
	const members = await memberIds(organisationId, body.members);
	if (!members) return { response: scimError(400, m.SCIM_UNKNOWN_MEMBER, "invalidValue") };
	const prisma = await db();
	const taken = await prisma.scimGroup.findFirst({
		where: { organisationId, displayName: { equals: displayName, mode: "insensitive" } },
		select: { id: true },
	});
	if (taken) return { response: scimError(409, m.SCIM_GROUP_NAME_TAKEN, "uniqueness") };
	const created = await prisma.scimGroup.create({
		data: {
			organisationId,
			displayName,
			externalId: externalId ?? null,
			members: { create: members.map((scimUserId) => ({ scimUserId })) },
		},
	});
	const rolesChanged = await sync(organisationId, members);
	const row = (await findRow(organisationId, created.id))!;
	return {
		response: scimJson(groupResource(row, baseUrl), 201, { Location: `${baseUrl}/Groups/${row.id}` }),
		audit: { action: "scim.group.create", targetType: "scim_group", targetId: row.id, metadata: { displayName, members: members.length, rolesChanged } },
	};
}

async function setMembers(groupId: string, add: string[], remove: string[]) {
	const prisma = await db();
	if (remove.length) await prisma.scimGroupMember.deleteMany({ where: { groupId, scimUserId: { in: remove } } });
	if (add.length) await prisma.scimGroupMember.createMany({ data: add.map((scimUserId) => ({ groupId, scimUserId })), skipDuplicates: true });
}

export async function replaceGroup(organisationId: string, id: string, body: unknown, baseUrl: string): Promise<Outcome> {
	const m = getMessage();
	const row = await findRow(organisationId, id);
	if (!row) return { response: scimError(404, m.SCIM_NOT_FOUND) };
	if (!isRecord(body)) return { response: scimError(400, m.SCIM_MALFORMED, "invalidSyntax") };
	const displayName = scimString(body.displayName);
	if (!displayName) return { response: scimError(400, m.SCIM_GROUP_NAME_REQUIRED, "invalidValue") };
	const members = await memberIds(organisationId, body.members);
	if (!members) return { response: scimError(400, m.SCIM_UNKNOWN_MEMBER, "invalidValue") };
	return update(organisationId, row, { displayName, externalId: scimString(body.externalId) ?? null, members }, baseUrl, "scim.group.replace");
}

async function update(
	organisationId: string,
	row: Row,
	change: { displayName?: string; externalId?: string | null; members?: string[]; add?: string[]; remove?: string[] },
	baseUrl: string,
	action: string
): Promise<Outcome> {
	const m = getMessage();
	const prisma = await db();
	if (change.displayName && change.displayName.toLowerCase() !== row.displayName.toLowerCase()) {
		const taken = await prisma.scimGroup.findFirst({
			where: { organisationId, displayName: { equals: change.displayName, mode: "insensitive" }, NOT: { id: row.id } },
			select: { id: true },
		});
		if (taken) return { response: scimError(409, m.SCIM_GROUP_NAME_TAKEN, "uniqueness") };
	}
	const before = row.members.map((mm) => mm.scimUser.id);
	let add = change.add || [];
	let remove = change.remove || [];
	if (change.members) {
		add = change.members.filter((id) => !before.includes(id));
		remove = before.filter((id) => !change.members!.includes(id));
	}
	await setMembers(row.id, add, remove);
	await prisma.scimGroup.update({ where: { id: row.id }, data: { displayName: change.displayName, externalId: change.externalId } });
	// A rename changes what the mapping matches for everybody in the group.
	const renamed = !!change.displayName && change.displayName !== row.displayName;
	const touched = renamed ? [...before, ...add] : [...add, ...remove];
	const rolesChanged = await sync(organisationId, touched);
	const updated = (await findRow(organisationId, row.id))!;
	return {
		response: scimJson(groupResource(updated, baseUrl)),
		audit: {
			action,
			targetType: "scim_group",
			targetId: row.id,
			metadata: { displayName: updated.displayName, added: add.length, removed: remove.length, renamed, rolesChanged },
		},
	};
}

export async function patchGroup(organisationId: string, id: string, body: unknown, baseUrl: string): Promise<Outcome> {
	const m = getMessage();
	const row = await findRow(organisationId, id);
	if (!row) return { response: scimError(404, m.SCIM_NOT_FOUND) };
	const ops = parsePatch(body);
	if (!ops) return { response: scimError(400, m.SCIM_INVALID_PATCH, "invalidSyntax") };
	const change: { displayName?: string; externalId?: string | null; add: string[]; remove: string[]; members?: string[] } = { add: [], remove: [] };
	for (const op of ops) {
		const path = op.path;
		const single = path ? /^members\[value eq "([0-9a-f-]{36})"\]$/i.exec(path) : null;
		if (single && op.op === "remove") {
			change.remove.push(single[1]);
			continue;
		}
		if (path && /^members$/i.test(path)) {
			if (op.op === "remove" && (op.value === undefined || op.value === null)) {
				change.members = [];
				continue;
			}
			const ids = await memberIds(organisationId, op.value);
			if (!ids) return { response: scimError(400, m.SCIM_UNKNOWN_MEMBER, "invalidValue") };
			if (op.op === "add") change.add.push(...ids);
			else if (op.op === "remove") change.remove.push(...ids);
			else change.members = ids;
			continue;
		}
		const fields = path ? { [path]: op.value } : isRecord(op.value) ? op.value : null;
		if (!fields) return { response: scimError(400, m.SCIM_INVALID_PATCH, "invalidSyntax") };
		for (const [key, value] of Object.entries(fields)) {
			if (/^displayName$/i.test(key)) {
				const name = scimString(value);
				if (!name || op.op === "remove") return { response: scimError(400, m.SCIM_GROUP_NAME_REQUIRED, "invalidValue") };
				change.displayName = name;
			} else if (/^externalId$/i.test(key)) {
				const ext = op.op === "remove" ? null : scimString(value);
				if (ext === undefined) return { response: scimError(400, m.SCIM_INVALID_VALUE("externalId"), "invalidValue") };
				change.externalId = ext;
			} else if (/^members$/i.test(key)) {
				const ids = await memberIds(organisationId, value);
				if (!ids) return { response: scimError(400, m.SCIM_UNKNOWN_MEMBER, "invalidValue") };
				if (op.op === "add") change.add.push(...ids);
				else change.members = ids;
			} else return { response: scimError(400, m.SCIM_INVALID_VALUE(key), "invalidValue") };
		}
	}
	return update(organisationId, row, change, baseUrl, "scim.group.update");
}

export async function deleteGroup(organisationId: string, id: string): Promise<Outcome> {
	const m = getMessage();
	const row = await findRow(organisationId, id);
	if (!row) return { response: scimError(404, m.SCIM_NOT_FOUND) };
	const prisma = await db();
	await prisma.scimGroup.delete({ where: { id: row.id } });
	const members = row.members.map((mm) => mm.scimUser.id);
	const rolesChanged = await sync(organisationId, members);
	return {
		response: scimJson(null, 204),
		audit: { action: "scim.group.delete", targetType: "scim_group", targetId: row.id, metadata: { displayName: row.displayName, members: members.length, rolesChanged } },
	};
}
