import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { appUrl } from "@/lib/mail/invitations";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { consoleLog } from "@/utils/log";
import { decide } from "../decide";
import { delegatorRef, resolveDelegator } from "../delegation";
import type { AgentRef, CallContext, EnforcedDecision } from "../enforce";
import { lockAgent } from "../lock";
import { recordDecision, writeDecision } from "../log";
import { loadAgentState } from "../state";
import type { AgentState, AuthzRequest, Decision, Delegator, ExtensionTarget } from "../types";
import { signProof, type ProofClaims } from "./proof";
import { MANDATE_LIMITS, PAYMENT_ACTION, PAYMENT_RESOURCE, ensurePaymentResourceType, evaluatePayment, isCurrency, isMinorAmount, normaliseCounterparty, type PaymentAsk } from "./rules";
import { MandateError, liveMandates } from "./store";

// SHIELD: agent mandates — the enforcement point (POST /api/agent-mandates/authorize).
//
// An agent about to pay asks here first, with its own token. The person it
// pays for is the grantor of the mandate that allows the payment — never a
// name the agent sends — so the on-behalf-of check is against a signed-in
// member's own permission. Like a model call's spend (enforce.ts), the
// mandate's remaining amount is read, the decision made, the decision logged
// and the payment counted under the agent's lock in one transaction: two
// payments at once cannot both fit where only one does, and an allowed
// payment that cannot be counted is denied, never made off the books.
//
// Allowed: a proof of authority (proof.ts) the agent hands the merchant.
// Over the approval threshold: a payment waiting for a person's yes; once
// approved, the agent asks again naming it (paymentId) and gets the proof.

