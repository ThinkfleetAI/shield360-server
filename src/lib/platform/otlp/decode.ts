import { gunzipSync, inflateSync } from "node:zlib";
import type { Type } from "protobufjs/light";

import { protoRoot } from "./root";

// Reading an OTLP/HTTP export request, whichever way it was encoded.
//
// SDKs speak two encodings of the same messages: the TypeScript SDK sends
// OTLP/JSON, the Python and Go SDKs send protobuf. Both are decoded into the
// same plain objects — the camelCase field names of the OTLP JSON mapping —
// so that the code that turns them into rows never has to know which arrived.
//
// The protobuf definitions are opentelemetry-proto v1.11.0, compiled to the
// descriptor in descriptor.json. Only the three export requests are needed.

export type OtlpSignal = "traces" | "logs" | "metrics";

/**
 * How binary fields (trace and span ids) are represented in the decoded
 * objects: OTLP/JSON carries them as hex, the protobuf decoder as base64.
 */
export type IdEncoding = "hex" | "base64";

export type DecodedRequest = {
	request: Record<string, unknown>;
	ids: IdEncoding;
	format: "json" | "protobuf";
};

const REQUEST_TYPES: Record<OtlpSignal, string> = {
	traces: "opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest",
	logs: "opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest",
	metrics: "opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest",
};

const RESPONSE_TYPES: Record<OtlpSignal, string> = {
	traces: "opentelemetry.proto.collector.trace.v1.ExportTraceServiceResponse",
	logs: "opentelemetry.proto.collector.logs.v1.ExportLogsServiceResponse",
	metrics: "opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceResponse",
};

/** The field OTLP uses to count what a partial success left out, per signal. */
export const REJECTED_FIELD: Record<OtlpSignal, string> = {
	traces: "rejectedSpans",
	logs: "rejectedLogRecords",
	metrics: "rejectedDataPoints",
};

function lookup(name: string): Type {
	return protoRoot().lookupType(name);
}

export class MalformedOtlpError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MalformedOtlpError";
	}
}

/** The body's declared wire format, or a guess from its first byte. */
export function wireFormat(contentType: string | null, bytes: Uint8Array): "json" | "protobuf" {
	const declared = (contentType || "").split(";")[0].trim().toLowerCase();
	if (declared === "application/json") return "json";
	if (declared === "application/x-protobuf" || declared === "application/protobuf") {
		return "protobuf";
	}
	let i = 0;
	while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) {
		i += 1;
	}
	return bytes[i] === 0x7b ? "json" : "protobuf";
}

/** Undo the transfer compression an exporter may have applied. */
export function decompress(bytes: Uint8Array, contentEncoding: string | null): Uint8Array {
	const encoding = (contentEncoding || "").trim().toLowerCase();
	try {
		if (encoding === "gzip" || encoding === "x-gzip") return new Uint8Array(gunzipSync(bytes));
		if (encoding === "deflate") return new Uint8Array(inflateSync(bytes));
	} catch {
		throw new MalformedOtlpError(`The payload could not be decompressed as ${encoding}.`);
	}
	return bytes;
}

const RESOURCE_LISTS: Record<OtlpSignal, string> = {
	traces: "resourceSpans",
	logs: "resourceLogs",
	metrics: "resourceMetrics",
};

/**
 * Decode one export request. Throws MalformedOtlpError for anything that is
 * not a well-formed request for `signal`; a request with nothing in it is
 * well-formed and decodes to an empty one.
 */
export function decodeOtlp(
	signal: OtlpSignal,
	bytes: Uint8Array,
	contentType: string | null
): DecodedRequest {
	const format = wireFormat(contentType, bytes);

	if (format === "json") {
		let parsed: unknown;
		try {
			parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
		} catch {
			throw new MalformedOtlpError("The payload is not valid JSON.");
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new MalformedOtlpError("An OTLP/JSON request is a JSON object.");
		}
		const request = parsed as Record<string, unknown>;
		const list = request[RESOURCE_LISTS[signal]];
		if (list !== undefined && !Array.isArray(list)) {
			throw new MalformedOtlpError(`${RESOURCE_LISTS[signal]} must be an array.`);
		}
		return { request, ids: "hex", format };
	}

	const type = lookup(REQUEST_TYPES[signal]);
	let message;
	try {
		message = type.decode(bytes);
	} catch {
		throw new MalformedOtlpError("The payload is not a valid protobuf export request.");
	}
	// Strings for 64-bit integers: nanosecond timestamps do not fit a double.
	// Names for enums and base64 for bytes, which is the proto3 JSON mapping;
	// the row builder accepts the OTLP/JSON forms too.
	const request = type.toObject(message, {
		longs: String,
		enums: String,
		bytes: String,
		defaults: false,
		arrays: true,
		objects: true,
	}) as Record<string, unknown>;
	return { request, ids: "base64", format };
}

export type PartialSuccess = { rejected: number; errorMessage: string } | null;

/**
 * The response an OTLP/HTTP client expects, in the encoding it sent.
 *
 * Exporters read partial-success details from the body, so what was dropped
 * is reported there rather than in a status the client would treat as a
 * failed batch to retry.
 */
export function encodeOtlpResponse(
	signal: OtlpSignal,
	format: "json" | "protobuf",
	partial: PartialSuccess
): { body: Uint8Array | string; contentType: string } {
	const payload = partial
		? { partialSuccess: { [REJECTED_FIELD[signal]]: partial.rejected, errorMessage: partial.errorMessage } }
		: {};

	if (format === "json") {
		return { body: JSON.stringify(payload), contentType: "application/json" };
	}

	const type = lookup(RESPONSE_TYPES[signal]);
	const message = type.fromObject(payload);
	return { body: type.encode(message).finish(), contentType: "application/x-protobuf" };
}

/** Encode an export request; used by tests to produce protobuf payloads. */
export function encodeOtlpRequest(signal: OtlpSignal, request: Record<string, unknown>): Uint8Array {
	const type = lookup(REQUEST_TYPES[signal]);
	return type.encode(type.fromObject(request)).finish();
}
