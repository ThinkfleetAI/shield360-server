import net from "net";
import { promises as dns } from "dns";
import http from "http";
import https from "https";
import { isCloudMetadataAddress, isPrivateAddress } from "@/lib/platform/connectors/datasource/http/safe-fetch";

// SHIELD: email safety — the hardened fetcher for link expansion and domain
// age lookups. Every request leaves from Shield360's servers to a link an
// attacker chose, so:
//
//   public only   the host is resolved once per hop; every address it
//                 resolves to must be public (no private, loopback,
//                 link-local, CGNAT, multicast or cloud-metadata address,
//                 including IPv4 carried inside IPv6). One bad address
//                 refuses the hop, so a name that answers both cannot be
//                 used to slip through.
//   pinned        the connection goes to the address that was checked: the
//                 socket's DNS lookup is replaced by that address, so a
//                 second resolution (DNS rebinding) never happens. TLS still
//                 verifies the certificate for the real host name.
//   redirects     followed by hand, each hop checked the same way, at most
//                 MAX_HOPS; a redirect to an internal address is refused.
//   nothing sent  no cookies, no credentials, no Referer; the query string
//                 and fragment are stripped from every hop, because they
//                 often carry the recipient's token.
//   bounded       a strict timeout per request, a size cap on what is read,
//                 ports 80 and 443 only, http and https only. Nothing is
//                 executed: the caller reads text.
//
// DNS and the transport are injectable so the tests never touch a network.

export const MAX_HOPS = 5;
export const DEFAULT_TIMEOUT_MS = 4_000;
export const DEFAULT_MAX_BYTES = 256 * 1024;
const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata.goog", "metadata.azure.com", "instance-data", "localhost"]);

export type Resolved = { address: string; family: 4 | 6 };
export type Resolver = (host: string) => Promise<Resolved[]>;

export type TransportRequest = { url: URL; address: string; family: 4 | 6; timeoutMs: number; maxBytes: number; accept: string };
export type TransportResponse = { status: number; location: string | null; contentType: string; body: string };
export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

export type FetchFailure = "blocked_address" | "bad_url" | "timeout" | "too_many_redirects" | "unreachable" | "unresolvable";

export class LinkFetchError extends Error {
	constructor(readonly failure: FetchFailure) {
		super(failure);
		this.name = "LinkFetchError";
	}
}

export type Hop = { host: string; status: number };
export type FetchedPage = { hops: Hop[]; finalUrl: URL; status: number; contentType: string; body: string };

