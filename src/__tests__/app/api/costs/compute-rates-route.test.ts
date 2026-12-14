/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/platform/compute-cost/rates", () => {
	class ComputeRouteError extends Error {
		constructor(
			message: string,
			readonly status: number
		) {
			super(message);
		}
	}
	return { ComputeRouteError, computeCaller: jest.fn(), getComputeRates: jest.fn(), saveComputeRate: jest.fn() };
});
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { GET, PUT } from "@/app/api/costs/compute/rates/route";
import * as m from "@/constants/messages/en";
import { ComputeRouteError, computeCaller, getComputeRates, saveComputeRate } from "@/lib/platform/compute-cost/rates";

const caller = computeCaller as jest.Mock;
const list = getComputeRates as jest.Mock;
const save = saveComputeRate as jest.Mock;
const audit = recordAuditEvent as jest.Mock;

const put = (body: string) => new Request("http://localhost/api/costs/compute/rates", { method: "PUT", body });

beforeEach(() => {
	caller.mockReset();
	caller.mockResolvedValue({ organisationId: "org-1", databaseConfigId: "db-1", userId: "u-1", canManage: true });
	list.mockReset();
	list.mockResolvedValue([{ cluster: "prod", cpuCoreHour: 0.04, memGiBHour: 0.005, billProject: null }]);
	save.mockReset();
	save.mockImplementation(async (_db: string, value: unknown) => value);
	audit.mockClear();
});

describe("/api/costs/compute/rates", () => {
	it("reads with costs.read and changes with costs.manage, both on the current database config", () => {
		expect(withRouteAccess).toHaveBeenCalledWith("costs.read", expect.any(Function), { requireDbConfig: true });
		expect(withRouteAccess).toHaveBeenCalledWith("costs.manage", expect.any(Function), { requireDbConfig: true });
	});

	it("lists the caller's own project's rates and whether they may change them", async () => {
		const res = await GET(new Request("http://localhost/api/costs/compute/rates"));
		expect(await res.json()).toEqual({ data: { rates: [{ cluster: "prod", cpuCoreHour: 0.04, memGiBHour: 0.005, billProject: null }], canManage: true } });
		expect(list).toHaveBeenCalledWith("db-1");
	});

	it("saves to the caller's own project whatever the body names, and audits the change", async () => {
		const res = await PUT(put(JSON.stringify({ cluster: "prod", cpuCoreHour: 0.04, memGiBHour: 0.005, databaseConfigId: "db-other" })));
		expect(res.status).toBe(200);
		expect(save).toHaveBeenCalledWith("db-1", { cluster: "prod", cpuCoreHour: 0.04, memGiBHour: 0.005, billProject: null }, "u-1");
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "costs.compute.rate.update", targetId: "db-1" }));
	});

	it("audits a clear as a clear", async () => {
		save.mockResolvedValue(null);
		await PUT(put(JSON.stringify({ cluster: "prod" })));
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "costs.compute.rate.clear" }));
	});

	it("answers 400 for malformed JSON and for an invalid rate, before resolving the caller", async () => {
		expect((await PUT(put("{nope"))).status).toBe(400);
		const bad = await PUT(put(JSON.stringify({ cluster: "prod", cpuCoreHour: 1000, memGiBHour: 1 })));
		expect(bad.status).toBe(400);
		expect((await bad.json()).err).toBe(m.COMPUTE_COSTS_RATE_INVALID("cpuCoreHour"));
		expect(caller).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});

	it("refuses someone without costs.manage on this project, and passes a caller refusal through", async () => {
		caller.mockResolvedValue({ organisationId: "org-1", databaseConfigId: "db-1", userId: "u-1", canManage: false });
		expect((await PUT(put(JSON.stringify({ cluster: "prod" })))).status).toBe(403);
		caller.mockRejectedValue(new ComputeRouteError("no", 401));
		expect((await GET(new Request("http://localhost/api/costs/compute/rates"))).status).toBe(401);
		expect(save).not.toHaveBeenCalled();
	});
});
