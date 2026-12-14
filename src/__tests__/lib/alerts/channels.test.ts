/**
 * @jest-environment node
 *
 * Channels: the payload each one is sent, the webhook signature and how a
 * receiver verifies it, that secrets are stored encrypted and never shown or
 * logged, and that nothing is sent to a private or metadata address.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { createHmac } from "crypto";
import { formatEmail, formatPagerDuty, formatSlack, formatTeams, formatWebhook, absoluteLink, appBaseUrl, type AlertMessage } from "@/lib/alerts/channels/format";
import { signWebhookBody, verifyWebhookSignature } from "@/lib/alerts/channels/signature";
import {
	checkChannelUrl,
	decryptChannelSecret,
	encryptChannelSecret,
	maskSecret,
	parseChannelInput,
	scrub,
	toChannelView,
	PAGERDUTY_EVENTS_URL,
} from "@/lib/alerts/channels/types";
import { sendToChannel } from "@/lib/alerts/channels/send";
import { emailSetup } from "@/lib/alerts/email/transport";

process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "test-only-encryption-key-for-alerts";

// Built from parts so no credential-shaped literal sits in the source.
const SLACK_URL = ["https://hooks.slack.com/services", "T0000", "B0000", "abcdefghijklmnopqrstuvwx"].join("/");
const TEAMS_URL = "https://prod-12.westus.logic.azure.com:443/workflows/abc123/triggers/manual/paths/invoke?api-version=2016-06-01&sig=" + "s".repeat(40);
const ROUTING = "R".repeat(8) + "0123456789abcdef" + "Z".repeat(8);
const SIGNING = "whsec-" + "q".repeat(32);
const HOOK_URL = "https://receiver.example.com/shield360/alerts";

const MESSAGE: AlertMessage = {
	deliveryId: "dlv_1",
	alertId: "evt_1",
	kind: "spend.threshold",
	severity: "critical",
	status: "firing",
	action: "fire",
	title: "AI spend is $150.00 in the last 1 day, over $100.00",
	body: "Engineering <team> & friends",
	url: "https://app.shield360.ai/costs",
	firedAt: "2026-09-27T12:00:00.000Z",
	resolvedAt: null,
	occurrences: 3,
	value: 150,
	projectId: "proj_a",
	projectName: "Production",
	attributes: { spent: 150, threshold: 100 },
};

/** The jest setup replaces the global Response, so replies are plain objects with what safe-fetch reads. */
const reply = (status: number, headers: Record<string, string> = {}) => ({
	ok: status >= 200 && status < 300,
	status,
	headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
	body: null,
	text: async () => (status < 300 ? "ok" : "no"),
});
const okFetch = () => jest.fn(async () => reply(200)) as unknown as typeof fetch & jest.Mock;
const publicLookup = async () => [{ address: "93.184.216.34" }];
const channel = (type: string, secret: Record<string, string>, config = {}) => ({ id: "chn_1", type, config, secret: encryptChannelSecret(secret) });

