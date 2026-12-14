import getMessage from "@/constants/messages";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import { checkTelemetryIngest, fairUseResponse } from "@/lib/billing/fair-use";
import { ingestOtlp, otlpResponse } from "@/lib/platform/otlp/write";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { isBrowserKey, looksLikeSecretKey } from "./keys";
import { originAllowed } from "./origins";
import { sanitizeBrowserRequest, type SanitizeSummary } from "./sanitize";
import { findActiveKey, touchKey, type ActiveKey } from "./store";
// SHIELD: web analytics — page views and identity links from the same export.
import { extractPageViews, type PageViewRow, type LinkRow } from "@/lib/platform/web-analytics/extract";
import { countryFrom, ipStorageFor } from "@/lib/platform/web-analytics/privacy";
import { writeWebAnalytics } from "@/lib/platform/web-analytics/write";

// SHIELD: browser monitoring (RUM) — the browser entrance:
//
//   POST /api/browser-ingest/v1/{traces,logs}?key=<public browser key>
//
// Called from customers' pages by the Web SDK, so it reads no session and
// takes no secret: the credential is a public browser key, the Origin header
// must be on that key's allow-list (CORS answers only for allowed origins,
// without credentials), and a secret API key, in the query or an
// Authorization header, is refused outright so a key pasted into a page by
// mistake is never accepted. Rate limited per address and per key, body
// capped, OTLP/JSON only (what the SDK sends, as text/plain so a closing
// page's sendBeacon needs no preflight).
//
// Where it lands is decided by the key: the key's own environment, into the
// same traces and logs tables as server telemetry, marked
// shield360.source=browser (sanitize.ts), after the environment's data
// retention applies (ingestOtlp).

export const BROWSER_SIGNALS = new Set(["traces", "logs"]);
export const MAX_BROWSER_BODY_BYTES = 256 * 1024;

const env = (name: string, fallback: number) => {
	const n = Number(process.env[name]);
	return Number.isInteger(n) && n > 0 ? n : fallback;
};
/** Per visitor address: a page sends a batch every few seconds at most. */
export const perAddressPerMinute = () => env("SHIELD360_INGEST_BROWSER_PER_ADDRESS_PER_MINUTE", 120);
/** Per key: every visitor of the site together. */
export const perKeyPerMinute = () => env("SHIELD360_INGEST_BROWSER_PER_KEY_PER_MINUTE", 6000);

type Refusal = "not_found" | "secret_key_refused" | "authorization_not_accepted" | "invalid_key" | "unknown_key" | "origin_not_allowed" | "rate_limited" | "too_large" | "malformed" | "unsupported_encoding" | "not_routable";

function refuse(code: Refusal, status: number, headers: Record<string, string> = {}): Response {
	const m = getMessage();
	const messages: Record<Refusal, string> = {
		not_found: m.MALFORMED_INPUTS,
		secret_key_refused: m.BROWSER_INGEST_SECRET_REFUSED,
		authorization_not_accepted: m.BROWSER_INGEST_AUTHORIZATION_REFUSED,
		invalid_key: m.BROWSER_INGEST_INVALID_KEY,
		unknown_key: m.BROWSER_INGEST_UNKNOWN_KEY,
		origin_not_allowed: m.BROWSER_INGEST_ORIGIN_REFUSED,
		rate_limited: m.BROWSER_INGEST_RATE_LIMITED,
		too_large: m.INGEST_TOO_LARGE,
		malformed: m.INGEST_MALFORMED,
		unsupported_encoding: m.INGEST_MALFORMED,
		not_routable: m.INGEST_KEY_NOT_ROUTABLE,
	};
	return Response.json({ error: code, err: messages[code] }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** CORS headers for an allowed origin; never a wildcard, never credentials. */
export function corsHeaders(origin: string): Record<string, string> {
	return {
		"Access-Control-Allow-Origin": origin,
		"Access-Control-Allow-Methods": "POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type",
		"Access-Control-Max-Age": "600",
		Vary: "Origin",
	};
}

type Checked = { key: ActiveKey; origin: string } | { response: Response };

/** The checks preflight and POST share: no secret, a valid live key, an allowed origin. */
async function checkCaller(request: Request): Promise<Checked> {
	const url = new URL(request.url);
	const keyParam = url.searchParams.get("key");
	const authorization = request.headers.get("authorization");
	if (looksLikeSecretKey(keyParam) || (authorization && looksLikeSecretKey(authorization.replace(/^Bearer\s+/i, "")))) return { response: refuse("secret_key_refused", 401) };
	if (authorization) return { response: refuse("authorization_not_accepted", 401) };
	if (!isBrowserKey(keyParam)) return { response: refuse("invalid_key", 401) };
	const key = await findActiveKey(keyParam);
	if (!key) return { response: refuse("unknown_key", 401) };
	const origin = request.headers.get("origin");
	if (!origin || !originAllowed(origin, key.origins)) return { response: refuse("origin_not_allowed", 403) };
	return { key, origin };
}

async function limited(name: string, limit: number): Promise<number | null> {
	const result = await getLimiter().consume(name, limit, 60_000);
	return result.allowed ? null : Math.max(1, Math.ceil(result.resetMs / 1000));
}

export async function browserPreflight(request: Request, signal: string): Promise<Response> {
	if (!BROWSER_SIGNALS.has(signal)) return refuse("not_found", 404);
	const checked = await checkCaller(request);
	if ("response" in checked) return checked.response;
	return new Response(null, { status: 204, headers: corsHeaders(checked.origin) });
}

/** Reads the body up to the cap; null when it is larger. */
async function readCapped(request: Request): Promise<Uint8Array | null> {
	const declared = Number(request.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > MAX_BROWSER_BODY_BYTES) return null;
	const reader = request.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_BROWSER_BODY_BYTES) {
			await reader.cancel().catch(() => undefined);
			return null;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.byteLength;
	}
	return out;
}

/** The body as an OTLP/JSON export object for `signal`, or null when it is not one. */
export function parseExport(bytes: Uint8Array, signal: "traces" | "logs"): Record<string, unknown> | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	const list = (parsed as Record<string, unknown>)[signal === "traces" ? "resourceSpans" : "resourceLogs"];
	return Array.isArray(list) ? (parsed as Record<string, unknown>) : null;
}

