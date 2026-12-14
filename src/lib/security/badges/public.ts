import prisma from "@/lib/prisma";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { passportIssuer } from "@/lib/platform/agent-authorization/passports/claims";
import { publicJwk, signingKeyById, signJws } from "@/lib/platform/agent-authorization/signing";
import {
	BADGE_STATEMENT_TYPE,
	STALE_AFTER_MS,
	STATEMENT_TTL_MS,
	isBadgeCheck,
	isPublicBadgeId,
	verifiesNow,
	type BadgeCheck,
	type CheckResult,
} from "./model";
import { publicBaseUrl } from "./base-url";
import { holdsSecurityModule } from "./plan";

export { publicBaseUrl };

// SHIELD: "Secured by Shield360" badge — what the public endpoints may say.
//
// Only this, and only while the badge verifies: the app's display name, the
// organisation's name when the owner opted in, the checks that passed, when
// they were last verified, and the sites the owner registered. Never the
// app's service name when a display name is set, the environment, the
// project, the evidence times, or anything about a badge that does not
// verify: a disabled, failing, stale, unknown or lapsed badge is one
// indistinguishable "unavailable".
//
// The signed statement is a compact JWS (EdDSA, typ shield360-badge+jwt)
// under the environment's attestation key — the key agent passports and
// mandates use — so the public key is published by its key id at
// /api/badges/keys?kid=. It expires within an hour, and never later than the
// evaluation it rests on goes stale, so a copied statement stops verifying.

export type PublicBadge =
	| { status: "unavailable" }
	| {
			status: "verified";
			publicId: string;
			app: string;
			organisation: string | null;
			checks: BadgeCheck[];
			verifiedAt: string;
			domains: string[];
			/** Internal: who signs, and which sites count as the right place. Not for responses. */
			tenantId: string;
	  };

export const UNAVAILABLE: PublicBadge = Object.freeze({ status: "unavailable" }) as PublicBadge;

export type PublicDeps = { moduleHeld: (organisationId: string) => Promise<boolean> };
const liveDeps: PublicDeps = { moduleHeld: holdsSecurityModule };

/** The badge as the public may see it now. */
export async function publicBadge(publicId: string, now: Date = new Date(), deps: PublicDeps = liveDeps): Promise<PublicBadge> {
	if (!isPublicBadgeId(publicId)) return UNAVAILABLE;
	const badge = await prisma.appBadge.findUnique({
		where: { publicId },
		select: {
			publicId: true,
			databaseConfigId: true,
			app: true,
			displayName: true,
			enabled: true,
			checks: true,
			allowedDomains: true,
			showOrganisation: true,
			status: true,
			results: true,
			evaluatedAt: true,
		},
	});
	if (!badge || !badge.enabled || badge.status !== "verified") return UNAVAILABLE;
	const config = await prisma.databaseConfig.findUnique({
		where: { id: badge.databaseConfigId },
		select: { project: { select: { organisation: { select: { id: true, name: true } } } } },
	});
	const organisation = config?.project?.organisation;
	if (!organisation) return UNAVAILABLE;
	const held = await deps.moduleHeld(organisation.id).catch(() => false);
	if (!verifiesNow(badge, held, now)) return UNAVAILABLE;
	const results = (Array.isArray(badge.results) ? badge.results : []) as CheckResult[];
	const passed = new Set(results.filter((r) => r && r.passed).map((r) => r.id));
	const checks = badge.checks.filter(isBadgeCheck);
	// The stored status says verified; the stored results must agree check by check.
	if (!checks.length || !checks.every((c) => passed.has(c))) return UNAVAILABLE;
	return {
		status: "verified",
		publicId: badge.publicId,
		app: badge.displayName || badge.app,
		organisation: badge.showOrganisation ? organisation.name : null,
		checks,
		verifiedAt: (badge.evaluatedAt as Date).toISOString(),
		domains: badge.allowedDomains,
		tenantId: badge.databaseConfigId,
	};
}

/** What a response may carry: the internal fields removed. */
export function publicView(badge: PublicBadge) {
	if (badge.status !== "verified") return { status: "unavailable" as const };
	const { tenantId: _tenantId, ...rest } = badge;
	return rest;
}

export type BadgeStatementClaims = {
	iss: string;
	sub: string;
	iat: number;
	exp: number;
	status: "verified";
	app: string;
	organisation?: string;
	checks: BadgeCheck[];
	verified_at: string;
	domains: string[];
	verify_url: string;
};

/** Claims for a verified badge, valid from `now` for an hour at most and never past its evaluation going stale. */
export function statementClaims(badge: Extract<PublicBadge, { status: "verified" }>, now: Date, issuer = passportIssuer()): BadgeStatementClaims {
	const iat = Math.floor(now.getTime() / 1000);
	const staleAt = Math.floor((Date.parse(badge.verifiedAt) + STALE_AFTER_MS) / 1000);
	const exp = Math.min(iat + Math.floor(STATEMENT_TTL_MS / 1000), staleAt);
	return {
		iss: issuer,
		sub: `badge:${badge.publicId}`,
		iat,
		exp: Math.max(exp, iat + 1),
		status: "verified",
		app: badge.app,
		...(badge.organisation ? { organisation: badge.organisation } : {}),
		checks: badge.checks,
		verified_at: badge.verifiedAt,
		domains: badge.domains,
		verify_url: `${publicBaseUrl()}/verify/badge/${badge.publicId}`,
	};
}

export type SignedStatement = { statement: string; kid: string; claims: BadgeStatementClaims };

/** The signed statement for a verified badge, under its environment's key. */
export async function signStatement(badge: Extract<PublicBadge, { status: "verified" }>, now: Date = new Date()): Promise<SignedStatement> {
	const key = await getAttestationKey(badge.tenantId);
	const claims = statementClaims(badge, now);
	return { statement: signJws(BADGE_STATEMENT_TYPE, claims, { keyId: key.keyId, privateKeyPem: key.privateKeyPem }), kid: key.keyId, claims };
}

/** The public key a statement names, as a JWK; null for an unknown id. */
export async function publishedBadgeKey(kid: string): Promise<Record<string, string> | null> {
	const key = await signingKeyById(kid);
	return key ? publicJwk(key.publicKeyPem, key.keyId) : null;
}
