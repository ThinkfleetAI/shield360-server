/**
 * @jest-environment node
 *
 * SHIELD: licensing — the machine collector limit. A licence may set it; the
 * issuer and verifier carry it on base licences only; past the limit plus 10%
 * new machines cannot enrol, while browser extensions, AI proxies, enrolled
 * machines and licences without a limit are never affected.
 */
const mockState: { status: any; active: number | null; required: boolean } = { status: null, active: 0, required: true };

jest.mock("@/lib/licensing/required", () => ({ licenseRequired: () => mockState.required }));
jest.mock("@/lib/licensing/status", () => {
	const actual = jest.requireActual("@/lib/licensing/status");
	return { ...actual, getLicenseStatus: jest.fn(async () => mockState.status) };
});
jest.mock("@/lib/licensing/store", () => ({ countActiveCollectors: jest.fn(async () => mockState.active) }));

import { generateKeyPairSync, type KeyObject } from "crypto";
import { collectorUsage } from "@/lib/licensing/status";
import { refuseEnrolmentOverCollectorLimit } from "@/lib/licensing/enforcement";
import { issueLicense, parseIssueRequest } from "@/lib/licensing/issue";
import { verifyLicense } from "@/lib/licensing/verify";

const NOW = new Date("2026-10-15T12:00:00.000Z");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const keys = { "test-kid": (publicKey as KeyObject).export({ type: "spki", format: "der" }).toString("base64") };
const env = { SHIELD360_LICENSE_SIGNING_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), SHIELD360_LICENSE_SIGNING_KID: "test-kid" };

beforeEach(() => {
	mockState.required = true;
	mockState.active = 0;
	mockState.status = { required: true, state: "valid", license: { collectors: 100 } };
});

describe("collectorUsage", () => {
	it("is exceeded past the limit and blocks enrollment at the limit plus 10%", () => {
		expect(collectorUsage(100, 100)).toEqual({ licensed: 100, active: 100, exceeded: false, enrolmentBlocked: false });
		expect(collectorUsage(100, 101)).toMatchObject({ exceeded: true, enrolmentBlocked: false });
		expect(collectorUsage(100, 109)).toMatchObject({ exceeded: true, enrolmentBlocked: false });
		expect(collectorUsage(100, 110)).toMatchObject({ exceeded: true, enrolmentBlocked: true });
		expect(collectorUsage(5, 6)).toMatchObject({ enrolmentBlocked: true });
		expect(collectorUsage(100, null)).toMatchObject({ exceeded: false, enrolmentBlocked: false });
	});
});

describe("issuing and verifying", () => {
	it("signs a collector limit on a base license, and verify keeps it", () => {
		const [error, input] = parseIssueRequest({ kind: "base", customerName: "Acme", seats: 10, collectors: 250, expiresAt: "2027-01-01" }, NOW);
		expect(error).toBeNull();
		const { token } = issueLicense(input!, { env, keys, now: NOW });
		const result = verifyLicense(token, { now: NOW.getTime(), keys });
		expect(result.ok && result.payload.collectors).toBe(250);
	});

	it("refuses a collector limit on a module license, or one that is not a whole number", () => {
		const addon = { kind: "addon", customerName: "Acme", customerId: "acme-001", modules: ["finance"], collectors: 5, expiresAt: "2027-01-01" };
		expect(parseIssueRequest(addon, NOW)[0]).toMatch(/Collectors/);
		expect(parseIssueRequest({ kind: "base", customerName: "Acme", seats: 1, collectors: 2.5, expiresAt: "2027-01-01" }, NOW)[0]).toMatch(/Collectors/);
		expect(parseIssueRequest({ kind: "base", customerName: "Acme", seats: 1, collectors: 0, expiresAt: "2027-01-01" }, NOW)[0]).toMatch(/Collectors/);
	});

	it("leaves a license without a limit unlimited", () => {
		const [, input] = parseIssueRequest({ kind: "base", customerName: "Acme", seats: 10, expiresAt: "2027-01-01" }, NOW);
		const { token, payload } = issueLicense(input!, { env, keys, now: NOW });
		expect(payload).not.toHaveProperty("collectors");
		const result = verifyLicense(token, { now: NOW.getTime(), keys });
		expect(result.ok && result.payload.collectors).toBeUndefined();
	});
});

describe("refuseEnrolmentOverCollectorLimit", () => {
	it("refuses a new machine once the limit plus 10% is reached, with 402 and what the license allows", async () => {
		mockState.active = 110;
		const refused = await refuseEnrolmentOverCollectorLimit("machine");
		expect(refused?.status).toBe(402);
		const body = await refused!.json();
		expect(body).toMatchObject({ code: "license_collector_limit", allowed: 100 });
		expect(body.err).toMatch(/100 active machine collectors/);
	});

	it("lets a machine enroll while under the margin", async () => {
		mockState.active = 109;
		expect(await refuseEnrolmentOverCollectorLimit("machine")).toBeNull();
	});

	it("never counts browser extensions or AI proxies", async () => {
		mockState.active = 10_000;
		expect(await refuseEnrolmentOverCollectorLimit("browser")).toBeNull();
		expect(await refuseEnrolmentOverCollectorLimit("proxy")).toBeNull();
	});

	it("does nothing outside self-hosted, without a limit, or without a license in force", async () => {
		mockState.active = 10_000;
		mockState.required = false;
		expect(await refuseEnrolmentOverCollectorLimit("machine")).toBeNull();
		mockState.required = true;
		mockState.status = { required: true, state: "valid", license: { seats: 10 } };
		expect(await refuseEnrolmentOverCollectorLimit("machine")).toBeNull();
		mockState.status = { required: true, state: "install_grace", license: null };
		expect(await refuseEnrolmentOverCollectorLimit("machine")).toBeNull();
	});
});
