import { withRouteAccess } from "@/lib/access/route-access";
import {
	addOnCaller,
	addOnKeyFrom,
	attachmentIdFrom,
	invalidAddOn,
	invalidQuantity,
	paidTier,
	quantityOrRefusal,
	refusalResponse,
	unreachable,
} from "@/lib/base316/addon-route";
import getMessage from "@/constants/messages";
import { previewAddOn, validAddOnQuantity, type AddOnTarget } from "@/lib/base316/purchase";

export const dynamic = "force-dynamic";

// SHIELD: plans (SaaS base + add-ons) — GET /api/billing/addons/preview
// ?addonKey=extra_…|attachmentId=subadd_…&quantity=N: what buying, resizing or
// removing (quantity 0, an attachment only) an add-on would charge now and
// from the next period, as Base316 previews it. Writes nothing; the Billing
// page shows it before the person confirms.

async function GETHandler(request: Request) {
	const m = getMessage();
	const query = new URL(request.url).searchParams;
	const rawKey = query.get("addonKey");
	const rawAttachment = query.get("attachmentId");
	let target: AddOnTarget;
	if (rawAttachment !== null) {
		const attachmentId = attachmentIdFrom(rawAttachment);
		if (!attachmentId || rawKey !== null) return invalidAddOn();
		target = { attachmentId };
	} else {
		const addonKey = addOnKeyFrom(rawKey);
		if (!addonKey) return invalidAddOn();
		target = { addonKey };
	}
	const raw = query.get("quantity");
	const quantity = raw !== null && /^\d{1,7}$/.test(raw) ? Number(raw) : NaN;
	// A removal (0) is previewed on what the subscription carries, never on a new add-on.
	if ("addonKey" in target) {
		// SHIELD: plans (SaaS module add-ons) — a new module add-on only at quantity 1.
		const checked = quantityOrRefusal(target.addonKey, quantity);
		if (checked instanceof Response) return checked;
	} else if (!validAddOnQuantity(quantity, { allowZero: true })) return invalidQuantity();

	const who = await addOnCaller();
	if (!who.ok) return who.response;
	if (!paidTier(who.caller.tier)) {
		return Response.json({ err: m.BILLING_ADD_ON_NEEDS_PAID_PLAN, code: "addon_needs_paid_plan" }, { status: 409 });
	}
	try {
		const outcome = await previewAddOn({ token: who.caller.token, tenant: who.caller.tenant, target, quantity });
		if (outcome.status === "refused") return refusalResponse(outcome);
		return Response.json({ data: outcome });
	} catch (err) {
		return unreachable(err);
	}
}

export const GET = withRouteAccess("billing.manage", GETHandler, { organisationWide: true });
