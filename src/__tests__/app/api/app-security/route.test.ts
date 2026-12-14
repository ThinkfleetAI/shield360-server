/**
 * @jest-environment node
 */

// SHIELD: security per app — who may read an app's Security tab, for which
// tenant, and which sections their role lets them see.

jest.mock("@/lib/rbac/permissions", () => {
	const actual = jest.requireActual("@/lib/rbac/permissions");
	return { ...actual, currentPrincipal: jest.fn() };
});
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: (_event: unknown, handler: unknown) => handler,
	reportScope: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/security/app-security/report", () => ({
	...jest.requireActual("@/lib/security/app-security/report"),
	getAppSecurityReport: jest.fn(),
	listSecurityApps: jest.fn(),
}));

import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getAppSecurityReport, listSecurityApps } from "@/lib/security/app-security/report";
import { POST as REPORT } from "@/app/api/app-security/route";
import { POST as APPS } from "@/app/api/app-security/apps/route";

const roleGrants = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { userId: "u1", organisationId: "org1", roleKey: "custom", permissions } : null);

const WINDOW = { timeLimit: { start: "2026-10-20T00:00:00Z", end: "2026-10-27T00:00:00Z" } };
const post = (body: string, path = "/api/app-security") =>
	new Request(`http://localhost${path}`, { method: "POST", body, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "tenant-a"]);
	(getAppSecurityReport as jest.Mock).mockResolvedValue({ app: "checkout-api", trend: [], unavailable: [] });
	(listSecurityApps as jest.Mock).mockResolvedValue(["checkout-api"]);
});

describe("POST /api/app-security", () => {
	it("refuses a caller who is not signed in, and a role without Data protection", async () => {
		as(null);
		expect((await REPORT(post(JSON.stringify({ ...WINDOW, app: "checkout-api" })))).status).toBe(401);
		as(["metrics.read"]);
		expect((await REPORT(post(JSON.stringify({ ...WINDOW, app: "checkout-api" })))).status).toBe(403);
		expect(getAppSecurityReport).not.toHaveBeenCalled();
	});

	it("reads the caller's own tenant only, whatever the body names", async () => {
		as(roleGrants("admin"));
		const res = await REPORT(post(JSON.stringify({ ...WINDOW, app: "checkout-api", tenantId: "tenant-b", databaseConfigId: "tenant-b" })));
		expect(res.status).toBe(200);
		expect((getAppSecurityReport as jest.Mock).mock.calls[0][0]).toBe("tenant-a");
		expect((getAppSecurityReport as jest.Mock).mock.calls[0][2]).toBe("checkout-api");
	});

	it("answers 400 without a well-formed app, malformed JSON included", async () => {
		as(roleGrants("admin"));
		for (const body of [JSON.stringify(WINDOW), JSON.stringify({ ...WINDOW, app: "x' OR 1=1 --" }), "{not json", "[1,2]"]) {
			expect((await REPORT(post(body))).status).toBe(400);
		}
		expect(getAppSecurityReport).not.toHaveBeenCalled();
	});

	it("refuses a caller with no database config for the current project", async () => {
		as(roleGrants("admin"));
		(resolveCollectorTenant as jest.Mock).mockResolvedValue(["No database config present!", null]);
		expect((await REPORT(post(JSON.stringify({ ...WINDOW, app: "checkout-api" })))).status).toBe(403);
	});

	it("reads only the sections the caller's role allows", async () => {
		as(["compliance.dataprotection.view"]);
		await REPORT(post(JSON.stringify({ ...WINDOW, app: "checkout-api" })));
		expect((getAppSecurityReport as jest.Mock).mock.calls[0][3]).toEqual({ guard: true, injection: false, evaluations: false, findings: false, calls: false });
		as(["compliance.dataprotection.view", "compliance.injection.view", "evaluation.read", "inspection.view", "observability.read"]);
		await REPORT(post(JSON.stringify({ ...WINDOW, app: "checkout-api" })));
		expect((getAppSecurityReport as jest.Mock).mock.calls[1][3]).toEqual({ guard: true, injection: true, evaluations: true, findings: true, calls: true });
	});
});

describe("POST /api/app-security/apps", () => {
	it("needs Data protection, and lists the caller's tenant's apps", async () => {
		as(["metrics.read"]);
		expect((await APPS(post(JSON.stringify(WINDOW), "/api/app-security/apps"))).status).toBe(403);
		as(roleGrants("admin"));
		const res = await APPS(post(JSON.stringify(WINDOW), "/api/app-security/apps"));
		expect(res.status).toBe(200);
		expect((listSecurityApps as jest.Mock).mock.calls[0][0]).toBe("tenant-a");
	});
});
