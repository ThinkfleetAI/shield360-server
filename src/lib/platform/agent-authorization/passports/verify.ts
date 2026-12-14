import prisma from "@/lib/prisma";
import { publicJwk, signingKeyById } from "../signing";
import { checkPassport, passportIssuer, type Assurance, type PassportReason } from "./claims";
import { standingConsent } from "./standing";

// SHIELD: agent passports — what a receiver asks without an account.
//
//   keys    the public key a passport names (by its key id), as a JWK
//   verify  the offline checks (claims.ts), then what only the issuer can
//           see: that the passport was issued here, to the agent it names,
//           for this receiver, and that the agent's token has not been
//           revoked nor its kill switch pulled since
//
// Both answer from the key id or the passport alone; nothing lists an
// environment's keys, agents or passports. Verifying changes nothing, so
// asking twice about one passport gives the same answer: a receiver keeps
// its own replay check.

export async function publishedPassportKey(kid: string): Promise<Record<string, string> | null> {
	const key = await signingKeyById(kid);
	return key ? publicJwk(key.publicKeyPem, key.keyId) : null;
}

/** Why a valid passport's person is now stood behind less strongly than when it was issued. */
export type AssuranceDowngrade = "mandate_revoked" | "consent_revoked" | "delegator_removed";

/**
 * Valid, with the act claim's assurance as it stands now: the same as issued,
 * or weaker (and why) when the grant or membership behind it is gone. A
 * passport without act has no assurance.
 */
export type PassportVerdict = { valid: true; assurance?: Assurance; reason?: AssuranceDowngrade } | { valid: false; reason: PassportReason };

export async function verifyPassportOnline(token: string, audience: string, now = new Date()): Promise<PassportVerdict> {
	let keyEnvironment: string | null = null;
	const checked = await checkPassport(token, {
		issuers: [passportIssuer()],
		audience,
		now,
		keyFor: async (kid) => {
			const key = await signingKeyById(kid);
			keyEnvironment = key?.databaseConfigId ?? null;
			return key?.publicKeyPem ?? null;
		},
	});
	if (!checked.valid) return { valid: false, reason: checked.reason };
	const claims = checked.claims;
	const environment = keyEnvironment as string | null;
	if (!environment) return { valid: false, reason: "unknown_key" };
	// Issued here, in the environment whose key signed it, to the agent and receiver it names.
	const issued = await prisma.agentPassport.findFirst({
		where: { id: claims.jti, databaseConfigId: environment },
		select: { agentId: true, audience: true, assurance: true, onBehalfOfUserId: true, mandateId: true },
	});
	if (!issued || `agent:${issued.agentId}` !== claims.sub || issued.audience !== claims.aud) return { valid: false, reason: "unknown_passport" };
	const [identity, profile] = await Promise.all([
		prisma.agentIdentity.findFirst({ where: { id: issued.agentId, databaseConfigId: environment }, select: { revokedAt: true } }),
		prisma.agentAuthorizationProfile.findFirst({ where: { agentId: issued.agentId, databaseConfigId: environment }, select: { killedAt: true } }),
	]);
	if (!identity || identity.revokedAt || profile?.killedAt) return { valid: false, reason: "revoked" };
	const assurance = issued.assurance as Assurance | null;
	if (!assurance) return { valid: true };
	if (assurance === "unverified" || !issued.onBehalfOfUserId) return { valid: true, assurance };
	return { valid: true, ...(await currentAssurance(environment, issued.agentId, issued.onBehalfOfUserId, assurance, issued.mandateId, now)) };
}

/** The member a passport was issued for, as Shield360 stands behind them now: never stronger than at issue. */
async function currentAssurance(
	tenantId: string,
	agentId: string,
	userId: string,
	issued: Assurance,
	mandateId: string | null,
	now: Date
): Promise<{ assurance: Assurance; reason?: AssuranceDowngrade }> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId;
	const member = organisationId ? await prisma.organisationUser.findUnique({ where: { organisationId_userId: { organisationId, userId } }, select: { userId: true } }) : null;
	if (!member) return { assurance: "unverified", reason: "delegator_removed" };
	if (issued !== "delegated") return { assurance: issued };
	if (mandateId) {
		const live = await prisma.agentMandate.findFirst({ where: { id: mandateId, databaseConfigId: tenantId, agentId, revokedAt: null, expiresAt: { gt: now } }, select: { id: true } });
		return live ? { assurance: "delegated" } : { assurance: "named", reason: "mandate_revoked" };
	}
	// An OAuth consent: refresh tokens rotate, so any live one of this person's for this agent counts.
	if (await standingConsent(tenantId, agentId, userId, now)) return { assurance: "delegated" };
	return { assurance: "named", reason: "consent_revoked" };
}

/** How long past its expiry a passport's record is kept: well beyond any verifier's clock skew. */
const KEEP_AFTER_EXPIRY_MS = 3_600_000;

/** Deletes the records of passports that expired over an hour ago, in every environment. Run by the daily job. */
export async function pruneIssuedPassports(now = new Date()): Promise<number> {
	const { count } = await prisma.agentPassport.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - KEEP_AFTER_EXPIRY_MS) } } });
	return count;
}
