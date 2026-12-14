import { enumNumber } from "./enums";
import { OTEL_TABLES } from "./schema";
import type { IdEncoding, OtlpSignal } from "./decode";

// Turning a decoded OTLP request into ClickHouse rows.
//
// One rule: a row here must be indistinguishable from the row the collector's
// ClickHouse exporter would have written for the same span, record or point.
// Each mapping below follows the exporter's (exporter_traces.go,
// exporter_logs.go, internal/metrics_*.go) — the same column names, the same
// string forms for kinds, codes and attribute values, the same choice of
// timestamp. Nothing is added and nothing is interpreted; that is the reader's
// job, and the reader was written against the exporter.

type Obj = Record<string, unknown>;
export type Row = Record<string, unknown>;

export type TableRows = { table: string; rows: Row[] };

export type RowsOutcome = {
	tables: TableRows[];
	/** Spans, log records or data points that could not be read as such. */
	rejected: number;
};

const ZERO_TIME = "1970-01-01 00:00:00.000000000";
const NANOS_PER_SECOND = BigInt(1_000_000_000);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function obj(value: unknown): Obj {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {};
}

function list(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return "";
}

function num(value: unknown): number {
	if (typeof value === "number") return Number.isFinite(value) ? value : 0;
	if (typeof value === "string" && value.trim()) {
		const n = Number(value);
		return Number.isFinite(n) ? n : 0;
	}
	return 0;
}

function bool(value: unknown): boolean {
	return value === true || value === "true";
}

function big(value: unknown): bigint {
	try {
		if (typeof value === "bigint") return value;
		if (typeof value === "number") return Number.isFinite(value) ? BigInt(Math.trunc(value)) : BigInt(0);
		if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
	} catch {
		// fall through
	}
	return BigInt(0);
}

/** A 64-bit unsigned counter as ClickHouse will accept it: a number when safe, else decimal text. */
function uint64(value: unknown): number | string {
	const n = big(value);
	if (n < BigInt(0)) return 0;
	return n <= MAX_SAFE ? Number(n) : n.toString();
}

/** Unix nanoseconds to a DateTime64(9) literal in UTC. */
export function nanosToDateTime64(value: unknown): string {
	const ns = big(value);
	if (ns <= BigInt(0)) return ZERO_TIME;
	const seconds = ns / NANOS_PER_SECOND;
	const fraction = ns % NANOS_PER_SECOND;
	const millis = Number(seconds) * 1000;
	if (!Number.isFinite(millis)) return ZERO_TIME;
	const date = new Date(millis);
	if (Number.isNaN(date.getTime())) return ZERO_TIME;
	return `${date.toISOString().slice(0, 19).replace("T", " ")}.${fraction.toString().padStart(9, "0")}`;
}

/** Trace and span ids as the exporter stores them: lower-case hex. */
export function idToHex(value: unknown, ids: IdEncoding): string {
	if (typeof value !== "string" || !value) return "";
	if (ids === "hex") {
		return /^[0-9a-fA-F]+$/.test(value) ? value.toLowerCase() : "";
	}
	try {
		return Buffer.from(value, "base64").toString("hex");
	} catch {
		return "";
	}
}

/** Doubles as the exporter renders them: integers without a fraction, the rest as JavaScript prints them. */
function formatDouble(value: number): string {
	if (Number.isInteger(value) && Math.abs(value) < 1e21) return value.toFixed(0);
	return String(value);
}

/**
 * An AnyValue as a string, the way pcommon.Value.AsString() renders it:
 * scalars plainly, bytes as base64, arrays and maps as JSON.
 */
export function anyValueToString(value: unknown): string {
	const v = obj(value);
	if ("stringValue" in v) return str(v.stringValue);
	if ("boolValue" in v) return bool(v.boolValue) ? "true" : "false";
	if ("intValue" in v) return big(v.intValue).toString();
	if ("doubleValue" in v) return formatDouble(num(v.doubleValue));
	if ("bytesValue" in v) return str(v.bytesValue);
	if ("arrayValue" in v) return JSON.stringify(anyValueToJson(v));
	if ("kvlistValue" in v) return JSON.stringify(anyValueToJson(v));
	return "";
}

