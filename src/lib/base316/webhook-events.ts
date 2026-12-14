import prisma from "@/lib/prisma";
import { writeAuditEvent } from "@/lib/audit/record";
import { closeOrganisation, reopenOrganisation } from "@/lib/offboarding/lifecycle";
import { Base316RequestError, getSubscription, listSubscriptions, type Base316Subscription } from "@/lib/base316/api";
import {
	applyAddOns,
	applySubscription,
	effectivePlanOf,
	liveAddOns,
	readEffectiveLimits,
	refreshEffectiveLimits,
	syncPlanFromBase316,
} from "@/lib/base316/plan-record";
import { organisationForEvent, type Base316Event } from "@/lib/base316/webhooks";
import {
	PLAN_ORDER,
	isAddOnKey,
	readAddOns,
	readStoredAllowances,
	// SHIELD: plans (SaaS module add-ons).
	isSaasExtraKey,
	readStoredAddOnModules,
	type PlanKey,
} from "@/lib/base316/plans";

// What each Base316 event does here.
//
// The names and payloads are Base316's own (@base316/sdk 0.2.0 types, and
// the emitters in Base316's billing code):
//
//   subscription.created     { subscriptionId, customerId, planVersionId, quantity, status, ... }
//   subscription.updated     { subscriptionId, customerId, change, ... } where change is
//                            renewed | plan_changed | quantity_changed | cancel_scheduled |
//                            trial_ended | past_due | grace_period_started | recovered | resumed
//                            SHIELD: plans (SaaS) — and, for an addon on the subscription
//                            (Base316 #325), addon_attached | addon_quantity_changed |
//                            addon_quantity_change_scheduled | addon_quantity_change_canceled |
//                            addon_removal_scheduled | addon_removed, with
//                            addon { attachmentId, addonId, key, quantity, previousQuantity }
//   entitlement.updated      { customerId, externalId, subscriptionId, reason } — what the
//                            customer may use changed (an addon applied, a plan edited)
//   subscription.canceled    { subscriptionId, customerId, reason: period_end | immediate }
//   payment.failed           { invoiceId, customerId?, amount, currency, failureCode, ... }
//
// Base316 sends no "trial ending soon" and no "expired" event: a trial's end
// arrives as subscription.updated (change trial_ended), and the record keeps
// trialEndsAt so the app can warn ahead of it. A failed payment changes
// nothing by itself: Base316's dunning moves the subscription to PAST_DUE
// (subscription.updated, change past_due) when it decides to, and that is
// what the record follows.
//
// Every subscription event is handled the same way: fetch the subscription as
// Base316 holds it now and write that. So the order deliveries arrive in does
// not matter, a retry is harmless, and no change kind is lost for want of a
// case here.

export type WebhookAction = "subscription" | "entitlements" | "payment_failed" | "member_added" | "member_removed";

export const EVENT_ACTIONS: Readonly<Record<string, WebhookAction>> = Object.freeze({
	"subscription.created": "subscription",
	"subscription.updated": "subscription",
	"subscription.canceled": "subscription",
	// Names the first version of this handler accepted. Not emitted by
	// Base316 0.2.0; kept so a delivery under either name is still handled.
	"subscription.active": "subscription",
	"subscription.expired": "subscription",
	// SHIELD: plans (SaaS) — the allowances are re-read; nothing else changes.
	"entitlement.updated": "entitlements",
	"payment.failed": "payment_failed",
	"organization.member_added": "member_added",
	"organization.member_removed": "member_removed",
});

export type WebhookOutcome = { status: number; action: string; organisationId?: string | null };

const ORGANISATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

const stringField = (data: Record<string, unknown> | undefined, key: string) => {
	const value = data?.[key];
	return typeof value === "string" && ID.test(value) ? value : null;
};

function eventTime(event: Base316Event): Date {
	const at = event.createdAt ? new Date(event.createdAt) : null;
	return at && !Number.isNaN(at.getTime()) ? at : new Date();
}

async function knownOrganisation(event: Base316Event): Promise<string | null> {
	const organisationId = await organisationForEvent(event);
	if (!organisationId || !ORGANISATION_ID.test(organisationId)) return null;
	const exists = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { id: true } });
	return exists ? organisationId : null;
}

