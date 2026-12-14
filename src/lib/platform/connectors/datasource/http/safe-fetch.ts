/**
 * SSRF-safe server-side fetch for user-supplied observability endpoints
 * (Prometheus, Loki, Tempo, Grafana, Jaeger, Victoria, Datadog, New Relic).
 *
 * Enforces rule F4: never treat URLs as strings, only allow http/https, reject
 * `javascript:`/`data:` and credentials-in-URL. By default, private / loopback
 * / link-local ranges are blocked. Self-hosted OSS backends (Tempo/Loki/…)
 * may explicitly opt in via `allowPrivateNetwork` so in-cluster RFC1918 endpoints work;
 * cloud metadata endpoints stay blocked even then. DNS lookup and fetch are
 * injectable so this is unit-testable without real network access.
 */

import net from "net";
import { promises as dns } from "dns";
import getMessage from "@/constants/messages";
import {
	isEnabledSetting,
	normalizeDatasourceEndpointUrl,
	rewriteLoopbackEndpointForDocker,
} from "./endpoint-url";
import { withRetry, withSourceConcurrency, type RetryOptions } from "./limits";

export type LookupFn = (hostname: string) => Promise<{ address: string }[]>;

/** HTTP error carrying the vendor response status so retry can classify it. */
export class SourceResponseError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "SourceResponseError";
		this.status = status;
	}
}

/** Always blocked — cloud instance-metadata SSRF targets. */
const METADATA_HOSTNAMES = new Set([
	"metadata.google.internal",
	"metadata.goog",
	"169.254.169.254",
	"metadata.azure.com",
	"instance-data",
]);

/** Loopback hostnames: blocked unless `allowPrivateNetwork` is set. */
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1"]);

/** HTTP redirect status codes we follow manually (with per-hop re-validation). */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Cap on manually-followed redirects to avoid loops. */
const MAX_REDIRECTS = 5;

