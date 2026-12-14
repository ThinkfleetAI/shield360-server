import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { fairUseView } from "@/lib/billing/fair-use";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: hosted fair use.
// GET /api/billing/fair-use — this month's usage of what the hosted plan
// includes (AI on Shield360's own model, Rex messages, telemetry spans)
// against its allowances, for Settings → Billing. The organisation is the
// caller's current one; an id in the request is not read. Outside the hosted
// SaaS it answers { data: null }.

async function GETHandler(request: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	if (!principal.organisationId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403 });
	try {
		const data = await fairUseView(principal.organisationId);
		return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
	} catch {
		return Response.json({ err: m.FAIR_USE_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("billing.read", GETHandler, { organisationWide: true });
