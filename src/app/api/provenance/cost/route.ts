import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { costPerOutcome, parseProvenanceWindow } from "@/lib/platform/provenance/queries";
import { provenanceReadFailed, provenanceTenant } from "@/lib/platform/provenance/routes";

export const dynamic = "force-dynamic";

// GET /api/provenance/cost?start&end
//
// SHIELD: activity provenance — the cost of autonomy for a window: per
// successful action, per session outcome, per merged pull request, and what
// failed or denied actions cost.

async function GETHandler(request: Request) {
	const [windowErr, window] = parseProvenanceWindow(new URL(request.url).searchParams);
	if (windowErr || !window) return Response.json({ err: windowErr }, { status: 400 });
	const tenant = await provenanceTenant(request);
	if ("response" in tenant) return tenant.response;
	try {
		return Response.json({ data: await costPerOutcome(tenant.tenantId, window) }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		return provenanceReadFailed(err);
	}
}

export const GET = withAccessLog("provenance.cost.read", withRouteAccess("provenance.read", GETHandler, { requireDbConfig: true }));
