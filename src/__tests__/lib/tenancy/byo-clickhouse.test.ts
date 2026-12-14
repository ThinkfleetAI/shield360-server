/**
 * @jest-environment node
 *
 * SHIELD: four-pillar billing (OWNER 2026-11-18) — Shield360 Cloud keeps
 * telemetry only in Shield360-managed ClickHouse. A config on a customer's own
 * ClickHouse is refused in the cloud (create, or an edit that moves it there);
 * an environment already on one keeps working and is named for the notice;
 * self-hosted is untouched.
 */
const mockPrisma = {
	databaseConfig: { findUnique: jest.fn(), findMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: {
			findUnique: (...a: unknown[]) => mockPrisma.databaseConfig.findUnique(...a),
			findMany: (...a: unknown[]) => mockPrisma.databaseConfig.findMany(...a),
		},
	},
}));
jest.mock("@/lib/edition", () => ({ isCloudEdition: jest.fn(() => false) }));

import { isCloudEdition } from "@/lib/edition";
import { byoClickHouseRefused, byoConfigs, canClassifyHosts, isShield360ManagedHost, managedClickHouseOnly } from "@/lib/tenancy/byo-clickhouse";
import { BYO_CLICKHOUSE_REFUSED_CODE, byoClickHouseRefusedFor, byoEnvironmentsOf, refuseByoClickHouse } from "@/lib/tenancy/byo-clickhouse-server";
import getMessage from "@/constants/messages";

