/**
 * SHIELD: the trace-level Telemetry view (getTraceSummaries and the trace-count
 * series) against a real
 * ClickHouse.
 *
 * Skipped unless SHIELD360_CH_INTEGRATION=1. To run it:
 *
 *   docker run -d -p 18223:8123 -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:24.4.1
 *   SHIELD360_CH_INTEGRATION=1 INIT_DB_HOST=localhost INIT_DB_PORT=18223 \
 *   npx jest src/__tests__/integration/trace-summaries.int.test.ts
 *
 * INIT_DB_USERNAME and INIT_DB_PASSWORD are used when the server has a login.
 * The rows are a handful of traces whose answers are worked out by hand: a
 * root with a child that outlives it, a root with the all-zero parent and two
 * failed children, a trace whose root was never written, a child that starts
 * before its root, a trace that failed outright, one that crosses an hour
 * boundary, and one outside the window.
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";

const enabled = process.env.SHIELD360_CH_INTEGRATION === "1";
const describeIf = enabled ? describe : describe.skip;
const database = `trace_summaries_${Date.now().toString(36)}`;
let client: ClickHouseClient;

async function run(query: string) {
	try {
		const result = await client.query({ query, format: "JSONEachRow" });
		return { err: null, data: await result.json() };
	} catch (err) {
		return { err: String(err), data: [] };
	}
}

jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	...jest.requireActual("@/lib/platform/traces/clickhouse-read"),
	traceReadScope: jest.fn(async () => ({ table: `${database}.otel_traces`, where: "1 = 1" })),
	queryScopedTracesSql: jest.fn((query: string) => run(query)),
}));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(async () => ({ err: null, data: [] })),
	connectorDataCollector: jest.fn(async () => ({ err: null, data: [] })),
	connectorReadDataCollector: jest.fn(async () => ({ err: null, data: [] })),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdForBackground: jest.fn(async () => ({ database })),
	getDBConfigByUser: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { getTraceSummaries, getTraceSummarySeries } from "@/lib/platform/request";

jest.setTimeout(60_000);

const WINDOW = { start: "2026-10-22T09:00:00Z", end: "2026-10-22T13:00:00Z", type: "CUSTOM" };
const tid = (c: string) => c.repeat(32);

type Span = [trace: string, span: string, parent: string, ts: string, durationNs: string, status: string, message: string, service: string, model: string];

const SPANS: Span[] = [
	// A: a child outlives the root, with nanosecond offsets.
	[tid("a"), "a000000000000000", "", "2026-10-22 10:00:00.000000000", "2500000000", "STATUS_CODE_UNSET", "", "chat-api", "gpt-4o"],
	[tid("a"), "a000000000000001", "a000000000000000", "2026-10-22 10:00:00.100000000", "1200000123", "STATUS_CODE_OK", "", "chat-api", "gpt-4o"],
	[tid("a"), "a000000000000002", "a000000000000000", "2026-10-22 10:00:01.500000007", "1400000001", "STATUS_CODE_OK", "", "chat-api", "gpt-4o"],
	// B: all-zero parent root; two failed children, both spellings.
	[tid("b"), "b000000000000000", "0000000000000000", "2026-10-22 10:10:00.000000000", "800000000", "STATUS_CODE_OK", "", "rag-worker", "claude-3-5-sonnet"],
	[tid("b"), "b000000000000001", "b000000000000000", "2026-10-22 10:10:00.050000000", "300000000", "STATUS_CODE_ERROR", "rate limited", "rag-worker", "claude-3-5-sonnet"],
	[tid("b"), "b000000000000002", "b000000000000000", "2026-10-22 10:10:00.400000000", "300000000", "Error", "timeout", "rag-worker", "claude-3-5-sonnet"],
	[tid("b"), "b000000000000003", "b000000000000000", "2026-10-22 10:10:00.700000000", "100000000", "STATUS_CODE_OK", "", "rag-worker", "claude-3-5-sonnet"],
	// C: the root was never written; earliest span, then lowest SpanId.
	[tid("c"), "c000000000000002", "ffffffffffffffff", "2026-10-22 10:20:00.000000000", "500000000", "STATUS_CODE_OK", "", "chat-api", "gpt-4o"],
	[tid("c"), "c000000000000000", "ffffffffffffffff", "2026-10-22 10:20:00.000000000", "10000000", "STATUS_CODE_OK", "", "chat-api", "gpt-4o"],
	[tid("c"), "c000000000000001", "ffffffffffffffff", "2026-10-22 10:20:00.100000000", "1000000000", "STATUS_CODE_OK", "", "chat-api", "gpt-4o"],
	// D: a clock-skewed child starts 5 ms before its root.
	[tid("d"), "d000000000000000", "", "2026-10-22 10:30:00.000000000", "1000000000", "STATUS_CODE_OK", "", "rag-worker", "gpt-4o"],
	[tid("d"), "d000000000000001", "d000000000000000", "2026-10-22 10:29:59.995000000", "2000000", "STATUS_CODE_OK", "", "rag-worker", "gpt-4o"],
	// E: one span, and it failed.
	[tid("e"), "e000000000000000", "", "2026-10-22 10:40:00.000000000", "100000000", "STATUS_CODE_ERROR", "401 unauthorized", "chat-api", "gpt-4o"],
	// F: crosses the 11:00 boundary.
	[tid("f"), "f000000000000000", "", "2026-10-22 10:59:59.900000000", "600000000", "STATUS_CODE_OK", "", "chat-api", "gpt-4o"],
	[tid("f"), "f000000000000001", "f000000000000000", "2026-10-22 11:00:00.200000000", "100000000", "STATUS_CODE_OK", "", "chat-api", "gpt-4o"],
	// 1: a 42.000000001 s single span two hours later.
	[tid("1"), "1000000000000000", "", "2026-10-22 12:00:00.000000000", "42000000001", "STATUS_CODE_OK", "", "batch", "mistral-large"],
	// 2: outside the window.
	[tid("2"), "2000000000000000", "", "2026-10-20 10:00:00.000000000", "10000000", "STATUS_CODE_OK", "", "chat-api", "gpt-4o"],
];

const sql = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

function brief(rows: any[]) {
	return rows.map((r) => ({
		trace: String(r.TraceId).slice(0, 1),
		span: r.SpanId,
		start: r.Timestamp,
		duration: String(r.Duration),
		status: r.StatusCode,
		message: r.StatusMessage,
		spans: Number(r.SpanCount),
		errors: Number(r.ErrorCount),
	}));
}

describeIf("trace-level telemetry view (integration)", () => {
	beforeAll(async () => {
		client = createClient({
			url: `http://${process.env.INIT_DB_HOST}:${process.env.INIT_DB_PORT}`,
			username: process.env.INIT_DB_USERNAME || "default",
			password: process.env.INIT_DB_PASSWORD || "",
		});
		const exec = (query: string) => client.command({ query });
		await exec(`CREATE DATABASE ${database}`);
		await exec(`CREATE TABLE ${database}.otel_traces (
			Timestamp DateTime64(9) CODEC(Delta, ZSTD(1)), TraceId String, SpanId String, ParentSpanId String,
			TraceState String, SpanName LowCardinality(String), SpanKind LowCardinality(String),
			ServiceName LowCardinality(String), ResourceAttributes Map(LowCardinality(String), String),
			ScopeName String, ScopeVersion String, SpanAttributes Map(LowCardinality(String), String),
			Duration UInt64, StatusCode LowCardinality(String), StatusMessage String,
			Events Nested (Timestamp DateTime64(9), Name LowCardinality(String), Attributes Map(LowCardinality(String), String)),
			Links Nested (TraceId String, SpanId String, TraceState String, Attributes Map(LowCardinality(String), String))
		) ENGINE = MergeTree() PARTITION BY toDate(Timestamp) ORDER BY (ServiceName, SpanName, toDateTime(Timestamp))`);
		const values = SPANS.map(
			([trace, span, parent, ts, duration, status, message, service, model]) =>
				`(${sql(ts)}, ${sql(trace)}, ${sql(span)}, ${sql(parent)}, ${sql(`span ${span}`)}, ${sql(service)}, map('gen_ai.request.model', ${sql(model)}, 'gen_ai.usage.total_tokens', '150', 'gen_ai.usage.cost', '0.0015'), ${duration}, ${sql(status)}, ${sql(message)})`
		).join(",\n");
		await exec(`INSERT INTO ${database}.otel_traces
			(Timestamp, TraceId, SpanId, ParentSpanId, SpanName, ServiceName, SpanAttributes, Duration, StatusCode, StatusMessage)
			VALUES ${values}`);
	});

	afterAll(async () => {
		if (client) {
			await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
			await client.close();
		}
	});

	it("lists one row per trace with its root, nanosecond duration, and span and error counts", async () => {
		const res: any = await getTraceSummaries({ timeLimit: WINDOW, limit: 10, offset: 0 } as any);
		expect(res.err).toBeFalsy();
		expect(res.total).toBe(7);
		expect(brief(res.records)).toEqual([
			{ trace: "1", span: "1000000000000000", start: "2026-10-22 12:00:00.000000000", duration: "42000000001", status: "STATUS_CODE_OK", message: "", spans: 1, errors: 0 },
			{ trace: "f", span: "f000000000000000", start: "2026-10-22 10:59:59.900000000", duration: "600000000", status: "STATUS_CODE_OK", message: "", spans: 2, errors: 0 },
			{ trace: "e", span: "e000000000000000", start: "2026-10-22 10:40:00.000000000", duration: "100000000", status: "STATUS_CODE_ERROR", message: "401 unauthorized", spans: 1, errors: 1 },
			{ trace: "d", span: "d000000000000000", start: "2026-10-22 10:29:59.995000000", duration: "1005000000", status: "STATUS_CODE_OK", message: "", spans: 2, errors: 0 },
			{ trace: "c", span: "c000000000000000", start: "2026-10-22 10:20:00.000000000", duration: "1100000000", status: "STATUS_CODE_OK", message: "", spans: 3, errors: 0 },
			{ trace: "b", span: "b000000000000000", start: "2026-10-22 10:10:00.000000000", duration: "800000000", status: "STATUS_CODE_ERROR", message: "timeout", spans: 4, errors: 2 },
			{ trace: "a", span: "a000000000000000", start: "2026-10-22 10:00:00.000000000", duration: "2900000008", status: "STATUS_CODE_UNSET", message: "", spans: 3, errors: 0 },
		]);
	});

	it("pages by trace in either direction", async () => {
		const page = async (offset: number, direction?: "asc") =>
			brief(
				((await getTraceSummaries({
					timeLimit: WINDOW,
					limit: 3,
					offset,
					...(direction ? { sorting: { type: "Timestamp", direction } } : {}),
				} as any)) as any).records
			).map((r) => r.trace);
		expect(await page(0)).toEqual(["1", "f", "e"]);
		expect(await page(3)).toEqual(["d", "c", "b"]);
		expect(await page(6)).toEqual(["a"]);
		expect(await page(9)).toEqual([]);
		expect(await page(0, "asc")).toEqual(["a", "b", "c"]);
		expect(await page(3, "asc")).toEqual(["d", "e", "f"]);
	});

	it("keeps to the time window and the filters", async () => {
		const wide: any = await getTraceSummaries({
			timeLimit: { start: "2026-10-20T00:00:00Z", end: "2026-10-22T13:00:00Z", type: "CUSTOM" },
			limit: 10,
			offset: 0,
		} as any);
		expect(wide.total).toBe(8);
		expect(brief(wide.records).map((r) => r.trace)).toEqual(["1", "f", "e", "d", "c", "b", "a", "2"]);

		const byModel: any = await getTraceSummaries({
			timeLimit: WINDOW,
			limit: 10,
			offset: 0,
			selectedConfig: { models: ["claude-3-5-sonnet"] },
		} as any);
		expect(byModel.total).toBe(1);
		// The page is chosen by the filter; the row still describes the whole trace.
		expect(brief(byModel.records)).toEqual([
			expect.objectContaining({ trace: "b", span: "b000000000000000", spans: 4, errors: 2 }),
		]);
	});

	it("counts each trace once, in the bucket where it starts", async () => {
		const series = async (timezone: string) => {
			const res: any = await getTraceSummarySeries({ timeLimit: WINDOW, timezone } as any);
			expect(res.err).toBeFalsy();
			return { total: res.total, buckets: res.buckets.map((b: any) => [b.label, b.count]) };
		};
		// F starts at 10:59:59.9 and ends after 11:00; it belongs to 10:00 only.
		expect(await series("UTC")).toEqual({
			total: 7,
			buckets: [["10/22 10:00", 6], ["10/22 12:00", 1]],
		});
		// In UTC+5:30 the 16:00 bucket starts at 10:30Z: D starts 5 ms before it.
		expect(await series("Asia/Kolkata")).toEqual({
			total: 7,
			buckets: [["10/22 15:00", 4], ["10/22 16:00", 2], ["10/22 17:00", 1]],
		});
	});
});
