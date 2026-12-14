import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import {
	AUDITOR_PERMISSIONS,
	AUDITOR_ROLE_KEY,
	PERMISSIONS,
	PROVIDER_PERMISSIONS,
	PROVIDER_ROLE_KEY,
	PERMISSION_ALIASES,
	SYSTEM_ROLES,
	grantCovers,
	isOrganisationLevel,
	normalisePermission,
	systemRole,
} from "@/lib/rbac/catalog";

// The session and database code loads when a check runs, not when a route
// module is imported. Every route wraps itself in one of these, so importing
// it eagerly would pull a session stack into all of them.
const db = async () => (await import("@/lib/prisma")).default;

// What the caller may do.
//
// A request is allowed when the role its caller holds in the organisation
// grants the permission the route asked for. Nothing is allowed by default:
// no session, no membership, or a role that does not name the permission, and
// the answer is no.
//
// Roles come from the database. Until an organisation is given roles, the
// membership's old name — owner, admin or member — resolves to the system role
// of that name, so an upgrade changes nobody's access.
//
// SHIELD: project roles. A member may also hold a role in one project. While
// they work in that project it decides what they may do there, narrower or
// wider than their organisation role, with two exceptions: permissions over
// the organisation as a whole (catalog: ORGANISATION_LEVEL_PERMISSIONS) always
// come from the organisation role, and an owner is never narrowed.

export type Principal = {
	kind: "user" | "api_key";
	userId: string;
	organisationId?: string;
	/** The role's key, for messages and the audit log. */
	roleKey: string;
	/** SHIELD: the project the permissions were worked out for, when known. */
	projectId?: string;
	/** SHIELD: the project role that applied there, when one did. */
	projectRoleKey?: string;
	permissions: Set<string>;
	/**
	 * SHIELD: the organisation role's own grants, set only when a project role
	 * changed `permissions`. For checks on data of the whole organisation.
	 */
	organisationPermissions?: Set<string>;
	/**
	 * SHIELD: auditor access — set for an Auditor: the one environment they
	 * may read, and whether their access has ended (then they hold nothing).
	 */
	auditor?: { databaseConfigId: string | null; expiresAt: string | null; ended: boolean };
	/**
	 * SHIELD: managed services — set for a monitoring provider's staff member:
	 * the provider, the grant that let them in, and whether it has ended
	 * (then they hold nothing).
	 */
	provider?: { key: string | null; grantId: string | null; expiresAt: string | null; ended: boolean };
};

/** SHIELD: auditor access — the membership columns the resolver reads. */
const AUDITOR_SELECT = { accessExpiresAt: true, scopeDatabaseConfigId: true } as const;

/**
 * SHIELD: auditor access — an Auditor's grants: the Auditor role's read-only
 * permissions, whatever role id or project role the membership carries, and
 * none once their access has ended or outside their one environment.
 * `boundConfigId` is an API key's environment, which must be theirs.
 */
async function auditorPrincipal(
	kind: Principal["kind"],
	userId: string,
	organisationId: string,
	membership: { accessExpiresAt: Date | null; scopeDatabaseConfigId: string | null },
	boundConfigId?: string
): Promise<Principal> {
	const { auditorAccessEnded } = await import("@/lib/auditor/policy");
	const prisma = await db();
	const config = membership.scopeDatabaseConfigId
		? await prisma.databaseConfig.findUnique({
				where: { id: membership.scopeDatabaseConfigId },
				select: { projectId: true, project: { select: { organisationId: true } } },
			})
		: null;
	const inOrganisation = !!config?.projectId && config.project?.organisationId === organisationId;
	const ended =
		!inOrganisation ||
		auditorAccessEnded(membership) ||
		(boundConfigId !== undefined && boundConfigId !== membership.scopeDatabaseConfigId);
	const grants = new Set(ended ? [] : AUDITOR_PERMISSIONS);
	return {
		kind,
		userId,
		organisationId,
		roleKey: AUDITOR_ROLE_KEY,
		projectId: inOrganisation ? config!.projectId! : undefined,
		permissions: grants,
		organisationPermissions: grants,
		auditor: {
			databaseConfigId: inOrganisation ? membership.scopeDatabaseConfigId : null,
			expiresAt: membership.accessExpiresAt ? membership.accessExpiresAt.toISOString() : null,
			ended,
		},
	};
}

