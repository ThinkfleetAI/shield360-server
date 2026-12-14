/**
 * @jest-environment node
 */
import { execFileSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LICENSE_PUBLIC_KEYS, REVOKED_LICENSE_IDS } from "@/lib/licensing/keys";
import { CLOCK_SKEW_MS, constantTimeEqual, verifyLicense } from "@/lib/licensing/verify";
import { DAY, makeLicense, makeTestKeys, payloadFor, signLicense } from "../../../../test-support/licensing";

// SHIELD: licensing — the offline verification is the security boundary: a
// licence either carries a valid Ed25519 signature from a listed key, or it is
// refused with a reason.

const keys = makeTestKeys();
const table = { [keys.kid]: keys.publicSpki };
const NOW = Date.parse("2026-10-01T12:00:00.000Z");
const opts = (extra: Record<string, unknown> = {}) => ({ now: NOW, keys: table, revoked: new Set<string>(), ...extra });

const tamper = (segment: string) => {
	const bytes = Buffer.from(segment, "base64url");
	bytes[bytes.length - 1] ^= 0x01;
	return bytes.toString("base64url");
};

describe("verifyLicense", () => {
	it("accepts a license signed by a listed key", () => {
		const result = verifyLicense(makeLicense(keys, {}, NOW), opts());
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.payload.customer.name).toBe("Acme Test");
			expect(result.payload.features).toEqual(["extension", "proxy"]);
		}
	});

	it("tolerates surrounding whitespace (a file with a trailing newline)", () => {
		expect(verifyLicense(`  ${makeLicense(keys, {}, NOW)}\n`, opts()).ok).toBe(true);
	});

	it("refuses a tampered payload", () => {
		const [prefix, payload, signature] = makeLicense(keys, {}, NOW).split(".");
		const forged = Buffer.from(
			JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), seats: 100000 })
		).toString("base64url");
		expect(verifyLicense(`${prefix}.${forged}.${signature}`, opts())).toEqual({ ok: false, reason: "bad_signature" });
	});

	it("refuses a tampered signature", () => {
		const [prefix, payload, signature] = makeLicense(keys, {}, NOW).split(".");
		expect(verifyLicense(`${prefix}.${payload}.${tamper(signature)}`, opts())).toEqual({ ok: false, reason: "bad_signature" });
	});

	it("refuses a license signed by a different key under a listed kid", () => {
		const other = makeTestKeys(keys.kid);
		expect(verifyLicense(makeLicense(other, {}, NOW), opts())).toEqual({ ok: false, reason: "bad_signature" });
	});

	it("refuses an unknown kid", () => {
		const stranger = makeTestKeys("nobody");
		expect(verifyLicense(makeLicense(stranger, {}, NOW), opts())).toEqual({ ok: false, reason: "unknown_key" });
	});

	it("does not treat inherited properties as kids", () => {
		const proto = makeTestKeys("__proto__");
		expect(verifyLicense(makeLicense(proto, {}, NOW), opts()).ok).toBe(false);
		const ctor = makeTestKeys("constructor");
		expect(verifyLicense(makeLicense(ctor, {}, NOW), opts())).toEqual({ ok: false, reason: "unknown_key" });
	});

	it("refuses any version other than 1", () => {
		expect(verifyLicense(makeLicense(keys, { v: 2 }, NOW), opts())).toEqual({ ok: false, reason: "unsupported_version" });
		expect(verifyLicense(makeLicense(keys, { v: "1" }, NOW), opts())).toEqual({ ok: false, reason: "unsupported_version" });
	});

	it("refuses a license whose notBefore is in the future, allowing five minutes of skew", () => {
		const early = makeLicense(keys, { notBefore: new Date(NOW + CLOCK_SKEW_MS + 60_000).toISOString() }, NOW);
		expect(verifyLicense(early, opts())).toMatchObject({ ok: false, reason: "not_yet_valid" });
		const skewed = makeLicense(keys, { notBefore: new Date(NOW + CLOCK_SKEW_MS - 60_000).toISOString() }, NOW);
		expect(verifyLicense(skewed, opts()).ok).toBe(true);
	});

	it("still verifies an expired license: expiry is a phase, not a forgery", () => {
		const expired = makeLicense(keys, { expiresAt: new Date(NOW - 10 * DAY).toISOString() }, NOW - 400 * DAY);
		expect(verifyLicense(expired, opts()).ok).toBe(true);
	});

	it("binds a license with a deploymentId to that deployment only", () => {
		const bound = makeLicense(keys, { deploymentId: "acme-prod" }, NOW);
		expect(verifyLicense(bound, opts({ deploymentId: "acme-prod" })).ok).toBe(true);
		expect(verifyLicense(bound, opts({ deploymentId: "acme-staging" }))).toMatchObject({ ok: false, reason: "deployment_mismatch" });
		expect(verifyLicense(bound, opts())).toMatchObject({ ok: false, reason: "deployment_mismatch" });
		expect(verifyLicense(makeLicense(keys, {}, NOW), opts({ deploymentId: "anything" })).ok).toBe(true);
	});

	it("refuses a revoked license id", () => {
		const license = makeLicense(keys, { licenseId: "lic_leaked" }, NOW);
		expect(verifyLicense(license, opts({ revoked: new Set(["lic_leaked"]) }))).toMatchObject({ ok: false, reason: "revoked" });
	});

	it.each([
		["not a string", 42],
		["empty", ""],
		["wrong prefix", "S360L2.e30.e30"],
		["two parts", "S360L1.e30"],
		["four parts", "S360L1.e30.e30.e30"],
		["standard base64 padding", "S360L1.e30=.AAAA"],
		["non-base64 characters", "S360L1.e3!0.AAAA"],
		["oversized", `S360L1.${"A".repeat(20000)}.AAAA`],
	])("refuses malformed input: %s", (_label, input) => {
		expect(verifyLicense(input, opts())).toEqual({ ok: false, reason: "malformed" });
	});

	it("refuses a payload that is not JSON, or not an object", () => {
		const sig = Buffer.alloc(64).toString("base64url");
		expect(verifyLicense(`S360L1.${Buffer.from("nope").toString("base64url")}.${sig}`, opts())).toEqual({ ok: false, reason: "malformed" });
		expect(verifyLicense(`S360L1.${Buffer.from("[1]").toString("base64url")}.${sig}`, opts())).toEqual({ ok: false, reason: "malformed" });
	});

	it.each([
		["seats zero", { seats: 0 }],
		["seats fractional", { seats: 2.5 }],
		["features not strings", { features: [1] }],
		["feature with spaces", { features: ["a b"] }],
		["missing customer", { customer: undefined }],
		["empty customer name", { customer: { name: " " } }],
		["bad expiry", { expiresAt: "next year" }],
		["expiry before start", { expiresAt: new Date(NOW - 2 * DAY).toISOString() }],
		["negative grace", { graceDays: -1 }],
		["huge grace", { graceDays: 10000 }],
		["empty deployment", { deploymentId: "" }],
	])("refuses a correctly signed license with malformed fields: %s", (_label, overrides) => {
		const payload = payloadFor(keys, overrides, NOW);
		expect(verifyLicense(signLicense(keys, payload), opts())).toMatchObject({ ok: false, reason: "malformed" });
	});

	it("refuses a listed key that is not Ed25519", () => {
		const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
		const ecTable = { [keys.kid]: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
		expect(verifyLicense(makeLicense(keys, {}, NOW), opts({ keys: ecTable })).ok).toBe(false);
	});
});

