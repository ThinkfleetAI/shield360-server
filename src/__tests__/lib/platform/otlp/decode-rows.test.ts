/**
 * @jest-environment node
 *
 * Decoding OTLP requests and shaping them into the exporter's rows.
 *
 * The same request arrives two ways — OTLP/JSON from the TypeScript SDK,
 * protobuf from Python and Go — and must produce the same rows, shaped as the
 * collector's ClickHouse exporter would have shaped them.
 */
import { gzipSync } from "node:zlib";

import {
	MalformedOtlpError,
	decodeOtlp,
	decompress,
	encodeOtlpRequest,
	encodeOtlpResponse,
	wireFormat,
} from "@/lib/platform/otlp/decode";
import {
	anyValueToString,
	attributesToMap,
	idToHex,
	logRows,
	metricRows,
	nanosToDateTime64,
	rowsFor,
	traceRows,
} from "@/lib/platform/otlp/rows";
import { OTEL_TABLES, otelTableQueries, REQUIRED_OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { protoRoot } from "@/lib/platform/otlp/root";

const TRACE_ID = "704900d1c622c02006b5cb1a148f7266";
const SPAN_ID = "b0c93315858fd778";

const traceRequest = {
	resourceSpans: [
		{
			resource: {
				attributes: [
					{ key: "service.name", value: { stringValue: "dashful" } },
					{ key: "deployment.replicas", value: { intValue: "3" } },
				],
			},
			scopeSpans: [
				{
					scope: { name: "shield360", version: "1.0.1" },
					spans: [
						{
							traceId: TRACE_ID,
							spanId: SPAN_ID,
							name: "anthropic.messages.create",
							kind: 3,
							startTimeUnixNano: "1790220000123456789",
							endTimeUnixNano: "1790220001123456789",
							attributes: [
								{ key: "gen_ai.system", value: { stringValue: "anthropic" } },
								{ key: "gen_ai.usage.output_tokens", value: { intValue: "120" } },
								{ key: "temperature", value: { doubleValue: 0.5 } },
								{ key: "stop", value: { arrayValue: { values: [{ stringValue: "a" }, { intValue: "1" }] } } },
								{ key: "nested", value: { kvlistValue: { values: [{ key: "k", value: { boolValue: true } }] } } },
							],
							status: { code: 2, message: "boom" },
							events: [
								{
									timeUnixNano: "1790220000500000000",
									name: "exception",
									attributes: [{ key: "exception.type", value: { stringValue: "Error" } }],
								},
							],
							links: [{ traceId: "704900d1c622c02006b5cb1a148f7267", spanId: "b0c93315858fd779" }],
						},
					],
				},
			],
		},
	],
};

/** protobufjs takes bytes fields as base64; OTLP/JSON carries them as hex. */
function withBase64Ids<T>(value: T): T {
	return JSON.parse(JSON.stringify(value), (key, x) =>
		["traceId", "spanId", "parentSpanId"].includes(key) && typeof x === "string" && x
			? Buffer.from(x, "hex").toString("base64")
			: x
	);
}

describe("wire format", () => {
	it("trusts the declared content type", () => {
		expect(wireFormat("application/json; charset=utf-8", new Uint8Array([0x0a]))).toBe("json");
		expect(wireFormat("application/x-protobuf", new Uint8Array([0x7b]))).toBe("protobuf");
	});

	it("guesses from the first byte when nothing is declared", () => {
		expect(wireFormat(null, Buffer.from("  {\"resourceSpans\":[]}"))).toBe("json");
		expect(wireFormat(null, new Uint8Array([0x0a, 0x02]))).toBe("protobuf");
	});

	it("undoes gzip when the exporter compressed the batch", () => {
		const raw = Buffer.from(JSON.stringify(traceRequest));
		expect(Buffer.from(decompress(gzipSync(raw), "gzip")).toString()).toBe(raw.toString());
		expect(() => decompress(raw, "gzip")).toThrow(MalformedOtlpError);
	});
});

describe("decodeOtlp", () => {
	it("reads OTLP/JSON with ids as hex", () => {
		const decoded = decodeOtlp("traces", Buffer.from(JSON.stringify(traceRequest)), "application/json");
		expect(decoded.format).toBe("json");
		expect(decoded.ids).toBe("hex");
		expect(decoded.request).toEqual(traceRequest);
	});

	it("reads protobuf with ids as base64 and 64-bit integers as strings", () => {
		const bytes = encodeOtlpRequest("traces", withBase64Ids(traceRequest));
		const decoded = decodeOtlp("traces", bytes, "application/x-protobuf");
		expect(decoded.format).toBe("protobuf");
		expect(decoded.ids).toBe("base64");
		const span = (decoded.request as any).resourceSpans[0].scopeSpans[0].spans[0];
		expect(span.startTimeUnixNano).toBe("1790220000123456789");
		expect(span.kind).toBe("SPAN_KIND_CLIENT");
		expect(Buffer.from(span.traceId, "base64").toString("hex")).toBe(TRACE_ID);
	});

	it("refuses what is not OTLP", () => {
		expect(() => decodeOtlp("traces", Buffer.from("[1,2]"), "application/json")).toThrow(MalformedOtlpError);
		expect(() => decodeOtlp("traces", Buffer.from("{\"resourceSpans\": 5}"), "application/json")).toThrow(
			MalformedOtlpError
		);
		expect(() => decodeOtlp("traces", Buffer.from("{nope"), "application/json")).toThrow(MalformedOtlpError);
		expect(() => decodeOtlp("logs", new Uint8Array([0xff, 0xff, 0xff]), "application/x-protobuf")).toThrow(
			MalformedOtlpError
		);
	});

	it("treats an empty request as well-formed", () => {
		expect(decodeOtlp("logs", Buffer.from("{}"), "application/json").request).toEqual({});
		expect(decodeOtlp("metrics", new Uint8Array(0), "application/x-protobuf").request).toEqual({
			resourceMetrics: [],
		});
	});
});

describe("row shaping", () => {
	it("produces the same trace row from JSON and from protobuf", () => {
		const fromJson = traceRows(traceRequest, "hex").tables[0].rows[0];
		const decoded = decodeOtlp(
			"traces",
			encodeOtlpRequest("traces", withBase64Ids(traceRequest)),
			"application/x-protobuf"
		);
		const fromProto = traceRows(decoded.request, decoded.ids).tables[0].rows[0];
		expect(fromProto).toEqual(fromJson);
	});

	it("shapes a span exactly as the exporter does", () => {
		const outcome = traceRows(traceRequest, "hex");
		expect(outcome.rejected).toBe(0);
		expect(outcome.tables).toHaveLength(1);
		expect(outcome.tables[0].table).toBe(OTEL_TABLES.traces);
		const row = outcome.tables[0].rows[0];
		expect(row).toMatchObject({
			Timestamp: "2026-09-24 03:20:00.123456789",
			TraceId: TRACE_ID,
			SpanId: SPAN_ID,
			ParentSpanId: "",
			SpanName: "anthropic.messages.create",
			SpanKind: "Client",
			ServiceName: "dashful",
			ResourceAttributes: { "service.name": "dashful", "deployment.replicas": "3" },
			ScopeName: "shield360",
			ScopeVersion: "1.0.1",
			SpanAttributes: {
				"gen_ai.system": "anthropic",
				"gen_ai.usage.output_tokens": "120",
				temperature: "0.5",
				stop: '["a",1]',
				nested: '{"k":true}',
			},
			Duration: 1_000_000_000,
			StatusCode: "Error",
			StatusMessage: "boom",
			"Events.Timestamp": ["2026-09-24 03:20:00.500000000"],
			"Events.Name": ["exception"],
			"Events.Attributes": [{ "exception.type": "Error" }],
			"Links.TraceId": ["704900d1c622c02006b5cb1a148f7267"],
			"Links.SpanId": ["b0c93315858fd779"],
			"Links.TraceState": [""],
			"Links.Attributes": [{}],
		});
	});

	it("accepts enum names as well as numbers", () => {
		const request = JSON.parse(JSON.stringify(traceRequest));
		request.resourceSpans[0].scopeSpans[0].spans[0].kind = "SPAN_KIND_SERVER";
		request.resourceSpans[0].scopeSpans[0].spans[0].status.code = "STATUS_CODE_OK";
		const row = traceRows(request, "hex").tables[0].rows[0];
		expect(row.SpanKind).toBe("Server");
		expect(row.StatusCode).toBe("Ok");
	});

	it("counts what it cannot read as rejected rather than failing the batch", () => {
		const request = JSON.parse(JSON.stringify(traceRequest));
		request.resourceSpans[0].scopeSpans[0].spans.push(null, "junk");
		const outcome = traceRows(request, "hex");
		expect(outcome.rejected).toBe(2);
		expect(outcome.tables[0].rows).toHaveLength(1);
	});

	it("shapes a log record, falling back to the observed time", () => {
		const outcome = logRows(
			{
				resourceLogs: [
					{
						resource: { attributes: [{ key: "service.name", value: { stringValue: "dashful" } }] },
						schemaUrl: "https://opentelemetry.io/schemas/1.11.0",
						scopeLogs: [
							{
								scope: { name: "logger", attributes: [{ key: "s", value: { stringValue: "v" } }] },
								logRecords: [
									{
										observedTimeUnixNano: "1790220000123456789",
										severityNumber: "SEVERITY_NUMBER_INFO",
										severityText: "INFO",
										body: { kvlistValue: { values: [{ key: "msg", value: { stringValue: "hi" } }] } },
										attributes: [{ key: "k", value: { boolValue: false } }],
										traceId: TRACE_ID,
										spanId: SPAN_ID,
										flags: 257,
										eventName: "app.started",
									},
								],
							},
						],
					},
				],
			},
			"hex"
		);
		expect(outcome.tables[0].table).toBe(OTEL_TABLES.logs);
		expect(outcome.tables[0].rows[0]).toEqual({
			Timestamp: "2026-09-24 03:20:00.123456789",
			TraceId: TRACE_ID,
			SpanId: SPAN_ID,
			TraceFlags: 1,
			SeverityText: "INFO",
			SeverityNumber: 9,
			ServiceName: "dashful",
			Body: '{"msg":"hi"}',
			ResourceSchemaUrl: "https://opentelemetry.io/schemas/1.11.0",
			ResourceAttributes: { "service.name": "dashful" },
			ScopeSchemaUrl: "",
			ScopeName: "logger",
			ScopeVersion: "",
			ScopeAttributes: { s: "v" },
			LogAttributes: { k: "false" },
			EventName: "app.started",
		});
	});

	it("files each metric type in its own table", () => {
		const point = { timeUnixNano: "1790220000123456789", attributes: [] };
		const outcome = metricRows(
			{
				resourceMetrics: [
					{
						resource: { attributes: [{ key: "service.name", value: { stringValue: "dashful" } }] },
						scopeMetrics: [
							{
								scope: { name: "meter" },
								metrics: [
									{ name: "g", gauge: { dataPoints: [{ ...point, asDouble: 1.5 }] } },
									{
										name: "s",
										sum: {
											aggregationTemporality: "AGGREGATION_TEMPORALITY_CUMULATIVE",
											isMonotonic: true,
											dataPoints: [{ ...point, asInt: "7", exemplars: [{ timeUnixNano: "1790220000000000000", asDouble: 2, spanId: SPAN_ID, traceId: TRACE_ID }] }],
										},
									},
									{
										name: "h",
										histogram: {
											aggregationTemporality: 1,
											dataPoints: [{ ...point, count: "3", sum: 6, bucketCounts: ["1", "2", "0"], explicitBounds: [1, 5], min: 1, max: 4 }],
										},
									},
									{
										name: "e",
										exponentialHistogram: {
											aggregationTemporality: 2,
											dataPoints: [{ ...point, count: "18446744073709551615", scale: 1, zeroCount: "0", positive: { offset: 1, bucketCounts: ["1", "1"] } }],
										},
									},
									{ name: "q", summary: { dataPoints: [{ ...point, count: "9", sum: 10, quantileValues: [{ quantile: 0.5, value: 1 }] }] } },
									{ name: "unknown-kind" },
								],
							},
						],
					},
				],
			},
			"hex"
		);
		const tables = Object.fromEntries(outcome.tables.map((t) => [t.table, t.rows]));
		expect(Object.keys(tables).sort()).toEqual(
			[
				OTEL_TABLES.metricsGauge,
				OTEL_TABLES.metricsSum,
				OTEL_TABLES.metricsHistogram,
				OTEL_TABLES.metricsExponentialHistogram,
				OTEL_TABLES.metricsSummary,
			].sort()
		);
		expect(outcome.rejected).toBe(1);
		expect(tables[OTEL_TABLES.metricsGauge][0]).toMatchObject({ MetricName: "g", Value: 1.5, ServiceName: "dashful" });
		expect(tables[OTEL_TABLES.metricsSum][0]).toMatchObject({
			Value: 7,
			AggregationTemporality: 2,
			IsMonotonic: true,
			"Exemplars.SpanId": [SPAN_ID],
			"Exemplars.Value": [2],
		});
		expect(tables[OTEL_TABLES.metricsHistogram][0]).toMatchObject({
			Count: 3,
			BucketCounts: [1, 2, 0],
			ExplicitBounds: [1, 5],
			Min: 1,
			Max: 4,
			AggregationTemporality: 1,
		});
		// A counter past 2^53 stays exact as decimal text.
		expect(tables[OTEL_TABLES.metricsExponentialHistogram][0]).toMatchObject({
			Count: "18446744073709551615",
			PositiveOffset: 1,
			PositiveBucketCounts: [1, 1],
			NegativeBucketCounts: [],
		});
		expect(tables[OTEL_TABLES.metricsSummary][0]).toMatchObject({
			"ValueAtQuantiles.Quantile": [0.5],
			"ValueAtQuantiles.Value": [1],
		});
	});

	it("dispatches by signal", () => {
		expect(rowsFor("traces", {}, "hex")).toEqual({ tables: [], rejected: 0 });
		expect(rowsFor("logs", {}, "hex")).toEqual({ tables: [], rejected: 0 });
		expect(rowsFor("metrics", {}, "hex")).toEqual({ tables: [], rejected: 0 });
	});
});

describe("value rendering", () => {
	it("renders timestamps as DateTime64(9) in UTC, and the zero time for nothing", () => {
		expect(nanosToDateTime64("1790220000123456789")).toBe("2026-09-24 03:20:00.123456789");
		expect(nanosToDateTime64(1790220000000000000)).toBe("2026-09-24 03:20:00.000000000");
		expect(nanosToDateTime64(undefined)).toBe("1970-01-01 00:00:00.000000000");
		expect(nanosToDateTime64("not a number")).toBe("1970-01-01 00:00:00.000000000");
	});

	it("renders ids as lower-case hex from either encoding, and drops what is not an id", () => {
		expect(idToHex(TRACE_ID.toUpperCase(), "hex")).toBe(TRACE_ID);
		expect(idToHex(Buffer.from(TRACE_ID, "hex").toString("base64"), "base64")).toBe(TRACE_ID);
		expect(idToHex("not-hex!", "hex")).toBe("");
		expect(idToHex(undefined, "hex")).toBe("");
	});

	it("renders attribute values as pcommon.Value.AsString() would", () => {
		expect(anyValueToString({ stringValue: "x" })).toBe("x");
		expect(anyValueToString({ boolValue: true })).toBe("true");
		expect(anyValueToString({ intValue: "9007199254740993" })).toBe("9007199254740993");
		expect(anyValueToString({ doubleValue: 2 })).toBe("2");
		expect(anyValueToString({ doubleValue: 0.25 })).toBe("0.25");
		expect(anyValueToString({ bytesValue: "AQI=" })).toBe("AQI=");
		expect(anyValueToString({ arrayValue: { values: [{ doubleValue: 1.5 }] } })).toBe("[1.5]");
		expect(anyValueToString({})).toBe("");
		expect(attributesToMap([{ key: "", value: { stringValue: "dropped" } }, { key: "a", value: { intValue: 1 } }])).toEqual({
			a: "1",
		});
	});
});

describe("responses", () => {
	it("answers in the encoding the exporter used, with partial success when something was dropped", () => {
		expect(encodeOtlpResponse("traces", "json", null)).toEqual({ body: "{}", contentType: "application/json" });
		expect(JSON.parse(String(encodeOtlpResponse("logs", "json", { rejected: 2, errorMessage: "two" }).body))).toEqual({
			partialSuccess: { rejectedLogRecords: 2, errorMessage: "two" },
		});

		const proto = encodeOtlpResponse("metrics", "protobuf", { rejected: 3, errorMessage: "three" });
		expect(proto.contentType).toBe("application/x-protobuf");
		const type = protoRoot().lookupType("opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceResponse");
		const decoded = type.toObject(type.decode(proto.body as Uint8Array), { longs: Number });
		expect(decoded).toEqual({ partialSuccess: { rejectedDataPoints: 3, errorMessage: "three" } });

		expect((encodeOtlpResponse("traces", "protobuf", null).body as Uint8Array).length).toBe(0);
	});
});

describe("schema", () => {
	it("creates every required table plus the trace id lookup view, idempotently", () => {
		const queries = otelTableQueries();
		for (const table of REQUIRED_OTEL_TABLES) {
			expect(queries.some((q) => q.startsWith(`CREATE TABLE IF NOT EXISTS ${table} (`))).toBe(true);
		}
		expect(queries.some((q) => q.startsWith(`CREATE MATERIALIZED VIEW IF NOT EXISTS ${OTEL_TABLES.tracesTraceIdTsView}`))).toBe(
			true
		);
		// The view reads the traces table, so the table must come first.
		expect(queries.findIndex((q) => q.includes(OTEL_TABLES.tracesTraceIdTsView))).toBeGreaterThan(
			queries.findIndex((q) => q.startsWith(`CREATE TABLE IF NOT EXISTS ${OTEL_TABLES.traces} (`))
		);
	});

	it("keeps the collector's retention", () => {
		for (const query of otelTableQueries()) {
			if (query.startsWith("CREATE TABLE")) expect(query).toContain("toIntervalHour(730)");
		}
		expect(otelTableQueries(24)[0]).toContain("toIntervalHour(24)");
	});
});