export async function browserIngest(request: Request, signal: string): Promise<Response> {
	const m = getMessage();
	if (!BROWSER_SIGNALS.has(signal)) return refuse("not_found", 404);
	const s = signal as "traces" | "logs";

	// Per address first: it costs no database read.
	const address = clientAddress(request.headers) || "unknown";
	const addressWait = await limited(`ingest:browser:addr:${address}`, perAddressPerMinute());
	if (addressWait) return refuse("rate_limited", 429, { "Retry-After": String(addressWait) });

	const checked = await checkCaller(request);
	if ("response" in checked) return checked.response;
	const { key, origin } = checked;
	const cors = corsHeaders(origin);

	const keyWait = await limited(`ingest:browser:key:${key.id}`, perKeyPerMinute());
	if (keyWait) return refuse("rate_limited", 429, { ...cors, "Retry-After": String(keyWait) });

	const encoding = (request.headers.get("content-encoding") || "identity").trim().toLowerCase();
	if (encoding !== "identity") return refuse("unsupported_encoding", 400, cors);
	const bytes = await readCapped(request);
	if (!bytes) return refuse("too_large", 413, cors);
	if (!parseExport(bytes, s)) return refuse("malformed", 400, cors);

	// The tenant comes from the key, never from the payload.
	const database = await getDBConfigByIdInternal({ id: key.databaseConfigId });
	if (!database) return refuse("not_routable", 403, cors);
	const overAllowance = await checkTelemetryIngest(database);
	if (overAllowance) return withHeaders(fairUseResponse(overAllowance, m.FAIR_USE_TELEMETRY_REFUSED), cors);

	let summary: SanitizeSummary = { kept: 0, dropped: 0 };
	let analytics: { views: PageViewRow[]; links: LinkRow[] } | null = null;
	const outcome = await ingestOtlp({
		signal: s,
		bytes,
		contentType: "application/json",
		databaseConfigId: database.id,
		narrow: async (decoded) => {
			summary = sanitizeBrowserRequest(s, decoded, { keyId: key.id, queryParams: key.queryParams });
			// SHIELD: web analytics — from what the sanitizer kept, before retention runs.
			if (s === "traces") {
				analytics = extractPageViews(decoded, {
					databaseConfigId: database.id,
					projectId: String((database as { projectId?: unknown }).projectId ?? ""),
					address: clientAddress(request.headers),
					ipStorage: await ipStorageFor(database.id),
					country: countryFrom(request.headers),
				});
			}
		},
	});
	touchKey(key.id);
	const rows = analytics as { views: PageViewRow[]; links: LinkRow[] } | null;
	if (outcome.ok && rows && rows.views.length) void writeWebAnalytics(database.id, rows);
	const response = otlpResponse(s, outcome, { malformed: m.INGEST_MALFORMED, unavailable: m.INGEST_UNAVAILABLE }, summary.dropped ? { rejected: summary.dropped, errorMessage: m.BROWSER_INGEST_DROPPED(summary.dropped) } : null);
	return withHeaders(response, cors);
}

/** The same answer with the CORS headers added (the body is passed on, not read). */
function withHeaders(response: Response, headers: Record<string, string>): Response {
	const merged = new Headers(response.headers);
	for (const [k, v] of Object.entries(headers)) merged.set(k, v);
	return new Response(response.body, { status: response.status, headers: merged });
}