/** The subscription as Base316 holds it now; null when it no longer exists. */
async function currentState(subscriptionId: string): Promise<Base316Subscription | null> {
	try {
		return await getSubscription(subscriptionId);
	} catch (error) {
		if (error instanceof Base316RequestError && error.status === 404) return null;
		throw error;
	}
}

async function audit(organisationId: string, action: string, event: Base316Event, metadata: Record<string, unknown> = {}) {
	await writeAuditEvent(
		{
			category: "change",
			action,
			outcome: "success",
			targetType: "organisation",
			targetId: organisationId,
			metadata: {
				source: "base316",
				eventType: event.type,
				eventId: typeof event.id === "string" ? event.id : undefined,
				...metadata,
			},
		},
		{ actorType: "system", organisationId }
	);
}

export type PlanTransition = { organisationId: string; from: PlanKey; to: PlanKey };

/** Called when an organisation moves to a higher plan. Set by the tenancy code; a no-op otherwise. */
let onUpgrade: ((transition: PlanTransition) => Promise<void>) | null = null;
export function setUpgradeHandler(handler: typeof onUpgrade) {
	onUpgrade = handler;
}

async function handleSubscription(event: Base316Event, organisationId: string): Promise<string> {
	const data = event.data || {};
	const subscriptionId = stringField(data, "subscriptionId");
	const at = eventTime(event);

	let result;
	const subscription = subscriptionId ? await currentState(subscriptionId) : null;
	// SHIELD: product modules — an add-on subscription (a module SKU beside the
	// plan) only changes the modules: it never decides the plan, and its
	// cancellation never closes the organisation. All the customer's add-ons
	// are re-read, so order and retries do not matter.
	if (isAddOnKey(subscription?.planVersion?.plan?.key)) {
		const before = await prisma.organisationPlan.findUnique({ where: { organisationId } });
		const addOns = liveAddOns(await listSubscriptions(subscription!.customerId));
		await applyAddOns(organisationId, addOns);
		// SHIELD: plans (SaaS) — a quantity add-on changes the allowances.
		await refreshEffectiveLimits(organisationId, subscription!.customerId);
		const keys = (value: unknown) => readAddOns(value).map((a) => a.key).join(",");
		if (keys(before?.addOns) !== keys(addOns)) {
			await audit(organisationId, "organisation.modules.change", event, { addOns: addOns.map((a) => a.key) });
		}
		return "add-ons";
	}
	// SHIELD: plans (SaaS) — an addon on the subscription changed (Base316
	// #325): the subscription is written as usual (lastEventAt decides), and
	// the allowances are re-read even when the event is older than the last
	// one applied — what is read is Base316's state now, so it is never stale.
	const change = addonChange(data);
	if (subscriptionId) {
		result = await applySubscription(organisationId, subscription, at);
		// SHIELD: plans (SaaS) — the new plan version's allowances, read from Base316.
		if ((result.applied || change) && subscription) {
			const before = change ? await storedAllowances(organisationId) : null;
			const read = change
				? await readEffectiveLimits(organisationId, subscription.customerId)
				: await refreshEffectiveLimits(organisationId, subscription.customerId);
			if (read) {
				const refreshed = await prisma.organisationPlan.findUnique({ where: { organisationId } });
				if (refreshed && result.applied) result = { ...result, record: refreshed };
				if (change) await auditAllowances(organisationId, event, before, refreshed?.effectiveLimits, change);
			}
		}
		if (change && !result.applied) return "allowances";
	} else {
		// A dunning notice can name no subscription; read the customer's.
		const before = await prisma.organisationPlan.findUnique({ where: { organisationId } });
		const record = await syncPlanFromBase316(organisationId);
		if (!record) throw new Error("Plan could not be read from Base316");
		result = { applied: true, record, previous: before };
	}
	if (!result.applied || !result.record) return "stale";

	const record = result.record;
	const previous = result.previous;
	const from: PlanKey = previous ? effectivePlanOf(previous) : "personal";
	const to = effectivePlanOf(record);

	let action = "updated";
	if (record.status === "canceled") {
		// The subscription is over and its paid-for time has run out: close the
		// organisation, which starts the 30 days before its data is deleted. A
		// cancellation only scheduled for the period end is not this — the
		// status stays active until Base316 ends it.
		const { changed } = await closeOrganisation({ organisationId, reason: "subscription_ended" });
		action = changed ? "closed" : "already-closed";
		if (changed) await audit(organisationId, "organisation.close", event);
	} else if (record.status === "active" || record.status === "trialing") {
		// Only an organisation its lapsed subscription closed; one its owner
		// closed on purpose stays closed.
		if (await reopenOrganisation(organisationId, "subscription_ended")) {
			action = "reopened";
			await audit(organisationId, "organisation.reopen", event);
		}
	}

	if (from !== to || previous?.status !== record.status || previous?.seats !== record.seats) {
		await audit(organisationId, "organisation.plan.change", event, {
			fromPlan: from,
			toPlan: to,
			status: record.status,
			seats: record.seats,
		});
	}
	const upgraded = PLAN_ORDER.indexOf(to) > PLAN_ORDER.indexOf(from);
	if (upgraded && onUpgrade) {
		// A failure here is logged by the handler and retried by the plans job;
		// it must not make Base316 redeliver an event that was applied.
		await onUpgrade({ organisationId, from, to }).catch((error) =>
			console.error(`Upgrade follow-up for ${organisationId} failed: ${error instanceof Error ? error.message : String(error)}`)
		);
	}
	if (action !== "updated" || from === to) return action;
	return upgraded ? "upgraded" : "downgraded";
}

