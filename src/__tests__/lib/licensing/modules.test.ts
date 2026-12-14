/**
 * @jest-environment node
 */
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimsAddOn, evaluateAddOns, licensedModules, splitLicenses } from "@/lib/licensing/modules";
import type { LicensePayload } from "@/lib/licensing/types";
import { verifyLicense } from "@/lib/licensing/verify";
import { DAY, makeLicense, makeTestKeys, payloadFor, signLicense } from "../../../../test-support/licensing";

// SHIELD: product modules — licences carry modules: old licences (no modules)
// grant every module, new ones grant what they name, and module (add-on)
// licences stack onto the base licence. Every licence here is signed with a
// key generated at run time.

const keys = makeTestKeys();
const table = { [keys.kid]: keys.publicSpki };
const NOW = Date.parse("2026-10-13T12:00:00.000Z");
const opts = { now: NOW, keys: table, revoked: new Set<string>() };

const addOnPayload = (overrides: Record<string, unknown> = {}) => {
	const { seats: _seats, features: _features, ...rest } = payloadFor(keys, {}, NOW);
	return { ...rest, v: 2, kind: "addon", licenseId: "lic_addon_1", modules: ["finance"], ...overrides };
};
const verified = (token: string): LicensePayload => {
	const result = verifyLicense(token, opts);
	if (!result.ok) throw new Error(`did not verify: ${result.reason}`);
	return result.payload;
};

describe("license payloads with modules", () => {
	it("leaves a license issued before modules exactly as it was: no modules field, every module", () => {
		const payload = verified(makeLicense(keys, {}, NOW));
		expect(payload.modules).toBeUndefined();
		expect(payload.v).toBe(1);
		expect(licensedModules(payload, [], NOW)).toMatchObject({
			granted: ["developer", "observability", "finance", "compliance", "security"],
			allByDefault: true,
		});
	});

	it("grants only what a new license names, expanding bundles", () => {
		const payload = verified(makeLicense(keys, { modules: ["governance"] }, NOW));
		expect(payload.modules).toEqual([{ id: "compliance" }, { id: "security" }]);
		expect(licensedModules(payload, [], NOW).granted).toEqual(["compliance", "security"]);
	});

	it("keeps per-module seats and end dates", () => {
		const payload = verified(
			makeLicense(keys, { modules: ["developer", { id: "finance", seats: 50, expiresAt: new Date(NOW + 10 * DAY).toISOString() }] }, NOW)
		);
		const modules = licensedModules(payload, [], NOW);
		expect(modules.granted).toEqual(["developer", "observability", "finance"]);
		expect(modules.entries.find((e) => e.id === "finance")).toMatchObject({ seats: 50, licenseIds: ["lic_test_0001"] });
	});

	it("drops a module whose own end date is past its grace, while the license runs on", () => {
		const ended = new Date(NOW - 40 * DAY).toISOString();
		const payload = verified(makeLicense(keys, { modules: ["developer", { id: "finance", expiresAt: ended }] }, NOW));
		expect(licensedModules(payload, [], NOW).granted).toEqual(["developer", "observability"]);
		const inGrace = verified(makeLicense(keys, { modules: [{ id: "finance", expiresAt: new Date(NOW - 5 * DAY).toISOString() }] }, NOW));
		expect(licensedModules(inGrace, [], NOW).granted).toEqual(["finance"]);
	});

	it.each([
		[["payroll"]],
		[[]],
		["finance"],
		[[{ id: "finance", seats: 0 }]],
		[[{ id: "finance", expiresAt: "soon" }]],
		[[{ id: "finance", colour: "blue" }]],
	])("refuses a signed license with modules %p as malformed", (modules) => {
		expect(verifyLicense(signLicense(keys, payloadFor(keys, { modules }, NOW)), opts)).toEqual({ ok: false, reason: "malformed" });
	});

	it("accepts a module license only as v2 with kind addon and modules", () => {
		const addOn = verified(signLicense(keys, addOnPayload()));
		expect(addOn).toMatchObject({ v: 2, kind: "addon", seats: 0, features: [], modules: [{ id: "finance" }] });
		expect(verifyLicense(signLicense(keys, addOnPayload({ kind: undefined })), opts)).toEqual({ ok: false, reason: "unsupported_version" });
		expect(verifyLicense(signLicense(keys, addOnPayload({ modules: undefined })), opts)).toEqual({ ok: false, reason: "malformed" });
		// A v1 licence cannot call itself an add-on.
		expect(verifyLicense(makeLicense(keys, { kind: "addon" }, NOW), opts)).toEqual({ ok: false, reason: "malformed" });
	});

	it("tells add-ons from base licenses before verifying, and splits several licenses", () => {
		const base = makeLicense(keys, {}, NOW);
		const addOn = signLicense(keys, addOnPayload());
		expect(claimsAddOn(base)).toBe(false);
		expect(claimsAddOn(addOn)).toBe(true);
		expect(claimsAddOn("not a licence")).toBe(false);
		expect(splitLicenses(` ${base}\n${addOn},  `)).toEqual([base, addOn]);
	});
});

