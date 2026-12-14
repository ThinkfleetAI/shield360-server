/**
 * @jest-environment node
 */
// Destination configuration: what is accepted, how secrets are kept apart,
// encrypted and shown again only as a mask, and how errors are redacted.
import {
	checkBackfillFrom,
	decryptSecrets,
	encryptSecrets,
	eventsSentSince,
	healthOf,
	maskSecrets,
	parseBackfillInput,
	parseCreateInput,
	parsePatchInput,
	redactError,
	toView,
} from "@/lib/platform/siem/config";
import { MASKED_SECRET } from "@/lib/platform/siem/types";

// Made-up credentials, assembled so no secret-shaped literal sits in the source.
const TOKEN = ["hec", "token", "0000", "1111", "2222"].join("-");
const SIGNING = "s".repeat(40);
const CLIENT_SECRET = ["client", "secret", "value", "xyz"].join("~");

const env = { ...process.env };
beforeAll(() => {
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "unit-test-encryption-key";
});
afterAll(() => {
	process.env = env;
});

const splunk = (over: Record<string, unknown> = {}) => ({
	name: "SOC Splunk",
	type: "splunk_hec",
	categories: ["data_protection", "audit"],
	settings: { url: "https://splunk.example.com:8088/services/collector/event" },
	secrets: { token: TOKEN },
	...over,
});