/** SHIELD: managed services — the grant columns the resolver reads. */
const PROVIDER_SELECT = {
	providerGrant: { select: { id: true, organisationId: true, providerKey: true, expiresAt: true, revokedAt: true } },
} as const;

type ProviderGrantRow = { id: string; organisationId: string; providerKey: string; expiresAt: Date; revokedAt: Date | null } | null;

/**
 * SHIELD: managed services — a provider's staff member's grants: the
 * provider role's, whatever role id or project role the membership carries,
 * and none once the grant has been revoked or has expired, or when it is not
 * this organisation's.
 */
async function providerPrincipal(userId: string, organisationId: string, grant: ProviderGrantRow, projectId?: string | null): Promise<Principal> {
	const { providerGrantEnded } = await import("@/lib/managed/policy");
	const ours = !!grant && grant.organisationId === organisationId;
	const ended = !ours || providerGrantEnded(grant);
	const grants = new Set(ended ? [] : PROVIDER_PERMISSIONS);
	return {
		kind: "user",
		userId,
		organisationId,
		roleKey: PROVIDER_ROLE_KEY,
		projectId: projectId || undefined,
		permissions: grants,
		organisationPermissions: grants,
		provider: {
			key: ours ? grant!.providerKey : null,
			grantId: ours ? grant!.id : null,
			expiresAt: ours ? grant!.expiresAt.toISOString() : null,
			ended,
		},
	};
}

/**
 * Whether a set of grants covers a permission.
 *
 * `*` grants everything and `compliance.*` grants everything beneath it, by
 * segment: `compliance.*` covers `compliance.audit.read` but never
 * `complianceOther.read`.
 */
export function allows(grants: Iterable<string>, wanted: string): boolean {
	const key = normalisePermission(wanted);
	for (const raw of Array.from(grants)) {
		const grant = normalisePermission(raw);
		if (grant === "*") return true;
		if (grant.endsWith(".*")) {
			const prefix = grant.slice(0, -1); // keep the dot
			if (key.startsWith(prefix)) return true;
			continue;
		}
		// A grant covers itself and anything it meant before a split.
		if (grantCovers(grant).includes(key)) return true;
	}
	// SHIELD: permission splits — a check that still names the coarse
	// permission (collector.manage) passes when every finer permission it was
	// split into is granted, so roles built from the finer grants (Administrator,
	// Security) are not locked out of what the coarse grant allowed.
	const parts = PERMISSION_ALIASES[key];
	if (parts?.length) {
		const held = Array.from(grants);
		return parts.every((part) => part !== key && allows(held, part));
	}
	return false;
}

/**
 * SHIELD: a role's grants. A system role's come from the catalog, not its row:
 * customers cannot change system roles, and the row is only a copy made the
 * first time an organisation needed it, so a permission the catalog gave the
 * role later (db_config.read, for one) never reached it and every Viewer and
 * Member was refused pages that needed it.
 */
export function grantsOf(role: { key: string; isSystem?: boolean | null; permissions: string[] }): string[] {
	return (role.isSystem && systemRole(role.key)?.permissions) || role.permissions;
}

/** The permissions a membership carries, from its role or the name it had. */
export async function permissionsForMembership(membership: {
	roleId: string | null;
	role: string;
}): Promise<{ roleKey: string; permissions: string[] }> {
	if (membership.roleId) {
		const prisma = await db();
		const role = await prisma.role.findUnique({ where: { id: membership.roleId } });
		if (role) return { roleKey: role.key, permissions: grantsOf(role) };
	}
	const fallback = systemRole(membership.role) || systemRole("member");
	return { roleKey: fallback!.key, permissions: fallback!.permissions };
}

