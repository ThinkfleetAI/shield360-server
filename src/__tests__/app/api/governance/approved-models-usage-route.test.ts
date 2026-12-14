/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));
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
jest.mock("@/lib/platform/governance/approved-models", () => ({
	getApprovedModelsPolicy: jest.fn(),
	unapprovedUse: jest.fn(),
}));

import { withRouteAccess } from "@/lib/access/route-access";
import { POST } from "@/app/api/governance/approved-models/usage/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getApprovedModelsPolicy, unapprovedUse } from "@/lib/platform/governance/approved-models";

const resolveTenant = resolveCollectorTenant as jest.Mock;
const getPolicy = getApprovedModelsPolicy as jest.Mock;
const use = unapprovedUse as jest.Mock;

const request = (body: unknown) =>
	new Request("http://localhost/api/governance/approved-models/usage", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
	getPolicy.mockReset();
	use.mockReset();
	resolveTenant.mockReset();
});

describe("POST /api/governance/approved-models/usage", () => {
	it("needs the fleet view and a database for the project", () => {
		expect(withRouteAccess).toHaveBeenCalledWith("collector.read", expect.any(Function), { requireDbConfig: true });
	});

	it("checks the caller's own tenant against that tenant's own policy", async () => {
		resolveTenant.mockResolvedValue([null, "db-1"]);
		const policy = { enabled: true, providers: ["openai"], models: [] };
		getPolicy.mockResolvedValue(policy);
		use.mockResolvedValue({ enabled: true, items: [], summary: { items: 0, people: 0, machines: 0 } });
		const res = await POST(request({ timeLimit: { start: "2026-09-20T00:00:00Z", end: "2026-09-27T00:00:00Z" } }));
		expect(res.status).toBe(200);
		expect(getPolicy).toHaveBeenCalledWith("db-1");
		expect(use).toHaveBeenCalledWith("db-1", { start: new Date("2026-09-20T00:00:00Z"), end: new Date("2026-09-27T00:00:00Z") }, policy);
	});

	it("refuses a caller with no database, reading nothing", async () => {
		resolveTenant.mockResolvedValue(["No database config present!", null]);
		expect((await POST(request({}))).status).toBe(403);
		expect(getPolicy).not.toHaveBeenCalled();
		expect(use).not.toHaveBeenCalled();
	});

	it("refuses a backwards time range", async () => {
		resolveTenant.mockResolvedValue([null, "db-1"]);
		const res = await POST(request({ timeLimit: { start: "2026-09-27T00:00:00Z", end: "2026-09-20T00:00:00Z" } }));
		expect(res.status).toBe(400);
		expect(use).not.toHaveBeenCalled();
	});
});
