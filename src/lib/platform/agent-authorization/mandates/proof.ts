import { parseJws, publicJwk, signJws, signatureValid, type ParsedJws, type SigningKey } from "../signing";

// SHIELD: agent mandates — the proof of authority an agent shows a merchant.
//
// A compact JWS (RFC 7515) signed with EdDSA (Ed25519, RFC 8037) under the
// environment's attestation key, so any JOSE library verifies it with the
// public key published at /api/agent-mandates/keys?kid=<kid>, and
// /api/agent-mandates/verify answers for a merchant without one. It says which
// agent, under whose mandate, may pay how much to whom, until when, and which
// decision allowed it — never who the person is: they appear only by a
// one-way reference, stable per person, so a merchant can tell two of them
// apart without learning either name.

export const PROOF_TYPE = "shield360-mandate+jwt";
export const PROOF_HEADER = "Shield360-Mandate";

export type ProofClaims = {
	iss: string;
	/** The agent: "agent:<id>". */
	sub: string;
	/** The counterparty it may pay. */
	aud: string;
	/** The payment's id; a merchant accepts each once. */
	jti: string;
	iat: number;
	exp: number;
	agent: { id: string; name: string };
	principal: { ref: string; verified: true; kind: "organisation_member" };
	mandate: { id: string; currency: string; per_payment_minor: number; expires_at: string };
	payment: { amount_minor: number; currency: string; counterparty: string; reference: string };
	approval: { required: boolean; approver_ref: string | null };
	decision: { id: string; policy_version: string };
};

export function signProof(claims: ProofClaims, key: SigningKey): string {
	return signJws(PROOF_TYPE, claims, key);
}

export type ParsedProof = ParsedJws<ProofClaims>;

/** The token's parts, unverified; null when it is not a proof of this type. */
export function parseProof(token: string): ParsedProof | null {
	const parsed = parseJws<ProofClaims>(token, PROOF_TYPE);
	if (!parsed.ok) return null;
	const claims = parsed.jws.claims;
	if (typeof claims.jti !== "string" || typeof claims.exp !== "number" || typeof claims.aud !== "string") return null;
	return parsed.jws;
}

export type ProofCheck = { ok: true; claims: ProofClaims } | { ok: false; reason: "malformed" | "signature" | "expired" | "audience" };

/** Checks the signature with the key the token names, then its expiry and, when given, the counterparty it is for. */
export function checkProof(parsed: ParsedProof, publicKeyPem: string, now: Date, audience?: string | null): ProofCheck {
	const good = signatureValid(parsed, publicKeyPem);
	if (!good) return { ok: false, reason: "signature" };
	if (parsed.claims.exp * 1000 <= now.getTime()) return { ok: false, reason: "expired" };
	if (audience && audience.trim().toLowerCase() !== parsed.claims.aud) return { ok: false, reason: "audience" };
	return { ok: true, claims: parsed.claims };
}

export { publicJwk };
