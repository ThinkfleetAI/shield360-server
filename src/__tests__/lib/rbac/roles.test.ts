/**
 * @jest-environment node
 */
const role = { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(), createMany: jest.fn() };
const organisation = { findUnique: jest.fn(), update: jest.fn() };
const organisationUser = { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn(), count: jest.fn(), groupBy: jest.fn() };
const projectUser = { count: jest.fn(async () => 0) };

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { role, organisationUser, projectUser, organisation, databaseConfig: { findUnique: jest.fn() } } }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
	rolesForOrganisation: jest.fn(),
}));

import { currentPrincipal, rolesForOrganisation } from "@/lib/rbac/permissions";
import { systemRole } from "@/lib/rbac/catalog";
import { assignRole, createRole, defaultRoleFor, deleteRole, invitationRoleFor, joiningRoleFields, listRoles, RoleError, setMemberDefaults, updateRole } from "@/lib/rbac/roles";

const principal = currentPrincipal as jest.Mock;
const orgRoles = rolesForOrganisation as jest.Mock;

const asRole = (permissions: string[]) => ({
	kind: "user",
	userId: "u1",
	organisationId: "org-1",
	roleKey: "admin",
	permissions: new Set(permissions),
});

beforeEach(() => {
	jest.clearAllMocks();
	// Holds everything, so the grant ceiling only bites where a test narrows it.
	principal.mockResolvedValue(asRole(["*"]));
	orgRoles.mockResolvedValue([
		{ id: "sys-owner", key: "owner", name: "Owner", description: "", permissions: ["*"], isSystem: true },
		{ id: "own-1", key: "security-reviewer", name: "Security reviewer", description: "", permissions: ["compliance.read"], isSystem: false, organisationId: "org-1" },
	]);
	organisationUser.groupBy.mockResolvedValue([{ roleId: "own-1", _count: { _all: 2 } }]);
	role.findFirst.mockResolvedValue(null);
	role.create.mockImplementation(async ({ data }: { data: object }) => ({ id: "new", ...data }));
	role.update.mockImplementation(async ({ data }: { data: object }) => ({ id: "own-1", ...data }));
	organisationUser.update.mockImplementation(async ({ data }: { data: object }) => data);
	organisation.findUnique.mockResolvedValue({ defaultRoleId: null, memberProvisioning: "manual" });
	organisation.update.mockImplementation(async ({ data }: { data: object }) => ({ defaultRoleId: null, memberProvisioning: "manual", ...data }));
});

describe("who may manage roles", () => {
	it("refuses someone whose role does not allow it", async () => {
		principal.mockResolvedValue(asRole(["metrics.read"]));
		await expect(createRole({ name: "x", permissions: ["metrics.read"] })).rejects.toMatchObject({ status: 403 });
		await expect(listRoles()).rejects.toBeInstanceOf(RoleError);
	});

	it("refuses when nobody is signed in", async () => {
		principal.mockResolvedValue(null);
		await expect(listRoles()).rejects.toMatchObject({ status: 401 });
	});
});

describe("creating a role", () => {
	it("keeps only permissions that exist, in one spelling", async () => {
		const created = await createRole({
			name: " Security reviewer ",
			permissions: ["compliance.read", "vault:read", "not.a.permission", "compliance.read", 42],
		});
		expect(created).toMatchObject({
			key: "security-reviewer",
			name: "Security reviewer",
			organisationId: "org-1",
			permissions: ["compliance.read", "vault.read"],
		});
	});

	it("needs a name and something it allows", async () => {
		await expect(createRole({ permissions: ["metrics.read"] })).rejects.toMatchObject({ status: 400 });
		await expect(createRole({ name: "Empty", permissions: [] })).rejects.toMatchObject({ status: 400 });
		await expect(createRole({ name: "Only nonsense", permissions: ["nope.nope"] })).rejects.toMatchObject({ status: 400 });
	});

	it("refuses a name already taken", async () => {
		role.findFirst.mockResolvedValue({ id: "own-1" });
		await expect(createRole({ name: "Security reviewer", permissions: ["compliance.read"] })).rejects.toMatchObject({ status: 409 });
	});
});

