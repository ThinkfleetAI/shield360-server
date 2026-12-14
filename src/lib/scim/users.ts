import type { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import {
	SCHEMA,
	isRecord,
	listResponse,
	pagination,
	parseEqFilter,
	parsePatch,
	scimBoolean,
	scimError,
	scimJson,
	scimString,
} from "@/lib/scim/protocol";

// SHIELD: SCIM 2.0 Users for one organisation.
//
// A SCIM user is a provisioning record pointing at a Shield360 user. Active,
// it is a member of the organisation; deactivated (or deleted) it is not —
// the membership, the person's API keys for the organisation and their links
// to its databases go, and their sessions end (lib/sso/membership.ts). The
// record itself stays while deactivated, so the provider can read it back
// and reactivate it.

const db = async () => (await import("@/lib/prisma")).default;

export type ScimAudit = { action: string; targetType: string; targetId?: string; metadata?: Record<string, unknown> };
export type Outcome = { response: Response; audit?: ScimAudit };

type Row = Prisma.ScimUserGetPayload<{
	include: { user: { select: { email: true } }; groups: { select: { group: { select: { id: true; displayName: true } } } } };
}>;
const INCLUDE = {
	user: { select: { email: true } },
	groups: { select: { group: { select: { id: true, displayName: true } } } },
} as const;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,}$/;

export function userResource(row: Row, baseUrl: string) {
	const formatted = [row.givenName, row.familyName].filter(Boolean).join(" ") || undefined;
	return {
		schemas: [SCHEMA.user],
		id: row.id,
		...(row.externalId ? { externalId: row.externalId } : {}),
		userName: row.userName,
		name: { givenName: row.givenName ?? undefined, familyName: row.familyName ?? undefined, formatted },
		displayName: row.displayName ?? formatted ?? row.userName,
		emails: [{ value: row.user.email, type: "work", primary: true }],
		active: row.active,
		groups: row.groups.map((g) => ({ value: g.group.id, display: g.group.displayName, $ref: `${baseUrl}/Groups/${g.group.id}` })),
		meta: {
			resourceType: "User",
			created: row.createdAt.toISOString(),
			lastModified: row.updatedAt.toISOString(),
			location: `${baseUrl}/Users/${row.id}`,
		},
	};
}

type Fields = {
	userName?: string;
	externalId?: string | null;
	givenName?: string | null;
	familyName?: string | null;
	displayName?: string | null;
	email?: string;
	active?: boolean;
};

/** The writable fields of a User body. Returns the name of the first bad field instead. */
function fieldsFrom(body: Record<string, unknown>): Fields | { bad: string } {
	const out: Fields = {};
	if (body.userName !== undefined) {
		const v = scimString(body.userName);
		if (!v) return { bad: "userName" };
		out.userName = v;
	}
	for (const key of ["externalId", "displayName"] as const) {
		const v = scimString(body[key]);
		if (v === undefined && body[key] !== undefined) return { bad: key };
		if (v !== undefined) out[key] = v;
	}
	if (body.name !== undefined) {
		if (!isRecord(body.name)) return { bad: "name" };
		for (const key of ["givenName", "familyName"] as const) {
			const v = scimString(body.name[key]);
			if (v === undefined && body.name[key] !== undefined) return { bad: `name.${key}` };
			if (v !== undefined) out[key] = v;
		}
	}
	if (body.emails !== undefined) {
		if (!Array.isArray(body.emails)) return { bad: "emails" };
		const emails = body.emails.filter(isRecord);
		const chosen = emails.find((e) => scimBoolean(e.primary) === true) || emails.find((e) => e.type === "work") || emails[0];
		if (chosen) {
			const v = scimString(chosen.value);
			if (!v || !EMAIL.test(v)) return { bad: "emails" };
			out.email = v.toLowerCase();
		}
	}
	if (body.active !== undefined) {
		const v = scimBoolean(body.active);
		if (v === null) return { bad: "active" };
		out.active = v;
	}
	return out;
}

async function findRow(organisationId: string, id: string): Promise<Row | null> {
	if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
	const prisma = await db();
	return prisma.scimUser.findFirst({ where: { id, organisationId }, include: INCLUDE });
}

