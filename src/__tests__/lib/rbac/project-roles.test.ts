/**
 * @jest-environment node
 *
 * SHIELD: project roles — a member's role in one project, how it combines
 * with their organisation role, and who may give one out.
 */
const roleFindUnique = jest.fn();
const memberFindFirst = jest.fn();
const memberFindUnique = jest.fn();
const memberFindMany = jest.fn();
const configFindUnique = jest.fn();
const projectFindUnique = jest.fn();
const projectFindFirst = jest.fn();
const projectUserFindUnique = jest.fn();
const projectUserUpsert = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		role: { findUnique: (...a: unknown[]) => roleFindUnique(...a), findMany: jest.fn(), createMany: jest.fn() },
		organisationUser: {
			findFirst: (...a: unknown[]) => memberFindFirst(...a),
			findUnique: (...a: unknown[]) => memberFindUnique(...a),
			findMany: (...a: unknown[]) => memberFindMany(...a),
		},
		databaseConfig: { findUnique: (...a: unknown[]) => configFindUnique(...a) },
		project: {
			findUnique: (...a: unknown[]) => projectFindUnique(...a),
			findFirst: (...a: unknown[]) => projectFindFirst(...a),
		},
		projectUser: {
			findUnique: (...a: unknown[]) => projectUserFindUnique(...a),
			upsert: (...a: unknown[]) => projectUserUpsert(...a),
		},
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));

import { getCurrentUser } from "@/lib/session";
import { getAPIKeyInfo } from "@/lib/platform/api-keys";
import { allows, allowsOrganisationWide, combineGrants, currentPrincipal } from "@/lib/rbac/permissions";
import { requireRouteAccess } from "@/lib/access/route-access";
import { SYSTEM_ROLES, isOrganisationLevel } from "@/lib/rbac/catalog";

const user = getCurrentUser as jest.Mock;
const apiKey = getAPIKeyInfo as jest.Mock;

const system = (key: string) => {
	const role = SYSTEM_ROLES.find((r) => r.key === key)!;
	return { id: `sys-${key}`, key, name: role.name, permissions: role.permissions, isSystem: true, organisationId: null };
};
const ROLES: Record<string, object> = {
	"sys-owner": system("owner"),
	"sys-admin": system("admin"),
	"sys-viewer": system("viewer"),
	"sys-member": system("member"),
	"own-other-org": { id: "own-other-org", key: "everything", name: "Everything", permissions: ["*"], isSystem: false, organisationId: "org-2" },
};

/** A signed-in member of org-1 working in `current`, with these project roles. */
function member(role: string, current: string | null, projects: { projectId: string; roleId: string | null }[] = []) {
	memberFindFirst.mockResolvedValue({
		organisationId: "org-1",
		roleId: `sys-${role}`,
		role: role === "owner" ? "owner" : "member",
		currentProjectId: current,
		projects,
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	user.mockResolvedValue({ id: "u1", email: "ana@acme.test" });
	roleFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ROLES[where.id] ?? null);
	projectFindFirst.mockResolvedValue({ id: "proj-default" });
});

