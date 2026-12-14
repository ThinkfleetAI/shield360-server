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
jest.mock("@/lib/offboarding/postgres-records", () => ({ organisationRecordSets: () => [] }));

import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { gunzipSync } from "zlib";
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { expireExports, runExport } from "@/lib/offboarding/export";
import { resetS3Clients } from "@/lib/offboarding/storage-s3";

// runExport and expireExports with S3 storage, against a mocked S3 client.

const ENV = { ...process.env };
const DIR = mkdtempSync(path.join(os.tmpdir(), "shield360-export-s3-"));
const ID = "cexportruns3a123456";
const target = { host: "h", port: "1", database: "d", username: "u" };

type Sent = { name: string; input: Record<string, unknown> };
let sent: Sent[] = [];
let send: jest.SpyInstance;

beforeEach(() => {
	jest.clearAllMocks();
	process.env = {
		...ENV,
		EXPORT_STORAGE_DIR: DIR,
		EXPORT_STORAGE: "s3",
		EXPORT_S3_BUCKET: "shield360-exports-test",
		EXPORT_S3_PREFIX: "exports/",
		EXPORT_S3_REGION: "us-east-2",
		AWS_ACCESS_KEY_ID: "AKIDTESTONLY",
		AWS_SECRET_ACCESS_KEY: "test-only-not-a-secret",
	};
	sent = [];
	resetS3Clients();
	send = jest.spyOn(S3Client.prototype, "send").mockImplementation((async (command: { input: Record<string, unknown> }) => {
		sent.push({ name: command.constructor.name, input: command.input });
		return {};
	}) as never);
	mockExport.updateMany.mockResolvedValue({ count: 1 });
	mockExport.update.mockResolvedValue({});
	mockExport.findUnique.mockResolvedValue({ id: ID, organisationId: "org1", kind: "organisation", subject: null });
	mockDatabases.mockResolvedValue([
		{ key: "own", database: "shield360_t_a", target, configIds: ["cfgA"], projectIds: ["a"], exclusive: true, disposal: "drop", reason: "" },
	]);
	mockTables.mockResolvedValue([{ name: "otel_traces", columns: ["TraceId"], hasTenantColumn: false }]);
	mockStream.mockImplementation(async (_t: unknown, _sql: string, file: string) => {
		writeFileSync(file, '{"TraceId":"t1"}\n');
		return { rows: 1, bytes: 17 };
	});
});
afterEach(() => {
	send.mockRestore();
	process.env = ENV;
});

describe("runExport with S3 storage", () => {
	it("uploads the archive to the bucket and keeps nothing on local disk", async () => {
		expect(await runExport(ID)).toBe("done");

		const put = sent.find((s) => s.name === PutObjectCommand.name)!;
		expect(put.input).toMatchObject({ Bucket: "shield360-exports-test", Key: `exports/${ID}.tar.gz`, ContentType: "application/gzip" });

		const ready = mockExport.update.mock.calls.map(([args]) => args.data).find((d) => d.status === "ready");
		expect(ready.storageKey).toBe(`${ID}.tar.gz`);
		const body = Buffer.from(put.input.Body as Uint8Array);
		expect(Number(ready.sizeBytes)).toBe(body.length);
		expect(gunzipSync(body).toString("utf8")).toContain('{"TraceId":"t1"}');

		// No archive on disk, and the scratch space is gone.
		expect(existsSync(path.join(DIR, `${ID}.tar.gz`))).toBe(false);
		expect(existsSync(path.join(DIR, "work", ID))).toBe(false);
	});

	it("fails the export, not the worker, when the upload fails", async () => {
		send.mockRejectedValue(new Error("AccessDenied"));
		expect(await runExport(ID)).toBe("failed");
		const failed = mockExport.update.mock.calls.map(([args]) => args.data).find((d) => d.status === "failed");
		expect(failed.error).toBe("failed");
		expect(mockExport.update.mock.calls.map(([args]) => args.data).some((d) => d.status === "ready")).toBe(false);
		expect(readdirSync(DIR).filter((f) => f.endsWith(".tar.gz"))).toEqual([]);
	});
});

describe("expireExports with S3 storage", () => {
	it("deletes the objects of expired exports and marks them expired", async () => {
		mockExport.findMany.mockResolvedValue([
			{ id: "cexpired1234567890", storageKey: "cexpired1234567890.tar.gz" },
			{ id: "cexpired0987654321", storageKey: "cexpired0987654321.tar.gz" },
		]);
		expect(await expireExports()).toBe(2);
		expect(sent).toEqual([
			{ name: DeleteObjectCommand.name, input: { Bucket: "shield360-exports-test", Key: "exports/cexpired1234567890.tar.gz" } },
			{ name: DeleteObjectCommand.name, input: { Bucket: "shield360-exports-test", Key: "exports/cexpired0987654321.tar.gz" } },
		]);
		expect(mockExport.update).toHaveBeenCalledWith({ where: { id: "cexpired1234567890" }, data: { status: "expired", storageKey: null } });
		expect(mockExport.update).toHaveBeenCalledWith({ where: { id: "cexpired0987654321" }, data: { status: "expired", storageKey: null } });
	});

	it("keeps an export whose object could not be deleted, so the next run retries it", async () => {
		mockExport.findMany.mockResolvedValue([
			{ id: "cexpired1234567890", storageKey: "cexpired1234567890.tar.gz" },
			{ id: "cexpired0987654321", storageKey: "cexpired0987654321.tar.gz" },
		]);
		send.mockRejectedValueOnce(new Error("SlowDown"));
		expect(await expireExports()).toBe(1);
		expect(mockExport.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: "cexpired1234567890" } }));
		expect(mockExport.update).toHaveBeenCalledWith({ where: { id: "cexpired0987654321" }, data: { status: "expired", storageKey: null } });
	});
});
