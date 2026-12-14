/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: jest.fn((_a: unknown, h: unknown) => h) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/cost-of-code/patterns", () => ({ readCostPatterns: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { withRouteAccess } from "@/lib/access/route-access";
import { GET } from "@/app/api/costs/code/patterns/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readCostPatterns } from "@/lib/platform/cost-of-code/patterns";

const tenant = resolveCollectorTenant as jest.Mock;
const read = readCostPatterns as jest.Mock;
const get = () => new Request("http://localhost/api/costs/code/patterns?databaseConfigId=cfg_other");

beforeEach(() => {
	tenant.mockReset();
	read.mockReset();
	read.mockResolvedValue({ findings: [], byRule: [], truncated: false, noScans: true });
});

describe("GET /api/costs/code/patterns", () => {
	it("is a read with a neutral key on the current database config", () => {
		expect(withRouteAccess).toHaveBeenCalledWith("costs.read", expect.any(Function), { requireDbConfig: true });
	});

	it("reads the caller's own tenant, whatever the URL names", async () => {
		tenant.mockResolvedValue([null, "cfg_a"]);
		const res = await GET(get());
		expect(res.status).toBe(200);
		expect(read).toHaveBeenCalledWith("cfg_a");
	});

	it("refuses a caller with no tenant, and hides a read failure", async () => {
		tenant.mockResolvedValue(["Unauthorized", null]);
		expect((await GET(get())).status).toBe(401);
		tenant.mockResolvedValue([null, "cfg_a"]);
		read.mockRejectedValue(new Error("db down: secret detail"));
		const res = await GET(get());
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("secret detail");
	});
});
