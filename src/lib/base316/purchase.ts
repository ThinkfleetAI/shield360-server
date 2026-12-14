import { base316Config } from "@/lib/base316/config";
import {
	SAAS_ADD_ON_MAX_QUANTITY,
	SAAS_ALLOWANCE_FEATURES,
	SAAS_ADD_ONS,
	saasAddOnOf,
	type BillingInterval,
	type SaasAddOn,
	// SHIELD: plans (SaaS module add-ons).
	SAAS_MODULE_ADD_ONS,
	SAAS_MODULE_ADD_ON_QUANTITY,
	saasModuleAddOnOf,
	type SaasModuleAddOn,
} from "@/lib/base316/plans";
import type { ModuleId } from "@/lib/modules/catalog";

// SHIELD: plans — buying a plan from Settings → Billing, as the signed-in
// person, on the organisation's own Base316 tenant.
//
// Base316's PricingTable does this in the browser, but two things go wrong
// there: checkout returns to whatever the address bar holds, which Base316
// matches against its allow-list exactly (any query string or fragment is
// refused), and Base316's /me routes answer a refusal as { error: "<code>" },
// which @base316/sdk reads as no code at all ("Request failed with 400"). So
// the same two calls are made here: the return address is always the billing
// page, and a refusal keeps its code.
//
// The calls are the browser's own (publishable key + the person's Base316
// session), never the secret key: Base316 resolves the customer from the
// session, so nothing here can buy for an organisation the person cannot.

export type PurchaseOutcome =
	| { status: "changed" }
	| { status: "scheduled"; effectiveAt: string | null }
	| { status: "checkout"; url: string }
	| { status: "refused"; code: string; fix?: string };

/** Base316 plan version ids: `pv_` and a short opaque id. */
export const PLAN_VERSION_ID = /^pv_[A-Za-z0-9]{1,64}$/;

/** Base316's answer that the account has no subscription (409) or no stored card (402): checkout instead. */
const CHECKOUT_STATUSES = new Set([402, 409]);

const TIMEOUT_MS = 10_000;

/** Where checkout returns. Base316 must list it, exactly, in the environment's allowed redirect URLs. */
export function billingReturnUrl(): string {
	const base = process.env.NEXTAUTH_URL?.replace(/\/$/, "") ?? "";
	return `${base}/settings/billing`;
}

type Answer = { ok: boolean; status: number; body: Record<string, unknown> };

