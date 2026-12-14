import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveDelegator } from "../delegation";
import { lockAgent } from "../lock";
import { peopleOf, type Person } from "../overview";
import type { MandateState } from "../types";
import { MANDATE_LIMITS, isCurrency, isMinorAmount, normaliseCounterparty, type PaymentStatus } from "./rules";

// SHIELD: agent mandates — writing them down, reading them back, revoking
// them, and a person's yes or no to a payment waiting for one. Every read and
// write names the environment (the caller's current database config).
//
// Who may do what:
//   grant     a member whose role lets agents act for them (agent_delegation.write),
//             for an enrolled agent that is not switched off; the mandate is theirs
//   revoke    the grantor, or anyone who manages agent authorization
//   decide    the grantor, or an approver (agent_authorization.approve) —
//             a payment waiting for approval, once

export class MandateError extends Error {
	constructor(message: string, readonly status: 400 | 403 | 404 | 409 = 400) {
		super(message);
	}
}

export type MandateInput = {
	purpose: string;
	currency: string;
	perPaymentMinor: number;
	totalMinor: number;
	approvalAboveMinor: number | null;
	counterparties: string[];
	expiresAt: Date;
};

/** The body of a new mandate, checked; throws MandateError with what is wrong. */
export function parseMandateInput(body: unknown, now = new Date()): MandateInput {
	const m = getMessage();
	const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
	const purpose = typeof b.purpose === "string" ? b.purpose.trim().slice(0, MANDATE_LIMITS.purpose) : "";
	if (purpose.length < 5) throw new MandateError(m.AGENT_MANDATE_PURPOSE_REQUIRED);
	const currency = typeof b.currency === "string" ? b.currency.trim().toUpperCase() : "";
	if (!isCurrency(currency)) throw new MandateError(m.AGENT_MANDATE_INVALID_CURRENCY);
	const amount = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
	const perPaymentMinor = amount(b.perPaymentMinor);
	const totalMinor = amount(b.totalMinor);
	if (!isMinorAmount(perPaymentMinor) || !isMinorAmount(totalMinor) || perPaymentMinor > totalMinor) throw new MandateError(m.AGENT_MANDATE_INVALID_AMOUNTS);
	let approvalAboveMinor: number | null = null;
	if (b.approvalAboveMinor !== undefined && b.approvalAboveMinor !== null && b.approvalAboveMinor !== "") {
		const above = amount(b.approvalAboveMinor);
		// Zero means every payment waits for a yes.
		if (!(above === 0 || isMinorAmount(above)) || above >= perPaymentMinor) throw new MandateError(m.AGENT_MANDATE_INVALID_APPROVAL);
		approvalAboveMinor = above;
	}
	const raw = Array.isArray(b.counterparties) ? b.counterparties : typeof b.counterparties === "string" ? b.counterparties.split(/[\s,]+/) : [];
	const counterparties = Array.from(new Set(raw.filter((c): c is string => typeof c === "string" && c.trim() !== "").map((c) => normaliseCounterparty(c))));
	if (!counterparties.length || counterparties.length > MANDATE_LIMITS.counterparties || counterparties.some((c) => c === null)) {
		throw new MandateError(m.AGENT_MANDATE_INVALID_COUNTERPARTIES);
	}
	const days = b.expiresInDays === undefined ? MANDATE_LIMITS.defaultDays : Number(b.expiresInDays);
	if (!Number.isInteger(days) || days < 1 || days > MANDATE_LIMITS.maxDays) throw new MandateError(m.AGENT_MANDATE_INVALID_EXPIRY);
	return { purpose, currency, perPaymentMinor, totalMinor, approvalAboveMinor, counterparties: counterparties as string[], expiresAt: new Date(now.getTime() + days * 86_400_000) };
}

type MandateRow = {
	id: string;
	grantorUserId: string;
	currency: string;
	perPaymentMinor: number;
	totalMinor: number;
	usedMinor: number;
	approvalAboveMinor: number | null;
	counterparties: string[];
	expiresAt: Date;
	revokedAt: Date | null;
};

