/**
 * @jest-environment node
 */
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { DISPOSABLE_EMAIL_DOMAINS } from "@/lib/email-reputation/disposable-email-domains/domains";
import { emailReputation, FREE_EMAIL_PROVIDERS, isDisposableDomain, parseEmailAddress, type MailRecordLookup } from "@/lib/email-reputation";

// The list is shared with Base316's sign-up policy
// (packages/platform/lib/auth/disposable-email-domains/list.txt), whose test
// pins this same hash. Both are refreshed from the same upstream commit.
const BASE316_LIST_SHA256 = "d0ee73b42a7e8fc7aa679b39e7e661244a6d3e09bc7e2235901614706e540ae8";
const dir = join(__dirname, "../../lib/email-reputation/disposable-email-domains");

const found: MailRecordLookup = async () => "found";

describe("vendored disposable list", () => {
	const text = readFileSync(join(dir, "list.txt"), "utf8");
	const source = JSON.parse(readFileSync(join(dir, "source.json"), "utf8")) as { sha256: string; count: number; license: string };

	it("is byte-identical to Base316's copy", () => {
		const hash = createHash("sha256").update(text).digest("hex");
		expect(hash).toBe(BASE316_LIST_SHA256);
		expect(source.sha256).toBe(BASE316_LIST_SHA256);
		expect(source.license).toBe("CC0-1.0");
	});

	it("domains.ts matches list.txt", () => {
		const lines = text.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"));
		expect([...DISPOSABLE_EMAIL_DOMAINS]).toEqual(lines);
		expect(DISPOSABLE_EMAIL_DOMAINS.length).toBe(source.count);
	});

	it("never lists a mainstream free provider", () => {
		expect(DISPOSABLE_EMAIL_DOMAINS.filter((domain) => FREE_EMAIL_PROVIDERS.has(domain))).toEqual([]);
	});
});

describe("email reputation", () => {
	it("flags disposable domains and their subdomains, not look-alikes", () => {
		expect(isDisposableDomain("mailinator.com")).toBe(true);
		expect(isDisposableDomain("in.box.mailinator.com")).toBe(true);
		expect(isDisposableDomain("xmailinatorx.com")).toBe(false);
	});

	it("reads IP literals and junk as invalid", () => {
		for (const value of ["a@[203.0.113.1]", "a@203.0.113.1", "plain", "a@acme", "a b@acme.com", "a..b@acme.com"]) {
			expect(parseEmailAddress(value)).toBeNull();
		}
		expect(parseEmailAddress(" Sam@Acme.CO.uk ")).toEqual({ address: "sam@acme.co.uk", domain: "acme.co.uk" });
	});

	it("reports each flag", async () => {
		expect(await emailReputation("probe@mailinator.com", { lookup: found })).toEqual({ domain: "mailinator.com", invalid: false, disposable: true, noMx: false, freeProvider: false, dnsUnavailable: false });
		expect(await emailReputation("a@gmail.com", { lookup: async () => { throw new Error("looked up"); } })).toMatchObject({ freeProvider: true, disposable: false, noMx: false });
		expect(await emailReputation("a@nomx.example.org", { lookup: async () => "none" })).toMatchObject({ noMx: true, dnsUnavailable: false });
		expect(await emailReputation("a@acme.org", { lookup: async () => "unavailable" })).toMatchObject({ noMx: false, dnsUnavailable: true });
		expect(await emailReputation("nope", { lookup: found })).toMatchObject({ invalid: true, domain: null });
		expect(await emailReputation("a@acme.org", { checkMx: false, lookup: async () => "none" })).toMatchObject({ noMx: false });
	});

	it("needs no network for RFC 2606 names outside production", async () => {
		expect(await emailReputation("a@acme.test")).toMatchObject({ noMx: false, dnsUnavailable: false });
		expect(await emailReputation("a@host.invalid")).toMatchObject({ noMx: true });
	});

	it("never blocks mainstream providers", async () => {
		for (const domain of ["gmail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "proton.me", "protonmail.com"]) {
			expect(await emailReputation(`someone@${domain}`)).toMatchObject({ disposable: false, noMx: false, freeProvider: true });
		}
	});
});
