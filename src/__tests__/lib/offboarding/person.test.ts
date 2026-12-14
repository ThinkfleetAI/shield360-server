/**
 * @jest-environment node
 */
// SHIELD: background telemetry query results are purged with the organisation
// and on erasure; what that does is tested in telemetry/query-jobs.test.ts.
const mockPurgeQueryJobResults = jest.fn(async (..._args: unknown[]) => 2);
jest.mock("@/lib/platform/telemetry/query-jobs/run", () => ({
	purgeQueryJobResults: (...a: unknown[]) => mockPurgeQueryJobResults(...a),
}));
jest.mock("server-only", () => ({}));

const mockLegalHold = { findMany: jest.fn() };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { legalHold: mockLegalHold };
	},
}));
const mockDatabases = jest.fn();
jest.mock("@/lib/offboarding/databases", () => ({ organisationDatabases: (...a: unknown[]) => mockDatabases(...a) }));
const mockRows = jest.fn();
const mockCommand = jest.fn();
jest.mock("@/lib/offboarding/clickhouse", () => ({
	chRows: (...a: unknown[]) => mockRows(...a),
	chCommand: (...a: unknown[]) => mockCommand(...a),
}));
const mockEraseRecords = jest.fn();
jest.mock("@/lib/offboarding/person-records", () => ({ erasePersonRecords: (...a: unknown[]) => mockEraseRecords(...a) }));

// SHIELD: activity provenance integrity — erased provenance records leave tombstones.
const mockTombstone = jest.fn();
jest.mock("@/lib/platform/provenance/erasure", () => ({ tombstoneErasedProvenance: (...a: unknown[]) => mockTombstone(...a) }));

import { erasePerson, isValidPersonName, personPredicate, quoted } from "@/lib/offboarding/person";

const target = { host: "clickhouse", port: "8123", database: "shield360_t_a", username: "t_a" };
const OWN_DB = { key: "a", database: "shield360_t_a", target, configIds: ["cfgA"], projectIds: ["a"], exclusive: true, disposal: "drop", reason: "" };
const SHARED_DB = { ...OWN_DB, key: "s", database: "shared", exclusive: false, disposal: "rows" };

