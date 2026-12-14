/**
 * @jest-environment node
 */

// SHIELD: trial licences — a base licence with `trial: true`, every module,
// at most 45 days, 7 days' grace by default. Releases from before trials
// ignore the marker, so the token stays an ordinary base licence to them.

import { execFileSync } from "child_process";
import { generateKeyPairSync, type KeyObject } from "crypto";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildPayload, issueLicense, parseIssueRequest } from "@/lib/licensing/issue";
import {
	TRIAL_GRACE_DAYS,
	TRIAL_MAX_DAYS,
	trialEndDate,
	trialLatestEndDate,
	withinTrialLimit,
} from "@/lib/licensing/trial";
import { parsePayload, verifyLicense } from "@/lib/licensing/verify";

const KID = "test-kid";
const NOW = new Date("2026-10-15T12:00:00.000Z");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const keys = { [KID]: (publicKey as KeyObject).export({ type: "spki", format: "der" }).toString("base64") };
const env = { SHIELD360_LICENSE_SIGNING_KEY: pem, SHIELD360_LICENSE_SIGNING_KID: KID };
const decode = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

const trial = { kind: "base", trial: true, customerName: "Pilot Co", seats: 1000, expiresAt: "2026-11-14" };

describe("trial dates", () => {
	it("defaults to 30 days and stops at 45", () => {
		expect(trialEndDate(NOW)).toBe("2026-11-14");
		expect(trialLatestEndDate(NOW)).toBe("2026-11-29");
		const start = NOW.getTime();
		expect(withinTrialLimit(start, Date.parse("2026-11-29T23:59:59.000Z"))).toBe(true);
		expect(withinTrialLimit(start, Date.parse("2026-12-01T23:59:59.000Z"))).toBe(false);
		expect(withinTrialLimit(start, start)).toBe(false);
	});
});

describe("parseIssueRequest with trial", () => {
	it("accepts a trial as a base license for every module with 7 days' grace", () => {
		const [error, input] = parseIssueRequest(trial, NOW);
		expect(error).toBeNull();
		expect(input).toMatchObject({ kind: "base", trial: true, graceDays: TRIAL_GRACE_DAYS, expiresAt: "2026-11-14T23:59:59.000Z" });
		expect(input?.modules).toBeUndefined();
	});

	it("keeps a shorter grace the issuer chose", () => {
		const [, input] = parseIssueRequest({ ...trial, graceDays: 0 }, NOW);
		expect(input?.graceDays).toBe(0);
	});

	it("leaves an ordinary license unmarked", () => {
		const [, input] = parseIssueRequest({ ...trial, trial: false }, NOW);
		expect(input).not.toHaveProperty("trial");
	});

	it.each([
		["kind trial (it is a marker, not a kind)", { ...trial, kind: "trial" }],
		["trial as text", { ...trial, trial: "yes" }],
		["a trial add-on", { ...trial, kind: "addon", customerId: "pilot", modules: ["finance"] }],
		["a trial naming modules", { ...trial, modules: ["finance"] }],
		[`a trial longer than ${TRIAL_MAX_DAYS} days`, { ...trial, expiresAt: "2026-12-15" }],
		["a trial 45 days after a later start", { ...trial, notBefore: "2026-11-01", expiresAt: "2026-12-20" }],
		["a trial with more than 14 days' grace", { ...trial, graceDays: 30 }],
	])("refuses %s", (_label, body) => {
		const [error, input] = parseIssueRequest(body, NOW);
		expect(error).toEqual(expect.any(String));
		expect(input).toBeNull();
	});
});

describe("trial tokens", () => {
	it("sign as v1 with trial: true and verify as a trial", () => {
		const [, input] = parseIssueRequest(trial, NOW);
		const { token } = issueLicense(input!, { env, keys, now: NOW });
		const payload = decode(token);
		expect(payload).toMatchObject({ v: 1, trial: true, graceDays: 7 });
		expect(payload).not.toHaveProperty("kind");
		expect(payload).not.toHaveProperty("modules");
		const result = verifyLicense(token, { keys, now: NOW.getTime() });
		expect(result).toMatchObject({ ok: true, payload: { trial: true } });
	});

	it("never mark an add-on", () => {
		const payload = buildPayload(
			{ kind: "addon", customerName: "A", customerId: "a", modules: [{ id: "finance" }], features: [], expiresAt: "2027-01-01T00:00:00.000Z", trial: true },
			KID,
			"lic_x",
			NOW
		);
		expect(payload).not.toHaveProperty("trial");
	});

	it("read only true as a trial, as an older release would ignore anything else", () => {
		const raw = { v: 1, kid: KID, licenseId: "lic_x", customer: { name: "A" }, seats: 1, features: [], issuedAt: NOW.toISOString(), notBefore: NOW.toISOString(), expiresAt: "2027-01-01T00:00:00.000Z" };
		expect(parsePayload({ ...raw, trial: true })?.trial).toBe(true);
		expect(parsePayload({ ...raw, trial: "true" })).not.toHaveProperty("trial");
		expect(parsePayload(raw)).not.toHaveProperty("trial");
		expect(parsePayload({ ...raw, v: 2, kind: "addon", modules: ["finance"], trial: true })).not.toHaveProperty("trial");
	});

	it("match what tools/licensing/issue.mjs --trial signs", () => {
		const dir = mkdtempSync(join(tmpdir(), "s360-trial-"));
		try {
			const keyPath = join(dir, "key.pem");
			writeFileSync(keyPath, pem, { mode: 0o600 });
			const cli = join(__dirname, "../../../../../../tools/licensing/issue.mjs");
			const token = execFileSync(
				process.execPath,
				[cli, "--key", keyPath, "--allow-unlisted-key", "--kid", KID, "--trial", "--customer", "Pilot Co", "--seats", "1000", "--expires", "2026-11-14", "--not-before", "2026-10-15", "--license-id", "lic_fixed"],
				{ encoding: "utf8" }
			).trim();
			const [, input] = parseIssueRequest({ ...trial, notBefore: "2026-10-15" }, NOW);
			const ours = buildPayload(input!, KID, "lic_fixed", NOW);
			expect(JSON.stringify({ ...ours, issuedAt: "x" })).toBe(JSON.stringify({ ...decode(token), issuedAt: "x" }));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("are refused by the CLI when given modules", () => {
		const cli = join(__dirname, "../../../../../../tools/licensing/issue.mjs");
		const run = (extra: string[]) => () =>
			execFileSync(process.execPath, [cli, "--key", "/nonexistent.pem", "--trial", "--customer", "P", "--seats", "1", ...extra], { encoding: "utf8", stdio: "pipe" });
		expect(run(["--expires", "2026-11-14", "--modules", "finance"])).toThrow(/--trial grants every module/);
	});
});
