/**
 * @jest-environment node
 */
// Delivery: what goes on the wire to each destination, the address rules
// (SSRF) including the self-hosted private-network allowance, retries with
// backoff, and that no secret survives into an error.
import { gunzipSync } from "zlib";
import { guardEventToOcsf } from "@/lib/platform/siem/ocsf";
import { verifyWebhookSignature } from "@/lib/platform/siem/formats";
import { resolveSyslogTarget, siemAllowsPrivateNetwork, siemFetchNetworkOptions } from "@/lib/platform/siem/network";
import {
	backoffDelay,
	clearSentinelTokens,
	DeliveryError,
	sendOnce,
	sendWithRetry,
	type ResolvedDestination,
	type SenderDeps,
} from "@/lib/platform/siem/senders";

// Made-up credentials, assembled so no secret-shaped literal sits in the source.
const TOKEN = ["hec", "token", "abcd", "efgh"].join("-");
const API_KEY = ["dd", "key", "0123456789"].join("-");
const SIGNING = "w".repeat(40);
const CLIENT_SECRET = ["entra", "secret", "value"].join("~");

const EVENTS = [
	guardEventToOcsf({ event_id: "e1", occurred_ms: 1759060800000, action: "block", kinds: "api_key", host_name: "ana-mac", user_name: "ana" }, { organisationId: "org_1" }),
];

const PUBLIC = async () => [{ address: "93.184.216.34" }];
const PRIVATE = async () => [{ address: "10.0.0.5" }];
const METADATA = async () => [{ address: "169.254.169.254" }];

type Call = { url: string; init: RequestInit };
type FakeResponse = { status: number; ok: boolean; headers: { get: (n: string) => string | null }; text: () => Promise<string> };

/** A response-like object: what safe-fetch reads, and nothing more. */
const res = (body: string | null = "{}", status = 200, headers: Record<string, string> = {}): FakeResponse => ({
	status,
	ok: status >= 200 && status < 300,
	headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
	text: async () => body ?? "",
});

function fakeFetch(responses: (FakeResponse | Error)[] = []) {
	const calls: Call[] = [];
	const impl = (async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		const next = responses.length > 1 ? responses.shift()! : responses[0] ?? res();
		if (next instanceof Error) throw next;
		return next;
	}) as unknown as typeof fetch;
	return { calls, impl };
}

const dest = (type: ResolvedDestination["type"], settings: Record<string, string>, secrets: Record<string, string> = {}): ResolvedDestination => ({
	id: "cdest00000000000001",
	organisationId: "org_1",
	type,
	settings,
	secrets,
});

const OSS = { SHIELD360_EDITION: "oss" } as unknown as NodeJS.ProcessEnv;
const deps = (extra: Partial<SenderDeps> = {}): SenderDeps => ({ lookup: PUBLIC, env: OSS, ...extra });