const notFound = () => scimError(404, getMessage().SCIM_NOT_FOUND);

export async function listUsers(organisationId: string, url: URL, baseUrl: string): Promise<Response> {
	const filter = parseEqFilter(url.searchParams.get("filter"), ["userName", "externalId"]);
	if (filter === "invalid") return scimError(400, getMessage().SCIM_INVALID_FILTER, "invalidFilter");
	const { startIndex, count } = pagination(url);
	const where: Prisma.ScimUserWhereInput = { organisationId };
	if (filter?.attribute === "userName") where.userName = { equals: filter.value, mode: "insensitive" };
	if (filter?.attribute === "externalId") where.externalId = filter.value;
	const prisma = await db();
	const [total, rows] = await Promise.all([
		prisma.scimUser.count({ where }),
		count === 0
			? Promise.resolve([] as Row[])
			: prisma.scimUser.findMany({ where, include: INCLUDE, orderBy: { createdAt: "asc" }, skip: startIndex - 1, take: count }),
	]);
	return listResponse(rows.map((r) => userResource(r, baseUrl)), total, startIndex);
}

export async function getUser(organisationId: string, id: string, baseUrl: string): Promise<Response> {
	const row = await findRow(organisationId, id);
	return row ? scimJson(userResource(row, baseUrl)) : notFound();
}

/**
 * The Shield360 account a new SCIM user points at: an existing one with that
 * email, or a new one.
 *
 * SHIELD: security — SCIM speaks only for addresses on a domain this
 * organisation has verified, whether it is creating an account or linking one
 * that already exists. An unverified domain is refused before the account is
 * looked up, so the answer does not reveal whether the address has an account.
 */
async function accountFor(organisationId: string, email: string, name: string | null): Promise<{ userId: string } | { refused: Response }> {
	const m = getMessage();
	const { organisationOwnsEmail } = await import("@/lib/sso/domains");
	if (!(await organisationOwnsEmail(organisationId, email))) {
		return { refused: scimError(403, m.SCIM_UNVERIFIED_DOMAIN) };
	}
	const prisma = await db();
	const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
	if (existing) {
		const { isDemoAccountId } = await import("@/lib/demo/config");
		if (isDemoAccountId(existing.id)) return { refused: scimError(409, m.SCIM_ACCOUNT_ELSEWHERE, "uniqueness") };
		return { userId: existing.id };
	}
	const { createFederatedUser } = await import("@/lib/user");
	const user = await createFederatedUser({ email, name });
	return { userId: user.id };
}

async function setActive(organisationId: string, row: { id: string; userId: string }, active: boolean): Promise<Response | Record<string, unknown>> {
	const m = getMessage();
	const membership = await import("@/lib/sso/membership");
	if (active) {
		const { getSsoSettings, roleMapObject } = await import("@/lib/sso/settings");
		const roleMap = roleMapObject((await getSsoSettings(organisationId)).roleMap);
		const prisma = await db();
		const groups = await prisma.scimGroupMember.findMany({ where: { scimUserId: row.id }, select: { group: { select: { displayName: true } } } });
		const result = await membership.ensureMembership(organisationId, row.userId, groups.map((g) => g.group.displayName), roleMap);
		if (result.status === "no_seat") return scimError(403, m.SCIM_NO_SEAT);
		return { membership: result.status };
	}
	const result = await membership.deprovisionMember(organisationId, row.userId);
	if (result.status === "protected") return scimError(400, m.SCIM_PROTECTED_MEMBER, "mutability");
	return result.status === "removed"
		? { membership: "removed", revokedApiKeys: result.revokedApiKeys, sessionsRevoked: result.sessionsRevoked }
		: { membership: "none" };
}

