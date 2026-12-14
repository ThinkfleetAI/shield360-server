import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { readEdgeInstances } from "@/lib/security/edge-instances/read";
import { parseRuntimeWindow } from "@/lib/security/runtime-events/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/app-security/edge-instances?start&end
//
// SHIELD: every Shield360 Edge in the current environment: those that sent
// telemetry in the range (by instance name) and those enrolled in Shield360,
// with version, pod, last seen, requests, what Edge answered, 5xx, p95 and
// routes. At most 30 days. Recorded as data access.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const window = parseRuntimeWindow(params);
	if (!window) return Response.json({ err: m.RUNTIME_EVENTS_WINDOW_INVALID }, { status: 400, headers: NO_STORE });
	try {
		const scope = await policyScope(request);
		const data = await readEdgeInstances(scope.databaseConfigId, window);
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`Edge instances read failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.EDGE_FLEET_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("security.edge_instances.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
