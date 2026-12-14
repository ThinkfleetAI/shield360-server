import http from "http";
import https from "https";
import net from "net";
import { promises as dns } from "dns";
import type { LookupAddress } from "dns";
import type { TLSSocket } from "tls";
// SHIELD: multi-step synthetics — the status matcher moved to status.ts (client-safe) so the step editor can use it.
import { isValidExpectedStatus, statusMatches } from "@/lib/uptime/status";
export { isValidExpectedStatus, statusMatches };
import { isCloudMetadataAddress, isPrivateAddress, type LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";

// SHIELD: uptime monitoring — one HTTP(S) check, safe against SSRF.
//
// A monitor's URL is a customer's, so the check must never reach Shield360's
// own network:
//
// - http or https only, no credentials in the URL, ports 80, 443 or 1024 and
//   above, no localhost / *.internal / *.local names and no IP literals that
//   are private, loopback, link-local or a cloud metadata address;
// - the host is resolved by this module and every address checked; the
//   connection is then made to the address that was checked (the request's
//   own DNS lookup is replaced), so a name cannot resolve to a public address
//   for the check and a private one for the connection (DNS rebinding);
// - redirects are followed by hand, at most five, each hop checked the same
//   way; the response body is read up to 256 KiB and only searched for the
//   monitor's keyword, never stored or returned;
// - the TLS certificate is verified (an invalid one fails the check) and its
//   expiry read from the connection.
//
// The request and DNS are injectable so tests can run without a network.

export const MAX_REDIRECTS = 5;
export const MAX_BODY_BYTES = 256 * 1024;
const BLOCKED_NAMES = [/^localhost$/, /\.localhost$/, /\.internal$/, /\.local$/, /^metadata\.google\.internal$/];

export type ProbeErrorCode = "invalid_url" | "blocked" | "dns" | "timeout" | "tls" | "connection" | "redirects" | "status" | "keyword";

export class ProbeBlockedError extends Error {
	constructor(readonly code: "invalid_url" | "blocked" | "dns") {
		super(code);
		this.name = "ProbeBlockedError";
	}
}

/** Why a URL may not be monitored, checked without resolving it; null when it may. */
export function urlProblem(raw: unknown): "invalid_url" | "blocked" | null {
	if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) return "invalid_url";
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return "invalid_url";
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return "invalid_url";
	if (url.username || url.password) return "invalid_url";
	const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
	if (port !== 80 && port !== 443 && port < 1024) return "blocked";
	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (!host || BLOCKED_NAMES.some((re) => re.test(host))) return "blocked";
	if (net.isIP(host) && (isPrivateAddress(host) || isCloudMetadataAddress(host))) return "blocked";
	return null;
}

const defaultLookup: LookupFn = async (hostname) => (await dns.lookup(hostname, { all: true })).map((r) => ({ address: r.address }));

/** The host's addresses, every one of them public; throws ProbeBlockedError otherwise. */
export async function resolvePublic(hostname: string, lookup: LookupFn = defaultLookup): Promise<string[]> {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (net.isIP(host)) {
		if (isPrivateAddress(host) || isCloudMetadataAddress(host)) throw new ProbeBlockedError("blocked");
		return [host];
	}
	let addresses: { address: string }[];
	try {
		addresses = await lookup(host);
	} catch {
		throw new ProbeBlockedError("dns");
	}
	if (!addresses.length) throw new ProbeBlockedError("dns");
	for (const { address } of addresses) {
		if (isPrivateAddress(address) || isCloudMetadataAddress(address)) throw new ProbeBlockedError("blocked");
	}
	return addresses.map((a) => a.address);
}

export type RawResponse = { status: number; location: string | null; body: string; certValidTo: Date | null };

/** One request to a URL whose host resolved to `address` (already checked). */
export type RequestFn = (url: URL, options: { method: string; timeoutMs: number; address: string; readBody: boolean }) => Promise<RawResponse>;