describe("changing and removing roles", () => {
	it("will not change or delete the roles Shield360 provides", async () => {
		role.findUnique.mockResolvedValue({ id: "sys-owner", key: "owner", isSystem: true, organisationId: null, permissions: ["*"] });
		await expect(updateRole("sys-owner", { name: "Superuser" })).rejects.toMatchObject({ status: 403 });
		await expect(deleteRole("sys-owner")).rejects.toMatchObject({ status: 403 });
	});

	it("will not touch another organization's role", async () => {
		role.findUnique.mockResolvedValue({ id: "other", organisationId: "org-2", isSystem: false, permissions: [] });
		await expect(updateRole("other", { name: "x" })).rejects.toMatchObject({ status: 404 });
	});

	it("refuses to delete a role people still hold", async () => {
		role.findUnique.mockResolvedValue({ id: "own-1", organisationId: "org-1", isSystem: false, permissions: [] });
		organisationUser.count.mockResolvedValue(2);
		await expect(deleteRole("own-1")).rejects.toMatchObject({ status: 409 });
		expect(role.delete).not.toHaveBeenCalled();
	});

	it("refuses to delete a role somebody holds in only one project", async () => {
		role.findUnique.mockResolvedValue({ id: "own-1", organisationId: "org-1", isSystem: false, permissions: [] });
		organisationUser.count.mockResolvedValue(0);
		projectUser.count.mockResolvedValueOnce(1);
		await expect(deleteRole("own-1")).rejects.toMatchObject({ status: 409 });
		expect(role.delete).not.toHaveBeenCalled();
	});
});

describe("giving someone a role", () => {
	beforeEach(() => {
		organisationUser.findUnique.mockResolvedValue({ organisationId: "org-1", userId: "u2", role: "member", roleId: null });
	});

	it("keeps the old membership name in step with a role Shield360 provides", async () => {
		role.findUnique.mockResolvedValue({ id: "sys-admin", key: "admin", isSystem: true, organisationId: null });
		expect(await assignRole("u2", "sys-admin")).toEqual({ roleId: "sys-admin", role: "admin" });
	});

	it("names any other role's membership \"member\", so the old name grants nothing extra", async () => {
		role.findUnique.mockResolvedValue({ id: "own-1", key: "security-reviewer", isSystem: false, organisationId: "org-1" });
		expect(await assignRole("u2", "own-1")).toEqual({ roleId: "own-1", role: "member" });
	});

	// SHIELD: the old name still decides inviting, removing members,
	// organization settings and SSO break-glass (security assessment 2026-11).
	it("takes administration away from an Administrator moved to Viewer or to an organization's own role", async () => {
		organisationUser.findUnique.mockResolvedValue({ organisationId: "org-1", userId: "u2", role: "admin", roleId: "sys-admin" });
		role.findUnique.mockResolvedValue({ id: "sys-viewer", key: "viewer", isSystem: true, organisationId: null });
		expect(await assignRole("u2", "sys-viewer")).toEqual({ roleId: "sys-viewer", role: "member" });
		role.findUnique.mockResolvedValue({ id: "own-1", key: "security-reviewer", isSystem: false, organisationId: "org-1" });
		expect(await assignRole("u2", "own-1")).toEqual({ roleId: "own-1", role: "member" });
	});

	it("never takes ownership away by giving an owner another role", async () => {
		organisationUser.findUnique.mockImplementation(async ({ where }: { where: { organisationId_userId: { userId: string } } }) => ({
			organisationId: "org-1",
			userId: where.organisationId_userId.userId,
			role: "owner",
			roleId: null,
		}));
		organisationUser.count.mockResolvedValue(2);
		role.findUnique.mockResolvedValue({ id: "own-1", key: "security-reviewer", isSystem: false, organisationId: "org-1" });
		expect(await assignRole("u2", "own-1")).toEqual({ roleId: "own-1" });
	});

	it("refuses a role from another organization", async () => {
		role.findUnique.mockResolvedValue({ id: "other", key: "x", isSystem: false, organisationId: "org-2" });
		await expect(assignRole("u2", "other")).rejects.toMatchObject({ status: 404 });
	});

	it("will not leave an organization without an owner", async () => {
		// The caller (u1) is an owner too: only an owner changes an owner's role.
		organisationUser.findUnique.mockImplementation(async ({ where }: { where: { organisationId_userId: { userId: string } } }) => ({
			organisationId: "org-1",
			userId: where.organisationId_userId.userId,
			role: "owner",
			roleId: null,
		}));
		role.findUnique.mockResolvedValue({ id: "sys-viewer", key: "viewer", isSystem: true, organisationId: null });
		organisationUser.count.mockResolvedValue(1);
		await expect(assignRole("u2", "sys-viewer")).rejects.toMatchObject({ status: 409 });

		organisationUser.count.mockResolvedValue(2);
		await expect(assignRole("u2", "sys-viewer")).resolves.toBeTruthy();
	});

	it("refuses somebody who is not a member", async () => {
		organisationUser.findUnique.mockResolvedValue(null);
		await expect(assignRole("stranger", "own-1")).rejects.toMatchObject({ status: 404 });
	});

	// SHIELD: auditor access — an Auditor's role is fixed (removing them ends it),
	// and nobody is given the Auditor role except by an auditor invitation.
	it("never changes an Auditor's role, so their expiry cannot be escaped", async () => {
		organisationUser.findUnique.mockResolvedValue({ organisationId: "org-1", userId: "u2", role: "auditor", roleId: null });
		role.findUnique.mockResolvedValue({ id: "sys-admin", key: "admin", isSystem: true, organisationId: null });
		await expect(assignRole("u2", "sys-admin")).rejects.toMatchObject({ status: 409 });
		await expect(assignRole("u2", null)).rejects.toMatchObject({ status: 409 });
		expect(organisationUser.update).not.toHaveBeenCalled();
	});

	it("never gives the Auditor role to a member", async () => {
		role.findUnique.mockResolvedValue({ id: "sys-auditor", key: "auditor", isSystem: true, organisationId: null, permissions: ["compliance.read"] });
		await expect(assignRole("u2", "sys-auditor")).rejects.toMatchObject({ status: 400 });
		await expect(setMemberDefaults({ defaultRoleId: "sys-auditor" })).rejects.toMatchObject({ status: 400 });
		expect(organisationUser.update).not.toHaveBeenCalled();
	});
});

