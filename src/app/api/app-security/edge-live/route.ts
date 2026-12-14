import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { readEdgeLive } from "@/lib/security/edge-instances/read";
import { parseEdgeLiveFilters } from "@/lib/security/edge-instances/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/app-security/edge-live?instance&route&host&since
//
// SHIELD: the newest 100 requests through Shield360 Edge since a moment (at
// most an hour back), for the live view. Polled every few seconds; nothing
// in the request names an environment. Route names, hosts, the first path
// segment, status codes, client networks and Edge findings only. Recorded
// as data access.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;

	try {
		const scope = await policyScope(request);
		const data = await readEdgeLive(scope.databaseConfigId, parseEdgeLiveFilters(params));
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`Edge live read failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.EDGE_FLEET_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

// The live view is recorded when it opens (no since); its polls (since set)
// are the same read continuing, and would otherwise write a record every
// few seconds.
const checked = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
const recorded = withAccessLog("security.edge_live.read", checked);

export async function GET(request: Request) {
	return new URL(request.url).searchParams.has("since") ? checked(request) : recorded(request);
}