export const toMandateState = (r: MandateRow): MandateState => ({
	id: r.id,
	grantorUserId: r.grantorUserId,
	currency: r.currency,
	perPaymentMinor: r.perPaymentMinor,
	totalMinor: r.totalMinor,
	usedMinor: r.usedMinor,
	approvalAboveMinor: r.approvalAboveMinor,
	counterparties: r.counterparties,
	expiresAt: r.expiresAt.toISOString(),
	revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
});

type MandateReader = { agentMandate: Pick<typeof prisma.agentMandate, "findMany"> };

/** The agent's mandates that could still allow a payment. */
export async function liveMandates(tenantId: string, agentId: string, now = new Date(), db: MandateReader = prisma): Promise<MandateState[]> {
	const rows = await db.agentMandate.findMany({ where: { databaseConfigId: tenantId, agentId, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: "asc" } });
	return rows.map(toMandateState);
}

export type MandateView = MandateState & { purpose: string; createdAt: string; revokedByUserId: string | null; status: "active" | "expired" | "revoked" };
export type PaymentView = {
	id: string;
	mandateId: string;
	amountMinor: number;
	currency: string;
	counterparty: string;
	reference: string;
	status: PaymentStatus;
	approverUserId: string | null;
	decidedAt: string | null;
	createdAt: string;
};

/** One agent's mandates, newest first, its latest payments under them, and the names of the people they mention. */
export async function listMandates(tenantId: string, agentId: string, now = new Date()): Promise<{ mandates: MandateView[]; payments: PaymentView[]; people: Record<string, Person> } | null> {
	const agent = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId }, select: { id: true } });
	if (!agent) return null;
	const [mandates, payments] = await Promise.all([
		prisma.agentMandate.findMany({ where: { databaseConfigId: tenantId, agentId }, orderBy: { createdAt: "desc" }, take: 200 }),
		prisma.agentMandatePayment.findMany({ where: { databaseConfigId: tenantId, agentId }, orderBy: { createdAt: "desc" }, take: MANDATE_LIMITS.paymentsShown }),
	]);
	const people = await peopleOf(tenantId, [...mandates.flatMap((r) => [r.grantorUserId, r.revokedByUserId]), ...payments.map((p) => p.approverUserId)]);
	return {
		people,
		mandates: mandates.map((r) => ({
			...toMandateState(r),
			purpose: r.purpose,
			createdAt: r.createdAt.toISOString(),
			revokedByUserId: r.revokedByUserId,
			status: r.revokedAt ? "revoked" : r.expiresAt.getTime() <= now.getTime() ? "expired" : "active",
		})),
		payments: payments.map((p) => ({
			id: p.id,
			mandateId: p.mandateId,
			amountMinor: p.amountMinor,
			currency: p.currency,
			counterparty: p.counterparty,
			reference: p.reference,
			status: p.status as PaymentStatus,
			approverUserId: p.approverUserId,
			decidedAt: p.decidedAt ? p.decidedAt.toISOString() : null,
			createdAt: p.createdAt.toISOString(),
		})),
	};
}

/** Writes down the signed-in person's mandate for an agent. */
export async function createMandate(tenantId: string, agentId: string, userId: string, input: MandateInput): Promise<{ id: string }> {
	const m = getMessage();
	const agent = await prisma.agentIdentity.findFirst({
		where: { id: agentId, databaseConfigId: tenantId },
		select: { id: true, revokedAt: true, authorizationProfile: { select: { killedAt: true } } },
	});
	if (!agent) throw new MandateError(m.AGENT_AUTHZ_AGENT_NOT_FOUND, 404);
	if (!agent.authorizationProfile) throw new MandateError(m.AGENT_MANDATE_AGENT_NOT_ENROLLED, 409);
	if (agent.revokedAt || agent.authorizationProfile.killedAt) throw new MandateError(m.AGENT_MANDATE_AGENT_OFF, 409);
	// The authority is the grantor's own: their role must let agents act (write) for them.
	const grantor = await resolveDelegator(tenantId, userId);
	if (!grantor?.userId || !grantor.actions.includes("write")) throw new MandateError(m.AGENT_MANDATE_GRANTOR_NOT_PERMITTED, 403);
	const row = await prisma.agentMandate.create({
		data: {
			databaseConfigId: tenantId,
			agentId,
			grantorUserId: userId,
			purpose: input.purpose,
			currency: input.currency,
			perPaymentMinor: input.perPaymentMinor,
			totalMinor: input.totalMinor,
			usedMinor: 0,
			approvalAboveMinor: input.approvalAboveMinor,
			counterparties: input.counterparties,
			expiresAt: input.expiresAt,
		},
		select: { id: true },
	});
	return row;
}

