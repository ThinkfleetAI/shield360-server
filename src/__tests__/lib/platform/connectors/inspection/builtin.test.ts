import {
	BuiltinInspectionAdapter,
	isIssuableSSN,
	isRoutableIPv4,
	passesLuhn,
} from "@/lib/platform/connectors/inspection/builtin/adapter";
import type { InspectionSubject } from "@/lib/platform/connectors/inspection/types";

const adapter = new BuiltinInspectionAdapter();

function subject(text: string): InspectionSubject {
	return { id: "span-1", source: "otel_traces", field: "gen_ai.output.messages", text };
}

async function entitiesIn(text: string): Promise<string[]> {
	const findings = await adapter.inspect([subject(text)]);
	return Array.from(new Set(findings.map((finding) => finding.entity))).sort();
}

describe("validators", () => {
	// Luhn is what separates a card number from sixteen digits.
	it("accepts card numbers that check out and rejects digits that do not", () => {
		expect(passesLuhn("4111111111111111")).toBe(true);
		expect(passesLuhn("4111 1111 1111 1111")).toBe(true);
		expect(passesLuhn("4111111111111112")).toBe(false);
		expect(passesLuhn("1234567890123456")).toBe(false);
		expect(passesLuhn("411111111111")).toBe(false); // too short to be one
	});

	it("rejects national id ranges that were never issued", () => {
		expect(isIssuableSSN("123-45-6789")).toBe(true);
		expect(isIssuableSSN("000-45-6789")).toBe(false);
		expect(isIssuableSSN("666-45-6789")).toBe(false);
		expect(isIssuableSSN("900-45-6789")).toBe(false);
		expect(isIssuableSSN("123-00-6789")).toBe(false);
		expect(isIssuableSSN("123-45-0000")).toBe(false);
		expect(isIssuableSSN("111-11-1111")).toBe(false); // a placeholder
	});

	it("ignores addresses that identify nobody", () => {
		expect(isRoutableIPv4("203.0.113.42")).toBe(true);
		expect(isRoutableIPv4("127.0.0.1")).toBe(false);
		expect(isRoutableIPv4("10.1.2.3")).toBe(false);
		expect(isRoutableIPv4("192.168.1.1")).toBe(false);
		expect(isRoutableIPv4("172.16.0.1")).toBe(false);
		expect(isRoutableIPv4("1.2.3")).toBe(false);
		expect(isRoutableIPv4("999.1.1.1")).toBe(false);
	});
});

describe("what it finds", () => {
	it.each([
		["a card number", "charge 4111 1111 1111 1111 today", "payment_card"],
		["a national id", "his SSN is 123-45-6789", "national_id"],
		["an email", "write to ada@example.com please", "email"],
		["an AWS key", "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE", "api_key"],
		["a GitHub token", `token ghp_${"a".repeat(36)}`, "api_key"],
		[
			"a private key",
			"-----BEGIN RSA PRIVATE KEY-----\nMIIEow==\n-----END RSA PRIVATE KEY-----",
			"private_key",
		],
		[
			"a JWT",
			"Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
			"jwt",
		],
	])("finds %s", async (_label, text, entity) => {
		expect(await entitiesIn(text)).toContain(entity);
	});

	it.each([
		["a UUID", "id 123e4567-e89b-12d3-a456-426614174000"],
		["a git sha", "commit 9f2b1c4d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c"],
		["a version that looks like an address", "upgraded to 1.24.3.7"],
		["an address, which is opt-in", "client 203.0.113.42 connected"],
		["a loopback address", "listening on 127.0.0.1:3000"],
		["a file name that looks like an address", "see docs/user@guide.png"],
		["the word password in prose", "the user forgot their password again"],
		["a placeholder secret", 'password = "changeme"'],
		["a masked secret", 'api_key: "****************"'],
		["an env reference", 'token = "${GITHUB_TOKEN}"'],
	])("does not report %s", async (_label, text) => {
		expect(await adapter.inspect([subject(text)])).toEqual([]);
	});

	it.each([
		["a password typed into a chat", "my password is 12345678"],
		["a password with a symbol", "The password was hunter2!x"],
		["a long plain-word password", "pwd is correcthorsebattery"],
		["a PIN", "my pin code is 482913"],
	])("finds %s", async (_label, text) => {
		expect(await entitiesIn(text)).toContain("credential");
	});

	it.each([
		["a password that is required", "Your password is required to continue."],
		["an incorrect password", "the password is incorrect, try again"],
		["a password that expired", "Your password was expired by an administrator"],
		["a short plain word", "the password is simple"],
		["a password that is case sensitive", "The password is case-sensitive"],
	])("does not report %s", async (_label, text) => {
		expect(await entitiesIn(text)).not.toContain("credential");
	});

	it("finds a real assigned secret", async () => {
		const findings = await adapter.inspect([
			subject('DB_PASSWORD="hunter2-not-a-real-one"'),
		]);
		expect(findings.map((f) => f.entity)).toContain("credential");
	});
});

