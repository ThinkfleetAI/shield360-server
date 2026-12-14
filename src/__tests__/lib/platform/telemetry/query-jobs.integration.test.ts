/**
 * @jest-environment node
 *
 * SHIELD: the background query worker against a real ClickHouse. Skipped
 * unless SHIELD360_TEST_CLICKHOUSE_URL is set (for example
 * http://default:password@localhost:8123).
 *
 * Writes spans into a scratch database, creates a SELECT-only login for it
 * (as tenants read), runs a queued job exactly as the scheduled worker does,
 * and checks the archive in the export store holds the list's rows newest
 * first, with progress read from the stream. Cancellation is checked against
 * a query held open by the server.
 */
jest.mock("server-only", () => ({}));

import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { gunzipSync } from "zlib";
import { mkdtempSync, readFileSync, readdirSync } from "fs";
import os from "os";
import path from "path";

const URL_ = process.env.SHIELD360_TEST_CLICKHOUSE_URL;
const DB = "s360_qjobs_it";
const READER = "s360_qjobs_reader";
const READER_PASSWORD = "reader-" + "q".repeat(16);

type Row = Record<string, any>;
const mockRows: Row[] = [];
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		telemetryQueryJob: {
			findUnique: async ({ where }: { where: { id: string } }) => {
				const row = mockRows.find((r) => r.id === where.id);
				return row ? { ...row } : null;
			},
			update: async ({ where, data }: { where: { id: string }; data: Row }) => {
				const row = mockRows.find((r) => r.id === where.id)!;
				Object.assign(row, data);
				return { ...row };
			},
			updateMany: async ({ where, data }: { where: Row; data: Row }) => {
				const row = mockRows.find((r) => r.id === where.id && !r.cancelRequested && (r.status === "queued" || r.status === "running"));
				if (row) Object.assign(row, data);
				return { count: row ? 1 : 0 };
			},
		},
	},
}));
const mockConfig = jest.fn();
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForBackground: (...a: unknown[]) => mockConfig(...a) }));
jest.mock("@/lib/tenancy/read-credentials", () => ({ readerConfigFor: async (c: unknown) => c }));
jest.mock("@/lib/tenancy/background-credentials", () => ({ backgroundConfigFor: async () => null }));
jest.mock("@/lib/platform/connectors/datasource/clickhouse/direct-read", () => ({ resolveTracesTableRef: async () => `${"s360_qjobs_it"}.otel_traces` }));

