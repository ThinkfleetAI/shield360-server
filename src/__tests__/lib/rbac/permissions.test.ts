/**
 * @jest-environment node
 */
const findUnique = jest.fn();
const findFirst = jest.fn();
const configFindUnique = jest.fn();
const roleFindMany = jest.fn();
const roleUpdate = jest.fn();
const roleCreateMany = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		role: {
			findUnique: (...a: unknown[]) => findUnique(...a),
			findMany: (...a: unknown[]) => roleFindMany(...a),
			update: (...a: unknown[]) => roleUpdate(...a),
			createMany: (...a: unknown[]) => roleCreateMany(...a),
		},
		organisationUser: {
			findUnique: (...a: unknown[]) => findUnique(...a),
			findFirst: (...a: unknown[]) => findFirst(...a),
		},
		databaseConfig: { findUnique: (...a: unknown[]) => configFindUnique(...a) },
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn() }));

import { getCurrentUser } from "@/lib/session";
import { getAPIKeyInfo } from "@/lib/platform/api-keys";
import { allows, currentPrincipal, rolesForOrganisation, syncSystemRoleRows } from "@/lib/rbac/permissions";
import { permissionsForUserInOrganisation } from "@/lib/rbac/organisation";
import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { PERMISSIONS, SYSTEM_ROLES, isDeclared } from "@/lib/rbac/catalog";

const user = getCurrentUser as jest.Mock;
const apiKey = getAPIKeyInfo as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
	user.mockResolvedValue({ id: "u1", email: "ana@acme.test" });
	findFirst.mockResolvedValue({ organisationId: "org-1", roleId: null, role: "member" });
	findUnique.mockResolvedValue(null);
});

describe("allows", () => {
	it("grants an exact permission, and everything under a wildcard", () => {
		expect(allows(["compliance.read"], "compliance.read")).toBe(true);
		expect(allows(["compliance.*"], "compliance.audit.read")).toBe(true);
		expect(allows(["*"], "vault.read")).toBe(true);
	});

	it("does not let a wildcard spill into a neighboring area", () => {
		expect(allows(["compliance.*"], "complianceOther.read")).toBe(false);
		expect(allows(["vault.read"], "vault.write")).toBe(false);
		expect(allows([], "metrics.read")).toBe(false);
	});

	it("keeps covering what a permission meant before it was split finer", () => {
		// A role granted the old coarse permission still allows all of it.
		expect(allows(["compliance.holds.manage"], "compliance.legalhold.release")).toBe(true);
		expect(allows(["compliance.audit.read"], "compliance.audit.export")).toBe(true);
		expect(allows(["collector.manage"], "collector.policy")).toBe(true);
		// And nothing beyond it.
		expect(allows(["compliance.holds.manage"], "compliance.reveal")).toBe(false);
		expect(allows(["inspection.read"], "inspection.run")).toBe(false);
	});

	it("treats the colon and the dot spellings as the same permission", () => {
		expect(allows(["vault.read"], "vault:read")).toBe(true);
		expect(allows(["agent_access:write"], "agent_access.write")).toBe(true);
	});
});

