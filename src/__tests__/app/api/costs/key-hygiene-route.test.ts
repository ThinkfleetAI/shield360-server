/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: jest.fn((_event: unknown, handler: unknown) => handler),
	reportScope: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({
	resolveCollectorTenant: jest.fn(),
}));
jest.mock("@/lib/platform/spend/key-hygiene", () => ({
	keyHygiene: jest.fn(),
}));

import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { POST } from "@/app/api/costs/keys/hygiene/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { keyHygiene } from "@/lib/platform/spend/key-hygiene";

const resolveTenant = resolveCollectorTenant as jest.Mock;
const hygiene = keyHygiene as jest.Mock;

function request(body = "{}"): Request {
	return new Request("http://localhost/api/costs/keys/hygiene", { method: "POST", body });
}

beforeEach(() => {
	hygiene.mockReset();
	resolveTenant.mockReset();
});

describe("POST /api/costs/keys/hygiene", () => {
	it("is wrapped in route access and an access log, with a neutral access key", () => {
		expect(withRouteAccess).toHaveBeenCalledWith("metrics.read", expect.any(Function), { requireDbConfig: true });
		expect(withAccessLog).toHaveBeenCalledWith("costs.api-keys.hygiene.read", expect.any(Function), expect.any(Function));
	});

	it("reads the caller's own tenant", async () => {
		resolveTenant.mockResolvedValue([null, "db-1"]);
		hygiene.mockResolvedValue({ connected: true, items: [] });
		const res = await POST(request());
		expect(res.status).toBe(200);
		expect(hygiene).toHaveBeenCalledWith("db-1");
		expect(await res.json()).toEqual({ data: { connected: true, items: [] } });
	});

	it("refuses a caller with no database for the project, and reads nothing", async () => {
		resolveTenant.mockResolvedValue(["No database config present!", null]);
		const res = await POST(request());
		expect(res.status).toBe(403);
		expect(hygiene).not.toHaveBeenCalled();
	});

	it("refuses an unauthenticated caller", async () => {
		resolveTenant.mockResolvedValue(["Unauthorized", null]);
		expect((await POST(request())).status).toBe(401);
	});

	it("tolerates a malformed body: nothing in it is read", async () => {
		resolveTenant.mockResolvedValue([null, "db-1"]);
		hygiene.mockResolvedValue({ connected: false, items: [] });
		expect((await POST(request("{not json"))).status).toBe(200);
	});

	it("reads a deployment without the tables yet as empty, not broken", async () => {
		resolveTenant.mockResolvedValue([null, "db-1"]);
		hygiene.mockRejectedValue(new Error("UNKNOWN_TABLE shield360_vendor_keys"));
		const res = await POST(request());
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: [], unavailable: true });
	});
});