/** system.tables, then system.columns, then whatever the test queues. */
function tables(list: { name: string; columns: string[] }[]) {
	mockRows.mockImplementation(async (_t: unknown, sql: string) => {
		if (sql.includes("system.tables")) return list.map((t) => ({ name: t.name, engine: "MergeTree" }));
		if (sql.includes("system.columns")) return list.flatMap((t) => t.columns.map((c) => ({ table: t.name, name: c })));
		if (sql.includes("shield360_directory_user_map")) return [{ upn: "Ana@Acme.test", email: "ana@acme.test" }];
		if (sql.startsWith("SELECT count()")) return [{ rows: "3" }];
		return [];
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	mockLegalHold.findMany.mockResolvedValue([]);
	mockCommand.mockResolvedValue(undefined);
	mockEraseRecords.mockResolvedValue({ collectionOverride: { action: "deleted", rows: 1 }, subscriptionSeats: 0, collectorDevices: 0 });
});

describe("isValidPersonName", () => {
	it("accepts user names and emails, and refuses control characters", () => {
		expect(isValidPersonName("ana")).toBe(true);
		expect(isValidPersonName("ana@acme.test")).toBe(true);
		expect(isValidPersonName("DOMAIN\\ana")).toBe(true);
		expect(isValidPersonName("o'brien")).toBe(true);
		expect(isValidPersonName("ana\u0000")).toBe(false);
		expect(isValidPersonName("")).toBe(false);
		expect(isValidPersonName(42)).toBe(false);
	});
});

describe("personPredicate", () => {
	const who = { names: ["'ana'"], emails: [] };
	it("narrows tenant-column tables to the organization's own configs", () => {
		const plan = personPredicate(OWN_DB as never, { name: "shield360_collector_usage", columns: [], hasTenantColumn: true }, who);
		expect(plan).toEqual(expect.objectContaining({ where: "database_config_id IN ('cfgA') AND (lower(user_name) IN ('ana'))" }));
	});

	it("escapes whatever a name contains", () => {
		const plan = personPredicate(OWN_DB as never, { name: "shield360_collector_usage", columns: [], hasTenantColumn: true }, quoted({ names: ["x' or 1=1 --"], emails: [] }));
		expect(plan).toEqual(expect.objectContaining({ where: "database_config_id IN ('cfgA') AND (lower(user_name) IN ('x\\' or 1=1 --'))" }));
	});

	it("never reads a table without a tenant column in a database another organization shares", () => {
		expect(personPredicate(SHARED_DB as never, { name: "otel_traces", columns: [], hasTenantColumn: false }, who)).toEqual({ skipped: "shared-database" });
	});

	it("skips tables that hold nothing about a person, and says so for unknown ones", () => {
		expect(personPredicate(OWN_DB as never, { name: "shield360_vault", columns: [], hasTenantColumn: false }, who)).toEqual({ skipped: "not-person-data" });
		expect(personPredicate(OWN_DB as never, { name: "shield360_new", columns: [], hasTenantColumn: false }, who)).toEqual({ skipped: "unclassified" });
	});
});

describe("erasePerson", () => {
	it("refuses while an active legal hold names the person (by any identity)", async () => {
		mockDatabases.mockResolvedValue([OWN_DB]);
		tables([]);
		mockLegalHold.findMany.mockResolvedValue([
			{ id: "h1", name: "Matter", reference: "CASE-1", custodians: [{ type: "person", name: "ANA@acme.test" }] },
			{ id: "h2", name: "Other", reference: null, custodians: [{ type: "person", name: "bob" }] },
		]);
		const result = await erasePerson("org1", "ana");
		expect(result).toEqual({ status: "held", holds: [{ id: "h1", name: "Matter", reference: "CASE-1" }] });
		expect(mockCommand).not.toHaveBeenCalled();
		expect(mockLegalHold.findMany.mock.calls[0][0].where).toEqual({ organisationId: "org1", status: "active" });
	});

	it("deletes only in the organization's databases, counts first, and reports what it skipped", async () => {
		mockDatabases.mockResolvedValue([OWN_DB, SHARED_DB]);
		tables([
			{ name: "shield360_collector_usage", columns: ["database_config_id", "user_name"] },
			{ name: "otel_traces", columns: ["TraceId"] },
			{ name: "shield360_vault", columns: ["value"] },
			{ name: "shield360_new_table", columns: ["x"] },
		]);
		const result = await erasePerson("org1", "Ana");
		if (result.status !== "erased") throw new Error("expected erased");
		expect(result.identity).toEqual({ names: ["ana"], emails: ["ana@acme.test"] });
		// SHIELD: the organisation's background query results go too.
		expect(mockPurgeQueryJobResults).toHaveBeenCalledWith("org1");
		expect(result.deleted).toEqual({
			"postgres.telemetry_query_jobs.results": 2,
			"shield360_t_a.shield360_collector_usage": 3,
			"shield360_t_a.otel_traces": 3,
			"shared.shield360_collector_usage": 3,
		});
		expect(result.skipped).toMatchObject({
			"shared.otel_traces": "shared-database",
			"shield360_t_a.shield360_new_table": "unclassified",
		});
		const deletes = mockCommand.mock.calls.map(([, sql]) => sql as string);
		expect(deletes).toHaveLength(3);
		for (const sql of deletes) expect(sql).toMatch(/^DELETE FROM `/);
		// Every delete on a tenant-column table is narrowed to this organisation's configs.
		expect(deletes.filter((s) => s.includes("shield360_collector_usage")).every((s) => s.includes("database_config_id IN ('cfgA')"))).toBe(true);
		expect(deletes.some((s) => s.includes("shield360_vault"))).toBe(false);
	});

	// SHIELD: activity provenance integrity.
	it("tombstones provenance records before deleting them, and keeps them when tombstoning fails", async () => {
		mockDatabases.mockResolvedValue([OWN_DB]);
		tables([{ name: "shield360_activity_provenance", columns: ["database_config_id", "person"] }]);
		const order: string[] = [];
		mockTombstone.mockImplementation(async () => {
			order.push("tombstone");
			return { tombstones: 3, auditEventIds: ["a1"] };
		});
		mockCommand.mockImplementation(async () => {
			order.push("delete");
		});
		const result = await erasePerson("org1", "ana");
		if (result.status !== "erased") throw new Error("expected erased");
		expect(order).toEqual(["tombstone", "delete"]);
		const [organisationId, , where] = mockTombstone.mock.calls[0];
		expect(organisationId).toBe("org1");
		expect(where).toContain("database_config_id IN ('cfgA')");
		expect(mockCommand.mock.calls[0][1]).toContain(where);

		mockCommand.mockClear();
		mockTombstone.mockRejectedValue(new Error("tombstones not written"));
		const failed = await erasePerson("org1", "ana");
		if (failed.status !== "erased") throw new Error("expected erased");
		expect(failed.failed["shield360_t_a.shield360_activity_provenance"]).toContain("tombstones not written");
		expect(mockCommand).not.toHaveBeenCalled();
	});

	it("erases the person's PostgreSQL records too, passing the stop-collecting choice through", async () => {
		mockDatabases.mockResolvedValue([OWN_DB]);
		tables([]);
		const result = await erasePerson("org1", "Ana", { stopCollecting: true, userId: "admin1" });
		expect(mockEraseRecords).toHaveBeenCalledWith("org1", "Ana", { names: ["ana"], emails: ["ana@acme.test"] }, { stopCollecting: true, userId: "admin1" });
		expect(result).toEqual(expect.objectContaining({ status: "erased", records: expect.objectContaining({ collectionOverride: { action: "deleted", rows: 1 } }) }));
	});

	it("does not touch PostgreSQL records while a legal hold names the person", async () => {
		mockDatabases.mockResolvedValue([OWN_DB]);
		tables([]);
		mockLegalHold.findMany.mockResolvedValue([{ id: "h1", name: "Matter", reference: null, custodians: [{ type: "person", name: "ana" }] }]);
		await erasePerson("org1", "ana", { stopCollecting: true });
		expect(mockEraseRecords).not.toHaveBeenCalled();
	});

	it("reports a PostgreSQL failure like a failed table", async () => {
		mockDatabases.mockResolvedValue([OWN_DB]);
		tables([]);
		mockEraseRecords.mockRejectedValue(new Error("connection lost"));
		const result = await erasePerson("org1", "ana");
		expect(result).toEqual(expect.objectContaining({ status: "erased", records: null, failed: { postgres: "connection lost" } }));
	});

	it("falls back to a mutation where lightweight delete is not supported", async () => {
		mockDatabases.mockResolvedValue([OWN_DB]);
		tables([{ name: "shield360_collector_usage", columns: ["database_config_id", "user_name"] }]);
		mockCommand.mockRejectedValueOnce(new Error("not supported"));
		await erasePerson("org1", "ana");
		expect(mockCommand.mock.calls[1][1]).toMatch(/^ALTER TABLE `shield360_collector_usage` DELETE WHERE/);
		expect(mockCommand.mock.calls[1][2]).toEqual({ mutations_sync: "2" });
	});
});
