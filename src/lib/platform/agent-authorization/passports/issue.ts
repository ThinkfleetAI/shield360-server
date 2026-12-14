import { randomUUID } from "crypto";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { consoleLog } from "@/utils/log";
import { decide } from "../decide";
import { delegatorOf, type AgentRef, type CallContext } from "../enforce";
import { recordDecision, writeDecision } from "../log";
import { loadAgentState } from "../state";
import { delegatorRef } from "../delegation";
import type { AuthzRequest, Decision, Delegator, DestinationTarget } from "../types";
import { standingConsent, standingMandate } from "./standing";
import { actionOfScopes, emailDomain, PASSPORT_LIMITS, pairwiseId, pairwiseSecret, parseAudience, parseScopes, passportIssuer, signPassport, type Assurance, type Audience, type PassportClaims } from "./claims";

// SHIELD: agent passports — the issuer (POST /api/agent-passports).
//
// An enrolled agent asks, with its own token, for a passport to show one
// receiver. The ask is decided like any other agent action, as a request to
// reach the receiver's host (a destination): the kill switch, the run
// context, the on-behalf-of intersection and the agent's destination list
// all apply, and the decision is logged under the "Agent passports"
// enforcement point. An allowed ask is written down (the decision and the
// passport's id, receiver and expiry, in one transaction) before the passport
// is signed, so every passport a receiver sees has its decision in the log
// and can be checked online; one that cannot be written is not issued.

export type PassportRequestInput = {
	audience: Audience;
	scopes: string[];
	/** The Shield360 user the agent acts for, as the agent names them. */
	onBehalfOf: string | null;
};

const PERSON = /^[A-Za-z0-9_-]{1,64}$/;
/** Bounds on the free text a passport carries, so it stays small. */
const LIMIT = { name: 100, purpose: 300, environment: 64 } as const;

export class PassportError extends Error {
	constructor(
		message: string,
		public code: string,
		public status: number
	) {
		super(message);
		this.name = "PassportError";
	}
}

/** The agent's ask, checked; [error, null] when it is not one it can make. */
export function parsePassportRequest(body: unknown): [string, null] | [null, PassportRequestInput] {
	const m = getMessage();
	const b = (body && typeof body === "object" && !Array.isArray(body) ? body : null) as Record<string, unknown> | null;
	if (!b) return [m.MALFORMED_INPUTS, null];
	const audience = parseAudience(b.audience);
	if (!audience) return [m.AGENT_PASSPORT_AUDIENCE_INVALID, null];
	const scopes = parseScopes(b.scopes);
	if (!scopes) return [m.AGENT_PASSPORT_SCOPES_INVALID, null];
	const raw = b.onBehalfOf;
	if (raw !== undefined && raw !== null && (typeof raw !== "string" || !PERSON.test(raw))) return [m.AGENT_PASSPORT_ON_BEHALF_OF_INVALID, null];
	return [null, { audience, scopes, onBehalfOf: typeof raw === "string" ? raw : null }];
}

export type PassportAnswer = Decision & {
	decisionId: string | null;
	passport?: string;
	passportId?: string;
	expiresAt?: string;
};

const revoked = (): Decision => ({ outcome: "deny", reason: "agent_revoked", dimension: "status", message: getMessage().AGENT_AUTHZ_REASONS.agent_revoked, policyVersion: "none" });

/** Who runs the agent: the environment's organisation, and its verified email domain when it has one. */
async function operatorOf(tenantId: string): Promise<PassportClaims["operator"] | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId;
	if (!organisationId) return null;
	const [organisation, domain] = await Promise.all([
		prisma.organisation.findUnique({ where: { id: organisationId }, select: { id: true, name: true } }),
		// A domain the organisation proved it holds (a DNS TXT record), the first proved.
		prisma.organisationSsoDomain.findFirst({ where: { organisationId, verifiedAt: { not: null } }, orderBy: { verifiedAt: "asc" }, select: { domain: true } }),
	]);
	if (!organisation) return null;
	return { id: organisation.id, name: organisation.name, domain: domain?.domain ? domain.domain.toLowerCase() : null };
}

type Person = {
	/** What the pairwise id is computed from: the user id, or the one-way reference of a person not known. */
	subject: string;
	userId: string | null;
	domain: string | null;
	assurance: Assurance;
	via?: "mandate" | "oauth_consent";
	mandate?: { id: string; expiresAt: Date };
};

/**
 * The person the agent acts for, and how strongly Shield360 stands behind
 * that: a live standing grant they gave this agent while signed in
 * (delegated), a member named by the token holder (named), or someone who is
 * not a member (unverified).
 */
