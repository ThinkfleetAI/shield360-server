import getMessage from "@/constants/messages";
// SHIELD: data retention — what is forwarded to the collector is the request
// with content the tenant does not store taken out.
import {
	MalformedOtlpError,
	decodeOtlp,
	decompress,
	encodeOtlpRequest,
	type OtlpSignal,
} from "@/lib/platform/otlp/decode";
import { applyContentPolicy } from "@/lib/platform/retention/apply";
// SHIELD: in-flight evaluation — registers the retention tap where ingest runs.
import "@/lib/platform/evaluation/in-flight/register";
// SHIELD: activity provenance — registers the record writer where ingest runs.
import "@/lib/platform/provenance/register";
import { contentPolicyFor } from "@/lib/platform/retention/store";
// SHIELD: log pipelines — the environment's own log processors, before retention.
import { applyLogPipeline } from "@/lib/platform/logs/pipeline/ingest";
// SHIELD: spam filters — the environment's rules drop noisy telemetry, before retention.
import { applySpamFilters } from "@/lib/platform/spam-filters/ingest";
// SHIELD: ingest caps — daily caps, sampling, label drops and the usage meter, after spam filters.
import { applyIngestControls } from "@/lib/ingest-controls/ingest";

// Passing an OTLP request through to the bundled OpenTelemetry Collector.
//
// Two authenticated entrances share this: enrolled machines with a collector
// token, and SDKs with an API key. Each decides who is allowed in; this is the
// part after that decision, which is the same for both — bound the body, hand
// it to the collector, and give the sender the collector's own answer so an
// OTLP client can read partial-success details.

export const OTLP_SIGNALS = new Set(["traces", "metrics", "logs"]);

/** Coding-agent traces carry prompt bodies, so this is roomier than a report needs. */
export const MAX_OTLP_BODY_BYTES = 16 * 1024 * 1024;

export function otlpURL(signal: string) {
	const base = (process.env.SHIELD360_COLLECTOR_OTLP_ENDPOINT || "http://127.0.0.1:4318").replace(
		/\/+$/,
		""
	);
	return `${base}/v1/${signal}`;
}

/**
 * The request body, bounded. Answers with the 413 to send when it is over the
 * limit, so both entrances refuse the same way.
 */
export async function readOtlpBody(
	request: Request,
	tooLarge: string
): Promise<{ body: ArrayBuffer; response?: undefined } | { body?: undefined; response: Response }> {
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > MAX_OTLP_BODY_BYTES) {
		return { response: Response.json({ err: tooLarge }, { status: 413 }) };
	}
	const body = await request.arrayBuffer();
	if (body.byteLength > MAX_OTLP_BODY_BYTES) {
		return { response: Response.json({ err: tooLarge }, { status: 413 }) };
	}
	return { body };
}

/**
 * Forward the request body for `signal` to the collector.
 *
 * Only the content type and encoding travel with it: whatever authenticated
 * the sender is for the platform, not the telemetry pipeline. The messages are
 * the caller's because the two entrances speak to different senders — a
 * machine's "collector report" is an SDK's "telemetry".
 */
export async function forwardToCollector(
	request: Request,
	signal: string,
	messages: { tooLarge: string; unavailable: string } = {
		tooLarge: getMessage().COLLECTOR_INGEST_TOO_LARGE,
		unavailable: getMessage().COLLECTOR_INGEST_UNAVAILABLE,
	}
): Promise<Response> {
	const read = await readOtlpBody(request, messages.tooLarge);
	if (read.response) return read.response;
	const body = read.body;

	return forwardBodyToCollector(
		body,
		signal,
		request.headers.get("content-type") || "application/x-protobuf",
		request.headers.get("content-encoding"),
		messages.unavailable
	);
}

/**
 * Forward an already-read body. Used when the platform has had to change the
 * request first (to take out what a person's collection level does not
 * allow), so what reaches the collector is the changed copy.
 */
export async function forwardBodyToCollector(
	body: ArrayBuffer | Uint8Array | string,
	signal: string,
	contentType: string,
	contentEncoding: string | null,
	unavailable: string
): Promise<Response> {
	try {
		const upstream = await fetch(otlpURL(signal), {
			method: "POST",
			headers: {
				"Content-Type": contentType,
				// An exporter that compressed its batch says so; the collector has to be told.
				...(contentEncoding ? { "Content-Encoding": contentEncoding } : {}),
			},
			body: body as BodyInit,
		});
		if (!upstream.ok) {
			return Response.json({ err: unavailable }, { status: 502 });
		}
		// OTLP/HTTP clients read the response body for partial-success details.
		const payload = await upstream.arrayBuffer();
		return new Response(payload, {
			status: 200,
			headers: {
				"Content-Type": upstream.headers.get("content-type") || contentType,
			},
		});
	} catch {
		return Response.json({ err: unavailable }, { status: 503 });
	}
}

/**
 * SHIELD: data retention. Decodes the request, lets `prepare` change it (a
 * person's collection levels), takes out the content `tenantId` does not
 * store, and forwards the result to the collector in the encoding it came in
 * (uncompressed). A payload that is not OTLP is refused with 400.
 */
export async function forwardRetainedToCollector(
	request: Request,
	signal: string,
	tenantId: string,
	messages: { tooLarge: string; unavailable: string; malformed: string },
	// SHIELD: may be async (OpenShell resends are looked up in Redis).
	prepare?: (decoded: Record<string, unknown>) => void | Promise<void>
): Promise<Response> {
	const read = await readOtlpBody(request, messages.tooLarge);
	if (read.response) return read.response;
	const policy = await contentPolicyFor(tenantId);
	let body: Uint8Array | string;
	let contentType: string;
	try {
		const decoded = decodeOtlp(
			signal as OtlpSignal,
			decompress(new Uint8Array(read.body), request.headers.get("content-encoding")),
			request.headers.get("content-type")
		);
		await prepare?.(decoded.request);
		if (signal === "logs") await applyLogPipeline(tenantId, decoded.request);
		await applySpamFilters(tenantId, signal as OtlpSignal, decoded.request); // SHIELD: spam filters
		await applyIngestControls(tenantId, signal as OtlpSignal, decoded.request, { markForCollector: true }); // SHIELD: ingest caps
		applyContentPolicy(signal as OtlpSignal, decoded.request, policy);
		if (decoded.format === "json") {
			body = JSON.stringify(decoded.request);
			contentType = "application/json";
		} else {
			body = encodeOtlpRequest(signal as OtlpSignal, decoded.request);
			contentType = "application/x-protobuf";
		}
	} catch (err) {
		if (err instanceof MalformedOtlpError) return Response.json({ err: messages.malformed }, { status: 400 });
		throw err;
	}
	return forwardBodyToCollector(body, signal, contentType, null, messages.unavailable);
}
