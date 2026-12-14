import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { appLimitsView } from "@/lib/billing/app-limits";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: app limits (SaaS).
// GET /api/billing/app-limits — this month's production apps against the
// hosted plan's count: the apps counted and those refused at ingest, for
// Settings → Billing. The organisation is the caller's current one; an id in
// the request is not read. Outside the hosted SaaS it answers { data: null }.

async function GETHandler(request: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	if (!principal.organisationId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403 });
	try {
		const data = await appLimitsView(principal.organisationId);
		return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
	} catch {
		return Response.json({ err: m.APP_LIMITS_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("billing.read", GETHandler, { organisationWide: true });
