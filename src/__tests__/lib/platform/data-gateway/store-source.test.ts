/**
 * SHIELD: agent data gateway — tenant isolation in the store (every read and
 * write names the caller's own database config; another tenant's agent,
 * table or authorization is "not found"), safe defaults for new
 * authorizations, and the source reads: schema names bound as parameters,
 * every statement read-only, nothing read unless asked.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		dataDictionaryTable: { findMany: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), count: jest.fn(), upsert: jest.fn(), update: jest.fn(), delete: jest.fn() },
		dataAuthorization: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
		dataAccessRecord: { create: jest.fn(), findMany: jest.fn() },
		agentIdentity: { findFirst: jest.fn() },
	},
}));
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn() }));

import prisma from "@/lib/prisma";
import { connectorReadDataCollector } from "@/lib/platform/common";
import { DataGatewayError, deleteAuthorization, deleteDictionaryTable, hasDataAccess, importTables, saveAuthorization, saveDictionaryTable } from "@/lib/platform/data-gateway/store";
import { describeSourceTables, listSourceTables, runPlannedQuery } from "@/lib/platform/data-gateway/source";

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const read = connectorReadDataCollector as unknown as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
	db.dataDictionaryTable.findMany.mockResolvedValue([
		{ id: "t1", tableName: "customers", description: "", owner: "", updatedAt: new Date(), columns: [{ name: "region", type: "String", dataClass: "customer", confirmed: true }] },
	]);
	db.dataAuthorization.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "a1", ...data, updatedAt: new Date(), agent: { name: "bot" } }));
});

describe("tenant isolation", () => {
	it("refuses an authorization for another tenant's agent", async () => {
		db.agentIdentity.findFirst.mockResolvedValue(null);
		await expect(saveAuthorization("cfg_a", "u", { name: "x", agentId: "agent_of_b", purposes: ["p"] })).rejects.toThrow(DataGatewayError);
		expect(db.agentIdentity.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "agent_of_b", databaseConfigId: "cfg_a" } }));
		expect(db.dataAuthorization.create).not.toHaveBeenCalled();
	});

	it("finds nothing to update, delete or save outside the caller's tenant", async () => {
		db.dataAuthorization.findFirst.mockResolvedValue(null);
		db.dataDictionaryTable.findFirst.mockResolvedValue(null);
		expect(await deleteAuthorization("cfg_a", "auth_of_b")).toBeNull();
		expect(await deleteDictionaryTable("cfg_a", "table_of_b")).toBeNull();
		await expect(saveDictionaryTable("cfg_a", "u", { id: "table_of_b", columns: [] })).rejects.toThrow("not in this environment's dictionary");
		for (const call of [...db.dataAuthorization.findFirst.mock.calls, ...db.dataDictionaryTable.findFirst.mock.calls]) {
			expect(call[0].where.databaseConfigId).toBe("cfg_a");
		}
		expect(db.dataAuthorization.delete).not.toHaveBeenCalled();
		expect(db.dataDictionaryTable.delete).not.toHaveBeenCalled();
	});

	it("gives an agent data tools only from its own tenant's enabled authorizations, and fails closed", async () => {
		db.dataAuthorization.count.mockResolvedValue(1);
		expect(await hasDataAccess("cfg_a", "agent_1")).toBe(true);
		expect(db.dataAuthorization.count).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_a", agentId: "agent_1", enabled: true } });
		db.dataAuthorization.count.mockRejectedValue(new Error("db down"));
		expect(await hasDataAccess("cfg_a", "agent_1")).toBe(false);
	});
});

describe("authorizations", () => {
	beforeEach(() => db.agentIdentity.findFirst.mockResolvedValue({ id: "agent_1" }));

	it("denies personal and financial data by default", async () => {
		const auth = await saveAuthorization("cfg_a", "u", { name: "x", agentId: "agent_1", purposes: ["support"], tables: ["customers"] });
		expect(auth.clearClasses).toEqual(["public", "internal"]);
		expect(auth.maskedClasses).toEqual([]);
		expect(db.dataAuthorization.create.mock.calls[0][0].data.databaseConfigId).toBe("cfg_a");
	});

	it.each([
		[{ clearClasses: ["secret"] }, "Secret data can never be released"],
		[{ maskedClasses: ["nope"] }, "Unknown data class"],
		[{ tables: ["invoices"] }, "Not in the dictionary"],
		[{ deniedFields: ["customers"] }, "table.column"],
		[{ maxRows: 1000 }, "Max rows"],
		[{ purposes: [] }, "purpose"],
		[{ rowFilter: { table: "customers", column: "nope", value: "x" } }, "row filter"],
	])("refuses %p", async (patch, message) => {
		await expect(saveAuthorization("cfg_a", "u", { name: "x", agentId: "agent_1", purposes: ["support"], ...patch })).rejects.toThrow(message);
	});
});

describe("dictionary import", () => {
	it("suggests classes, unconfirmed, and keeps what people set", async () => {
		db.dataDictionaryTable.count.mockResolvedValue(0);
		db.dataDictionaryTable.findUnique.mockResolvedValue({ columns: [{ name: "region", type: "String", dataClass: "internal", confirmed: true, description: "set by a person" }] });
		db.dataDictionaryTable.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ id: "t1", description: "", owner: "", updatedAt: new Date(), ...create }));
		const [table] = await importTables("cfg_a", "u", [{ tableName: "customers", columns: [{ name: "region", type: "String" }, { name: "email", type: "String" }, { name: "bad name", type: "String" }] }]);
		expect(table.columns).toEqual([
			expect.objectContaining({ name: "region", dataClass: "internal", confirmed: true, description: "set by a person" }),
			expect.objectContaining({ name: "email", dataClass: "pii", suggestedClass: "pii", confirmed: false }),
		]);
		expect(db.dataDictionaryTable.upsert.mock.calls[0][0].where).toEqual({ databaseConfigId_tableName: { databaseConfigId: "cfg_a", tableName: "customers" } });
	});
});

describe("the source", () => {
	it("binds table names when describing, and reads read-only", async () => {
		read.mockResolvedValue({ err: null, data: [{ table: "customers", name: "email", type: "String" }] });
		const described = await describeSourceTables("cfg_a", ["customers", "x'; DROP TABLE y; --", "shield360_vault"]);
		expect(described).toEqual([{ tableName: "customers", columns: [{ name: "email", type: "String" }] }]);
		const [params, kind, tenant] = read.mock.calls[0];
		expect(kind).toBe("query");
		expect(tenant).toBe("cfg_a");
		expect(params.query).toContain("{tables:Array(String)}");
		expect(params.query_params).toEqual({ tables: ["customers"] });
		expect(params.clickhouse_settings.readonly).toBe("1");
	});

	it("lists only importable tables", async () => {
		read.mockResolvedValue({ err: null, data: [{ name: "customers", engine: "MergeTree", rows: 40, columns: 11 }, { name: "vault_secrets", engine: "MergeTree", rows: 1, columns: 3 }] });
		expect(await listSourceTables("cfg_a")).toEqual([{ name: "customers", rows: 40, columns: 11 }]);
	});

	it("runs a planned query with its parameters, read-only, and surfaces a failed read as an error", async () => {
		read.mockResolvedValue({ err: null, data: [{ region: "EMEA" }] });
		expect(await runPlannedQuery("cfg_a", "SELECT `region` FROM `customers` LIMIT 5", { p0: "x" })).toEqual([{ region: "EMEA" }]);
		expect(read.mock.calls[0][0]).toEqual(expect.objectContaining({ query_params: { p0: "x" }, clickhouse_settings: expect.objectContaining({ readonly: "1", max_execution_time: 10 }) }));
		read.mockResolvedValue({ err: "boom", data: [] });
		await expect(runPlannedQuery("cfg_a", "SELECT 1", {})).rejects.toThrow("boom");
	});
});