/**
 * SHIELD: what a member may do in one project, from their organisation role
 * and the role they hold in that project (null when they hold none there).
 *
 * Without a project role, or for an owner, the organisation grants stand as
 * they are. Otherwise every permission in the catalog is decided by one of
 * the two roles: organisation-level ones by the organisation role, the rest
 * by the project role. The answer is the explicit list of what was granted,
 * so a wildcard in either role cannot reach across that line.
 */
export function combineGrants(
	organisation: { roleKey: string; permissions: string[] },
	project: { permissions: string[] } | null
): string[] {
	if (!project || organisation.roleKey === "owner") return organisation.permissions;
	return PERMISSIONS.map((p) => p.key).filter((key) =>
		allows(isOrganisationLevel(key) ? organisation.permissions : project.permissions, key)
	);
}

type ProjectRoleRow = { projectId: string; roleId: string | null };

/**
 * SHIELD: the role a membership holds in a project, if any. `rows` are the
 * membership's project rows that carry a role. A role that has gone, or that
 * belongs to another organisation, is ignored rather than trusted.
 */
async function projectRoleFor(
	rows: ProjectRoleRow[] | undefined,
	projectId: string | null | undefined,
	organisationId: string
): Promise<{ key: string; permissions: string[] } | null> {
	const row = projectId ? rows?.find((r) => r.projectId === projectId && r.roleId) : undefined;
	if (!row?.roleId) return null;
	const prisma = await db();
	const role = await prisma.role.findUnique({ where: { id: row.roleId } });
	if (!role || !(role.isSystem || role.organisationId === organisationId)) return null;
	return { key: role.key, permissions: grantsOf(role) };
}

/**
 * SHIELD: the project a signed-in member is working in — the one they chose,
 * or the organisation's default, which is what the project-scoped routes fall
 * back to as well.
 */
async function workingProjectId(organisationId: string, currentProjectId: string | null | undefined) {
	if (currentProjectId) return currentProjectId;
	const prisma = await db();
	const fallback = await prisma.project.findFirst({
		where: { organisationId, isDefault: true },
		orderBy: { createdAt: "asc" },
		select: { id: true },
	});
	return fallback?.id ?? null;
}

/** SHIELD: a membership's project rows that carry a role, for the lookups above. */
const PROJECT_ROLES_SELECT = {
	where: { roleId: { not: null } },
	select: { projectId: true, roleId: true },
} as const;

/**
 * SHIELD: whether the organisation role alone allows a permission — for a
 * check on data or settings of the whole organisation, which a project role
 * must neither widen nor narrow.
 */
export function allowsOrganisationWide(principal: Pick<Principal, "permissions" | "organisationPermissions">, wanted: string) {
	return allows(principal.organisationPermissions ?? principal.permissions, wanted);
}

/** SHIELD: the organisation role and, when one applies, the project role, combined. */
async function principalGrants(
	membership: { roleId: string | null; role: string; projects?: ProjectRoleRow[] },
	organisationId: string,
	projectId: string | null | undefined
) {
	const organisationRole = await permissionsForMembership(membership);
	const projectRole = membership.projects?.length
		? await projectRoleFor(membership.projects, projectId, organisationId)
		: null;
	const applied = !!projectRole && organisationRole.roleKey !== "owner";
	return {
		roleKey: organisationRole.roleKey,
		projectId: projectId || undefined,
		projectRoleKey: applied ? projectRole!.key : undefined,
		permissions: new Set(combineGrants(organisationRole, projectRole)),
		...(applied ? { organisationPermissions: new Set(organisationRole.permissions) } : {}),
	};
}

/**
 * SHIELD: Command — what a member may do in each of several projects of an
 * organisation, for a view that reads across projects: in each, the grants
 * they would hold while working in it (organisation role, combined with the
 * project role they hold there). Empty for somebody who is not a member, and
 * for an Auditor or a monitoring provider, whose access is fixed to one
 * environment or one list and never reaches across projects.
 */
