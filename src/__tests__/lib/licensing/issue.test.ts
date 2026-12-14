/**
 * @jest-environment node
 */

// SHIELD: licensing — the SaaS issuer signs the same token as
// tools/licensing/issue.mjs, and lib/licensing/verify.ts accepts it.

import { execFileSync } from "child_process";
import { generateKeyPairSync, type KeyObject } from "crypto";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
	buildPayload,
	issueLicense,
	loadSigningKey,
	parseIssueRequest,
	signingKeyStatus,
	SigningKeyError,
	type IssueInput,
} from "@/lib/licensing/issue";
import { verifyLicense } from "@/lib/licensing/verify";

const KID = "test-kid";
const NOW = new Date("2026-10-15T12:00:00.000Z");

function keypair() {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	const spki = (publicKey as KeyObject).export({ type: "spki", format: "der" }).toString("base64");
	return { pem, spki };
}

const signer = keypair();
const keys = { [KID]: signer.spki };
const env = { SHIELD360_LICENSE_SIGNING_KEY: signer.pem, SHIELD360_LICENSE_SIGNING_KID: KID };

const decode = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

const base: IssueInput = {
	kind: "base",
	customerName: "Acme",
	customerId: "acme-001",
	seats: 250,
	modules: [{ id: "compliance" }, { id: "finance", seats: 50, expiresAt: "2027-03-31T23:59:59.000Z" }],
	features: ["extension", "sso"],
	expiresAt: "2027-09-30T23:59:59.000Z",
	graceDays: 15,
	deploymentId: "acme-prod",
};

describe("signing key", () => {
	it("is not configured without SHIELD360_LICENSE_SIGNING_KEY, and says so without any key", () => {
		expect(signingKeyStatus({}, keys)).toEqual({ configured: false, kid: "2026-09", problem: "not_configured" });
		expect(() => issueLicense(base, { env: {}, keys })).toThrow(SigningKeyError);
	});

	it("accepts PEM text and base64 of the PEM", () => {
		expect(loadSigningKey(env, keys).ok).toBe(true);
		const b64 = { ...env, SHIELD360_LICENSE_SIGNING_KEY: Buffer.from(signer.pem).toString("base64") };
		expect(loadSigningKey(b64, keys).ok).toBe(true);
		expect(signingKeyStatus(b64, keys)).toEqual({ configured: true, kid: KID });
	});

	it("refuses a key that is not the one keys.ts lists for the kid", () => {
		const other = keypair();
		expect(loadSigningKey({ ...env, SHIELD360_LICENSE_SIGNING_KEY: other.pem }, keys)).toMatchObject({ ok: false, problem: "mismatch" });
		expect(loadSigningKey({ ...env, SHIELD360_LICENSE_SIGNING_KID: "2099-01" }, keys)).toMatchObject({ ok: false, problem: "kid_unlisted" });
		// The real keys.ts: this test key is not the production key.
		expect(loadSigningKey({ SHIELD360_LICENSE_SIGNING_KEY: signer.pem })).toMatchObject({ ok: false, kid: "2026-09", problem: "mismatch" });
	});

	it("refuses garbage and keys of the wrong type", () => {
		expect(loadSigningKey({ ...env, SHIELD360_LICENSE_SIGNING_KEY: "not a key" }, keys)).toMatchObject({ problem: "unreadable" });
		const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
		expect(loadSigningKey({ ...env, SHIELD360_LICENSE_SIGNING_KEY: ec }, keys)).toMatchObject({ problem: "not_ed25519" });
	});

	it("never puts the key in what it reports", () => {
		const status = JSON.stringify(signingKeyStatus(env, keys));
		expect(status).not.toContain(signer.pem.split("\n")[1]);
		try {
			issueLicense(base, { env: { ...env, SHIELD360_LICENSE_SIGNING_KID: "nope" }, keys });
		} catch (err) {
			expect(String((err as Error).message)).not.toContain(signer.pem.split("\n")[1]);
		}
	});
});

