import { randomUUID } from "crypto";
import tls from "tls";
import getMessage from "@/constants/messages";
import {
	safeFetch,
	SourceResponseError,
	SsrfError,
	type LookupFn,
} from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { DATADOG_SITES } from "@/lib/platform/siem/fields";
import {
	byteLength,
	chunkByBytes,
	datadogBodies,
	elasticBulkBody,
	elasticBulkFailures,
	s3Objects,
	sentinelBodies,
	splunkBody,
	syslogFrame,
	WEBHOOK_SIGNATURE_HEADER,
	webhookBody,
	webhookSignature,
	type S3Object,
} from "@/lib/platform/siem/formats";
import { resolveSyslogAddresses, siemAllowsPrivateNetwork, siemFetchNetworkOptions } from "@/lib/platform/siem/network";
import { sendWazuh, WazuhError, type WazuhDeps } from "@/lib/platform/siem/wazuh";
import type { Secrets, Settings } from "@/lib/platform/siem/config";
import type { SecurityEvent, SiemDestinationType } from "@/lib/platform/siem/types";

// Delivering one batch of events to one destination.
//
// Every HTTP request goes through safe-fetch: HTTPS only, no private or
// metadata addresses, every redirect re-checked, the destination's secrets
// scrubbed from any error. Syslog applies the same address rules to its TLS
// socket; S3 writes through the AWS SDK into the customer's bucket with a role
// they granted, assumed with an external ID Shield360 chose.
//
// A failure is a DeliveryError that says whether trying again could help:
// timeouts, 429 and 5xx could; a refused credential or a blocked address
// cannot, until someone changes the configuration.

export class DeliveryError extends Error {
	readonly retryable: boolean;
	readonly status?: number;
	/** Seconds the destination asked us to wait, when it said. */
	readonly retryAfter?: number;
	constructor(message: string, retryable: boolean, status?: number, retryAfter?: number) {
		super(message);
		this.name = "DeliveryError";
		this.retryable = retryable;
		this.status = status;
		this.retryAfter = retryAfter;
	}
}

export const isRetryableStatus = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500;

export type ResolvedDestination = {
	id: string;
	organisationId: string;
	type: SiemDestinationType;
	settings: Settings;
	secrets: Secrets;
};

export type SenderDeps = WazuhDeps & {
	fetchImpl?: typeof fetch;
	lookup?: LookupFn;
	env?: NodeJS.ProcessEnv;
	/** Seconds since the epoch, for webhook signatures. */
	nowSeconds?: () => number;
	/** Writes one object to S3 (injectable for tests). */
	s3Put?: (dest: ResolvedDestination, object: S3Object) => Promise<void>;
	/** Sends octet-counted syslog frames over TLS (injectable for tests). */
	syslogSend?: (target: SyslogTarget, payload: string) => Promise<void>;
};

export type SyslogTarget = { address: string; servername?: string; port: number; ca?: string };

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
/** Per-request body cap for destinations without a stricter limit of their own. */
export const MAX_REQUEST_BYTES = 900_000;