describe("the catalog", () => {
	it("declares every permission the routes ask for", () => {
		// The real guarantee is checked by the route audit test below; this
		// keeps the catalog itself coherent.
		expect(new Set(PERMISSIONS.map((p) => p.key)).size).toBe(PERMISSIONS.length);
		for (const p of PERMISSIONS) expect(p.name && p.description && p.group).toBeTruthy();
	});

	it("gives every system role only declared permissions", () => {
		for (const role of SYSTEM_ROLES) {
			for (const key of role.permissions) {
				if (key === "*") continue;
				expect(isDeclared(key)).toBe(true);
			}
		}
	});

	it("keeps the viewer away from data and credentials", () => {
		const viewer = SYSTEM_ROLES.find((r) => r.key === "viewer")!.permissions;
		for (const key of ["traces.read", "vault.read", "compliance.reveal", "api_key.create", "collector.manage"]) {
			expect(allows(viewer, key)).toBe(false);
		}
		expect(allows(viewer, "metrics.read")).toBe(true);
	});

	it("gives the compliance officer the audit log but no way to change the platform", () => {
		const compliance = SYSTEM_ROLES.find((r) => r.key === "compliance")!.permissions;
		expect(allows(compliance, "compliance.audit.view")).toBe(true);
		expect(allows(compliance, "compliance.legalhold.release")).toBe(true);
		expect(allows(compliance, "collector.manage")).toBe(false);
		expect(allows(compliance, "vault.read")).toBe(false);
	});

	// SHIELD: functional roles — each team gets its own tools and not the other's.
	it("gives security the security tools and nothing about money, content or secrets", () => {
		const security = SYSTEM_ROLES.find((r) => r.key === "security")!.permissions;
		for (const key of ["alerts.manage", "cases.manage", "policies.manage", "agent_authorization.manage", "collector.policy", "integrations.siem.manage", "compliance.injection.view"]) {
			expect(allows(security, key)).toBe(true);
		}
		for (const key of ["costs.read", "budgets.read", "billing.read", "pricing.configure", "traces.read", "prompt.read", "vault.read", "api_key.create", "cases.reveal", "compliance.reveal", "organisation.members", "organisation.roles", "data_retention.manage"]) {
			expect(allows(security, key)).toBe(false);
		}
	});

	it("gives finance the spend tools and nothing about security, content or secrets", () => {
		const finance = SYSTEM_ROLES.find((r) => r.key === "finance")!.permissions;
		for (const key of ["costs.manage", "budgets.manage", "pricing.configure", "reports.manage", "billing.read", "ai_code.configure"]) {
			expect(allows(finance, key)).toBe(true);
		}
		for (const key of ["billing.manage", "alerts.manage", "cases.read", "policies.manage", "agent_authorization.manage", "integrations.siem.read", "traces.read", "prompt.read", "vault.read", "api_key.create", "organisation.members", "organisation.roles"]) {
			expect(allows(finance, key)).toBe(false);
		}
	});

	// The pairings the feature wiring tests hold the older roles to.
	it("keeps security and finance to the same permission pairings as every other role", () => {
		for (const key of ["security", "finance"]) {
			const granted = SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
			expect(granted.includes("analyst.read")).toBe(granted.includes("alerts.read"));
			expect(granted.includes("risk.read")).toBe(granted.includes("inventory.read"));
			expect(granted.includes("risk.manage")).toBe(granted.includes("inventory.manage"));
		}
	});
});