describe("payloads", () => {
	it("Slack: a header, the body escaped, the facts, and a button to the source", () => {
		const payload = formatSlack(MESSAGE) as any;
		expect(payload.text).toBe("Critical: AI spend is $150.00 in the last 1 day, over $100.00");
		expect(payload.blocks[0]).toEqual({ type: "header", text: { type: "plain_text", text: payload.text, emoji: false } });
		expect(payload.blocks[1].text.text).toBe("Engineering &lt;team&gt; &amp; friends");
		expect(payload.blocks[2].elements[0].text).toContain("*Project:* Production");
		expect(payload.blocks[2].elements[0].text).toContain("*Occurrences:* 3");
		expect(payload.blocks[3].elements[0]).toMatchObject({ type: "button", url: "https://app.shield360.ai/costs" });
		expect((formatSlack({ ...MESSAGE, action: "resolve" }) as any).text).toMatch(/^Resolved: /);
		expect((formatSlack({ ...MESSAGE, url: null }) as any).blocks.some((b: any) => b.type === "actions")).toBe(false);
	});

	it("Teams: an Adaptive Card in the message envelope Workflows accepts", () => {
		const payload = formatTeams(MESSAGE) as any;
		expect(payload.type).toBe("message");
		const attachment = payload.attachments[0];
		expect(attachment.contentType).toBe("application/vnd.microsoft.card.adaptive");
		expect(attachment.content).toMatchObject({ type: "AdaptiveCard", version: "1.4" });
		expect(attachment.content.body[0]).toMatchObject({ type: "TextBlock", color: "Attention", weight: "Bolder" });
		expect(attachment.content.body[2].facts).toEqual(expect.arrayContaining([{ title: "Severity", value: "Critical" }]));
		expect(attachment.content.actions).toEqual([{ type: "Action.OpenUrl", title: "Open in Shield360", url: MESSAGE.url }]);
		expect((formatTeams({ ...MESSAGE, action: "resolve" }) as any).attachments[0].content.body[0].color).toBe("Good");
	});

	it("PagerDuty: an Events v2 trigger keyed to the alert, and a bare resolve", () => {
		const trigger = formatPagerDuty(MESSAGE, ROUTING) as any;
		expect(trigger).toMatchObject({
			routing_key: ROUTING,
			event_action: "trigger",
			dedup_key: "shield360-evt_1",
			payload: {
				summary: "Critical: AI spend is $150.00 in the last 1 day, over $100.00",
				source: "Shield360 / Production",
				severity: "critical",
				timestamp: MESSAGE.firedAt,
				class: "spend.threshold",
				custom_details: { occurrences: 3, value: 150, spent: 150, threshold: 100 },
			},
			client: "Shield360",
			client_url: MESSAGE.url,
		});
		expect(formatPagerDuty({ ...MESSAGE, action: "resolve" }, ROUTING)).toEqual({ routing_key: ROUTING, event_action: "resolve", dedup_key: "shield360-evt_1" });
		expect((formatPagerDuty({ ...MESSAGE, severity: "warning" }, ROUTING) as any).payload.severity).toBe("warning");
		expect((formatPagerDuty({ ...MESSAGE, action: "test" }, ROUTING) as any).payload.severity).toBe("info");
	});

	it("webhook: a typed JSON envelope with the delivery id", () => {
		const body = formatWebhook(MESSAGE, new Date("2026-09-27T12:00:05Z")) as any;
		expect(body).toMatchObject({
			id: "dlv_1",
			type: "alert.fired",
			createdAt: "2026-09-27T12:00:05.000Z",
			alert: { id: "evt_1", kind: "spend.threshold", severity: "critical", status: "firing", url: MESSAGE.url, attributes: MESSAGE.attributes },
		});
		expect((formatWebhook({ ...MESSAGE, action: "resolve", status: "resolved" }, new Date()) as any).type).toBe("alert.resolved");
	});

	it("email: a subject with no line breaks and HTML that escapes the alert", () => {
		const email = formatEmail({ ...MESSAGE, title: "a\r\nBcc: x@evil.example" });
		expect(email.subject).not.toMatch(/[\r\n]/);
		expect(email.html).toContain("Engineering &lt;team&gt; &amp; friends");
		expect(email.text).toContain("Open in Shield360: https://app.shield360.ai/costs");
	});

	it("links: paths are joined to the deployment's address; nothing else is invented", () => {
		expect(appBaseUrl({ NEXTAUTH_URL: "https://app.shield360.ai/" })).toBe("https://app.shield360.ai");
		expect(appBaseUrl({})).toBeNull();
		expect(absoluteLink("/costs", "https://app.shield360.ai")).toBe("https://app.shield360.ai/costs");
		expect(absoluteLink("/costs", null)).toBeNull();
		expect(absoluteLink("javascript:alert(1)", "https://app.shield360.ai")).toBeNull();
	});
});

