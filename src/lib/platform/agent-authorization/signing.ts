import { createPrivateKey, createPublicKey, sign, verify } from "crypto";
import prisma from "@/lib/prisma";

// SHIELD: agent authorization — the signed statements Shield360 hands out
// about an agent (a mandate's proof of authority, an agent passport). Each is
// a compact JWS (RFC 7515) signed with EdDSA (Ed25519, RFC 8037) under the
// environment's attestation key (ai-code/attestation.ts), told apart by its
// header's `typ`. Any JOSE library verifies one with the public key published
// by its key id; a rotated-out key stays published.

export type SigningKey = { keyId: string; privateKeyPem: string };

const b64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");
const KID = /^[A-Za-z0-9_-]{1,64}$/;
const SEGMENT = /^[A-Za-z0-9_-]+$/;
export const MAX_JWS_LENGTH = 8 * 1024;

export const isKeyId = (value: unknown): value is string => typeof value === "string" && KID.test(value);

/** Signs claims as a compact JWS of this type. */
export function signJws(typ: string, claims: object, key: SigningKey): string {
	const header = b64url(JSON.stringify({ alg: "EdDSA", typ, kid: key.keyId }));
	const body = b64url(JSON.stringify(claims));
	const signature = sign(null, Buffer.from(`${header}.${body}`), createPrivateKey(key.privateKeyPem));
	return `${header}.${body}.${b64url(signature)}`;
}

export type ParsedJws<T> = { kid: string; claims: T; signingInput: string; signature: Buffer };
export type JwsParse<T> = { ok: true; jws: ParsedJws<T> } | { ok: false; reason: "malformed" | "unsupported_alg" };

/**
 * A token's parts, unverified. `malformed` when it is not three base64url
 * parts with JSON header and claims of this `typ` naming a key id;
 * `unsupported_alg` when it is of this type but not EdDSA.
 */
export function parseJws<T>(token: unknown, typ: string): JwsParse<T> {
	if (typeof token !== "string" || token.length > MAX_JWS_LENGTH) return { ok: false, reason: "malformed" };
	const parts = token.trim().split(".");
	if (parts.length !== 3 || !parts.every((p) => SEGMENT.test(p))) return { ok: false, reason: "malformed" };
	try {
		const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Record<string, unknown>;
		if (!header || typeof header !== "object" || header.typ !== typ || !isKeyId(header.kid)) return { ok: false, reason: "malformed" };
		if (header.alg !== "EdDSA") return { ok: false, reason: "unsupported_alg" };
		const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as unknown;
		if (!claims || typeof claims !== "object" || Array.isArray(claims)) return { ok: false, reason: "malformed" };
		return { ok: true, jws: { kid: header.kid, claims: claims as T, signingInput: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], "base64url") } };
	} catch {
		return { ok: false, reason: "malformed" };
	}
}

/** Whether the signature is the key's over the token's header and claims. */
export function signatureValid(jws: { signingInput: string; signature: Buffer }, publicKeyPem: string): boolean {
	try {
		return verify(null, Buffer.from(jws.signingInput), createPublicKey(publicKeyPem), jws.signature);
	} catch {
		return false;
	}
}

/** A public key as a JWK (RFC 8037), for JOSE libraries. */
export function publicJwk(publicKeyPem: string, kid: string): Record<string, string> {
	const jwk = createPublicKey(publicKeyPem).export({ format: "jwk" }) as Record<string, string>;
	return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, kid, alg: "EdDSA", use: "sig" };
}

export type PublishedKey = { databaseConfigId: string; keyId: string; publicKeyPem: string };

/** The public key with this id, current or rotated out, and the environment it belongs to. Never lists. */
export async function signingKeyById(kid: string): Promise<PublishedKey | null> {
	if (!isKeyId(kid)) return null;
	const current = await prisma.attestationKey.findFirst({ where: { keyId: kid }, select: { databaseConfigId: true, keyId: true, publicKeyPem: true } });
	if (current) return current;
	return prisma.retiredAttestationKey.findFirst({ where: { keyId: kid }, select: { databaseConfigId: true, keyId: true, publicKeyPem: true } });
}
