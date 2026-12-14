import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { getProvenanceRecord, isRecordId } from "@/lib/platform/provenance/queries";
import { provenanceReadFailed, provenanceTenant } from "@/lib/platform/provenance/routes";

export const dynamic = "force-dynamic";

// GET /api/provenance/record?id=<record id>
//
// SHIELD: activity provenance — one record with every field, and the
// approvals given for it. Only the caller's own project database is read.

async function GETHandler(request: Request) {
	const m = getMessage();
	const id = new URL(request.url).searchParams.get("id");
	if (!isRecordId(id)) return Response.json({ err: m.PROVENANCE_INVALID_ID }, { status: 400 });
	const tenant = await provenanceTenant(request);
	if ("response" in tenant) return tenant.response;
	try {
		const data = await getProvenanceRecord(tenant.tenantId, id);
		if (!data) return Response.json({ err: m.PROVENANCE_NOT_FOUND }, { status: 404 });
		return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		return provenanceReadFailed(err);
	}
}

export const GET = withAccessLog("provenance.record.read", withRouteAccess("provenance.read", GETHandler, { requireDbConfig: true }));