/** Node's http/https, connecting only to the checked address (SNI and Host stay the URL's). */
export const nodeRequest: RequestFn = (url, { method, timeoutMs, address, readBody }) =>
	new Promise((resolve, reject) => {
		const family = net.isIP(address) === 6 ? 6 : 4;
		const pinned = (_host: string, options: unknown, callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => {
			if (options && typeof options === "object" && (options as { all?: boolean }).all) callback(null, [{ address, family }]);
			else callback(null, address, family);
		};
		const lib = url.protocol === "https:" ? https : http;
		const req = lib.request(
			url,
			{
				method,
				lookup: pinned as never,
				timeout: timeoutMs,
				headers: { "User-Agent": "Shield360-Uptime/1.0", Accept: "*/*" },
				// Each check stands alone: no pooled connection reused across hosts.
				agent: false,
			},
			(res) => {
				let certValidTo: Date | null = null;
				const socket = res.socket as TLSSocket;
				if (typeof socket?.getPeerCertificate === "function") {
					const cert = socket.getPeerCertificate();
					if (cert && cert.valid_to) {
						const date = new Date(cert.valid_to);
						certValidTo = Number.isNaN(date.getTime()) ? null : date;
					}
				}
				const chunks: Buffer[] = [];
				let size = 0;
				if (!readBody) {
					res.resume();
					res.on("end", () => resolve({ status: res.statusCode || 0, location: res.headers.location || null, body: "", certValidTo }));
					return;
				}
				res.on("data", (chunk: Buffer) => {
					if (size >= MAX_BODY_BYTES) return;
					size += chunk.length;
					chunks.push(chunk);
					if (size >= MAX_BODY_BYTES) {
						resolve({ status: res.statusCode || 0, location: res.headers.location || null, body: Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES).toString("utf8"), certValidTo });
						res.destroy();
					}
				});
				res.on("end", () => resolve({ status: res.statusCode || 0, location: res.headers.location || null, body: Buffer.concat(chunks).toString("utf8"), certValidTo }));
				res.on("error", reject);
			}
		);
		req.on("timeout", () => req.destroy(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })));
		req.on("error", reject);
		req.end();
	});

export type ProbeInput = { url: string; method: "GET" | "HEAD"; expectedStatus: string; keyword: string | null; timeoutSeconds: number };

export type ProbeResult = {
	ok: boolean;
	statusCode: number | null;
	responseMs: number | null;
	error: ProbeErrorCode | null;
	certValidTo: Date | null;
};

function errorCode(err: unknown): ProbeErrorCode {
	if (err instanceof ProbeBlockedError) return err.code;
	const code = (err as { code?: string })?.code || "";
	if (code === "ETIMEDOUT" || /timed out/i.test((err as Error)?.message || "")) return "timeout";
	if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/i.test(code)) return "tls";
	if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "dns";
	return "connection";
}

/** Runs one check. Never throws. */
export async function probe(input: ProbeInput, deps: { lookup?: LookupFn; request?: RequestFn; now?: () => number } = {}): Promise<ProbeResult> {
	const request = deps.request || nodeRequest;
	const clock = deps.now || (() => Date.now());
	const problem = urlProblem(input.url);
	if (problem) return { ok: false, statusCode: null, responseMs: null, error: problem, certValidTo: null };
	const started = clock();
	let url = new URL(input.url.trim());
	let certValidTo: Date | null = null;
	try {
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			const hopProblem = urlProblem(url.toString());
			if (hopProblem) throw new ProbeBlockedError(hopProblem);
			const [address] = await resolvePublic(url.hostname, deps.lookup);
			const remaining = input.timeoutSeconds * 1000 - (clock() - started);
			if (remaining <= 0) throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
			const res = await request(url, { method: input.method, timeoutMs: remaining, address, readBody: input.method === "GET" && !!input.keyword });
			if (hop === 0 || url.protocol === "https:") certValidTo = res.certValidTo ?? certValidTo;
			if ([301, 302, 303, 307, 308].includes(res.status) && res.location && !statusMatches(input.expectedStatus, res.status)) {
				if (hop === MAX_REDIRECTS) return { ok: false, statusCode: res.status, responseMs: clock() - started, error: "redirects", certValidTo };
				url = new URL(res.location, url);
				continue;
			}
			const responseMs = clock() - started;
			if (!statusMatches(input.expectedStatus, res.status)) return { ok: false, statusCode: res.status, responseMs, error: "status", certValidTo };
			if (input.keyword && input.method === "GET" && !res.body.toLowerCase().includes(input.keyword.toLowerCase())) {
				return { ok: false, statusCode: res.status, responseMs, error: "keyword", certValidTo };
			}
			return { ok: true, statusCode: res.status, responseMs, error: null, certValidTo };
		}
		return { ok: false, statusCode: null, responseMs: clock() - started, error: "redirects", certValidTo };
	} catch (err) {
		return { ok: false, statusCode: null, responseMs: null, error: errorCode(err), certValidTo };
	}
}