describe("listing roles", () => {
	it("says how many people hold each one, and hands back the catalog", async () => {
		const { roles, catalog } = await listRoles();
		expect(roles.find((r) => r.id === "own-1")).toMatchObject({ name: "Security reviewer", members: 2, isSystem: false });
		expect(roles.find((r) => r.id === "sys-owner")).toMatchObject({ members: 0, isSystem: true });
		expect(catalog.length).toBeGreaterThan(20);
		expect(catalog[0]).toMatchObject({ key: expect.any(String), name: expect.any(String), group: expect.any(String) });
	});
});

describe("how new people are admitted", () => {
	it("starts them on the organization's default role", async () => {
		organisation.findUnique.mockResolvedValue({ defaultRoleId: "own-1" });
		expect(await defaultRoleFor("org-1")).toBe("own-1");
	});

	it("falls back to Member when no default has been chosen", async () => {
		organisation.findUnique.mockResolvedValue({ defaultRoleId: null });
		role.findFirst.mockResolvedValue({ id: "sys-member" });
		expect(await defaultRoleFor("org-1")).toBe("sys-member");
	});

	it("saves the default role and whether joining needs an invitation", async () => {
		role.findUnique.mockResolvedValue({ id: "own-1", isSystem: false, organisationId: "org-1", permissions: ["compliance.read"] });
		expect(await setMemberDefaults({ defaultRoleId: "own-1", memberProvisioning: "automatic" })).toEqual({
			defaultRoleId: "own-1",
			memberProvisioning: "automatic",
		});
	});

	it("refuses a default that would let a stranger administer the organization", async () => {
		role.findUnique.mockResolvedValue({ id: "own-2", isSystem: false, organisationId: "org-1", permissions: ["organisation.members"] });
		await expect(setMemberDefaults({ defaultRoleId: "own-2" })).rejects.toMatchObject({ status: 400 });
	});

	it("refuses a role from another organization as the default", async () => {
		role.findUnique.mockResolvedValue({ id: "other", isSystem: false, organisationId: "org-2", permissions: [] });
		await expect(setMemberDefaults({ defaultRoleId: "other" })).rejects.toMatchObject({ status: 404 });
	});

	it("only an administrator may change it", async () => {
		principal.mockResolvedValue(asRole(["metrics.read"]));
		await expect(setMemberDefaults({ memberProvisioning: "automatic" })).rejects.toMatchObject({ status: 403 });
	});
});

