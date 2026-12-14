/**
 * @jest-environment node
 *
 * SHIELD: WAF & RASP — the page's read. The environment is the caller's own
 * and must belong to their organization; each layer is read only where the
 * role allows it; a failed part never reads as zero; errors stay private.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: jest.fn() } } }));
jest.mock("@/lib/security/protection/read", () => ({ readProtection: jest.fn() }));

import { GET } from "@/app/api/application-security/protection/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { raspActivityQuery } from "@/lib/security/protection/queries";
import { readProtection } from "@/lib/security/protection/read";

const TENANT = "11111111-1111-4111-8111-111111111111";
const get = () => GET(new Request("http://x/api/application-security/protection")) as Promise<Response>;
const principal = (permissions: string[]) => ({ userId: "u1", organisationId: "o1", permissions: new Set(permissions) });

beforeEach(() => {
	jest.clearAllMocks();
	(currentPrincipal as jest.Mock).mockResolvedValue(principal(["compliance.dataprotection.view", "collector.read"]));
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, TENANT]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: "p1", project: { organisationId: "o1" } });
	(readProtection as jest.Mock).mockResolvedValue({ apps: [] });
});

describe("GET /api/application-security/protection", () => {
	it("refuses a config of another organization and reads nothing", async () => {
		(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: "p2", project: { organisationId: "other" } });
		expect((await get()).status).toBe(403);
		expect(readProtection).not.toHaveBeenCalled();
	});

	it("reads the caller's own environment, uncached", async () => {
		const res = await get();
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toContain("no-store");
		const [scope] = (readProtection as jest.Mock).mock.calls[0];
		expect(scope.databaseConfigId).toBe(TENANT);
		expect(Array.from(scope.can).sort()).toEqual(["runtime", "waf"]);
	});

	it("does not read the firewall for a role without it", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(principal(["compliance.dataprotection.view"]));
		await get();
		expect(Array.from((readProtection as jest.Mock).mock.calls[0][0].can)).toEqual(["runtime"]);
	});

	it("never returns an unexpected error's text", async () => {
		(readProtection as jest.Mock).mockRejectedValue(new Error("secret connection string"));
		const res = await get();
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("secret");
	});
});

describe("the activity query", () => {
	it("carries the tenant's predicate", () => {
		expect(raspActivityQuery(TENANT, new Date("2026-11-06T00:00:00Z"))).toContain(TENANT);
	});
});
