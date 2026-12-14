/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		computeClusterRate: { findMany: jest.fn(), deleteMany: jest.fn(), upsert: jest.fn() },
	},
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: jest.fn(),
	allowsOrganisationWide: jest.fn((grants: { permissions: string[] }, key: string) => grants.permissions.includes(key)),
}));

import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { computeCaller, saveComputeRate } from "@/lib/platform/compute-cost/rates";

const principal = currentPrincipal as jest.Mock;
const tenant = resolveCollectorTenant as jest.Mock;
const config = prisma.databaseConfig.findUnique as jest.Mock;
const rates = prisma.computeClusterRate as unknown as Record<string, jest.Mock>;

const req = () => new Request("http://localhost/api/costs/compute/rates");

beforeEach(() => {
	principal.mockResolvedValue({ organisationId: "org-1", userId: "u-1", permissions: ["costs.read"] });
	tenant.mockResolvedValue([null, "db-1"]);
	config.mockResolvedValue({ project: { organisationId: "org-1" } });
	Object.values(rates).forEach((fn) => fn.mockReset());
});

describe("compute rates caller", () => {
	it("is the caller's current config, and may manage only with costs.manage on the project", async () => {
		await expect(computeCaller(req())).resolves.toEqual({ organisationId: "org-1", databaseConfigId: "db-1", userId: "u-1", canManage: false });
		principal.mockResolvedValue({ organisationId: "org-1", userId: "u-1", permissions: ["costs.manage"] });
		await expect(computeCaller(req())).resolves.toMatchObject({ canManage: true });
	});

	it("refuses a config that belongs to another organisation", async () => {
		config.mockResolvedValue({ project: { organisationId: "org-2" } });
		await expect(computeCaller(req())).rejects.toMatchObject({ status: 403 });
	});

	it("refuses with no session, no organisation, or no tenant", async () => {
		principal.mockResolvedValueOnce(null);
		await expect(computeCaller(req())).rejects.toMatchObject({ status: 401 });
		principal.mockResolvedValueOnce({ organisationId: null, userId: "u-1", permissions: [] });
		await expect(computeCaller(req())).rejects.toMatchObject({ status: 403 });
		tenant.mockResolvedValueOnce(["Unauthorized", null]);
		await expect(computeCaller(req())).rejects.toMatchObject({ status: 401 });
	});

	it("removes a row with nothing set, and writes only within the given config", async () => {
		await expect(saveComputeRate("db-1", { cluster: "prod", cpuCoreHour: null, memGiBHour: null, billProject: null }, "u-1")).resolves.toBeNull();
		expect(rates.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "db-1", cluster: "prod" } });
		await saveComputeRate("db-1", { cluster: "prod", cpuCoreHour: 0.04, memGiBHour: 0.005, billProject: null }, "u-1");
		expect(rates.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId_cluster: { databaseConfigId: "db-1", cluster: "prod" } } }));
	});
});
