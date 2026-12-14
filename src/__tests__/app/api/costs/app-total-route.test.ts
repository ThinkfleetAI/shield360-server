/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/spend/app-total-cost", () => ({ readAppTotalCosts: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// parseWindow sits beside the collector reads, which reach the session stack.
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorReadDataCollector: jest.fn() }));

import { withRouteAccess } from "@/lib/access/route-access";
import { POST } from "@/app/api/costs/applications/total/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readAppTotalCosts } from "@/lib/platform/spend/app-total-cost";

const resolveTenant = resolveCollectorTenant as jest.Mock;
const read = readAppTotalCosts as jest.Mock;

function request(body?: string): Request {
	return new Request("http://localhost/api/costs/applications/total", { method: "POST", ...(body === undefined ? {} : { body }) });
}

beforeEach(() => {
	resolveTenant.mockReset();
	resolveTenant.mockResolvedValue([null, "db-1"]);
	read.mockReset();
	read.mockResolvedValue({ apps: [] });
});

describe("POST /api/costs/applications/total", () => {
	it("is wrapped in route access with the cost routes' neutral key and a required database config", () => {
		expect(withRouteAccess).toHaveBeenCalledWith("costs.read", expect.any(Function), { requireDbConfig: true });
	});

	it("reads the caller's own tenant for the requested window, whatever the body names", async () => {
		const res = await POST(request(JSON.stringify({ timeLimit: { start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z" }, tenantId: "db-other" })));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: { apps: [] } });
		const [tenant, window] = read.mock.calls[0];
		expect(tenant).toBe("db-1");
		expect(window.start.toISOString()).toBe("2026-12-01T00:00:00.000Z");
	});

	it("refuses a caller with no tenant before reading anything", async () => {
		resolveTenant.mockResolvedValue(["Unauthorized", null]);
		const res = await POST(request("{}"));
		expect(res.status).toBe(401);
		expect(read).not.toHaveBeenCalled();
	});

	it("refuses a caller with no database config in this project", async () => {
		resolveTenant.mockResolvedValue(["No database config", null]);
		const res = await POST(request("{}"));
		expect(res.status).toBe(403);
		expect(read).not.toHaveBeenCalled();
	});

	it("answers 400 for a window that ends before it starts", async () => {
		const res = await POST(request(JSON.stringify({ timeLimit: { start: "2026-12-02T00:00:00Z", end: "2026-12-01T00:00:00Z" } })));
		expect(res.status).toBe(400);
		expect(read).not.toHaveBeenCalled();
	});

	it("reads a malformed body as the default window rather than failing", async () => {
		const res = await POST(request("{not json"));
		expect(res.status).toBe(200);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("answers 500 without the error's text when the read fails", async () => {
		read.mockRejectedValue(new Error("secret detail"));
		const res = await POST(request("{}"));
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("secret detail");
	});
});