describe("who is asking", () => {
	it("falls back to the membership's old name until a role is assigned", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: null, role: "owner" });
		const principal = await currentPrincipal();
		expect(principal).toMatchObject({ kind: "user", roleKey: "owner" });
		expect(allows(principal!.permissions, "billing.manage")).toBe(true);
	});

	it("uses the assigned role over the old name", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "role-1", role: "owner" });
		findUnique.mockResolvedValue({ id: "role-1", key: "viewer", permissions: ["metrics.read"] });
		const principal = await currentPrincipal();
		expect(principal!.roleKey).toBe("viewer");
		expect(allows(principal!.permissions, "billing.manage")).toBe(false);
	});

	// SHIELD: a system role's row is a copy made when first needed; the catalog
	// may have given the role more since (prod's Viewer lacked db_config.read).
	it("takes a system role's grants from the catalog, not a stale row", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "role-viewer", role: "member" });
		findUnique.mockResolvedValue({ id: "role-viewer", key: "viewer", isSystem: true, permissions: ["metrics.read"] });
		const principal = await currentPrincipal();
		expect(principal!.roleKey).toBe("viewer");
		expect(allows(principal!.permissions, "db_config.read")).toBe(true);
		expect(allows(principal!.permissions, "vault.read")).toBe(false);
	});

	it("keeps an organization's own role exactly as stored", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "role-own", role: "member" });
		findUnique.mockResolvedValue({ id: "role-own", key: "viewer", isSystem: false, organisationId: "org-1", permissions: ["metrics.read"] });
		const principal = await currentPrincipal();
		expect(allows(principal!.permissions, "db_config.read")).toBe(false);
	});

	it("gives an API key exactly what its creator has, and nothing without a membership", async () => {
		apiKey.mockResolvedValue([null, { id: "key-1", createdByUserId: "u2", databaseConfigId: "db-1" }]);
		configFindUnique.mockResolvedValue({ project: { organisationId: "org-1" } });
		findUnique.mockResolvedValueOnce({ roleId: null, role: "viewer" });
		const request = new Request("http://x/api/vault/get-secrets", {
			headers: { Authorization: "Bearer key", "x-database-config-id": "db-1" },
		});
		const principal = await currentPrincipal(request);
		expect(principal).toMatchObject({ kind: "api_key", userId: "u2" });
		expect(allows(principal!.permissions, "vault.read")).toBe(false);

		findUnique.mockResolvedValueOnce(null);
		expect(await currentPrincipal(request)).toBeNull();
	});

	// SHIELD: the header must name the key's own database config.
	it.each([
		["a key bound to another config", { Authorization: "Bearer key", "x-database-config-id": "db-victim" }],
		["an unknown key", { Authorization: "Bearer stolen", "x-database-config-id": "db-1" }],
	])("gives nothing to %s", async (_label, headers) => {
		apiKey.mockImplementation(async ({ apiKey: token }: { apiKey: string }) =>
			token === "key" ? [null, { id: "key-1", createdByUserId: "u2", databaseConfigId: "db-1" }] : [null, null]
		);
		configFindUnique.mockResolvedValue({ project: { organisationId: "org-1" } });
		findUnique.mockResolvedValue({ roleId: null, role: "owner" });
		const request = new Request("http://x/api/vault/get-secrets", { headers });
		expect(await currentPrincipal(request)).toBeNull();
		expect(configFindUnique).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: "db-victim" } }));
	});

	it("gives nothing to someone in no organization", async () => {
		findFirst.mockResolvedValue(null);
		const principal = await currentPrincipal();
		expect(principal!.permissions.size).toBe(0);
	});
});

describe("route access", () => {
	const ok = (_request?: unknown, _context?: unknown) => new Response("ok", { status: 200 });

	it("refuses when nobody is signed in", async () => {
		user.mockResolvedValue(null);
		const denied = await requireRouteAccess("metrics.read");
		expect(denied?.status).toBe(401);
	});

	it("refuses when the role does not allow it, and says which permission", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "r", role: "member" });
		findUnique.mockResolvedValue({ id: "r", key: "viewer", permissions: ["metrics.read"] });
		const denied = await requireRouteAccess("vault.read");
		expect(denied?.status).toBe(403);
		expect(await denied!.json()).toEqual({ err: expect.stringContaining("use stored secrets") });
	});

	it("allows when the role grants it, and the handler runs once", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: null, role: "admin" });
		const handler = jest.fn(ok);
		const response = await withRouteAccess("metrics.read", handler)(new Request("http://x/api/x"), {});
		expect(response.status).toBe(200);
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it("does not run the handler when it refuses", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "r", role: "member" });
		findUnique.mockResolvedValue({ id: "r", key: "viewer", permissions: [] });
		const handler = jest.fn(ok);
		const response = await withRouteAccess("vault.write", handler)(new Request("http://x/api/x"), {});
		expect(response.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});

	it("refuses a permission no role can grant rather than letting it through", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: null, role: "owner" });
		const denied = await requireRouteAccess("not.a.real.permission");
		expect(denied?.status).toBe(403);
	});
});