/** Classify an IP (v4 or v6) as private / loopback / link-local / unspecified. */
export function isPrivateAddress(ip: string): boolean {
	const version = net.isIP(ip);
	if (version === 4) {
		const p = ip.split(".").map(Number);
		if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
		if (p[0] === 127) return true; // loopback
		if (p[0] === 10) return true; // private
		if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true; // private
		if (p[0] === 192 && p[1] === 168) return true; // private
		if (p[0] === 169 && p[1] === 254) return true; // link-local
		if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
		if (p[0] === 0) return true; // unspecified / this-network
		// SHIELD: special-purpose ranges a public endpoint never uses.
		if (p[0] === 192 && p[1] === 0 && p[2] === 0) return true; // 192.0.0.0/24 IETF protocol assignments
		if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true; // 198.18.0.0/15 benchmarking
		if (p[0] >= 224 && p[0] <= 239) return true; // 224.0.0.0/4 multicast
		if (p[0] >= 240) return true; // 240.0.0.0/4 reserved, and 255.255.255.255 broadcast
		return false;
	}
	if (version === 6) {
		const groups = expandIPv6(ip);
		if (!groups) return true;
		if (groups.slice(0, 7).every((g) => g === 0) && groups[7] <= 1) return true; // loopback / unspecified
		if ((groups[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
		if ((groups[0] & 0xffc0) === 0xfec0) return true; // site-local fec0::/10 (deprecated)
		if ((groups[0] & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
		if ((groups[0] & 0xff00) === 0xff00) return true; // SHIELD: multicast ff00::/8
		return embeddedIPv4Addresses(ip).some((v4) => isPrivateAddress(v4));
	}
	// Not an IP literal.
	return false;
}

/**
 * IPv4 address embedded in an IPv4-mapped (::ffff:0:0/96), IPv4-translated
 * (::ffff:0:0:0/96), NAT64 (64:ff9b::/96), 6to4 (2002::/16) or Teredo
 * (2001::/32) IPv6 literal. WHATWG URL parsing rewrites
 * [::ffff:169.254.169.254] to the hex form ::ffff:a9fe:a9fe, so both the
 * dotted and the hex spellings must decode to the same IPv4 address. For
 * Teredo this is the client address, the host the tunnel delivers to.
 */
export function embeddedIPv4(ip: string): string | null {
	return embeddedIPv4Addresses(ip)[0] ?? null;
}

/**
 * Every IPv4 address an IPv6 literal carries: one for the translation and
 * tunnelling prefixes, two for Teredo (the client, de-obfuscated, then the
 * server). An address is as internal as any IPv4 address it carries.
 */
export function embeddedIPv4Addresses(ip: string): string[] {
	// SHIELD: decode from the eight 16-bit groups rather than matching text,
	// so every spelling (compressed, fully expanded, dotted or hex tail) of
	// the same address is classified the same way.
	const groups = expandIPv6(ip);
	if (!groups) return [];
	const v4 = (hi: number, lo: number) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join(".");
	const tail = () => v4(groups[6], groups[7]);
	const zero = (from: number, to: number) => groups.slice(from, to).every((g) => g === 0);
	// ::ffff:a.b.c.d (IPv4-mapped)
	if (zero(0, 5) && groups[5] === 0xffff) return [tail()];
	// ::ffff:0:a.b.c.d (IPv4-translated)
	if (zero(0, 4) && groups[4] === 0xffff && groups[5] === 0) return [tail()];
	// 64:ff9b::a.b.c.d (NAT64 well-known prefix)
	if (groups[0] === 0x64 && groups[1] === 0xff9b && zero(2, 6)) return [tail()];
	// 64:ff9b:1::/48 (local-use NAT64; RFC 8215), IPv4 in the last 32 bits.
	if (groups[0] === 0x64 && groups[1] === 0xff9b && groups[2] === 1) return [tail()];
	// SHIELD: 2002:aabb:ccdd::/48 (6to4; RFC 3056), IPv4 in bits 16-47.
	if (groups[0] === 0x2002) return [v4(groups[1], groups[2])];
	// SHIELD: 2001:0:ssss:ssss:flags:port:cccc:cccc (Teredo; RFC 4380). The
	// client address is stored with every bit inverted; the server follows the prefix.
	if (groups[0] === 0x2001 && groups[1] === 0) {
		return [v4(groups[6] ^ 0xffff, groups[7] ^ 0xffff), v4(groups[2], groups[3])];
	}
	// ::a.b.c.d (deprecated IPv4-compatible), but not :: or ::1.
	if (zero(0, 6) && (groups[6] !== 0 || groups[7] > 1)) return [tail()];
	return [];
}

/** The eight 16-bit groups of an IPv6 literal, or null when it is not one. */
function expandIPv6(ip: string): number[] | null {
	let text = ip.toLowerCase().replace(/^\[|\]$/g, "");
	const zone = text.indexOf("%");
	if (zone >= 0) text = text.slice(0, zone);
	if (net.isIP(text) !== 6) return null;
	// A dotted IPv4 tail becomes two hex groups.
	const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
	if (dotted) {
		const p = dotted[2].split(".").map(Number);
		text = `${dotted[1]}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
	}
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(":") : [];
	const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const missing = 8 - head.length - rest.length;
	if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
	const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest].map((g) =>
		parseInt(g, 16)
	);
	return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
		? groups
		: null;
}

export class SsrfError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SsrfError";
	}
}

export interface AssertUrlOptions {
	/** Permit plain http (self-hosted OSS backends). Default false (https only). */
	allowHttp?: boolean;
	/**
	 * Permit RFC1918 / loopback / ULA targets for self-hosted observability
	 * stacks living next to Shield360. Default false. Cloud metadata endpoints
	 * (169.254.169.254, metadata.google.internal, …) stay blocked either way.
	 */
	allowPrivateNetwork?: boolean;
	/** Injectable DNS resolver for tests. */
	lookup?: LookupFn;
}

/**
 * Network options for self-hosted OSS backends. Plain HTTP and private-network
 * access are explicit connector settings; permissive defaults are unsafe for
 * multi-tenant deployments.
 */
export function selfHostedNetworkOptions(
	settings: Record<string, unknown> = {}
): Pick<AssertUrlOptions, "allowHttp" | "allowPrivateNetwork"> {
	return {
		// Default on for self-hosted OSS backends unless explicitly disabled.
		allowHttp: settings.allowHttp !== false && settings.allowHttp !== "false",
		allowPrivateNetwork: isEnabledSetting(settings.allowPrivateNetwork),
	};
}

const defaultLookup: LookupFn = async (hostname) => {
	const results = await dns.lookup(hostname, { all: true });
	return results.map((r) => ({ address: r.address }));
};

/**
 * Validate a user-supplied URL for outbound fetch. Throws `SsrfError` on any
 * violation. Returns the parsed URL when safe.
 *
 * Residual note (DNS rebinding): Node's global `fetch` re-resolves DNS at
 * connect time, so a hostname that passes here could rebind to a private
 * address before the socket opens (TOCTOU). `safeFetch` re-runs this check on
 * every redirect hop, but airtight protection needs the connection pinned to
 * the address validated here. SHIELD: that is not done in-process: pinning
 * means an undici dispatcher with its own `connect.lookup`, and Next.js's
 * patched `fetch` with Node's bundled undici does not reliably accept a
 * dispatcher from the npm `undici` package. Use network egress control (an
 * egress proxy or a NetworkPolicy denying private ranges and the metadata
 * address) where tenants can configure endpoints.
 */
export async function assertPublicUrl(
	rawUrl: string,
	options: AssertUrlOptions = {}
): Promise<URL> {
	let url: URL;
	try {
		url = new URL(normalizeDatasourceEndpointUrl(rawUrl));
	} catch {
		throw new SsrfError("Invalid URL");
	}

	const messages = getMessage();
	const allowedProtocols = options.allowHttp
		? new Set(["http:", "https:"])
		: new Set(["https:"]);
	if (!allowedProtocols.has(url.protocol)) {
		throw new SsrfError(
			`Protocol "${url.protocol}" is not allowed for this data source`
		);
	}

	if (url.username || url.password) {
		throw new SsrfError("Credentials must not be embedded in the URL");
	}

	const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (METADATA_HOSTNAMES.has(hostname)) {
		throw new SsrfError(`Host "${hostname}" is not allowed`);
	}
	if (!options.allowPrivateNetwork && LOOPBACK_HOSTNAMES.has(hostname)) {
		throw new SsrfError(messages.DATA_SOURCE_PRIVATE_NETWORK_BLOCKED(hostname));
	}

	const allowPrivate = !!options.allowPrivateNetwork;

	// Literal IP host: validate directly.
	if (net.isIP(hostname)) {
		// Link-local / cloud metadata range stays blocked even with private allow.
		if (isCloudMetadataAddress(hostname)) {
			throw new SsrfError(`Host "${hostname}" is not allowed`);
		}
		if (!allowPrivate && isPrivateAddress(hostname)) {
			throw new SsrfError(messages.DATA_SOURCE_PRIVATE_NETWORK_BLOCKED(hostname));
		}
		return url;
	}

	// Hostname: resolve and validate every returned address.
	const lookup = options.lookup || defaultLookup;
	let addresses: { address: string }[];
	try {
		addresses = await lookup(hostname);
	} catch {
		throw new SsrfError(`Could not resolve host "${hostname}"`);
	}
	if (addresses.length === 0) {
		throw new SsrfError(`Host "${hostname}" did not resolve to any address`);
	}
	for (const { address } of addresses) {
		if (isCloudMetadataAddress(address)) {
			throw new SsrfError(
				`Host "${hostname}" resolves to a cloud metadata address`
			);
		}
		if (!allowPrivate && isPrivateAddress(address)) {
			throw new SsrfError(messages.DATA_SOURCE_PRIVATE_NETWORK_BLOCKED(hostname));
		}
	}

	return url;
}

/** Cloud metadata / link-local IPs that must never be reachable via SSRF. */
export function isCloudMetadataAddress(ip: string): boolean {
	const version = net.isIP(ip);
	if (version === 4) {
		const p = ip.split(".").map(Number);
		if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
		// AWS/GCP/Azure link-local metadata
		if (p[0] === 169 && p[1] === 254) return true;
		return false;
	}
	if (version === 6) {
		const groups = expandIPv6(ip);
		if (!groups) return true;
		// AWS instance metadata over IPv6 (fd00:ec2::254).
		if (groups.join(":") === [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254].join(":")) return true;
		return embeddedIPv4Addresses(ip).some((v4) => isCloudMetadataAddress(v4));
	}
	return false;
}

export interface SafeFetchOptions extends AssertUrlOptions {
	method?: string;
	headers?: Record<string, string>;
	body?: string;
	/** Request timeout in ms. Default 15000. */
	timeoutMs?: number;
	/**
	 * Max response body size in bytes. Default 25 MiB. Oversized bodies are
	 * rejected before JSON parse so a fat Tempo/Jaeger OTLP dump cannot OOM
	 * the Node process.
	 */
	maxResponseBytes?: number;
	/** Injectable fetch for tests. Defaults to global fetch. */
	fetchImpl?: typeof fetch;
	/** Secret values to redact from any thrown error message. */
	redactValues?: string[];
	/**
	 * When set, the fetch runs under a per-source concurrency cap keyed by this
	 * value so a rate-limited backend is never hammered by parallel widgets.
	 */
	concurrencyKey?: string;
	/** Max concurrent outbound requests per `concurrencyKey`. Default 4. */
	maxConcurrent?: number;
	/** Retry transient 429/5xx/network failures with exponential backoff. */
	retry?: RetryOptions | boolean;
	/**
	 * SHIELD: the caller's deadline. Aborting it cancels the request in
	 * flight and stops any retry or queued attempt from starting.
	 */
	signal?: AbortSignal;
}

/** Default max vendor response body size (25 MiB). */
export const DEFAULT_MAX_RESPONSE_BYTES = 25 * 1024 * 1024;

/**
 * Read a fetch Response body with a hard byte cap. Prefers streaming when
 * `body.getReader` is available; otherwise falls back to `text()` and checks
 * the resulting UTF-8 byte length (used by unit-test mocks).
 */
export async function readLimitedResponseText(
	response: Response,
	maxBytes: number = DEFAULT_MAX_RESPONSE_BYTES
): Promise<string> {
	const messages = getMessage();
	const contentLengthHeader = response.headers?.get?.("content-length");
	if (contentLengthHeader) {
		const declared = Number(contentLengthHeader);
		if (Number.isFinite(declared) && declared > maxBytes) {
			throw new Error(messages.DATA_SOURCE_RESPONSE_TOO_LARGE(maxBytes));
		}
	}

	const body = response.body as ReadableStream<Uint8Array> | null | undefined;
	if (body && typeof body.getReader === "function") {
		const reader = body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value) continue;
				total += value.byteLength;
				if (total > maxBytes) {
					await reader.cancel().catch(() => undefined);
					throw new Error(messages.DATA_SOURCE_RESPONSE_TOO_LARGE(maxBytes));
				}
				chunks.push(value);
			}
		} finally {
			reader.releaseLock?.();
		}
		const merged = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			merged.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return new TextDecoder("utf-8").decode(merged);
	}

	const text = await response.text();
	const bytes =
		typeof Buffer !== "undefined"
			? Buffer.byteLength(text, "utf8")
			: text.length;
	if (bytes > maxBytes) {
		throw new Error(messages.DATA_SOURCE_RESPONSE_TOO_LARGE(maxBytes));
	}
	return text;
}

/** Redact sensitive substrings from a message. */
export function redact(message: string, values: string[] = []): string {
	let out = message;
	for (const v of values) {
		if (v && v.length >= 4) {
			out = out.split(v).join("[REDACTED]");
		}
	}
	return out;
}

/** SHIELD: headers safe to send to an origin the caller did not name. */
const CROSS_ORIGIN_SAFE_HEADERS = new Set(["accept", "accept-language", "user-agent"]);

/**
 * SHIELD: the request a redirect continues with. `crossOrigin` keeps only
 * headers that carry no credential; a 303, or a 301/302 answering a POST,
 * becomes a GET without a body.
 */
export function nextHop<H extends { method: string; headers?: HeadersInit; body?: unknown }>(
	hop: H,
	status: number,
	crossOrigin: boolean
): H {
	const method = hop.method.toUpperCase();
	const toGet = status === 303 ? method !== "HEAD" : (status === 301 || status === 302) && method === "POST";
	if (!crossOrigin && !toGet) return hop;
	const kept: Record<string, string> = {};
	new Headers(hop.headers).forEach((value, name) => {
		if (crossOrigin && !CROSS_ORIGIN_SAFE_HEADERS.has(name)) return;
		if (toGet && name === "content-type") return;
		kept[name] = value;
	});
	return { ...hop, headers: kept, ...(toGet ? { method: "GET", body: undefined } : {}) };
}

/**
 * Perform an SSRF-validated fetch with a timeout. Throws on non-2xx with a
 * redacted message. Returns the parsed JSON body (or text when not JSON).
 */
export async function safeFetch<T = unknown>(
	rawUrl: string,
	options: SafeFetchOptions = {}
): Promise<T> {
	const redactValues = options.redactValues || [];
	const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
	// Inside Docker, loopback points at the container — remap to the host
	// gateway when the connector explicitly allowed private/localhost targets.
	const fetchUrl =
		options.allowPrivateNetwork
			? rewriteLoopbackEndpointForDocker(rawUrl)
			: rawUrl;
	const url = await assertPublicUrl(fetchUrl, {
		allowHttp: options.allowHttp,
		allowPrivateNetwork: options.allowPrivateNetwork,
		lookup: options.lookup,
	});
	const fetchImpl = options.fetchImpl || fetch;

	// Follow redirects manually so every hop is re-validated against the SSRF
	// rules. Default `fetch` follows redirects transparently, which would let a
	// vendor 3xx to an internal/loopback address bypass `assertPublicUrl`.
	const callerSignal = options.signal;
	// SHIELD: what the next hop sends. A redirect to another origin drops
	// every header but the harmless ones (credentials and vendor API-key
	// headers go only to the origin they were configured for), and a 303, or
	// a 301/302 answering a POST, continues as a GET without the body, as
	// browsers do.
	type Hop = { method: string; headers?: HeadersInit; body?: SafeFetchOptions["body"] };
	const performOnce = async (target: URL, hop: Hop) => {
		if (callerSignal?.aborted) throw new Error("Data source request canceled");
		const controller = new AbortController();
		const timeout = setTimeout(
			() => controller.abort(),
			options.timeoutMs ?? 15000
		);
		const onCallerAbort = () => controller.abort();
		callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
		try {
			return await fetchImpl(target.toString(), {
				method: hop.method,
				headers: hop.headers,
				body: hop.body,
				signal: controller.signal,
				redirect: "manual",
			});
		} finally {
			clearTimeout(timeout);
			callerSignal?.removeEventListener("abort", onCallerAbort);
		}
	};

	const doFetch = async (): Promise<T> => {
		let currentUrl = url;
		let current: Hop = { method: options.method || "GET", headers: options.headers, body: options.body };
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			let response: Awaited<ReturnType<typeof fetchImpl>>;
			try {
				response = await performOnce(currentUrl, current);
			} catch (err) {
				if (callerSignal?.aborted) {
					throw new Error("Data source request canceled");
				}
				if ((err as Error)?.name === "AbortError") {
					throw new Error("Data source request timed out");
				}
				throw new Error(
					redact(String((err as Error)?.message || err), redactValues)
				);
			}

			if (REDIRECT_STATUSES.has(response.status)) {
				const location = response.headers?.get?.("location");
				if (!location) {
					throw new SourceResponseError(
						response.status,
						`Data source responded ${response.status} without a Location header`
					);
				}
				let next: URL;
				try {
					next = new URL(location, currentUrl);
				} catch {
					throw new SsrfError("Data source redirected to an invalid URL");
				}
				// SHIELD: never from https down to plain http.
				if (currentUrl.protocol === "https:" && next.protocol !== "https:") {
					throw new SsrfError(getMessage().DATA_SOURCE_REDIRECT_DOWNGRADE);
				}
				// Re-validate the redirect target; throws SsrfError if internal.
				const validated = await assertPublicUrl(next.toString(), {
					allowHttp: options.allowHttp,
					allowPrivateNetwork: options.allowPrivateNetwork,
					lookup: options.lookup,
				});
				current = nextHop(current, response.status, validated.origin !== currentUrl.origin);
				currentUrl = validated;
				continue;
			}

			const text = await readLimitedResponseText(response, maxResponseBytes);
			if (!response.ok) {
				throw new SourceResponseError(
					response.status,
					redact(
						`Data source responded ${response.status}: ${text.slice(0, 500)}`,
						redactValues
					)
				);
			}
			if (!text) return undefined as unknown as T;
			try {
				return JSON.parse(text) as T;
			} catch {
				return text as unknown as T;
			}
		}
		throw new SsrfError(
			"Data source exceeded the maximum number of redirects"
		);
	};

	const withRetryMaybe = options.retry
		? () =>
				withRetry(
					doFetch,
					typeof options.retry === "object" ? options.retry : {}
				)
		: doFetch;

	if (options.concurrencyKey) {
		return withSourceConcurrency(
			options.concurrencyKey,
			options.maxConcurrent ?? 4,
			withRetryMaybe
		);
	}
	return withRetryMaybe();
}