/** Wraps a thrown error into a DeliveryError that knows whether to retry. */
export function classify(err: unknown, secrets: string[] = []): DeliveryError {
	if (err instanceof DeliveryError) return err;
	const message = err instanceof Error ? err.message : String(err);
	const scrub = (s: string) => secrets.reduce((out, v) => (v && v.length >= 4 ? out.split(v).join("[redacted]") : out), s);
	if (err instanceof SsrfError) return new DeliveryError(scrub(message), false);
	if (err instanceof SourceResponseError) return new DeliveryError(scrub(message), isRetryableStatus(err.status), err.status);
	const status = Number((err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode);
	if (Number.isFinite(status) && status > 0) {
		const name = String((err as { name?: string })?.name || "");
		const throttled = /Throttl|SlowDown|RequestTimeout/i.test(name);
		return new DeliveryError(scrub(`${name || "AWS error"} (${status})`), throttled || isRetryableStatus(status), status);
	}
	// Network failures, timeouts and TLS errors: worth another try.
	return new DeliveryError(scrub(message), true);
}

async function post(
	url: string,
	body: string,
	headers: Record<string, string>,
	dest: ResolvedDestination,
	deps: SenderDeps
): Promise<unknown> {
	return safeFetch(url, {
		method: "POST",
		headers,
		body,
		timeoutMs: REQUEST_TIMEOUT_MS,
		maxResponseBytes: MAX_RESPONSE_BYTES,
		redactValues: Object.values(dest.secrets),
		fetchImpl: deps.fetchImpl,
		lookup: deps.lookup,
		...siemFetchNetworkOptions(deps.env),
	});
}

// ------------------------------------------------------------------ Splunk

async function sendSplunk(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps) {
	const lines = splunkBody(events, dest.settings).split("\n");
	for (const chunk of chunkByBytes(lines, (l) => byteLength(l) + 1, MAX_REQUEST_BYTES)) {
		await post(`${dest.settings.url}/services/collector/event`, chunk.join("\n"), {
			Authorization: `Splunk ${dest.secrets.token}`,
			"Content-Type": "application/json",
		}, dest, deps);
	}
}

// -------------------------------------------------------------- Sentinel

type Token = { value: string; expiresAt: number };
const tokens = new Map<string, Token>();

/** Entra authority and Monitor scope for the DCE's cloud. */
function azureCloud(dceEndpoint: string) {
	const host = new URL(dceEndpoint).hostname;
	if (host.endsWith(".azure.us")) return { login: "https://login.microsoftonline.us", scope: "https://monitor.azure.us//.default" };
	if (host.endsWith(".azure.cn")) return { login: "https://login.chinacloudapi.cn", scope: "https://monitor.azure.cn//.default" };
	return { login: "https://login.microsoftonline.com", scope: "https://monitor.azure.com//.default" };
}

export function clearSentinelTokens() {
	tokens.clear();
}

async function sentinelToken(dest: ResolvedDestination, deps: SenderDeps): Promise<string> {
	const key = `${dest.id}|${dest.settings.tenantId}|${dest.settings.clientId}`;
	const cached = tokens.get(key);
	if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;
	const cloud = azureCloud(dest.settings.dceEndpoint);
	const form = new URLSearchParams({
		client_id: dest.settings.clientId,
		client_secret: dest.secrets.clientSecret || "",
		scope: cloud.scope,
		grant_type: "client_credentials",
	}).toString();
	const response = (await safeFetch(`${cloud.login}/${encodeURIComponent(dest.settings.tenantId)}/oauth2/v2.0/token`, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: form,
		timeoutMs: REQUEST_TIMEOUT_MS,
		maxResponseBytes: MAX_RESPONSE_BYTES,
		redactValues: Object.values(dest.secrets),
		fetchImpl: deps.fetchImpl,
		lookup: deps.lookup,
	})) as { access_token?: string; expires_in?: number };
	if (!response?.access_token) throw new DeliveryError(getMessage().SIEM_ERROR_SENTINEL_TOKEN, false);
	tokens.set(key, { value: response.access_token, expiresAt: Date.now() + Math.max(60, Number(response.expires_in) || 3000) * 1000 });
	return response.access_token;
}

