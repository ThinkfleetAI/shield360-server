import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { publicJwk, signJws } from "@/lib/platform/agent-authorization/signing";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
import { customDataKindsOf } from "@/lib/platform/collector/enforcement-settings";
import { approvedPins, getAppPolicy } from "@/lib/platform/ai-security/store";
import prisma from "@/lib/prisma";

// SHIELD: AI app security — the policy an app's SDK runs with, signed.
//
// A compact JWS (EdDSA, Ed25519, typ CONFIG_JWS_TYPE) under the environment's
// attestation key (the key that signs passports, mandates and attestations),
// with claims { app, policy, ver, iat, exp }. The SDK verifies it with the
// public JWK sent beside it, pins that key (or the one its developer
// configured), and refuses a policy for another app or past its expiry. The
// policy carries the app's settings, its approved MCP pins and the
// organisation's own kinds of data.
//
// Must stay in sync with: sdk/typescript/src/ai-security/config.ts and
// sdk/python/src/shield360/ai_security/_config.py

export const CONFIG_JWS_TYPE = "shield360-ai-security+jws";
/** How long a signed policy is good for; SDKs refresh every minute. */
export const CONFIG_TTL_SECONDS = 3600;

export type SignedConfig = { jws: string; publicKey: Record<string, string>; keyId: string; version: number };

/** The policy as the SDK reads it: the app's settings, its pins and the organisation's kinds of data. */
export async function sdkPolicy(databaseConfigId: string, app: string) {
	const [record, pins, enforcement] = await Promise.all([
		getAppPolicy(databaseConfigId, app),
		approvedPins(databaseConfigId, app),
		effectiveEnforcementPolicy(databaseConfigId).catch(() => null),
	]);
	const customDataKinds = enforcement ? customDataKindsOf(enforcement.settings) : [];
	return {
		version: record.version,
		policy: {
			version: record.version,
			...record.policy,
			mcp: { ...record.policy.mcp, servers: pins.servers, tools: pins.tools },
			customDataKinds,
		},
	};
}

export async function signedConfig(databaseConfigId: string, app: string, now = Date.now()): Promise<SignedConfig> {
	const [{ version, policy }, key] = await Promise.all([sdkPolicy(databaseConfigId, app), getAttestationKey(databaseConfigId)]);
	const iat = Math.floor(now / 1000);
	const jws = signJws(CONFIG_JWS_TYPE, { app, policy, ver: version, iat, exp: iat + CONFIG_TTL_SECONDS }, { keyId: key.keyId, privateKeyPem: key.privateKeyPem });
	return { jws, publicKey: publicJwk(key.publicKeyPem, key.keyId), keyId: key.keyId, version };
}

/**
 * The keys an SDK should pin for this environment, as a JWKS: the current
 * attestation key first, then keys rotated out (still listed so an SDK pinned
 * to a JWKS keeps verifying through a rotation). Public halves only.
 */
export async function configSigningKeys(databaseConfigId: string): Promise<{ keys: Record<string, string>[] }> {
	const current = await getAttestationKey(databaseConfigId);
	const retired = await prisma.retiredAttestationKey
		.findMany({ where: { databaseConfigId }, select: { keyId: true, publicKeyPem: true }, orderBy: { retiredAt: "desc" }, take: 5 })
		.catch(() => []);
	return { keys: [publicJwk(current.publicKeyPem, current.keyId), ...retired.map((k) => publicJwk(k.publicKeyPem, k.keyId))] };
}
