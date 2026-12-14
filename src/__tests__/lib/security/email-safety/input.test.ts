import { parseEmailInput, parseLinkInput } from "@/lib/security/email-safety/input";

describe("email safety: input", () => {
	const valid = { from: { name: "A", address: "A@B.example" }, subject: "s", body: "b", links: [{ href: "https://x.example", text: "x" }], attachments: [{ name: "a.pdf", sha256: "A".repeat(64) }], extra: "ignored" };
	it("accepts a well-formed email and drops unknown fields", () => {
		const e = parseEmailInput(valid)!;
		expect(e.from.address).toBe("a@b.example");
		expect(e.attachments[0].sha256).toBe("a".repeat(64));
		expect((e as unknown as Record<string, unknown>).extra).toBeUndefined();
	});
	it("refuses malformed emails", () => {
		expect(parseEmailInput(null)).toBeNull();
		expect(parseEmailInput({ ...valid, from: { address: "not an address" } })).toBeNull();
		expect(parseEmailInput({ ...valid, links: "x" })).toBeNull();
		expect(parseEmailInput({ ...valid, links: [{ text: "no href" }] })).toBeNull();
		expect(parseEmailInput({ ...valid, subject: 3 })).toBeNull();
		expect(parseEmailInput({ ...valid, authenticationResults: [1] })).toBeNull();
	});
	it("caps lengths", () => {
		expect(parseEmailInput({ ...valid, body: "x".repeat(50_000) })!.body.length).toBe(20_000);
	});
	it("reads a pasted link", () => {
		expect(parseLinkInput({ url: " https://a.example " })).toBe("https://a.example");
		expect(parseLinkInput({ url: "" })).toBeNull();
		expect(parseLinkInput([])).toBeNull();
	});
});
