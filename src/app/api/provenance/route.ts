import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { listProvenance, parseProvenanceFilters, parseProvenanceWindow, provenanceSummary } from "@/lib/platform/provenance/queries";
import { provenanceReadFailed, provenanceTenant } from "@/lib/platform/provenance/routes";
import { provenanceRecordingFor } from "@/lib/platform/provenance/setting";

export const dynamic = "force-dynamic";

// GET /api/provenance?start&end&<filters>&limit&before&summary=1
//
// SHIELD: activity provenance — the timeline of what AI agents did, newest
// first, for the caller's project database (a session's current one, or an
// API key's own). Filters: agent, model, person, host, actionType, target,
// privilege, result, policyDecision, source, sessionId, cloudProvider,
// approved, minCostUsd, all. Recorded as data access. `recording` is false
// when the deployment has recording switched off (PROVENANCE_ENABLED=false)
// or the organisation does not record it (ProvenanceSetting).

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const [windowErr, window] = parseProvenanceWindow(params);
	if (windowErr || !window) return Response.json({ err: windowErr }, { status: 400 });
	const tenant = await provenanceTenant(request);
	if ("response" in tenant) return tenant.response;
	const filters = parseProvenanceFilters(params);
	try {
		const [page, summary, recording] = await Promise.all([
			listProvenance(tenant.tenantId, window, filters, { limit: Number(params.get("limit")) || undefined, before: params.get("before") || undefined }),
			params.get("summary") === "1" ? provenanceSummary(tenant.tenantId, window, filters) : Promise.resolve(undefined),
			provenanceRecordingFor(tenant.tenantId).catch(() => false),
		]);
		return Response.json({ data: { ...page, ...(summary ? { summary } : {}), recording } }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		return provenanceReadFailed(err);
	}
}

export const GET = withAccessLog("provenance.read", withRouteAccess("provenance.read", GETHandler, { requireDbConfig: true }));