/** Ends a mandate now; payments waiting under it lapse. Only its grantor or a manager. */
export async function revokeMandate(tenantId: string, mandateId: string, userId: string, canManage: boolean, now = new Date()): Promise<{ id: string; agentId: string; revoked: boolean }> {
	const m = getMessage();
	const mandate = await prisma.agentMandate.findFirst({ where: { id: mandateId, databaseConfigId: tenantId }, select: { id: true, agentId: true, grantorUserId: true, revokedAt: true } });
	if (!mandate) throw new MandateError(m.AGENT_MANDATE_NOT_FOUND, 404);
	if (mandate.grantorUserId !== userId && !canManage) throw new MandateError(m.AGENT_MANDATE_REVOKE_NOT_ALLOWED, 403);
	if (mandate.revokedAt) return { id: mandate.id, agentId: mandate.agentId, revoked: false };
	await prisma.$transaction(async (tx) => {
		// Under the agent's lock, so a payment being decided sees the revocation or finishes before it.
		await lockAgent(tx, mandate.agentId);
		await tx.agentMandate.updateMany({ where: { id: mandate.id, databaseConfigId: tenantId, revokedAt: null }, data: { revokedAt: now, revokedByUserId: userId } });
		await tx.agentMandatePayment.updateMany({ where: { mandateId: mandate.id, databaseConfigId: tenantId, status: { in: ["pending", "approved"] } }, data: { status: "lapsed", decidedAt: now } });
	});
	return { id: mandate.id, agentId: mandate.agentId, revoked: true };
}

/**
 * A person's yes or no to a payment waiting for approval: the mandate's
 * grantor, or an approver. A yes lets the agent make that exact payment
 * within MANDATE_LIMITS.approvalHours; the mandate's limits are checked again
 * when it does.
 */
export async function decidePayment(
	tenantId: string,
	paymentId: string,
	userId: string,
	approve: boolean,
	canApprove: boolean,
	now = new Date()
): Promise<{ id: string; agentId: string; mandateId: string; status: PaymentStatus; amountMinor: number; currency: string }> {
	const m = getMessage();
	const payment = await prisma.agentMandatePayment.findFirst({
		where: { id: paymentId, databaseConfigId: tenantId },
		select: { id: true, agentId: true, mandateId: true, status: true, amountMinor: true, currency: true, mandate: { select: { grantorUserId: true, revokedAt: true, expiresAt: true } } },
	});
	if (!payment) throw new MandateError(m.AGENT_MANDATE_PAYMENT_NOT_FOUND, 404);
	if (payment.mandate.grantorUserId !== userId && !canApprove) throw new MandateError(m.AGENT_MANDATE_DECIDE_NOT_ALLOWED, 403);
	if (payment.status !== "pending") throw new MandateError(m.AGENT_MANDATE_PAYMENT_NOT_PENDING, 409);
	if (approve && (payment.mandate.revokedAt || payment.mandate.expiresAt.getTime() <= now.getTime())) throw new MandateError(m.AGENT_MANDATE_ENDED, 409);
	const status: PaymentStatus = approve ? "approved" : "rejected";
	const changed = await prisma.$transaction(async (tx) => {
		await lockAgent(tx, payment.agentId);
		const { count } = await tx.agentMandatePayment.updateMany({
			where: { id: payment.id, databaseConfigId: tenantId, status: "pending" },
			data: { status, approverUserId: userId, decidedAt: now },
		});
		return count;
	});
	if (!changed) throw new MandateError(m.AGENT_MANDATE_PAYMENT_NOT_PENDING, 409);
	return { id: payment.id, agentId: payment.agentId, mandateId: payment.mandateId, status, amountMinor: payment.amountMinor, currency: payment.currency };
}
