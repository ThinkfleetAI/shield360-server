import { MAX_FEED_DOCUMENT_BYTES } from "./document";
import { ingestPatchFeed, type IngestResult } from "./ingest";
import { patchFeedPublicKeys } from "./signature";

// SHIELD: virtual patching — the pull path for installs that do not receive
// publishes (self-hosted): fetch the signed feed from SHIELD360_PATCH_FEED_URL,
// verify, store. A plain GET with nothing identifying this install. Off
// unless both the URL and SHIELD360_PATCH_FEED_PUBLIC_KEY are set.

export const PATCH_FEED_URL_ENV = "SHIELD360_PATCH_FEED_URL";
export const PULL_TIMEOUT_MS = 10 * 1000;

type Env = Record<string, string | undefined>;
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type PullResult = { ran: false; reason: "no_url" | "no_key" | "invalid_url" } | { ran: true; error: "fetch_failed" | "too_large" | "malformed" } | { ran: true; result: IngestResult };

/** The feed URL when it is a usable http(s) URL without credentials; "invalid" when set but not one. */
export function patchFeedUrl(env: Env = process.env): URL | "invalid" | null {
	const raw = env[PATCH_FEED_URL_ENV]?.trim();
	if (!raw) return null;
	try {
		const url = new URL(raw);
		if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return "invalid";
		return url;
	} catch {
		return "invalid";
	}
}

/** Whether the pull is configured (both the URL and a readable key). */
export function patchFeedPullEnabled(env: Env = process.env): boolean {
	const url = patchFeedUrl(env);
	return !!url && url !== "invalid" && Array.isArray(patchFeedPublicKeys(env));
}

export async function pullPatchFeed(options: { env?: Env; fetchImpl?: FetchLike } = {}): Promise<PullResult> {
	const env = options.env ?? process.env;
	const url = patchFeedUrl(env);
	if (!url) return { ran: false, reason: "no_url" };
	if (url === "invalid") return { ran: false, reason: "invalid_url" };
	if (!Array.isArray(patchFeedPublicKeys(env))) return { ran: false, reason: "no_key" };
	let text: string;
	try {
		const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
		const response = await fetchImpl(url.toString(), {
			method: "GET",
			headers: { accept: "application/json" },
			cache: "no-store",
			credentials: "omit",
			redirect: "follow",
			signal: AbortSignal.timeout(PULL_TIMEOUT_MS),
		});
		if (!response.ok) return { ran: true, error: "fetch_failed" };
		if (Number(response.headers.get("content-length") || 0) > MAX_FEED_DOCUMENT_BYTES) return { ran: true, error: "too_large" };
		text = await response.text();
	} catch {
		return { ran: true, error: "fetch_failed" };
	}
	if (text.length > MAX_FEED_DOCUMENT_BYTES) return { ran: true, error: "too_large" };
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { ran: true, error: "malformed" };
	}
	return { ran: true, result: await ingestPatchFeed(value, "pull") };
}
