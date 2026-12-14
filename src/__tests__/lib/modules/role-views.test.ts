/**
 * @jest-environment node
 */

// SHIELD: role views — what a Finance person or an Auditor is held to, on the
// server first. The proof is the real route wrapper with the real resolver's
// answer (a Finance principal built from the catalog), in a deployment where
// modules are sold and in one where they are not.

const mockModules = { enforced: true };
const everyModule = ["developer", "observability", "finance", "compliance", "security"];

jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => mockModules.enforced,
	// The organisation holds every module: only the role can refuse.
	holdsModule: jest.fn(async (_org: string, module: string) => everyModule.includes(module)),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/licensing/enforcement", () => ({
	...jest.requireActual("@/lib/licensing/enforcement"),
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));

import { readdirSync, statSync } from "fs";
import { join } from "path";
import { visibleNavItems } from "@/components/(playground)/sidebar/use-nav-items";
import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { auditorMayRequest } from "@/lib/auditor/policy";
import { moduleAccessOf } from "@/lib/modules/access";
import { MODULE_IDS, ROLE_MODULE_REFUSED_CODE, type ModuleId } from "@/lib/modules/catalog";
import { refuseMissingModule, withModuleAccess } from "@/lib/modules/enforcement";
import { ROLE_VIEWS, hiddenFromRoleView, roleLanding, roleViewAllows, roleViewOf } from "@/lib/modules/role-views";
import { moduleForApiPath } from "@/lib/modules/routes";
import { SYSTEM_ROLES, systemRole } from "@/lib/rbac/catalog";
import { allows, currentPrincipal, grantsOf } from "@/lib/rbac/permissions";
import type { SidebarActionItem, SidebarItemProps } from "@/types/sidebar";

const principal = (roleKey: string, extra: Record<string, unknown> = {}) => ({
	kind: "user",
	userId: "u1",
	organisationId: "org-1",
	roleKey,
	permissions: new Set(systemRole(roleKey)?.permissions ?? []),
	...extra,
});
const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method, ...(method === "GET" ? {} : { body: "{}" }) });
const asRole = (roleKey: string, extra?: Record<string, unknown>) => (currentPrincipal as jest.Mock).mockResolvedValue(principal(roleKey, extra));

// Every API route the app has, as a URL with dynamic segments filled in.
const apiRoot = join(__dirname, "../../../app/api");
const walk = (dir: string): string[] =>
	readdirSync(dir).flatMap((name) => {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) return walk(full);
		return name === "route.ts" ? [full] : [];
	});
const apiRoutes = walk(apiRoot).map((file) =>
	`/api${file.slice(apiRoot.length, -"/route.ts".length)}`.replace(/\/\[\[?\.{0,3}[^\]]+\]\]?/g, "/x").replace(/\/\([^)]+\)/g, "")
);

beforeEach(() => {
	mockModules.enforced = true;
	(currentPrincipal as jest.Mock).mockReset();
});

