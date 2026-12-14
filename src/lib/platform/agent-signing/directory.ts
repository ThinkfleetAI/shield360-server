import { createHash, createPublicKey, verify, type KeyObject } from "crypto";
import { DIRECTORY_TAG } from "./types";

// SHIELD: agent request signing — the key directory's cryptography.
//
// Each key in a directory carries one signature over the directory response,
// made by the agent that holds the private key. As Cloudflare requires, it
// covers `"@authority";req` (the directory host) and its parameters, with tag
// "http-message-signatures-directory". It does not cover the body, so an
// agent can sign once and the directory can list other keys beside it. The
// SDK builds exactly the signature base below; the server checks every
// signature before it stores one, so it never publishes a bad one.

const B64URL = /^[A-Za-z0-9_-]+$/;

/** A JWK's SHA-256 thumbprint (RFC 7638; RFC 8037 for OKP), base64url: the keyid. */
export function jwkThumbprint(x: string): string {
	return createHash("sha256").update(`{"crv":"Ed25519","kty":"OKP","x":${JSON.stringify(x)}}`).digest("base64url");
}

/** The Ed25519 public key a base64url x names, or null. */
export function publicKeyOf(x: unknown): KeyObject | null {
	if (typeof x !== "string" || x.length !== 43 || !B64URL.test(x)) return null;
	try {
		const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
		return key.asymmetricKeyType === "ed25519" ? key : null;
	} catch {
		return null;
	}
}

export type DirectorySignatureParams = { created: number; expires: number; keyId: string };

/** The Signature-Input member value (without its label) of one key's directory signature. */
export function directorySignatureParams(p: DirectorySignatureParams): string {
	return `("@authority";req);created=${p.created};expires=${p.expires};keyid="${p.keyId}";alg="ed25519";tag="${DIRECTORY_TAG}"`;
}

/** The signature base an agent signs for its key's directory signature (RFC 9421 section 2.5). */
export function directorySignatureBase(authority: string, p: DirectorySignatureParams): string {
	return `"@authority";req: ${authority}\n"@signature-params": ${directorySignatureParams(p)}`;
}

/** Whether `signature` (base64) is the key's over the directory signature base. */
export function directorySignatureValid(key: KeyObject, authority: string, p: DirectorySignatureParams, signature: string): boolean {
	try {
		const raw = Buffer.from(signature, "base64");
		if (raw.length !== 64 || raw.toString("base64") !== signature) return false;
		return verify(null, Buffer.from(directorySignatureBase(authority, p), "utf8"), key, raw);
	} catch {
		return false;
	}
}

export type PublishedKey = { keyId: string; publicKey: string; directorySignature: string; signatureCreated: Date; signatureExpires: Date };

export type DirectoryResponse = { body: string; signatureInput: string | null; signature: string | null };

/** The JWKS a directory serves and its Signature-Input / Signature headers, one member per key (k0, k1, …). */
export function directoryResponse(keys: PublishedKey[]): DirectoryResponse {
	const body = JSON.stringify({ keys: keys.map((k) => ({ kty: "OKP", crv: "Ed25519", x: k.publicKey, kid: k.keyId, use: "sig" })) });
	if (!keys.length) return { body, signatureInput: null, signature: null };
	const inputs: string[] = [];
	const signatures: string[] = [];
	keys.forEach((k, i) => {
		const params = { created: Math.floor(k.signatureCreated.getTime() / 1000), expires: Math.floor(k.signatureExpires.getTime() / 1000), keyId: k.keyId };
		inputs.push(`k${i}=${directorySignatureParams(params)}`);
		signatures.push(`k${i}=:${k.directorySignature}:`);
	});
	return { body, signatureInput: inputs.join(", "), signature: signatures.join(", ") };
}
