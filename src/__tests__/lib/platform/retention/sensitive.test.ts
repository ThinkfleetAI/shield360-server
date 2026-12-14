/**
 * @jest-environment node
 *
 * SHIELD: credential fingerprints — server-side tokens. A value, raw or
 * partially masked by an older client, comes out as its type and (with the
 * tenant's key) a keyed fingerprint; never any character of it.
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
	dropPartialMasks,
	dropPartialSecrets,
	fingerprintValue,
	maskPersonalData,
	maskText,
	maskValue,
	safeForDisplay,
	sensitiveKindsIn,
	tokenFor,
} from "@/lib/platform/retention/sensitive";

// Assembled so no real-looking credential sits in the source.
const OPENAI_KEY = "sk-proj-" + "a1B2c3D4e5F6g7H8i9J0".repeat(2);
const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";
const KEY = "tenant-key";

const guardCore = (name: string) => JSON.parse(readFileSync(join(__dirname, "../../../../../../../sdk/guard-core/testdata", name), "utf8"));

/** No run of three characters of `value` (whitespace collapsed) appears in `out`, outside the token scaffolding. */
function sharesNoRun(value: string, out: string): boolean {
	const v = value.replace(/\s+/g, " ").trim().toLowerCase();
	const scaffold = out.toLowerCase().replace(/\[[a-z_]+(?::fp_[0-9a-f]{8})?\]/g, " ");
	for (let i = 0; i + 3 <= v.length; i += 1) {
		const run = v.slice(i, i + 3);
		if (/^[\s[\]:_]*$/.test(run)) continue;
		if (scaffold.includes(run)) return false;
	}
	return true;
}

describe("tokenFor", () => {
	it("matches the token vectors guard-core, the Go guard and the SDKs share", () => {
		const { cases } = guardCore("tokens.json");
		expect(cases.length).toBeGreaterThanOrEqual(8);
		for (const c of cases) expect(tokenFor(c.kind, c.fingerprint)).toBe(c.token);
	});

	it("never trusts a kind it cannot name", () => {
		expect(tokenFor("x]evil[", "")).toBe("[unknown]");
	});
});

describe("fingerprintValue", () => {
	it("is the same HMAC every guard makes (guard-core's fingerprint vectors)", () => {
		const { key, cases } = guardCore("fingerprints.json");
		for (const c of cases) expect(fingerprintValue(key, c.kind, c.value)).toBe(c.fingerprint);
	});

	it("is empty without a key: no unkeyed hash of a secret", () => {
		expect(fingerprintValue("", "api_key", OPENAI_KEY)).toBe("");
		expect(maskValue("api_key", OPENAI_KEY)).toBe("[api_key]");
	});

	it("differs between tenants", () => {
		expect(fingerprintValue("a", "api_key", OPENAI_KEY)).not.toBe(fingerprintValue("b", "api_key", OPENAI_KEY));
	});
});

describe("maskValue", () => {
	it.each([
		["ssn", "123-45-6789"],
		["payment_card", "4242 4242 4242 4242"],
		["phone", "+1 (415) 555-0100"],
		["email", "ana.lima@acme.test"],
		["ip_address", "84.12.200.7"],
		["connection_string", "postgres://app:hunter2@db.internal/app"],
		["password", "DB_PASSWORD=hunter22"],
		["api_key", OPENAI_KEY],
		["cloud_credential", AWS_KEY],
		["token", "Bearer abcdefghijklmnopqrstuvwxyz"],
		["private_key", "-----BEGIN RSA PRIVATE KEY-----\nMIIEow..."],
	])("keeps a %s as its type and fingerprint only", (kind, raw) => {
		const fp = fingerprintValue(KEY, kind, raw);
		expect(maskValue(kind, raw, { key: KEY })).toBe(`[${kind}:fp_${fp.slice(0, 8)}]`);
		expect(maskValue(kind, raw)).toBe(`[${kind}]`);
		expect(sharesNoRun(raw, maskValue(kind, raw, { key: KEY }))).toBe(true);
	});

	it("uses a fingerprint already made", () => {
		expect(maskValue("api_key", "sk-proj-…abcd", { fingerprint: "3f9c2a1b44556677" })).toBe("[api_key:fp_3f9c2a1b]");
	});

	it("bounds what it returns", () => {
		expect(maskValue("unknown", "z".repeat(500)).length).toBeLessThanOrEqual(64);
	});
});

