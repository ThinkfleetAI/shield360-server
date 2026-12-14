import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { getProvenanceSession, isSessionId } from "@/lib/platform/provenance/queries";
import { provenanceReadFailed, provenanceTenant } from "@/lib/platform/provenance/routes";

export const dynamic = "force-dynamic";

// GET /api/provenance/session?id=<session id>
//
// SHIELD: activity provenance — one session's steps in order (its
// sub-agents' too), with the cost roll-up, the approvals given and the chain
// of delegation.

async function GETHandler(request: Request) {
	const m = getMessage();
	const id = new URL(request.url).searchParams.get("id");
	if (!isSessionId(id)) return Response.json({ err: m.PROVENANCE_INVALID_ID }, { status: 400 });
	const tenant = await provenanceTenant(request);
	if ("response" in tenant) return tenant.response;
	try {
		const data = await getProvenanceSession(tenant.tenantId, id);
		if (!data) return Response.json({ err: m.PROVENANCE_NOT_FOUND }, { status: 404 });
		return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		return provenanceReadFailed(err);
	}
}

export const GET = withAccessLog("provenance.session.read", withRouteAccess("provenance.read", GETHandler, { requireDbConfig: true }));
