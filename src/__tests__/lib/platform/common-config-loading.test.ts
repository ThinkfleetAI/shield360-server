/**
 * @jest-environment node
 *
 * How the data-source config is loaded before a ClickHouse query runs, and
 * what happens when it cannot be.
 *
 * The Telemetry page crashed with "Cannot read properties of null (reading
 * 'username')": the loader found no config the caller could see, returned
 * null rather than an error, and null was handed to the connection pool.
 */
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdForBackground: jest.fn(),
	getDBConfigByIdInternal: jest.fn(),
	getDBConfigByUser: jest.fn(),
}));
jest.mock("@/lib/platform/clickhouse/clickhouse-client", () => ({
	__esModule: true,
	default: jest.fn(() => {
		throw new Error("the pool must never be built without a config");
	}),
}));
jest.mock("@/lib/platform/openplait", () => ({
	executeOpenPlaitRead: jest.fn(async () => [{ ok: 1 }]),
}));

import { connectorDataCollector, dataCollector } from "@/lib/platform/common";

const db = jest.requireMock("@/lib/db-config") as {
	getDBConfigByIdForBackground: jest.Mock;
	getDBConfigByIdInternal: jest.Mock;
	getDBConfigByUser: jest.Mock;
};

const CONFIG = { id: "cfg", host: "clickhouse", port: "8123", database: "shield360", username: "u", password: "p" };

beforeEach(() => jest.clearAllMocks());

describe("when the config cannot be seen by the caller", () => {
	it("answers with an error instead of handing null to the pool", async () => {
		db.getDBConfigByIdForBackground.mockResolvedValue(null);
		const result = await dataCollector({ query: "SELECT 1" }, "query", "cfg-platform");
		expect(result.data).toEqual([]);
		expect(String(result.err)).toMatch(/config/i);
	});

	it("does the same when the caller's current config is missing", async () => {
		db.getDBConfigByUser.mockResolvedValue(null);
		const result = await dataCollector({ query: "SELECT 1" }, "query");
		expect(result.data).toEqual([]);
		expect(result.err).toBeTruthy();
	});
});

describe("which loader is used", () => {
	it("loads as the caller, user- and project-scoped, and never with system credentials", async () => {
		db.getDBConfigByIdForBackground.mockResolvedValue(CONFIG);
		await connectorDataCollector({ query: "SELECT 1" }, "query", "cfg");
		expect(db.getDBConfigByIdForBackground).toHaveBeenCalledWith({ id: "cfg" });
		expect(db.getDBConfigByIdInternal).not.toHaveBeenCalled();
	});

	it("falls back to the caller's current config when no id is given", async () => {
		db.getDBConfigByUser.mockResolvedValue(CONFIG);
		await connectorDataCollector({ query: "SELECT 1" }, "query", undefined);
		expect(db.getDBConfigByIdInternal).not.toHaveBeenCalled();
		expect(db.getDBConfigByUser).toHaveBeenCalled();
	});
});
