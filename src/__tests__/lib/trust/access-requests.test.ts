/** @jest-environment node */
// SHIELD: trust center — the access-request form keeps only what it needs.
import { BOT_CHECK_FIELD, parseAccessRequest } from "@/lib/trust/access-requests";

const requestable = new Set(["incident-response", "access-control"]);
const form = { name: "Ada Lovelace", email: "Ada@Example.com", company: "Analytical Mutual", reason: "Vendor review", policies: ["incident-response"], nda: true, website: "", [BOT_CHECK_FIELD]: "token" };

describe("parseAccessRequest", () => {
	it("keeps the form's fields and nothing else", () => {
		const parsed = parseAccessRequest({ ...form, role: "ciso", phone: "555", extra: { a: 1 } }, requestable);
		expect(parsed).toEqual({
			ok: true,
			value: { name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Mutual", reason: "Vendor review", policies: ["incident-response"] },
			botCheck: "token",
		});
	});

	it("needs a name, a company, a work email and the NDA acknowledgement", () => {
		expect(parseAccessRequest({ ...form, name: "" }, requestable)).toEqual({ ok: false, reason: "invalid" });
		expect(parseAccessRequest({ ...form, company: "x".repeat(161) }, requestable)).toEqual({ ok: false, reason: "invalid" });
		expect(parseAccessRequest({ ...form, email: "ada@gmail.com" }, requestable)).toEqual({ ok: false, reason: "work-email" });
		expect(parseAccessRequest({ ...form, nda: "true" }, requestable)).toEqual({ ok: false, reason: "nda" });
		expect(parseAccessRequest({ ...form, reason: "x".repeat(1001) }, requestable)).toEqual({ ok: false, reason: "invalid" });
	});

	it("accepts only policies that may be requested", () => {
		expect(parseAccessRequest({ ...form, policies: [] }, requestable)).toEqual({ ok: false, reason: "invalid" });
		expect(parseAccessRequest({ ...form, policies: ["information-security"] }, requestable)).toEqual({ ok: false, reason: "invalid" });
		expect(parseAccessRequest({ ...form, policies: "incident-response" }, requestable)).toEqual({ ok: false, reason: "invalid" });
		expect(parseAccessRequest({ ...form, policies: ["incident-response"] }, new Set())).toEqual({ ok: false, reason: "invalid" });
		const both = parseAccessRequest({ ...form, policies: ["access-control", "access-control", "incident-response"] }, requestable);
		expect(both.ok && both.value.policies).toEqual(["access-control", "incident-response"]);
	});

	it("flags the hidden field as spam, and a missing token as no token", () => {
		expect(parseAccessRequest({ ...form, website: "http://spam" }, requestable)).toEqual({ ok: false, reason: "spam" });
		const parsed = parseAccessRequest({ ...form, [BOT_CHECK_FIELD]: undefined }, requestable);
		expect(parsed.ok && parsed.botCheck).toBeNull();
		expect(parseAccessRequest(null, requestable)).toEqual({ ok: false, reason: "invalid" });
	});
});
