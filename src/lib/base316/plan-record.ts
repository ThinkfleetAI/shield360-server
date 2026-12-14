import { Prisma, type OrganisationPlan } from "@prisma/client";

import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import {
	customerByExternalId,
	customerEntitlements,
	listSubscriptions,
	type Base316Subscription,
} from "@/lib/base316/api";
import {
	isAddOnKey,
	limitsFor,
	modulesForSubscription,
	planForBase316Key,
	readAddOns,
	type PlanAddOn,
	type PlanKey,
	type PlanLimits,
	isPlanKey,
	selfServeTierOf,
	// SHIELD: plans (SaaS base + add-ons).
	allowancesFromEntitlements,
	readStoredAllowances,
	// SHIELD: plans (SaaS module add-ons).
	addOnModulesFromEntitlements,
	isSaasExtraKey,
	readStoredAddOnModules,
	saasTierOf,
	type BillingInterval,
	// SHIELD: four-pillar billing.
	ceilingOverridesFrom,
	readStoredMetered,
	SAAS_METERS,
	type CeilingSignal,
	type SaasTier,
	// SHIELD: security-first pricing.
	SECURITY_TIER_MODULES,
	saasCatalogOf,
	standaloneOf,
	type SaasCatalog,
	type StandaloneProduct,
} from "@/lib/base316/plans";
import type { ModuleId } from "@/lib/modules/catalog";

// The local record of an organisation's plan (organisation_plans).
//
// Base316 is the source of truth for what was bought; this is the copy plan
// and limit checks read, so a check costs one indexed PostgreSQL read (and is
// usually answered from the short cache below) rather than a network call to
// Base316 in front of every request. Webhooks keep it current; a missing
// record is filled from Base316 the first time it is needed.

export type PlanStatus = "active" | "trialing" | "past_due" | "paused" | "canceled";

const STATUSES: PlanStatus[] = ["active", "trialing", "past_due", "paused", "canceled"];

/** Base316's subscription status, in our vocabulary. */
export function planStatusFor(base316Status: string | null | undefined): PlanStatus {
	const status = (base316Status || "").toLowerCase() as PlanStatus;
	return STATUSES.includes(status) ? status : "active";
}

export type PlanSnapshot = {
	organisationId: string;
	/** What was bought. */
	plan: PlanKey;
	/** What applies now: a paused or cancelled subscription has Personal's features and limits. */
	effectivePlan: PlanKey;
	status: PlanStatus;
	/** The subscription quantity: monitored people (not dashboard members; limits.seats caps those). */
	seats: number | null;
	currentPeriodEnd: Date | null;
	trialEndsAt: Date | null;
	cancelAtPeriodEnd: boolean;
	limits: PlanLimits;
	/** SHIELD: product modules — what the subscription grants (grants outside it are entitlements.ts's). */
	modules: ModuleId[];
	/** Seats per module, where an add-on's quantity names them. */
	moduleSeats: Partial<Record<ModuleId, number>>;
	addOns: PlanAddOn[];
	/** SHIELD: plans (SaaS) — the live base tier, or null (no SaaS subscription, or it lapsed). */
	saasTier: SaasTier | null;
	/** SHIELD: plans (SaaS) — whether the allowances are Base316's (true) or the tier's defaults. */
	allowancesFromBase316: boolean;
	/** SHIELD: plans (SaaS module add-ons) — modules granted by module add-ons on the live subscription. */
	addOnModules: ModuleId[];
	/** SHIELD: four-pillar billing — the live SaaS tier's billing interval (annual: usage is billed at the year's end), or null. */
	saasInterval?: BillingInterval | null;
	/** SHIELD: four-pillar billing — the abuse ceilings this organization's record sets for itself (limitOverrides.ingestCeilings). */
	ingestCeilings?: Partial<Record<CeilingSignal, number | null>>;
	/** SHIELD: four-pillar billing — the subscription is on a metered plan version (Base316 grants spans_metered). */
	meteredVersion?: boolean;
	/** SHIELD: security-first pricing — which catalog the plan is read from (legacy until the organization is on a security key or the cutoff). */
	saasCatalog?: SaasCatalog;
	/** SHIELD: security-first pricing — a live standalone product (Edge Firewall, Email Security), or null. */
	standalone?: StandaloneProduct | null;
};