function anyValueToJson(value: unknown): unknown {
	const v = obj(value);
	if ("stringValue" in v) return str(v.stringValue);
	if ("boolValue" in v) return bool(v.boolValue);
	if ("intValue" in v) {
		const n = big(v.intValue);
		return n >= -MAX_SAFE && n <= MAX_SAFE ? Number(n) : n.toString();
	}
	if ("doubleValue" in v) return num(v.doubleValue);
	if ("bytesValue" in v) return str(v.bytesValue);
	if ("arrayValue" in v) return list(obj(v.arrayValue).values).map(anyValueToJson);
	if ("kvlistValue" in v) {
		const out: Record<string, unknown> = {};
		for (const entry of list(obj(v.kvlistValue).values)) {
			const kv = obj(entry);
			out[str(kv.key)] = anyValueToJson(kv.value);
		}
		return out;
	}
	return null;
}

/** A KeyValue list as the Map(String, String) column the exporter writes. */
export function attributesToMap(value: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of list(value)) {
		const kv = obj(entry);
		const key = str(kv.key);
		if (!key) continue;
		out[key] = anyValueToString(kv.value);
	}
	return out;
}

function serviceNameOf(resourceAttributes: Record<string, string>): string {
	return resourceAttributes["service.name"] ?? "";
}

function scopeOf(value: unknown) {
	const scope = obj(value);
	return {
		name: str(scope.name),
		version: str(scope.version),
		attributes: attributesToMap(scope.attributes),
		droppedAttributesCount: num(scope.droppedAttributesCount),
	};
}

// --- traces -----------------------------------------------------------------

const SPAN_KINDS = ["Unspecified", "Internal", "Server", "Client", "Producer", "Consumer"];
const STATUS_CODES = ["Unset", "Ok", "Error"];

function spanKind(value: unknown): string {
	const n = enumNumber("opentelemetry.proto.trace.v1.Span.SpanKind", value);
	return SPAN_KINDS[n] ?? "Unspecified";
}

function statusCode(value: unknown): string {
	const n = enumNumber("opentelemetry.proto.trace.v1.Status.StatusCode", value);
	return STATUS_CODES[n] ?? "Unset";
}

export function traceRows(request: Obj, ids: IdEncoding): RowsOutcome {
	const rows: Row[] = [];
	let rejected = 0;

	for (const rs of list(request.resourceSpans)) {
		const resourceSpans = obj(rs);
		const resourceAttributes = attributesToMap(obj(resourceSpans.resource).attributes);
		const serviceName = serviceNameOf(resourceAttributes);

		for (const ss of list(resourceSpans.scopeSpans)) {
			const scopeSpans = obj(ss);
			const scope = scopeOf(scopeSpans.scope);

			for (const s of list(scopeSpans.spans)) {
				if (!s || typeof s !== "object") {
					rejected += 1;
					continue;
				}
				const span = obj(s);
				const start = big(span.startTimeUnixNano);
				const end = big(span.endTimeUnixNano);
				const duration = end > start ? end - start : BigInt(0);
				const status = obj(span.status);
				const events = list(span.events).map(obj);
				const links = list(span.links).map(obj);

				rows.push({
					Timestamp: nanosToDateTime64(start),
					TraceId: idToHex(span.traceId, ids),
					SpanId: idToHex(span.spanId, ids),
					ParentSpanId: idToHex(span.parentSpanId, ids),
					TraceState: str(span.traceState),
					SpanName: str(span.name),
					SpanKind: spanKind(span.kind),
					ServiceName: serviceName,
					ResourceAttributes: resourceAttributes,
					ScopeName: scope.name,
					ScopeVersion: scope.version,
					SpanAttributes: attributesToMap(span.attributes),
					Duration: uint64(duration),
					StatusCode: statusCode(status.code),
					StatusMessage: str(status.message),
					"Events.Timestamp": events.map((e) => nanosToDateTime64(e.timeUnixNano)),
					"Events.Name": events.map((e) => str(e.name)),
					"Events.Attributes": events.map((e) => attributesToMap(e.attributes)),
					"Links.TraceId": links.map((l) => idToHex(l.traceId, ids)),
					"Links.SpanId": links.map((l) => idToHex(l.spanId, ids)),
					"Links.TraceState": links.map((l) => str(l.traceState)),
					"Links.Attributes": links.map((l) => attributesToMap(l.attributes)),
				});
			}
		}
	}

	return { tables: rows.length ? [{ table: OTEL_TABLES.traces, rows }] : [], rejected };
}