async function sendSentinel(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps) {
	const s = dest.settings;
	const url = `${s.dceEndpoint}/dataCollectionRules/${encodeURIComponent(s.dcrImmutableId)}/streams/${encodeURIComponent(s.streamName)}?api-version=2023-01-01`;
	for (const body of sentinelBodies(events)) {
		const token = await sentinelToken(dest, deps);
		try {
			await post(url, body, { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, { ...dest, secrets: { ...dest.secrets, token } }, deps);
		} catch (err) {
			// A token Azure no longer accepts is dropped, so the retry fetches a fresh one.
			if (err instanceof SourceResponseError && err.status === 401) tokens.clear();
			throw err;
		}
	}
}

// ---------------------------------------------------------------- Datadog

async function sendDatadog(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps) {
	const intake = DATADOG_SITES[dest.settings.site];
	if (!intake) throw new DeliveryError(getMessage().SIEM_ERROR_FIELD_INVALID("site"), false);
	for (const body of datadogBodies(events, dest.settings)) {
		await post(`https://${intake}/api/v2/logs`, body, {
			"DD-API-KEY": dest.secrets.apiKey,
			"Content-Type": "application/json",
		}, dest, deps);
	}
}

// ---------------------------------------------------------------- Elastic

async function sendElastic(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps) {
	const index = dest.settings.index;
	for (const chunk of chunkByBytes(events, (e) => byteLength(JSON.stringify(e.ocsf)) + 200, 5_000_000)) {
		const response = await post(`${dest.settings.url}/_bulk`, elasticBulkBody(chunk, index), {
			Authorization: `ApiKey ${dest.secrets.apiKey}`,
			"Content-Type": "application/x-ndjson",
		}, dest, deps);
		const failures = elasticBulkFailures(response);
		if (failures.length) {
			const first = failures[0];
			const retryable = failures.every((f) => isRetryableStatus(f.status));
			throw new DeliveryError(getMessage().SIEM_ERROR_ELASTIC_ITEMS(failures.length, first.status, first.type), retryable, first.status);
		}
	}
}

// ---------------------------------------------------------------- webhook

async function sendWebhook(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps) {
	const now = deps.nowSeconds || (() => Math.floor(Date.now() / 1000));
	for (const chunk of chunkByBytes(events, (e) => byteLength(JSON.stringify(e.ocsf)) + 1, MAX_REQUEST_BYTES)) {
		const body = webhookBody(chunk);
		await post(dest.settings.url, body, {
			"Content-Type": "application/x-ndjson",
			[WEBHOOK_SIGNATURE_HEADER]: webhookSignature(dest.secrets.signingSecret, body, now()),
			"Shield360-Delivery": randomUUID(),
			"Shield360-Event-Count": String(chunk.length),
		}, dest, deps);
	}
}

// ---------------------------------------------------------------- S3

const accountOf = (roleArn: string) => roleArn.split(":")[4];

/** Assumes the customer's role (with the external ID) and writes one object. */
export async function defaultS3Put(dest: ResolvedDestination, object: S3Object): Promise<void> {
	const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
	const { fromTemporaryCredentials } = await import("@aws-sdk/credential-providers");
	const region = dest.settings.region;
	const client = new S3Client({
		region,
		credentials: fromTemporaryCredentials({
			params: {
				RoleArn: dest.settings.roleArn,
				ExternalId: dest.settings.externalId,
				RoleSessionName: `shield360-siem-${dest.id}`.slice(0, 64),
				DurationSeconds: 900,
			},
			clientConfig: { region },
		}),
	});
	try {
		await client.send(
			new PutObjectCommand({
				Bucket: dest.settings.bucket,
				Key: object.key,
				Body: object.body,
				ContentType: "application/x-ndjson",
				ContentEncoding: "gzip",
				// The bucket must belong to the account that granted the role.
				ExpectedBucketOwner: accountOf(dest.settings.roleArn),
			})
		);
	} finally {
		client.destroy();
	}
}

async function sendS3(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps) {
	if (!dest.settings.externalId) throw new DeliveryError(getMessage().SIEM_ERROR_FIELD_INVALID("externalId"), false);
	const put = deps.s3Put || defaultS3Put;
	for (const object of s3Objects(events, dest.settings.prefix || "")) await put(dest, object);
}

// ---------------------------------------------------------------- syslog

export function defaultSyslogSend(target: SyslogTarget, payload: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<void> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const done = (err?: Error) => {
			if (settled) return;
			settled = true;
			if (err) reject(err);
			else resolve();
		};
		const socket: tls.TLSSocket = tls.connect(
			{
				host: target.address,
				port: target.port,
				servername: target.servername,
				ca: target.ca || undefined,
				rejectUnauthorized: true,
				minVersion: "TLSv1.2",
			},
			() => socket.end(payload, () => done())
		);
		socket.setTimeout(timeoutMs, () => {
			socket.destroy();
			done(Object.assign(new Error("Syslog connection timed out"), { code: "ETIMEDOUT" }));
		});
		socket.on("error", (err: Error) => done(err));
	});
}

