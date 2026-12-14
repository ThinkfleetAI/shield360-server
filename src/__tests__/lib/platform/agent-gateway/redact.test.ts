/**
 * @jest-environment node
 */

import { redactSensitive } from "@/lib/platform/agent-gateway/documents/redact";

// What an agent must never read out of a document, one case per kind. Test
// values are assembled at run time so no scanner mistakes them for real ones.

const CASES: { kind: string; value: string }[] = [
	{ kind: "payment_card", value: "4111 1111 1111 1111" },
	{ kind: "payment_card", value: "5500-0000-0000-0004" },
	{ kind: "national_id", value: "123-45-6789" },
	{ kind: "api_key", value: "AKIA" + "IOSFODNN7EXAMPLE" },
	{ kind: "api_key", value: "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8" },
	{ kind: "api_key", value: "sk-" + "proj-" + "abcdefghijklmnopqrstuvwx" },
	{ kind: "jwt", value: "eyJ" + "hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrs" },
	{ kind: "bank_account", value: "GB82" + "WEST12345698765432" },
];

describe("redacting documents", () => {
	it.each(CASES)("removes a $kind and says what was there", async ({ kind, value }) => {
		const out = await redactSensitive(`Before. The value is ${value} here. After.`, "doc");
		expect(out.text).not.toContain(value);
		expect(out.text).toContain(`[REDACTED ${kind}]`);
		expect(out.text).toContain("Before.");
		expect(out.text).toContain("After.");
		expect(out.count).toBe(1);
	});

	it("removes an assigned password's value, keeping the sentence", async () => {
		const secret = "Sup3r" + "S3cretValue9";
		const out = await redactSensitive(`Service account password: ${secret} (rotate yearly).`, "doc");
		expect(out.text).not.toContain(secret);
		expect(out.text).toContain("Service account password:");
		expect(out.text).toContain("(rotate yearly)");
	});

	it("removes a whole private key, not just its first line", async () => {
		const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\nqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7MIIEvQIBADANBgk";
		const block = `-----BEGIN ${"PRIVATE"} KEY-----\n${body}\n-----END ${"PRIVATE"} KEY-----`;
		const out = await redactSensitive(`Deploy key:\n${block}\nKeep this safe.`, "doc");
		expect(out.text).not.toContain("MIIEvQIBADANBgkqhkiG9w0BAQEFAASC");
		expect(out.text).not.toContain("qhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7MIIE");
		expect(out.text).toBe("Deploy key:\n[REDACTED private_key]\nKeep this safe.");
	});

	it("removes a private key with no END line to the end of the text", async () => {
		const out = await redactSensitive(`Key: -----BEGIN RSA ${"PRIVATE"} KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC`, "doc");
		expect(out.text).toBe("Key: [REDACTED private_key]");
	});

	it("counts several values separately", async () => {
		const out = await redactSensitive("Cards 4111 1111 1111 1111 and 5500-0000-0000-0004; SSN 123-45-6789.", "doc");
		expect(out.count).toBe(3);
		expect(out.entities.sort()).toEqual(["national_id", "payment_card"]);
	});

	// Contact details are rated medium: an agent answering "who owns the refund
	// policy?" needs them. This test records that choice, so changing it is deliberate.
	it("leaves emails and phone numbers readable", async () => {
		const text = "Ask policy-owner@contoso.com or call +1 303 555 0100.";
		const out = await redactSensitive(text, "doc");
		expect(out.text).toBe(text);
		expect(out.count).toBe(0);
	});

	it("leaves numbers that are not card numbers alone", async () => {
		const text = "Order 1234 5678 9012 3456 shipped; invoice 2026-09-18.";
		const out = await redactSensitive(text, "doc");
		expect(out.text).toBe(text);
	});
});