// ------------------------------------------------------ SaaS allowances
//
// SHIELD: plans (SaaS base + add-ons). Extras are Base316 addons on the one
// subscription; Base316 adds what they grant into the customer's effective
// entitlements, and announces a change with subscription.updated (an addon_*
// change) and entitlement.updated. Either way the entitlements are read again
// (readEffectiveLimits) and stored; a read that fails throws, so Base316
// redelivers. Reading is idempotent, so a duplicate or late delivery is harmless.

const ADDON_CHANGES = new Set([
	"addon_attached",
	"addon_quantity_changed",
	"addon_quantity_change_scheduled",
	"addon_quantity_change_canceled",
	"addon_removal_scheduled",
	"addon_removed",
]);

type AddonChange = { change: string; key: string | null; quantity: number | null; previousQuantity: number | null };

const wholeOrNull = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

/** The addon change a subscription.updated carries, or null. Only Shield360's own add-on keys are recorded by name. */
export function addonChange(data: Record<string, unknown>): AddonChange | null {
	const change = typeof data.change === "string" ? data.change : "";
	if (!ADDON_CHANGES.has(change)) return null;
	const addon = data.addon && typeof data.addon === "object" ? (data.addon as Record<string, unknown>) : {};
	const key = typeof addon.key === "string" && isSaasExtraKey(addon.key) ? addon.key.trim().toLowerCase() : null;
	return { change, key, quantity: wholeOrNull(addon.quantity), previousQuantity: wholeOrNull(addon.previousQuantity) };
}

async function storedAllowances(organisationId: string) {
	const record = await prisma.organisationPlan.findUnique({ where: { organisationId }, select: { effectiveLimits: true } });
	return record?.effectiveLimits ?? null;
}

/**
 * Records an allowance change that an addon made, with the addon and the old
 * and new allowances. SHIELD: plans (SaaS module add-ons) — and a change in
 * the modules the addons grant, as organisation.modules.change.
 */
async function auditAllowances(
	organisationId: string,
	event: Base316Event,
	before: unknown,
	after: unknown,
	change: AddonChange | null
) {
	const from = readStoredAllowances(before);
	const to = readStoredAllowances(after);
	const fromModules = readStoredAddOnModules(before);
	const toModules = readStoredAddOnModules(after);
	if (fromModules.join(",") !== toModules.join(",")) {
		await audit(organisationId, "organisation.modules.change", event, {
			...(change ? { change: change.change, addOn: change.key } : {}),
			fromAddOnModules: fromModules,
			toAddOnModules: toModules,
		});
	}
	// SHIELD: four-pillar billing — an allowance the stored copy did not have yet (one added since it was
	// written, such as metric samples) is new to the record, not a change an addon made.
	const same = from && to ? (Object.keys(from) as (keyof typeof from)[]).every((key) => from[key] === to[key]) : JSON.stringify(from) === JSON.stringify(to);
	if (same && !change) return;
	await audit(organisationId, "organisation.allowances.change", event, {
		...(change ? { change: change.change, addOn: change.key, quantity: change.quantity, previousQuantity: change.previousQuantity } : {}),
		fromAllowances: from,
		toAllowances: to,
	});
	// SHIELD: plans — a new retention applies to the trace and log tables at once
	// (only organizations held to it: lib/base316/plan-retention.ts).
	if (from?.retentionDays !== to?.retentionDays) {
		await applyPlanRetention(organisationId);
	}
}

