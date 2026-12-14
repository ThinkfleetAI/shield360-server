// SHIELD: GET /api/connect/setup — refuses a caller it cannot resolve, and
// reads only as the caller's own tenant and permissions.

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/connect/setup-status", () => ({ readSetupFacts: jest.fn() }));
jest.mock("@/lib/platform/home/overview", () => ({ callerCan: (permissions: string[]) => (access: string) => permissions.includes(access) }));

import { GET } from "@/app/api/connect/setup/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readSetupFacts } from "@/lib/platform/connect/setup-status";
import { currentPrincipal } from "@/lib/rbac/permissions";

const principal = currentPrincipal as jest.Mock;
const tenant = resolveCollectorTenant as jest.Mock;
const read = readSetupFacts as jest.Mock;

const call = () => GET(new Request("http://localhost/api/connect/setup?databaseConfigId=someone-else"));

beforeEach(() => {
	principal.mockReset().mockResolvedValue({ userId: "u1", organisationId: "o1", permissions: ["collector.read"] });
	tenant.mockReset().mockResolvedValue([null, "cfg_1"]);
	read.mockReset().mockResolvedValue({ apps: 1 });
});

it("refuses a caller who is not signed in", async () => {
	principal.mockResolvedValue(null);
	expect((await call()).status).toBe(401);
	expect(read).not.toHaveBeenCalled();
});

it("refuses a caller with no organization", async () => {
	principal.mockResolvedValue({ userId: "u1", organisationId: null, permissions: [] });
	expect((await call()).status).toBe(403);
	expect(read).not.toHaveBeenCalled();
});

it("fails closed when no database config resolves", async () => {
	tenant.mockResolvedValue(["No database configuration is selected.", null]);
	expect((await call()).status).toBe(403);
	expect(read).not.toHaveBeenCalled();
});

it("reads the caller's own tenant with the caller's permissions, and is not cached", async () => {
	const response = await call();
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	await expect(response.json()).resolves.toEqual({ data: { apps: 1 } });
	const [tenantId, can] = read.mock.calls[0];
	expect(tenantId).toBe("cfg_1");
	expect(can("collector.read")).toBe(true);
	expect(can("observability.read")).toBe(false);
});