describe("issue → verify round trip", () => {
	it("verifies a base license with modules, bound to its deployment", () => {
		const { token, payload } = issueLicense(base, { env, keys, now: NOW });
		expect(token.startsWith("S360L1.")).toBe(true);
		const ok = verifyLicense(token, { keys, now: NOW.getTime(), deploymentId: "acme-prod" });
		expect(ok.ok).toBe(true);
		if (!ok.ok) return;
		expect(ok.payload).toMatchObject({
			v: 1,
			kid: KID,
			licenseId: payload.licenseId,
			customer: { name: "Acme", id: "acme-001" },
			seats: 250,
			features: ["extension", "sso"],
			modules: [{ id: "finance", seats: 50, expiresAt: "2027-03-31T23:59:59.000Z" }, { id: "compliance" }],
			graceDays: 15,
			deploymentId: "acme-prod",
		});
		expect(payload.licenseId).toMatch(/^lic_[0-9a-f]{16}$/);
		// A module without terms is a bare id, as the CLI writes it.
		expect(decode(token).modules).toEqual(["compliance", { id: "finance", seats: 50, expiresAt: "2027-03-31T23:59:59.000Z" }]);
		expect(verifyLicense(token, { keys, now: NOW.getTime(), deploymentId: "other" })).toMatchObject({ ok: false, reason: "deployment_mismatch" });
		expect(verifyLicense(token, { keys, now: NOW.getTime() })).toMatchObject({ ok: false, reason: "deployment_mismatch" });
		expect(verifyLicense(token, { keys: { [KID]: keypair().spki }, now: NOW.getTime(), deploymentId: "acme-prod" })).toMatchObject({
			ok: false,
			reason: "bad_signature",
		});
	});

	it("verifies a base license without modules (every module)", () => {
		const { token } = issueLicense({ kind: "base", customerName: "Beta", seats: 5, features: [], expiresAt: "2027-01-01T23:59:59.000Z" }, { env, keys, now: NOW });
		const result = verifyLicense(token, { keys, now: NOW.getTime() });
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.payload.modules).toBeUndefined();
		expect(decode(token)).not.toHaveProperty("graceDays");
	});

	it("verifies an add-on license as v2 kind addon, without seats", () => {
		const { token } = issueLicense(
			{ kind: "addon", customerName: "Acme", customerId: "acme-001", modules: [{ id: "security" }], features: [], expiresAt: "2027-09-30T23:59:59.000Z" },
			{ env, keys, now: NOW }
		);
		expect(decode(token)).toMatchObject({ v: 2, kind: "addon" });
		expect(decode(token)).not.toHaveProperty("seats");
		const result = verifyLicense(token, { keys, now: NOW.getTime() });
		expect(result).toMatchObject({ ok: true, payload: { v: 2, kind: "addon", seats: 0, modules: [{ id: "security" }], customer: { id: "acme-001" } } });
	});

	it("builds the same payload as tools/licensing/issue.mjs", () => {
		const dir = mkdtempSync(join(tmpdir(), "s360-issue-"));
		try {
			const keyPath = join(dir, "key.pem");
			writeFileSync(keyPath, signer.pem, { mode: 0o600 });
			const cli = join(__dirname, "../../../../../../tools/licensing/issue.mjs");
			const token = execFileSync(
				process.execPath,
				[
					cli,
					"--key", keyPath, "--allow-unlisted-key", "--kid", KID,
					"--customer", "Acme", "--customer-id", "acme-001", "--seats", "250",
					"--features", "extension,sso", "--modules", "compliance,finance",
					"--module-seats", "finance=50", "--module-expires", "finance=2027-03-31",
					"--expires", "2027-09-30", "--not-before", "2026-10-01", "--grace", "15",
					"--deployment", "acme-prod", "--collectors", "500", "--users", "400", "--apps", "12",
					"--company-band", "1001-5000", "--license-id", "lic_fixed",
				],
				{ encoding: "utf8" }
			).trim();
			const [error, input] = parseIssueRequest(
				{
					kind: "base",
					customerName: "Acme",
					customerId: "acme-001",
					seats: 250,
					features: ["extension", "sso"],
					modules: ["compliance", { id: "finance", seats: 50, expiresAt: "2027-03-31" }],
					expiresAt: "2027-09-30",
					notBefore: "2026-10-01",
					graceDays: 15,
					deploymentId: "acme-prod",
					collectors: 500,
					users: 400,
					apps: 12,
					companyWide: { band: "1001-5000" },
				},
				NOW
			);
			expect(error).toBeNull();
			const ours = buildPayload(input!, KID, "lic_fixed", NOW);
			const theirs = decode(token);
			// Same fields, same order, same values; only the moment of signing differs.
			expect(JSON.stringify({ ...ours, issuedAt: "x" })).toBe(JSON.stringify({ ...theirs, issuedAt: "x" }));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("parseIssueRequest", () => {
	const valid = { kind: "base", customerName: "Acme", seats: 10, expiresAt: "2027-01-01" };

	it("reads dates as UTC days: expiry the end, start the beginning", () => {
		const [error, input] = parseIssueRequest({ ...valid, notBefore: "2026-11-01", modules: ["governance"] }, NOW);
		expect(error).toBeNull();
		expect(input).toMatchObject({
			expiresAt: "2027-01-01T23:59:59.000Z",
			notBefore: "2026-11-01T00:00:00.000Z",
			modules: [{ id: "compliance" }, { id: "security" }],
			features: [],
		});
	});

	it.each([
		["not an object", null],
		["an array", []],
		["an unknown kind", { ...valid, kind: "trial" }],
		["no customer", { ...valid, customerName: " " }],
		["a long customer name", { ...valid, customerName: "x".repeat(201) }],
		["a customer id with spaces", { ...valid, customerId: "acme 1" }],
		["no seats on a base license", { ...valid, seats: undefined }],
		["zero seats", { ...valid, seats: 0 }],
		["fractional seats", { ...valid, seats: 1.5 }],
		["seats as text", { ...valid, seats: "10" }],
		["an unknown module", { ...valid, modules: ["payroll"] }],
		["a module with zero seats", { ...valid, modules: [{ id: "finance", seats: 0 }] }],
		["a module with extra fields", { ...valid, modules: [{ id: "finance", price: 1 }] }],
		["a bad feature key", { ...valid, features: ["Bad Key"] }],
		["features as a string", { ...valid, features: "sso" }],
		["no expiry", { ...valid, expiresAt: undefined }],
		["a non-date expiry", { ...valid, expiresAt: "next year" }],
		["an expiry before the start", { ...valid, notBefore: "2027-02-01" }],
		["an expiry in the past", { ...valid, expiresAt: "2026-01-01" }],
		["a module ending before the start", { ...valid, notBefore: "2026-12-01", modules: [{ id: "finance", expiresAt: "2026-11-01" }] }],
		["negative grace", { ...valid, graceDays: -1 }],
		["too much grace", { ...valid, graceDays: 366 }],
		["a deployment id with slashes", { ...valid, deploymentId: "a/b" }],
		["a long note", { ...valid, note: "x".repeat(501) }],
		["an add-on without a customer id", { kind: "addon", customerName: "Acme", modules: ["finance"], expiresAt: "2027-01-01" }],
		["an add-on without modules", { kind: "addon", customerName: "Acme", customerId: "acme", expiresAt: "2027-01-01" }],
	])("refuses %s", (_label, body) => {
		const [error, input] = parseIssueRequest(body, NOW);
		expect(error).toEqual(expect.any(String));
		expect(input).toBeNull();
	});

	it("lets an add-on leave out seats", () => {
		const [error, input] = parseIssueRequest({ kind: "addon", customerName: "Acme", customerId: "acme", modules: ["finance"], expiresAt: "2027-01-01" }, NOW);
		expect(error).toBeNull();
		expect(input?.seats).toBeUndefined();
	});
});