describe("the keys built into this release", () => {
	it("lists the 2026-09 production key as an Ed25519 public key", () => {
		const key = createPublicKey({ key: Buffer.from(LICENSE_PUBLIC_KEYS["2026-09"], "base64"), format: "der", type: "spki" });
		expect(key.asymmetricKeyType).toBe("ed25519");
		expect(key.type).toBe("public");
	});

	it("revokes nothing yet", () => {
		expect(REVOKED_LICENSE_IDS.size).toBe(0);
	});

	it("refuses a test-signed license against the production table", () => {
		expect(verifyLicense(makeLicense(makeTestKeys("2026-09"), {}, NOW), { now: NOW })).toEqual({ ok: false, reason: "bad_signature" });
	});
});

describe("constantTimeEqual", () => {
	it("compares by value", () => {
		expect(constantTimeEqual("acme-prod", "acme-prod")).toBe(true);
		expect(constantTimeEqual("acme-prod", "acme-pro")).toBe(false);
		expect(constantTimeEqual("", "x")).toBe(false);
	});
});

describe("tools/licensing/issue.mjs", () => {
	it("issues licenses this verifier accepts, with a run-time key", () => {
		const dir = mkdtempSync(join(tmpdir(), "s360-license-"));
		try {
			const pem = join(dir, "key.pem");
			const { publicKey, privateKey } = generateKeyPairSync("ed25519");
			writeFileSync(pem, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
			const tool = join(__dirname, "../../../../../../tools/licensing/issue.mjs");
			const license = execFileSync(
				process.execPath,
				[tool, "--key", pem, "--kid", "tool-test", "--allow-unlisted-key", "--customer", "Acme", "--seats", "250",
					"--features", "extension,proxy,sso", "--expires", "2099-09-30", "--grace", "45", "--deployment", "acme-prod"],
				{ encoding: "utf8" }
			).trim();
			const result = verifyLicense(license, {
				keys: { "tool-test": publicKey.export({ type: "spki", format: "der" }).toString("base64") },
				deploymentId: "acme-prod",
			});
			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.payload).toMatchObject({
					customer: { name: "Acme" },
					seats: 250,
					features: ["extension", "proxy", "sso"],
					expiresAt: "2099-09-30T23:59:59.000Z",
					graceDays: 45,
					deploymentId: "acme-prod",
				});
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses to sign with a key that is not listed for the kid", () => {
		const dir = mkdtempSync(join(tmpdir(), "s360-license-"));
		try {
			const pem = join(dir, "key.pem");
			writeFileSync(pem, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
			const tool = join(__dirname, "../../../../../../tools/licensing/issue.mjs");
			expect(() =>
				execFileSync(process.execPath, [tool, "--key", pem, "--customer", "A", "--seats", "1", "--expires", "2099-01-01"], {
					stdio: "pipe",
				})
			).toThrow();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