describe("stacking module licenses onto a base license", () => {
	const base = verified(makeLicense(keys, { customer: { name: "Acme", id: "acme" }, modules: ["developer"] }, NOW));
	const evaluate = (tokens: string[], baseLicense: LicensePayload | null = base) =>
		evaluateAddOns(tokens.map((token) => ({ source: "upload" as const, token })), { now: NOW, base: baseLicense, keys: table, revoked: new Set() });

	it("adds an add-on's modules", () => {
		const { statuses, counting } = evaluate([signLicense(keys, addOnPayload({ customer: { name: "Acme", id: "acme" } }))]);
		expect(statuses[0]).toMatchObject({ state: "valid", licenseId: "lic_addon_1" });
		expect(licensedModules(base, counting, NOW).granted).toEqual(["developer", "observability", "finance"]);
	});

	it("refuses an add-on for another customer", () => {
		const { statuses, counting } = evaluate([signLicense(keys, addOnPayload({ customer: { name: "Other", id: "other" } }))]);
		expect(statuses[0]).toMatchObject({ state: "invalid", reason: "customer_mismatch" });
		expect(counting).toEqual([]);
	});

	it("drops an add-on past expiry and grace, without touching the base license", () => {
		const old = addOnPayload({ expiresAt: new Date(NOW - 40 * DAY).toISOString(), notBefore: new Date(NOW - 400 * DAY).toISOString() });
		const { statuses, counting } = evaluate([signLicense(keys, old)]);
		expect(statuses[0].state).toBe("expired");
		expect(licensedModules(base, counting, NOW).granted).toEqual(["developer", "observability"]);
	});

	it("keeps an add-on in its grace period counting", () => {
		const grace = addOnPayload({ expiresAt: new Date(NOW - 5 * DAY).toISOString(), notBefore: new Date(NOW - 400 * DAY).toISOString() });
		expect(evaluate([signLicense(keys, grace)]).statuses[0].state).toBe("grace");
	});

	it("grants a module from several licenses once, with the larger seats and the later end", () => {
		const a = addOnPayload({ licenseId: "lic_a", modules: [{ id: "finance", seats: 20 }] });
		const b = addOnPayload({ licenseId: "lic_b", modules: [{ id: "finance", seats: 50 }], expiresAt: new Date(NOW + 700 * DAY).toISOString() });
		const { counting } = evaluate([signLicense(keys, a), signLicense(keys, b)]);
		const finance = licensedModules(base, counting, NOW).entries.find((e) => e.id === "finance");
		expect(finance).toMatchObject({ seats: 50, licenseIds: ["lic_a", "lic_b"], expiresAt: new Date(NOW + 700 * DAY).toISOString() });
	});

	it("shows the same add-on from two sources once", () => {
		const token = signLicense(keys, addOnPayload());
		expect(evaluate([token, token]).statuses).toHaveLength(1);
	});

	it("reports a base license given as an add-on as the wrong kind", () => {
		const { statuses } = evaluateAddOns([{ source: "upload", token: makeLicense(keys, {}, NOW) }], { now: NOW, base, keys: table, revoked: new Set() });
		expect(statuses[0]).toMatchObject({ state: "invalid", reason: "wrong_kind" });
	});

	it("grants every module while no base license is in force", () => {
		expect(licensedModules(null, [], NOW).granted).toEqual(["developer", "observability", "finance", "compliance", "security"]);
	});
});

describe("tools/licensing/issue.mjs with modules", () => {
	const run = (args: string[]) => {
		const dir = mkdtempSync(join(tmpdir(), "s360-modules-"));
		try {
			const pem = join(dir, "key.pem");
			const { publicKey, privateKey } = generateKeyPairSync("ed25519");
			writeFileSync(pem, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
			const tool = join(__dirname, "../../../../../../tools/licensing/issue.mjs");
			const license = execFileSync(
				process.execPath,
				[tool, "--key", pem, "--kid", "tool-test", "--allow-unlisted-key", "--customer", "Acme", "--customer-id", "acme", "--expires", "2099-09-30", ...args],
				{ encoding: "utf8", stdio: "pipe" }
			).trim();
			return verifyLicense(license, { keys: { "tool-test": publicKey.export({ type: "spki", format: "der" }).toString("base64") } });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};

	it("issues a base license with modules, seats and an end per module", () => {
		const result = run(["--seats", "250", "--modules", "governance,developer", "--module-seats", "security=200", "--module-expires", "developer=2098-01-31"]);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.payload.v).toBe(1);
			expect(result.payload.modules).toEqual([
				{ id: "developer", expiresAt: "2098-01-31T23:59:59.000Z" },
				{ id: "compliance" },
				{ id: "security", seats: 200 },
			]);
		}
	});

	it("issues a module license with --addon", () => {
		const result = run(["--addon", "--modules", "finance", "--module-seats", "finance=50"]);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.payload).toMatchObject({ v: 2, kind: "addon", modules: [{ id: "finance", seats: 50 }] });
	});

	it("issues a license without --modules exactly as before: every module", () => {
		const result = run(["--seats", "10"]);
		expect(result.ok && result.payload.modules).toBeUndefined();
	});

	it("refuses an unknown module, and an add-on without modules", () => {
		expect(() => run(["--seats", "10", "--modules", "payroll"])).toThrow();
		expect(() => run(["--addon"])).toThrow();
		expect(() => run(["--seats", "10", "--modules", "finance", "--module-seats", "security=5"])).toThrow();
	});
});