export async function grantsInProjects(userId: string, organisationId: string, projectIds: string[]): Promise<Map<string, Set<string>>> {
	const out = new Map<string, Set<string>>();
	if (!projectIds.length) return out;
	const prisma = await db();
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { roleId: true, role: true, projects: PROJECT_ROLES_SELECT },
	});
	if (!membership || membership.role === AUDITOR_ROLE_KEY || membership.role === PROVIDER_ROLE_KEY) return out;
	const organisationRole = await permissionsForMembership(membership);
	for (const projectId of Array.from(new Set(projectIds))) {
		const projectRole = membership.projects?.length ? await projectRoleFor(membership.projects, projectId, organisationId) : null;
		out.set(projectId, new Set(combineGrants(organisationRole, projectRole)));
	}
	return out;
}

/**
 * SHIELD: a member acting in one environment (database config) they did not
 * choose in a session: an API key's creator in the key's environment, or a
 * Shield360 for Microsoft 365 sign-in in the environment it was made for.
 * Their role in that environment's organisation and project applies; null
 * when the config has no organisation or they are no longer a member of it.
 */
export async function principalForBoundConfig(kind: Principal["kind"], userId: string, boundConfig: string): Promise<Principal | null> {
	const prisma = await db();
	const config = await prisma.databaseConfig.findUnique({
		where: { id: boundConfig },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	const organisationId = config?.project?.organisationId;
	if (!organisationId) return null;
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { roleId: true, role: true, projects: PROJECT_ROLES_SELECT, ...AUDITOR_SELECT },
	});
	if (!membership) return null;
	// SHIELD: auditor access.
	if (membership.role === AUDITOR_ROLE_KEY) {
		return auditorPrincipal(kind, userId, organisationId, membership, boundConfig);
	}
	// SHIELD: managed services — a provider works in the screens only: an API
	// key one of them made, or any other bound sign-in, is nobody.
	if (membership.role === PROVIDER_ROLE_KEY) return null;
	// SHIELD: a key is bound to one project through its database config, so
	// its creator's role in that project is the one that applies.
	const grants = await principalGrants(membership, organisationId, config?.projectId);
	return { kind, userId, organisationId, ...grants };
}

/** Who is asking, and what they may do. Null when nobody is signed in. */
export async function currentPrincipal(request?: Request): Promise<Principal | null> {
	const headers = request?.headers;
	const auth = headers?.get?.("Authorization") || "";
	const boundConfigHeader = headers?.get?.(MIDDLEWARE_DATABASE_CONFIG_HEADER)?.trim();

	// An API key acts for the person who created it, in the organisation its
	// database config belongs to. A key therefore never reaches further than
	// its creator can, and loses access when their role does.
	if (boundConfigHeader && auth.startsWith("Bearer ")) {
		// SHIELD: the header must name the key's own database config; a key for
		// one config with a header naming another is nobody.
		const { getVerifiedApiKey } = await import("@/helpers/server/api-key-binding");
		const key = await getVerifiedApiKey(request);
		if (!key?.createdByUserId) return null;
		return principalForBoundConfig("api_key", key.createdByUserId, key.databaseConfigId);
	}

	// Wrapped rather than called directly: a session helper that throws, or
	// returns nothing, must read as "nobody is signed in" rather than take the
	// request down.
	const { getCurrentUser } = await import("@/lib/session");
	const user = await Promise.resolve()
		.then(() => getCurrentUser())
		.catch(() => null);
	if (!user) return null;
	const prisma = await db();
	const membership = await prisma.organisationUser.findFirst({
		where: { userId: user.id, isCurrent: true },
		select: {
			organisationId: true,
			roleId: true,
			role: true,
			currentProjectId: true,
			projects: PROJECT_ROLES_SELECT,
			...AUDITOR_SELECT,
			...PROVIDER_SELECT,
		},
	});
	// SHIELD: auditor access.
	if (membership?.role === AUDITOR_ROLE_KEY) {
		return auditorPrincipal("user", user.id, membership.organisationId, membership);
	}
	// SHIELD: managed services.
	if (membership?.role === PROVIDER_ROLE_KEY) {
		return providerPrincipal(user.id, membership.organisationId, membership.providerGrant, membership.currentProjectId);
	}
	if (!membership) {
		// Signed in but in no organisation yet: they can see their own account
		// and nothing of anybody's data.
		return { kind: "user", userId: user.id, roleKey: "none", permissions: new Set() };
	}
	// SHIELD: the default project is only looked up for somebody who holds a
	// project role somewhere; for everybody else it cannot change the answer.
	const projectId = membership.projects?.length
		? await workingProjectId(membership.organisationId, membership.currentProjectId)
		: membership.currentProjectId;
	const grants = await principalGrants(membership, membership.organisationId, projectId);
	return { kind: "user", userId: user.id, organisationId: membership.organisationId, ...grants };
}

