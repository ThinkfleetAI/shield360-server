/**
 * @jest-environment node
 *
 * SHIELD: the background query worker without a database: it runs only what
 * the caps allow, stops between pages when cancelled and stores nothing,
 * writes no plaintext to local disk, and an organisation's stored results go
 * when they are purged (deletion, erasure).
 */
jest.mock("server-only", () => ({}));

import { mkdtempSync, readdirSync, readFileSync } from "fs";
import os from "os";
import path from "path";

type Row = Record<string, any>;
const mockRows: Row[] = [];
function matches(row: Row, where: Row = {}): boolean {
	for (const [key, cond] of Object.entries(where)) {
		if (key === "OR") {
			if (!(cond as Row[]).some((c) => matches(row, c))) return false;
			continue;
		}
		if (cond && typeof cond === "object" && !(cond instanceof Date)) {
			if ("in" in cond && !(cond.in as unknown[]).includes(row[key])) return false;
			if ("lt" in cond && !(row[key] instanceof Date && row[key] < cond.lt)) return false;
			if ("gte" in cond && !(row[key] instanceof Date && row[key] >= cond.gte)) return false;
			if ("not" in cond && (row[key] ?? null) === cond.not) return false;
			continue;
		}
		if (row[key] !== cond) return false;
	}
	return true;
}
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		telemetryQueryJob: {
			findUnique: async ({ where }: { where: { id: string } }) => {
				const row = mockRows.find((r) => r.id === where.id);
				return row ? { ...row } : null;
			},
			findMany: async ({ where, take }: { where?: Row; take?: number }) => mockRows.filter((r) => matches(r, where)).slice(0, take ?? 100).map((r) => ({ ...r })),
			update: async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(mockRows.find((r) => r.id === where.id)!, data),
			updateMany: async ({ where, data }: { where: Row; data: Row }) => {
				const hit = mockRows.filter((r) => matches(r, where));
				hit.forEach((r) => Object.assign(r, data));
				return { count: hit.length };
			},
		},
	},
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdForBackground: async () => ({ id: "cfg", host: "http://ch", port: "8123", database: "db", username: "r", password: "p", query: "" }),
}));
jest.mock("@/lib/tenancy/read-credentials", () => ({ readerConfigFor: async (c: unknown) => c }));
jest.mock("@/lib/tenancy/background-credentials", () => ({ backgroundConfigFor: async () => null }));
jest.mock("@/lib/platform/connectors/datasource/clickhouse/direct-read", () => ({ resolveTracesTableRef: async () => "db.otel_traces" }));
jest.mock("@/lib/platform/telemetry/trace-rollups/index-keys", () => ({ indexKeyPlan: async () => null }));

// A table of 4,500 spans the fake client pages through (2,000 keys a page) like ClickHouse would.
const SPANS = Array.from({ length: 4500 }, (_, i) => ({ TraceId: `t${i}`, SpanId: `s${String(10_000 - i)}`, ts: `ts${i}`, sec: 1_000_000 - i }));
let mockOnKeys: (page: number) => void = () => undefined;
const mockQueries: string[] = [];
jest.mock("@clickhouse/client", () => ({
	createClient: () => ({
		query: async ({ query }: { query: string }) => {
			mockQueries.push(query);
			let data: unknown[] = [];
			if (query.includes("AS total")) data = [{ total: SPANS.length }];
			else if (query.startsWith("SELECT TraceId, SpanId, toString(Timestamp)")) {
				const page = mockQueries.filter((q) => q.startsWith("SELECT TraceId, SpanId")).length;
				mockOnKeys(page);
				const cursor = /SpanId < '([^']+)'/.exec(query)?.[1];
				const start = cursor ? SPANS.findIndex((k) => k.SpanId === cursor) + 1 : 0;
				const limit = Number(/LIMIT (\d+)/.exec(query)?.[1] || 10);
				data = SPANS.slice(start, start + limit);
			} else if (query.includes("(TraceId, SpanId) IN")) {
				data = Array.from(query.matchAll(/\('([^']+)', '([^']+)'\)/g)).map((m) => ({ TraceId: m[1], SpanId: m[2], SpanAttributes: { secret: "prompt text" } }));
			}
			return { json: async () => data };
		},
		close: async () => undefined,
	}),
}));

import { gunzipSync } from "zlib";
import { createArchiveDecryptStream } from "@/lib/offboarding/archive-crypto";
import { processQueryJobQueue, purgeQueryJobResults, runQueryJob } from "@/lib/platform/telemetry/query-jobs/run";
import { PassThrough } from "stream";