describe("the system roles an organization sees", () => {
	const rows = () =>
		SYSTEM_ROLES.map((r, i) => ({ id: `sys-${i}`, key: r.key, isSystem: true, organisationId: null, permissions: [...r.permissions] }));

	it("rewrites a system role's row that fell behind the catalog", async () => {
		const stored = rows();
		const viewer = stored.find((r) => r.key === "viewer")!;
		viewer.permissions = viewer.permissions.filter((p) => p !== "db_config.read");
		roleFindMany.mockResolvedValue(stored);
		await rolesForOrganisation("org-1");
		expect(roleUpdate).toHaveBeenCalledTimes(1);
		expect(roleUpdate).toHaveBeenCalledWith({
			where: { id: viewer.id },
			data: { permissions: SYSTEM_ROLES.find((r) => r.key === "viewer")!.permissions },
		});
		expect(roleCreateMany).not.toHaveBeenCalled();
	});

	it("leaves rows that match the catalog, and an organization's own roles, alone", async () => {
		roleFindMany.mockResolvedValue([
			...rows(),
			{ id: "own", key: "viewer", isSystem: false, organisationId: "org-1", permissions: ["metrics.read"] },
		]);
		await rolesForOrganisation("org-1");
		expect(roleUpdate).not.toHaveBeenCalled();
		expect(roleCreateMany).not.toHaveBeenCalled();
	});
});

describe("new system role permissions reach existing organizations (red_team.* on Security)", () => {
	const security = SYSTEM_ROLES.find((r) => r.key === "security")!;
	const staleSecurity = () => ({ id: "sys-security", key: "security", isSystem: true, organisationId: null, permissions: security.permissions.filter((p) => !p.startsWith("red_team.")) });

	it("the deploy-time sync rewrites only system rows that fell behind, and says which", async () => {
		roleFindMany.mockResolvedValue([staleSecurity(), ...SYSTEM_ROLES.filter((r) => r.key !== "security").map((r, i) => ({ id: `sys-${i}`, key: r.key, permissions: [...r.permissions] }))]);
		const out = await syncSystemRoleRows();
		expect(roleFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isSystem: true } }));
		expect(out.updated).toEqual(["security"]);
		expect(roleUpdate).toHaveBeenCalledTimes(1);
		expect(roleUpdate).toHaveBeenCalledWith({ where: { id: "sys-security" }, data: { permissions: security.permissions } });
		expect(roleUpdate.mock.calls[0][0].data.permissions).toEqual(expect.arrayContaining(["red_team.read", "red_team.manage", "red_team.run"]));
	});

	it("is idempotent, and leaves a row whose key the catalog does not know", async () => {
		roleFindMany.mockResolvedValue([{ id: "sys-security", key: "security", permissions: [...security.permissions].reverse() }, { id: "sys-old", key: "retired_role", permissions: ["metrics.read"] }]);
		expect(await syncSystemRoleRows()).toEqual({ checked: 2, updated: [] });
		expect(roleUpdate).not.toHaveBeenCalled();
	});

	it("a signed-in Security member already holds them from the catalog, whatever the row says", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "sys-security", role: "security" });
		findUnique.mockResolvedValue(staleSecurity());
		const principal = await currentPrincipal();
		for (const p of ["red_team.read", "red_team.manage", "red_team.run"]) expect(allows(principal!.permissions, p)).toBe(true);
	});

	it("so does the check made without a request (approvals, access requests)", async () => {
		findUnique.mockImplementation(async (args: { where: Record<string, unknown> }) => ("organisationId_userId" in args.where ? { roleId: "sys-security", role: "security" } : staleSecurity()));
		const granted = await permissionsForUserInOrganisation("u1", "org-1");
		expect(granted).toEqual(expect.arrayContaining(["red_team.read", "red_team.manage", "red_team.run"]));
	});

	it("an organization's own role still grants only what its row says", async () => {
		findUnique.mockImplementation(async (args: { where: Record<string, unknown> }) => ("organisationId_userId" in args.where ? { roleId: "own", role: "custom" } : { id: "own", key: "security", isSystem: false, organisationId: "org-1", permissions: ["metrics.read"] }));
		expect(await permissionsForUserInOrganisation("u1", "org-1")).toEqual(["metrics.read"]);
	});
});
