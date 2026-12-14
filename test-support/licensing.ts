// SHIELD: licensing — test licences signed with a keypair generated at run
// time. No private key is ever checked in; production keys are never used.

import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

export const TEST_KID = "test-kid";

export type TestKeys = { kid: string; privateKey: KeyObject; publicSpki: string };

export function makeTestKeys(kid = TEST_KID): TestKeys {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { kid, privateKey, publicSpki: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}

export const DAY = 24 * 60 * 60 * 1000;

export function payloadFor(keys: TestKeys, overrides: Record<string, unknown> = {}, now = Date.now()) {
	return {
		v: 1,
		kid: keys.kid,
		licenseId: "lic_test_0001",
		customer: { name: "Acme Test" },
		seats: 10,
		features: ["extension", "proxy"],
		issuedAt: new Date(now - DAY).toISOString(),
		notBefore: new Date(now - DAY).toISOString(),
		expiresAt: new Date(now + 365 * DAY).toISOString(),
		...overrides,
	};
}

/** Signs any payload object (valid or not) the way the issuing tool does. */
export function signLicense(keys: TestKeys, payload: unknown): string {
	const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const signature = sign(null, Buffer.from(`S360L1.${segment}`, "ascii"), keys.privateKey).toString("base64url");
	return `S360L1.${segment}.${signature}`;
}

export const makeLicense = (keys: TestKeys, overrides: Record<string, unknown> = {}, now = Date.now()) =>
	signLicense(keys, payloadFor(keys, overrides, now));

/** SHIELD: licensing — a revocation list payload (S360R1), to sign as the SaaS does. */
export function revocationPayloadFor(keys: TestKeys, overrides: Record<string, unknown> = {}, now = Date.now()) {
	return { v: 1, kid: keys.kid, issuedAt: new Date(now).toISOString(), sequence: now, revoked: ["lic_revoked_0001"], ...overrides };
}

/** Signs any revocation payload object (valid or not) the way the SaaS does. */
export function signRevocations(keys: TestKeys, payload: unknown): string {
	const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const signature = sign(null, Buffer.from(`S360R1.${segment}`, "ascii"), keys.privateKey).toString("base64url");
	return `S360R1.${segment}.${signature}`;
}

export const makeRevocations = (keys: TestKeys, overrides: Record<string, unknown> = {}, now = Date.now()) =>
	signRevocations(keys, revocationPayloadFor(keys, overrides, now));
