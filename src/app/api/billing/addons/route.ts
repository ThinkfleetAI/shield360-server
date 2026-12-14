import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import {
	addOnCaller,
	addOnKeyFrom,
	bundleConflictResponse,
	isPrepaidBlock,
	prepaidRefusal,
	attachmentIdFrom,
	invalidAddOn,
	invalidQuantity,
	paidTier,
	addOnOpenFor,
	addOnsOpen,
	quantityOrRefusal,
	refusalResponse,
	unreachable,
} from "@/lib/base316/addon-route";
import {
	attachAddOn,
	listAddOns,
	removeAddOn,
	setAddOnQuantity,
	validAddOnQuantity,
	type AddOnOutcome,
} from "@/lib/base316/purchase";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: plans (SaaS base + add-ons) — the extras on Settings → Billing, as
// Base316 addons on the organisation's one subscription (Base316 #325),
// bought by the signed-in person on Base316's /v1/me routes
// (lib/base316/purchase.ts):
//
//   GET    /api/billing/addons                                 attached + available
//   POST   /api/billing/addons   { addonKey, quantity? }       buy (quantity default 1)
//   PATCH  /api/billing/addons   { attachmentId, quantity }    more now, fewer at period end
//   DELETE /api/billing/addons   { attachmentId }              remove at period end
//
// Prices: GET /api/billing/addons/preview. Only Shield360's `extra_` add-on
// keys are accepted (quantity and, SHIELD: module add-ons, bought at
// quantity 1 and priced flat), on a paid SaaS tier; attachment ids are checked for
// shape here and looked up on the session's own subscription by Base316.
// Base-plan changes stay on /api/billing/purchase. Answers { data } or
// { err, code }.

async function GETHandler() {
	const who = await addOnCaller();
	if (!who.ok) return who.response;
	const { caller } = who;
	const currentPeriodEnd = caller.currentPeriodEnd ? caller.currentPeriodEnd.toISOString() : null;
	// SHIELD: security-first pricing — the security Free lists its plugins too.
	if (!addOnsOpen(caller)) return Response.json({ data: { subscriptionId: null, addOns: [], currentPeriodEnd, paid: false } });
	try {
		const outcome = await listAddOns(caller);
		if (outcome.status === "refused") {
			return refusalResponse({ status: "refused", code: outcome.code, httpStatus: outcome.httpStatus });
		}
		// SHIELD: four-pillar billing — a metered version is not offered prepaid blocks (one already held still shows).
		const addOns = caller.metered ? outcome.list.addOns.filter((offer) => offer.attachment || !isPrepaidBlock(offer.key)) : outcome.list.addOns;
		return Response.json({ data: { ...outcome.list, addOns, currentPeriodEnd, paid: paidTier(caller.tier) } });
	} catch (err) {
		return unreachable(err);
	}
}

type Body = { addonKey?: unknown; attachmentId?: unknown; quantity?: unknown };
type Caller = { token: string; tenant: string };

/**
 * One add-on change: the body is parsed and checked first (a malformed
 * request never reaches Base316), then the caller and their plan, then
 * Base316, whose refusal is answered in words (refusalResponse).
 */
function change<T>(
	check: (body: Body) => T | Response,
	act: (input: T & Caller) => Promise<AddOnOutcome>,
	// SHIELD: four-pillar billing — a refusal Shield360 itself owes before Base316 is asked.
	guard?: (input: T & Caller & { metered?: boolean }) => Promise<Response | null>
) {
	return async (request: Request) => {
		const m = getMessage();
		const parsed = await parseJsonBody<Body>(request, m.MALFORMED_INPUTS);
		if (!parsed.ok) return parsed.response;
		const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? parsed.data : null;
		if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
		const input = check(body);
		if (input instanceof Response) return input;

		const who = await addOnCaller();
		if (!who.ok) return who.response;
		// SHIELD: security-first pricing — plugins are on sale on the security Free too; everything else needs Team or Business.
		const wanted = (input as { addonKey?: unknown }).addonKey;
		if (!addOnOpenFor(who.caller, typeof wanted === "string" ? wanted : null)) {
			return Response.json({ err: m.BILLING_ADD_ON_NEEDS_PAID_PLAN, code: "addon_needs_paid_plan" }, { status: 409 });
		}
		let outcome: AddOnOutcome;
		try {
			const refused = guard ? await guard({ ...input, token: who.caller.token, tenant: who.caller.tenant, metered: who.caller.metered }) : null;
			if (refused) return refused;
			outcome = await act({ ...input, token: who.caller.token, tenant: who.caller.tenant });
		} catch (err) {
			return unreachable(err);
		}
		if (outcome.status === "refused") return refusalResponse(outcome);
		return Response.json({ data: outcome });
	};
}

const POSTHandler = change(
	(body) => {
		const addonKey = addOnKeyFrom(body.addonKey);
		if (!addonKey) return invalidAddOn();
		// SHIELD: plans (SaaS module add-ons) — a module add-on only at quantity 1.
		const quantity = quantityOrRefusal(addonKey, body.quantity === undefined ? 1 : body.quantity);
		return quantity instanceof Response ? quantity : { addonKey, quantity };
	},
	attachAddOn,
	// SHIELD: four-pillar billing — no prepaid blocks on a metered version; the bundle never beside a pillar.
	async (input) => prepaidRefusal(input, input.addonKey) ?? (await bundleConflictResponse(input, input.addonKey))
);

const PATCHHandler = change(
	(body) => {
		const attachmentId = attachmentIdFrom(body.attachmentId);
		if (!attachmentId) return invalidAddOn();
		return validAddOnQuantity(body.quantity) ? { attachmentId, quantity: body.quantity } : invalidQuantity();
	},
	setAddOnQuantity
);

const DELETEHandler = change((body) => {
	const attachmentId = attachmentIdFrom(body.attachmentId);
	return attachmentId ? { attachmentId } : invalidAddOn();
}, removeAddOn);

export const GET = withRouteAccess("billing.read", GETHandler, { organisationWide: true });
export const POST = withAudit(withRouteAccess("billing.manage", POSTHandler, { organisationWide: true }));
export const PATCH = withAudit(withRouteAccess("billing.manage", PATCHHandler, { organisationWide: true }));
export const DELETE = withAudit(withRouteAccess("billing.manage", DELETEHandler, { organisationWide: true }));
