import { safeFetch, SourceResponseError, SsrfError, type SafeFetchOptions } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { parseJsonLines, parseList, parseStixBundle, parseStixObjects, type ParseResult } from "./parse";
import { builtinFeed, THREAT_INTEL_LIMITS as L, type FeedKind } from "./shared";

// SHIELD: threat intel — fetching a feed. Every request goes through
// safeFetch: https only, no credentials in the URL, every address the host
// resolves to (and every redirect's) refused when it is private, loopback,
// link-local or a cloud metadata address, a redirect never downgrades to
// http, the body is cut at maxFeedBytes and the request at fetchTimeoutMs.
// The credential is sent only to the feed's own origin (safeFetch drops it
// on a redirect elsewhere) and redacted from every error; what is stored or
// logged about a failure is a short code, never the response or the URL.

export type FeedCredential = { username?: string; password?: string; apiKey?: string };

export type FetchableFeed = { kind: FeedKind; url: string; collection: string; credential: FeedCredential | null; cursor: string | null };

export type FetchResult = ParseResult & { cursor: string | null };

export type Fetcher = <T = unknown>(url: string, options: SafeFetchOptions) => Promise<T>;

/** Why a fetch failed, as a code the screen explains. */
export type FetchFailure = "blocked_address" | "timeout" | "too_large" | "http_status" | "unreadable" | "network";

export class FeedFetchError extends Error {
	readonly code: FetchFailure;
	readonly status?: number;
	constructor(code: FetchFailure, status?: number) {
		super(code);
		this.code = code;
		this.status = status;
	}
}

export function failureOf(err: unknown): FeedFetchError {
	if (err instanceof FeedFetchError) return err;
	if (err instanceof SsrfError) return new FeedFetchError("blocked_address");
	if (err instanceof SourceResponseError) return new FeedFetchError("http_status", err.status);
	const message = err instanceof Error ? err.message : "";
	if (/timed out|abort/i.test(message)) return new FeedFetchError("timeout");
	if (/too large|exceed|maximum/i.test(message)) return new FeedFetchError("too_large");
	return new FeedFetchError("network");
}

function headersFor(feed: FetchableFeed, accept: string): Record<string, string> {
	const headers: Record<string, string> = { Accept: accept, "User-Agent": "Shield360-ThreatIntel/1.0" };
	const c = feed.credential;
	if (c?.username) headers.Authorization = `Basic ${Buffer.from(`${c.username}:${c.password ?? ""}`).toString("base64")}`;
	else if (c?.apiKey) headers.Authorization = `Bearer ${c.apiKey}`;
	return headers;
}

const secretsOf = (feed: FetchableFeed) => [feed.credential?.password, feed.credential?.apiKey].filter((v): v is string => !!v);

const textOf = (body: unknown): string => (typeof body === "string" ? body : body === undefined || body === null ? "" : JSON.stringify(body));

async function get(fetcher: Fetcher, url: string, feed: FetchableFeed, accept: string, sameOrigin = true): Promise<unknown> {
	try {
		return await fetcher(url, {
			headers: sameOrigin ? headersFor(feed, accept) : { Accept: accept },
			timeoutMs: L.fetchTimeoutMs,
			maxResponseBytes: L.maxFeedBytes,
			redactValues: secretsOf(feed),
		});
	} catch (err) {
		throw failureOf(err);
	}
}

/**
 * TAXII 2.1: GET {api root}collections/{id}/objects/, newest first from the
 * cursor (added_after), following `next` for at most taxiiPages pages.
 */
async function fetchTaxii(feed: FetchableFeed, fetcher: Fetcher, now: Date): Promise<FetchResult> {
	const base = new URL(`collections/${encodeURIComponent(feed.collection)}/objects/`, feed.url);
	if (base.origin !== new URL(feed.url).origin) throw new FeedFetchError("unreadable");
	const out: FetchResult = { indicators: [], skipped: 0, truncated: false, cursor: feed.cursor };
	let next: string | null = null;
	for (let page = 0; page < L.taxiiPages; page++) {
		const url = new URL(base.toString());
		url.searchParams.set("limit", "1000");
		if (feed.cursor) url.searchParams.set("added_after", feed.cursor);
		if (next) url.searchParams.set("next", next);
		const body = await get(fetcher, url.toString(), feed, "application/taxii+json;version=2.1");
		if (!body || typeof body !== "object") throw new FeedFetchError("unreadable");
		const envelope = body as Record<string, unknown>;
		const parsed = parseStixObjects(envelope.objects, now, L.indicatorsPerFeed - out.indicators.length);
		out.indicators.push(...parsed.indicators);
		out.skipped += parsed.skipped;
		if (parsed.newestAdded && (!out.cursor || parsed.newestAdded > out.cursor)) out.cursor = parsed.newestAdded;
		if (parsed.truncated || out.indicators.length >= L.indicatorsPerFeed) {
			out.truncated = true;
			break;
		}
		if (envelope.more !== true || typeof envelope.next !== "string" || envelope.next.length > 512) break;
		next = envelope.next;
	}
	return out;
}

/** Fetches and parses one feed. Throws FeedFetchError; never logs. */
export async function fetchFeed(feed: FetchableFeed, now: Date, fetcher: Fetcher = safeFetch): Promise<FetchResult> {
	if (feed.kind === "taxii") return fetchTaxii(feed, fetcher, now);
	let format: "csv" | "txt" | "jsonl" | "stix";
	let url = feed.url;
	if (feed.kind === "builtin") {
		const b = builtinFeed(feed.collection);
		if (!b) throw new FeedFetchError("unreadable");
		format = b.format;
		url = b.url;
	} else format = feed.kind;
	const body = await get(fetcher, url, feed, format === "jsonl" ? "application/x-ndjson, application/json, text/plain" : "text/csv, text/plain, application/json", feed.kind !== "builtin");
	// A JSON document at a CSV/TXT address is read as a STIX bundle when it is one.
	if (body && typeof body === "object" && Array.isArray((body as Record<string, unknown>).objects)) format = "stix";
	const text = textOf(body);
	const parsed = format === "jsonl" ? parseJsonLines(text) : format === "stix" ? parseStixBundle(text, now) : parseList(text, format);
	return { ...parsed, cursor: null };
}