describe("creating a destination", () => {
	it("accepts a valid Splunk destination and normalizes the URL", () => {
		const [err, input] = parseCreateInput(splunk());
		expect(err).toBeNull();
		expect(input).toMatchObject({
			name: "SOC Splunk",
			type: "splunk_hec",
			scope: "organisation",
			categories: ["data_protection", "audit"],
			settings: { url: "https://splunk.example.com:8088", sourcetype: "shield360:ocsf" },
			secrets: { token: TOKEN },
		});
	});

	it.each([
		["a body that is not an object", ["x"]],
		["no name", splunk({ name: " " })],
		["an unknown type", splunk({ type: "ftp" })],
		["an unknown scope", splunk({ scope: "everyone" })],
		["no categories", splunk({ categories: [] })],
		["an unknown category", splunk({ categories: ["data_protection", "keystrokes"] })],
		["no token", splunk({ secrets: {} })],
		["plain http", splunk({ settings: { url: "http://splunk.example.com:8088" } })],
		["credentials in the URL", splunk({ settings: { url: "https://u:p@splunk.example.com" } })],
		["a query string", splunk({ settings: { url: "https://splunk.example.com?x=1" } })],
		["a backfill in the future", splunk({ backfillFrom: new Date(Date.now() + 86400000).toISOString() })],
		["a backfill that is not a date", splunk({ backfillFrom: "yesterday-ish" })],
	])("refuses %s", (_name, body) => {
		const [err, input] = parseCreateInput(body);
		expect(input).toBeNull();
		expect(typeof err).toBe("string");
	});

	it("allows plain http only where the deployment allows it", () => {
		expect(parseCreateInput(splunk({ settings: { url: "http://splunk.internal:8088" } }), { allowHttp: true })[0]).toBeNull();
	});

	it("validates each destination type's own settings", () => {
		const sentinel = {
			name: "Sentinel",
			type: "sentinel",
			categories: ["audit"],
			settings: {
				dceEndpoint: "https://my-dce-abcd.eastus-1.ingest.monitor.azure.com",
				dcrImmutableId: "dcr-" + "0".repeat(32),
				tenantId: "11111111-2222-3333-4444-555555555555",
				clientId: "66666666-7777-8888-9999-000000000000",
			},
			secrets: { clientSecret: CLIENT_SECRET },
		};
		expect(parseCreateInput(sentinel)[0]).toBeNull();
		expect(parseCreateInput(sentinel)[1]?.settings.streamName).toBe("Custom-Shield360Security_CL");
		expect(parseCreateInput({ ...sentinel, settings: { ...sentinel.settings, dceEndpoint: "https://evil.example.com" } })[0]).toMatch(/not valid/);
		expect(parseCreateInput({ ...sentinel, settings: { ...sentinel.settings, tenantId: "nope" } })[0]).toMatch(/not valid/);

		const datadog = { name: "DD", type: "datadog", categories: ["audit"], settings: { site: "datadoghq.eu" }, secrets: { apiKey: TOKEN } };
		expect(parseCreateInput(datadog)[0]).toBeNull();
		expect(parseCreateInput({ ...datadog, settings: { site: "attacker.example" } })[0]).toMatch(/not valid/);

		const webhook = { name: "Hook", type: "webhook", categories: ["audit"], settings: { url: "https://hooks.example.com/x" }, secrets: { signingSecret: SIGNING } };
		expect(parseCreateInput(webhook)[0]).toBeNull();
		expect(parseCreateInput({ ...webhook, secrets: { signingSecret: "short" } })[0]).toMatch(/at least 32/);

		const s3 = {
			name: "Bucket",
			type: "s3",
			categories: ["audit"],
			settings: { bucket: "acme-security-logs", region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/Shield360SiemExport" },
		};
		expect(parseCreateInput(s3)[0]).toBeNull();
		expect(parseCreateInput({ ...s3, settings: { ...s3.settings, roleArn: "arn:aws:iam::123:role/x" } })[0]).toMatch(/not valid/);
		expect(parseCreateInput({ ...s3, settings: { ...s3.settings, bucket: "Bad_Bucket" } })[0]).toMatch(/not valid/);

		const syslog = { name: "Syslog", type: "syslog", categories: ["audit"], settings: { host: "siem.example.com", port: "6514", format: "cef" } };
		expect(parseCreateInput(syslog)[0]).toBeNull();
		expect(parseCreateInput({ ...syslog, settings: { ...syslog.settings, port: "70000" } })[0]).toMatch(/not valid/);
		expect(parseCreateInput({ ...syslog, settings: { ...syslog.settings, host: "bad host!" } })[0]).toMatch(/not valid/);
		expect(parseCreateInput({ ...syslog, settings: { ...syslog.settings, format: "xml" } })[0]).toMatch(/not valid/);
	});

	it("never takes an S3 external ID from the caller", () => {
		const [, input] = parseCreateInput({
			name: "Bucket",
			type: "s3",
			categories: ["audit"],
			settings: { bucket: "acme-logs", region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/R", externalId: "someone-elses-id" },
		});
		expect(input?.settings.externalId).toBeUndefined();
	});
});

describe("changing a destination", () => {
	const existing = { type: "splunk_hec" as const, settings: { url: "https://splunk.example.com:8088", sourcetype: "shield360:ocsf" }, secrets: { token: TOKEN } };

	it("keeps stored secrets when they are left blank", () => {
		const [err, patch] = parsePatchInput({ settings: { url: "https://splunk.example.com:8088", sourcetype: "acme_ocsf", index: "sec" }, secrets: {} }, existing);
		expect(err).toBeNull();
		expect(patch?.secrets).toEqual({ token: TOKEN });
		expect(patch?.settings).toMatchObject({ sourcetype: "acme_ocsf", index: "sec" });
	});

	it("requires the secrets again when where the data goes changes", () => {
		const [err] = parsePatchInput({ settings: { url: "https://attacker.example.com" } }, existing);
		expect(err).toMatch(/enter the credentials again/);
		const [ok, patch] = parsePatchInput({ settings: { url: "https://new-splunk.example.com" }, secrets: { token: "new-" + TOKEN } }, existing);
		expect(ok).toBeNull();
		expect(patch?.secrets).toEqual({ token: "new-" + TOKEN });
	});

	it("refuses a type change and a non-boolean pause", () => {
		expect(parsePatchInput({ type: "webhook" }, existing)[0]).toMatch(/cannot change/);
		expect(parsePatchInput({ paused: "yes" }, existing)[0]).toMatch(/true or false/);
		expect(parsePatchInput({ paused: true }, existing)).toEqual([null, { paused: true }]);
	});

	it("keeps the S3 external ID it minted, whatever the request says", () => {
		const s3 = { type: "s3" as const, settings: { bucket: "acme-logs", region: "us-east-1", roleArn: "arn:aws:iam::123456789012:role/R", externalId: "minted-id" }, secrets: {} };
		const [, patch] = parsePatchInput({ settings: { ...s3.settings, prefix: "p/", externalId: "attacker-id" } }, s3);
		expect(patch?.settings?.externalId).toBe("minted-id");
	});
});

describe("secrets at rest and on the way out", () => {
	it("encrypts with the app-level crypto and decrypts back", () => {
		const stored = encryptSecrets({ token: TOKEN })!;
		expect(stored.startsWith("enc:v1:")).toBe(true);
		expect(stored).not.toContain(TOKEN);
		expect(decryptSecrets(stored)).toEqual({ token: TOKEN });
		expect(encryptSecrets({})).toBeNull();
		expect(decryptSecrets(null)).toEqual({});
		expect(decryptSecrets("enc:v1:garbage")).toEqual({});
	});

	it("shows a stored secret only as a mask", () => {
		expect(maskSecrets("splunk_hec", encryptSecrets({ token: TOKEN }))).toEqual({ token: MASKED_SECRET });
		expect(maskSecrets("splunk_hec", null)).toEqual({});
	});

	it("never puts a secret in the API view", () => {
		const view = toView({
			id: "cdest00000000000001",
			name: "SOC",
			type: "splunk_hec",
			projectId: null,
			settings: { url: "https://splunk.example.com" },
			credentials: encryptSecrets({ token: TOKEN }),
			categories: ["audit", "bogus"],
			paused: false,
			startFrom: new Date(),
			createdAt: new Date(),
			updatedAt: new Date(),
			lastAttemptAt: null,
			lastSuccessAt: null,
			lastError: null,
			lastErrorAt: null,
			lagSeconds: null,
			sentByHour: {},
			consecutiveFailures: 0,
			nextAttemptAt: null,
		});
		const json = JSON.stringify(view);
		expect(json).not.toContain(TOKEN);
		expect(json).not.toContain("enc:v1");
		expect(view.credentials).toEqual({ token: MASKED_SECRET });
		expect(view.categories).toEqual(["audit"]);
		expect(view.scope).toBe("organisation");
	});

	it("redacts secrets, auth headers, tokens and signed URLs from an error", () => {
		const raw = `Splunk ${TOKEN} refused: Authorization: Bearer abc.def.ghi at https://x.example.com/p?sig=zzz&token=yyy "api_key":"k-123" client_secret=${CLIENT_SECRET}\nline2`;
		const out = redactError(new Error(raw), [TOKEN, CLIENT_SECRET]);
		for (const leaked of [TOKEN, CLIENT_SECRET, "abc.def.ghi", "sig=zzz", "k-123", "\n"]) expect([leaked, out.includes(leaked)]).toEqual([leaked, false]);
		expect(out.length).toBeLessThanOrEqual(300);
	});
});

describe("backfill and health", () => {
	it("accepts a past date within retention only", () => {
		const now = new Date("2026-09-28T00:00:00Z");
		expect(checkBackfillFrom(new Date("2026-09-01T00:00:00Z"), now)).toBeNull();
		expect(checkBackfillFrom(new Date("2026-10-01T00:00:00Z"), now)).toMatch(/future/);
		expect(checkBackfillFrom(new Date("2024-01-01T00:00:00Z"), now)).toMatch(/at most/);
		expect(parseBackfillInput({ from: "2026-09-01T00:00:00Z" }, now)[0]).toBeNull();
		expect(parseBackfillInput({}, now)[0]).toMatch(/date/);
	});

	it("counts the events sent in the last 24 hours", () => {
		const now = new Date("2026-09-28T12:30:00Z");
		expect(eventsSentSince({ "2026-09-28T12": 5, "2026-09-27T13": 7, "2026-09-27T11": 100, junk: 3 }, now)).toBe(12);
	});

	it("derives a status from the delivery state", () => {
		const base = {
			paused: false,
			consecutiveFailures: 0,
			lastSuccessAt: new Date(),
			lagSeconds: 0,
			lastAttemptAt: null,
			lastError: null,
			lastErrorAt: null,
			sentByHour: {},
			nextAttemptAt: null,
		} as unknown as Parameters<typeof healthOf>[0];
		expect(healthOf(base).status).toBe("healthy");
		expect(healthOf({ ...base, paused: true }).status).toBe("paused");
		expect(healthOf({ ...base, consecutiveFailures: 2 }).status).toBe("failing");
		expect(healthOf({ ...base, lastSuccessAt: null }).status).toBe("pending");
		expect(healthOf({ ...base, lagSeconds: 3600 }).status).toBe("lagging");
	});
});