/** SHIELD: security-first pricing — the catalog an organization's record is read from (plans.ts saasCatalogOf). */
export function saasCatalogOfRecord(record: Pick<OrganisationPlan, "base316PlanKey"> & { createdAt?: Date | null }): SaasCatalog {
	return saasCatalogOf(record.base316PlanKey, record.createdAt ?? null);
}

/** SHIELD: plans (SaaS) — the SaaS tier that applies now: the bought one while it is live. */
export function liveSaasTier(record: Pick<OrganisationPlan, "plan" | "status" | "base316PlanKey">): SaasTier | null {
	const plan = isPlanKey(record.plan) ? record.plan : "personal";
	if (effectivePlanOf(record) !== plan) return null;
	return saasTierOf(record.base316PlanKey)?.tier ?? null;
}

/**
 * The plan that applies. Past due keeps what was paid for — Base316's dunning
 * is the grace period, and its end action (pause or cancel) is what takes it
 * away. Paused and cancelled fall back to Personal: limits stop growth, and
 * nothing is deleted.
 */
export function effectivePlanOf(record: Pick<OrganisationPlan, "plan" | "status">): PlanKey {
	const plan = isPlanKey(record.plan) ? record.plan : "personal";
	if (record.status === "paused" || record.status === "canceled") return "personal";
	return plan;
}

export function snapshotOf(record: OrganisationPlan): PlanSnapshot {
	const plan = isPlanKey(record.plan) ? record.plan : "personal";
	const effectivePlan = effectivePlanOf(record);
	const addOns = readAddOns(record.addOns);
	const saasTier = liveSaasTier(record);
	const stored = saasTier ? readStoredAllowances(record.effectiveLimits) : null;
	// SHIELD: plans (SaaS module add-ons) — what Base316 last said the addons grant, while the tier is live.
	const addOnModules = saasTier ? readStoredAddOnModules(record.effectiveLimits) : [];
	const saasCatalog = saasCatalogOfRecord(record);
	// SHIELD: security-first pricing — a live standalone product, read from its key.
	const standalone = effectivePlan === plan ? (standaloneOf(record.base316PlanKey)?.product ?? null) : null;
	const subscribed = modulesForSubscription({
		effectivePlan,
		plan,
		planKey: record.base316PlanKey,
		addOns,
		// SHIELD: product modules — a plain Team key keeps every module only
		// when it was bought before module SKUs (plans.ts, legacyModulesCutoff).
		subscribedAt: record.base316SubscriptionCreatedAt ?? null,
		quantity: record.seats,
		addOnModules,
	});
	// SHIELD: security-first pricing — Free on the security catalog (no live tier) is the Security module.
	if (saasCatalog === "security" && effectivePlan === "personal" && !saasTier) {
		subscribed.modules = [...SECURITY_TIER_MODULES];
		subscribed.seats = {};
	}
	return {
		saasCatalog,
		standalone,
		modules: subscribed.modules,
		moduleSeats: subscribed.seats,
		addOns,
		saasTier,
		saasInterval: saasTier ? (saasTierOf(record.base316PlanKey)?.interval ?? null) : null,
		ingestCeilings: ceilingOverridesFrom(record.limitOverrides),
		meteredVersion: saasTier ? readStoredMetered(record.effectiveLimits) : false,
		allowancesFromBase316: Boolean(stored),
		addOnModules,
		organisationId: record.organisationId,
		plan,
		effectivePlan,
		status: planStatusFor(record.status),
		seats: record.seats,
		currentPeriodEnd: record.currentPeriodEnd,
		trialEndsAt: record.trialEndsAt,
		cancelAtPeriodEnd: record.cancelAtPeriodEnd,
		limits: limitsFor({
			plan: effectivePlan,
			seats: effectivePlan === plan ? record.seats : null,
			overrides: effectivePlan === "enterprise" ? record.limitOverrides : null,
			// SHIELD: plans — a self-serve tier's quantity is computers.
			perComputer: effectivePlan === plan && selfServeTierOf(record.base316PlanKey) !== null,
			// SHIELD: plans (SaaS) — Base316's allowances, else the tier's defaults.
			saasTier,
			storedAllowances: stored,
			// SHIELD: security-first pricing.
			saasCatalog,
			standalone,
		}),
	};
}

