// SHIELD: which collector paths connect as the tenant's SELECT-only login.
jest.mock("@/lib/db-config", () => ({
	getDBConfigByUser: jest.fn(),
	getDBConfigByIdForBackground: jest.fn(),
}));
jest.mock("@/lib/platform/clickhouse/clickhouse-client", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("@/lib/platform/openplait", () => ({ executeOpenPlaitRead: jest.fn() }));
jest.mock("@/lib/tenancy/read-credentials", () => ({ readerConfigFor: jest.fn() }));

import { getDBConfigByIdForBackground } from "@/lib/db-config";
import createClickhousePool from "@/lib/platform/clickhouse/clickhouse-client";
import { executeOpenPlaitRead } from "@/lib/platform/openplait";
import { readerConfigFor } from "@/lib/tenancy/read-credentials";
import {
	connectorDataCollector,
	connectorReadDataCollector,
	dataCollector,
	intelligenceDataCollector,
} from "@/lib/platform/common";

const tenantConfig = { id: "cfg1", username: "t_abc", password: "rw" };
const readConfig = { id: "cfg1", username: "t_abc_ro", password: "ro" };

const client = {
	query: jest.fn(async () => ({ json: async () => [] })),
	exec: jest.fn(async () => ({ query_id: "q" })),
	insert: jest.fn(async () => ({ query_id: "q" })),
	command: jest.fn(async () => ({ query_id: "q" })),
};
const pool = { acquire: jest.fn(async () => client), release: jest.fn() };

beforeEach(() => {
	jest.clearAllMocks();
	(getDBConfigByIdForBackground as jest.Mock).mockResolvedValue(tenantConfig);
	(readerConfigFor as jest.Mock).mockResolvedValue(readConfig);
	(createClickhousePool as jest.Mock).mockReturnValue(pool);
	(executeOpenPlaitRead as jest.Mock).mockResolvedValue([]);
});

it("runs OpenPlait reads on the read login", async () => {
	await dataCollector({ query: "SELECT 1" }, "query", "cfg1");
	expect(readerConfigFor).toHaveBeenCalledWith(tenantConfig);
	expect((executeOpenPlaitRead as jest.Mock).mock.calls[0][0].dbConfig).toBe(readConfig);
});

it("runs trace and dashboard reads on the direct client on the read login", async () => {
	await connectorReadDataCollector({ query: "SELECT 1" }, "query", "cfg1");
	expect(createClickhousePool).toHaveBeenCalledWith(readConfig);
});

it("keeps the tenant login for writes, DDL and the intelligence layer", async () => {
	await dataCollector({ query: "CREATE TABLE x (a UInt8) ENGINE = Memory" }, "exec", "cfg1");
	await connectorDataCollector({ table: "t", values: [{ a: 1 }] }, "insert", "cfg1");
	await connectorDataCollector({ query: "SELECT 1" }, "query", "cfg1");
	await intelligenceDataCollector({ query: "ALTER TABLE t DELETE WHERE 1" }, "command", "cfg1");
	expect(readerConfigFor).not.toHaveBeenCalled();
	for (const [config] of (createClickhousePool as jest.Mock).mock.calls) expect(config).toBe(tenantConfig);
});