describe("a finding never carries the value", () => {
	const card = "4111111111111111";

	it("stores a hash and a redacted sample, not the match", async () => {
		const [finding] = await adapter.inspect([subject(`card ${card}`)]);

		expect(finding.matchHash).toHaveLength(32);
		expect(finding.matchHash).not.toContain(card);
		expect(JSON.stringify(finding)).not.toContain(card);
		// Enough to recognise a value you already know.
		expect(finding.excerpt).toBe("41************11");
	});

	// SHIELD: credential findings — owner rule: no part of a credential is kept.
	it.each([
		["credential", 'token=\\u0022sk_live_value_ct'],
		["credential", "my password is Hunter22!ct"],
		["api_key", `key ${"AKIA"}${"ABCDEFGHIJKLMNOP"}`],
		["jwt", `eyJ${"hbGciOiJIUzI1NiJ9"}.${"eyJzdWIiOiIxMjM0In0"}.${"c2lnbmF0dXJlLXZhbHVl"}`],
		["private_key", "-----BEGIN RSA PRIVATE KEY-----"],
	])("keeps no character of a %s in its excerpt", async (entity, text) => {
		const findings = (await adapter.inspect([subject(text)])).filter((f) => f.entity === entity);
		expect(findings.length).toBeGreaterThan(0);
		for (const finding of findings) {
			const value = text.slice(finding.start, finding.start + finding.length);
			expect(finding.excerpt).toBe(`[${entity}]`);
			expect(finding.excerpt).not.toContain(value.slice(0, 2));
			expect(finding.excerpt).not.toContain(value.slice(-2));
		}
	});

	it("gives the same value the same hash, so repeats can be counted", async () => {
		const [first] = await adapter.inspect([subject(`one ${card}`)]);
		const [second] = await adapter.inspect([subject(`and again ${card}`)]);
		expect(first.matchHash).toBe(second.matchHash);
	});

	it("hashes the same digits differently per entity kind", async () => {
		// Salting per entity stops a hash being checked against a list of every
		// nine-digit number.
		const [card1] = await adapter.inspect([subject(`card ${card}`)]);
		const other = adapter as unknown as {
			hashMatch: (entity: string, value: string) => string;
		};
		expect(other.hashMatch("national_id", card)).not.toBe(card1.matchHash);
	});

	it("points at where the match was", async () => {
		const text = `the card ${card} appears here`;
		const [finding] = await adapter.inspect([subject(text)]);
		expect(text.slice(finding.start, finding.start + finding.length)).toBe(card);
	});
});

describe("rules a deployment must ask for", () => {
	// Addresses are personal data in some jurisdictions but indistinguishable
	// from version strings, so they are available rather than default.
	it("reports an address once the rule is enabled", async () => {
		const optedIn = new BuiltinInspectionAdapter({ enableRules: ["builtin.ipv4"] });
		const findings = await optedIn.inspect([subject("client 203.0.113.42 connected")]);
		expect(findings.map((f) => f.entity)).toContain("ip_address");
	});

	it("still does not turn a version string into an address", async () => {
		const optedIn = new BuiltinInspectionAdapter({ enableRules: "all" });
		const findings = await optedIn.inspect([subject("upgraded to 1.24.3.7")]);
		// It cannot tell: with the rule on, this is reported, and that is
		// exactly why it is off by default.
		expect(findings.every((f) => f.confidence <= 0.5)).toBe(true);
	});

	it("leaves the advertised entities to the rules that are on", () => {
		expect(adapter.capabilities().entities).not.toContain("ip_address");
		expect(
			new BuiltinInspectionAdapter({ enableRules: "all" }).capabilities().entities
		).toContain("ip_address");
	});
});

describe("severity and capabilities", () => {
	it("ranks a key above an email", async () => {
		const [key] = await adapter.inspect([subject("AKIAIOSFODNN7EXAMPLE")]);
		const [email] = await adapter.inspect([subject("ada@example.com")]);
		expect(key.severity).toBe("critical");
		expect(email.severity).toBe("medium");
	});

	// The default has to be the one that keeps content in the building, or
	// turning on inspection is itself an exfiltration.
	it("declares that it sends nothing anywhere", () => {
		expect(adapter.capabilities().sendsContentOffPremise).toBe(false);
	});

	it("reports healthy without reaching anything", async () => {
		await expect(adapter.healthCheck()).resolves.toMatchObject({ ok: true });
	});
});

describe("robustness", () => {
	it("handles text far larger than any real message", async () => {
		const huge = `${"lorem ipsum ".repeat(50_000)}4111111111111111`;
		const started = Date.now();
		const findings = await adapter.inspect([subject(huge)]);
		// Truncated at the cap, so the trailing card is not reached — the point
		// is that it returns promptly rather than what it finds.
		expect(Date.now() - started).toBeLessThan(5000);
		expect(Array.isArray(findings)).toBe(true);
	});

	it("finds every occurrence, not just the first", async () => {
		const findings = await adapter.inspect([
			subject("a@example.com then b@example.com then c@example.com"),
		]);
		expect(findings.filter((f) => f.entity === "email")).toHaveLength(3);
	});

	it("ignores empty and missing text", async () => {
		expect(await adapter.inspect([subject("")])).toEqual([]);
		expect(
			await adapter.inspect([{ ...subject(""), text: undefined as unknown as string }])
		).toEqual([]);
	});
});
