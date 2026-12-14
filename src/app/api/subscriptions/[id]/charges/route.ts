import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { ChargeInput, addCharge, parseCharge } from "@/lib/platform/collector/subscriptions";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// Records a one-off charge on a subscription: extra usage bought after a
// plan's limit ran out, or a top-up. No vendor reports these anywhere
// Shield360 can read, so they are entered from the vendor's receipt.

async function POSTHandler(request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: ChargeInput;
	try {
		body = (await request.json()) as ChargeInput;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object") {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}

	const parsed = parseCharge(body);
	if ("error" in parsed) return Response.json({ err: parsed.error }, { status: 400 });

	const charge = await addCharge(session.databaseConfigId, context.params.id, parsed, session.userId);
	if (!charge) {
		return Response.json({ err: m.OPERATION_FAILED }, { status: 404 });
	}
	return Response.json({ charge });
}

export const POST = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("costs.manage", POSTHandler)
));
