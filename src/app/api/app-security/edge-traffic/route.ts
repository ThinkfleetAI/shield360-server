import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { readEdgeTraffic } from "@/lib/security/edge-traffic/read";
import { parseEdgeTrafficFilters } from "@/lib/security/edge-traffic/shared";
import { parseRuntimeWindow } from "@/lib/security/runtime-events/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/app-security/edge-traffic?start&end&route&app&host
//
// SHIELD: Shield360 Edge traffic for Detections → Runtime events → Traffic:
// requests, what Edge answered, status classes and latency (the app's and
// Edge's own), per route, app and host, in the caller's current environment
// (nothing in the request names one). At most 30 days. Route names, hosts,
// path first segments and status codes only. Recorded as data access.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const window = parseRuntimeWindow(params);
	if (!window) return Response.json({ err: m.RUNTIME_EVENTS_WINDOW_INVALID }, { status: 400, headers: NO_STORE });
	try {
		const scope = await policyScope(request);
		const data = await readEdgeTraffic(scope.databaseConfigId, window, parseEdgeTrafficFilters(params));
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`Edge traffic read failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.EDGE_TRAFFIC_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("security.edge_traffic.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