// SHIELD: invitations with a role.
describe("the role an invitation carries", () => {
	const roles: Record<string, object> = {
		"sys-owner": { id: "sys-owner", key: "owner", isSystem: true, organisationId: null },
		"sys-admin": { id: "sys-admin", key: "admin", isSystem: true, organisationId: null },
		"sys-auditor": { id: "sys-auditor", key: "auditor", isSystem: true, organisationId: null },
		"own-1": { id: "own-1", key: "security-reviewer", isSystem: false, organisationId: "org-1" },
		"other-org": { id: "other-org", key: "theirs", isSystem: false, organisationId: "org-2" },
	};
	beforeEach(() => {
		role.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => roles[where.id] ?? null);
		role.findFirst.mockResolvedValue({ id: "sys-member" });
	});

	it("is the default when none is given", async () => {
		expect(await invitationRoleFor("org-1", undefined, "u1")).toBeNull();
		expect(await invitationRoleFor("org-1", "", "u1")).toBeNull();
	});

	it("may be a system role or one of the organization's own", async () => {
		organisationUser.findUnique.mockResolvedValue({ role: "admin" });
		expect(await invitationRoleFor("org-1", "sys-admin", "u1")).toBe("sys-admin");
		expect(await invitationRoleFor("org-1", "own-1", "u1")).toBe("own-1");
	});

	it("refuses another organization's role, an unknown one, a malformed one and the auditor role", async () => {
		await expect(invitationRoleFor("org-1", "other-org", "u1")).rejects.toMatchObject({ status: 404 });
		await expect(invitationRoleFor("org-1", "nope", "u1")).rejects.toMatchObject({ status: 404 });
		await expect(invitationRoleFor("org-1", "bad id!", "u1")).rejects.toMatchObject({ status: 400 });
		await expect(invitationRoleFor("org-1", "sys-auditor", "u1")).rejects.toBeInstanceOf(RoleError);
	});

	it("lets only an owner invite an owner", async () => {
		organisationUser.findUnique.mockResolvedValue({ role: "admin" });
		await expect(invitationRoleFor("org-1", "sys-owner", "u1")).rejects.toMatchObject({ status: 403 });
		organisationUser.findUnique.mockResolvedValue({ role: "owner" });
		expect(await invitationRoleFor("org-1", "sys-owner", "u1")).toBe("sys-owner");
	});

	it("joins with the invited role, keeping the old name in step, and falls back when it is gone", async () => {
		expect(await joiningRoleFields("org-1", "sys-admin")).toEqual({ role: "admin", roleId: "sys-admin" });
		expect(await joiningRoleFields("org-1", "own-1")).toEqual({ role: "member", roleId: "own-1" });
		// Deleted since, another organisation's, or the auditor's: the default.
		expect(await joiningRoleFields("org-1", "deleted")).toEqual({ role: "member", roleId: "sys-member" });
		expect(await joiningRoleFields("org-1", "other-org")).toEqual({ role: "member", roleId: "sys-member" });
		expect(await joiningRoleFields("org-1", "sys-auditor")).toEqual({ role: "member", roleId: "sys-member" });
		expect(await joiningRoleFields("org-1", null)).toEqual({ role: "member", roleId: "sys-member" });
	});
});

