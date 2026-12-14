import { assertPublicUrl } from "@/lib/platform/connectors/datasource/http/safe-fetch";

// Outbound HTTP for gateway resources (wrapped APIs, document sources).
//
// Every hop — the request and each redirect — passes the SSRF check, so a
// resource cannot be steered at the cloud metadata endpoint or, unless it is
// allowed, at the network Shield360 runs in. Responses are read up to a limit.

export type NetworkPolicy = { allowHttp?: boolean; allowPrivateNetwork?: boolean };

export type GatewayResponse = {
	status: number;
	headers: Headers;
	body: Buffer;
	/** True when the body was cut at the limit. */
	truncated: boolean;
};

const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

export class GatewayHttpError extends Error {
	constructor(message: string, readonly status?: number) {
		super(message);
		this.name = "GatewayHttpError";
	}
}

async function readLimited(response: Response, maxBytes: number): Promise<{ body: Buffer; truncated: boolean }> {
	if (!response.body) return { body: Buffer.alloc(0), truncated: false };
	const reader = response.body.getReader();
	const chunks: Buffer[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > maxBytes) {
			chunks.push(Buffer.from(value.subarray(0, value.byteLength - (size - maxBytes))));
			await reader.cancel().catch(() => undefined);
			return { body: Buffer.concat(chunks), truncated: true };
		}
		chunks.push(Buffer.from(value));
	}
	return { body: Buffer.concat(chunks), truncated: false };
}

export async function gatewayFetch(
	rawUrl: string,
	init: RequestInit,
	policy: NetworkPolicy,
	options: { timeoutMs?: number; maxBytes?: number } = {}
): Promise<GatewayResponse> {
	let url = rawUrl;
	let requestInit = init;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	try {
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			await assertPublicUrl(url, policy);
			const response = await fetch(url, { ...requestInit, redirect: "manual", signal: controller.signal });
			if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
				const next = new URL(response.headers.get("location")!, url);
				// Credentials never follow a redirect to another origin: a download
				// link on a storage host is pre-authorised and must not receive the
				// caller's bearer token.
				if (next.origin !== new URL(url).origin) {
					const headers = new Headers(requestInit.headers);
					headers.delete("authorization");
					headers.delete("cookie");
					requestInit = { ...requestInit, headers };
				}
				url = next.href;
				// A redirect after a write becomes a read, as browsers do.
				if (response.status === 303 || ((response.status === 301 || response.status === 302) && requestInit.method !== "GET")) {
					requestInit = { ...requestInit, method: "GET", body: undefined };
				}
				continue;
			}
			const { body, truncated } = await readLimited(response, options.maxBytes ?? DEFAULT_MAX_BYTES);
			return { status: response.status, headers: response.headers, body, truncated };
		}
		throw new GatewayHttpError("Too many redirects.");
	} catch (error) {
		if ((error as Error).name === "AbortError") throw new GatewayHttpError("The request timed out.");
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

/** Parses a JSON response, or throws with the status and a short excerpt. */
export async function gatewayJson<T>(
	url: string,
	init: RequestInit,
	policy: NetworkPolicy,
	options: { timeoutMs?: number } = {}
): Promise<T> {
	// SHIELD: a caller that asks the vendor to wait longer than 30 s passes a longer timeout.
	const res = await gatewayFetch(url, init, policy, { maxBytes: 10 * 1024 * 1024, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
	const text = res.body.toString("utf8");
	if (res.status < 200 || res.status >= 300) {
		throw new GatewayHttpError(`HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
	}
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new GatewayHttpError("The response was not JSON.");
	}
}
