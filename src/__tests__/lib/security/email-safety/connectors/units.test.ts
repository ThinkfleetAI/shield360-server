/**
 * @jest-environment node
 *
 * SHIELD: email connectors — the pieces on their own:
 *   - a provider message becomes the engine's input in memory: links with
 *     their text, a masked body, only the sender-check headers;
 *   - Pub/Sub push tokens verify (issuer, audience, service account, expiry,
 *     signature) against Google's keys, served by a fake;
 *   - the Graph validation token, provider errors as health codes, the
 *     planned action per mode.
 */
import { generateKeyPairSync, createSign } from "crypto";
import { healthOf, providerError, tokenRoles } from "@/lib/security/email-safety/connectors/http";
import { adminConsentUrl, validationTokenOf } from "@/lib/security/email-safety/connectors/microsoft";
import { extractLinks, htmlToText, keptHeaders, toEmailInput } from "@/lib/security/email-safety/connectors/parse";
import { plannedAction } from "@/lib/security/email-safety/connectors/process";
import { parsePushBody, PushAuthError, resetPushKeys, verifyPushToken } from "@/lib/security/email-safety/connectors/pubsub-auth";
import { walkParts } from "@/lib/security/email-safety/connectors/google";
import { parseConnect } from "@/lib/security/email-safety/connectors/connect";

describe("parse", () => {
	const raw = {
		id: "m1",
		internetMessageId: "<m1@x>",
		from: { name: "IT", address: "it@evil.top" },
		replyTo: ["other@evil.top"],
		headers: [
			{ name: "Authentication-Results", value: "mx; dmarc=fail" },
			{ name: "Received-SPF", value: "fail" },
			{ name: "Return-Path", value: "<bounce@evil.top>" },
			{ name: "Cookie", value: "session=secret" },
		],
		subject: "Reset for bob@acme.com",
		html: '<style>.x{}</style><script>alert(1)</script><p>Hi bob@acme.com, key AKIAABCDEFGHIJKLMNOP</p><a class="b" href="https://evil.top/login?t=1&amp;u=2">Sign in to <b>Microsoft</b></a> see https://plain.example/path <img src="x"><a href="mailto:x@y">mail</a>',
		text: "",
		attachments: [{ name: "a.html", contentType: "text/html", size: 10 }],
	};

	it("reads anchors with their text and bare links, skipping mailto", () => {
		expect(extractLinks(raw.html, "")).toEqual([
			{ href: "https://evil.top/login?t=1&u=2", text: "Sign in to Microsoft", source: "body" },
			{ href: "https://plain.example/path", source: "body" },
		]);
	});

	it("drops scripts and styles from the text", () => {
		expect(htmlToText(raw.html)).not.toMatch(/alert|\.x\{/);
	});

	it("keeps only the sender-check headers", () => {
		expect(keptHeaders(raw.headers)).toEqual({ authenticationResults: ["mx; dmarc=fail"], receivedSpf: "fail", returnPath: "bounce@evil.top" });
	});

	it("masks the body and subject before the engine sees them", () => {
		const input = toEmailInput(raw);
		expect(input.body).not.toContain("bob@acme.com");
		expect(input.body).not.toContain("AKIAABCDEFGHIJKLMNOP");
		expect(input.body).toContain("Hi");
		expect(JSON.stringify(input)).not.toContain("session=secret");
		expect(input.imageCount).toBe(1);
		expect(input.attachments).toEqual([{ name: "a.html", contentType: "text/html", size: 10 }]);
	});

	it("walks Gmail's MIME tree for bodies and attachment names only", () => {
		const w = walkParts({ mimeType: "multipart/mixed", parts: [{ mimeType: "text/html", body: { data: Buffer.from("<b>x</b>").toString("base64url") } }, { mimeType: "application/pdf", filename: "f.pdf", body: { size: 5, attachmentId: "a" } }, { mimeType: "text/calendar", body: { data: "" } }] });
		expect(w).toEqual({ html: "<b>x</b>", text: "", attachments: [{ name: "f.pdf", contentType: "application/pdf", size: 5, inline: false }], calendar: true });
	});
});

describe("Graph helpers", () => {
	it("echoes a validation token only when there is one, refusing an empty or huge one", () => {
		expect(validationTokenOf(new URL("https://x/n?validationToken=Validation%3A+abc"))).toBe("Validation: abc");
		expect(validationTokenOf(new URL("https://x/n"))).toBeNull();
		expect(validationTokenOf(new URL("https://x/n?validationToken="))).toBe("");
		expect(validationTokenOf(new URL(`https://x/n?validationToken=${"a".repeat(5000)}`))).toBe("");
	});

	it("builds the admin-consent link for the .default scope", () => {
		const url = new URL(adminConsentUrl("app-id", "https://app/cb", "read.n"));
		expect(url.pathname).toBe("/organizations/v2.0/adminconsent");
		expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: "app-id", scope: "https://graph.microsoft.com/.default", redirect_uri: "https://app/cb", state: "read.n" });
	});

	it("turns provider answers into health codes, never quoting a body", () => {
		expect(healthOf(429, "")).toBe("rate_limited");
		expect(healthOf(400, "invalid_client AADSTS700016")).toBe("consent_revoked");
		expect(healthOf(503, "")).toBe("provider_unavailable");
		expect(providerError('{"error":{"code":"ErrorAccessDenied","message":"no"}}')).toEqual({ code: "ErrorAccessDenied", message: "no" });
		expect(tokenRoles(`h.${Buffer.from(JSON.stringify({ roles: ["Mail.Read"] })).toString("base64url")}.s`)).toEqual(["Mail.Read"]);
	});

	it("plans the action from the verdict and mode", () => {
		const on = { quarantineAllowed: true };
		expect(plannedAction("likely_social_engineering", "quarantine", true, on)).toBe("quarantine");
		expect(plannedAction("suspicious", "quarantine", true, on)).toBe("tag");
		expect(plannedAction("likely_social_engineering", "quarantine", true, { quarantineAllowed: false })).toBe("tag");
		expect(plannedAction("likely_social_engineering", "quarantine", false, on)).toBeNull();
		expect(plannedAction("likely_social_engineering", "monitor", true, on)).toBeNull();
		expect(plannedAction("safe", "tag", true, on)).toBeNull();
	});
});