// ------------------------------------------------------------------- cache
//
// Thirty seconds, per pod, and cleared on this pod the moment a webhook
// changes the record. A plan change reaching other pods half a minute late is
// fine for a limit; it is not a security boundary measured in seconds.

const CACHE_MS = 30_000;
const cache = new Map<string, { record: OrganisationPlan | null; at: number }>();

export function invalidatePlanCache(organisationId?: string) {
	if (organisationId) cache.delete(organisationId);
	else cache.clear();
}

export async function getPlanRecord(organisationId: string): Promise<OrganisationPlan | null> {
	const hit = cache.get(organisationId);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.record;
	const record = await prisma.organisationPlan.findUnique({ where: { organisationId } });
	cache.set(organisationId, { record, at: Date.now() });
	return record;
}

/** A new organisation's record. Personal until Base316 says it has paid. */
export async function createPlanRecord(organisationId: string, plan: PlanKey = "personal") {
	const record = await prisma.organisationPlan.upsert({
		where: { organisationId },
		create: { organisationId, plan, status: "active", lastActivityAt: new Date() },
		update: {},
	});
	invalidatePlanCache(organisationId);
	return record;
}

// --------------------------------------------------------- from Base316

/**
 * The subscription that decides the plan: the newest one that has not ended.
 * SHIELD: product modules — never an add-on subscription (a module SKU sold
 * beside the plan), which only adds modules.
 */
export function currentSubscription(subscriptions: Base316Subscription[]): Base316Subscription | null {
	const live = subscriptions
		.filter((s) => planStatusFor(s.status) !== "canceled" && !isAddOnKey(s.planVersion?.plan?.key))
		.sort((a, b) => Date.parse(b.createdAt || "") - Date.parse(a.createdAt || ""));
	return live[0] ?? null;
}

/** Statuses an add-on counts in: what has been paid for, dunning included. */
const LIVE_ADD_ON: PlanStatus[] = ["active", "trialing", "past_due"];

/**
 * SHIELD: product modules — the add-on subscriptions that count now: module
 * SKUs (`addon_`). SHIELD: plans (SaaS) — never a quantity or module add-on (`extra_`):
 * those are Base316 addons on the one subscription, counted by Base316 in the
 * customer's effective entitlements, not tracked here by subscription.
 */
export function liveAddOns(subscriptions: Base316Subscription[]): PlanAddOn[] {
	return subscriptions
		.filter(
			(s) =>
				isAddOnKey(s.planVersion?.plan?.key) &&
				!isSaasExtraKey(s.planVersion?.plan?.key) &&
				LIVE_ADD_ON.includes(planStatusFor(s.status))
		)
		.map((s) => ({
			key: (s.planVersion?.plan?.key || "").trim().toLowerCase(),
			subscriptionId: s.id,
			quantity: Number.isInteger(s.quantity) ? s.quantity : null,
			status: planStatusFor(s.status),
			currentPeriodEnd: s.currentPeriodEnd || null,
		}))
		.sort((a, b) => a.key.localeCompare(b.key));
}

/** SHIELD: product modules — record the live add-ons, leaving the plan as it is. */
export async function applyAddOns(organisationId: string, addOns: PlanAddOn[]): Promise<OrganisationPlan> {
	const value = addOns as unknown as Prisma.InputJsonValue;
	const record = await prisma.organisationPlan.upsert({
		where: { organisationId },
		create: { organisationId, plan: "personal", status: "active", addOns: value, lastActivityAt: new Date() },
		update: { addOns: value },
	});
	invalidatePlanCache(organisationId);
	return record;
}

