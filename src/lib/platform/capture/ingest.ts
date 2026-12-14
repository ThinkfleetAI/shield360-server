import { isValidTenantId, TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { CredentialCollector, type CredentialRef } from "@/lib/platform/capture/credentials";
import { type ContentCaptureSettings, shouldCapture, storesCredentials } from "@/lib/platform/capture/model";
import { capUtf8, isTextContentType, isTextLike, redactHeader, redactText, type RedactOptions } from "@/lib/platform/capture/redact";
import { capturePolicyFor } from "@/lib/platform/capture/store";
import { EDGE_CAPTURES_TABLE, MAX_CAPTURE_CONTENT_DAYS } from "@/lib/platform/capture/table";
import { maskedKinds } from "@/lib/platform/retention/model";
import { contentPolicyFor } from "@/lib/platform/retention/store";

// SHIELD: content capture — the ingest contract for captured request and
// response contents, and its enforcement.
//
// Contents arrive only through authenticated ingest: today Shield360 Edge's
// collector token (POST /api/collector/device/events, device kind "edge"),
// as records named EDGE_CAPTURE_EVENT. No other entrance writes them: the
// generic collector ingest does not know the record (it is not in
// collector/schema.ts), the device route takes it from Edge instances only,
// and OTLP ingest drops every attribute under `shield360.capture.`
// (retention/content.ts) so contents cannot reach otel_traces.
//
// The sender's own decisions are never trusted. Whatever Edge sent:
//   1. the environment's setting (capturePolicyFor: the organization's,
//      narrowed by the environment's override) decides whether the request is
//      kept at all: mode off keeps nothing; security_events only requests with
//      a rule match or a flagged client; sampled those plus the request ids
//      sampleHit picks; all every request;
//   2. bodies are cut again to the setting's cap, and bodies that are not
//      text keep their content type and size only;
//   3. credentials are split out of every header and body: with "Store
//      credentials" on they go to the credential store (credentials.ts) and
//      the contents keep `[kind:fp_xxxxxxxx]` plus a reference; with it off
//      they are scrubbed exactly as everywhere else;
//   4. personal data is masked as the Data retention setting asks.
// Nothing about a request or a credential is logged, here or on failure.
//
// ---------------------------------------------------------------------------
// The record, version 1. SDKs sending contents later use the same names; see
// the PR notes for what they need. Every key is optional unless marked.
//
//   name  "shield360.edge.capture"
//   time  ISO 8601, when the request arrived
//   attrs:
//     shield360.capture.version            "1"                       (required)
//     shield360.capture.request_id         Edge's request id         (required; 8-128 of [A-Za-z0-9._-])
//     shield360.capture.trace_id           32 hex, the request span's trace
//     shield360.capture.span_id            16 hex
//     shield360.capture.route              the route's name
//     shield360.capture.flagged            true when a rule matched or the client was flagged
//     shield360.capture.rules              comma-separated rule names that matched
//     shield360.capture.method             the HTTP method
//     shield360.capture.path               path and query as received (at most 2048 characters)
//     shield360.capture.status             the response status
//     shield360.capture.request.headers    JSON [[name, value], …] (at most 64; values at most 4096 characters)
//     shield360.capture.request.body       the body as text, already cut to the cap
//     shield360.capture.request.content_type
//     shield360.capture.request.size       the body's full size in bytes
//     shield360.capture.request.truncated  true when the body was cut
//     shield360.capture.request.omitted    "" | "binary" | "encoded" | "unread"
//     shield360.capture.response.*         the same for the response
// ---------------------------------------------------------------------------

export const EDGE_CAPTURE_EVENT = "shield360.edge.capture";
export const CAPTURE_ATTRIBUTE_PREFIX = "shield360.capture.";
export const CAPTURE_VERSION = "1";

const A = (k: string) => `${CAPTURE_ATTRIBUTE_PREFIX}${k}`;
export const CAPTURE_ATTRS = {
	version: A("version"),
	requestId: A("request_id"),
	traceId: A("trace_id"),
	spanId: A("span_id"),
	route: A("route"),
	flagged: A("flagged"),
	rules: A("rules"),
	method: A("method"),
	path: A("path"),
	status: A("status"),
} as const;
const side = (s: "request" | "response", k: string) => A(`${s}.${k}`);

export const MAX_CAPTURE_PATH = 2048;
export const MAX_CAPTURE_HEADERS = 64;
export const MAX_CAPTURE_HEADER_VALUE = 4096;
const MAX_RULES = 512;
const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const HEX16 = /^[0-9a-f]{16}$/;
const METHOD = /^[A-Z]{1,16}$/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;
const OMITTED = new Set(["", "binary", "encoded", "unread"]);

type Attrs = Record<string, unknown>;
const str = (v: unknown, max = 8192): string => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const bool = (v: unknown) => v === true || v === "true" || v === 1 || v === "1";
const uint = (v: unknown, max = Number.MAX_SAFE_INTEGER) => {
	const n = typeof v === "number" ? v : Number(str(v));
	return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : 0;
};

export type CapturedSide = { headers: [string, string][]; body: string; contentType: string; size: number; truncated: boolean; omitted: string };
export type CapturedRequest = {
	at: string;
	requestId: string;
	traceId: string;
	spanId: string;
	route: string;
	flagged: boolean;
	rules: string;
	method: string;
	path: string;
	status: number;
	request: CapturedSide;
	response: CapturedSide;
};

function headersOf(raw: unknown): [string, string][] {
	let list: unknown = raw;
	if (typeof raw === "string") {
		try {
			list = JSON.parse(raw);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(list)) return [];
	const out: [string, string][] = [];
	for (const pair of list) {
		if (out.length >= MAX_CAPTURE_HEADERS) break;
		if (!Array.isArray(pair) || pair.length !== 2) continue;
		const [name, value] = pair;
		if (typeof name !== "string" || !HEADER_NAME.test(name) || typeof value !== "string") continue;
		out.push([name.toLowerCase(), value.slice(0, MAX_CAPTURE_HEADER_VALUE)]);
	}
	return out;
}

function sideOf(attrs: Attrs, s: "request" | "response"): CapturedSide {
	const omitted = str(attrs[side(s, "omitted")], 16);
	return {
		headers: headersOf(attrs[side(s, "headers")]),
		body: str(attrs[side(s, "body")], 4 * 64 * 1024),
		contentType: str(attrs[side(s, "content_type")], 200),
		size: uint(attrs[side(s, "size")]),
		truncated: bool(attrs[side(s, "truncated")]),
		omitted: OMITTED.has(omitted) ? omitted : "",
	};
}

function timeOf(v: unknown): string {
	const d = new Date(str(v) || Date.now());
	return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/** One reported record as a captured request, or null when it is not one (wrong name, version or request id). */
export function parseCaptureEvent(event: { name?: unknown; time?: unknown; attrs?: unknown }): CapturedRequest | null {
	if (event?.name !== EDGE_CAPTURE_EVENT || !event.attrs || typeof event.attrs !== "object") return null;
	const attrs = event.attrs as Attrs;
	if (str(attrs[CAPTURE_ATTRS.version]) !== CAPTURE_VERSION) return null;
	const requestId = str(attrs[CAPTURE_ATTRS.requestId], 200);
	if (!REQUEST_ID.test(requestId)) return null;
	const traceId = str(attrs[CAPTURE_ATTRS.traceId], 64).toLowerCase();
	const spanId = str(attrs[CAPTURE_ATTRS.spanId], 32).toLowerCase();
	const method = str(attrs[CAPTURE_ATTRS.method], 16).toUpperCase();
	const status = uint(attrs[CAPTURE_ATTRS.status], 999);
	return {
		at: timeOf(event.time),
		requestId,
		traceId: HEX32.test(traceId) ? traceId : "",
		spanId: HEX16.test(spanId) ? spanId : "",
		route: str(attrs[CAPTURE_ATTRS.route], 128),
		flagged: bool(attrs[CAPTURE_ATTRS.flagged]),
		rules: str(attrs[CAPTURE_ATTRS.rules], MAX_RULES),
		method: METHOD.test(method) ? method : "",
		path: str(attrs[CAPTURE_ATTRS.path], MAX_CAPTURE_PATH),
		status: status >= 100 && status <= 599 ? status : 0,
		request: sideOf(attrs, "request"),
		response: sideOf(attrs, "response"),
	};
}

/** What is kept of one body under the setting: text only, cut to the cap, credentials split out, personal data masked. */
export function keptBody(s: CapturedSide, settings: ContentCaptureSettings, opts: RedactOptions): Pick<CapturedSide, "body" | "truncated" | "omitted"> {
	if (s.omitted) return { body: "", truncated: false, omitted: s.omitted };
	if (!s.body) return { body: "", truncated: s.truncated, omitted: "" };
	const text = s.contentType ? isTextContentType(s.contentType) : isTextLike(s.body);
	if (!text || !isTextLike(s.body)) return { body: "", truncated: false, omitted: "binary" };
	if (settings.bodyBytes <= 0) return { body: "", truncated: true, omitted: "" };
	const capped = capUtf8(s.body, settings.bodyBytes);
	return { body: redactText(capped.text, opts, "body"), truncated: s.truncated || capped.truncated, omitted: "" };
}

/** A request's contents as kept, still holding tokens (references are attached after the store is written). */
export function keptRequest(req: CapturedRequest, settings: ContentCaptureSettings, opts: RedactOptions) {
	const path = redactText(req.path, opts, "path");
	const headers = (s: CapturedSide) => s.headers.map(([name, value]) => [name, redactHeader(name, value, opts)] as [string, string]);
	return {
		...req,
		path,
		request: { ...req.request, headers: headers(req.request), ...keptBody(req.request, settings, opts) },
		response: { ...req.response, headers: headers(req.response), ...keptBody(req.response, settings, opts) },
	};
}

const chTime = (iso: string) => iso.slice(0, 23).replace("T", " ");
const chSeconds = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** Days contents are kept: the environment's trace period, never more than MAX_CAPTURE_CONTENT_DAYS. */
async function contentDays(tenantId: string): Promise<number> {
	try {
		const { configuredLogRetention } = await import("@/lib/platform/retention/store");
		const { hours } = await configuredLogRetention(tenantId);
		return Math.max(1, Math.min(MAX_CAPTURE_CONTENT_DAYS, Math.ceil(hours / 24)));
	} catch {
		return 30;
	}
}

export type CaptureIngestOutcome = { accepted: number; withheld: number; credentials: number };

type Insert = (rows: Record<string, string | number>[], tenantId: string) => Promise<void>;

async function clickhouseInsert(rows: Record<string, string | number>[], tenantId: string): Promise<void> {
	const { connectorDataCollector } = await import("@/lib/platform/common");
	const { err } = await connectorDataCollector(
		{ table: EDGE_CAPTURES_TABLE, values: rows, format: "JSONEachRow", clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 } },
		"insert",
		tenantId
	);
	// The message names the table, never a value.
	if (err) throw new Error(`Insert into ${EDGE_CAPTURES_TABLE} failed`);
}

/**
 * Applies the environment's setting to captured requests and writes what may
 * be kept. Records that are not captures, or that the setting does not keep,
 * are withheld (counted, not stored). Throws only when the write itself fails
 * (the sender keeps nothing on disk and drops the batch); the error never
 * carries contents.
 */
export async function ingestEdgeCaptures(
	{ events, tenantId, collectorId }: { events: { name?: unknown; time?: unknown; attrs?: unknown }[]; tenantId: string; collectorId: string },
	deps: { insert?: Insert; now?: Date } = {}
): Promise<CaptureIngestOutcome> {
	if (!isValidTenantId(tenantId)) throw new Error("Refusing to ingest captures without a tenant.");
	const outcome: CaptureIngestOutcome = { accepted: 0, withheld: 0, credentials: 0 };
	if (!events.length) return outcome;
	const { settings, fallback } = await capturePolicyFor(tenantId);
	if (fallback || settings.mode === "off") {
		outcome.withheld = events.length;
		return outcome;
	}
	const parsed: CapturedRequest[] = [];
	for (const event of events) {
		const req = parseCaptureEvent(event);
		if (req && shouldCapture(settings, { flagged: req.flagged && !!req.rules, requestId: req.requestId })) parsed.push(req);
		else outcome.withheld += 1;
	}
	if (!parsed.length) return outcome;

	const content = await contentPolicyFor(tenantId);
	const store = storesCredentials(settings);
	let key = "";
	if (store) {
		const { getGuardFingerprintKey } = await import("@/lib/platform/collector/policy");
		key = await getGuardFingerprintKey(tenantId).catch(() => "");
	}
	// Without a key nothing can be stored under a fingerprint: scrub instead.
	const collector = new CredentialCollector(tenantId, store && key ? "store" : "scrub", store && key ? key : content.credentials?.fingerprintKey || "");
	const opts: RedactOptions = { sink: collector.sink, maskKinds: content.fallback ? ["email", "phone", "ssn", "iban", "payment_card"] : maskedKinds(content.settings), piiKey: content.credentials?.fingerprintKey || null };
	const kept = parsed.map((req) => keptRequest(req, settings, opts));
	const refs: Map<string, CredentialRef> = collector.size ? await collector.flush(deps.now) : new Map();
	outcome.credentials = refs.size;

	const days = await contentDays(tenantId);
	const rows = kept.map((req) => {
		const text = JSON.stringify([req.path, req.request, req.response]);
		const used = Array.from(refs.values()).filter((r) => text.includes(r.token));
		const occurred = Date.parse(req.at);
		return {
			[TENANT_COLUMN]: tenantId,
			collector_id: collectorId,
			occurred_at: chTime(req.at),
			request_id: req.requestId,
			trace_id: req.traceId,
			span_id: req.spanId,
			route: req.route,
			flagged: req.flagged ? 1 : 0,
			rules: req.rules,
			method: req.method,
			path: req.path,
			status: req.status,
			request_headers: JSON.stringify(req.request.headers),
			request_body: req.request.body,
			request_content_type: req.request.contentType,
			request_size: req.request.size,
			request_truncated: req.request.truncated ? 1 : 0,
			request_omitted: req.request.omitted,
			response_headers: JSON.stringify(req.response.headers),
			response_body: req.response.body,
			response_content_type: req.response.contentType,
			response_size: req.response.size,
			response_truncated: req.response.truncated ? 1 : 0,
			response_omitted: req.response.omitted,
			credential_refs: used.length ? JSON.stringify(used) : "",
			expires_at: chSeconds((Number.isFinite(occurred) ? occurred : Date.now()) + days * 86_400_000),
		};
	});
	await (deps.insert ?? clickhouseInsert)(rows, tenantId);
	outcome.accepted = rows.length;
	return outcome;
}

/** Splits a device report into captures and everything else. */
export function splitCaptureEvents<T extends { name?: unknown }>(events: T[]): { captures: T[]; rest: T[] } {
	const captures: T[] = [];
	const rest: T[] = [];
	for (const e of events) (e?.name === EDGE_CAPTURE_EVENT ? captures : rest).push(e);
	return { captures, rest };
}
