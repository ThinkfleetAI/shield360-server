import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import {
	listOpenShellDecisions,
	openShellSummary,
	parseOpenShellFilters,
	parseOpenShellWindow,
} from "@/lib/platform/openshell/queries";
import { provenanceTenant } from "@/lib/platform/provenance/routes";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/openshell/decisions?start&end&decision&class&sandbox&destination&policy&limit
//
// SHIELD: NVIDIA OpenShell — the policy decisions of agent sandboxes, newest
// first, with counts, for the caller's project database (a session's current
// one, or an API key's own; never taken from the parameters). They are agent
// activity, so reading them takes the same access as activity provenance,
// and is recorded as data access.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const [windowErr, window] = parseOpenShellWindow(params);
	if (windowErr || !window) return Response.json({ err: windowErr }, { status: 400 });
	const tenant = await provenanceTenant(request);
	if ("response" in tenant) return tenant.response;
	const filters = parseOpenShellFilters(params);
	try {
		const [rows, summary] = await Promise.all([
			listOpenShellDecisions(tenant.tenantId, window, filters, Number(params.get("limit")) || undefined),
			openShellSummary(tenant.tenantId, window, filters),
		]);
		return Response.json({ data: { rows, summary } }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		consoleLog(`OpenShell decisions read failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().OPENSHELL_DECISIONS_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withAccessLog("openshell.decisions.read", withRouteAccess("provenance.read", GETHandler, { requireDbConfig: true }));
