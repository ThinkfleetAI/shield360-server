import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/auth";
import getMessage from "@/constants/messages";
import { usesBase316 } from "@/lib/base316/config";
import { getPlanRecord, liveSaasTier } from "@/lib/base316/plan-record";
import {
	PREPAID_BLOCK_ADD_ONS,
	SAAS_ADD_ON_MAX_QUANTITY,
	SAAS_MODULE_ADD_ONS,
	bundleConflicts,
	isSaasExtraKey,
	readStoredMetered,
	saasAddOnOf,
	saasModuleAddOnOf,
	type SaasModuleAddOn,
	type SaasTier,
	// SHIELD: security-first pricing.
	isPluginKey,
	saasCatalogOf,
	type SaasCatalog,
} from "@/lib/base316/plans";
import { ATTACHMENT_ID, addOnQuantityFor, isModuleOffer, listAddOns, type AddOnOutcome } from "@/lib/base316/purchase";
import { getCurrentOrganisation } from "@/lib/organisation";
import { consoleLog } from "@/utils/log";

// SHIELD: plans (SaaS base + add-ons) — what the /api/billing/addons routes
// share: who is asking (their Base316 session and the organisation's own
// Base316 tenant) and how Base316's refusals are answered.

export type AddOnCaller = {
	token: string;
	tenant: string;
	tier: SaasTier | null;
	currentPeriodEnd: Date | null;
	/** SHIELD: four-pillar billing — the subscription is on a metered plan version (no prepaid spans or logs blocks). */
	metered?: boolean;
	/** SHIELD: security-first pricing — the catalog of the live plan. */
	catalog?: SaasCatalog;
};

/** The caller, or the response that refuses them. */
export async function addOnCaller(): Promise<{ ok: true; caller: AddOnCaller } | { ok: false; response: Response }> {
	const m = getMessage();
	if (!usesBase316()) return { ok: false, response: Response.json({ err: m.MALFORMED_INPUTS }, { status: 404 }) };
	const [session, organisation] = await Promise.all([
		getServerSession(authOptions).catch(() => null),
		getCurrentOrganisation().catch(() => null),
	]);
	const token = (session as { base316Token?: string } | null)?.base316Token;
	if (!token) return { ok: false, response: Response.json({ err: m.BILLING_PURCHASE_SIGN_IN_AGAIN }, { status: 401 }) };
	// Only the organisation's own Base316 tenant: without one, the person's
	// own (oldest) account would be the one billed (lib/base316/billing-account).
	const record = organisation ? await getPlanRecord(organisation.id).catch(() => null) : null;
	const tenant = record?.base316OrganizationId;
	if (!record || !tenant) return { ok: false, response: Response.json({ err: m.BILLING_PURCHASE_NO_TENANT }, { status: 409 }) };
	const tier = liveSaasTier(record);
	return {
		ok: true,
		caller: { token, tenant, tier, currentPeriodEnd: record.currentPeriodEnd ?? null, metered: tier ? readStoredMetered(record.effectiveLimits) : false, catalog: saasCatalogOf(record.base316PlanKey, record.createdAt ?? null) },
	};
}

export const paidTier = (tier: SaasTier | null) => tier === "team" || tier === "business";

/**
 * SHIELD: security-first pricing — whether the caller may see and change
 * add-ons at all: a paid tier, or any live security plan (Free included),
 * where only the plugins are on sale.
 */
export const addOnsOpen = (caller: Pick<AddOnCaller, "tier" | "catalog">) => paidTier(caller.tier) || (caller.catalog === "security" && caller.tier !== null);

/** SHIELD: security-first pricing — whether buying `addonKey` is open to the caller: anything on a paid tier, only plugins on the security Free. */
export const addOnOpenFor = (caller: Pick<AddOnCaller, "tier" | "catalog">, addonKey: string | null) =>
	paidTier(caller.tier) || (caller.catalog === "security" && caller.tier !== null && (addonKey === null || isPluginKey(addonKey)));

/** Where the Billing page lets a person add a card (the subscription panel). */
export const PAYMENT_METHOD_ANCHOR = "#billing-payment-method";

/** Refusals that mean the deployment is not set up, not that the buyer did something wrong: logged. */
const SETUP_REFUSALS = new Set(["no_customer", "currency_mismatch", "http_500", "http_502", "http_503"]);

/**
 * Base316's refusal, answered with a message the person can act on: 402 no
 * card (with where to add one), 409 already attached (with the attachment, so
 * the page offers a quantity change), 400 a bad quantity, 404 an add-on that
 * is not on sale, 403 billed by a parent, else 409.
 */
