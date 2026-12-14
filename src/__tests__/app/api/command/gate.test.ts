/**
 * @jest-environment node
 */

// SHIELD: Command — the real permission and module gate in front of both
// routes: the command view permission, then the module of the path. The
// security summary is refused with 402 module_required where Security is not
// held (Free and Team on the hosted SaaS); the overview answers on every plan.

const mockModules = { enforced: true, modules: ["developer", "observability"] as string[] };
jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => mockModules.enforced,
	holdsModule: jest.fn(async (_organisationId: string, module: string) => !mockModules.enforced || mockModules.modules.includes(module)),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/licensing/enforcement", () => ({
	...jest.requireActual("@/lib/licensing/enforcement"),
	refuseChangeForAccess: jest.fn(async () => null),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/command/overview", () => ({ getCommandOverview: jest.fn() }));
jest.mock("@/lib/command/security", () => ({ getCommandSecurity: jest.fn() }));
jest.mock("@/lib/command/live", () => ({ getCommandLive: jest.fn() }));
jest.mock("@/lib/command/logs", () => ({ ...jest.requireActual("@/lib/command/logs"), getCommandLogs: jest.fn() }));
jest.mock("@/lib/command/request", () => ({
	...jest.requireActual("@/lib/command/request"),
	commandRequest: jest.fn(async () => [Response.json({ reached: true }, { status: 299 }), null]),
}));

import { GET as OVERVIEW } from "@/app/api/command/overview/route";
import { GET as SECURITY } from "@/app/api/command/security/route";
import { GET as LIVE } from "@/app/api/command/live/route";
import { GET as LOGS } from "@/app/api/command/logs/route";
import { GET as ACCESS } from "@/app/api/command/access/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { commandRequest } from "@/lib/command/request";
import { MODULE_REQUIRED_CODE } from "@/lib/modules/catalog";
import { SAAS_LEGACY_TIER_MODULES, SAAS_MODULE_ADD_ONS, SAAS_TIER_MODULES } from "@/lib/base316/plans";
import { isOrganisationLevel, systemRole } from "@/lib/rbac/catalog";

type Handler = (r: Request, c: unknown) => Promise<Response>;
const call = (route: unknown, path: string) => (route as Handler)(new Request(`http://localhost${path}`), {});

const member = (permissions: string[]) => ({ kind: "user", userId: "u-1", organisationId: "org-1", roleKey: "member", permissions: new Set(permissions) });

beforeEach(() => {
	jest.clearAllMocks();
	Object.assign(mockModules, { enforced: true, modules: ["developer", "observability"] });
	(currentPrincipal as jest.Mock).mockResolvedValue(member(["command.read"]));
});

describe("the command view's gate", () => {
	it("refuses a role without the command view permission", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(member(["observability.read", "alerts.read"]));
		for (const [route, path] of [
			[OVERVIEW, "/api/command/overview"],
			[SECURITY, "/api/command/security"],
			[LIVE, "/api/command/live"],
			[LOGS, "/api/command/logs"],
			[ACCESS, "/api/command/access"],
		] as const) {
			expect((await call(route, path)).status).toBe(403);
		}
		expect(commandRequest).not.toHaveBeenCalled();
	});

	it("checks the permission against the organisation role, never a project role", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue({ ...member(["command.read"]), organisationPermissions: new Set(["metrics.read"]) });
		expect((await call(OVERVIEW, "/api/command/overview")).status).toBe(403);
		expect(isOrganisationLevel("command.read")).toBe(true);
	});

	it("lets the overview, live connections and logs through on a plan holding only Observability and Developer (Free)", async () => {
		expect((await call(OVERVIEW, "/api/command/overview")).status).toBe(299);
		expect((await call(LIVE, "/api/command/live")).status).toBe(299);
		expect((await call(LOGS, "/api/command/logs")).status).toBe(299);
		// The page gate answers through the same gate.
		expect((await call(ACCESS, "/api/command/access")).status).toBe(200);
	});

	it("refuses live connections and logs on a plan without Observability", async () => {
		mockModules.modules = ["developer"];
		expect((await call(LIVE, "/api/command/live")).status).toBe(402);
		expect((await call(LOGS, "/api/command/logs")).status).toBe(402);
		expect(commandRequest).not.toHaveBeenCalled();
	});

	it("refuses the security summary with 402 module_required without Security (Free, Team, Business without the add-on)", async () => {
		for (const tier of ["free", "team", "business"] as const) {
			mockModules.modules = [...SAAS_TIER_MODULES[tier]];
			const res = await call(SECURITY, "/api/command/security");
			expect(res.status).toBe(402);
			expect(await res.json()).toMatchObject({ code: MODULE_REQUIRED_CODE, module: "security", upgrade: true });
		}
		expect(commandRequest).not.toHaveBeenCalled();
	});

	it("lets the security summary through with Security (grandfathered Business, or the add-on), and where modules are not sold", async () => {
		mockModules.modules = [...SAAS_LEGACY_TIER_MODULES.business];
		expect((await call(SECURITY, "/api/command/security")).status).toBe(299);
		mockModules.modules = [...SAAS_TIER_MODULES.team, ...SAAS_MODULE_ADD_ONS.security.modules];
		expect((await call(SECURITY, "/api/command/security")).status).toBe(299);
		mockModules.enforced = false;
		mockModules.modules = [];
		expect((await call(SECURITY, "/api/command/security")).status).toBe(299);
	});

	it("is granted by every system role that may view alerts, and not to an Auditor, finance or a provider", () => {
		for (const key of ["admin", "compliance", "analyst", "security", "member", "viewer"]) {
			expect(systemRole(key)?.permissions).toContain("command.read");
		}
		expect(systemRole("auditor")?.permissions).not.toContain("command.read");
		// SHIELD: role views — finance staff no longer view alerts.
		expect(systemRole("finance")?.permissions).not.toContain("command.read");
		expect(systemRole("provider")?.permissions).not.toContain("command.read");
	});
});