const STORE = mkdtempSync(path.join(os.tmpdir(), "s360-qjob-store-"));
process.env.EXPORT_STORAGE = "local";
process.env.EXPORT_STORAGE_DIR = STORE;
process.env.EXPORT_ENCRYPTION_KEY = "unit-test-key-" + "k".repeat(20);

let n = 0;
function job(over: Row = {}): Row {
	n += 1;
	const row: Row = {
		id: `cqjobunit${String(n).padStart(11, "0")}`,
		organisationId: "org-a",
		signal: "traces",
		status: "queued",
		cancelRequested: false,
		databaseConfigId: "cfg",
		createdAt: new Date(),
		params: { timeLimit: { start: "2026-09-01T00:00:00.000Z", end: "2026-10-13T00:00:00.000Z", type: "CUSTOM" }, selectedConfig: {} },
		...over,
	};
	mockRows.push(row);
	return row;
}

async function decrypt(file: string): Promise<Buffer> {
	const out = new PassThrough();
	const chunks: Buffer[] = [];
	out.on("data", (c: Buffer) => chunks.push(c));
	const done = new Promise((resolve) => out.on("end", resolve));
	const dec = createArchiveDecryptStream();
	dec.pipe(out);
	dec.end(readFileSync(file));
	await done;
	return Buffer.concat(chunks);
}

beforeEach(() => {
	mockRows.splice(0);
	mockQueries.splice(0);
	mockOnKeys = () => undefined;
	delete process.env.SHIELD360_QUERY_JOB_MAX_ROWS;
});

it("writes the result page by page, encrypted at rest, with nothing in plaintext on disk", async () => {
	process.env.SHIELD360_QUERY_JOB_MAX_ROWS = "25";
	const row = job();
	expect(await runQueryJob(row.id)).toBe("done");
	expect(row).toMatchObject({ status: "ready", resultRows: 25, truncated: true, storageKey: `${row.id}.ndjson.gz` });
	expect(Number(row.totalRows)).toBe(25);
	const files = readdirSync(STORE);
	expect(files).toEqual([`${row.id}.ndjson.gz`]);
	const raw = readFileSync(path.join(STORE, files[0]));
	expect(raw.includes(Buffer.from("prompt text"))).toBe(false);
	const lines = gunzipSync(await decrypt(path.join(STORE, files[0]))).toString("utf8").trim().split("\n").map((l) => JSON.parse(l));
	expect(lines.map((l: Row) => l.TraceId)).toEqual(SPANS.slice(0, 25).map((s) => s.TraceId));
	// Keys a page at a time, then rows for each page: never the wide columns of the whole window.
	expect(mockQueries.filter((q) => q.includes("ORDER BY")).every((q) => !q.includes("SpanAttributes,"))).toBe(true);
});

it("stops between pages when canceled, and stores nothing", async () => {
	const row = job();
	mockOnKeys = (page) => {
		if (page === 1) row.cancelRequested = true;
	};
	process.env.SHIELD360_QUERY_JOB_MAX_ROWS = "1000";
	const before = readdirSync(STORE);
	expect(await runQueryJob(row.id)).toBe("cancelled");
	expect(row.status).toBe("cancelled");
	expect(row.storageKey).toBeUndefined();
	expect(readdirSync(STORE)).toEqual(before);
});

it("runs only what the caps allow: per organization and across the fleet", async () => {
	const future = new Date(Date.now() + 60_000);
	job({ organisationId: "org-a", status: "running", lockedUntil: future });
	job({ organisationId: "org-a", status: "running", lockedUntil: future });
	const blocked = job({ organisationId: "org-a" });
	const allowed = job({ organisationId: "org-b" });
	const result = await processQueryJobQueue(5, { global: 4, perOrganisation: 2 });
	expect(blocked.status).toBe("queued");
	expect(allowed.status).toBe("ready");
	expect(result.deferred).toBe(1);

	mockRows.splice(0);
	for (let i = 0; i < 4; i += 1) job({ organisationId: `busy-${i}`, status: "running", lockedUntil: future });
	const waiting = job({ organisationId: "org-c" });
	await processQueryJobQueue(5, { global: 4, perOrganisation: 2 });
	expect(waiting.status).toBe("queued");
});

it("purges an organization's stored results and stops what is still running", async () => {
	const row = job();
	expect(await runQueryJob(row.id)).toBe("done");
	const other = job({ organisationId: "org-z" });
	expect(await runQueryJob(other.id)).toBe("done");
	const pending = job();
	expect(await purgeQueryJobResults("org-a")).toBe(1);
	expect(readdirSync(STORE)).not.toContain(`${row.id}.ndjson.gz`);
	expect(readdirSync(STORE)).toContain(`${other.id}.ndjson.gz`);
	expect(row).toMatchObject({ status: "expired", storageKey: null });
	expect(pending.cancelRequested).toBe(true);
});
