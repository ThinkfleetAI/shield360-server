import https from "https";
import net from "net";
import tls from "tls";
import getMessage from "@/constants/messages";
import { resolveSyslogAddresses, siemAllowsPrivateNetwork } from "@/lib/platform/siem/network";
import { wazuhEventString } from "@/lib/platform/siem/wazuh-rules";
import type { LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import type { SecurityEvent } from "@/lib/platform/siem/types";

// SHIELD: Wazuh — delivering events to a Wazuh manager's API.
//
// The manager logs an API user in (POST /security/user/authenticate, basic
// auth, a token that lasts 900 s by default) and takes events at POST /events:
// at most 100 a request and 30 requests a minute, under the `event:ingest`
// permission. Its certificate is often from a private CA, so this is Node's
// https with the destination's CA rather than fetch: the same address rules
// as syslog (checked addresses only, opened by address, no second DNS
// answer), the certificate always verified, against a stated name when the
// certificate does not carry the host's.

export const WAZUH_EVENTS_PER_REQUEST = 100;
/** Requests per minute the API takes; a run stays below it (see WAZUH_MAX_BATCHES_PER_RUN). */
export const WAZUH_REQUESTS_PER_MINUTE = 30;
/** Exporter batches per run: 500 events each is 5 requests, so 5 batches is 25 requests a minute. */
export const WAZUH_MAX_BATCHES_PER_RUN = 5;
const MAX_REQUEST_BYTES = 900_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 20_000;
/** Tokens are reused for less than the manager's default lifetime. */
const TOKEN_TTL_MS = 10 * 60_000;

export type WazuhHttpRequest = {
	address: string;
	port: number;
	/** The host name, for the Host header and SNI. */
	host: string;
	/** The name the certificate must carry: the host, unless the destination states another. */
	certificateName: string;
	ca?: string;
	method: "GET" | "POST";
	path: string;
	headers: Record<string, string>;
	body?: string;
};

export type WazuhHttpResponse = { status: number; body: string; retryAfter?: number };

export type WazuhDeps = {
	lookup?: LookupFn;
	env?: NodeJS.ProcessEnv;
	/** Sends one request (injectable for tests). */
	wazuhRequest?: (request: WazuhHttpRequest) => Promise<WazuhHttpResponse>;
};

export type WazuhDestination = { id: string; settings: Record<string, string>; secrets: Record<string, string> };

/** What the sender raises; senders.ts turns it into a DeliveryError. */
export class WazuhError extends Error {
	readonly retryable: boolean;
	readonly status?: number;
	readonly retryAfter?: number;
	constructor(message: string, retryable: boolean, status?: number, retryAfter?: number) {
		super(message);
		this.name = "WazuhError";
		this.retryable = retryable;
		this.status = status;
		this.retryAfter = retryAfter;
	}
}

export function defaultWazuhRequest(request: WazuhHttpRequest): Promise<WazuhHttpResponse> {
	return new Promise((resolve, reject) => {
		const req = https.request(
			{
				host: request.address,
				port: request.port,
				method: request.method,
				path: request.path,
				headers: { ...request.headers, Host: request.port === 443 ? request.host : `${request.host}:${request.port}` },
				servername: net.isIP(request.certificateName) ? undefined : request.certificateName,
				ca: request.ca || undefined,
				rejectUnauthorized: true,
				minVersion: "TLSv1.2",
				checkServerIdentity: (_host, cert) => tls.checkServerIdentity(request.certificateName, cert),
				timeout: TIMEOUT_MS,
			},
			(res) => {
				const chunks: Buffer[] = [];
				let size = 0;
				res.on("data", (chunk: Buffer) => {
					size += chunk.length;
					if (size > MAX_RESPONSE_BYTES) {
						req.destroy(new Error("Wazuh response too large"));
						return;
					}
					chunks.push(chunk);
				});
				res.on("end", () => {
					const retryAfter = Number(res.headers["retry-after"]);
					resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf8"), ...(retryAfter > 0 ? { retryAfter } : {}) });
				});
				res.on("error", reject);
			},
		);
		req.on("timeout", () => req.destroy(Object.assign(new Error("Wazuh request timed out"), { code: "ETIMEDOUT" })));
		req.on("error", reject);
		req.end(request.body);
	});
}

const tokens = new Map<string, { value: string; expiresAt: number }>();

export function clearWazuhTokens() {
	tokens.clear();
}

const parse = (body: string): unknown => {
	try {
		return JSON.parse(body);
	} catch {
		return null;
	}
};

/** Splits events into request bodies: at most 100 each, and under the byte cap. */
export function wazuhBodies(events: SecurityEvent[]): string[] {
	const bodies: string[] = [];
	let current: string[] = [];
	let bytes = 0;
	for (const event of events) {
		const line = wazuhEventString(event);
		const size = Buffer.byteLength(line, "utf8") + 4;
		if (current.length && (current.length >= WAZUH_EVENTS_PER_REQUEST || bytes + size > MAX_REQUEST_BYTES)) {
			bodies.push(JSON.stringify({ events: current }));
			current = [];
			bytes = 0;
		}
		current.push(line);
		bytes += size;
	}
	if (current.length) bodies.push(JSON.stringify({ events: current }));
	return bodies;
}

function statusError(response: WazuhHttpResponse, what: "login" | "events"): WazuhError {
	const m = getMessage();
	const { status } = response;
	if (status === 429) return new WazuhError(m.SIEM_ERROR_WAZUH_RATE_LIMITED, true, status, response.retryAfter ?? 60);
	if (status === 401 || status === 403) {
		return new WazuhError(what === "login" ? m.SIEM_ERROR_WAZUH_LOGIN : m.SIEM_ERROR_WAZUH_FORBIDDEN, false, status);
	}
	return new WazuhError(m.SIEM_ERROR_WAZUH_STATUS(status), status === 408 || status >= 500, status);
}

/** Sends every event, logging in first (or reusing a token) and once more if the token was refused. */
export async function sendWazuh(dest: WazuhDestination, events: SecurityEvent[], deps: WazuhDeps = {}): Promise<void> {
	const env = deps.env || process.env;
	const host = dest.settings.host;
	const port = Number(dest.settings.port);
	const { addresses } = await resolveSyslogAddresses(host, { allowPrivateNetwork: siemAllowsPrivateNetwork(env), lookup: deps.lookup });
	const send = deps.wazuhRequest || defaultWazuhRequest;
	const target = { address: addresses[0], port, host, certificateName: dest.settings.certificateName || host, ca: dest.settings.caCertificate };
	const key = `${dest.id}|${host}|${port}|${dest.settings.username}`;

	const login = async (): Promise<string> => {
		const cached = tokens.get(key);
		if (cached && cached.expiresAt > Date.now()) return cached.value;
		const basic = Buffer.from(`${dest.settings.username}:${dest.secrets.password || ""}`).toString("base64");
		const response = await send({ ...target, method: "POST", path: "/security/user/authenticate", headers: { Authorization: `Basic ${basic}` } });
		if (response.status !== 200) throw statusError(response, "login");
		const token = (parse(response.body) as { data?: { token?: unknown } } | null)?.data?.token;
		if (typeof token !== "string" || !token) throw new WazuhError(getMessage().SIEM_ERROR_WAZUH_LOGIN, false);
		tokens.set(key, { value: token, expiresAt: Date.now() + TOKEN_TTL_MS });
		return token;
	};

	for (const body of wazuhBodies(events)) {
		let response: WazuhHttpResponse | null = null;
		for (let attempt = 0; attempt < 2; attempt++) {
			const token = await login();
			response = await send({
				...target,
				method: "POST",
				path: "/events",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body, "utf8")) },
				body,
			});
			// An expired or revoked token: drop it and log in again, once.
			if (response.status === 401 && attempt === 0) {
				tokens.delete(key);
				continue;
			}
			break;
		}
		if (!response || response.status !== 200) throw statusError(response ?? { status: 0, body: "" }, "events");
		const failed = Number((parse(response.body) as { data?: { total_failed_items?: unknown } } | null)?.data?.total_failed_items) || 0;
		if (failed > 0) throw new WazuhError(getMessage().SIEM_ERROR_WAZUH_PARTIAL(failed), true, 200);
	}
}