describe("a Finance person, on the server", () => {
	const SECURITY_AND_COMPLIANCE = [
		["/api/analyst/findings", "analyst.read"],
		["/api/cases", "cases.read"],
		["/api/compliance/violations", "compliance.read"],
		["/api/compliance/guard-events", "compliance.dataprotection.view"],
		["/api/visibility/summary", "collector.read"],
		["/api/governance/risks", "risk.read"],
		["/api/governance/controls", "compliance.read"],
		["/api/governance/intake", "intake.read"],
		["/api/compliance/ai-interactions", "compliance.read"],
	] as const;

	it.each(SECURITY_AND_COMPLIANCE)("is refused %s by the role's permissions alone", async (path, permission) => {
		asRole("finance");
		const handler = jest.fn(async (_request: Request, _context: unknown) => Response.json({ ok: true }));
		const response = await withRouteAccess(permission, handler)(req(path), {});
		expect(response.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});

	it.each(SECURITY_AND_COMPLIANCE)("is refused %s even if a wider grant reached them, where modules are sold", async (path, permission) => {
		// A project role widens the grants, never the view.
		asRole("finance", { projectRoleKey: "admin", permissions: new Set(["*"]) });
		const handler = jest.fn(async (_request: Request, _context: unknown) => Response.json({ ok: true }));
		const response = await withRouteAccess(permission, handler)(req(path), {});
		expect(response.status).toBe(403);
		expect((await response.json()).code).toBe(ROLE_MODULE_REFUSED_CODE);
		expect(handler).not.toHaveBeenCalled();
	});

	it.each(SECURITY_AND_COMPLIANCE)("is refused %s where modules are not sold too", async (path, permission) => {
		mockModules.enforced = false;
		asRole("finance", { projectRoleKey: "admin", permissions: new Set(["*"]) });
		const handler = jest.fn(async (_request: Request, _context: unknown) => Response.json({ ok: true }));
		const response = await withRouteAccess(permission, handler)(req(path), {});
		expect(response.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});

	it("is refused every Security and Compliance API route in the app, with a 403 and no upsell", async () => {
		const routes = apiRoutes.filter((path) => ["security", "compliance"].includes(moduleForApiPath(path) ?? ""));
		expect(routes.length).toBeGreaterThan(50);
		const { isRuntimeApiPath } = jest.requireActual("@/lib/modules/routes");
		asRole("finance");
		for (const path of routes.filter((route) => !isRuntimeApiPath(route))) {
			const refused = await refuseMissingModule(req(path), "org-1");
			expect([path, refused?.status]).toEqual([path, 403]);
		}
	});

	it("is refused legal holds, which no module closes", async () => {
		asRole("finance");
		const refused = await refuseMissingModule(req("/api/compliance/legal-holds"), "org-1");
		expect(refused?.status).toBe(403);
	});

	it("is refused through the module gate alone, for a route with no permission wrapper", async () => {
		asRole("finance");
		const inner = jest.fn(async (_request: Request, _context: unknown) => Response.json({ ok: true }));
		expect((await withModuleAccess(inner)(req("/api/analyst/findings"), {})).status).toBe(403);
		expect(inner).not.toHaveBeenCalled();
	});

	it("is held by a Finance project role under a wider organisation role", async () => {
		asRole("member", { projectRoleKey: "finance" });
		expect((await refuseMissingModule(req("/api/cases"), "org-1"))?.status).toBe(403);
	});

	it.each([
		["/api/costs/applications", "costs.read"],
		["/api/finance/ledger", "costs.read"],
		["/api/budgets", "budgets.read"],
		["/api/reports/ai-spend-risk", "reports.read"],
		["/api/adoption/summary", "costs.read"],
		// What Spend's own screens read from the other two modules.
		["/api/metrics/llm/cost/time", "metrics.read"],
		["/api/ai-code/summary", "ai_code.read"],
	])("keeps %s", async (path, permission) => {
		asRole("finance");
		expect(await requireRouteAccess(permission, req(path))).toBeNull();
	});

	it("keeps the system role's grants free of Security and Compliance reads", () => {
		const grants = systemRole("finance")!.permissions;
		for (const key of ["alerts.read", "analyst.read", "cases.read", "compliance.read", "risk.read", "inventory.read", "intake.read", "command.read", "collector.read", "policies.read"]) {
			expect(allows(grants, key)).toBe(false);
		}
	});

	it("takes its grants from the catalog, so a stale row in an existing organization changes nothing", () => {
		const stale = { key: "finance", isSystem: true, permissions: ["analyst.read", "risk.read", "costs.read"] };
		expect(grantsOf(stale)).toEqual(systemRole("finance")!.permissions);
		// A customer's own role of any name keeps what it says.
		expect(grantsOf({ ...stale, isSystem: false })).toEqual(stale.permissions);
	});
});

describe("everyone else, on the server", () => {
	it.each(["owner", "admin", "security", "compliance", "analyst", "member", "viewer"])("leaves a %s alone", async (roleKey) => {
		asRole(roleKey);
		expect(await refuseMissingModule(req("/api/cases"), "org-1")).toBeNull();
	});

	it("answers one decision without asking who is calling when told", async () => {
		const known = principal("finance");
		expect((await refuseMissingModule(req("/api/cases"), "org-1", known))?.status).toBe(403);
		expect(currentPrincipal).not.toHaveBeenCalled();
	});

	it("does not ask who is calling for a platform route", async () => {
		expect(await refuseMissingModule(req("/api/me/access"))).toBeNull();
		expect(currentPrincipal).not.toHaveBeenCalled();
	});
});

describe("the view table", () => {
	it("names a view by organisation role, then project role", () => {
		expect(roleViewOf({ roleKey: "finance" })).toBe("finance");
		expect(roleViewOf({ roleKey: "auditor" })).toBe("auditor");
		expect(roleViewOf({ roleKey: "finance", projectRoleKey: "admin" })).toBe("finance");
		expect(roleViewOf({ roleKey: "member", projectRoleKey: "finance" })).toBe("finance");
		for (const roleKey of ["owner", "admin", "security", "member", "viewer", null, undefined]) expect(roleViewOf({ roleKey })).toBeNull();
		expect(roleViewOf(null)).toBeNull();
	});

	it("keeps Finance from Security and Compliance, and an Auditor to Compliance", () => {
		expect(roleViewAllows("finance", "security")).toBe(false);
		expect(roleViewAllows("finance", "compliance")).toBe(false);
		expect(roleViewAllows("finance", "finance")).toBe(true);
		expect((MODULE_IDS as readonly ModuleId[]).filter((module) => roleViewAllows("auditor", module))).toEqual(["compliance"]);
	});

	it("sends each to their own home", () => {
		expect(roleLanding("finance")).toBe("/finance");
		expect(roleLanding("auditor")).toBe("/compliance");
		expect(roleLanding(null)).toBeNull();
	});

	it("names a role that exists", () => {
		for (const view of Object.values(ROLE_VIEWS)) expect(SYSTEM_ROLES.map((role) => role.key)).toContain(view.roleKey);
	});

	it("follows the route tables for a page more than one module opens", () => {
		// /agents is Security's, and Observability opens it too (SHARED_PAGE_ROUTES).
		expect(hiddenFromRoleView("finance", "/agents")).toBe(false);
		expect(hiddenFromRoleView("auditor", "/agents")).toBe(true);
		// /logs is Observability's (Security reads logs at /security/logs).
		expect(hiddenFromRoleView("finance", "/logs")).toBe(false);
		expect(hiddenFromRoleView("auditor", "/logs")).toBe(true);
	});

	it("gives an Auditor a home their allow-list can read", () => {
		expect(auditorMayRequest("/api/compliance/overview", "POST")).toBe(true);
		expect(hiddenFromRoleView("auditor", "/compliance")).toBe(false);
	});
});

describe("the menu a role sees", () => {
	const menu = (granted: ModuleId[], roleView: "finance" | "auditor" | null) =>
		visibleNavItems({
			navV2: true,
			isCloud: true,
			licenseRequired: false,
			inDemo: false,
			platformAdmin: false,
			moduleAccess: moduleAccessOf({ enforced: true, granted, channel: "hosted", auditor: roleView === "auditor", roleView, grants: [] }),
			lockedRoutePrefixes: [],
		});
	const headings = (items: SidebarItemProps[]) => items.flatMap((item) => (item.type === "section" ? [item.id] : []));
	const rows = (items: SidebarItemProps[], id: string): SidebarActionItem[] => {
		const section = items.find((item) => item.type === "section" && item.id === id);
		return section?.type === "section" ? section.children || [] : [];
	};
	const links = (items: SidebarItemProps[]) =>
		items
			.flatMap((item) => (item.type === "section" ? [...(item.children || []), ...(item.groups || []).flatMap((g) => g.children)] : [item]))
			.flatMap((item) => [item, ...(item.children || [])])
			.map((item) => item.link);

	it("gives finance staff cost, their account and nothing to monitor or protect", () => {
		const items = menu(["developer", "observability", "finance"], "finance");
		expect(headings(items)).toEqual(["overview", "cost", "settings"]);
		expect(rows(items, "cost").map((item) => item.link)).toEqual(["/costs", "/finance"]);
		const shown = links(items);
		for (const link of ["/command", "/logs", "/alerts", "/cases", "/compliance", "/compliance/audit-log", "/visibility", "/telemetry", "/connectors", "/setup"]) {
			expect(shown).not.toContain(link);
		}
		// SHIELD: landing — no Home row any more; finance staff land on /finance.
		for (const link of ["/executive", "/settings/profile", "/settings/billing"]) expect(shown).toContain(link);
		expect(shown).not.toContain("/home");
	});

	it("gives an Auditor Compliance, with the audit log standing in for Logs", () => {
		const items = menu(["compliance"], "auditor");
		// SHIELD: landing — Home was the Overview group's only row an Auditor saw; without it the group is gone.
		expect(headings(items)).toEqual(["telemetry", "governance", "settings"]);
		const monitor = rows(items, "telemetry");
		expect(monitor).toHaveLength(1);
		expect(monitor[0]).toMatchObject({ link: "/compliance/audit-log" });
		const shown = links(items);
		for (const link of ["/compliance", "/compliance/controls", "/compliance/ai-inventory"]) expect(shown).toContain(link);
		for (const link of ["/costs", "/visibility", "/alerts", "/compliance/ai-interactions", "/waf-rasp", "/telemetry"]) expect(shown).not.toContain(link);
	});

	it("leaves everyone else's menu whole", () => {
		const items = menu([...MODULE_IDS], null);
		expect(headings(items)).toEqual(["overview", "monitoring", "telemetry", "security", "agents", "cost", "governance", "settings"]);
	});
});