describe("maskText", () => {
	it("tokenizes every sensitive value in free text and keeps the rest", () => {
		const out = maskText(`curl -u admin:pw https://x -H "Authorization: Bearer ${"t".repeat(30)}" ${AWS_KEY} ana@acme.test 123-45-6789`, KEY);
		expect(out).toContain("curl -u admin:pw https://x");
		expect(out).not.toContain("t".repeat(30));
		expect(out).not.toContain(AWS_KEY);
		expect(out).toContain(`[cloud_credential:fp_${fingerprintValue(KEY, "cloud_credential", AWS_KEY).slice(0, 8)}]`);
		expect(out).toContain("[email:fp_");
		expect(out).toContain("[ssn:fp_");
		expect(out).not.toMatch(/6789|ana@/);
		expect(sensitiveKindsIn(`${OPENAI_KEY} postgres://u:p@h/db`)).toEqual(expect.arrayContaining(["api_key", "connection_string"]));
	});

	it("turns the partial masks older clients sent into the type alone", () => {
		const old = [
			["sk-proj-…Xy4z", "[api_key]"],
			["sk-ant-…f0Ed", "[api_key]"],
			["ghp_…Q7r8", "[api_key]"],
			["xoxb-…UvWx", "[api_key]"],
			["AIza…5p6q", "[api_key]"],
			["AKIA…T3V6", "[cloud_credential]"],
			["eyJh…sR8U", "[token]"],
			["Bearer …L012", "[token]"],
			["•••• 1111", "[payment_card]"],
			["***-**-1234", "[ssn]"],
			["***-***-2671", "[phone]"],
			["j***@acme-corp.com", "[email]"],
			["postgres://admin:****@db.internal", "[connection_string]"],
			["DB_PASSWORD = ••••••••", "[password]"],
			["203.0.x.x", "[ip_address]"],
		];
		for (const [partial, token] of old) expect(maskText(`found ${partial} here`)).toBe(`found ${token} here`);
	});

	it("does not fingerprint an older client's mask as if it were a password", () => {
		expect(maskText("password = ••••••••", KEY)).toBe("[password]");
	});
});

describe("dropPartialSecrets", () => {
	it("replaces the prefix-and-tail and first-four forms of older snippets and summaries", () => {
		expect(dropPartialSecrets("read AbC9… then DE89…3000 and k9x…wxyz")).toBe("read [redacted] then [redacted] and [redacted]");
		expect(dropPartialSecrets("nothing secret here")).toBe("nothing secret here");
		// A word cut short is truncation, not a secret.
		expect(dropPartialSecrets("ignore all prev…")).toBe("ignore all prev…");
	});

	it("dropPartialMasks and safeForDisplay leave no partial on screen", () => {
		expect(dropPartialMasks("key sk-ant-…f0Ed, card •••• 1111")).toBe("key [api_key], card [payment_card]");
		expect(safeForDisplay(`curl ${OPENAI_KEY} AbCd…`)).toBe("curl [api_key] [redacted]");
	});
});

describe("maskPersonalData", () => {
	it("tokenizes e-mail, phone, card, IBAN and SSN and nothing else", () => {
		const out = maskPersonalData(`ana@acme.test +44 20 7946 0958 4242-4242-4242-4242 GB82 WEST 1234 5698 7654 32 123-45-6789 ${OPENAI_KEY}`);
		expect(out).toBe(`[email] [phone] [payment_card] [iban] [ssn] ${OPENAI_KEY}`);
	});

	it("leaves ids, timestamps, versions and failing card numbers alone", () => {
		for (const text of ["order 20261001120000", "v1.2.3", "4242424242424241", "2026-10-01", "1234567890"]) {
			expect(maskPersonalData(text)).toBe(text);
		}
	});
});

describe("no output carries part of a value (guard-core vectors)", () => {
	it("maskText keeps no three-character run of any value it detects", () => {
		const { key, cases } = guardCore("fingerprints.json");
		let checked = 0;
		for (const c of cases as { kind: string; value: string }[]) {
			for (const k of [key, ""]) {
				const out = maskText(`[[ ${c.value} ]]`, k);
				if (out === `[[ ${c.value} ]]`) continue; // not something the server detects on its own
				expect(sharesNoRun(c.value, out.replace(/^\[\[ /, "").replace(/ \]\]$/, ""))).toBe(true);
				checked += 1;
			}
		}
		expect(checked).toBeGreaterThanOrEqual(20);
	});
});
