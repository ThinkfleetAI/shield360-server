/**
 * @jest-environment node
 *
 * SHIELD: four-pillar billing (OWNER 2026-11-18) — POST /api/db-config in
 * Shield360 Cloud refuses a config on a customer's own ClickHouse, even from a
 * platform administrator, and lets an existing one keep its server; self-hosted
 * saves any ClickHouse as before.
 */
const mockFindUnique = jest.fn();
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/current", () => ({
	requireCurrentOrganisationPermission: jest.fn(async () => null),
	withCurrentOrganisationPermission: (_p: string, handler: unknown) => handler,
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: jest.fn(),
	getDBConfigByUser: jest.fn(),
	upsertDBConfig: jest.fn(async () => ({ id: "db-1" })),
}));
jest.mock("@/lib/project-environment", () => ({ createProjectEnvironment: jest.fn(async () => undefined) }));
jest.mock("@/lib/edition", () => ({ isCloudEdition: jest.fn(() => false) }));
// The platform-admin gate is tested elsewhere; here the caller is past it.
jest.mock("@/lib/access/platform-admin", () => ({ refuseManagedDataStoreChange: jest.fn(async () => null) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: (...a: unknown[]) => mockFindUnique(...a) } } }));

import { POST } from "@/app/api/db-config/route";
import { upsertDBConfig } from "@/lib/db-config";
import { isCloudEdition } from "@/lib/edition";
import getMessage from "@/constants/messages";

const cloud = isCloudEdition as jest.Mock;
const post = (body: unknown) => ({ headers: { get: () => null }, json: async () => body }) as unknown as Request;
const own = { name: "Own ClickHouse", environment: "production", username: "default", host: "ch.acme.test", port: "8123", database: "shield360" };
const ORIGINAL_ENV = process.env;

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...ORIGINAL_ENV, INIT_DB_HOST: "clickhouse", INIT_DB_PORT: "8123", INIT_DB_PASSWORD: "configured" };
	cloud.mockReturnValue(false);
	mockFindUnique.mockResolvedValue(null);
});
afterAll(() => {
	process.env = ORIGINAL_ENV;
});

describe("Shield360 Cloud", () => {
	beforeEach(() => cloud.mockReturnValue(true));

	it("refuses creating a config on a customer's own ClickHouse with a clear 403", async () => {
		const response = await POST(post(own));
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ err: getMessage().BYO_CLICKHOUSE_SAAS_REFUSED, code: "byo_clickhouse_not_in_cloud" });
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});

	it("refuses an edit that points a config at a customer's own ClickHouse", async () => {
		mockFindUnique.mockResolvedValue({ host: "clickhouse", port: "8123" });
		const response = await POST(post({ ...own, id: "db-1" }));
		expect(response.status).toBe(403);
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});

	it("saves a config on a Shield360 server", async () => {
		expect((await POST(post({ ...own, host: "clickhouse" }))).status).toBe(200);
		expect(upsertDBConfig).toHaveBeenCalled();
	});

	it("keeps an existing environment on its own ClickHouse working: a password change on the same server saves", async () => {
		mockFindUnique.mockResolvedValue({ host: "ch.acme.test", port: "8123" });
		expect((await POST(post({ ...own, id: "db-own", password: "rotated" }))).status).toBe(200);
		expect(upsertDBConfig).toHaveBeenCalledWith(expect.objectContaining({ host: "ch.acme.test" }), "db-own");
	});
});

describe("self-hosted", () => {
	it("saves a config on any ClickHouse, as before", async () => {
		expect((await POST(post(own))).status).toBe(200);
		expect(upsertDBConfig).toHaveBeenCalled();
		expect(mockFindUnique).not.toHaveBeenCalled();
	});
});
