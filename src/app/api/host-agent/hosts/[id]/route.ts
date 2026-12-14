import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE } from "@/lib/platform/host-agent/http";
import { isId, personScope, routeParams } from "@/lib/platform/host-agent/person";
import { getHost, hostDetail } from "@/lib/platform/host-agent/store";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/host-agent/hosts/<id> — one host of the current
// environment: its issues in plain words (open and most severe first), what
// its sensor can see, its listening ports and decoys, the actions in force
// and the ones people asked for. A host of another environment is not found.

async function GETHandler(request: Request, context: unknown) {
	const m = getMessage();
	const scope = await personScope(request);
	if (scope instanceof Response) return scope;
	const { id } = await routeParams(context);
	if (!isId(id)) return Response.json({ err: m.HA_INVALID_ID }, { status: 400, headers: NO_STORE });
	const host = await getHost(id, [scope.databaseConfigId]);
	if (!host) return Response.json({ err: m.HA_HOST_NOT_FOUND }, { status: 404, headers: NO_STORE });
	return Response.json({ host: await hostDetail(host) }, { headers: NO_STORE });
}

export const GET = withResolvedParams(withAccessLog("security.host_agent.read", withRouteAccess("collector.read", GETHandler, { requireDbConfig: true })));
