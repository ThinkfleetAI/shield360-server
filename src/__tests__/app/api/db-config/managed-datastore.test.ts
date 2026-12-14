/**
 * @jest-environment node
 *
 * The data-store routes in the cloud: refused for a customer, open to a
 * platform administrator, untouched for an installed deployment.
 */
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/current", () => ({
	requireCurrentOrganisationPermission: jest.fn(async () => null),
	withCurrentOrganisationPermission: (_p: string, handler: unknown) => handler,
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: jest.fn(),
	getDBConfigByUser: jest.fn(),
	upsertDBConfig: jest.fn(async () => ({ id: "db-1" })),
	deleteDBConfig: jest.fn(async () => ({ deleted: true })),
}));
jest.mock("@/lib/project-environment", () => ({ createProjectEnvironment: jest.fn(async () => undefined) }));
jest.mock("@/lib/edition", () => ({ isCloudEdition: jest.fn(() => false) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: jest.fn(async () => null) } } }));

import { POST } from "@/app/api/db-config/route";
import { DELETE } from "@/app/api/db-config/[id]/route";
import { deleteDBConfig, upsertDBConfig } from "@/lib/db-config";
import { requireCurrentOrganisationPermission } from "@/lib/rbac/current";
import { isCloudEdition } from "@/lib/edition";
import { getCurrentUser } from "@/lib/session";

const cloud = isCloudEdition as jest.Mock;
const user = getCurrentUser as jest.Mock;

const post = (body: unknown) =>
	({
		headers: { get: () => null },
		json: async () => body,
	}) as unknown as Request;
const config = { name: "Own ClickHouse", environment: "production", host: "ch.acme.test", port: "8123" };

beforeEach(() => {
	jest.clearAllMocks();
	cloud.mockReturnValue(false);
	delete process.env.SHIELD360_PLATFORM_ADMINS;
	delete process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS;
});

describe("data-store routes outside the cloud", () => {
	it("save and delete as before", async () => {
		expect((await POST(post(config))).status).toBe(200);
		expect(upsertDBConfig).toHaveBeenCalled();
		expect((await DELETE({} as Request, { params: Promise.resolve({ id: "db-1" }) })).status).toBe(200);
		expect(deleteDBConfig).toHaveBeenCalledWith("db-1");
		expect(user).not.toHaveBeenCalled();
	});
});

describe("data-store routes in the cloud", () => {
	beforeEach(() => cloud.mockReturnValue(true));

	it("refuse a customer's save with 403 before any permission check", async () => {
		user.mockResolvedValue({ email: "someone@acme.test" });
		const response = await POST(post(config));
		expect(response.status).toBe(403);
		expect(upsertDBConfig).not.toHaveBeenCalled();
		expect(requireCurrentOrganisationPermission).not.toHaveBeenCalled();
	});

	it("refuse a customer's delete with 403", async () => {
		user.mockResolvedValue({ email: "someone@acme.test" });
		const response = await DELETE({} as Request, { params: Promise.resolve({ id: "db-1" }) });
		expect(response.status).toBe(403);
		expect(deleteDBConfig).not.toHaveBeenCalled();
	});

	it("refuse an API-key caller too: a customer's key does not repoint the platform's store", async () => {
		user.mockResolvedValue(null);
		const request = { headers: { get: (name: string) => (name.toLowerCase().includes("database") ? "db-1" : null) }, json: async () => config } as unknown as Request;
		expect((await POST(request)).status).toBe(403);
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});

	it("let a platform administrator save (on a Shield360 server) and delete", async () => {
		process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.ai";
		process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u2";
		process.env.INIT_DB_HOST = "clickhouse";
		process.env.INIT_DB_PORT = "8123";
		process.env.INIT_DB_PASSWORD = "configured";
		user.mockResolvedValue({ id: "u2", email: "ops@shield360.ai" });
		try {
			expect((await POST(post({ ...config, host: "clickhouse" }))).status).toBe(200);
		} finally {
			delete process.env.INIT_DB_HOST;
			delete process.env.INIT_DB_PORT;
			delete process.env.INIT_DB_PASSWORD;
		}
		expect(upsertDBConfig).toHaveBeenCalled();
		expect((await DELETE({} as Request, { params: Promise.resolve({ id: "db-1" }) })).status).toBe(200);
		expect(deleteDBConfig).toHaveBeenCalled();
	});
});