describe("combining an organization role with a project role", () => {
	const admin = { roleKey: "admin", permissions: system("admin").permissions };
	const viewer = { roleKey: "viewer", permissions: system("viewer").permissions };

	it("leaves the organization role alone when there is no project role", () => {
		expect(combineGrants(admin, null)).toBe(admin.permissions);
	});

	it("narrows within the project", () => {
		const grants = combineGrants(admin, { permissions: system("viewer").permissions });
		expect(allows(grants, "metrics.read")).toBe(true);
		expect(allows(grants, "vault.read")).toBe(false);
		expect(allows(grants, "db_config.manage")).toBe(false);
	});

	it("widens within the project, but never over the organization", () => {
		const grants = combineGrants(viewer, { permissions: ["*"] });
		expect(allows(grants, "vault.write")).toBe(true);
		expect(allows(grants, "db_config.manage")).toBe(true);
		// Organisation-level permissions still come from the organisation role.
		for (const key of [
			"organisation.members",
			"organisation.roles",
			"organisation.manage",
			"billing.manage",
			"billing.read",
			"compliance.audit.view",
			"alerts.manage",
			"integrations.siem.read",
			"integrations.siem.manage",
		]) {
			expect(allows(grants, key)).toBe(false);
		}
		// What the organisation role does grant there still stands.
		expect(allows(grants, "alerts.read")).toBe(true);
		// And a wildcard that no longer covers everything is not handed on.
		expect(grants).not.toContain("*");
	});

	it("keeps organization-level permissions a narrow project role does not name", () => {
		const grants = combineGrants(admin, { permissions: ["metrics.read"] });
		expect(allows(grants, "organisation.members")).toBe(true);
		expect(allows(grants, "compliance.audit.export")).toBe(true);
		expect(allows(grants, "vault.read")).toBe(false);
	});

	it("never narrows an owner", () => {
		const owner = { roleKey: "owner", permissions: ["*"] };
		expect(combineGrants(owner, { permissions: ["metrics.read"] })).toEqual(["*"]);
	});

	it("classifies organization-level permissions", () => {
		expect(isOrganisationLevel("organisation.members")).toBe(true);
		expect(isOrganisationLevel("billing:manage")).toBe(true);
		expect(isOrganisationLevel("compliance.audit.read")).toBe(true);
		expect(isOrganisationLevel("compliance.read")).toBe(false);
		expect(isOrganisationLevel("organisationOther.read")).toBe(false);
		expect(isOrganisationLevel("alerts.manage")).toBe(true);
		expect(isOrganisationLevel("integrations.siem.read")).toBe(true);
		// Project-scoped on most routes; the organisation-wide ones check the
		// organisation role alone instead.
		expect(isOrganisationLevel("policies.manage")).toBe(false);
		expect(isOrganisationLevel("budgets.manage")).toBe(false);
	});
});