describe("connect input", () => {
	it("names the bad field", () => {
		expect(parseConnect(null)).toEqual({ ok: false, field: "body" });
		expect(parseConnect({ provider: "yahoo" })).toEqual({ ok: false, field: "provider" });
		expect(parseConnect({ provider: "microsoft", mode: "delete" })).toEqual({ ok: false, field: "mode" });
		expect(parseConnect({ provider: "microsoft", extra: 1 })).toEqual({ ok: false, field: "extra" });
		expect(parseConnect({ provider: "microsoft", own: { tenantId: "x", clientId: "y", clientSecret: "z" } })).toEqual({ ok: false, field: "tenantId" });
		expect(parseConnect({ provider: "google", domain: "not a domain", adminEmail: "a@b.com" })).toEqual({ ok: false, field: "domain" });
		expect(parseConnect({ provider: "google", domain: "acme.com", adminEmail: "nope" })).toEqual({ ok: false, field: "adminEmail" });
		expect(parseConnect({ provider: "google", domain: "acme.com", adminEmail: "a@acme.com", serviceAccountKey: "{}" })).toEqual({ ok: false, field: "serviceAccountKey" });
		expect(parseConnect({ provider: "microsoft" })).toEqual({ ok: true, input: { provider: "microsoft", mode: "monitor", own: null } });
	});
});

describe("Pub/Sub push authentication", () => {
	const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "RS256", use: "sig" };
	const config = { audience: "https://app/api/security/email-connectors/google/push", serviceAccountEmail: "push@p.iam.gserviceaccount.com" };
	const NOW = 1_800_000_000_000;
	const sign = (claims: Record<string, unknown>, kid = "k1", key = privateKey) => {
		const h = Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })).toString("base64url");
		const p = Buffer.from(JSON.stringify(claims)).toString("base64url");
		return `Bearer ${h}.${p}.${createSign("RSA-SHA256").update(`${h}.${p}`).sign(key, "base64url")}`;
	};
	const good = { iss: "https://accounts.google.com", aud: config.audience, email: config.serviceAccountEmail, email_verified: true, exp: NOW / 1000 + 600, iat: NOW / 1000 };
	const certsCalls: string[] = [];
	const deps = { now: NOW, transport: async (url: string) => (certsCalls.push(url), { status: 200, headers: new Headers(), text: JSON.stringify({ keys: [jwk] }) }) };
	beforeEach(() => resetPushKeys());

	it("accepts Google's token for the configured service account and audience", async () => {
		await expect(verifyPushToken(sign(good), config, deps)).resolves.toBeUndefined();
		expect(certsCalls[0]).toBe("https://www.googleapis.com/oauth2/v3/certs");
	});

	it.each([
		["no token", null],
		["another audience", sign({ ...good, aud: "https://elsewhere" })],
		["another service account", sign({ ...good, email: "attacker@x.iam.gserviceaccount.com" })],
		["an unverified email", sign({ ...good, email_verified: false })],
		["another issuer", sign({ ...good, iss: "https://evil.example" })],
		["an expired token", sign({ ...good, exp: NOW / 1000 - 3600 })],
		["an unknown key", sign(good, "k9")],
		["a forged signature", sign(good, "k1", generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey)],
	])("refuses %s", async (_label, header) => {
		await expect(verifyPushToken(header as string | null, config, deps)).rejects.toBeInstanceOf(PushAuthError);
	});

	it("reads only the mailbox and history id from a push", () => {
		const data = Buffer.from(JSON.stringify({ emailAddress: "Carol@Acme.com", historyId: 12345 })).toString("base64");
		expect(parsePushBody({ message: { data, messageId: "1" }, subscription: "s" })).toEqual({ emailAddress: "carol@acme.com", historyId: "12345" });
		expect(parsePushBody({ message: { data: Buffer.from("{}").toString("base64") } })).toBeNull();
		expect(parsePushBody({ message: {} })).toBeNull();
		expect(parsePushBody("x")).toBeNull();
	});
});
