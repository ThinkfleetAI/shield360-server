import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { NO_STORE } from "@/lib/platform/host-agent/http";
import { personScope } from "@/lib/platform/host-agent/person";
import { getHostSettings, listHosts } from "@/lib/platform/host-agent/store";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/host-agent/hosts — the host agents of the current
// environment, the ones with open critical issues first, with what each can
// see, and the organization's response mode. Recorded as data access.

async function GETHandler(request: Request) {
	const scope = await personScope(request);
	if (scope instanceof Response) return scope;
	const [hosts, settings] = await Promise.all([listHosts([scope.databaseConfigId]), getHostSettings(scope.organisationId)]);
	return Response.json({ hosts, mode: settings.mode, threshold: settings.threshold }, { headers: NO_STORE });
}

export const GET = withAccessLog("security.host_agent.read", withRouteAccess("collector.read", GETHandler, { requireDbConfig: true }));
