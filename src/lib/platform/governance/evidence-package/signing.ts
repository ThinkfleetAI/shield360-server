import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { consoleLog } from "@/utils/log";

// SHIELD: evidence packages — Ed25519 signing of the manifest.
//
// The evidence signing key is its own key. It is not the licence signing key:
// that one signs licences, lives only offline, and must never be on a server.
//
//   SHIELD360_EVIDENCE_SIGNING_KEY     the private key, PKCS#8 PEM, or that PEM
//                                      base64-encoded onto one line
//   SHIELD360_EVIDENCE_SIGNING_KEY_ID  its key id ("2026-10"), written into
//                                      every manifest it signs
//   SHIELD360_EVIDENCE_PUBLIC_KEYS     optional: earlier keys' public halves,
//                                      JSON [{ "kid": "...", "publicKey":
//                                      "<SPKI PEM>" }], so packages they signed
//                                      still verify after a rotation
//
// With no key configured, packages are still produced, with their hashes,
// and say they are unsigned. A key that cannot be read is treated as none and
// logged by name, never by value.
//
// The public keys, with their ids, are published at /api/evidence/keys so an
// auditor can verify a package without trusting this server's verify page.

export const EVIDENCE_SIGNATURE_ALGORITHM = "Ed25519";
const KID = /^[A-Za-z0-9._-]{1,64}$/;

export type EvidenceSigner = { keyId: string; sign(data: Uint8Array): Buffer; publicKeyPem: string };
export type PublishedKey = { kid: string; algorithm: typeof EVIDENCE_SIGNATURE_ALGORITHM; publicKey: string; current: boolean };

type Env = Record<string, string | undefined>;

function pemOf(raw: string): string {
	const value = raw.trim();
	if (value.includes("-----BEGIN")) return value.replace(/\\n/g, "\n");
	try {
		const decoded = Buffer.from(value, "base64").toString("utf8");
		if (decoded.includes("-----BEGIN")) return decoded;
	} catch {
		// Not base64 either; the caller reports it.
	}
	return value;
}

const isEd25519 = (key: KeyObject) => key.asymmetricKeyType === "ed25519";

/** The configured signer, or null when there is none (or it cannot be read). */
export function evidenceSigner(env: Env = process.env): EvidenceSigner | null {
	const raw = env.SHIELD360_EVIDENCE_SIGNING_KEY;
	if (!raw || !raw.trim()) return null;
	const keyId = (env.SHIELD360_EVIDENCE_SIGNING_KEY_ID || "").trim();
	if (!KID.test(keyId)) {
		consoleLog("Evidence signing is off: SHIELD360_EVIDENCE_SIGNING_KEY_ID is missing or not a valid key id.");
		return null;
	}
	let privateKey: KeyObject;
	try {
		privateKey = createPrivateKey(pemOf(raw));
	} catch {
		consoleLog("Evidence signing is off: SHIELD360_EVIDENCE_SIGNING_KEY could not be read as a PKCS#8 PEM private key.");
		return null;
	}
	if (!isEd25519(privateKey)) {
		consoleLog("Evidence signing is off: SHIELD360_EVIDENCE_SIGNING_KEY is not an Ed25519 key.");
		return null;
	}
	const publicKeyPem = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();
	return { keyId, publicKeyPem, sign: (data) => sign(null, data, privateKey) };
}

function retiredKeys(env: Env): PublishedKey[] {
	const raw = env.SHIELD360_EVIDENCE_PUBLIC_KEYS;
	if (!raw || !raw.trim()) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		consoleLog("SHIELD360_EVIDENCE_PUBLIC_KEYS is not JSON; earlier evidence keys are not published.");
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const keys: PublishedKey[] = [];
	for (const item of parsed.slice(0, 20)) {
		const kid = typeof item?.kid === "string" ? item.kid.trim() : "";
		const pem = typeof item?.publicKey === "string" ? pemOf(item.publicKey) : "";
		if (!KID.test(kid) || !pem) continue;
		try {
			const key = createPublicKey(pem);
			if (!isEd25519(key)) continue;
			keys.push({ kid, algorithm: EVIDENCE_SIGNATURE_ALGORITHM, publicKey: key.export({ type: "spki", format: "pem" }).toString(), current: false });
		} catch {
			// One unreadable entry does not hide the others.
		}
	}
	return keys;
}

/** Every public key a package may have been signed with: the current one first, then earlier ones. */
export function publishedEvidenceKeys(env: Env = process.env): PublishedKey[] {
	const signer = evidenceSigner(env);
	const keys: PublishedKey[] = signer ? [{ kid: signer.keyId, algorithm: EVIDENCE_SIGNATURE_ALGORITHM, publicKey: signer.publicKeyPem, current: true }] : [];
	for (const key of retiredKeys(env)) if (!keys.some((k) => k.kid === key.kid)) keys.push(key);
	return keys;
}

export type SignatureCheck = "valid" | "invalid" | "unsigned" | "unknown_key" | "missing";

/**
 * Checks an Ed25519 signature over the manifest's exact bytes with the
 * published key the manifest names. `signature` is the 64 raw bytes.
 */
export function checkManifestSignature(
	manifestBytes: Uint8Array,
	keyId: string | null,
	signature: Uint8Array | null,
	keys: PublishedKey[]
): SignatureCheck {
	if (!keyId) return "unsigned";
	if (!signature) return "missing";
	const key = keys.find((k) => k.kid === keyId);
	if (!key) return "unknown_key";
	if (signature.length !== 64) return "invalid";
	try {
		return verify(null, manifestBytes, createPublicKey(key.publicKey), signature) ? "valid" : "invalid";
	} catch {
		return "invalid";
	}
}