describe("the private-network switch", () => {
	it("is off unless the deployment turns it on, and never on in the hosted edition", () => {
		expect(siemAllowsPrivateNetwork({} as unknown as NodeJS.ProcessEnv)).toBe(false);
		expect(siemAllowsPrivateNetwork({ SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true" } as unknown as NodeJS.ProcessEnv)).toBe(true);
		expect(siemAllowsPrivateNetwork({ SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true", SHIELD360_EDITION: "enterprise" } as unknown as NodeJS.ProcessEnv)).toBe(true);
		expect(siemAllowsPrivateNetwork({ SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true", SHIELD360_EDITION: "cloud" } as unknown as NodeJS.ProcessEnv)).toBe(false);
		expect(siemFetchNetworkOptions({} as unknown as NodeJS.ProcessEnv)).toEqual({ allowPrivateNetwork: false, allowHttp: false });
	});
});

describe("SSRF refusal for HTTP destinations", () => {
	const hook = dest("webhook", { url: "https://hooks.internal.example/x" }, { signingSecret: SIGNING });

	it("refuses a host that resolves to a private address, without connecting", async () => {
		const { calls, impl } = fakeFetch();
		await expect(sendOnce(hook, EVENTS, deps({ fetchImpl: impl, lookup: PRIVATE }))).rejects.toMatchObject({ name: "DeliveryError", retryable: false });
		expect(calls).toHaveLength(0);
	});

	it("refuses cloud metadata even where private networks are allowed", async () => {
		const { calls, impl } = fakeFetch();
		const env = { SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true" } as unknown as NodeJS.ProcessEnv;
		await expect(sendOnce(hook, EVENTS, deps({ fetchImpl: impl, lookup: METADATA, env }))).rejects.toBeInstanceOf(DeliveryError);
		await expect(sendOnce(dest("webhook", { url: "https://169.254.169.254/latest" }, { signingSecret: SIGNING }), EVENTS, deps({ fetchImpl: impl, env }))).rejects.toBeInstanceOf(DeliveryError);
		expect(calls).toHaveLength(0);
	});

	it("allows a private SIEM when a self-hosted deployment opts in", async () => {
		const { calls, impl } = fakeFetch();
		const env = { SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true", SHIELD360_EDITION: "enterprise" } as unknown as NodeJS.ProcessEnv;
		await sendOnce(hook, EVENTS, deps({ fetchImpl: impl, lookup: PRIVATE, env }));
		expect(calls).toHaveLength(1);
	});

	it("ignores the opt-in in the hosted edition", async () => {
		const { calls, impl } = fakeFetch();
		const env = { SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true", SHIELD360_EDITION: "cloud" } as unknown as NodeJS.ProcessEnv;
		await expect(sendOnce(hook, EVENTS, deps({ fetchImpl: impl, lookup: PRIVATE, env }))).rejects.toBeInstanceOf(DeliveryError);
		expect(calls).toHaveLength(0);
	});

	it("does not follow a redirect to a private address", async () => {
		const redirect = res(null, 302, { location: "https://internal.example/" });
		const { calls, impl } = fakeFetch([redirect]);
		const lookup = async (host: string) => (host === "internal.example" ? [{ address: "192.168.1.10" }] : [{ address: "93.184.216.34" }]);
		await expect(sendOnce(hook, EVENTS, deps({ fetchImpl: impl, lookup }))).rejects.toMatchObject({ retryable: false });
		expect(calls).toHaveLength(1);
	});
});

describe("SSRF refusal for syslog", () => {
	it("refuses private, loopback and metadata addresses by default", async () => {
		await expect(resolveSyslogTarget("siem.corp", { lookup: PRIVATE })).rejects.toThrow(/private or loopback/);
		await expect(resolveSyslogTarget("127.0.0.1")).rejects.toThrow(/private or loopback/);
		await expect(resolveSyslogTarget("localhost")).rejects.toThrow(/private or loopback/);
		await expect(resolveSyslogTarget("169.254.169.254", { allowPrivateNetwork: true })).rejects.toThrow(/metadata/);
		await expect(resolveSyslogTarget("metadata.google.internal", { allowPrivateNetwork: true })).rejects.toThrow(/metadata/);
		await expect(resolveSyslogTarget("mixed.example", { lookup: async () => [{ address: "93.184.216.34" }, { address: "10.1.1.1" }] })).rejects.toThrow(
			/private/
		);
	});

	it("allows a private syslog server when the deployment opts in, and connects to the checked address", async () => {
		expect(await resolveSyslogTarget("siem.corp", { lookup: PRIVATE, allowPrivateNetwork: true })).toEqual({ address: "10.0.0.5", servername: "siem.corp" });
		const sent: { target: unknown; payload: string }[] = [];
		const syslogSend = async (target: unknown, payload: string) => void sent.push({ target, payload });
		const env = { SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true" } as unknown as NodeJS.ProcessEnv;
		await sendOnce(dest("syslog", { host: "siem.corp", port: "6514", format: "cef" }), EVENTS, { lookup: PRIVATE, env, syslogSend });
		expect(sent[0].target).toEqual({ address: "10.0.0.5", servername: "siem.corp", port: 6514, ca: undefined });
		expect(sent[0].payload).toMatch(/^\d+ <107>1 .* CEF:0\|Shield360\|/);
	});

	it("tries the next resolved address when one refuses the connection (IPv6 listed, IPv4 listening)", async () => {
		const env = { SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true" } as unknown as NodeJS.ProcessEnv;
		const lookup = async () => [{ address: "fd00::5" }, { address: "10.0.0.5" }, { address: "10.0.0.5" }];
		const tried: string[] = [];
		const syslogSend = async (target: { address: string }) => {
			tried.push(target.address);
			if (target.address === "fd00::5") throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
		};
		await sendOnce(dest("syslog", { host: "siem.corp", port: "6514", format: "cef" }), EVENTS, { lookup, env, syslogSend });
		expect(tried).toEqual(["fd00::5", "10.0.0.5"]);
	});

	it("does not try another address after a TLS failure, and reports the last error when every address refuses", async () => {
		const env = { SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true" } as unknown as NodeJS.ProcessEnv;
		const lookup = async () => [{ address: "10.0.0.5" }, { address: "10.0.0.6" }];
		const tlsFail = jest.fn(async () => {
			throw Object.assign(new Error("self-signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
		});
		await expect(sendOnce(dest("syslog", { host: "siem.corp", port: "6514", format: "cef" }), EVENTS, { lookup, env, syslogSend: tlsFail })).rejects.toMatchObject({
			name: "DeliveryError",
		});
		expect(tlsFail).toHaveBeenCalledTimes(1);

		const refused = jest.fn(async (target: { address: string }) => {
			throw Object.assign(new Error(`connect ECONNREFUSED ${target.address}`), { code: "ECONNREFUSED" });
		});
		await expect(sendOnce(dest("syslog", { host: "siem.corp", port: "6514", format: "cef" }), EVENTS, { lookup, env, syslogSend: refused })).rejects.toThrow(
			/10\.0\.0\.6/
		);
		expect(refused).toHaveBeenCalledTimes(2);
	});

	it("refuses the private syslog server without the opt-in, before connecting", async () => {
		const syslogSend = jest.fn();
		await expect(sendOnce(dest("syslog", { host: "siem.corp", port: "6514", format: "json" }), EVENTS, { lookup: PRIVATE, env: OSS, syslogSend })).rejects.toMatchObject({
			retryable: false,
		});
		expect(syslogSend).not.toHaveBeenCalled();
	});
});

describe("what each destination receives", () => {
	it("Splunk: the HEC endpoint with the Splunk authorization scheme", async () => {
		const { calls, impl } = fakeFetch([res('{"text":"Success","code":0}')]);
		await sendOnce(dest("splunk_hec", { url: "https://splunk.example.com:8088", sourcetype: "shield360:ocsf" }, { token: TOKEN }), EVENTS, deps({ fetchImpl: impl }));
		expect(calls[0].url).toBe("https://splunk.example.com:8088/services/collector/event");
		expect(calls[0].init.headers).toMatchObject({ Authorization: `Splunk ${TOKEN}` });
		expect(JSON.parse(String(calls[0].init.body)).event.metadata.uid).toBe(EVENTS[0].id);
	});

	it("Datadog: the site's intake host with the API key header", async () => {
		const { calls, impl } = fakeFetch([res("{}", 202)]);
		await sendOnce(dest("datadog", { site: "datadoghq.eu" }, { apiKey: API_KEY }), EVENTS, deps({ fetchImpl: impl }));
		expect(calls[0].url).toBe("https://http-intake.logs.datadoghq.eu/api/v2/logs");
		expect(calls[0].init.headers).toMatchObject({ "DD-API-KEY": API_KEY });
	});

	it("Elastic: _bulk with an API key, and a partial failure is a failure", async () => {
		const ok = res(JSON.stringify({ errors: false, items: [{ create: { status: 201 } }] }));
		const { calls, impl } = fakeFetch([ok]);
		await sendOnce(dest("elastic", { url: "https://es.example.com", index: "shield360-security" }, { apiKey: API_KEY }), EVENTS, deps({ fetchImpl: impl }));
		expect(calls[0].url).toBe("https://es.example.com/_bulk");
		expect(calls[0].init.headers).toMatchObject({ Authorization: `ApiKey ${API_KEY}`, "Content-Type": "application/x-ndjson" });

		const partial = res(JSON.stringify({ errors: true, items: [{ create: { status: 400, error: { type: "mapper_parsing_exception" } } }] }));
		const second = fakeFetch([partial]);
		await expect(
			sendOnce(dest("elastic", { url: "https://es.example.com", index: "x" }, { apiKey: API_KEY }), EVENTS, deps({ fetchImpl: second.impl }))
		).rejects.toMatchObject({ retryable: false, status: 400 });
	});

	it("webhook: NDJSON with a signature the receiver can verify", async () => {
		const { calls, impl } = fakeFetch();
		await sendOnce(dest("webhook", { url: "https://hooks.example.com/x" }, { signingSecret: SIGNING }), EVENTS, deps({ fetchImpl: impl, nowSeconds: () => 1759060800 }));
		const headers = calls[0].init.headers as Record<string, string>;
		expect(headers["Content-Type"]).toBe("application/x-ndjson");
		expect(headers["Shield360-Event-Count"]).toBe("1");
		expect(verifyWebhookSignature(SIGNING, String(calls[0].init.body), headers["Shield360-Signature"], 1759060810)).toBe(true);
	});

	it("Sentinel: a client-credentials token from Entra, then the DCR stream with it", async () => {
		clearSentinelTokens();
		const { calls, impl } = fakeFetch([res(JSON.stringify({ access_token: "tok-1", expires_in: 3600 })), res(null, 204)]);
		const sentinel = dest(
			"sentinel",
			{
				dceEndpoint: "https://dce-1.eastus-1.ingest.monitor.azure.com",
				dcrImmutableId: "dcr-" + "a".repeat(32),
				streamName: "Custom-Shield360Security_CL",
				tenantId: "11111111-2222-3333-4444-555555555555",
				clientId: "66666666-7777-8888-9999-000000000000",
			},
			{ clientSecret: CLIENT_SECRET }
		);
		await sendOnce(sentinel, EVENTS, deps({ fetchImpl: impl }));
		expect(calls[0].url).toBe("https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/oauth2/v2.0/token");
		const form = new URLSearchParams(String(calls[0].init.body));
		expect(form.get("grant_type")).toBe("client_credentials");
		expect(form.get("scope")).toBe("https://monitor.azure.com//.default");
		expect(calls[1].url).toBe(
			`https://dce-1.eastus-1.ingest.monitor.azure.com/dataCollectionRules/dcr-${"a".repeat(32)}/streams/Custom-Shield360Security_CL?api-version=2023-01-01`
		);
		expect(calls[1].init.headers).toMatchObject({ Authorization: "Bearer tok-1" });
		expect(JSON.parse(String(calls[1].init.body))[0].EventId).toBe(EVENTS[0].id);
		// The token is reused until it nears expiry.
		await sendOnce(sentinel, EVENTS, deps({ fetchImpl: impl }));
		expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
	});

	it("S3: gzip NDJSON through the customer's role, with the minted external ID", async () => {
		const puts: { dest: ResolvedDestination; key: string; body: Buffer }[] = [];
		const s3Put = async (d: ResolvedDestination, o: { key: string; body: Buffer }) => void puts.push({ dest: d, key: o.key, body: o.body });
		const s3 = dest("s3", { bucket: "acme-logs", region: "us-east-1", prefix: "shield360/", roleArn: "arn:aws:iam::123456789012:role/R", externalId: "minted" });
		await sendOnce(s3, EVENTS, { s3Put });
		expect(puts[0].dest.settings.externalId).toBe("minted");
		expect(puts[0].key).toMatch(/^shield360\/year=2025\/month=09\/day=28\/shield360-.*\.ndjson\.gz$/);
		expect(JSON.parse(gunzipSync(puts[0].body).toString()).metadata.uid).toBe(EVENTS[0].id);
		await expect(sendOnce(dest("s3", { ...s3.settings, externalId: "" }), EVENTS, { s3Put })).rejects.toMatchObject({ retryable: false });
	});
});

describe("failures", () => {
	it("classifies refusals: 401 is final, 429 and 5xx are worth retrying", async () => {
		const splunk = dest("splunk_hec", { url: "https://splunk.example.com" }, { token: TOKEN });
		await expect(sendOnce(splunk, EVENTS, deps({ fetchImpl: fakeFetch([res("no", 401)]).impl }))).rejects.toMatchObject({
			retryable: false,
			status: 401,
		});
		await expect(sendOnce(splunk, EVENTS, deps({ fetchImpl: fakeFetch([res("busy", 429)]).impl }))).rejects.toMatchObject({
			retryable: true,
		});
		await expect(sendOnce(splunk, EVENTS, deps({ fetchImpl: fakeFetch([res("down", 503)]).impl }))).rejects.toMatchObject({
			retryable: true,
		});
		await expect(sendOnce(splunk, EVENTS, deps({ fetchImpl: fakeFetch([new Error("ECONNRESET")]).impl }))).rejects.toMatchObject({ retryable: true });
	});

	it("never repeats a secret a destination echoed back", async () => {
		const echo = res(`invalid token ${TOKEN}`, 403);
		const err = await sendOnce(dest("splunk_hec", { url: "https://splunk.example.com" }, { token: TOKEN }), EVENTS, deps({ fetchImpl: fakeFetch([echo]).impl })).catch(
			(e) => e
		);
		expect(err).toBeInstanceOf(DeliveryError);
		expect(String(err.message)).not.toContain(TOKEN);
	});

	it("retries transient failures with backoff, then succeeds", async () => {
		const sleeps: number[] = [];
		const { calls, impl } = fakeFetch([res("", 503), res("", 502), res("{}")]);
		const result = await sendWithRetry(dest("webhook", { url: "https://hooks.example.com" }, { signingSecret: SIGNING }), EVENTS, deps({ fetchImpl: impl }), {
			attempts: 3,
			baseDelayMs: 100,
			maxDelayMs: 1000,
			sleep: async (ms) => void sleeps.push(ms),
			random: () => 0.5,
		});
		expect(result.attempts).toBe(3);
		expect(calls).toHaveLength(3);
		expect(sleeps).toEqual([100, 200]);
	});

	it("gives up after the last attempt, and does not retry what cannot succeed", async () => {
		const sleep = jest.fn(async () => undefined);
		const down = fakeFetch([res("", 503)]);
		await expect(
			sendWithRetry(dest("webhook", { url: "https://hooks.example.com" }, { signingSecret: SIGNING }), EVENTS, deps({ fetchImpl: down.impl }), { attempts: 3, sleep })
		).rejects.toMatchObject({ retryable: true });
		expect(down.calls).toHaveLength(3);

		const denied = fakeFetch([res("", 401)]);
		await expect(
			sendWithRetry(dest("webhook", { url: "https://hooks.example.com" }, { signingSecret: SIGNING }), EVENTS, deps({ fetchImpl: denied.impl }), { attempts: 3, sleep })
		).rejects.toMatchObject({ retryable: false });
		expect(denied.calls).toHaveLength(1);
	});

	it("grows the backoff exponentially, capped, with bounded jitter", () => {
		expect([0, 1, 2, 3, 10].map((n) => backoffDelay(n, 1000, 8000, () => 0.5))).toEqual([1000, 2000, 4000, 8000, 8000]);
		expect(backoffDelay(1, 1000, 8000, () => 0)).toBe(1500);
		expect(backoffDelay(1, 1000, 8000, () => 1)).toBe(2500);
	});
});