export async function createUser(organisationId: string, body: unknown, baseUrl: string): Promise<Outcome> {
	const m = getMessage();
	if (!isRecord(body)) return { response: scimError(400, m.SCIM_MALFORMED, "invalidSyntax") };
	const fields = fieldsFrom(body);
	if ("bad" in fields) return { response: scimError(400, m.SCIM_INVALID_VALUE(fields.bad), "invalidValue") };
	if (!fields.userName) return { response: scimError(400, m.SCIM_USERNAME_REQUIRED, "invalidValue") };
	const email = fields.email || (EMAIL.test(fields.userName) ? fields.userName.toLowerCase() : null);
	if (!email) return { response: scimError(400, m.SCIM_EMAIL_REQUIRED, "invalidValue") };

	const prisma = await db();
	const taken = await prisma.scimUser.findFirst({
		where: { organisationId, userName: { equals: fields.userName, mode: "insensitive" } },
		select: { id: true },
	});
	if (taken) return { response: scimError(409, m.SCIM_USERNAME_TAKEN, "uniqueness") };

	const name = fields.displayName || [fields.givenName, fields.familyName].filter(Boolean).join(" ") || null;
	const account = await accountFor(organisationId, email, name);
	if ("refused" in account) return { response: account.refused };
	const linked = await prisma.scimUser.findUnique({
		where: { organisationId_userId: { organisationId, userId: account.userId } },
		select: { id: true },
	});
	if (linked) return { response: scimError(409, m.SCIM_USERNAME_TAKEN, "uniqueness") };

	const active = fields.active ?? true;
	const created = await prisma.scimUser.create({
		data: {
			organisationId,
			userId: account.userId,
			userName: fields.userName,
			externalId: fields.externalId ?? null,
			givenName: fields.givenName ?? null,
			familyName: fields.familyName ?? null,
			displayName: fields.displayName ?? null,
			active,
		},
	});
	const effect = active ? await setActive(organisationId, created, true) : { membership: "none" };
	if (effect instanceof Response) {
		await prisma.scimUser.delete({ where: { id: created.id } });
		return { response: effect };
	}
	const row = (await findRow(organisationId, created.id))!;
	return {
		response: scimJson(userResource(row, baseUrl), 201, { Location: `${baseUrl}/Users/${row.id}` }),
		audit: { action: "scim.user.create", targetType: "user", targetId: account.userId, metadata: { scimUserId: row.id, active, ...effect } },
	};
}

async function applyFields(organisationId: string, row: Row, fields: Fields, baseUrl: string, action: string): Promise<Outcome> {
	const m = getMessage();
	const prisma = await db();
	if (fields.userName && fields.userName.toLowerCase() !== row.userName.toLowerCase()) {
		const taken = await prisma.scimUser.findFirst({
			where: { organisationId, userName: { equals: fields.userName, mode: "insensitive" }, NOT: { id: row.id } },
			select: { id: true },
		});
		if (taken) return { response: scimError(409, m.SCIM_USERNAME_TAKEN, "uniqueness") };
	}
	let effect: Record<string, unknown> = {};
	if (fields.active !== undefined && fields.active !== row.active) {
		const result = await setActive(organisationId, row, fields.active);
		if (result instanceof Response) return { response: result };
		effect = result;
	}
	await prisma.scimUser.update({
		where: { id: row.id },
		data: {
			userName: fields.userName,
			externalId: fields.externalId,
			givenName: fields.givenName,
			familyName: fields.familyName,
			displayName: fields.displayName,
			active: fields.active,
		},
	});
	if (fields.active === true && !row.active) {
		const { syncScimRoles } = await import("@/lib/scim/roles");
		await syncScimRoles(organisationId, [row.id]);
	}
	const updated = (await findRow(organisationId, row.id))!;
	const deactivated = fields.active === false && row.active;
	return {
		response: scimJson(userResource(updated, baseUrl)),
		audit: {
			action: deactivated ? "scim.user.deactivate" : fields.active === true && !row.active ? "scim.user.reactivate" : action,
			targetType: "user",
			targetId: row.userId,
			metadata: { scimUserId: row.id, changed: Object.keys(fields).join(","), ...effect },
		},
	};
}