describe("who is asking, in a project", () => {
	it("applies the role held in the current project", async () => {
		member("admin", "proj-a", [{ projectId: "proj-a", roleId: "sys-viewer" }]);
		const principal = await currentPrincipal();
		expect(principal).toMatchObject({ roleKey: "admin", projectId: "proj-a", projectRoleKey: "viewer" });
		expect(allows(principal!.permissions, "vault.read")).toBe(false);
		expect(allows(principal!.permissions, "organisation.members")).toBe(true);
	});

	it("does not carry a project's role into another project", async () => {
		// Viewer in the organisation, administrator in A only, working in B.
		member("viewer", "proj-b", [{ projectId: "proj-a", roleId: "sys-admin" }]);
		const principal = await currentPrincipal();
		expect(principal!.projectRoleKey).toBeUndefined();
		expect(allows(principal!.permissions, "vault.write")).toBe(false);

		member("viewer", "proj-a", [{ projectId: "proj-a", roleId: "sys-admin" }]);
		const inA = await currentPrincipal();
		expect(allows(inA!.permissions, "vault.write")).toBe(true);
	});

	it("uses the default project when none has been chosen", async () => {
		member("admin", null, [{ projectId: "proj-default", roleId: "sys-viewer" }]);
		const principal = await currentPrincipal();
		expect(principal!.projectId).toBe("proj-default");
		expect(allows(principal!.permissions, "vault.read")).toBe(false);
	});

	it("ignores a project role that belongs to another organization", async () => {
		member("viewer", "proj-a", [{ projectId: "proj-a", roleId: "own-other-org" }]);
		const principal = await currentPrincipal();
		expect(principal!.projectRoleKey).toBeUndefined();
		expect(allows(principal!.permissions, "vault.write")).toBe(false);
	});

	it("never narrows an owner", async () => {
		member("owner", "proj-a", [{ projectId: "proj-a", roleId: "sys-viewer" }]);
		const principal = await currentPrincipal();
		expect(principal!.projectRoleKey).toBeUndefined();
		expect(allows(principal!.permissions, "billing.manage")).toBe(true);
		expect(allows(principal!.permissions, "vault.write")).toBe(true);
	});

	it("is enforced by route access: allowed in one project, refused in the other", async () => {
		member("viewer", "proj-a", [{ projectId: "proj-a", roleId: "sys-admin" }]);
		expect(await requireRouteAccess("db_config.manage")).toBeNull();
		member("viewer", "proj-b", [{ projectId: "proj-a", roleId: "sys-admin" }]);
		expect((await requireRouteAccess("db_config.manage"))!.status).toBe(403);
	});

	it("does not let a project role reach organization routes", async () => {
		member("viewer", "proj-a", [{ projectId: "proj-a", roleId: "sys-admin" }]);
		expect((await requireRouteAccess("organisation.members"))!.status).toBe(403);
		expect((await requireRouteAccess("billing.read"))!.status).toBe(403);
	});

	it("does not let a widened project role reach alerting or integrations", async () => {
		member("viewer", "proj-a", [{ projectId: "proj-a", roleId: "sys-admin" }]);
		// A Viewer may read alerts in the organisation; nothing more.
		expect(await requireRouteAccess("alerts.read")).toBeNull();
		for (const key of ["alerts.manage", "integrations.siem.read", "integrations.siem.manage"]) {
			expect((await requireRouteAccess(key))!.status).toBe(403);
		}
	});

	it("answers organization-wide checks from the organization role alone", async () => {
		// Widened: allowed in the project, refused organisation-wide.
		member("viewer", "proj-a", [{ projectId: "proj-a", roleId: "sys-admin" }]);
		expect(await requireRouteAccess("budgets.manage")).toBeNull();
		expect((await requireRouteAccess("budgets.manage", undefined, { organisationWide: true }))!.status).toBe(403);
		expect((await requireRouteAccess("policies.manage", undefined, { organisationWide: true }))!.status).toBe(403);
		const widened = await currentPrincipal();
		expect(allowsOrganisationWide(widened!, "collector.policy")).toBe(false);
		expect(allows(widened!.permissions, "collector.policy")).toBe(true);

		// Narrowed: refused in the project, but the organisation role still
		// answers for the organisation.
		member("admin", "proj-a", [{ projectId: "proj-a", roleId: "sys-viewer" }]);
		expect((await requireRouteAccess("policies.manage"))!.status).toBe(403);
		expect(await requireRouteAccess("policies.manage", undefined, { organisationWide: true })).toBeNull();

		// No project role: both answers are the organisation role's.
		member("viewer", "proj-a", []);
		const plain = await currentPrincipal();
		expect(plain!.organisationPermissions).toBeUndefined();
		expect(allowsOrganisationWide(plain!, "metrics.read")).toBe(true);
	});

	it("gives an API key its creator's role in the key's project", async () => {
		apiKey.mockResolvedValue([null, { id: "key-1", createdByUserId: "u2", databaseConfigId: "db-1" }]);
		const request = () =>
			new Request("http://x/api/vault/get-secrets", {
				headers: { Authorization: "Bearer key", "x-database-config-id": "db-1" },
			});
		memberFindUnique.mockResolvedValue({ roleId: "sys-admin", role: "admin", projects: [{ projectId: "proj-a", roleId: "sys-viewer" }] });

		configFindUnique.mockResolvedValue({ projectId: "proj-a", project: { organisationId: "org-1" } });
		const inA = await currentPrincipal(request());
		expect(inA).toMatchObject({ kind: "api_key", projectId: "proj-a", projectRoleKey: "viewer" });
		expect(allows(inA!.permissions, "vault.read")).toBe(false);

		configFindUnique.mockResolvedValue({ projectId: "proj-b", project: { organisationId: "org-1" } });
		const inB = await currentPrincipal(request());
		expect(allows(inB!.permissions, "vault.read")).toBe(true);
	});
});

