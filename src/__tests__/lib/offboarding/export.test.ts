/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

const mockExport = { updateMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn() };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { dataExport: mockExport };
	},
}));
const mockDatabases = jest.fn();
jest.mock("@/lib/offboarding/databases", () => ({ organisationDatabases: (...a: unknown[]) => mockDatabases(...a) }));
const mockTables = jest.fn();
jest.mock("@/lib/offboarding/tables", () => ({
	...jest.requireActual("@/lib/offboarding/tables"),
	listShield360Tables: (...a: unknown[]) => mockTables(...a),
}));
const mockStream = jest.fn();
jest.mock("@/lib/offboarding/clickhouse", () => ({
	chStreamToFile: (...a: unknown[]) => mockStream(...a),
	chRows: jest.fn().mockResolvedValue([]),
}));
jest.mock("@/lib/offboarding/postgres-records", () => ({
	organisationRecordSets: () => [
		{
			name: "members",
			rows: async function* () {
				yield { id: "m1", user: { email: "a@acme.test" } };
			},
		},
	],
}));
const mockPersonSets = jest.fn();
jest.mock("@/lib/offboarding/person-records", () => ({ personRecordSets: (...a: unknown[]) => mockPersonSets(...a) }));

import { execFileSync } from "child_process";
import { createReadStream, createWriteStream, existsSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { pipeline } from "stream/promises";
import { expireExports, runExport } from "@/lib/offboarding/export";
import { ARCHIVE_MAGIC, createArchiveDecryptStream } from "@/lib/offboarding/archive-crypto";

const DIR = mkdtempSync(path.join(os.tmpdir(), "shield360-export-"));
const ID = "cexportrun123456789";
const target = { host: "h", port: "1", database: "d", username: "u" };

beforeAll(() => {
	process.env.EXPORT_STORAGE_DIR = DIR;
	process.env.EXPORT_ENCRYPTION_KEY = "export-test-key";
});

/** The archive as stored is encrypted; this is it decrypted, for tar to read. */
async function decrypted(file: string): Promise<string> {
	expect(readFileSync(file).subarray(0, ARCHIVE_MAGIC.length).equals(ARCHIVE_MAGIC)).toBe(true);
	const out = `${file}.plain.tar.gz`;
	await pipeline(createReadStream(file), createArchiveDecryptStream(), createWriteStream(out));
	return out;
}
beforeEach(() => {
	jest.clearAllMocks();
	mockExport.updateMany.mockResolvedValue({ count: 1 });
	mockExport.update.mockResolvedValue({});
	mockExport.findUnique.mockResolvedValue({ id: ID, organisationId: "org1", kind: "organisation", subject: null });
	mockStream.mockImplementation(async (_t: unknown, _sql: string, file: string) => {
		writeFileSync(file, '{"x":1}\n');
		return { rows: 1, bytes: 8 };
	});
});

describe("runExport", () => {
	it("builds a .tar.gz of every table without secret columns, and marks it ready for seven days", async () => {
		mockDatabases.mockResolvedValue([
			{ key: "own", database: "shield360_t_a", target, configIds: ["cfgA"], projectIds: ["a"], exclusive: true, disposal: "drop", reason: "" },
			{ key: "shared", database: "shared", target, configIds: ["cfgA"], projectIds: ["a"], exclusive: false, disposal: "rows", reason: "" },
			{ key: "sys", database: "system", target, configIds: ["cfgA"], projectIds: ["a"], exclusive: true, disposal: "skip", reason: "protected-database" },
		]);
		mockTables
			.mockResolvedValueOnce([
				{ name: "shield360_vault", columns: ["id", "key", "value"], hasTenantColumn: false },
				{ name: "otel_traces", columns: ["TraceId", "SpanAttributes"], hasTenantColumn: false },
			])
			.mockResolvedValueOnce([
				{ name: "shield360_collector_usage", columns: ["database_config_id", "user_name"], hasTenantColumn: true },
				{ name: "otel_traces", columns: ["TraceId"], hasTenantColumn: false },
			]);

		expect(await runExport(ID)).toBe("done");

		const queries = mockStream.mock.calls.map(([, sql]) => sql as string);
		expect(queries).toEqual([
			"SELECT `id`, `key` FROM `shield360_vault`",
			"SELECT `TraceId`, `SpanAttributes` FROM `otel_traces`",
			// A database another organisation shares: only this organisation's rows,
			// and nothing from a table without the tenant column.
			"SELECT `database_config_id`, `user_name` FROM `shield360_collector_usage` WHERE database_config_id IN ('cfgA')",
		]);

		const ready = mockExport.update.mock.calls.map(([args]) => args.data).find((d) => d.status === "ready");
		expect(ready.storageKey).toBe(`${ID}.tar.gz`);
		const days = (ready.expiresAt.getTime() - ready.completedAt.getTime()) / 86_400_000;
		expect(days).toBe(7);

		const archive = await decrypted(path.join(DIR, `${ID}.tar.gz`));
		const listing = execFileSync("tar", ["-tzf", archive]).toString().trim().split("\n");
		expect(listing).toEqual([
			"clickhouse/shield360_t_a/shield360_vault.ndjson",
			"clickhouse/shield360_t_a/otel_traces.ndjson",
			"clickhouse/shared/shield360_collector_usage.ndjson",
			"postgres/members.ndjson",
			"manifest.json",
		]);
		const manifest = JSON.parse(execFileSync("tar", ["-xzOf", archive, "manifest.json"]).toString());
		expect(manifest.excludedColumns).toEqual({ "shield360_t_a.shield360_vault": ["value"] });
		expect(manifest.skipped).toEqual([
			{ source: "sys", reason: "protected-database" },
			{ source: "shared.otel_traces", reason: "shared-database" },
		]);
		// The scratch space is gone once the archive is built.
		expect(existsSync(path.join(DIR, "work", ID))).toBe(false);
	});

	it("writes a person export's PostgreSQL records, including their collection override", async () => {
		mockExport.findUnique.mockResolvedValue({ id: ID, organisationId: "org1", kind: "person", subject: "Ana" });
		mockDatabases.mockResolvedValue([
			{ key: "own", database: "shield360_t_a", target, configIds: ["cfgA"], projectIds: ["a"], exclusive: true, disposal: "drop", reason: "" },
		]);
		mockTables.mockResolvedValue([]);
		mockPersonSets.mockReturnValue([
			{
				name: "collection_overrides",
				models: ["CollectionOverride"],
				rows: async function* () {
					yield { databaseConfigId: "cfgA", personKey: "ana", personName: "Ana", browsingLevel: "off" };
				},
			},
		]);

		expect(await runExport(ID)).toBe("done");

		expect(mockPersonSets).toHaveBeenCalledWith("org1", { names: ["ana"], emails: [] });
		const archive = await decrypted(path.join(DIR, `${ID}.tar.gz`));
		const listing = execFileSync("tar", ["-tzf", archive]).toString().trim().split("\n");
		// The organisation's records are not part of one person's export.
		expect(listing).toEqual(["postgres/collection_overrides.ndjson", "manifest.json"]);
		const rows = execFileSync("tar", ["-xzOf", archive, "postgres/collection_overrides.ndjson"]).toString().trim();
		expect(JSON.parse(rows)).toEqual({ databaseConfigId: "cfgA", personKey: "ana", personName: "Ana", browsingLevel: "off" });
	});

	it("does nothing when another worker holds the export", async () => {
		mockExport.updateMany.mockResolvedValue({ count: 0 });
		expect(await runExport(ID)).toBe("not-claimed");
		expect(mockDatabases).not.toHaveBeenCalled();
	});

	it("fails cleanly, telling the owner only why in general terms", async () => {
		mockDatabases.mockResolvedValue([{ key: "own", database: "d", target, configIds: ["c"], projectIds: [], exclusive: true, disposal: "truncate", reason: "" }]);
		mockTables.mockResolvedValue([{ name: "otel_traces", columns: ["TraceId"], hasTenantColumn: false }]);
		mockStream.mockRejectedValue(new Error("EXPORT_TOO_LARGE"));
		expect(await runExport(ID)).toBe("failed");
		const failed = mockExport.update.mock.calls.map(([args]) => args.data).find((d) => d.status === "failed");
		expect(failed.error).toBe("too-large");
	});
});

describe("expireExports", () => {
	it("removes archives past their expiry and keeps the record", async () => {
		const file = path.join(DIR, "cexpired1234567890.tar.gz");
		writeFileSync(file, "x");
		mockExport.findMany.mockResolvedValue([{ id: "cexpired1234567890", storageKey: "cexpired1234567890.tar.gz" }]);
		expect(await expireExports()).toBe(1);
		expect(existsSync(file)).toBe(false);
		expect(mockExport.update).toHaveBeenCalledWith({ where: { id: "cexpired1234567890" }, data: { status: "expired", storageKey: null } });
	});
});