async function applyPlanRetention(organisationId: string) {
	try {
		const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } });
		const { reconcileOrganisationLogRetention } = await import("@/lib/platform/retention/log-retention-apply");
		await reconcileOrganisationLogRetention(configs.map((c) => c.id));
	} catch {
		// The next boot's reconcile applies it.
	}
}

/** entitlement.updated: read the customer's effective entitlements again. */
async function handleEntitlements(event: Base316Event, organisationId: string): Promise<string> {
	const record = await prisma.organisationPlan.findUnique({ where: { organisationId } });
	const customerId = stringField(event.data, "customerId") ?? record?.base316CustomerId ?? null;
	if (!customerId) return "no-customer";
	const read = await readEffectiveLimits(organisationId, customerId);
	if (!read) return "not-saas";
	const after = await storedAllowances(organisationId);
	const differs = (read: (value: unknown) => unknown) => JSON.stringify(read(record?.effectiveLimits)) !== JSON.stringify(read(after));
	if (differs(readStoredAllowances) || differs(readStoredAddOnModules)) {
		await auditAllowances(organisationId, event, record?.effectiveLimits, after, null);
	}
	return "allowances";
}

export type MembershipHandler = (event: Base316Event) => Promise<WebhookOutcome>;
const membershipHandlers: Partial<Record<WebhookAction, MembershipHandler>> = {};
export function setMembershipHandler(action: "member_added" | "member_removed", handler: MembershipHandler) {
	membershipHandlers[action] = handler;
}

/**
 * Handle one verified, parsed delivery. Throws when Base316 should retry
 * (a lookup failed); otherwise says what was done.
 */
export async function processEvent(event: Base316Event): Promise<WebhookOutcome> {
	const kind = EVENT_ACTIONS[event.type || ""];
	if (!kind) return { status: 200, action: "ignored" };

	if (kind === "member_added" || kind === "member_removed") {
		const handler = membershipHandlers[kind];
		return handler ? handler(event) : { status: 200, action: "ignored" };
	}

	const organisationId = await knownOrganisation(event);
	if (!organisationId) return { status: 200, action: "no-organisation" };

	if (kind === "payment_failed") {
		await audit(organisationId, "organisation.payment.failed", event, {
			failureCode: typeof event.data?.failureCode === "string" ? event.data.failureCode.slice(0, 64) : undefined,
		});
		return { status: 200, action: "recorded", organisationId };
	}

	if (kind === "entitlements") {
		return { status: 200, action: await handleEntitlements(event, organisationId), organisationId };
	}

	return { status: 200, action: await handleSubscription(event, organisationId), organisationId };
}

// ------------------------------------------------------------ idempotency

/** Whether this delivery was already handled. */
export async function alreadyHandled(eventId: string | undefined): Promise<boolean> {
	if (!eventId) return false;
	const seen = await prisma.billingWebhookEvent.findUnique({ where: { id: eventId }, select: { id: true } });
	return Boolean(seen);
}

export async function markHandled(event: Base316Event, outcome: WebhookOutcome): Promise<void> {
	if (!event.id || !ID.test(event.id)) return;
	await prisma.billingWebhookEvent
		.create({
			data: {
				id: event.id,
				type: String(event.type).slice(0, 64),
				organisationId: outcome.organisationId ?? null,
				outcome: outcome.action.slice(0, 64),
			},
		})
		.catch((error: { code?: string }) => {
			// Two pods handling the same retry: the second write is the same fact.
			if (error?.code !== "P2002") throw error;
		});
}
