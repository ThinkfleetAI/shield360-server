import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { provenanceTenant, provenanceVerifyFailed } from "@/lib/platform/provenance/routes";
import { parseVerifyRange, verifyProvenance } from "@/lib/platform/provenance/verify";

export const dynamic = "force-dynamic";

// GET /api/provenance/verify?from&to | ?start&end
//
// SHIELD: activity provenance integrity — re-hashes the caller's records over
// a range of sequence numbers (from, to) or a time window (start, end), or the
// latest records when neither is given; checks every link of the hash chain
// and the signatures of the checkpoints covering it. Answers whether the
// range is intact, the first sequence number where it is not, what is
// missing and which checkpoints failed. The tenant is the session's current
// project database or an API key's own. Recorded as data access.

async function GETHandler(request: Request) {
	const [rangeErr, range] = parseVerifyRange(new URL(request.url).searchParams);
	if (rangeErr || !range) return Response.json({ err: rangeErr }, { status: 400 });
	const tenant = await provenanceTenant(request);
	if ("response" in tenant) return tenant.response;
	try {
		return Response.json({ data: await verifyProvenance(tenant.tenantId, range) }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		return provenanceVerifyFailed(err);
	}
}

export const GET = withAccessLog("provenance.read", withRouteAccess("provenance.read", GETHandler, { requireDbConfig: true }));
