import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { constantTimeEqual } from "@/lib/licensing/verify";
import { MAX_USAGE_TOKEN_LENGTH, USAGE_REPORT_PREFIX, isPublicKeyText } from "@/lib/usage/reporting-shared";

// SHIELD: usage reporting — signing and verifying a usage report or statement.
//
//   S360U1.<base64url(payload JSON)>.<base64url(Ed25519 signature)>
//
// The same shape as a licence (lib/licensing/verify.ts): the signature covers
// the ASCII bytes "S360U1." + the payload segment exactly as sent, so nothing
// is re-serialised before checking. The key is the install's own (generated
// on first use, lib/usage/reporting.ts), not Shield360's licence key: the
// portal pins it per deployment the first time it sees it.

const B64URL = /^[A-Za-z0-9_-]+$/;

export type InstallKeyPair = { publicKey: string; privateKey: string };

/** A fresh Ed25519 pair: public as base64 SPKI DER, private as base64 PKCS8 DER. */
export function generateInstallKeyPair(): InstallKeyPair {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
		privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
	};
}

/** The first 16 hex digits of the public key's SHA-256: what people compare. */
export function keyFingerprint(publicKey: string): string {
	return createHash("sha256").update(publicKey, "utf8").digest("hex").slice(0, 16);
}

export function signUsageToken(payload: object, privateKey: string): string {
	const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const key = createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" });
	const signature = sign(null, Buffer.from(`${USAGE_REPORT_PREFIX}.${segment}`, "ascii"), key);
	return `${USAGE_REPORT_PREFIX}.${segment}.${signature.toString("base64url")}`;
}

function decodeSegment(segment: string): Buffer | null {
	if (!segment || !B64URL.test(segment)) return null;
	const bytes = Buffer.from(segment, "base64url");
	if (bytes.length === 0 || bytes.toString("base64url") !== segment) return null;
	return bytes;
}

export type DecodedUsageToken = { raw: unknown; payloadSegment: string; signature: Buffer };

/**
 * The token's parts, NOT verified: only to find which deployment it names
 * (and the key it offers) before the signature is checked against the right
 * key. Nothing in it is trusted until verifyUsageToken says so.
 */
export function decodeUsageToken(token: unknown): DecodedUsageToken | null {
	if (typeof token !== "string") return null;
	const text = token.trim();
	if (!text || text.length > MAX_USAGE_TOKEN_LENGTH) return null;
	const parts = text.split(".");
	if (parts.length !== 3 || parts[0] !== USAGE_REPORT_PREFIX) return null;
	const payload = decodeSegment(parts[1]);
	const signature = decodeSegment(parts[2]);
	if (!payload || !signature || signature.length !== 64) return null;
	try {
		return { raw: JSON.parse(payload.toString("utf8")), payloadSegment: parts[1], signature };
	} catch {
		return null;
	}
}

/** Whether the decoded token was signed by `publicKey` (base64 SPKI DER, Ed25519). Never throws. */
export function verifyUsageSignature(decoded: DecodedUsageToken, publicKey: string): boolean {
	if (!isPublicKeyText(publicKey)) return false;
	try {
		const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
		if (key.asymmetricKeyType !== "ed25519") return false;
		return verify(null, Buffer.from(`${USAGE_REPORT_PREFIX}.${decoded.payloadSegment}`, "ascii"), key, decoded.signature);
	} catch {
		return false;
	}
}

/** Two public keys are the same key: compared without a timing signal. */
export const sameKey = (a: string, b: string) => constantTimeEqual(a, b);
