/**
 * @jest-environment node
 */
// jest.mock is hoisted above the imports, and the factory runs when the module
// under test first requires these — before any `const` on this file has been
// initialised. So the fakes are made inside the factories and fetched back.
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findUnique: jest.fn() } },
}));
jest.mock("@/lib/edition", () => ({ isCloudEdition: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { refusesPlatformConfigLink } from "@/lib/tenancy/platform-config";

const findUnique = (jest.requireMock("@/lib/prisma") as { default: { databaseConfig: { findUnique: jest.Mock } } })
	.default.databaseConfig.findUnique;
const isCloudEdition = (jest.requireMock("@/lib/edition") as { isCloudEdition: jest.Mock }).isCloudEdition;

const PLATFORM = { host: "clickhouse", database: "shield360", createdByUserId: "seed-user" };
const TENANT = { host: "clickhouse", database: "shield360_t_abc", createdByUserId: "customer" };

beforeEach(() => {
	jest.clearAllMocks();
	process.env.INIT_DB_HOST = "clickhouse";
	process.env.INIT_DB_DATABASE = "shield360";
	isCloudEdition.mockReturnValue(true);
});

describe("keeping customers off the platform's own database", () => {
	it("refuses to link a customer to the platform config in the cloud", async () => {
		findUnique.mockResolvedValue(PLATFORM);
		expect(await refusesPlatformConfigLink("cfg-platform", "customer")).toBe(true);
	});

	it("lets the platform config's own creator keep it", async () => {
		findUnique.mockResolvedValue(PLATFORM);
		expect(await refusesPlatformConfigLink("cfg-platform", "seed-user")).toBe(false);
	});

	it("never refuses a tenant's own database", async () => {
		findUnique.mockResolvedValue(TENANT);
		expect(await refusesPlatformConfigLink("cfg-tenant", "customer")).toBe(false);
	});

	it("does nothing self-hosted, where there is one tenant", async () => {
		isCloudEdition.mockReturnValue(false);
		findUnique.mockResolvedValue(PLATFORM);
		expect(await refusesPlatformConfigLink("cfg-platform", "customer")).toBe(false);
		expect(findUnique).not.toHaveBeenCalled();
	});

	it("does nothing when no platform database is configured", async () => {
		delete process.env.INIT_DB_HOST;
		findUnique.mockResolvedValue(PLATFORM);
		expect(await refusesPlatformConfigLink("cfg-platform", "customer")).toBe(false);
	});

	it("treats a config it cannot find as nothing to refuse", async () => {
		findUnique.mockResolvedValue(null);
		expect(await refusesPlatformConfigLink("missing", "customer")).toBe(false);
	});
});
