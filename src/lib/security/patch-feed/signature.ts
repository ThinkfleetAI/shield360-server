import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { canonicalJson } from "./canonical";
import { PATCH_FEED_FORMAT, type PatchFeedDocument } from "./types";

// SHIELD: virtual patching — the feed's Ed25519 signature. The signed bytes
// are the format line, a newline and the body as canonical JSON (sorted
// keys, no spaces): scripts/patch-feed/sign.mjs builds the same bytes.
//
// SHIELD360_PATCH_FEED_PUBLIC_KEY holds the public key(s): one or more PEM
// blocks, or base64 (SPKI DER, or the raw 32-byte key), comma-separated, so
// a key can be rotated by publishing both for a while. Unset: the feed is
// off and the bundled catalog is used alone. Public keys only; the private
// key never reaches the server.

export const PATCH_FEED_PUBLIC_KEY_ENV = "SHIELD360_PATCH_FEED_PUBLIC_KEY";
type Env = Record<string, string | undefined>;

// The DER prefix of an Ed25519 SubjectPublicKeyInfo; the raw key follows.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** The bytes a feed body's signature covers. */
export function signedBytes(body: unknown): Buffer {
	return Buffer.from(`${PATCH_FEED_FORMAT}\n${canonicalJson(body)}`, "utf8");
}

function keyOf(text: string): KeyObject {
	const key = text.includes("BEGIN")
		? createPublicKey({ key: text, format: "pem" })
		: (() => {
				const der = Buffer.from(text, "base64");
				return createPublicKey({ key: der.length === 32 ? Buffer.concat([ED25519_SPKI_PREFIX, der]) : der, format: "der", type: "spki" });
			})();
	if (key.asymmetricKeyType !== "ed25519") throw new Error("not an Ed25519 key");
	return key;
}

/** The configured public keys; null when unset, "invalid" when set but unreadable. */
export function patchFeedPublicKeys(env: Env = process.env): KeyObject[] | "invalid" | null {
	const raw = env[PATCH_FEED_PUBLIC_KEY_ENV]?.trim();
	if (!raw) return null;
	const parts = raw.includes("BEGIN")
		? (raw.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g) ?? [])
		: raw
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
	if (!parts.length) return "invalid";
	try {
		return parts.map(keyOf);
	} catch {
		return "invalid";
	}
}

/** Whether a document's signature verifies under one of the keys. Never throws. */
export function verifyPatchFeedSignature(doc: Pick<PatchFeedDocument, "body" | "signature">, keys: KeyObject[]): boolean {
	if (typeof doc.signature !== "string" || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(doc.signature)) return false;
	const signature = Buffer.from(doc.signature, "base64");
	if (signature.length !== 64) return false;
	let bytes: Buffer;
	try {
		bytes = signedBytes(doc.body);
	} catch {
		return false;
	}
	return keys.some((key) => {
		try {
			return verify(null, bytes, key, signature);
		} catch {
			return false;
		}
	});
}