describe("webhook signatures", () => {
	it("signs `${timestamp}.${body}` with HMAC-SHA256, as documented", () => {
		const body = JSON.stringify(formatWebhook(MESSAGE, new Date()));
		const expected = createHmac("sha256", SIGNING).update(`1790000000.${body}`).digest("hex");
		expect(signWebhookBody(SIGNING, 1790000000, body)).toBe(`v1=${expected}`);
	});

	it("verifies a genuine delivery and refuses a tampered, wrongly keyed or replayed one", () => {
		const now = Date.UTC(2026, 8, 27, 12, 0, 0);
		const ts = Math.floor(now / 1000);
		const body = JSON.stringify({ hello: "world" });
		const signature = signWebhookBody(SIGNING, ts, body);
		expect(verifyWebhookSignature({ secret: SIGNING, timestamp: String(ts), signature, body, now })).toBe(true);
		expect(verifyWebhookSignature({ secret: SIGNING, timestamp: ts, signature, body: body + " ", now })).toBe(false);
		expect(verifyWebhookSignature({ secret: "another-secret-value-123", timestamp: ts, signature, body, now })).toBe(false);
		expect(verifyWebhookSignature({ secret: SIGNING, timestamp: ts + 1, signature, body, now })).toBe(false);
		expect(verifyWebhookSignature({ secret: SIGNING, timestamp: ts, signature, body, now: now + 301_000 })).toBe(false);
		expect(verifyWebhookSignature({ secret: SIGNING, timestamp: ts, signature: null, body, now })).toBe(false);
		expect(verifyWebhookSignature({ secret: SIGNING, timestamp: "soon", signature, body, now })).toBe(false);
	});

	it("sends the signature and timestamp headers a receiver can verify", async () => {
		const fetchImpl = okFetch();
		const now = new Date("2026-09-27T12:00:00Z");
		const result = await sendToChannel(channel("webhook", { url: HOOK_URL, signingSecret: SIGNING }), MESSAGE, { fetchImpl, lookup: publicLookup, now: () => now });
		expect(result).toEqual({ ok: true });
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe(HOOK_URL);
		const headers = init.headers as Record<string, string>;
		expect(headers["X-Shield360-Event"]).toBe("alert.fired");
		expect(headers["X-Shield360-Delivery"]).toBe("dlv_1");
		expect(
			verifyWebhookSignature({
				secret: SIGNING,
				timestamp: headers["X-Shield360-Timestamp"],
				signature: headers["X-Shield360-Signature"],
				body: init.body as string,
				now: now.getTime(),
			})
		).toBe(true);
	});
});

describe("sending", () => {
	it("posts each HTTP type to its own destination", async () => {
		for (const [type, secret, target] of [
			["slack", { url: SLACK_URL }, SLACK_URL],
			["teams", { url: TEAMS_URL }, new URL(TEAMS_URL).toString()],
		] as const) {
			const fetchImpl = okFetch();
			expect(await sendToChannel(channel(type, secret), MESSAGE, { fetchImpl, lookup: publicLookup })).toEqual({ ok: true });
			expect(fetchImpl.mock.calls[0][0]).toBe(target);
			expect(fetchImpl.mock.calls[0][1].redirect).toBe("manual");
		}
		const fetchImpl = okFetch();
		await sendToChannel(channel("pagerduty", { routingKey: ROUTING }), MESSAGE, { fetchImpl, lookup: publicLookup });
		expect(fetchImpl.mock.calls[0][0]).toBe(PAGERDUTY_EVENTS_URL);
		expect(JSON.parse(fetchImpl.mock.calls[0][1].body).routing_key).toBe(ROUTING);
	});

	it("resolves a PagerDuty test incident as soon as it is opened", async () => {
		const fetchImpl = okFetch();
		await sendToChannel(channel("pagerduty", { routingKey: ROUTING }), { ...MESSAGE, action: "test" }, { fetchImpl, lookup: publicLookup });
		expect(fetchImpl.mock.calls.map((c: any) => JSON.parse(c[1].body).event_action)).toEqual(["trigger", "resolve"]);
	});

	it("classifies failures: 5xx and 429 retry, other 4xx do not", async () => {
		const answering = (status: number) => jest.fn(async () => reply(status)) as unknown as typeof fetch;
		const hook = channel("slack", { url: SLACK_URL });
		expect(await sendToChannel(hook, MESSAGE, { fetchImpl: answering(503), lookup: publicLookup })).toMatchObject({ ok: false, status: 503, permanent: false });
		expect(await sendToChannel(hook, MESSAGE, { fetchImpl: answering(429), lookup: publicLookup })).toMatchObject({ ok: false, permanent: false });
		expect(await sendToChannel(hook, MESSAGE, { fetchImpl: answering(404), lookup: publicLookup })).toMatchObject({ ok: false, status: 404, permanent: true });
	});

	it("skips email, without retrying, when no transport is set up", async () => {
		const result = await sendToChannel({ id: "c", type: "email", config: { recipients: ["a@example.com"] }, secret: null }, MESSAGE, { email: null });
		expect(result).toMatchObject({ ok: false, skipped: true, permanent: true });
	});

	it("sends email through the transport", async () => {
		const send = jest.fn(async () => undefined);
		const result = await sendToChannel({ id: "c", type: "email", config: { recipients: ["a@example.com"] }, secret: null }, MESSAGE, { email: { name: "ses", send } });
		expect(result).toEqual({ ok: true });
		expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: ["a@example.com"], subject: expect.stringContaining("[Shield360] Critical:") }));
	});
});