export type PaymentRequestInput = {
	amountMinor: number;
	currency: string;
	counterparty: string;
	reference: string;
	mandateId: string | null;
	paymentId: string | null;
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const REFERENCE = /^[\x20-\x7e]*$/;

/** The agent's request, checked; [error, null] when it is not a payment it can ask for. */
export function parsePaymentRequest(body: unknown): [string, null] | [null, PaymentRequestInput] {
	const m = getMessage();
	const b = (body && typeof body === "object" && !Array.isArray(body) ? body : null) as Record<string, unknown> | null;
	if (!b) return [m.MALFORMED_INPUTS, null];
	const amountMinor = b.amountMinor;
	const currency = typeof b.currency === "string" ? b.currency.trim().toUpperCase() : "";
	const counterparty = typeof b.counterparty === "string" ? normaliseCounterparty(b.counterparty) : null;
	const reference = typeof b.reference === "string" ? b.reference.trim() : "";
	const id = (v: unknown) => (v === undefined || v === null || v === "" ? null : typeof v === "string" && ID.test(v) ? v : undefined);
	const mandateId = id(b.mandateId);
	const paymentId = id(b.paymentId);
	if (!isMinorAmount(amountMinor) || !isCurrency(currency) || !counterparty) return [m.AGENT_MANDATE_PAY_INVALID, null];
	if (reference.length > MANDATE_LIMITS.reference || !REFERENCE.test(reference) || mandateId === undefined || paymentId === undefined) return [m.AGENT_MANDATE_PAY_INVALID, null];
	return [null, { amountMinor, currency, counterparty, reference, mandateId, paymentId }];
}

export type PaymentAnswer = EnforcedDecision & {
	paymentId: string | null;
	mandateId: string | null;
	/** The proof of authority, when allowed. */
	proof?: string;
	proofExpiresAt?: string;
};

function paymentTarget(input: PaymentRequestInput, ask: PaymentAsk): ExtensionTarget {
	return {
		kind: "extension",
		resource: { type: PAYMENT_RESOURCE, id: input.counterparty },
		action: PAYMENT_ACTION,
		attributes: { amountMinor: input.amountMinor, currency: input.currency, ...(ask.mandateId ? { mandateId: ask.mandateId } : {}), ...(ask.approved ? { approved: true } : {}) },
	};
}

const revoked = (): Decision => ({ outcome: "deny", reason: "agent_revoked", dimension: "status", message: getMessage().AGENT_AUTHZ_REASONS.agent_revoked, policyVersion: "none" });

type Settled = {
	decision: Decision;
	decisionId: string;
	paymentId: string | null;
	mandateId: string | null;
	approverUserId: string | null;
	grantorUserId: string | null;
	approvalRequired: boolean;
};

export async function authorizePayment(agent: AgentRef, input: PaymentRequestInput, context: CallContext = {}, now = new Date()): Promise<PaymentAnswer> {
	const m = getMessage();
	ensurePaymentResourceType();
	const environment = (context.environment || "").trim();
	const state = await loadAgentState(agent.tenantId, agent.id, now);
	if (!state) {
		const request: AuthzRequest = { target: paymentTarget(input, {} as PaymentAsk), environment, delegator: null };
		const decision = revoked();
		return { ...decision, decisionId: await recordDecision(agent, "payments", request, decision, now), paymentId: null, mandateId: null };
	}

	// Redeeming a person's yes: that exact payment, by this agent, recently approved.
	let approved: { id: string; mandateId: string; approverUserId: string | null } | null = null;
	if (input.paymentId) {
		const row = await prisma.agentMandatePayment.findFirst({
			where: { id: input.paymentId, databaseConfigId: agent.tenantId, agentId: agent.id, status: "approved" },
			select: { id: true, mandateId: true, amountMinor: true, currency: true, counterparty: true, decidedAt: true, approverUserId: true },
		});
		const fresh = row?.decidedAt && now.getTime() - row.decidedAt.getTime() <= MANDATE_LIMITS.approvalHours * 3_600_000;
		if (!row || !fresh || row.amountMinor !== input.amountMinor || row.currency !== input.currency || row.counterparty !== input.counterparty) {
			throw new MandateError(m.AGENT_MANDATE_APPROVAL_NOT_FOUND, 409);
		}
		approved = { id: row.id, mandateId: row.mandateId, approverUserId: row.approverUserId };
	}
	const ask: PaymentAsk = {
		amountMinor: input.amountMinor,
		currency: input.currency,
		counterparty: input.counterparty,
		mandateId: approved?.mandateId ?? input.mandateId,
		approved: !!approved,
	};

	// Before the lock: the signing key and the people whose mandates these are.
	const key = await getAttestationKey(agent.tenantId);
	const grantors = new Map<string, Delegator | null>();
	const grantorOf = async (userId: string) => {
		if (!grantors.has(userId)) {
			const d = await resolveDelegator(agent.tenantId, userId);
			grantors.set(userId, d ? { ...d, verified: !!d.userId } : null);
		}
		return grantors.get(userId) ?? null;
	};
	for (const mandate of await liveMandates(agent.tenantId, agent.id, now)) await grantorOf(mandate.grantorUserId);

	const target = paymentTarget(input, ask);
	let decided: Decision | null = null;
	let request: AuthzRequest = { target, environment, delegator: null };
	let settled: Settled;
	try {
		settled = await prisma.$transaction(async (tx) => {
			await lockAgent(tx, agent.id);
			// Read again under the lock: what is left of each mandate, and a kill switch pulled since.
			const [mandates, profile, identity] = await Promise.all([
				liveMandates(agent.tenantId, agent.id, now, tx),
				state.profile ? tx.agentAuthorizationProfile.findFirst({ where: { agentId: agent.id, databaseConfigId: agent.tenantId }, select: { killedAt: true } }) : Promise.resolve(null),
				tx.agentIdentity.findFirst({ where: { id: agent.id, databaseConfigId: agent.tenantId }, select: { revokedAt: true } }),
			]);
			if (!identity) {
				decided = revoked();
				const decisionId = await writeDecision(tx, agent, "payments", request, decided, now);
				return { decision: decided, decisionId, paymentId: null, mandateId: null, approverUserId: null, grantorUserId: null, approvalRequired: false };
			}
			const fresh: AgentState = {
				...state,
				agent: { ...state.agent, revokedAt: identity.revokedAt ? identity.revokedAt.toISOString() : null },
				profile: state.profile ? { ...state.profile, killedAt: profile?.killedAt ? profile.killedAt.toISOString() : state.profile.killedAt } : null,
				mandates,
			};
			const pick = evaluatePayment(mandates, ask, now);
			const mandate = pick.mandateId ? mandates.find((d) => d.id === pick.mandateId) ?? null : null;
			request = { target, environment, delegator: mandate ? await grantorOf(mandate.grantorUserId) : null };
			decided = decide(fresh, request, now);
			const decisionId = await writeDecision(tx, agent, "payments", request, decided, now);
			const base = { decision: decided, decisionId, mandateId: mandate?.id ?? null, grantorUserId: mandate?.grantorUserId ?? null, approverUserId: approved?.approverUserId ?? null, approvalRequired: !!approved };

			if (decided.outcome === "allow" && mandate) {
				const proofExpiresAt = new Date(now.getTime() + MANDATE_LIMITS.proofSeconds * 1000);
				let paymentId: string;
				if (approved) {
					const { count } = await tx.agentMandatePayment.updateMany({
						where: { id: approved.id, databaseConfigId: agent.tenantId, status: "approved" },
						data: { status: "authorized", decisionId, proofExpiresAt },
					});
					if (count !== 1) throw new Error("the approved payment changed while it was redeemed");
					paymentId = approved.id;
				} else {
					const row = await tx.agentMandatePayment.create({
						data: {
							databaseConfigId: agent.tenantId,
							mandateId: mandate.id,
							agentId: agent.id,
							amountMinor: input.amountMinor,
							currency: input.currency,
							counterparty: input.counterparty,
							reference: input.reference,
							status: "authorized",
							decisionId,
							decidedAt: now,
							proofExpiresAt,
						},
						select: { id: true },
					});
					paymentId = row.id;
				}
				const { count } = await tx.agentMandate.updateMany({ where: { id: mandate.id, databaseConfigId: agent.tenantId, revokedAt: null }, data: { usedMinor: { increment: input.amountMinor } } });
				if (count !== 1) throw new Error("the mandate changed while the payment was counted");
				return { ...base, paymentId };
			}

			if (decided.outcome === "needs_approval" && mandate) {
				// The same payment asked for again waits once.
				const waiting = await tx.agentMandatePayment.findFirst({
					where: { databaseConfigId: agent.tenantId, mandateId: mandate.id, agentId: agent.id, status: "pending", amountMinor: input.amountMinor, currency: input.currency, counterparty: input.counterparty, reference: input.reference },
					select: { id: true },
				});
				const row =
					waiting ??
					(await tx.agentMandatePayment.create({
						data: {
							databaseConfigId: agent.tenantId,
							mandateId: mandate.id,
							agentId: agent.id,
							amountMinor: input.amountMinor,
							currency: input.currency,
							counterparty: input.counterparty,
							reference: input.reference,
							status: "pending",
							decisionId,
						},
						select: { id: true },
					}));
				return { ...base, paymentId: row.id };
			}
			return { ...base, paymentId: null };
		});
	} catch (error) {
		consoleLog(`Agent mandates: a payment decision could not be recorded: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		// Fail closed: an allowed payment that could not be counted is denied; a denial stays a denial.
		const was = decided as Decision | null;
		const denial: Decision =
			was && was.outcome === "deny"
				? was
				: { outcome: "deny", reason: "spend_unrecorded", dimension: "spend", message: m.AGENT_AUTHZ_REASONS.spend_unrecorded, policyVersion: was?.policyVersion ?? "none" };
		return { ...denial, decisionId: await recordDecision(agent, "payments", request, denial, now), paymentId: null, mandateId: null };
	}

	const answer: PaymentAnswer = { ...settled.decision, decisionId: settled.decisionId, paymentId: settled.paymentId, mandateId: settled.mandateId };
	if (settled.decision.outcome !== "allow" || !settled.paymentId || !settled.mandateId || !settled.grantorUserId) return answer;
	const mandate = await prisma.agentMandate.findFirst({ where: { id: settled.mandateId, databaseConfigId: agent.tenantId }, select: { perPaymentMinor: true, expiresAt: true } });
	const iat = Math.floor(now.getTime() / 1000);
	const claims: ProofClaims = {
		iss: appUrl() || "shield360",
		sub: `agent:${agent.id}`,
		aud: input.counterparty,
		jti: settled.paymentId,
		iat,
		exp: iat + MANDATE_LIMITS.proofSeconds,
		agent: { id: agent.id, name: agent.name },
		principal: { ref: delegatorRef(settled.grantorUserId), verified: true, kind: "organisation_member" },
		mandate: { id: settled.mandateId, currency: input.currency, per_payment_minor: mandate?.perPaymentMinor ?? input.amountMinor, expires_at: (mandate?.expiresAt ?? now).toISOString() },
		payment: { amount_minor: input.amountMinor, currency: input.currency, counterparty: input.counterparty, reference: input.reference },
		approval: { required: settled.approvalRequired, approver_ref: settled.approverUserId ? delegatorRef(settled.approverUserId) : null },
		decision: { id: settled.decisionId, policy_version: settled.decision.policyVersion },
	};
	return { ...answer, proof: signProof(claims, key), proofExpiresAt: new Date(claims.exp * 1000).toISOString() };
}
