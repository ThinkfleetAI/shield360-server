import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { pillarUsage } from "@/lib/billing/pillar-usage";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: four-pillar billing.
// GET /api/billing/pillar-usage — this month's usage per pillar against the
// plan, with the projected overage in dollars (estimated until Base316
// invoices), for Settings → Billing. The organization is the caller's current
// one; an id in the request is not read. Self-hosted answers
// { data: { mode: "self_hosted" } }: every feature is included, nothing is metered.

async function GETHandler(request: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	if (!principal.organisationId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403 });
	try {
		const data = await pillarUsage(principal.organisationId);
		return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
	} catch {
		return Response.json({ err: m.PILLAR_USAGE_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("billing.read", GETHandler, { organisationWide: true });