// --- logs -------------------------------------------------------------------

export function logRows(request: Obj, ids: IdEncoding): RowsOutcome {
	const rows: Row[] = [];
	let rejected = 0;

	for (const rl of list(request.resourceLogs)) {
		const resourceLogs = obj(rl);
		const resourceAttributes = attributesToMap(obj(resourceLogs.resource).attributes);
		const serviceName = serviceNameOf(resourceAttributes);
		const resourceSchemaUrl = str(resourceLogs.schemaUrl);

		for (const sl of list(resourceLogs.scopeLogs)) {
			const scopeLogs = obj(sl);
			const scope = scopeOf(scopeLogs.scope);
			const scopeSchemaUrl = str(scopeLogs.schemaUrl);

			for (const r of list(scopeLogs.logRecords)) {
				if (!r || typeof r !== "object") {
					rejected += 1;
					continue;
				}
				const record = obj(r);
				// The exporter falls back to the observed time when the
				// record carries none of its own.
				const timestamp =
					big(record.timeUnixNano) > BigInt(0) ? record.timeUnixNano : record.observedTimeUnixNano;

				rows.push({
					Timestamp: nanosToDateTime64(timestamp),
					TraceId: idToHex(record.traceId, ids),
					SpanId: idToHex(record.spanId, ids),
					TraceFlags: num(record.flags) & 0xff,
					SeverityText: str(record.severityText),
					SeverityNumber:
						enumNumber("opentelemetry.proto.logs.v1.SeverityNumber", record.severityNumber) & 0xff,
					ServiceName: serviceName,
					Body: anyValueToString(record.body),
					ResourceSchemaUrl: resourceSchemaUrl,
					ResourceAttributes: resourceAttributes,
					ScopeSchemaUrl: scopeSchemaUrl,
					ScopeName: scope.name,
					ScopeVersion: scope.version,
					ScopeAttributes: scope.attributes,
					LogAttributes: attributesToMap(record.attributes),
					EventName: str(record.eventName),
				});
			}
		}
	}

	return { tables: rows.length ? [{ table: OTEL_TABLES.logs, rows }] : [], rejected };
}

// --- metrics ----------------------------------------------------------------

function pointValue(point: Obj): number {
	if ("asDouble" in point) return num(point.asDouble);
	if ("asInt" in point) return Number(big(point.asInt));
	return 0;
}

function exemplarColumns(value: unknown, ids: IdEncoding): Row {
	const exemplars = list(value).map(obj);
	return {
		"Exemplars.FilteredAttributes": exemplars.map((e) => attributesToMap(e.filteredAttributes)),
		"Exemplars.TimeUnix": exemplars.map((e) => nanosToDateTime64(e.timeUnixNano)),
		"Exemplars.Value": exemplars.map(pointValue),
		"Exemplars.SpanId": exemplars.map((e) => idToHex(e.spanId, ids)),
		"Exemplars.TraceId": exemplars.map((e) => idToHex(e.traceId, ids)),
	};
}

function temporality(value: unknown): number {
	return enumNumber("opentelemetry.proto.metrics.v1.AggregationTemporality", value);
}

