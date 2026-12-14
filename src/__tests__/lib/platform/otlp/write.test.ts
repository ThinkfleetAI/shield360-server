/**
 * @jest-environment node
 *
 * Writing a decoded OTLP request into a tenant's own database.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));
// The enrichment step has its own suite (enrich.test.ts); here it is a
// witness that the rows pass through it, for the right tenant, before the insert.
jest.mock("@/lib/platform/otlp/enrich", () => ({
	enrichTables: jest.fn(async () => ({ mapped: 0, redacted: 0, priced: 0 })),
}));

// SHIELD: whether the database is one the platform manages (trace-rollups/managed.ts).
const mockManaged = jest.fn(async (..._a: unknown[]) => false);
jest.mock("@/lib/platform/telemetry/trace-rollups/managed", () => ({ insertsIgnoreViewErrors: (...a: unknown[]) => mockManaged(...a) }));
// SHIELD: durable ingest — the spool's storage is a witness here (spool.test.ts covers it).
const mockSpool = jest.fn(async (..._a: unknown[]) => true);
jest.mock("@/lib/platform/otlp/spool", () => ({ ...jest.requireActual("@/lib/platform/otlp/spool"), spoolTables: (...a: unknown[]) => mockSpool(...a), INSERT_BUDGET_MS: 50 }));

import { connectorDataCollector } from "@/lib/platform/common";
import { enrichTables } from "@/lib/platform/otlp/enrich";
import { encodeOtlpRequest } from "@/lib/platform/otlp/decode";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { ingestOtlp, otlpResponse } from "@/lib/platform/otlp/write";

const insert = connectorDataCollector as jest.Mock;

/** What the route hands back, captured rather than executed. */
class TestResponse {
	status: number;
	body: unknown;
	headers: { get: (name: string) => string | null };
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		const headers = Object.fromEntries(
			Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
		);
		this.headers = { get: (name: string) => headers[name.toLowerCase()] ?? null };
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new TestResponse(body, init);
	}
}
(global as any).Response = TestResponse;

const span = {
	traceId: "704900d1c622c02006b5cb1a148f7266",
	spanId: "b0c93315858fd778",
	name: "llm",
	kind: 1,
	startTimeUnixNano: "1790220000000000000",
	endTimeUnixNano: "1790220001000000000",
};
const request = {
	resourceSpans: [
		{
			resource: { attributes: [{ key: "service.name", value: { stringValue: "app" } }] },
			scopeSpans: [{ scope: { name: "sdk" }, spans: [span, { ...span, spanId: "b0c93315858fd779" }] }],
		},
	],
};
const json = { bytes: Buffer.from(JSON.stringify(request)), contentType: "application/json" };

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockReset();
	insert.mockResolvedValue({ err: null, data: {} });
	mockSpool.mockReset();
	mockSpool.mockResolvedValue(true);
});

