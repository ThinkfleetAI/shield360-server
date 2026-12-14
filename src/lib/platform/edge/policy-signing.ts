// SHIELD: security — the policy Edge reads is signed.
//
// Each policy answer to an Edge instance carries, in the
// X-Shield360-Policy-Signature header, a compact JWS (EdDSA, the environment's
// Ed25519 key: the one that signs the apps' RASP config) whose claims are the
// SHA-256 of the exact body, when it was signed, until when it holds, and the
// instance it is for. X-Shield360-Policy-Key names the key (a JWK) for an
// instance that pins it on first use. Edge verifies all of it before applying
// the answer (cli/internal/edge/policy_signature.go).
//
// The body is unchanged, so an Edge release that does not check signatures
// reads it as before. SHIELD360_EDGE_POLICY_SIGNING=off stops signing (for a
// rollback); an instance that has seen a signed answer then keeps its last
// good policy until signing is back.

import { createHash } from "crypto";
import { signJws, publicJwk } from "@/lib/platform/agent-authorization/signing";

export const EDGE_POLICY_JWS_TYPE = "shield360-edge-policy+jws";
export const EDGE_POLICY_SIGNATURE_HEADER = "X-Shield360-Policy-Signature";
export const EDGE_POLICY_KEY_HEADER = "X-Shield360-Policy-Key";
/** How long a signed answer may be applied after it was signed. */
export const EDGE_POLICY_TTL_SECONDS = 24 * 60 * 60;

export type EdgePolicyKey = { keyId: string; privateKeyPem: string; publicKeyPem: string };

export function edgePolicySigningEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return (env.SHIELD360_EDGE_POLICY_SIGNING || "").trim().toLowerCase() !== "off";
}

export function edgePolicyClaims(bodyText: string, instanceId: string, now = new Date()) {
	const iat = Math.floor(now.getTime() / 1000);
	return { v: 1, sha256: createHash("sha256").update(bodyText, "utf8").digest("hex"), iat, exp: iat + EDGE_POLICY_TTL_SECONDS, sub: instanceId };
}

/** The headers that sign one policy answer for one Edge instance. */
export function edgePolicySignatureHeaders(bodyText: string, instanceId: string, key: EdgePolicyKey, now = new Date()): Record<string, string> {
	return {
		[EDGE_POLICY_SIGNATURE_HEADER]: signJws(EDGE_POLICY_JWS_TYPE, edgePolicyClaims(bodyText, instanceId, now), { keyId: key.keyId, privateKeyPem: key.privateKeyPem }),
		[EDGE_POLICY_KEY_HEADER]: JSON.stringify(publicJwk(key.publicKeyPem, key.keyId)),
	};
}