export async function hasPermission(wanted: string, request?: Request): Promise<boolean> {
	const principal = await currentPrincipal(request);
	return !!principal && allows(principal.permissions, wanted);
}

/** SHIELD: hasPermission, answered by the organisation role alone. */
export async function hasOrganisationWidePermission(wanted: string, request?: Request): Promise<boolean> {
	const principal = await currentPrincipal(request);
	return !!principal && allowsOrganisationWide(principal, wanted);
}

/** Every permission the caller holds, for the client to hide what it cannot do. */
export async function currentPermissions(request?: Request): Promise<{ roleKey: string; permissions: string[] }> {
	const principal = await currentPrincipal(request);
	return { roleKey: principal?.roleKey || "none", permissions: Array.from(principal?.permissions || []) };
}

/**
 * SHIELD: every system role row brought in line with the catalog, at deploy
 * (lib/startup/node.ts, the migrate step). Access never depended on it — a
 * system role's grants come from the catalog (grantsOf) — but the rows are
 * what the roles screen, exports and anything reading the table show, so a
 * permission added to a system role (red_team.* on Security) is on every
 * existing organization's row after the next deploy, not only after someone
 * opens the roles screen. Idempotent; custom roles are never touched.
 */
export async function syncSystemRoleRows(): Promise<{ checked: number; updated: string[] }> {
	const prisma = await db();
	const rows = await prisma.role.findMany({ where: { isSystem: true }, select: { id: true, key: true, permissions: true }, take: 1000 });
	const updated: string[] = [];
	for (const row of rows) {
		const catalog = systemRole(row.key);
		if (!catalog || [...catalog.permissions].sort().join() === [...row.permissions].sort().join()) continue;
		await prisma.role.update({ where: { id: row.id }, data: { permissions: catalog.permissions } });
		updated.push(row.key);
	}
	return { checked: rows.length, updated };
}

/**
 * The roles an organisation may assign: the ones Shield360 ships, and its own.
 * System roles are rows so a customer can see and copy them, and are created
 * on first use rather than by a migration that would miss organisations made
 * later.
 */
export async function rolesForOrganisation(organisationId: string) {
	const prisma = await db();
	const existing = await prisma.role.findMany({
		where: { OR: [{ organisationId }, { organisationId: null }] },
		orderBy: [{ isSystem: "desc" }, { name: "asc" }],
	});
	const missing = SYSTEM_ROLES.filter((s) => !existing.some((r) => r.isSystem && r.key === s.key));
	// SHIELD: a system role's row is brought back in line with the catalog, so
	// the roles screen shows what the role actually grants (see grantsOf).
	const stale = existing.filter((r) => {
		const catalog = r.isSystem ? systemRole(r.key) : undefined;
		return catalog && [...catalog.permissions].sort().join() !== [...r.permissions].sort().join();
	});
	if (!missing.length && !stale.length) return existing;
	for (const row of stale) {
		await prisma.role.update({ where: { id: row.id }, data: { permissions: systemRole(row.key)!.permissions } });
	}
	if (missing.length) {
		await prisma.role.createMany({
			data: missing.map((s) => ({ key: s.key, name: s.name, description: s.description, permissions: s.permissions, isSystem: true })),
			skipDuplicates: true,
		});
	}
	return prisma.role.findMany({
		where: { OR: [{ organisationId }, { organisationId: null }] },
		orderBy: [{ isSystem: "desc" }, { name: "asc" }],
	});
}