// SHIELD: ownership and the grant ceiling (security assessment 2026-11,
// finding 1). A member manager — an Administrator included — must not be able
// to make themselves or anybody an owner, change an owner's role, or hand out
// or write into a role more than they hold themselves.
describe("the grant ceiling", () => {
	const ADMIN = systemRole("admin")!.permissions;
	const memberships: Record<string, { role: string; roleId: string | null }> = {};
	const roleRows: Record<string, object> = {
		"sys-owner": { id: "sys-owner", key: "owner", isSystem: true, organisationId: null, permissions: ["*"] },
		"sys-admin": { id: "sys-admin", key: "admin", isSystem: true, organisationId: null, permissions: [] },
		"sys-viewer": { id: "sys-viewer", key: "viewer", isSystem: true, organisationId: null, permissions: [] },
		"own-wide": { id: "own-wide", key: "wide", isSystem: false, organisationId: "org-1", permissions: ["billing.manage"] },
		"own-narrow": { id: "own-narrow", key: "narrow", isSystem: false, organisationId: "org-1", permissions: ["metrics.read"] },
	};

	beforeEach(() => {
		memberships.u1 = { role: "admin", roleId: null };
		memberships.u2 = { role: "member", roleId: null };
		principal.mockResolvedValue({ ...asRole(ADMIN), roleKey: "admin" });
		organisationUser.findUnique.mockImplementation(async ({ where }: { where: { organisationId_userId: { userId: string } } }) => {
			const m = memberships[where.organisationId_userId.userId];
			return m ? { organisationId: "org-1", userId: where.organisationId_userId.userId, ...m } : null;
		});
		role.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => roleRows[where.id] ?? null);
		organisationUser.count.mockResolvedValue(2);
	});

	it("will not let an Administrator make themselves an owner", async () => {
		await expect(assignRole("u1", "sys-owner")).rejects.toMatchObject({ status: 403 });
		await expect(assignRole("u2", "sys-owner")).rejects.toMatchObject({ status: 403 });
		expect(organisationUser.update).not.toHaveBeenCalled();
	});

	it("will not let an Administrator change an owner's role", async () => {
		memberships.u2 = { role: "owner", roleId: "sys-owner" };
		await expect(assignRole("u2", "sys-viewer")).rejects.toMatchObject({ status: 403 });
		await expect(assignRole("u2", null)).rejects.toMatchObject({ status: 403 });
		expect(organisationUser.update).not.toHaveBeenCalled();
	});

	it("lets an owner make an owner", async () => {
		memberships.u1 = { role: "owner", roleId: "sys-owner" };
		principal.mockResolvedValue({ ...asRole(["*"]), roleKey: "owner" });
		await expect(assignRole("u2", "sys-owner")).resolves.toEqual({ roleId: "sys-owner", role: "owner" });
	});

	it("still lets an Administrator give the roles within theirs", async () => {
		await expect(assignRole("u2", "sys-admin")).resolves.toEqual({ roleId: "sys-admin", role: "admin" });
		await expect(assignRole("u2", "own-narrow")).resolves.toEqual({ roleId: "own-narrow", role: "member" });
	});

	it("refuses an organization's own role that reaches past the caller (billing for an Administrator)", async () => {
		await expect(assignRole("u2", "own-wide")).rejects.toMatchObject({ status: 403 });
		expect(organisationUser.update).not.toHaveBeenCalled();
	});

	it("limits a delegated member manager to roles within their own grants", async () => {
		principal.mockResolvedValue(asRole(["organisation.members", "metrics.read"]));
		memberships.u1 = { role: "member", roleId: "own-manager" };
		await expect(assignRole("u1", "sys-admin")).rejects.toMatchObject({ status: 403 });
		await expect(assignRole("u2", "sys-admin")).rejects.toMatchObject({ status: 403 });
		// Somebody whose role is within the manager's may be given another such role.
		memberships.u2 = { role: "member", roleId: "own-narrow" };
		await expect(assignRole("u2", "own-narrow")).resolves.toEqual({ roleId: "own-narrow", role: "member" });
	});

	it("will not let a member manager reshape somebody whose role is above theirs", async () => {
		principal.mockResolvedValue(asRole(["organisation.members", "metrics.read"]));
		memberships.u2 = { role: "admin", roleId: "sys-admin" };
		await expect(assignRole("u2", "own-narrow")).rejects.toMatchObject({ status: 403 });
		expect(organisationUser.update).not.toHaveBeenCalled();
	});

	it("will not create or widen a role beyond the caller", async () => {
		await expect(createRole({ name: "Billing", permissions: ["billing.manage"] })).rejects.toMatchObject({ status: 403 });
		await expect(updateRole("own-narrow", { permissions: ["billing.manage"] })).rejects.toMatchObject({ status: 403 });
		await expect(updateRole("own-wide", { name: "Renamed" })).rejects.toMatchObject({ status: 403 });
		expect(role.create).not.toHaveBeenCalled();
		expect(role.update).not.toHaveBeenCalled();
		await expect(createRole({ name: "Metrics", permissions: ["metrics.read"] })).resolves.toMatchObject({ permissions: ["metrics.read"] });
	});

	it("will not make a role beyond the caller the default", async () => {
		await expect(setMemberDefaults({ defaultRoleId: "own-wide" })).rejects.toMatchObject({ status: 403 });
		expect(organisation.update).not.toHaveBeenCalled();
	});

	it("will not let an invitation carry more than the inviter holds", async () => {
		memberships.u1 = { role: "member", roleId: "own-narrow" };
		await expect(invitationRoleFor("org-1", "sys-admin", "u1")).rejects.toMatchObject({ status: 403 });
		await expect(invitationRoleFor("org-1", "own-narrow", "u1")).resolves.toBe("own-narrow");
		memberships.u1 = { role: "admin", roleId: null };
		await expect(invitationRoleFor("org-1", "own-wide", "u1")).rejects.toMatchObject({ status: 403 });
	});
});
