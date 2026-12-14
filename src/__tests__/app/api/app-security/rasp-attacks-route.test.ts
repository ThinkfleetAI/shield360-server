/**
 * @jest-environment node
 *
 * SHIELD: RASP attacks — the route reads the caller's own tenant only, needs
 * the permission to view data protection, and drops filters that are not valid.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/security/rasp/attacks", () => ({ getRaspAttacks: jest.fn(async () => ({ totals: {}, groups: [], truncated: false, unavailable: false })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: app identity — the names an app goes by, from the caller's own environment.
jest.mock("@/lib/security/app-aliases-read", () => ({
	resolveAppAliases: jest.fn(async (_tenant: string, app: string) => ({ app, names: [app, `${app}-web`], routes: [], sharedNames: ["umbrella"], sharedRoutes: [] })),
}));

import { POST } from "@/app/api/app-security/rasp/attacks/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { getRaspAttacks } from "@/lib/security/rasp/attacks";
import { resolveAppAliases } from "@/lib/security/app-aliases-read";

const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
const post = (body: unknown) =>
	POST(new Request("http://localhost/api/app-security/rasp/attacks", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
});

describe("POST /api/app-security/rasp/attacks", () => {
	it("refuses a caller who is not signed in, or may not view data protection", async () => {
		as(null);
		expect((await post({})).status).toBe(401);
		as(["dashboard.read"]);
		expect((await post({})).status).toBe(403);
		expect(getRaspAttacks).not.toHaveBeenCalled();
	});

	it("reads the caller's own tenant, never one named in the body", async () => {
		as(["compliance.dataprotection.view"]);
		const response = await post({ tenantId: "cfg_other", databaseConfigId: "cfg_other", app: "shop", attack: "sql_injection", decision: "monitored" });
		expect(response.status).toBe(200);
		expect(resolveAppAliases).toHaveBeenCalledWith("cfg_a", "shop");
		expect(getRaspAttacks).toHaveBeenCalledWith("cfg_a", expect.any(Object), { app: "shop", apps: ["shop", "shop-web", "umbrella"], attack: "sql_injection", decision: "monitored" });
	});

	it("keeps a group's own events to that group's app", async () => {
		as(["compliance.dataprotection.view"]);
		await post({ app: "shop", attack: "sql_injection", route: "/api/x", events: true });
		expect(resolveAppAliases).not.toHaveBeenCalled();
		expect((getRaspAttacks as jest.Mock).mock.calls[0][2]).not.toHaveProperty("apps");
	});

	it("drops filters that are not valid", async () => {
		as(["compliance.dataprotection.view"]);
		await post({ app: "x' OR 1=1", attack: "nope", decision: "allowed" });
		expect(getRaspAttacks).toHaveBeenCalledWith("cfg_a", expect.any(Object), {});
	});

	it("refuses a time range that ends before it starts", async () => {
		as(["compliance.dataprotection.view"]);
		const response = await post({ timeLimit: { start: "2026-11-16T00:00:00Z", end: "2026-11-15T00:00:00Z" } });
		expect(response.status).toBe(400);
	});
});