describe("SSRF", () => {
	it("refuses private, loopback, link-local and metadata addresses when a channel is saved", () => {
		for (const url of [
			"https://127.0.0.1/hook",
			"https://10.0.0.5/hook",
			"https://169.254.169.254/latest/meta-data",
			"https://[::1]/hook",
			"https://localhost/hook",
			"https://metadata.google.internal/computeMetadata",
			"https://192.168.1.10/hook",
		]) {
			expect([url, checkChannelUrl(url, "webhook")[0]]).toEqual([url, expect.stringMatching(/private, local or cloud metadata/)]);
		}
		expect(checkChannelUrl("http://receiver.example.com/x", "webhook")[0]).toMatch(/https/);
		expect(checkChannelUrl("https://user:pass@receiver.example.com/x", "webhook")[0]).toBeTruthy();
		expect(checkChannelUrl("https://evil.example.com/services/x", "slack")[0]).toMatch(/hooks.slack.com/);
		expect(checkChannelUrl("https://evil.example.com/workflows", "teams")[0]).toMatch(/Teams/);
		expect(checkChannelUrl(HOOK_URL, "webhook")).toEqual([null, HOOK_URL]);
	});

	it("refuses to send when the host resolves to a private or metadata address, without calling fetch", async () => {
		for (const address of ["10.1.2.3", "169.254.169.254", "127.0.0.1", "fd00::1"]) {
			const fetchImpl = okFetch();
			const result = await sendToChannel(channel("webhook", { url: HOOK_URL, signingSecret: SIGNING }), MESSAGE, {
				fetchImpl,
				lookup: async () => [{ address }],
			});
			expect([address, result]).toEqual([address, expect.objectContaining({ ok: false, permanent: true, error: expect.stringMatching(/private, local or cloud metadata/) })]);
			expect(fetchImpl).not.toHaveBeenCalled();
		}
	});

	it("refuses a redirect to an internal address", async () => {
		const fetchImpl = jest.fn(async () => reply(302, { location: "https://169.254.169.254/latest/meta-data" })) as unknown as typeof fetch & jest.Mock;
		const result = await sendToChannel(channel("webhook", { url: HOOK_URL, signingSecret: SIGNING }), MESSAGE, { fetchImpl, lookup: publicLookup });
		expect(result).toMatchObject({ ok: false, permanent: true });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});
});