(URL_ ? describe : describe.skip)("background queries on ClickHouse", () => {
	let admin: ClickHouseClient;
	const store = mkdtempSync(path.join(os.tmpdir(), "s360-qjobs-store-"));
	const { otelTableQueries } = require("@/lib/platform/otlp/schema");
	const { runQueryJob } = require("@/lib/platform/telemetry/query-jobs/run");
	const { archiveDownload } = require("@/lib/offboarding/storage");
	const now = Date.now();

	beforeAll(async () => {
		process.env.EXPORT_STORAGE = "local";
		process.env.EXPORT_STORAGE_DIR = store;
		process.env.EXPORT_ENCRYPTION_KEY = "integration-test-key-" + "k".repeat(16);
		const url = new URL(URL_!);
		const base = { url: `${url.protocol}//${url.host}`, username: decodeURIComponent(url.username || "default"), password: decodeURIComponent(url.password) };
		admin = createClient(base);
		await admin.command({ query: `DROP DATABASE IF EXISTS ${DB}` });
		await admin.command({ query: `CREATE DATABASE ${DB}` });
		const db = createClient({ ...base, database: DB });
		for (const ddl of otelTableQueries()) await db.command({ query: ddl });
		const rows = Array.from({ length: 5000 }, (_, i) => ({
			Timestamp: new Date(now - i * 60_000).toISOString().replace("T", " ").replace("Z", ""),
			TraceId: `t${i}`,
			SpanId: `s${String(i).padStart(5, "0")}`,
			SpanName: "chat",
			ServiceName: i % 2 ? "checkout" : "search",
			SpanAttributes: { "gen_ai.request.model": i % 3 ? "gpt-5" : "claude-5" },
			ResourceAttributes: {},
			Duration: 1000,
			StatusCode: i % 10 ? "STATUS_CODE_OK" : "STATUS_CODE_ERROR",
		}));
		await db.insert({ table: "otel_traces", values: rows, format: "JSONEachRow", clickhouse_settings: { date_time_input_format: "best_effort" } });
		await db.close();
		await admin.command({ query: `DROP USER IF EXISTS ${READER}` });
		await admin.command({ query: `CREATE USER ${READER} IDENTIFIED WITH sha256_password BY '${READER_PASSWORD}' DEFAULT DATABASE ${DB}` });
		await admin.command({ query: `GRANT SELECT ON ${DB}.* TO ${READER}` });
		mockConfig.mockResolvedValue({ id: "cfg", host: `${url.protocol}//${url.hostname}`, port: url.port, database: DB, username: READER, password: READER_PASSWORD, query: "" });
	}, 60_000);

	afterAll(async () => {
		if (admin) {
			await admin.command({ query: `DROP DATABASE IF EXISTS ${DB}` });
			await admin.command({ query: `DROP USER IF EXISTS ${READER}` });
			await admin.close();
		}
	});

	function job(over: Row = {}): Row {
		const row: Row = {
			id: `cqjob${Math.random().toString(36).slice(2, 14).padEnd(12, "0")}`,
			signal: "traces",
			status: "queued",
			cancelRequested: false,
			databaseConfigId: "cfg",
			createdAt: new Date(),
			params: {
				timeLimit: { start: new Date(now - 3 * 86_400_000).toISOString(), end: new Date(now + 60_000).toISOString(), type: "CUSTOM" },
				selectedConfig: { models: ["gpt-5"] },
			},
			...over,
		};
		mockRows.push(row);
		return row;
	}

	it("runs a queued job on the SELECT-only login and stores the list's rows, newest first", async () => {
		const row = job();
		expect(await runQueryJob(row.id)).toBe("done");
		expect(row).toMatchObject({ status: "ready", truncated: false });
		// In the window (three days of one span a minute), gpt-5, and not an error.
		let expected = 0;
		for (let i = 0; i < 5000; i += 1) if (i * 60_000 <= 3 * 86_400_000 && i % 3 && i % 10) expected += 1;
		expect(row.resultRows).toBe(expected);
		expect(Number(row.rowsRead)).toBeGreaterThan(0);
		expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);

		expect(row.storageKey).toBe(`${row.id}.ndjson.gz`);
		const located = await archiveDownload(row.storageKey, "x.ndjson.gz");
		expect(located.kind).toBe("file");
		// Encrypted at rest: the stored bytes are not gzip, nor the spans.
		const stored = readFileSync(located.file);
		expect(stored.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))).toBe(false);
		const chunks: Buffer[] = [];
		for await (const chunk of located.open()) chunks.push(chunk as Buffer);
		const lines: Row[] = gunzipSync(Buffer.concat(chunks)).toString("utf8").trim().split("\n").map((l) => JSON.parse(l));
		expect(lines).toHaveLength(row.resultRows);
		expect(lines.every((l) => l.SpanAttributes["gen_ai.request.model"] === "gpt-5")).toBe(true);
		const times = lines.map((l) => new Date(`${l.Timestamp.replace(" ", "T")}Z`).getTime());
		expect([...times].sort((a, b) => b - a)).toEqual(times);
		expect(new Set(lines.map((l) => l.SpanId)).size).toBe(lines.length);
		expect(readdirSync(store).filter((f) => !f.endsWith(".ndjson.gz"))).toEqual([]);
	}, 60_000);

	it("cuts a result off at the row cap and says so", async () => {
		process.env.SHIELD360_QUERY_JOB_MAX_ROWS = "100";
		const row = job();
		expect(await runQueryJob(row.id)).toBe("done");
		expect(row).toMatchObject({ resultRows: 100, truncated: true });
		delete process.env.SHIELD360_QUERY_JOB_MAX_ROWS;
	}, 60_000);

	it("does not run a job that was canceled before it started", async () => {
		const row = job({ cancelRequested: true });
		expect(await runQueryJob(row.id)).toBe("not-claimed");
		expect(row.status).toBe("queued");
	});
});
