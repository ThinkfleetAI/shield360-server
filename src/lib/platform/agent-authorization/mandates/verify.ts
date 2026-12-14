import prisma from "@/lib/prisma";
import { signingKeyById } from "../signing";
import { checkProof, parseProof, publicJwk, type ProofClaims } from "./proof";

// SHIELD: agent mandates — what a merchant asks, without an account.
//
//   keys    the public key a proof names (by its key id), as PEM and JWK
//   verify  the signature, the expiry and the counterparty, and then whether
//           the payment is still authorized and its mandate not revoked —
//           what an offline check cannot see
//
// Both answer from the key id alone; nothing lists an environment's keys or
// payments, and a proof's holder learns only the state of its own payment.

/** The public key with this id, current or rotated out, and the environment it belongs to. */
export const proofKey = signingKeyById;

export async function publishedProofKey(kid: string): Promise<{ kid: string; algorithm: "EdDSA"; publicKey: string; jwk: Record<string, string> } | null> {
	const key = await proofKey(kid);
	return key ? { kid: key.keyId, algorithm: "EdDSA", publicKey: key.publicKeyPem, jwk: publicJwk(key.publicKeyPem, key.keyId) } : null;
}

export type VerifyResult =
	| { valid: true; claims: ProofClaims; payment: { status: string }; mandate: { status: "active" | "revoked" | "expired" } }
	| { valid: false; reason: "malformed" | "unknown_key" | "signature" | "expired" | "audience" | "payment_not_authorized" | "mandate_revoked"; claims?: ProofClaims };

export async function verifyProof(token: string, counterparty: string | null, now = new Date()): Promise<VerifyResult> {
	const parsed = parseProof(token);
	if (!parsed) return { valid: false, reason: "malformed" };
	const key = await proofKey(parsed.kid);
	if (!key) return { valid: false, reason: "unknown_key" };
	const checked = checkProof(parsed, key.publicKeyPem, now, counterparty);
	if (!checked.ok) return { valid: false, reason: checked.reason, ...(checked.reason === "signature" ? {} : { claims: parsed.claims }) };
	// The live state, in the environment the key belongs to: never another's.
	const payment = await prisma.agentMandatePayment.findFirst({
		where: { id: checked.claims.jti, databaseConfigId: key.databaseConfigId },
		select: { status: true, mandate: { select: { revokedAt: true, expiresAt: true } } },
	});
	if (!payment || payment.status !== "authorized") return { valid: false, reason: "payment_not_authorized", claims: checked.claims };
	if (payment.mandate.revokedAt) return { valid: false, reason: "mandate_revoked", claims: checked.claims };
	const mandate = payment.mandate.expiresAt.getTime() <= now.getTime() ? "expired" : "active";
	return { valid: true, claims: checked.claims, payment: { status: payment.status }, mandate: { status: mandate } };
}
