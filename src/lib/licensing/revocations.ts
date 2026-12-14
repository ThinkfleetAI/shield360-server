import { createPublicKey, sign, verify as verifySignature, type KeyObject } from "node:crypto";
import { LICENSE_PUBLIC_KEYS, REVOKED_LICENSE_IDS } from "@/lib/licensing/keys";

// SHIELD: licensing — the signed licence revocation list.
//
//   S360R1.<base64url(payload JSON)>.<base64url(Ed25519 signature)>
//
//   payload: { v: 1, kid, issuedAt, sequence, revoked: [licenceId, …] }
//
// Signed by the hosted SaaS with the licence signing key (the same kid as the
// licences), over "S360R1." + the payload segment exactly as it appears. It
// holds licence ids only: nothing about the customers they belong to.
//
// A self-hosted install refuses every licence id the newest valid list it has
// names, on top of REVOKED_LICENSE_IDS built into the release. "Newest" is
// the highest `sequence` (the SaaS uses the signing time in milliseconds,
// always increasing), so an older list never replaces a newer one: replaying
// an old file cannot bring a revoked licence back. A list whose signature does
// not verify, or that names a kid this release does not know, is ignored.

export const REVOCATION_PREFIX = "S360R1";
/** 20,000 licence ids of 128 characters fit with room to spare. */
export const MAX_REVOCATION_LIST_LENGTH = 4 * 1024 * 1024;
export const MAX_REVOKED_IDS = 20_000;
/** What a licence id may look like (issue.ts writes lic_ + hex). */
export const REVOKED_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

const B64URL = /^[A-Za-z0-9_-]+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export type RevocationPayload = { v: 1; kid: string; issuedAt: string; sequence: number; revoked: string[] };

export type RevocationRejection = "malformed" | "unsupported_version" | "unknown_key" | "bad_signature";

export type RevocationVerification = { ok: true; list: RevocationPayload } | { ok: false; reason: RevocationRejection };

function decodeSegment(segment: string): Buffer | null {
	if (!segment || !B64URL.test(segment)) return null;
	const bytes = Buffer.from(segment, "base64url");
	if (bytes.length === 0 || bytes.toString("base64url") !== segment) return null;
	return bytes;
}

/** The payload's fields, checked. Null when anything is missing or malformed. */
export function parseRevocationPayload(raw: unknown): RevocationPayload | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const p = raw as Record<string, unknown>;
	if (p.v !== 1) return null;
	if (typeof p.kid !== "string" || !p.kid.trim() || p.kid.length > 64) return null;
	if (typeof p.issuedAt !== "string" || !ISO_DATE.test(p.issuedAt) || !Number.isFinite(Date.parse(p.issuedAt))) return null;
	if (typeof p.sequence !== "number" || !Number.isSafeInteger(p.sequence) || p.sequence < 1) return null;
	if (!Array.isArray(p.revoked) || p.revoked.length > MAX_REVOKED_IDS) return null;
	if (!p.revoked.every((id) => typeof id === "string" && REVOKED_ID.test(id))) return null;
	if (Object.keys(p).some((key) => !["v", "kid", "issuedAt", "sequence", "revoked"].includes(key))) return null;
	return { v: 1, kid: p.kid, issuedAt: p.issuedAt, sequence: p.sequence, revoked: Array.from(new Set(p.revoked as string[])) };
}

/**
 * Verifies a revocation list. Never throws: every failure is a reason. Only
 * the version and kid are read before the signature is checked.
 */
export function verifyRevocationList(
	token: unknown,
	options: { keys?: Readonly<Record<string, string>> } = {}
): RevocationVerification {
	const keys = options.keys ?? LICENSE_PUBLIC_KEYS;
	if (typeof token !== "string") return { ok: false, reason: "malformed" };
	const text = token.trim();
	if (!text || text.length > MAX_REVOCATION_LIST_LENGTH) return { ok: false, reason: "malformed" };
	const parts = text.split(".");
	if (parts.length !== 3 || parts[0] !== REVOCATION_PREFIX) return { ok: false, reason: "malformed" };
	const [, payloadSegment, signatureSegment] = parts;
	const payloadBytes = decodeSegment(payloadSegment);
	const signature = decodeSegment(signatureSegment);
	if (!payloadBytes || !signature || signature.length !== 64) return { ok: false, reason: "malformed" };

	let raw: unknown;
	try {
		raw = JSON.parse(payloadBytes.toString("utf8"));
	} catch {
		return { ok: false, reason: "malformed" };
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "malformed" };
	const record = raw as Record<string, unknown>;
	if (record.v !== 1) return { ok: false, reason: "unsupported_version" };
	const kid = record.kid;
	if (typeof kid !== "string" || !Object.prototype.hasOwnProperty.call(keys, kid)) return { ok: false, reason: "unknown_key" };

	let signed = false;
	try {
		const publicKey = createPublicKey({ key: Buffer.from(keys[kid], "base64"), format: "der", type: "spki" });
		if (publicKey.asymmetricKeyType !== "ed25519") return { ok: false, reason: "unknown_key" };
		signed = verifySignature(null, Buffer.from(`${REVOCATION_PREFIX}.${payloadSegment}`, "ascii"), publicKey, signature);
	} catch {
		signed = false;
	}
	if (!signed) return { ok: false, reason: "bad_signature" };
	const list = parseRevocationPayload(raw);
	return list ? { ok: true, list } : { ok: false, reason: "malformed" };
}

/** The payload the SaaS signs: ids sorted, so the same set always reads the same. */
export function buildRevocationPayload(kid: string, revoked: Iterable<string>, now: Date, previousSequence = 0): RevocationPayload {
	const ids = Array.from(new Set(revoked)).filter((id) => REVOKED_ID.test(id)).sort();
	// Strictly increasing, even if the clock steps back or two lists are signed in one millisecond.
	const sequence = Math.max(now.getTime(), previousSequence + 1);
	return { v: 1, kid, issuedAt: now.toISOString(), sequence, revoked: ids };
}

/** S360R1.<payload>.<signature>, signed over "S360R1." + the payload segment. */
export function signRevocationList(payload: RevocationPayload, key: KeyObject): string {
	const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const signature = sign(null, Buffer.from(`${REVOCATION_PREFIX}.${segment}`, "ascii"), key).toString("base64url");
	return `${REVOCATION_PREFIX}.${segment}.${signature}`;
}

/** The newest of several verified lists (highest sequence), or null. */
export function newestList<T extends { list: RevocationPayload }>(candidates: Array<T | null | undefined>): T | null {
	let newest: T | null = null;
	for (const candidate of candidates) {
		if (candidate && (!newest || candidate.list.sequence > newest.list.sequence)) newest = candidate;
	}
	return newest;
}

/** The ids this install refuses: the release's built-in list and the newest valid list. */
export function mergeRevoked(list: RevocationPayload | null, builtIn: ReadonlySet<string> = REVOKED_LICENSE_IDS): ReadonlySet<string> {
	if (!list || list.revoked.length === 0) return builtIn;
	const merged = new Set<string>(list.revoked);
	builtIn.forEach((id) => merged.add(id));
	return merged;
}
