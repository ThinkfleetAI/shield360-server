/**
 * @jest-environment node
 *
 * SHIELD: usage metering — the licence's usage terms: monitored people
 * (`users`), production applications (`apps`) and company-wide terms. They
 * are optional and on base licences only; a licence issued before them
 * verifies exactly as it did, and a malformed term makes the licence
 * malformed rather than unlimited.
 */
import { generateKeyPairSync, sign, type KeyObject } from "crypto";
import { issueLicense, parseIssueRequest } from "@/lib/licensing/issue";
import { parsePayload, verifyLicense } from "@/lib/licensing/verify";

const NOW = new Date("2026-10-19T12:00:00.000Z");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const keys = { "test-kid": (publicKey as KeyObject).export({ type: "spki", format: "der" }).toString("base64") };
const env = { SHIELD360_LICENSE_SIGNING_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), SHIELD360_LICENSE_SIGNING_KID: "test-kid" };

/** A licence as a release before usage terms signed it: byte for byte what the payload says. */
function signRaw(payload: Record<string, unknown>): string {
	const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	return `S360L1.${segment}.${sign(null, Buffer.from(`S360L1.${segment}`, "ascii"), privateKey).toString("base64url")}`;
}

const base = {
	v: 1,
	kid: "test-kid",
	licenseId: "lic_old",
	customer: { name: "Acme" },
	seats: 25,
	features: ["sso"],
	issuedAt: "2026-01-01T00:00:00.000Z",
	notBefore: "2026-01-01T00:00:00.000Z",
	expiresAt: "2027-01-01T00:00:00.000Z",
};

describe("backward compatibility", () => {
	it("a license without usage terms verifies unchanged, with no limits", () => {
		const result = verifyLicense(signRaw(base), { now: NOW.getTime(), keys });
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.payload).toEqual({ ...base, v: 1 });
		expect(result.payload).not.toHaveProperty("users");
		expect(result.payload).not.toHaveProperty("apps");
		expect(result.payload).not.toHaveProperty("companyWide");
	});

	it("usage terms verify and are kept", () => {
		const result = verifyLicense(signRaw({ ...base, users: 400, apps: 12, companyWide: { headcount: 1200 } }), { now: NOW.getTime(), keys });
		expect(result).toMatchObject({ ok: true, payload: { users: 400, apps: 12, companyWide: { headcount: 1200 } } });
	});

	it("a malformed term is a malformed license, never an unlimited one", () => {
		for (const bad of [{ users: 0 }, { users: 2.5 }, { apps: "10" }, { companyWide: { headcount: 10, band: "1-250" } }, { companyWide: { band: "everyone" } }]) {
			expect(parsePayload({ ...base, ...bad })).toBeNull();
		}
		expect(verifyLicense(signRaw({ ...base, users: -1 }), { now: NOW.getTime(), keys })).toMatchObject({ ok: false, reason: "malformed" });
	});

	it("usage terms are refused on a module license", () => {
		const addon = { ...base, v: 2, kind: "addon", modules: ["finance"], customer: { name: "Acme", id: "acme" } };
		expect(parsePayload(addon)).not.toBeNull();
		expect(parsePayload({ ...addon, users: 10 })).toBeNull();
		expect(parsePayload({ ...addon, companyWide: { band: "1-250" } })).toBeNull();
	});
});

describe("issuing", () => {
	it("signs users, apps and company-wide terms on a base license", () => {
		const [error, input] = parseIssueRequest(
			{ kind: "base", customerName: "Acme", seats: 10, users: 400, apps: 12, companyWide: { band: "1001-5000" }, expiresAt: "2027-01-01" },
			NOW
		);
		expect(error).toBeNull();
		const { token } = issueLicense(input!, { env, keys, now: NOW });
		expect(verifyLicense(token, { now: NOW.getTime(), keys })).toMatchObject({ ok: true, payload: { users: 400, apps: 12, companyWide: { band: "1001-5000" } } });
	});

	it("leaves them out when blank: no limit", () => {
		const [, input] = parseIssueRequest({ kind: "base", customerName: "Acme", seats: 10, users: "", apps: null, expiresAt: "2027-01-01" }, NOW);
		expect(input).not.toHaveProperty("users");
		expect(input).not.toHaveProperty("apps");
	});

	it("refuses malformed terms and terms on a module license", () => {
		const ok = { kind: "base", customerName: "Acme", seats: 10, expiresAt: "2027-01-01" };
		expect(parseIssueRequest({ ...ok, users: 0 }, NOW)[0]).toMatch(/Monitored people/);
		expect(parseIssueRequest({ ...ok, apps: 1.5 }, NOW)[0]).toMatch(/Production applications/);
		expect(parseIssueRequest({ ...ok, companyWide: { headcount: 5, band: "1-250" } }, NOW)[0]).toMatch(/Company-wide/);
		const addon = { kind: "addon", customerName: "Acme", customerId: "acme-001", modules: ["finance"], expiresAt: "2027-01-01" };
		expect(parseIssueRequest({ ...addon, users: 10 }, NOW)[0]).toMatch(/Monitored people/);
		expect(parseIssueRequest({ ...addon, companyWide: { headcount: 10 } }, NOW)[0]).toMatch(/Company-wide/);
	});
});
