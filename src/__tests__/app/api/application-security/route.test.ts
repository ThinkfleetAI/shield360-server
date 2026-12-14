/** @jest-environment node */

// SHIELD: Application security — GET /api/application-security: the permission
// it needs, the environment always the caller's own (never the request's, and
// refused when it is not in their organization), each part only with its own
// permission, and classified as Security next to the Code page.

jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: jest.fn() } } }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/audit/route", () => ({ withAccessLog: (_action: string, handler: unknown) => handler }));
jest.mock("@/lib/application-security/read", () => ({
	APP_SECURITY_PART_ACCESS: { runtime: "compliance.dataprotection.view", vulnerabilities: "compliance.dataprotection.view", waf: "collector.read", code: "ai_security.read" },
	APP_SECURITY_AGENT_ACCESS: "agent_authorization.read",
	readApplicationSecurity: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET } from "@/app/api/application-security/route";
import { readApplicationSecurity } from "@/lib/application-security/read";
import { moduleForApiPath, moduleForPagePath } from "@/lib/modules/routes";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";

const VIEW = "compliance.dataprotection.view";
const as = (permissions: string[] | null, extra = {}) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(
		permissions ? { kind: "user", userId: "u1", organisationId: "org_a", organisationRoleKey: "custom", roleKey: "custom", permissions: new Set(permissions), organisationPermissions: new Set(permissions), ...extra } : null
	);
const get = (query = "") => GET(new Request(`http://localhost/api/application-security${query}`));
const scopeOf = () => (readApplicationSecurity as jest.Mock).mock.calls[0][0];

beforeEach(() => {
	jest.clearAllMocks();
	as([VIEW]);
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_current"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: "project_a", project: { organisationId: "org_a" } });
	(readApplicationSecurity as jest.Mock).mockResolvedValue({ apps: [], restricted: [], unavailable: [], codeTruncated: false, canContain: false, generatedAt: "t" });
});

describe("GET /api/application-security", () => {
	it("refuses someone signed out", async () => {
		as(null);
		expect((await get()).status).toBe(401);
		expect(readApplicationSecurity).not.toHaveBeenCalled();
	});

	it("refuses a role without the permission", async () => {
		as(["ai_security.read"]);
		expect((await get()).status).toBe(403);
		expect(readApplicationSecurity).not.toHaveBeenCalled();
	});

	it("reads the environment the session resolves to, whatever the request says", async () => {
		const res = await get("?databaseConfigId=cfg_other&projectId=project_b");
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toContain("no-store");
		expect(scopeOf().databaseConfigId).toBe("cfg_current");
	});

	it("refuses an environment in another organization", async () => {
		(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: "project_b", project: { organisationId: "org_b" } });
		expect((await get()).status).toBe(403);
		expect(readApplicationSecurity).not.toHaveBeenCalled();
	});

	it("refuses when no environment resolves", async () => {
		(resolveCollectorTenant as jest.Mock).mockResolvedValue(["No project", null]);
		expect((await get()).status).toBe(403);
		expect(readApplicationSecurity).not.toHaveBeenCalled();
	});

	it("turns each part on only with its own permission", async () => {
		await get();
		expect(Array.from(scopeOf().can).sort()).toEqual(["runtime", "vulnerabilities"]);
		expect(scopeOf()).toMatchObject({ canSeeAgents: false, canContain: false });
	});

	it("includes everything for a role holding it all", async () => {
		as([VIEW, "collector.read", "ai_security.read", "agent_authorization.read", "agent_authorization.manage"]);
		await get();
		expect(Array.from(scopeOf().can).sort()).toEqual(["code", "runtime", "vulnerabilities", "waf"]);
		expect(scopeOf()).toMatchObject({ canSeeAgents: true, canContain: true });
	});

	it("never offers an auditor the kill switch", async () => {
		as([VIEW, "agent_authorization.manage"], { auditor: true });
		await get();
		expect(scopeOf().canContain).toBe(false);
	});

	it("passes one app on, and refuses a malformed name before reading", async () => {
		await get(`?app=${encodeURIComponent("team/orders api")}`);
		expect((readApplicationSecurity as jest.Mock).mock.calls[0][1]).toBe("team/orders api");
		(readApplicationSecurity as jest.Mock).mockClear();
		for (const bad of ["", "x'y", "a\u0000b", "z".repeat(200)]) {
			expect((await get(`?app=${encodeURIComponent(bad)}`)).status).toBe(400);
		}
		expect(readApplicationSecurity).not.toHaveBeenCalled();
	});

	it("does not leak the text of an unexpected error", async () => {
		(readApplicationSecurity as jest.Mock).mockRejectedValue(new Error("clickhouse://host:secret"));
		const res = await get();
		expect(res.status).toBe(500);
		expect(await res.text()).not.toContain("clickhouse");
	});
});

describe("classification", () => {
	it("is Security, as the Code page is", () => {
		expect(moduleForPagePath("/application-security")).toBe(moduleForPagePath("/security/code"));
		expect(moduleForPagePath("/application-security")).toBe("security");
		expect(moduleForPagePath("/application-security/orders")).toBe("security");
		expect(moduleForApiPath("/api/application-security")).toBe("security");
	});
});