describe("ingestOtlp", () => {
	it("runs the rows through the ingest pipeline for the tenant before writing them", async () => {
		await ingestOtlp({ signal: "traces", ...json, databaseConfigId: "cfg-acme" });
		expect(enrichTables).toHaveBeenCalledTimes(1);
		const [signal, tables, tenant] = (enrichTables as jest.Mock).mock.calls[0];
		expect(signal).toBe("traces");
		expect(tenant).toBe("cfg-acme");
		expect(tables.map((t: { table: string }) => t.table)).toContain(OTEL_TABLES.traces);
	});

	it("writes the rows even when enrichment throws, and says so", async () => {
		(enrichTables as jest.Mock).mockRejectedValueOnce(new Error("rules unreadable"));
		const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
		const outcome = await ingestOtlp({ signal: "traces", ...json, databaseConfigId: "cfg-acme" });
		expect(outcome.ok).toBe(true);
		expect(insert).toHaveBeenCalled();
		expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("enrichment failed"));
		errorSpy.mockRestore();
	});

	it("writes the rows into the database the credential names, waiting for durability", async () => {
		const outcome = await ingestOtlp({ signal: "traces", ...json, databaseConfigId: "cfg-acme" });
		expect(outcome).toEqual({
			ok: true,
			format: "json",
			accepted: 2,
			rejected: 0,
			byTable: { [OTEL_TABLES.traces]: 2 },
		});
		expect(insert).toHaveBeenCalledTimes(1);
		const [params, kind, tenant] = insert.mock.calls[0];
		expect(kind).toBe("insert");
		expect(tenant).toBe("cfg-acme");
		expect(params.table).toBe(OTEL_TABLES.traces);
		expect(params.format).toBe("JSONEachRow");
		expect(params.values).toHaveLength(2);
		expect(params.values[0].SpanId).toBe("b0c93315858fd778");
		expect(params.clickhouse_settings).toMatchObject({ async_insert: 1, wait_for_async_insert: 1 });
		// A customer's own ClickHouse gets the insert as before.
		expect(params.clickhouse_settings).not.toHaveProperty("materialized_views_ignore_errors");
		// A server of unknown version may not know the adaptive timeout settings.
		expect(params.clickhouse_settings).not.toHaveProperty("async_insert_busy_timeout_max_ms");
	});

	// SHIELD: a failing view never fails (and so never doubles) an insert into a managed database.
	it("tells a managed database to ignore a failing materialized view", async () => {
		mockManaged.mockResolvedValueOnce(true);
		await ingestOtlp({ signal: "traces", ...json, databaseConfigId: "cfg-acme" });
		expect(mockManaged).toHaveBeenCalledWith("cfg-acme");
		expect(insert.mock.calls[0][0].clickhouse_settings).toMatchObject({
			materialized_views_ignore_errors: 1,
			async_insert: 1,
			async_insert_busy_timeout_min_ms: 500,
			async_insert_busy_timeout_max_ms: 2000,
		});
	});

	it("takes protobuf too, and says which format it answered in", async () => {
		const proto = encodeOtlpRequest(
			"traces",
			JSON.parse(JSON.stringify(request), (k, v) =>
				["traceId", "spanId"].includes(k) ? Buffer.from(v, "hex").toString("base64") : v
			)
		);
		const outcome = await ingestOtlp({
			signal: "traces",
			bytes: proto,
			contentType: "application/x-protobuf",
			databaseConfigId: "cfg-acme",
		});
		expect(outcome).toMatchObject({ ok: true, format: "protobuf", accepted: 2 });
		expect(insert.mock.calls[0][0].values[0].TraceId).toBe("704900d1c622c02006b5cb1a148f7266");
	});

	it("writes nothing for an empty request and still succeeds", async () => {
		const outcome = await ingestOtlp({
			signal: "logs",
			bytes: Buffer.from("{}"),
			contentType: "application/json",
			databaseConfigId: "cfg-acme",
		});
		expect(outcome).toMatchObject({ ok: true, accepted: 0, rejected: 0 });
		expect(insert).not.toHaveBeenCalled();
	});

	it("reports a payload that is not OTLP as malformed, without touching the database", async () => {
		const outcome = await ingestOtlp({
			signal: "traces",
			bytes: Buffer.from("not json"),
			contentType: "application/json",
			databaseConfigId: "cfg-acme",
		});
		expect(outcome).toMatchObject({ ok: false, reason: "malformed" });
		expect(insert).not.toHaveBeenCalled();
	});

	it("keeps a failed write in the spool and answers the sender, with the same dedup token the insert used", async () => {
		insert.mockResolvedValue({ err: "Unknown table otel_traces", data: [] });
		mockSpool.mockResolvedValueOnce(true);
		const outcome = await ingestOtlp({ signal: "traces", ...json, databaseConfigId: "cfg-acme" });
		expect(outcome).toMatchObject({ ok: true });
		expect((outcome as { accepted: number }).accepted).toBeGreaterThan(0);
		const [db, signal, tables, reason] = mockSpool.mock.calls.at(-1) as [string, string, { table: string; values: unknown[]; token: string }[], string];
		expect([db, signal, reason]).toEqual(["cfg-acme", "traces", "Unknown table otel_traces"]);
		expect(tables[0].table).toBe(OTEL_TABLES.traces);
		expect(tables[0].token).toBe(insert.mock.calls.at(-1)[0].clickhouse_settings.insert_deduplication_token);
		expect(insert.mock.calls.at(-1)[0].clickhouse_settings).toMatchObject({ insert_deduplicate: 1, async_insert_deduplicate: 1, wait_for_async_insert: 1 });
	});

	it("keeps a write ClickHouse is too slow to take, rather than letting the exporter time out and drop it", async () => {
		insert.mockImplementation(() => new Promise(() => undefined));
		mockSpool.mockResolvedValueOnce(true);
		const outcome = await ingestOtlp({ signal: "traces", ...json, databaseConfigId: "cfg-acme" });
		expect(outcome).toMatchObject({ ok: true });
		expect((outcome as { accepted: number }).accepted).toBeGreaterThan(0);
		expect(mockSpool.mock.calls.at(-1)?.[3]).toMatch(/took over 50 ms/);
	});

	it("reports unavailable only when the batch can be neither written nor kept, so the exporter keeps it", async () => {
		insert.mockResolvedValue({ err: "Unknown table otel_traces", data: [] });
		mockSpool.mockResolvedValueOnce(false);
		const outcome = await ingestOtlp({ signal: "traces", ...json, databaseConfigId: "cfg-acme" });
		expect(outcome).toMatchObject({ ok: false, reason: "unavailable" });
	});

	it("refuses to write without a well-formed tenant", async () => {
		await expect(
			ingestOtlp({ signal: "traces", ...json, databaseConfigId: "'; DROP TABLE otel_traces; --" })
		).rejects.toThrow(/tenant/);
		expect(insert).not.toHaveBeenCalled();
	});
});

describe("otlpResponse", () => {
	const messages = { malformed: "bad", unavailable: "later" };

	it("answers 200 with an empty OTLP body on success", () => {
		const res = otlpResponse(
			"traces",
			{ ok: true, format: "json", accepted: 1, rejected: 0, byTable: {} },
			messages
		) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/json");
		expect(res.body).toBe("{}");
	});

	it("reports dropped records as a partial success the exporter can read", () => {
		const res = otlpResponse(
			"logs",
			{ ok: true, format: "json", accepted: 1, rejected: 2, byTable: {} },
			messages
		) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(JSON.parse(String(res.body))).toEqual({
			partialSuccess: { rejectedLogRecords: 2, errorMessage: "2 record(s) were not well-formed." },
		});
	});

	it("answers 400 for a malformed payload and 503 with Retry-After for a failed write", () => {
		const bad = otlpResponse(
			"traces",
			{ ok: false, reason: "malformed", message: "x" },
			messages
		) as unknown as TestResponse;
		expect(bad.status).toBe(400);
		expect(bad.body).toEqual({ err: "bad" });

		const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
		const down = otlpResponse(
			"traces",
			{ ok: false, reason: "unavailable", message: "x" },
			messages
		) as unknown as TestResponse;
		quiet.mockRestore();
		expect(down.status).toBe(503);
		expect(down.headers.get("Retry-After")).toBe("5");
		expect(down.body).toEqual({ err: "later" });
	});
});