describe("giving a member a project role", () => {
	// Loaded after the mocks above, with the principal replaced per test.
	let assignProjectRole: typeof import("@/lib/rbac/project-roles").assignProjectRole;
	let listProjectMembers: typeof import("@/lib/rbac/project-roles").listProjectMembers;
	const principal = jest.fn();

	beforeAll(async () => {
		jest.doMock("@/lib/rbac/permissions", () => ({
			...jest.requireActual("@/lib/rbac/permissions"),
			currentPrincipal: (...a: unknown[]) => principal(...a),
			rolesForOrganisation: async () => Object.values(ROLES).filter((r: any) => r.isSystem),
		}));
		jest.resetModules();
		({ assignProjectRole, listProjectMembers } = await import("@/lib/rbac/project-roles"));
	});

	const manager = (permissions: string[] = ["organisation.members", "organisation.read"]) =>
		principal.mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "admin", permissions: new Set(permissions) });

	beforeEach(() => {
		manager();
		projectFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
			({ "proj-a": { id: "proj-a", organisationId: "org-1" }, "proj-x": { id: "proj-x", organisationId: "org-2" } } as Record<string, object>)[where.id] ?? null
		);
		memberFindUnique.mockImplementation(async ({ where }: any) =>
			where.organisationId_userId.userId === "u-bob" ? { id: "ou-bob", roleId: "sys-member", role: "member" } :
			where.organisationId_userId.userId === "u-own" ? { id: "ou-own", roleId: null, role: "owner" } : null
		);
		projectUserFindUnique.mockResolvedValue({ roleId: null });
		projectUserUpsert.mockImplementation(async ({ update }: any) => ({ projectId: "proj-a", userId: "u-bob", roleId: update.roleId }));
	});

	it("assigns a role and reports what it replaced", async () => {
		const saved = await assignProjectRole("proj-a", "u-bob", "sys-viewer");
		expect(saved).toMatchObject({ projectId: "proj-a", userId: "u-bob", roleId: "sys-viewer", previousRoleId: null });
		expect(projectUserUpsert).toHaveBeenCalledWith(
			expect.objectContaining({ where: { projectId_organisationUserId: { projectId: "proj-a", organisationUserId: "ou-bob" } } })
		);
	});

	it("clears a role back to the organization role", async () => {
		projectUserFindUnique.mockResolvedValue({ roleId: "sys-viewer" });
		const saved = await assignProjectRole("proj-a", "u-bob", null);
		expect(saved).toMatchObject({ roleId: null, previousRoleId: "sys-viewer" });
	});

	it("refuses somebody who may not manage members, including a project administrator", async () => {
		manager(["organisation.read", "vault.write", "db_config.manage"]);
		await expect(assignProjectRole("proj-a", "u-bob", "sys-viewer")).rejects.toMatchObject({ status: 403 });
		principal.mockResolvedValue(null);
		await expect(assignProjectRole("proj-a", "u-bob", "sys-viewer")).rejects.toMatchObject({ status: 401 });
		expect(projectUserUpsert).not.toHaveBeenCalled();
	});

	it("refuses a project of another organization as if it did not exist", async () => {
		await expect(assignProjectRole("proj-x", "u-bob", "sys-viewer")).rejects.toMatchObject({ status: 404 });
		await expect(listProjectMembers("proj-x")).rejects.toMatchObject({ status: 404 });
		expect(projectUserUpsert).not.toHaveBeenCalled();
	});

	it("refuses somebody who is not in the organization", async () => {
		await expect(assignProjectRole("proj-a", "u-stranger", "sys-viewer")).rejects.toMatchObject({ status: 404 });
	});

	it("refuses a role of another organization", async () => {
		await expect(assignProjectRole("proj-a", "u-bob", "own-other-org")).rejects.toMatchObject({ status: 404 });
		await expect(assignProjectRole("proj-a", "u-bob", "no-such-role")).rejects.toMatchObject({ status: 404 });
		expect(projectUserUpsert).not.toHaveBeenCalled();
	});

	it("refuses to narrow an owner, or to hand out Owner in a project", async () => {
		await expect(assignProjectRole("proj-a", "u-own", "sys-viewer")).rejects.toMatchObject({ status: 409 });
		await expect(assignProjectRole("proj-a", "u-bob", "sys-owner")).rejects.toMatchObject({ status: 400 });
	});

	it("refuses identifiers that are not ids", async () => {
		await expect(assignProjectRole("proj-a", "u-bob", { $ne: null })).rejects.toMatchObject({ status: 400 });
		await expect(assignProjectRole("../proj", "u-bob", null)).rejects.toMatchObject({ status: 400 });
		await expect(assignProjectRole("proj-a", "", null)).rejects.toMatchObject({ status: 400 });
	});

	it("lists a project's members with both roles", async () => {
		memberFindMany.mockResolvedValue([
			{ id: "ou-own", userId: "u-own", roleId: null, role: "owner", user: { name: "Olu", email: "o@acme.test" }, projects: [{ roleId: null }] },
			{ id: "ou-bob", userId: "u-bob", roleId: "sys-member", role: "member", user: { name: "Bob", email: "b@acme.test" }, projects: [{ roleId: "sys-viewer" }] },
			{ id: "ou-out", userId: "u-out", roleId: null, role: "member", user: { name: "Out", email: "x@acme.test" }, projects: [] },
		]);
		const listed = await listProjectMembers("proj-a");
		expect(listed.canManage).toBe(true);
		expect(listed.members).toEqual([
			expect.objectContaining({ userId: "u-own", isOwner: true, projectRoleId: null }),
			expect.objectContaining({ userId: "u-bob", isOwner: false, projectRoleId: "sys-viewer", organisationRole: expect.objectContaining({ key: "member" }) }),
		]);
		expect(memberFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId: "org-1" } }));
	});
});
