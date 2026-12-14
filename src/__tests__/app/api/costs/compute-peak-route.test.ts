/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: jest.fn((_a: unknown, h: unknown) => h) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/compute-cost/read", () => ({ readPeak: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorReadDataCollector: jest.fn() }));

import { withRouteAccess } from "@/lib/access/route-access";
import { POST } from "@/app/api/costs/compute/peak/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readPeak } from "@/lib/platform/compute-cost/read";

const tenant = resolveCollectorTenant as jest.Mock;
const read = readPeak as jest.Mock;
const post = (body: string) => new Request("http://localhost/api/costs/compute/peak", { method: "POST", body });

beforeEach(() => {
	tenant.mockReset();
	tenant.mockResolvedValue([null, "db-1"]);
	read.mockReset();
	read.mockResolvedValue({ peaks: [], suspects: [], typicalBytes: null, noTraces: true });
});

describe("POST /api/costs/compute/peak", () => {
	it("is a read with a neutral key on the current database config", () => {
		expect(withRouteAccess).toHaveBeenCalledWith("costs.read", expect.any(Function), { requireDbConfig: true });
	});

	it("reads the named pods in the caller's own tenant, whatever the body names", async () => {
		const res = await POST(post(JSON.stringify({ pods: ["api-1"], tenantId: "db-other", timeLimit: { start: "2026-11-01T00:00:00Z", end: "2026-11-02T00:00:00Z" } })));
		expect(res.status).toBe(200);
		const [t, window, pods] = read.mock.calls[0];
		expect(t).toBe("db-1");
		expect(window.start.toISOString()).toBe("2026-11-01T00:00:00.000Z");
		expect(pods).toEqual(["api-1"]);
	});

	it("answers 400 for malformed JSON, bad pod names and a backwards window, before resolving the tenant", async () => {
		expect((await POST(post("{nope"))).status).toBe(400);
		expect((await POST(post(JSON.stringify({ pods: ["Not A Pod"] })))).status).toBe(400);
		expect((await POST(post(JSON.stringify({ pods: ["api-1"], timeLimit: { start: "2026-11-02T00:00:00Z", end: "2026-11-01T00:00:00Z" } })))).status).toBe(400);
		expect(tenant).not.toHaveBeenCalled();
		expect(read).not.toHaveBeenCalled();
	});

	it("refuses a caller with no tenant", async () => {
		tenant.mockResolvedValue(["Unauthorized", null]);
		expect((await POST(post(JSON.stringify({ pods: ["api-1"] })))).status).toBe(401);
		expect(read).not.toHaveBeenCalled();
	});
});
