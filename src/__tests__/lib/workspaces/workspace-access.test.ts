/**
 * @jest-environment node
 */

// SHIELD: workspaces — who may enter which workspace, decided on the server.
// A role naming workspaces is held to them by the real module gate, in a
// deployment where modules are sold and in one where they are not.

const mockModules = { enforced: true };
const everyModule = ["developer", "observability", "finance", "compliance", "security"];

jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => mockModules.enforced,
	// The organisation holds every module: only the workspaces can refuse.
	holdsModule: jest.fn(async (_org: string, module: string) => everyModule.includes(module)),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));

import { availableWorkspaces } from "@/lib/workspaces/catalog";
import { refuseMissingModule } from "@/lib/modules/enforcement";
import { moduleAccessOf } from "@/lib/modules/access";
import { ROLE_MODULE_REFUSED_CODE } from "@/lib/modules/catalog";
import { SYSTEM_ROLES, isOrganisationLevel, permission } from "@/lib/rbac/catalog";
import { currentPrincipal } from "@/lib/rbac/permissions";
import {
	modulesOfWorkspaces,
	reachesEveryWorkspace,
	workspacePermission,
	workspacesForPerson,
	workspacesGranted,
	workspacesReach,
} from "@/lib/workspaces/access";

const ALL = ["engineering", "security", "finance"];

const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method, ...(method === "GET" ? {} : { body: "{}" }) });
const asGrants = (...permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "custom", permissions: new Set(permissions) });

beforeEach(() => {
	mockModules.enforced = true;
	(currentPrincipal as jest.Mock).mockReset();
});

describe("workspacesGranted", () => {
	it("gives everything to a wildcard role", () => {
		expect(workspacesGranted(["*"])).toEqual(ALL);
		expect(workspacesGranted(["workspace.*", "costs.read"])).toEqual(ALL);
	});

	it("gives a role from before workspaces all three, so nobody loses access", () => {
		expect(workspacesGranted([])).toEqual(ALL);
		expect(workspacesGranted(["costs.read", "compliance.*"])).toEqual(ALL);
	});

	it("holds a role naming workspaces to the ones it names", () => {
		expect(workspacesGranted(["workspace.finance", "costs.read"])).toEqual(["finance"]);
		expect(workspacesGranted(["workspace:security", "workspace.finance"])).toEqual(["security", "finance"]);
	});

	it("adds a person's groups to their role", () => {
		expect(workspacesForPerson(["workspace.finance"], ["security"])).toEqual(["security", "finance"]);
		expect(workspacesForPerson(["workspace.finance"], [])).toEqual(["finance"]);
	});

	it("maps workspaces onto modules, Engineering holding two", () => {
		expect(modulesOfWorkspaces(["engineering"]).sort()).toEqual(["developer", "observability"]);
		expect(workspacesReach(["finance"], ["security"])).toBe(false);
		expect(workspacesReach(["finance"], ["core"])).toBe(true);
		expect(workspacesReach(["security"], ["observability", "security"])).toBe(true);
		expect(reachesEveryWorkspace(["engineering", "security", "finance"] as never)).toBe(true);
	});
});

describe("the catalog", () => {
	it("declares one organisation-level permission per workspace", () => {
		for (const id of ALL) {
			const key = workspacePermission(id as never);
			expect(permission(key)?.group).toBe("Workspaces");
			expect(isOrganisationLevel(key)).toBe(true);
		}
	});

	it("keeps every system role in all three workspaces", () => {
		for (const role of SYSTEM_ROLES) expect([role.key, workspacesGranted(role.permissions)]).toEqual([role.key, ALL]);
	});
});

describe("on the server", () => {
	for (const enforced of [true, false]) {
		describe(enforced ? "where modules are sold" : "where modules are not sold", () => {
			beforeEach(() => {
				mockModules.enforced = enforced;
			});

			it("refuses a module outside the person's workspaces with a 403", async () => {
				asGrants("workspace.finance", "costs.read", "cases.read");
				const refused = await refuseMissingModule(req("/api/cases"), "org-1");
				expect(refused?.status).toBe(403);
				const body = await refused!.json();
				expect(body.code).toBe(ROLE_MODULE_REFUSED_CODE);
				expect(body.workspace).toBe(true);
			});

			it("allows legal holds in Security & Compliance (compliance module is security's)", async () => {
				asGrants("workspace.security");
				expect(await refuseMissingModule(req("/api/compliance/legal-holds"), "org-1")).toBeNull();
			});

			it("lets the person's own workspaces through", async () => {
				asGrants("workspace.security");
				expect(await refuseMissingModule(req("/api/cases"), "org-1")).toBeNull();
			});

			it("opens Logs to Security through the second module that reads them", async () => {
				asGrants("workspace.security");
				expect(await refuseMissingModule(req("/api/logs"), "org-1")).toBeNull();
			});

			it("never narrows a role from before workspaces", async () => {
				asGrants("cases.read", "costs.read");
				expect(await refuseMissingModule(req("/api/cases"), "org-1")).toBeNull();
			});
		});
	}
});

describe("on screen", () => {
	it("lists only the workspaces given, a given one the plan lacks shown locked", () => {
		const access = moduleAccessOf({ enforced: true, granted: ["finance"], channel: "hosted", auditor: false, grants: [], workspaces: ["security", "finance"] });
		expect(access.workspaces).toEqual(["security", "finance"]);
		expect(availableWorkspaces({ holds: (module) => access.holds(module), granted: access.workspaces })).toEqual([
			{ id: "security", open: false },
			{ id: "finance", open: true },
		]);
	});

	it("gives everyone all three when the snapshot names none", () => {
		expect(moduleAccessOf(null).workspaces).toEqual(ALL);
	});
});
