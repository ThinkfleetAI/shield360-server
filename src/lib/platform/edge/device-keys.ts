import { createHmac, createPublicKey, verify, type KeyObject } from "crypto";

// SHIELD: trusted device keys — reading and checking a device's P-256 public
// key on the server (cli/internal/edge/devices.go is the verifier at Edge).
//
// A device sends its public key as SubjectPublicKeyInfo DER in base64 (what
// WebCrypto's "spki" export, Android and the Shield360 SDKs give), as a JWK,
// or as the 65-byte uncompressed point. Node's key import checks that the
// point is on the curve. It is stored the one way Edge reads it: base64url of
// the uncompressed point (87 characters).

const B64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
const MAX_KEY_TEXT = 1024;

function fromPoint(raw: Buffer): KeyObject {
	return createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
}

/** Whether a JWK-shaped value carries a private part (never accepted, never stored). */
export function isPrivateJwk(input: unknown): boolean {
	return Boolean(input && typeof input === "object" && !Array.isArray(input) && "d" in (input as Record<string, unknown>));
}

/**
 * A P-256 public key as Edge reads it (base64url of the uncompressed point),
 * or null when the input is not a valid P-256 public key.
 */
export function normalizeDevicePublicKey(input: unknown): string | null {
	let key: KeyObject;
	try {
		if (typeof input === "string") {
			const text = input.trim();
			if (!text || text.length > MAX_KEY_TEXT || !B64.test(text)) return null;
			const raw = Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
			key = raw.length === 65 && raw[0] === 4 ? fromPoint(raw) : createPublicKey({ key: raw, format: "der", type: "spki" });
		} else if (input && typeof input === "object" && !Array.isArray(input)) {
			const jwk = input as Record<string, unknown>;
			if (isPrivateJwk(jwk) || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") return null;
			if (jwk.x.length > 64 || jwk.y.length > 64) return null;
			key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" });
		} else {
			return null;
		}
	} catch {
		return null;
	}
	if (key.type !== "public" || key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
	const jwk = key.export({ format: "jwk" });
	const x = Buffer.from(String(jwk.x ?? ""), "base64url");
	const y = Buffer.from(String(jwk.y ?? ""), "base64url");
	if (x.length !== 32 || y.length !== 32) return null;
	return Buffer.concat([Buffer.from([4]), x, y]).toString("base64url");
}

/**
 * Whether `sig` (base64url; raw r||s or DER) is the device's ECDSA P-256 /
 * SHA-256 signature over `message`. `publicKey` is a normalized key.
 */
export function verifyDeviceSignature(publicKey: string, message: string, sig: unknown): boolean {
	if (typeof sig !== "string" || sig.length < 16 || sig.length > 200 || !B64.test(sig)) return false;
	try {
		const raw = Buffer.from(publicKey, "base64url");
		if (raw.length !== 65 || raw[0] !== 4) return false;
		const signature = Buffer.from(sig.replace(/-/g, "+").replace(/_/g, "/"), "base64");
		const dsaEncoding = signature.length === 64 ? "ieee-p1363" : "der";
		return verify("sha256", Buffer.from(message, "utf8"), { key: fromPoint(raw), dsaEncoding }, signature);
	} catch {
		return false;
	}
}

/** The message a device signs for a request (Edge's wire format). */
export const deviceSigningMessage = (ts: number | string, method: string, path: string) => `${ts}\n${method.toUpperCase()}\n${path}`;

const secret = () => process.env.SHIELD360_VAULT_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET || process.env.CRON_JOB_SECRET || "shield360-devices";

/** A keyed hash of a pseudonymous user id, for audit records: never the id itself. */
export function userRefDigest(userRef: string): string {
	return createHmac("sha256", secret()).update(`user-ref\u0000${userRef}`).digest("hex").slice(0, 24);
}

/** A keyed hash of a pairing code within one environment: a 6-digit code cannot be read back from it. */
export function pairingCodeHash(databaseConfigId: string, code: string): string {
	return createHmac("sha256", secret()).update(`pairing\u0000${databaseConfigId}\u0000${code}`).digest("hex");
}