export function refusalResponse(outcome: Extract<AddOnOutcome, { status: "refused" }>): Response {
	const m = getMessage();
	if (SETUP_REFUSALS.has(outcome.code)) {
		consoleLog(`Billing add-on refused by Base316 (${outcome.code})${outcome.fix ? `: ${outcome.fix.slice(0, 300)}` : ""}`);
	}
	const err = m.BILLING_ADD_ON_REFUSED[outcome.code] ?? m.BILLING_ADD_ON_REFUSED_OTHER(outcome.code);
	const status =
		outcome.code === "no_payment_method"
			? 402
			: outcome.code === "invalid_quantity" || outcome.code === "addon_required"
				? 400
				: outcome.code === "addon_not_found"
					? 404
					: outcome.code === "billed_by_parent"
						? 403
						: outcome.code === "http_401"
							? 401
							: 409;
	return Response.json(
		{
			err,
			code: outcome.code,
			...(outcome.code === "no_payment_method" ? { paymentMethodUrl: `/settings/billing${PAYMENT_METHOD_ANCHOR}` } : {}),
			...(outcome.code === "already_attached" && outcome.attachmentId ? { attachmentId: outcome.attachmentId } : {}),
		},
		{ status }
	);
}

/**
 * A Shield360 add-on key (`extra_<add-on>_<interval>`), normalised, or null.
 * SHIELD: plans (SaaS module add-ons) — a quantity or a module add-on.
 */
export function addOnKeyFrom(value: unknown): string | null {
	if (typeof value !== "string" || value.length > 64) return null;
	const key = value.trim().toLowerCase();
	return isSaasExtraKey(key) ? key : null;
}

/** SHIELD: plans (SaaS module add-ons) — a module add-on asked for at a quantity other than 1. */
export const invalidModuleQuantity = () =>
	Response.json({ err: getMessage().BILLING_MODULE_ADD_ON_QUANTITY, code: "invalid_quantity" }, { status: 400 });

/** The quantity a new add-on is bought or previewed at, or the response refusing it. */
export function quantityOrRefusal(addonKey: string, value: unknown): number | Response {
	const quantity = addOnQuantityFor(addonKey, value);
	if (quantity !== null) return quantity;
	return saasModuleAddOnOf(addonKey) ? invalidModuleQuantity() : invalidQuantity();
}

/** A Base316 attachment id of the right shape, or null. */
export const attachmentIdFrom = (value: unknown) => (typeof value === "string" && ATTACHMENT_ID.test(value) ? value : null);

export const invalidAddOn = () => Response.json({ err: getMessage().BILLING_ADD_ON_INVALID, code: "addon_required" }, { status: 400 });

export const invalidQuantity = () =>
	Response.json(
		{ err: getMessage().BILLING_PURCHASE_INVALID_QUANTITY(SAAS_ADD_ON_MAX_QUANTITY), code: "invalid_quantity" },
		{ status: 400 }
	);

export function unreachable(err: unknown): Response {
	consoleLog(`Billing add-ons could not reach Base316: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: getMessage().BILLING_PURCHASE_UNAVAILABLE }, { status: 502 });
}

/**
 * SHIELD: four-pillar billing — the All-four bundle and a single pillar are
 * never held together (Base316 does not stop it): buying one while holding
 * the other is refused with 409 `bundle_conflict`, naming the add-ons in the
 * way, so the page offers to swap (remove those, then buy). Null: go ahead.
 */
export async function bundleConflictResponse(caller: { token: string; tenant: string }, addonKey: string): Promise<Response | null> {
	const wanted = saasModuleAddOnOf(addonKey);
	if (!wanted) return null;
	const outcome = await listAddOns(caller);
	if (outcome.status !== "ok") return null;
	const held = outcome.list.addOns.filter((offer) => offer.attachment && isModuleOffer(offer)).map((offer) => (offer as { addOn: SaasModuleAddOn }).addOn);
	const conflicts = bundleConflicts(wanted.addOn, held);
	if (!conflicts.length) return null;
	const m = getMessage();
	return Response.json(
		{
			err: m.BILLING_BUNDLE_CONFLICT(SAAS_MODULE_ADD_ONS[wanted.addOn].name, conflicts.map((c) => SAAS_MODULE_ADD_ONS[c].name)),
			code: "bundle_conflict",
			conflicts,
			attachmentIds: outcome.list.addOns
				.filter((offer) => offer.attachment && isModuleOffer(offer) && conflicts.includes((offer as { addOn: SaasModuleAddOn }).addOn))
				.map((offer) => offer.attachment!.id),
		},
		{ status: 409 }
	);
}

/** SHIELD: four-pillar billing — whether an add-on is a prepaid block not sold on a metered plan version. Pure. */
export function isPrepaidBlock(addonKey: string): boolean {
	const terms = saasAddOnOf(addonKey);
	return Boolean(terms && PREPAID_BLOCK_ADD_ONS.includes(terms.addOn));
}

/**
 * SHIELD: four-pillar billing (OWNER 2026-11-18) — prepaid spans and logs
 * blocks are not sold on a metered plan version (usage is billed per unit
 * there): buying one is refused with 409 `prepaid_not_on_metered`. Holders on
 * the older versions keep theirs.
 */
export function prepaidRefusal(caller: Pick<AddOnCaller, "metered">, addonKey: string): Response | null {
	if (!caller.metered || !isPrepaidBlock(addonKey)) return null;
	return Response.json({ err: getMessage().BILLING_PREPAID_ON_METERED, code: "prepaid_not_on_metered" }, { status: 409 });
}