async function personOf(agent: AgentRef, delegator: Delegator, now: Date): Promise<Person> {
	if (!delegator.userId) {
		const label = delegator.label.trim();
		return { subject: delegatorRef(label), userId: null, domain: label.includes("@") ? emailDomain(label) : null, assurance: "unverified" };
	}
	const userId = delegator.userId;
	const [user, mandate] = await Promise.all([
		prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
		standingMandate(agent.tenantId, agent.id, userId, now),
	]);
	const base = { subject: userId, userId, domain: emailDomain(user?.email) };
	if (mandate) return { ...base, assurance: "delegated", via: "mandate", mandate };
	if (await standingConsent(agent.tenantId, agent.id, userId, now)) return { ...base, assurance: "delegated", via: "oauth_consent" };
	return { ...base, assurance: "named" };
}

export async function issuePassport(agent: AgentRef, input: PassportRequestInput, context: CallContext = {}, now = new Date()): Promise<PassportAnswer> {
	const environment = (context.environment || "").trim();
	const target: DestinationTarget = { kind: "destination", host: input.audience.host, action: actionOfScopes(input.scopes) };
	const [state, delegator] = await Promise.all([
		loadAgentState(agent.tenantId, agent.id, now),
		delegatorOf(agent.tenantId, { onBehalfOf: input.onBehalfOf ?? context.onBehalfOf ?? null }),
	]);
	const request: AuthzRequest = { target, environment, delegator };
	const decision = state ? decide(state, request, now) : revoked();
	if (decision.outcome !== "allow" || !state) {
		return { ...decision, decisionId: await recordDecision(agent, "agent_passports", request, decision, now) };
	}

	// Before anything is written: the signing key, the operator, the person and the agent's own facts.
	const [key, operator, person, owner] = await Promise.all([
		getAttestationKey(agent.tenantId),
		operatorOf(agent.tenantId),
		delegator ? personOf(agent, delegator, now) : Promise.resolve(null),
		state.profile?.ownerUserId ? prisma.user.findUnique({ where: { id: state.profile.ownerUserId }, select: { email: true } }) : Promise.resolve(null),
	]);
	if (!operator) throw new PassportError(getMessage().AGENT_PASSPORT_UNAVAILABLE, "issuer_unavailable", 503);
	let act: PassportClaims["act"];
	if (person) {
		let secret: Buffer;
		try {
			secret = pairwiseSecret();
		} catch (error) {
			consoleLog(`Agent passports: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
			throw new PassportError(getMessage().AGENT_PASSPORT_UNAVAILABLE, "issuer_unavailable", 503);
		}
		act = {
			sub: pairwiseId(secret, person.subject, input.audience.aud),
			domain: person.domain,
			assurance: person.assurance,
			...(person.via ? { via: person.via } : {}),
			...(person.mandate ? { mandate: { id: person.mandate.id, expiresAt: person.mandate.expiresAt.toISOString() } } : {}),
		};
	}

	const jti = randomUUID();
	const iat = Math.floor(now.getTime() / 1000);
	const exp = iat + PASSPORT_LIMITS.lifetimeSeconds;
	let decisionId: string;
	try {
		decisionId = await prisma.$transaction(async (tx) => {
			const id = await writeDecision(tx, agent, "agent_passports", request, decision, now);
			await tx.agentPassport.create({
				data: {
					id: jti,
					databaseConfigId: agent.tenantId,
					agentId: agent.id,
					audience: input.audience.aud,
					decisionId: id,
					assurance: act?.assurance ?? null,
					onBehalfOfUserId: person?.userId ?? null,
					mandateId: person?.mandate?.id ?? null,
					expiresAt: new Date(exp * 1000),
				},
			});
			return id;
		});
	} catch (error) {
		consoleLog(`Agent passports: a passport could not be recorded: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		throw new PassportError(getMessage().AGENT_PASSPORT_UNAVAILABLE, "passport_unrecorded", 503);
	}

	const profile = state.profile;
	const purpose = profile?.purpose?.trim().slice(0, LIMIT.purpose);
	const passportAgent: PassportClaims["agent"] = {
		id: agent.id,
		name: state.agent.name.slice(0, LIMIT.name),
		...(purpose ? { purpose } : {}),
		status: profile ? "enrolled" : "not_enrolled",
		environment: environment ? environment.slice(0, LIMIT.environment) : null,
		risk: profile?.riskTier ?? null,
		owner: profile ? { domain: emailDomain(owner?.email) } : null,
		reviewedAt: profile?.lastReviewedAt ?? null,
		enrolledAt: profile?.createdAt ?? null,
	};
	const claims: PassportClaims = {
		iss: passportIssuer(),
		sub: `agent:${agent.id}`,
		aud: input.audience.aud,
		iat,
		exp,
		jti,
		agent: passportAgent,
		operator,
		...(act ? { act } : {}),
		...(input.scopes.length ? { scope: input.scopes.join(" ") } : {}),
		decision: { id: decisionId, policyVersion: decision.policyVersion },
	};
	return { ...decision, decisionId, passport: signPassport(claims, key), passportId: jti, expiresAt: new Date(exp * 1000).toISOString() };
}