const cloud = isCloudEdition as jest.Mock;
const ENV_KEYS = ["INIT_DB_HOST", "INIT_DB_PORT", "INIT_DB_PASSWORD", "FREE_DB_HOST", "FREE_DB_PORT", "FREE_DB_PASSWORD"] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
	for (const key of ENV_KEYS) saved[key] = process.env[key];
});
afterAll(() => {
	for (const key of ENV_KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
});

beforeEach(() => {
	jest.clearAllMocks();
	cloud.mockReturnValue(false);
	for (const key of ENV_KEYS) delete process.env[key];
	process.env.INIT_DB_HOST = "clickhouse";
	process.env.INIT_DB_PORT = "8123";
	process.env.INIT_DB_PASSWORD = "configured";
	process.env.FREE_DB_HOST = "clickhouse-free";
	process.env.FREE_DB_PASSWORD = "configured";
	mockPrisma.databaseConfig.findUnique.mockResolvedValue(null);
	mockPrisma.databaseConfig.findMany.mockResolvedValue([]);
});

describe("classification", () => {
	it("recognises Shield360's paid and free servers, whatever the scheme, and nothing else", () => {
		expect(isShield360ManagedHost("clickhouse", "8123")).toBe(true);
		expect(isShield360ManagedHost("http://clickhouse", "8123")).toBe(true);
		expect(isShield360ManagedHost("clickhouse-free", "8123")).toBe(true);
		expect(isShield360ManagedHost("clickhouse", "9000")).toBe(false);
		expect(isShield360ManagedHost("ch.acme.test", "8123")).toBe(false);
	});

	it("is the cloud edition's rule only", () => {
		expect(managedClickHouseOnly()).toBe(false);
		cloud.mockReturnValue(true);
		expect(managedClickHouseOnly()).toBe(true);
		expect(managedClickHouseOnly({ SHIELD360_EDITION: "enterprise" })).toBe(false);
		expect(managedClickHouseOnly({ SHIELD360_EDITION: "cloud" })).toBe(true);
	});
});

describe("in Shield360 Cloud", () => {
	beforeEach(() => cloud.mockReturnValue(true));

	it("refuses creating a config on a customer's own ClickHouse, and allows one on a Shield360 server", () => {
		expect(byoClickHouseRefused({ host: "ch.acme.test", port: "8123" }, null)).toBe(true);
		expect(byoClickHouseRefused({ host: "https://abc.aws.clickhouse.cloud", port: "8443" }, null)).toBe(true);
		expect(byoClickHouseRefused({ host: "clickhouse", port: "8123" }, null)).toBe(false);
	});

	it("refuses an edit that moves a config onto a customer's ClickHouse", () => {
		expect(byoClickHouseRefused({ host: "ch.acme.test", port: "8123" }, { host: "clickhouse", port: "8123" })).toBe(true);
		expect(byoClickHouseRefused({ host: "ch.other.test", port: "8123" }, { host: "ch.acme.test", port: "8123" })).toBe(true);
	});

	it("keeps an existing environment on its own ClickHouse working: an edit that leaves it on the same server is allowed", () => {
		expect(byoClickHouseRefused({ host: "ch.acme.test", port: "8123" }, { host: "ch.acme.test", port: "8123" })).toBe(false);
		expect(byoClickHouseRefused({ host: "https://ch.acme.test", port: "8443" }, { host: "https://ch.acme.test", port: "8443" })).toBe(false);
	});

	it("fails closed when no Shield360 server is configured: nothing can be shown to be managed", () => {
		for (const key of ENV_KEYS) delete process.env[key];
		expect(canClassifyHosts()).toBe(false);
		expect(byoClickHouseRefused({ host: "clickhouse", port: "8123" }, null)).toBe(true);
		// ...but flags nothing for the notice, which would otherwise name every environment.
		expect(byoConfigs([{ host: "clickhouse", port: "8123" }])).toEqual([]);
	});

	it("the route refusal is a 403 with the owner's message and a code", async () => {
		const response = await refuseByoClickHouse({ host: "ch.acme.test", port: "8123" });
		expect(response?.status).toBe(403);
		expect(await response!.json()).toEqual({ err: getMessage().BYO_CLICKHOUSE_SAAS_REFUSED, code: BYO_CLICKHOUSE_REFUSED_CODE });
		expect(getMessage().BYO_CLICKHOUSE_SAAS_REFUSED).toBe(
			"Shield360 Cloud keeps your data in Shield360-managed ClickHouse; bring-your-own databases are available on self-hosted."
		);
		expect(await refuseByoClickHouse({ host: "clickhouse", port: "8123" })).toBeNull();
	});

	it("reads only the edited config's server, to let a grandfathered environment keep its server", async () => {
		mockPrisma.databaseConfig.findUnique.mockResolvedValue({ host: "ch.acme.test", port: "8123" });
		expect(await byoClickHouseRefusedFor({ host: "ch.acme.test", port: "8123", id: "db-own" })).toBe(false);
		expect(mockPrisma.databaseConfig.findUnique).toHaveBeenCalledWith({ where: { id: "db-own" }, select: { host: true, port: true } });
		expect(await byoClickHouseRefusedFor({ host: "ch.new.test", port: "8123", id: "db-own" })).toBe(true);
	});

	it("leaves a malformed endpoint to the save's own validation (400), not this refusal", async () => {
		expect(await byoClickHouseRefusedFor({ host: "", port: "8123" })).toBe(false);
	});

	it("names the project's environments still on their own ClickHouse, never their server", async () => {
		mockPrisma.databaseConfig.findMany.mockResolvedValue([
			{ id: "db-1", name: "Default DB", environment: "production", host: "clickhouse", port: "8123" },
			{ id: "db-2", name: "Acme CH", environment: "staging", host: "ch.acme.test", port: "8123" },
		]);
		expect(await byoEnvironmentsOf("proj-1")).toEqual([{ id: "db-2", name: "Acme CH", environment: "staging" }]);
		expect(mockPrisma.databaseConfig.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { projectId: "proj-1" } }));
	});
});

describe("self-hosted", () => {
	it("allows any ClickHouse, flags nothing and reads nothing", async () => {
		expect(byoClickHouseRefused({ host: "ch.acme.test", port: "8123" }, null)).toBe(false);
		expect(await refuseByoClickHouse({ host: "ch.acme.test", port: "8123", id: "db-1" })).toBeNull();
		expect(byoConfigs([{ host: "ch.acme.test", port: "8123" }])).toEqual([]);
		expect(await byoEnvironmentsOf("proj-1")).toEqual([]);
		expect(mockPrisma.databaseConfig.findUnique).not.toHaveBeenCalled();
		expect(mockPrisma.databaseConfig.findMany).not.toHaveBeenCalled();
	});
});