export const defaultResolver: Resolver = async (host) => {
	const rows = await dns.lookup(host, { all: true, verbatim: true });
	return rows.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

/** An address a link may never reach. */
export function isBlockedAddress(ip: string): boolean {
	return !net.isIP(ip) || isPrivateAddress(ip) || isCloudMetadataAddress(ip);
}

/** A URL with its query, fragment and credentials removed, or null when it is not one we may fetch. */
export function fetchableUrl(raw: string | URL, base?: URL): URL | null {
	let url: URL;
	try {
		url = typeof raw === "string" ? new URL(raw, base) : new URL(raw.toString());
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	if (url.username || url.password) return null;
	if (url.port && url.port !== "80" && url.port !== "443") return null;
	url.search = "";
	url.hash = "";
	return url;
}

/** The address to connect to for a host: checked, then pinned. Throws LinkFetchError. */
export async function resolvePublic(host: string, resolve: Resolver): Promise<Resolved> {
	const name = host.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
	if (!name || METADATA_HOSTS.has(name) || name.endsWith(".localhost") || name.endsWith(".internal") || name.endsWith(".local")) throw new LinkFetchError("blocked_address");
	if (net.isIP(name)) {
		if (isBlockedAddress(name)) throw new LinkFetchError("blocked_address");
		return { address: name, family: net.isIP(name) === 6 ? 6 : 4 };
	}
	let rows: Resolved[];
	try {
		rows = await resolve(name);
	} catch {
		throw new LinkFetchError("unresolvable");
	}
	if (!rows.length) throw new LinkFetchError("unresolvable");
	// Every answer must be public: a name that also answers with an internal address is refused.
	if (rows.some((r) => isBlockedAddress(r.address))) throw new LinkFetchError("blocked_address");
	return rows[0];
}

/** The default transport: Node's http(s) with the socket pinned to the checked address. */
export const nodeTransport: Transport = (req) =>
	new Promise<TransportResponse>((resolve, reject) => {
		const client = req.url.protocol === "https:" ? https : http;
		const pinned = (_host: string, _opts: unknown, cb: (err: Error | null, address: string, family: number) => void) => cb(null, req.address, req.family);
		const r = client.request(
			{
				protocol: req.url.protocol,
				hostname: req.url.hostname,
				port: req.url.port || (req.url.protocol === "https:" ? 443 : 80),
				path: req.url.pathname || "/",
				method: "GET",
				// The pinned address; TLS still checks the certificate against the host name.
				lookup: pinned as never,
				servername: net.isIP(req.url.hostname) ? undefined : req.url.hostname,
				agent: false,
				headers: { "User-Agent": "Shield360-LinkCheck/1.0", Accept: req.accept, "Accept-Encoding": "identity" },
				timeout: req.timeoutMs,
			},
			(res) => {
				const status = res.statusCode || 0;
				const location = typeof res.headers.location === "string" ? res.headers.location : null;
				const contentType = String(res.headers["content-type"] || "");
				if (status >= 300 && status < 400) {
					res.destroy();
					return resolve({ status, location, contentType, body: "" });
				}
				const chunks: Buffer[] = [];
				let size = 0;
				res.on("data", (chunk: Buffer) => {
					size += chunk.length;
					if (size > req.maxBytes) {
						chunks.push(chunk.subarray(0, Math.max(0, req.maxBytes - (size - chunk.length))));
						res.destroy();
						return;
					}
					chunks.push(chunk);
				});
				const done = () => resolve({ status, location, contentType, body: Buffer.concat(chunks).toString("utf8") });
				res.on("end", done);
				res.on("close", done);
				res.on("error", () => done());
			}
		);
		r.on("timeout", () => r.destroy(new LinkFetchError("timeout")));
		r.on("error", (err) => reject(err instanceof LinkFetchError ? err : new LinkFetchError("unreachable")));
		r.end();
	});

export type FetchOptions = { resolve?: Resolver; transport?: Transport; timeoutMs?: number; maxBytes?: number; maxHops?: number; accept?: string };

/** Follows a link's redirects from Shield360's servers, safely, and reads the final page. */
export async function fetchPublic(raw: string, options: FetchOptions = {}): Promise<FetchedPage> {
	const resolve = options.resolve ?? defaultResolver;
	const transport = options.transport ?? nodeTransport;
	const maxHops = options.maxHops ?? MAX_HOPS;
	let url = fetchableUrl(raw);
	if (!url) throw new LinkFetchError("bad_url");
	const hops: Hop[] = [];
	for (let i = 0; i <= maxHops; i++) {
		const target = await resolvePublic(url.hostname, resolve);
		let res: TransportResponse;
		try {
			res = await transport({ url, address: target.address, family: target.family, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES, accept: options.accept ?? "text/html" });
		} catch (err) {
			throw err instanceof LinkFetchError ? err : new LinkFetchError("unreachable");
		}
		hops.push({ host: url.hostname, status: res.status });
		if (res.status >= 300 && res.status < 400 && res.location) {
			const next = fetchableUrl(res.location, url);
			if (!next) throw new LinkFetchError("bad_url");
			url = next;
			continue;
		}
		return { hops, finalUrl: url, status: res.status, contentType: res.contentType, body: res.body };
	}
	throw new LinkFetchError("too_many_redirects");
}