export function metricRows(request: Obj, ids: IdEncoding): RowsOutcome {
	const byTable = new Map<string, Row[]>();
	let rejected = 0;
	const push = (table: string, row: Row) => {
		const rows = byTable.get(table) || [];
		rows.push(row);
		byTable.set(table, rows);
	};

	for (const rm of list(request.resourceMetrics)) {
		const resourceMetrics = obj(rm);
		const resourceAttributes = attributesToMap(obj(resourceMetrics.resource).attributes);
		const resourceSchemaUrl = str(resourceMetrics.schemaUrl);
		const serviceName = serviceNameOf(resourceAttributes);

		for (const sm of list(resourceMetrics.scopeMetrics)) {
			const scopeMetrics = obj(sm);
			const scope = scopeOf(scopeMetrics.scope);
			const scopeSchemaUrl = str(scopeMetrics.schemaUrl);

			for (const m of list(scopeMetrics.metrics)) {
				if (!m || typeof m !== "object") {
					rejected += 1;
					continue;
				}
				const metric = obj(m);
				const head = (point: Obj): Row => ({
					ResourceAttributes: resourceAttributes,
					ResourceSchemaUrl: resourceSchemaUrl,
					ScopeName: scope.name,
					ScopeVersion: scope.version,
					ScopeAttributes: scope.attributes,
					ScopeDroppedAttrCount: scope.droppedAttributesCount,
					ScopeSchemaUrl: scopeSchemaUrl,
					ServiceName: serviceName,
					MetricName: str(metric.name),
					MetricDescription: str(metric.description),
					MetricUnit: str(metric.unit),
					Attributes: attributesToMap(point.attributes),
					StartTimeUnix: nanosToDateTime64(point.startTimeUnixNano),
					TimeUnix: nanosToDateTime64(point.timeUnixNano),
				});

				if ("gauge" in metric) {
					for (const p of list(obj(metric.gauge).dataPoints)) {
						const point = obj(p);
						push(OTEL_TABLES.metricsGauge, {
							...head(point),
							Value: pointValue(point),
							Flags: num(point.flags),
							...exemplarColumns(point.exemplars, ids),
						});
					}
				} else if ("sum" in metric) {
					const sum = obj(metric.sum);
					for (const p of list(sum.dataPoints)) {
						const point = obj(p);
						push(OTEL_TABLES.metricsSum, {
							...head(point),
							Value: pointValue(point),
							Flags: num(point.flags),
							...exemplarColumns(point.exemplars, ids),
							AggregationTemporality: temporality(sum.aggregationTemporality),
							IsMonotonic: bool(sum.isMonotonic),
						});
					}
				} else if ("histogram" in metric) {
					const histogram = obj(metric.histogram);
					for (const p of list(histogram.dataPoints)) {
						const point = obj(p);
						push(OTEL_TABLES.metricsHistogram, {
							...head(point),
							Count: uint64(point.count),
							Sum: num(point.sum),
							BucketCounts: list(point.bucketCounts).map(uint64),
							ExplicitBounds: list(point.explicitBounds).map(num),
							...exemplarColumns(point.exemplars, ids),
							Flags: num(point.flags),
							Min: num(point.min),
							Max: num(point.max),
							AggregationTemporality: temporality(histogram.aggregationTemporality),
						});
					}
				} else if ("exponentialHistogram" in metric) {
					const histogram = obj(metric.exponentialHistogram);
					for (const p of list(histogram.dataPoints)) {
						const point = obj(p);
						const positive = obj(point.positive);
						const negative = obj(point.negative);
						push(OTEL_TABLES.metricsExponentialHistogram, {
							...head(point),
							Count: uint64(point.count),
							Sum: num(point.sum),
							Scale: num(point.scale),
							ZeroCount: uint64(point.zeroCount),
							PositiveOffset: num(positive.offset),
							PositiveBucketCounts: list(positive.bucketCounts).map(uint64),
							NegativeOffset: num(negative.offset),
							NegativeBucketCounts: list(negative.bucketCounts).map(uint64),
							...exemplarColumns(point.exemplars, ids),
							Flags: num(point.flags),
							Min: num(point.min),
							Max: num(point.max),
							AggregationTemporality: temporality(histogram.aggregationTemporality),
						});
					}
				} else if ("summary" in metric) {
					for (const p of list(obj(metric.summary).dataPoints)) {
						const point = obj(p);
						const quantiles = list(point.quantileValues).map(obj);
						push(OTEL_TABLES.metricsSummary, {
							...head(point),
							Count: uint64(point.count),
							Sum: num(point.sum),
							"ValueAtQuantiles.Quantile": quantiles.map((q) => num(q.quantile)),
							"ValueAtQuantiles.Value": quantiles.map((q) => num(q.value)),
							Flags: num(point.flags),
						});
					}
				} else {
					rejected += 1;
				}
			}
		}
	}

	return {
		tables: Array.from(byTable.entries()).map(([table, rows]) => ({ table, rows })),
		rejected,
	};
}

export function rowsFor(signal: OtlpSignal, request: Obj, ids: IdEncoding): RowsOutcome {
	switch (signal) {
		case "traces":
			return traceRows(request, ids);
		case "logs":
			return logRows(request, ids);
		case "metrics":
			return metricRows(request, ids);
	}
}
