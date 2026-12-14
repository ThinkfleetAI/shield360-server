import type { IssueCode } from "./model";

// SHIELD: external firewalls — every call to a provider's API goes through
// here: spaced per firewall (a provider's rate limit is per account or zone,
// and a burst of blocks must not trip it), retried with backoff on throttling
// and on server errors, and given a timeout. Errors carry an issue code the
// settings page can explain in a plain sentence, plus a short sanitized
// detail (the provider's error code). Nothing here ever logs or returns a
// request header, a token or a response body.

export class ProviderError extends Error {
	constructor(
		readonly code: IssueCode,
		readonly retryable: boolean,
		readonly detail: string | null = null
	) {
		super(code);
		this.name = "ProviderError";
	}
}

/** A provider's error code or type, cut down to something safe to store and show. */
export function sanitizeDetail(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	const text = String(value)
		.replace(/[^A-Za-z0-9 ._:#-]/g, "")
		.trim()
		.slice(0, 120);
	return text || null;
}

export type HttpDeps = {
	fetch: typeof fetch;
	sleep: (ms: number) => Promise<void>;
	now: () => number;
};

export const liveHttpDeps: HttpDeps = {
	fetch: (input, init) => fetch(input, init),
	sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	now: () => Date.now(),
};

/** Minimum gap between two calls to one firewall's API: at most 5 calls a second. */
export const MIN_GAP_MS = 200;
export const MAX_ATTEMPTS = 4;
export const TIMEOUT_MS = 15_000;
const MAX_RETRY_WAIT_MS = 10_000;

const nextSlot = new Map<string, number>();

/** For tests: forget the per-firewall spacing. */
export function resetRateLimits() {
	nextSlot.clear();
}

async function takeSlot(key: string, deps: HttpDeps) {
	const now = deps.now();
	const at = Math.max(now, nextSlot.get(key) ?? 0);
	nextSlot.set(key, at + MIN_GAP_MS);
	if (nextSlot.size > 5000) nextSlot.clear();
	if (at > now) await deps.sleep(at - now);
}

export function codeForStatus(status: number): IssueCode {
	if (status === 401) return "auth_failed";
	if (status === 403) return "forbidden";
	if (status === 404) return "not_found";
	if (status === 409 || status === 412) return "conflict";
	if (status === 429) return "rate_limited";
	if (status >= 500) return "unavailable";
	return "rejected";
}

export type ProviderResponse = { status: number; body: unknown; text: string; headers: Headers };

export type ProviderRequest = {
	/** Spacing and retries are per key: one firewall. */
	limiterKey: string;
	url: string;
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	headers?: Record<string, string>;
	body?: string;
	/**
	 * Whether repeating the request is harmless. A request that is not (one
	 * that creates something) is only repeated after a 429, when the provider
	 * says it did nothing.
	 */
	idempotent: boolean;
	/** Signs each attempt (AWS signatures carry the time). */
	sign?: (headers: Record<string, string>) => Promise<Record<string, string>> | Record<string, string>;
	/** Status codes that are an answer rather than an error (a 404 for "nothing yet"). */
	accept?: number[];
	/** Reads the provider's own error code and decides the issue, when it says more than the status. */
	classify?: (status: number, body: unknown, text: string) => { code: IssueCode; retryable?: boolean; detail?: string | null } | null;
};

function retryAfterMs(headers: Headers, attempt: number): number {
	const header = headers.get("retry-after");
	const seconds = header ? Number(header) : NaN;
	if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
	return Math.min(500 * 2 ** attempt, MAX_RETRY_WAIT_MS);
}

/** One call, spaced, retried and timed out. Throws ProviderError for anything but success. */
export async function providerRequest(req: ProviderRequest, deps: HttpDeps = liveHttpDeps): Promise<ProviderResponse> {
	let lastError: ProviderError = new ProviderError("unavailable", true);
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
		await takeSlot(req.limiterKey, deps);
		const base = { ...(req.headers || {}) };
		if (req.body !== undefined && !Object.keys(base).some((k) => k.toLowerCase() === "content-type")) base["content-type"] = "application/json";
		const headers = req.sign ? await req.sign(base) : base;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
		let res: Response;
		try {
			res = await deps.fetch(req.url, { method: req.method, headers, body: req.body, signal: controller.signal, redirect: "error", cache: "no-store" });
		} catch {
			clearTimeout(timer);
			// Nothing came back: a creating request may or may not have landed,
			// so only a harmless one is repeated. The next sync reads first.
			lastError = new ProviderError("unavailable", true, "network");
			if (!req.idempotent) throw lastError;
			await deps.sleep(Math.min(500 * 2 ** attempt, MAX_RETRY_WAIT_MS));
			continue;
		}
		clearTimeout(timer);
		const text = await res.text().catch(() => "");
		let body: unknown = null;
		if (text) {
			try {
				body = JSON.parse(text);
			} catch {
				body = null;
			}
		}
		if ((res.status >= 200 && res.status < 300) || req.accept?.includes(res.status)) return { status: res.status, body, text, headers: res.headers };
		const classified = req.classify?.(res.status, body, text) ?? null;
		const code = classified?.code ?? codeForStatus(res.status);
		const retryable = classified?.retryable ?? (code === "rate_limited" || code === "unavailable");
		lastError = new ProviderError(code, retryable, classified?.detail ?? `HTTP ${res.status}`);
		const repeat = retryable && (req.idempotent || res.status === 429);
		if (!repeat || attempt === MAX_ATTEMPTS - 1) throw lastError;
		await deps.sleep(retryAfterMs(res.headers, attempt));
	}
	throw lastError;
}