async function asPerson(
	path: string,
	token: string,
	tenant: string,
	body: Record<string, unknown> | null,
	// SHIELD: plans (SaaS) — a null body is a read; DELETE removes an addon.
	options: { method?: "GET" | "POST" | "DELETE"; query?: Record<string, string> } = {}
): Promise<Answer> {
	const { apiUrl, publishableKey } = base316Config();
	const url = new URL(`${apiUrl}${path}`);
	url.searchParams.set("organization", tenant);
	for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
	const response = await fetch(url.toString(), {
		method: options.method ?? (body === null ? "GET" : "POST"),
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${publishableKey}`,
			"x-base316-session": token,
		},
		...(body === null ? {} : { body: JSON.stringify(body) }),
		cache: "no-store",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	const parsed = await response.json().catch(() => null);
	return {
		ok: response.ok,
		status: response.status,
		body: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {},
	};
}

/** The refusal's code, from either shape Base316 answers with: { error: "code" } or { error: { code } }. */
export function refusalOf(answer: Answer): { code: string; fix?: string } {
	const error = answer.body.error as unknown;
	const nested = error && typeof error === "object" ? (error as Record<string, unknown>) : null;
	const raw = typeof error === "string" ? error : typeof nested?.code === "string" ? nested.code : `http_${answer.status}`;
	const fix = typeof answer.body.fix === "string" ? answer.body.fix : typeof nested?.fix === "string" ? nested.fix : undefined;
	const code = raw.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 64) || `http_${answer.status}`;
	return fix ? { code, fix } : { code };
}

/** Only a page on Base316's own host is followed: the URL came back over the network. */
function isBase316Page(url: string): boolean {
	try {
		const target = new URL(url);
		const api = new URL(base316Config().apiUrl);
		return target.origin === api.origin;
	} catch {
		return false;
	}
}

/**
 * Change the subscription to `planVersionId`, or start checkout when there is
 * no subscription (or no card) to change.
 */
export async function purchasePlan({
	token,
	tenant,
	planVersionId,
}: {
	token: string;
	tenant: string;
	planVersionId: string;
}): Promise<PurchaseOutcome> {
	const change = await asPerson("/v1/me/subscription/change", token, tenant, { planVersionId });
	if (change.ok) {
		return change.body.scheduled === true
			? { status: "scheduled", effectiveAt: typeof change.body.effectiveAt === "string" ? change.body.effectiveAt : null }
			: { status: "changed" };
	}
	if (!CHECKOUT_STATUSES.has(change.status)) return { status: "refused", ...refusalOf(change) };

	const checkout = await asPerson("/v1/me/checkout/sessions", token, tenant, { planVersionId, returnUrl: billingReturnUrl() });
	if (!checkout.ok) return { status: "refused", ...refusalOf(checkout) };
	const url = typeof checkout.body.url === "string" ? checkout.body.url : "";
	if (!isBase316Page(url)) return { status: "refused", code: "checkout_url_unexpected" };
	return { status: "checkout", url };
}

/** The plan key a published plan version belongs to (Base316's public catalogue), or null. */
export async function publishedPlanKey(planVersionId: string): Promise<string | null> {
	const { apiUrl, publishableKey } = base316Config();
	const response = await fetch(`${apiUrl}/v1/public/plans`, {
		headers: { authorization: `Bearer ${publishableKey}` },
		cache: "no-store",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) throw new Error(`Base316 public plans: HTTP ${response.status}`);
	const body = (await response.json().catch(() => null)) as { data?: { key?: unknown; planVersionId?: unknown }[] } | null;
	const plan = (Array.isArray(body?.data) ? body!.data : []).find((p) => p?.planVersionId === planVersionId);
	return plan && typeof plan.key === "string" ? plan.key.trim().toLowerCase() : null;
}

// ------------------------------------------------------- SaaS add-ons
//
// SHIELD: plans (SaaS base + add-ons). Base316 allows one live subscription
// per customer, so the extras are Base316 addons on it (Base316 #325), bought
// and resized by the signed-in person on its /v1/me routes (publishable key +
// session; the subscription is the session's own, never named by us):
//
//   GET    /v1/me/subscription/addons                   attached + available
//   GET    /v1/me/subscription/addons/preview           ?addonKey|attachmentId&quantity
//   POST   /v1/me/subscription/addons                   { addonKey, quantity }
//   POST   /v1/me/subscription/addons/:id/quantity      { quantity }
//   DELETE /v1/me/subscription/addons/:id               removal at the period end
//
// More applies now and is charged prorated at once; fewer, or removal, waits
// for the period end (scheduledQuantity) and is never credited. Only
// Shield360's own `extra_` addon keys are offered or accepted here.
// SHIELD: plans (SaaS module add-ons) — a module add-on (Cost, Compliance,
// Security, the Governance bundle) is bought at quantity 1 only, and removed
// at the period end like any other.

/** Base316 addon attachment ids: `subadd_` and a short opaque id. */
export const ATTACHMENT_ID = /^subadd_[A-Za-z0-9]{1,64}$/;

/** Whether a quantity is one the Billing page may set: a whole number, 1 to SAAS_ADD_ON_MAX_QUANTITY (0 only for a removal preview). */
export function validAddOnQuantity(value: unknown, { allowZero = false } = {}): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= (allowZero ? 0 : 1) &&
		value <= SAAS_ADD_ON_MAX_QUANTITY
	);
}

/**
 * SHIELD: plans (SaaS module add-ons) — the quantity a new add-on may be
 * bought or previewed at: a module add-on only at 1, a quantity add-on
 * 1 to SAAS_ADD_ON_MAX_QUANTITY. Null when it may not.
 */
export function addOnQuantityFor(addonKey: string, value: unknown): number | null {
	if (saasModuleAddOnOf(addonKey)) return value === SAAS_MODULE_ADD_ON_QUANTITY ? SAAS_MODULE_ADD_ON_QUANTITY : null;
	return validAddOnQuantity(value) ? value : null;
}

/** Fields every add-on offer has. */
type OfferBase = {
	key: string;
	name: string;
	/** Per unit (a module add-on: in all), per `interval`, a decimal string. */
	amount: string;
	currency: string;
	interval: BillingInterval;
	/** On the subscription now, with its count and any decrease waiting for the period end (0: removal). */
	attachment: { id: string; quantity: number; scheduledQuantity: number | null } | null;
	/** Base316 offers it for the current plan (its planIds, interval and currency fit). */
	available: boolean;
};

/** A quantity add-on as the Billing page shows it. */
export type QuantityAddOnOffer = OfferBase & {
	kind?: "quantity";
	addOn: SaasAddOn;
	/** What one unit adds to the allowance (the addon's entitlement), else the default. */
	unitAmount: number;
};

/** SHIELD: plans (SaaS module add-ons) — a module add-on as the Billing page shows it. */
export type ModuleAddOnOffer = OfferBase & {
	kind: "module";
	addOn: SaasModuleAddOn;
	/** The modules it unlocks (plans.ts SAAS_MODULE_ADD_ONS). */
	modules: ModuleId[];
};

/** One SaaS add-on as the Billing page shows it. */
export type AddOnOffer = QuantityAddOnOffer | ModuleAddOnOffer;

export const isModuleOffer = (offer: AddOnOffer): offer is ModuleAddOnOffer => offer.kind === "module";

export type AddOnList = { subscriptionId: string | null; addOns: AddOnOffer[] };

type RawAddon = {
	id?: unknown;
	addonId?: unknown;
	key?: unknown;
	name?: unknown;
	amount?: unknown;
	currency?: unknown;
	interval?: unknown;
	quantity?: unknown;
	scheduledQuantity?: unknown;
	entitlements?: unknown;
};

const text = (value: unknown) => (typeof value === "string" ? value : null);
const whole = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

function intervalOf(value: unknown, key: string): BillingInterval {
	if (value === "YEAR") return "annual";
	if (value === "MONTH") return "monthly";
	return (saasAddOnOf(key) ?? saasModuleAddOnOf(key))?.interval ?? "monthly";
}

function unitAmountOf(addOn: SaasAddOn, entitlements: unknown): number {
	const feature = SAAS_ALLOWANCE_FEATURES[SAAS_ADD_ONS[addOn].allowance];
	const row = Array.isArray(entitlements)
		? (entitlements as { featureKey?: unknown; limit?: unknown }[]).find((e) => e && e.featureKey === feature)
		: undefined;
	const value = row && row.limit !== null && row.limit !== undefined ? Number(row.limit) : NaN;
	return Number.isFinite(value) && value > 0 ? Math.floor(value) : SAAS_ADD_ONS[addOn].unitAmount;
}

/** A Base316 addon row as an offer, or null when it is not one of Shield360's add-ons. */
function offerOf(row: RawAddon, extra: Pick<OfferBase, "attachment" | "available">): AddOnOffer | null {
	const key = text(row.key)?.trim().toLowerCase() ?? "";
	// SHIELD: plans (SaaS module add-ons).
	const moduleAddOn = saasModuleAddOnOf(key);
	if (moduleAddOn) {
		const definition = SAAS_MODULE_ADD_ONS[moduleAddOn.addOn];
		return {
			kind: "module",
			addOn: moduleAddOn.addOn,
			key,
			name: text(row.name) ?? definition.name,
			amount: text(row.amount) ?? "",
			currency: text(row.currency) ?? "USD",
			interval: intervalOf(row.interval, key),
			modules: [...definition.modules],
			...extra,
		};
	}
	const terms = saasAddOnOf(key);
	if (!terms) return null;
	return {
		kind: "quantity",
		addOn: terms.addOn,
		key,
		name: text(row.name) ?? SAAS_ADD_ONS[terms.addOn].name,
		amount: text(row.amount) ?? "",
		currency: text(row.currency) ?? "USD",
		interval: intervalOf(row.interval, key),
		unitAmount: unitAmountOf(terms.addOn, row.entitlements),
		...extra,
	};
}

/** The add-ons Base316 offers anyone (GET /v1/public/addons): the prices, before a subscription can carry one. */
export async function publicAddOns(): Promise<AddOnOffer[]> {
	const { apiUrl, publishableKey } = base316Config();
	const response = await fetch(`${apiUrl}/v1/public/addons`, {
		headers: { authorization: `Bearer ${publishableKey}` },
		cache: "no-store",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) throw new Error(`Base316 public addons: HTTP ${response.status}`);
	const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
	const rows = Array.isArray(body?.data) ? (body!.data as (RawAddon & { selfServe?: unknown })[]) : [];
	return rows
		.filter((row) => row && row.selfServe === true)
		.map((row) => offerOf(row, { attachment: null, available: false }))
		.filter((offer): offer is AddOnOffer => offer !== null);
}

export type AddOnListOutcome = { status: "ok"; list: AddOnList } | { status: "refused"; code: string; httpStatus: number };

/**
 * The add-ons on the person's subscription and the ones they can buy for its
 * plan, priced from Base316's public add-on catalogue where Base316's own
 * answer lacks a price. Only Shield360's `extra_` add-ons.
 */
export async function listAddOns({ token, tenant }: { token: string; tenant: string }): Promise<AddOnListOutcome> {
	const [answer, catalogue] = await Promise.all([
		asPerson("/v1/me/subscription/addons", token, tenant, null),
		publicAddOns().catch(() => [] as AddOnOffer[]),
	]);
	if (!answer.ok) return { status: "refused", httpStatus: answer.status, ...refusalOf(answer) };
	const priced = new Map(catalogue.map((offer) => [offer.key, offer]));
	const withPrice = (offer: AddOnOffer | null) => {
		if (!offer) return null;
		const listed = priced.get(offer.key);
		return listed && !offer.amount ? { ...offer, amount: listed.amount, currency: listed.currency } : offer;
	};
	const attached = (Array.isArray(answer.body.attached) ? (answer.body.attached as RawAddon[]) : [])
		.map((row) => {
			const id = text(row.id);
			const quantity = whole(row.quantity);
			if (!id || !ATTACHMENT_ID.test(id) || quantity === null) return null;
			return withPrice(offerOf(row, { attachment: { id, quantity, scheduledQuantity: whole(row.scheduledQuantity) }, available: true }));
		})
		.filter((offer): offer is AddOnOffer => offer !== null);
	const held = new Set(attached.map((offer) => offer.key));
	const available = (Array.isArray(answer.body.available) ? (answer.body.available as RawAddon[]) : [])
		.map((row) => withPrice(offerOf(row, { attachment: null, available: true })))
		.filter((offer): offer is AddOnOffer => offer !== null && !held.has(offer.key));
	return {
		status: "ok",
		list: { subscriptionId: text(answer.body.subscriptionId), addOns: [...attached, ...available] },
	};
}

/** What a change would charge now and from the next period, as Base316 previews it. */
export type AddOnPreview = {
	attachmentId: string | null;
	currentQuantity: number;
	quantity: number;
	direction: "increase" | "decrease" | "unchanged";
	effective: "immediately" | "period_end";
	effectiveAt: string | null;
	currency: string;
	proratedAmount: string;
	taxTotal: string;
	total: string;
	currentRecurringAmount: string;
	newRecurringAmount: string;
	currentPeriodEnd: string | null;
};

export type AddOnOutcome =
	| { status: "preview"; preview: AddOnPreview }
	| { status: "changed"; preview: AddOnPreview; invoiceId: string | null; collected: boolean }
	| { status: "refused"; code: string; httpStatus: number; attachmentId?: string; fix?: string };

function previewOf(body: Record<string, unknown>): AddOnPreview {
	const dateText = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null);
	const amount = (value: unknown) => (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? value : "0");
	const attachmentId = text(body.attachmentId);
	return {
		attachmentId: attachmentId && ATTACHMENT_ID.test(attachmentId) ? attachmentId : null,
		currentQuantity: whole(body.currentQuantity) ?? 0,
		quantity: whole(body.quantity) ?? 0,
		direction: body.direction === "increase" || body.direction === "decrease" ? body.direction : "unchanged",
		effective: body.effective === "period_end" ? "period_end" : "immediately",
		effectiveAt: dateText(body.effectiveAt),
		currency: text(body.currency) ?? "USD",
		proratedAmount: amount(body.proratedAmount),
		taxTotal: amount(body.taxTotal),
		total: amount(body.total),
		currentRecurringAmount: amount(body.currentRecurringAmount),
		newRecurringAmount: amount(body.newRecurringAmount),
		currentPeriodEnd: dateText(body.currentPeriodEnd),
	};
}

function refusedAddOn(answer: Answer): AddOnOutcome {
	const attachmentId = text(answer.body.attachmentId);
	return {
		status: "refused",
		httpStatus: answer.status,
		...refusalOf(answer),
		...(attachmentId && ATTACHMENT_ID.test(attachmentId) ? { attachmentId } : {}),
	};
}

export type AddOnTarget = { addonKey: string } | { attachmentId: string };

/** What buying, resizing or removing (`quantity` 0) an add-on would cost. Writes nothing. */
export async function previewAddOn(input: { token: string; tenant: string; target: AddOnTarget; quantity: number }): Promise<AddOnOutcome> {
	const query: Record<string, string> = { quantity: String(input.quantity) };
	if ("addonKey" in input.target) query.addonKey = input.target.addonKey;
	else query.attachmentId = input.target.attachmentId;
	const answer = await asPerson("/v1/me/subscription/addons/preview", input.token, input.tenant, null, { query });
	return answer.ok ? { status: "preview", preview: previewOf(answer.body) } : refusedAddOn(answer);
}

function changed(answer: Answer): AddOnOutcome {
	if (!answer.ok) return refusedAddOn(answer);
	return {
		status: "changed",
		preview: previewOf(answer.body),
		invoiceId: text(answer.body.invoiceId),
		collected: answer.body.collected === true,
	};
}

/** Buy an add-on: on now, the rest of the period charged at once. */
export async function attachAddOn(input: { token: string; tenant: string; addonKey: string; quantity: number }): Promise<AddOnOutcome> {
	return changed(
		await asPerson("/v1/me/subscription/addons", input.token, input.tenant, { addonKey: input.addonKey, quantity: input.quantity })
	);
}

/** Change how many: more now (charged prorated), fewer at the period end. */
export async function setAddOnQuantity(input: { token: string; tenant: string; attachmentId: string; quantity: number }): Promise<AddOnOutcome> {
	return changed(
		await asPerson(`/v1/me/subscription/addons/${encodeURIComponent(input.attachmentId)}/quantity`, input.token, input.tenant, {
			quantity: input.quantity,
		})
	);
}

/** Remove an add-on at the period end (paid for, so kept until then). */
export async function removeAddOn(input: { token: string; tenant: string; attachmentId: string }): Promise<AddOnOutcome> {
	return changed(
		await asPerson(`/v1/me/subscription/addons/${encodeURIComponent(input.attachmentId)}`, input.token, input.tenant, null, {
			method: "DELETE",
		})
	);
}