export async function replaceUser(organisationId: string, id: string, body: unknown, baseUrl: string): Promise<Outcome> {
	const m = getMessage();
	const row = await findRow(organisationId, id);
	if (!row) return { response: notFound() };
	if (!isRecord(body)) return { response: scimError(400, m.SCIM_MALFORMED, "invalidSyntax") };
	const fields = fieldsFrom(body);
	if ("bad" in fields) return { response: scimError(400, m.SCIM_INVALID_VALUE(fields.bad), "invalidValue") };
	if (!fields.userName) return { response: scimError(400, m.SCIM_USERNAME_REQUIRED, "invalidValue") };
	// A replace that leaves `active` out means active (RFC 7643 default).
	const full: Fields = {
		externalId: null,
		givenName: null,
		familyName: null,
		displayName: null,
		...fields,
		active: fields.active ?? true,
	};
	delete full.email; // The account's email is the person's sign-in; SCIM never changes it.
	return applyFields(organisationId, row, full, baseUrl, "scim.user.replace");
}

/** PATCH paths identity providers send for users (Entra, Okta, Google). */
function patchToFields(ops: ReturnType<typeof parsePatch>): Fields | { bad: string } {
	const merged: Record<string, unknown> = {};
	const name: Record<string, unknown> = {};
	for (const op of ops || []) {
		const value = op.op === "remove" ? null : op.value;
		if (!op.path) {
			if (!isRecord(value)) return { bad: "value" };
			for (const [key, v] of Object.entries(value)) {
				if (/^name\.(givenName|familyName)$/i.test(key)) name[/givenname/i.test(key) ? "givenName" : "familyName"] = v;
				else if (key === "name" && isRecord(v)) Object.assign(name, v);
				else if (/^emails\[type eq "work"\]\.value$/i.test(key)) merged.emails = [{ value: v, primary: true }];
				else merged[key] = v;
			}
			continue;
		}
		const path = op.path;
		if (/^name\.(givenName|familyName)$/i.test(path)) name[/givenname/i.test(path) ? "givenName" : "familyName"] = value;
		else if (/^emails(\[type eq "work"\])?(\.value)?$/i.test(path)) {
			if (op.op === "remove") continue;
			merged.emails = Array.isArray(value) ? value : [{ value: isRecord(value) ? value.value : value, primary: true }];
		} else if (/^(userName|externalId|displayName|active)$/i.test(path)) {
			const key = ["userName", "externalId", "displayName", "active"].find((k) => k.toLowerCase() === path.toLowerCase())!;
			if (key === "userName" && op.op === "remove") return { bad: "userName" };
			merged[key] = value;
		} else return { bad: path };
	}
	if (Object.keys(name).length) merged.name = name;
	if (merged.active === null) return { bad: "active" };
	return fieldsFrom(merged);
}

export async function patchUser(organisationId: string, id: string, body: unknown, baseUrl: string): Promise<Outcome> {
	const m = getMessage();
	const row = await findRow(organisationId, id);
	if (!row) return { response: notFound() };
	const ops = parsePatch(body);
	if (!ops) return { response: scimError(400, m.SCIM_INVALID_PATCH, "invalidSyntax") };
	const fields = patchToFields(ops);
	if ("bad" in fields) return { response: scimError(400, m.SCIM_INVALID_VALUE(fields.bad), "invalidValue") };
	delete fields.email;
	return applyFields(organisationId, row, fields, baseUrl, "scim.user.update");
}

export async function deleteUser(organisationId: string, id: string): Promise<Outcome> {
	const m = getMessage();
	const row = await findRow(organisationId, id);
	if (!row) return { response: notFound() };
	let effect: Record<string, unknown> = { membership: "none" };
	if (row.active) {
		const result = await setActive(organisationId, row, false);
		if (result instanceof Response) return { response: result };
		effect = result;
	} else {
		const { isProtectedMember } = await import("@/lib/sso/membership");
		if (await isProtectedMember(organisationId, row.userId)) return { response: scimError(400, m.SCIM_PROTECTED_MEMBER, "mutability") };
	}
	const prisma = await db();
	await prisma.scimUser.delete({ where: { id: row.id } });
	return {
		response: scimJson(null, 204),
		audit: { action: "scim.user.delete", targetType: "user", targetId: row.userId, metadata: { scimUserId: row.id, ...effect } },
	};
}