describe("secrets", () => {
	it("are stored encrypted, and decrypt back", () => {
		const stored = encryptChannelSecret({ url: SLACK_URL });
		expect(stored.startsWith("enc:v1:")).toBe(true);
		expect(stored).not.toContain("hooks.slack.com");
		expect(decryptChannelSecret(stored)).toEqual({ url: SLACK_URL });
		expect(decryptChannelSecret("enc:v1:garbage")).toEqual({});
	});

	it("are shown with none of their characters: a webhook's host, a key as a mask", () => {
		expect(maskSecret("slack", { url: SLACK_URL })).toBe("hooks.slack.com/…");
		expect(maskSecret("pagerduty", { routingKey: ROUTING })).toBe("••••");
		expect(maskSecret("slack", { url: "https://hooks.slack.com/x" })).toBe("hooks.slack.com/…");
		expect(maskSecret("slack", {})).toBeNull();
	});

	it("never leave the API: a channel view has the hint and no secret", () => {
		const secret = encryptChannelSecret({ url: HOOK_URL, signingSecret: SIGNING });
		const view = toChannelView({
			id: "c",
			name: "Receiver",
			type: "webhook",
			enabled: true,
			config: {},
			secret,
			secretHint: "receiver.example.com/…/erts",
			lastTestedAt: null,
			lastTestOk: null,
			lastTestError: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		const json = JSON.stringify(view);
		expect(view).not.toHaveProperty("secret");
		expect(json).not.toContain(secret);
		expect(json).not.toContain(SIGNING);
		expect(json).not.toContain("/shield360/alerts");
		expect(view).toMatchObject({ hasSecret: true, secretHint: "receiver.example.com/…/erts" });
	});

	it("are scrubbed from error text, including a URL's path and query on their own", () => {
		const text = `failed posting to ${TEAMS_URL} (path ${new URL(TEAMS_URL).pathname}) with ${ROUTING} and ${SIGNING}`;
		const scrubbed = scrub(text, { url: TEAMS_URL, routingKey: ROUTING, signingSecret: SIGNING });
		expect(scrubbed).not.toContain("workflows/abc123");
		expect(scrubbed).not.toContain("sig=");
		expect(scrubbed).not.toContain(ROUTING);
		expect(scrubbed).not.toContain(SIGNING);
	});

	it("are not in a failed delivery's recorded error", async () => {
		const fetchImpl = jest.fn(async () => {
			throw new Error(`connect ECONNREFUSED ${SLACK_URL}`);
		}) as unknown as typeof fetch;
		const result = await sendToChannel(channel("slack", { url: SLACK_URL }), MESSAGE, { fetchImpl, lookup: publicLookup });
		expect(result.ok).toBe(false);
		expect(JSON.stringify(result)).not.toContain("abcdefghijklmnopqrstuvwx");
	});

	it("keep the stored value when an update leaves them out, and need URL and signing secret together for a webhook", () => {
		const existing = { name: "Hook", type: "webhook", enabled: true, config: {} };
		expect(parseChannelInput({ name: "Renamed" }, existing)).toEqual([null, { name: "Renamed", type: "webhook", enabled: true, config: {}, secret: undefined }]);
		expect(parseChannelInput({ url: HOOK_URL }, existing)[0]).toMatch(/signing secret/);
		expect(parseChannelInput({ url: HOOK_URL, signingSecret: "short" }, existing)[0]).toMatch(/at least 16/);
		expect(parseChannelInput({ type: "slack" }, existing)[0]).toMatch(/cannot be changed/);
		expect(parseChannelInput({ name: "P", type: "pagerduty", routingKey: "not a key" })[0]).toMatch(/integration/);
		expect(parseChannelInput({ name: "E", type: "email", recipients: "a@example.com, bad" })[0]).toMatch(/"bad"/);
		expect(parseChannelInput({ name: "E", type: "email", recipients: "A@Example.com; b@example.com" })[1]).toMatchObject({ config: { recipients: ["a@example.com", "b@example.com"] } });
	});
});

describe("email transport selection", () => {
	it("is unavailable, not an error, when nothing is configured", () => {
		expect(emailSetup({})).toEqual({ available: false, reason: "no_transport" });
		expect(emailSetup({ AWS_REGION: "us-east-2" })).toEqual({ available: false, reason: "no_sender" });
		expect(emailSetup({ ALERTS_EMAIL_TRANSPORT: "carrier-pigeon", ALERTS_EMAIL_FROM: "a@b.co" })).toEqual({ available: false, reason: "bad_transport" });
		expect(emailSetup({ AWS_REGION: "us-east-2", ALERTS_EMAIL_FROM: "not an address" })).toEqual({ available: false, reason: "no_sender" });
	});

	it("chooses SES by region and SMTP by host, or as told", () => {
		expect(emailSetup({ AWS_REGION: "us-east-2", ALERTS_EMAIL_FROM: "Shield360 Alerts <alerts@shield360.ai>" })).toMatchObject({
			available: true,
			transport: "ses",
			region: "us-east-2",
			from: "Shield360 Alerts <alerts@shield360.ai>",
		});
		expect(emailSetup({ ALERTS_SES_REGION: "eu-west-1", AWS_REGION: "us-east-2", ALERTS_EMAIL_FROM: "a@b.co" })).toMatchObject({ region: "eu-west-1" });
		expect(emailSetup({ ALERTS_SMTP_HOST: "smtp.example.com", ALERTS_EMAIL_FROM: "a@b.co", AWS_REGION: "us-east-2" })).toMatchObject({
			transport: "smtp",
			host: "smtp.example.com",
			port: 587,
		});
		expect(emailSetup({ ALERTS_EMAIL_TRANSPORT: "ses", ALERTS_SMTP_HOST: "smtp.example.com", AWS_REGION: "us-east-2", ALERTS_EMAIL_FROM: "a@b.co" })).toMatchObject({
			transport: "ses",
		});
		// The SMTP password is never part of what is reported.
		expect(JSON.stringify(emailSetup({ ALERTS_SMTP_HOST: "h.example.com", ALERTS_EMAIL_FROM: "a@b.co", ALERTS_SMTP_PASSWORD: "pw-value-xyz" }))).not.toContain("pw-value-xyz");
	});
});
