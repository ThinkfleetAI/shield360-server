import { hostListed, registerResourceType, type ResourceTypeVerdict } from "../decide";
import type { AgentState, ExtensionTarget, MandateState, Reason } from "../types";

// SHIELD: agent mandates — the rules, pure.
//
// A proof that a real person is behind an agent says nothing about what that
// person allowed it to do. A mandate is that allowance, written down by the
// person themself (a signed-in member): pay in this currency, up to this much
// per payment and in total, only these merchants or payees, until this date;
// above this amount, ask me first. A payment is a resource type of the one
// decision function (decide.ts registerResourceType), so the kill switch, the
// run context and the grantor's own "let agents act for me" permission apply
// before the mandate is read.
//
// Amounts are integers in the currency's minor units (cents), so nothing is
// rounded on the way.

export const PAYMENT_RESOURCE = "payment";
/** The action a payment asks for: its last segment needs the grantor's agent_delegation.write. */
export const PAYMENT_ACTION = "payment:write";

export const MANDATE_LIMITS = {
	purpose: 500,
	counterparties: 50,
	counterparty: 253,
	reference: 128,
	/** The largest amount in minor units a mandate or payment may name (10 million in major units). */
	maxMinor: 1_000_000_000,
	/** The longest a mandate may run. */
	maxDays: 90,
	defaultDays: 30,
	/** How long an approved payment waits for the agent to make it. */
	approvalHours: 24,
	/** How long a proof of authority is accepted for: long enough to check out, too short to keep. */
	proofSeconds: 300,
	paymentsShown: 100,
} as const;

export const PAYMENT_STATUSES = ["authorized", "pending", "approved", "rejected", "lapsed"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

const CURRENCY = /^[A-Z]{3}$/;
/** A host name, "*.host", or a payee id such as "acct_123" or "merchant:4411". */
const COUNTERPARTY = /^(\*\.)?[a-z0-9](?:[a-z0-9._:-]{0,251}[a-z0-9])?$/;

export const isCurrency = (value: string) => CURRENCY.test(value);

/** A counterparty as stored and compared: trimmed, lower case, no trailing dot. */
export function normaliseCounterparty(value: string): string | null {
	const v = value.trim().toLowerCase().replace(/\.$/, "");
	return v.length <= MANDATE_LIMITS.counterparty && COUNTERPARTY.test(v) ? v : null;
}

export const isMinorAmount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MANDATE_LIMITS.maxMinor;

/** A counterparty against a mandate's list: a host exactly or by "*.example.com", a payee id exactly. */
export function counterpartyListed(patterns: string[], counterparty: string): boolean {
	const c = counterparty.trim().toLowerCase();
	return patterns.some((p) => p.trim().toLowerCase() === c) || hostListed(patterns.filter((p) => p.startsWith("*.")), c);
}

export type PaymentAsk = {
	amountMinor: number;
	currency: string;
	counterparty: string;
	/** Use this mandate only; any that fits otherwise. */
	mandateId?: string | null;
	/** A person already approved this exact payment (a redeemed approval). */
	approved?: boolean;
};

export type PaymentVerdict = { allow: true; reason: Reason; mandateId: string } | { allow: false; reason: Reason; mandateId?: string; needsApproval?: boolean };

const live = (m: MandateState, now: Date) => !m.revokedAt && new Date(m.expiresAt).getTime() > now.getTime();
const needsApproval = (m: MandateState, amount: number) => m.approvalAboveMinor !== null && amount > m.approvalAboveMinor;

/**
 * Which mandate, if any, allows the payment. Each refusal names the first
 * term no live mandate meets. Of several that fit, one that needs no approval
 * wins, then the one expiring soonest, so long-lived authority is kept for
 * later.
 */
export function evaluatePayment(mandates: MandateState[], ask: PaymentAsk, now: Date): PaymentVerdict {
	if (!isMinorAmount(ask.amountMinor)) return { allow: false, reason: "mandate_per_payment" };
	let fits = mandates.filter((m) => live(m, now) && (!ask.mandateId || m.id === ask.mandateId));
	if (!fits.length) return { allow: false, reason: "mandate_none" };
	fits = fits.filter((m) => m.currency === ask.currency);
	if (!fits.length) return { allow: false, reason: "mandate_currency" };
	fits = fits.filter((m) => counterpartyListed(m.counterparties, ask.counterparty));
	if (!fits.length) return { allow: false, reason: "mandate_counterparty" };
	fits = fits.filter((m) => ask.amountMinor <= m.perPaymentMinor);
	if (!fits.length) return { allow: false, reason: "mandate_per_payment" };
	fits = fits.filter((m) => m.usedMinor + ask.amountMinor <= m.totalMinor);
	if (!fits.length) return { allow: false, reason: "mandate_exhausted" };
	const [chosen] = [...fits].sort(
		(a, b) =>
			Number(needsApproval(a, ask.amountMinor)) - Number(needsApproval(b, ask.amountMinor)) ||
			new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime() ||
			a.id.localeCompare(b.id)
	);
	if (needsApproval(chosen, ask.amountMinor) && !ask.approved) return { allow: false, reason: "mandate_approval", mandateId: chosen.id, needsApproval: true };
	return { allow: true, reason: "mandate_granted", mandateId: chosen.id };
}

/** The payment a decision target describes; the enforcement point set every attribute itself. */
export function paymentAskOf(target: ExtensionTarget): PaymentAsk {
	const a = target.attributes ?? {};
	return {
		amountMinor: typeof a.amountMinor === "number" ? a.amountMinor : NaN,
		currency: typeof a.currency === "string" ? a.currency : "",
		counterparty: target.resource.id,
		mandateId: typeof a.mandateId === "string" ? a.mandateId : null,
		approved: a.approved === true,
	};
}

export function paymentRule(state: AgentState, target: ExtensionTarget, now: Date): ResourceTypeVerdict {
	const verdict = evaluatePayment(state.mandates ?? [], paymentAskOf(target), now);
	if (verdict.allow) return { allow: true, reason: verdict.reason };
	return { allow: false, reason: verdict.reason, needsApproval: verdict.needsApproval };
}

let registered = false;

/** Plugs payments into the decision function; safe to call more than once. */
export function ensurePaymentResourceType(): void {
	if (registered) return;
	registerResourceType(PAYMENT_RESOURCE, paymentRule);
	registered = true;
}