const dateOrNull = (value: string | null | undefined) => {
	if (!value) return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Write a subscription's state into the record.
 *
 * `eventAt` is when the Base316 event was raised. Deliveries retry and can
 * arrive out of order, so an event older than the last one applied is
 * skipped — but the state written is always the subscription as Base316 holds
 * it *now* (fetched by the caller), so even a skipped event loses nothing.
 */
export async function applySubscription(
	organisationId: string,
	subscription: Base316Subscription | null,
	eventAt: Date = new Date()
): Promise<{ applied: boolean; record: OrganisationPlan | null; previous: OrganisationPlan | null }> {
	const previous = await prisma.organisationPlan.findUnique({ where: { organisationId } });
	if (previous?.lastEventAt && previous.lastEventAt > eventAt) {
		return { applied: false, record: previous, previous };
	}

	const status = subscription ? planStatusFor(subscription.status) : "canceled";
	const planKey = subscription?.planVersion?.plan?.key ?? null;
	const plan: PlanKey = subscription
		? planForBase316Key(planKey)
		: isPlanKey(previous?.plan)
			? previous.plan
			: "personal";

	const data = {
		plan,
		status: subscription ? status : previous ? "canceled" : "active",
		seats: subscription && Number.isInteger(subscription.quantity) ? subscription.quantity : null,
		currentPeriodEnd: dateOrNull(subscription?.currentPeriodEnd),
		trialEndsAt: dateOrNull(subscription?.trialEndsAt),
		cancelAtPeriodEnd: Boolean(subscription?.cancelAtPeriodEnd),
		base316SubscriptionId: subscription?.id ?? previous?.base316SubscriptionId ?? null,
		base316PlanVersionId: subscription?.planVersionId ?? previous?.base316PlanVersionId ?? null,
		base316PlanKey: planKey ?? previous?.base316PlanKey ?? null,
		// SHIELD: product modules — kept with the key it decides about.
		base316SubscriptionCreatedAt: subscription
			? dateOrNull(subscription.createdAt)
			: previous?.base316SubscriptionCreatedAt ?? null,
		base316CustomerId: subscription?.customerId ?? previous?.base316CustomerId ?? null,
		// SHIELD: cloud marketplaces — a cloud's name only; Base316's own billing is null.
		billedThrough: subscription ? (["AWS", "AZURE", "GCP"].includes(subscription.billedThrough ?? "") ? (subscription.billedThrough as string) : null) : (previous?.billedThrough ?? null),
		lastEventAt: eventAt,
		// SHIELD: plans (SaaS) — allowances read for another plan version are not
		// this one's: cleared, so the tier's defaults apply until
		// refreshEffectiveLimits reads the new version's.
		...(saasTierOf(planKey) && subscription?.planVersionId === previous?.base316PlanVersionId
			? {}
			: { effectiveLimits: Prisma.DbNull }),
	};

	const record = await prisma.organisationPlan.upsert({
		where: { organisationId },
		create: { organisationId, ...data, lastActivityAt: new Date() },
		update: data,
	});
	invalidatePlanCache(organisationId);
	return { applied: true, record, previous };
}

// ------------------------------------------------ SaaS effective allowances
//
// SHIELD: plans (SaaS base + add-ons). Base316 holds the included amounts and
// the add-ons (addons on the one subscription, Base316 #325), and adds them up
// itself: the customer's effective entitlements are the plan's plus every
// attached addon's (limitPerUnit × quantity). They are read when the
// subscription or its addons change and stored on the record; the limit
// checks read the stored copy. Base316 not answering keeps what was stored
// (or the tier's defaults), and is logged.

const LIVE_STATUSES: PlanStatus[] = ["active", "trialing", "past_due"];

/**
 * Read the effective allowances from Base316 and store them. Does nothing
 * (and asks nothing about entitlements) when the plan is not a live SaaS
 * tier. Throws when Base316 cannot be read; says whether it wrote.
 */
export async function readEffectiveLimits(
	organisationId: string,
	customerId: string,
	subscriptions?: Base316Subscription[]
): Promise<boolean> {
	const base = currentSubscription(subscriptions ?? (await listSubscriptions(customerId)));
	const terms = saasTierOf(base?.planVersion?.plan?.key);
	const tier = terms?.tier;
	if (!base || !tier || !LIVE_STATUSES.includes(planStatusFor(base.status))) return false;
	const rows = await customerEntitlements(customerId);
	// Evaluated against another plan version (a change landed in between):
	// not this subscription's, so nothing is stored; the next event reads again.
	const evaluatedVersion = rows.find((row) => row.source?.plan?.planVersionId)?.source?.plan?.planVersionId;
	if (evaluatedVersion && evaluatedVersion !== base.planVersionId) {
		throw new Error(`entitlements were evaluated for plan version ${evaluatedVersion}, not ${base.planVersionId}`);
	}
	// SHIELD: four-pillar billing — an annual version's metered allowances are a year's.
	// SHIELD: security-first pricing — the catalog's defaults where Base316 grants nothing.
	const allowances = allowancesFromEntitlements(tier, rows, terms?.interval ?? "monthly", terms?.catalog ?? "legacy");
	// SHIELD: plans (SaaS module add-ons) — and the modules the addons grant.
	const addOnModules = addOnModulesFromEntitlements(rows);
	// SHIELD: four-pillar billing — whether the version prices usage (prepaid spans and logs blocks are not sold on it).
	const meteredVersion = rows.some((row) => row.featureKey === SAAS_METERS.spans.feature && row.allowed === true);
	const value = { ...allowances, addOnModules, meteredVersion, computedAt: new Date().toISOString() } as unknown as Prisma.InputJsonValue;
	await prisma.organisationPlan.updateMany({ where: { organisationId }, data: { effectiveLimits: value } });
	invalidatePlanCache(organisationId);
	return true;
}

/** readEffectiveLimits that never throws: a failure keeps the stored allowances and is logged. */
export async function refreshEffectiveLimits(
	organisationId: string,
	customerId: string | null | undefined,
	subscriptions?: Base316Subscription[]
): Promise<boolean> {
	if (!usesBase316() || !customerId) return false;
	try {
		return await readEffectiveLimits(organisationId, customerId, subscriptions);
	} catch (error) {
		console.error(
			`Allowances for organization ${organisationId} could not be read from Base316; keeping the stored ones: ${
				error instanceof Error ? error.message : String(error)
			}`
		);
		return false;
	}
}

/**
 * Fill or refresh the record from Base316: the customer by our organisation
 * id, then its current subscription. No subscription means Personal.
 *
 * Returns null when Base316 cannot be asked — not configured, or not
 * answering — so the caller decides what an unknown plan means.
 */
export async function syncPlanFromBase316(organisationId: string): Promise<OrganisationPlan | null> {
	if (!usesBase316()) return null;
	try {
		const customer = await customerByExternalId(organisationId);
		if (!customer) return createPlanRecord(organisationId);
		const subscriptions = await listSubscriptions(customer.id);
		const subscription = currentSubscription(subscriptions);
		// SHIELD: product modules — the add-ons are written with the plan.
		const addOns = liveAddOns(subscriptions);
		if (!subscription) {
			const existing = await prisma.organisationPlan.findUnique({ where: { organisationId } });
			if (existing || addOns.length) return applyAddOns(organisationId, addOns);
			return createPlanRecord(organisationId);
		}
		await applyAddOns(organisationId, addOns);
		const applied = (await applySubscription(organisationId, subscription)).record;
		// SHIELD: plans (SaaS) — then the allowances Base316 gives it.
		if (await refreshEffectiveLimits(organisationId, customer.id, subscriptions)) {
			return (await prisma.organisationPlan.findUnique({ where: { organisationId } })) ?? applied;
		}
		return applied;
	} catch (error) {
		console.error(
			`Plan for organization ${organisationId} could not be read from Base316: ${
				error instanceof Error ? error.message : String(error)
			}`
		);
		return null;
	}
}

/** The record, filled from Base316 when missing. Null only when neither can answer. */
export async function resolvePlanRecord(organisationId: string): Promise<OrganisationPlan | null> {
	const record = await getPlanRecord(organisationId);
	if (record) return record;
	const synced = await syncPlanFromBase316(organisationId);
	if (synced) cache.set(organisationId, { record: synced, at: Date.now() });
	return synced;
}

export async function planSnapshot(organisationId: string): Promise<PlanSnapshot | null> {
	const record = await resolvePlanRecord(organisationId);
	return record ? snapshotOf(record) : null;
}

// ---------------------------------------------------------------- activity

const ACTIVITY_RESOLUTION_MS = 60 * 60 * 1000;
const lastTouched = new Map<string, number>();

/**
 * Note that somebody used the organisation, for idle cleanup. At most once an
 * hour per organisation per pod; never throws.
 */
export async function touchOrganisationActivity(organisationId: string | null | undefined): Promise<void> {
	if (!organisationId || !usesBase316()) return;
	const last = lastTouched.get(organisationId);
	if (last && Date.now() - last < ACTIVITY_RESOLUTION_MS) return;
	lastTouched.set(organisationId, Date.now());
	await prisma.organisationPlan
		.updateMany({ where: { organisationId }, data: { lastActivityAt: new Date(), idleWarnedAt: null } })
		.catch(() => undefined);
}

/** Test hook. */
export function resetPlanRecordState() {
	cache.clear();
	lastTouched.clear();
}
