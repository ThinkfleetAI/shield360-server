/**
 * @jest-environment node
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// SHIELD: licensing — the state machine, the sources and their precedence, the
// first-install grace and its persistence, and that SaaS is untouched.

jest.mock("@/lib/licensing/keys", () => {
	const { makeTestKeys } = require("../../../../test-support/licensing");
	const keys = makeTestKeys();
	return {
		LICENSE_PUBLIC_KEYS: { [keys.kid]: keys.publicSpki },
		REVOKED_LICENSE_IDS: new Set(["lic_revoked"]),
		__testKeys: keys,
	};
});

const mockStore = {
	stored: null as null | { token: string; licenseId: string; uploadedByUserId: string | null; uploadedAt: Date },
	addOns: [] as { token: string; licenseId: string; uploadedByUserId: string | null; uploadedAt: Date }[],
	firstStartedWithoutLicenseAt: null as Date | null,
	firstLicensedAt: null as Date | null,
	seats: 3,
	reads: 0,
};

jest.mock("@/lib/licensing/store", () => ({
	readStoredLicense: jest.fn(async () => {
		mockStore.reads += 1;
		return mockStore.stored;
	}),
	readPlatformState: jest.fn(async () => ({
		firstStartedWithoutLicenseAt: mockStore.firstStartedWithoutLicenseAt,
		firstLicensedAt: mockStore.firstLicensedAt,
	})),
	recordStartedWithoutLicense: jest.fn(async (now: Date) => {
		if (!mockStore.firstStartedWithoutLicenseAt) mockStore.firstStartedWithoutLicenseAt = now;
		return mockStore.firstStartedWithoutLicenseAt;
	}),
	recordLicensed: jest.fn(async (now: Date) => {
		if (!mockStore.firstLicensedAt) mockStore.firstLicensedAt = now;
		return mockStore.firstLicensedAt;
	}),
	countSeatsUsed: jest.fn(async () => mockStore.seats),
	// SHIELD: product modules — uploaded module licences.
	readStoredAddOns: jest.fn(async () => mockStore.addOns),
	// SHIELD: licensing — the configured deployment id, else the generated one.
	deploymentIdOf: jest.fn(async (env: Record<string, string | undefined>) => (env.SHIELD360_DEPLOYMENT_ID || "").trim() || "s360d_generatedhere"),
}));

import * as keysModule from "@/lib/licensing/keys";
import * as store from "@/lib/licensing/store";
import {
	clearLicenseStatusCache,
	evaluateLicenseStatus,
	getLicenseBannerStatus,
	getLicenseStatus,
	hasLicensedFeature,
	licenseAllowsChange,
	licenseRequired,
} from "@/lib/licensing/status";
import { DAY, makeLicense, payloadFor, signLicense, type TestKeys } from "../../../../test-support/licensing";

const keys = (keysModule as unknown as { __testKeys: TestKeys }).__testKeys;
const START = Date.parse("2026-10-01T00:00:00.000Z");
const ENV_KEYS = ["SHIELD360_DEPLOYMENT", "SHIELD360_EDITION", "SHIELD360_LICENSE", "SHIELD360_LICENSE_FILE", "SHIELD360_DEPLOYMENT_ID"];
const saved: Record<string, string | undefined> = {};

beforeAll(() => ENV_KEYS.forEach((k) => (saved[k] = process.env[k])));
afterAll(() => ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

beforeEach(() => {
	jest.useFakeTimers({ now: START });
	ENV_KEYS.forEach((k) => delete process.env[k]);
	process.env.SHIELD360_DEPLOYMENT = "self-hosted";
	Object.assign(mockStore, { stored: null, addOns: [], firstStartedWithoutLicenseAt: null, firstLicensedAt: null, seats: 3, reads: 0 });
	clearLicenseStatusCache();
	jest.clearAllMocks();
});

afterEach(() => jest.useRealTimers());

const advance = (ms: number) => {
	jest.setSystemTime(Date.now() + ms);
	clearLicenseStatusCache();
};

describe("where no license is required (our SaaS, and every other deployment)", () => {
	it.each([undefined, "", "saas", "Self-Hosted", "selfhosted", "cloud"])("SHIELD360_DEPLOYMENT=%p is not_required", async (value) => {
		if (value === undefined) delete process.env.SHIELD360_DEPLOYMENT;
		else process.env.SHIELD360_DEPLOYMENT = value;
		expect(licenseRequired()).toBe(false);
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ required: false, state: "not_required", license: null, source: "none" });
		expect(await licenseAllowsChange()).toEqual({ allowed: true });
		expect(await hasLicensedFeature("anything")).toBe(true);
		expect(store.readStoredLicense).not.toHaveBeenCalled();
		expect(store.countSeatsUsed).not.toHaveBeenCalled();
		expect(store.recordStartedWithoutLicense).not.toHaveBeenCalled();
	});

	it("ignores self-hosted in the cloud edition, and ignores a license in the environment", async () => {
		process.env.SHIELD360_EDITION = "cloud";
		process.env.SHIELD360_LICENSE = "garbage";
		expect(licenseRequired()).toBe(false);
		expect((await getLicenseStatus()).state).toBe("not_required");
		expect(await licenseAllowsChange()).toEqual({ allowed: true });
	});
});

describe("sources and precedence", () => {
	let dir: string;
	beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "s360-lic-"))));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("prefers SHIELD360_LICENSE over the file and the upload", async () => {
		const file = join(dir, "license.lic");
		writeFileSync(file, `${makeLicense(keys, { licenseId: "lic_file" })}\n`);
		process.env.SHIELD360_LICENSE = makeLicense(keys, { licenseId: "lic_env" });
		process.env.SHIELD360_LICENSE_FILE = file;
		mockStore.stored = { token: makeLicense(keys, { licenseId: "lic_upload" }), licenseId: "lic_upload", uploadedByUserId: "u1", uploadedAt: new Date() };
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ source: "env", managedByDeployment: true, state: "valid" });
		expect(status.license?.licenseId).toBe("lic_env");
		expect(store.readStoredLicense).not.toHaveBeenCalled();
	});

	it("uses the file when there is no license in the environment", async () => {
		const file = join(dir, "license.lic");
		writeFileSync(file, `${makeLicense(keys, { licenseId: "lic_file" })}\n`);
		process.env.SHIELD360_LICENSE_FILE = file;
		mockStore.stored = { token: makeLicense(keys, { licenseId: "lic_upload" }), licenseId: "lic_upload", uploadedByUserId: "u1", uploadedAt: new Date() };
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ source: "file", managedByDeployment: true });
		expect(status.license?.licenseId).toBe("lic_file");
	});

	it("reports an unreadable file as invalid, not as missing", async () => {
		process.env.SHIELD360_LICENSE_FILE = join(dir, "absent.lic");
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ source: "file", state: "invalid", reason: "unreadable" });
	});

	it("falls back to the uploaded license", async () => {
		const uploadedAt = new Date(START - DAY);
		mockStore.stored = { token: makeLicense(keys, { licenseId: "lic_upload" }), licenseId: "lic_upload", uploadedByUserId: "u1", uploadedAt };
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ source: "upload", managedByDeployment: false, uploadedAt: uploadedAt.toISOString() });
		expect(status.license?.licenseId).toBe("lic_upload");
	});

	it("never exposes the signature in the summary", async () => {
		const token = makeLicense(keys);
		process.env.SHIELD360_LICENSE = token;
		const status = await getLicenseStatus();
		expect(JSON.stringify(status)).not.toContain(token.split(".")[2]);
		expect(status.license).not.toHaveProperty("v");
	});
});

describe("the license lifecycle", () => {
	it("moves valid → expiring → grace → read_only, with fake time", async () => {
		process.env.SHIELD360_LICENSE = makeLicense(keys, { expiresAt: new Date(START + 60 * DAY).toISOString(), graceDays: 30 });

		expect(await getLicenseStatus()).toMatchObject({ state: "valid", daysLeft: 60 });
		expect(await licenseAllowsChange()).toEqual({ allowed: true });

		advance(31 * DAY);
		expect(await getLicenseStatus()).toMatchObject({ state: "expiring", daysLeft: 29 });
		expect((await licenseAllowsChange()).allowed).toBe(true);

		advance(30 * DAY); // one day past expiry
		expect(await getLicenseStatus()).toMatchObject({ state: "grace", daysLeft: 29 });
		expect((await licenseAllowsChange()).allowed).toBe(true);

		advance(30 * DAY); // beyond the 30-day grace
		expect(await getLicenseStatus()).toMatchObject({ state: "read_only", daysLeft: 0 });
		expect(await licenseAllowsChange()).toEqual({ allowed: false, reason: "read_only" });
	});

	it("uses the license's own graceDays, defaulting to 30", async () => {
		process.env.SHIELD360_LICENSE = makeLicense(keys, { expiresAt: new Date(START - DAY).toISOString(), graceDays: 3 }, START - 100 * DAY);
		expect(await getLicenseStatus()).toMatchObject({ state: "grace", daysLeft: 2 });
		advance(3 * DAY);
		expect((await getLicenseStatus()).state).toBe("read_only");

		process.env.SHIELD360_LICENSE = makeLicense(keys, { expiresAt: new Date(Date.now() - 29 * DAY).toISOString() }, START - 100 * DAY);
		clearLicenseStatusCache();
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ state: "grace", daysLeft: 1 });
		expect(status.license?.graceDays).toBe(30);
	});

	it("treats a license bound to another deployment as invalid", async () => {
		process.env.SHIELD360_DEPLOYMENT_ID = "acme-staging";
		process.env.SHIELD360_LICENSE = makeLicense(keys, { deploymentId: "acme-prod" });
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ state: "invalid", reason: "deployment_mismatch" });
		// The signature verified, so the licence is described; it is still refused.
		expect(status.license?.deploymentId).toBe("acme-prod");
	});

	it("reports this install's generated deployment id, and accepts a license issued for it", async () => {
		delete process.env.SHIELD360_DEPLOYMENT_ID;
		process.env.SHIELD360_LICENSE = makeLicense(keys, { deploymentId: "s360d_generatedhere" });
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ state: "valid", deploymentId: "s360d_generatedhere" });
	});

	it("refuses a license issued for another install's generated deployment id", async () => {
		delete process.env.SHIELD360_DEPLOYMENT_ID;
		process.env.SHIELD360_LICENSE = makeLicense(keys, { deploymentId: "s360d_someoneelse" });
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ state: "invalid", reason: "deployment_mismatch", deploymentId: "s360d_generatedhere" });
	});

	it("does not describe a forged license", async () => {
		const [p, payload, sig] = makeLicense(keys).split(".");
		// Flip a bit in the signature itself. Overwriting its last characters is
		// not a forgery: Ed25519 signatures often end in a zero byte, which is
		// already "AA", so that left the licence untouched ~7% of the time.
		const forged = Buffer.from(sig, "base64url");
		forged[0] ^= 0x01;
		process.env.SHIELD360_LICENSE = `${p}.${payload}.${forged.toString("base64url")}`;
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ state: "invalid", reason: "bad_signature", license: null });
	});

	it("treats a revoked license as invalid", async () => {
		process.env.SHIELD360_LICENSE = makeLicense(keys, { licenseId: "lic_revoked" });
		expect(await getLicenseStatus()).toMatchObject({ state: "invalid", reason: "revoked" });
	});

	it("warns on seats but never refuses for them", async () => {
		mockStore.seats = 11;
		process.env.SHIELD360_LICENSE = makeLicense(keys, { seats: 10 });
		const status = await getLicenseStatus();
		expect(status.seats).toEqual({ licensed: 10, used: 11, exceeded: true });
		expect(status.state).toBe("valid");
		expect((await licenseAllowsChange()).allowed).toBe(true);
		expect(await getLicenseBannerStatus()).toEqual({ required: true, state: "valid", daysLeft: 365, seatsExceeded: true });
	});

	// SHIELD: a trial licence is labelled, with its end date, for everybody.
	it("tells the banner a trial and when it ends", async () => {
		const expiresAt = new Date(START + 30 * DAY).toISOString();
		process.env.SHIELD360_LICENSE = makeLicense(keys, { trial: true, expiresAt, graceDays: 7 });
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ state: "valid", license: { trial: true, expiresAt } });
		expect(await getLicenseBannerStatus()).toEqual({ required: true, state: "valid", daysLeft: 30, seatsExceeded: false, trial: { expiresAt } });
	});
});

describe("no license: the first-install grace", () => {
	it("gives 14 days from the first start without a license, persisted across restarts", async () => {
		expect(await getLicenseStatus()).toMatchObject({ state: "install_grace", daysLeft: 14, source: "none" });
		expect(mockStore.firstStartedWithoutLicenseAt?.getTime()).toBe(START);
		expect((await licenseAllowsChange()).allowed).toBe(true);
		expect(await hasLicensedFeature("proxy")).toBe(true);

		advance(13 * DAY); // a restart: the cache is gone, the timestamp is not
		expect(await getLicenseStatus()).toMatchObject({ state: "install_grace", daysLeft: 1 });
		expect(mockStore.firstStartedWithoutLicenseAt?.getTime()).toBe(START);

		advance(DAY + 1);
		expect(await getLicenseStatus()).toMatchObject({ state: "read_only", daysLeft: 0 });
		expect(await licenseAllowsChange()).toEqual({ allowed: false, reason: "read_only" });
		expect(await hasLicensedFeature("proxy")).toBe(false);
	});

	it("does not restart the grace when a license is installed and later removed", async () => {
		await getLicenseStatus(); // day 0, unlicensed
		advance(5 * DAY);
		mockStore.stored = { token: makeLicense(keys), licenseId: "lic_test_0001", uploadedByUserId: "u1", uploadedAt: new Date() };
		expect((await getLicenseStatus()).state).toBe("valid");
		mockStore.stored = null;
		advance(DAY);
		expect(await getLicenseStatus()).toMatchObject({ state: "read_only", daysLeft: 0 });
	});

	it("gives no grace to a deployment that has been licensed before", async () => {
		mockStore.firstLicensedAt = new Date(START - 400 * DAY);
		expect(await getLicenseStatus()).toMatchObject({ state: "read_only" });
		expect(store.recordStartedWithoutLicense).not.toHaveBeenCalled();
	});

	it("lets an invalid license count as none: allowed while the install grace lasts, then read-only", async () => {
		process.env.SHIELD360_LICENSE = "S360L1.not.valid";
		expect(await getLicenseStatus()).toMatchObject({ state: "invalid", reason: "malformed", daysLeft: 14 });
		expect((await licenseAllowsChange()).allowed).toBe(true);
		expect(await hasLicensedFeature("proxy")).toBe(false);
		advance(15 * DAY);
		expect(await licenseAllowsChange()).toEqual({ allowed: false, reason: "invalid" });
	});
});

describe("the in-memory cache", () => {
	it("evaluates at most once a minute", async () => {
		mockStore.stored = { token: makeLicense(keys), licenseId: "lic_test_0001", uploadedByUserId: null, uploadedAt: new Date() };
		await getLicenseStatus();
		await getLicenseStatus();
		await licenseAllowsChange();
		expect(mockStore.reads).toBe(1);
		jest.setSystemTime(Date.now() + 59_000);
		await getLicenseStatus();
		expect(mockStore.reads).toBe(1);
		jest.setSystemTime(Date.now() + 2_000);
		await getLicenseStatus();
		expect(mockStore.reads).toBe(2);
	});

	it("shares one evaluation between concurrent callers", async () => {
		await Promise.all([getLicenseStatus(), getLicenseStatus(), licenseAllowsChange()]);
		expect(mockStore.reads).toBe(1);
	});

	it("evaluateLicenseStatus bypasses the cache", async () => {
		await evaluateLicenseStatus(process.env, Date.now());
		await evaluateLicenseStatus(process.env, Date.now());
		expect(mockStore.reads).toBe(2);
	});
});

describe("SHIELD: product modules — licenses stacking", () => {
	const addOn = (overrides: Record<string, unknown> = {}) => {
		const { seats: _s, features: _f, ...rest } = payloadFor(keys);
		return signLicense(keys, { ...rest, v: 2, kind: "addon", licenseId: "lic_addon", modules: ["finance"], ...overrides });
	};

	it("grants every module where no license is required", async () => {
		delete process.env.SHIELD360_DEPLOYMENT;
		expect((await getLicenseStatus()).modules?.granted).toEqual(["developer", "observability", "finance", "compliance", "security"]);
	});

	it("grants every module to an existing license that names none", async () => {
		process.env.SHIELD360_LICENSE = makeLicense(keys);
		const status = await getLicenseStatus();
		expect(status.modules).toMatchObject({ granted: ["developer", "observability", "finance", "compliance", "security"], allByDefault: true });
		expect(status.addOns).toEqual([]);
	});

	it("stacks a module license in the same environment variable onto the base license", async () => {
		process.env.SHIELD360_LICENSE = `${makeLicense(keys, { modules: ["developer"] })}\n${addOn()}`;
		const status = await getLicenseStatus();
		expect(status).toMatchObject({ source: "env", state: "valid", license: { licenseId: "lic_test_0001" } });
		expect(status.modules?.granted).toEqual(["developer", "observability", "finance"]);
		expect(status.addOns?.[0]).toMatchObject({ licenseId: "lic_addon", source: "env", state: "valid" });
	});

	it("stacks an uploaded module license onto a base license from the environment", async () => {
		process.env.SHIELD360_LICENSE = makeLicense(keys, { modules: ["security"] });
		mockStore.addOns = [{ token: addOn({ modules: ["compliance"] }), licenseId: "lic_addon", uploadedByUserId: "u1", uploadedAt: new Date() }];
		const status = await getLicenseStatus();
		expect(status.modules?.granted).toEqual(["compliance", "security"]);
		expect(status.addOns?.[0]).toMatchObject({ source: "upload", state: "valid" });
	});

	it("never takes a module license as the deployment's license", async () => {
		process.env.SHIELD360_LICENSE = addOn();
		const status = await getLicenseStatus();
		expect(status.license).toBeNull();
		expect(status.source).toBe("none");
		expect(status.addOns?.[0].state).toBe("valid");
	});
});