async function sendSyslog(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps) {
	const env = deps.env || process.env;
	const { addresses, servername } = await resolveSyslogAddresses(dest.settings.host, {
		allowPrivateNetwork: siemAllowsPrivateNetwork(env),
		lookup: deps.lookup,
	});
	const format = dest.settings.format === "json" ? "json" : "cef";
	const payload = events.map((e) => syslogFrame(e, format)).join("");
	const send = deps.syslogSend || ((t: SyslogTarget, p: string) => defaultSyslogSend(t, p));
	// Try each checked address in turn, as a resolver-aware client would: a
	// name whose IPv6 address nothing listens on still reaches the server over
	// IPv4. Only "could not connect" moves on; a TLS or certificate failure is
	// the same server answering, and another address will not change it.
	let lastError: unknown;
	for (const address of addresses) {
		try {
			await send(
				{ address, ...(servername === undefined ? {} : { servername }), port: Number(dest.settings.port), ca: dest.settings.caCertificate },
				payload
			);
			return;
		} catch (err) {
			lastError = err;
			if (!SYSLOG_NEXT_ADDRESS_CODES.has(String((err as { code?: unknown })?.code))) throw err;
		}
	}
	throw lastError;
}

/** Connection failures that are worth trying the next resolved address for. */
const SYSLOG_NEXT_ADDRESS_CODES = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "EAFNOSUPPORT", "ETIMEDOUT"]);

// ---------------------------------------------------------------- Wazuh

// SHIELD: Wazuh — the manager API (lib/platform/siem/wazuh.ts); its errors become DeliveryErrors.
async function sendToWazuh(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps) {
	try {
		await sendWazuh(dest, events, deps);
	} catch (err) {
		if (err instanceof WazuhError) throw new DeliveryError(err.message, err.retryable, err.status, err.retryAfter);
		throw err;
	}
}

// ---------------------------------------------------------------- dispatch

const SENDERS: Record<SiemDestinationType, (d: ResolvedDestination, e: SecurityEvent[], deps: SenderDeps) => Promise<void>> = {
	splunk_hec: sendSplunk,
	sentinel: sendSentinel,
	datadog: sendDatadog,
	elastic: sendElastic,
	webhook: sendWebhook,
	s3: sendS3,
	syslog: sendSyslog,
	wazuh: sendToWazuh,
};

/** Sends one batch, once. Throws a DeliveryError on failure. */
export async function sendOnce(dest: ResolvedDestination, events: SecurityEvent[], deps: SenderDeps = {}): Promise<void> {
	if (!events.length) return;
	try {
		await SENDERS[dest.type](dest, events, deps);
	} catch (err) {
		throw classify(err, Object.values(dest.secrets));
	}
}

export type RetryOptions = {
	attempts?: number;
	baseDelayMs?: number;
	maxDelayMs?: number;
	sleep?: (ms: number) => Promise<void>;
	random?: () => number;
};

/** Exponential backoff with jitter: base·2^n, capped, ±25%. */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
	const exp = Math.min(maxMs, baseMs * 2 ** attempt);
	return Math.round(exp * (0.75 + random() * 0.5));
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Sends a batch, retrying what could succeed on another try. */
export async function sendWithRetry(
	dest: ResolvedDestination,
	events: SecurityEvent[],
	deps: SenderDeps = {},
	retry: RetryOptions = {}
): Promise<{ attempts: number }> {
	const attempts = Math.max(1, retry.attempts ?? 3);
	const sleep = retry.sleep || defaultSleep;
	for (let attempt = 0; ; attempt++) {
		try {
			await sendOnce(dest, events, deps);
			return { attempts: attempt + 1 };
		} catch (err) {
			const failure = classify(err, Object.values(dest.secrets));
			if (!failure.retryable || attempt + 1 >= attempts) throw failure;
			const wait = failure.retryAfter
				? Math.min(30_000, failure.retryAfter * 1000)
				: backoffDelay(attempt, retry.baseDelayMs ?? 1000, retry.maxDelayMs ?? 8000, retry.random);
			await sleep(wait);
		}
	}
}
