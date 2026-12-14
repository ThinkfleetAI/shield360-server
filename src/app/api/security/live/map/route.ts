import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { liveAccessOf } from "@/lib/security/live/access";
import { cachedLiveMap } from "@/lib/security/live/read";
import { composeLiveMap, parseMapFilters, SLV_CACHE_MS } from "@/lib/security/live/shared";
import { oursFor } from "@/lib/security/networks/store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/live/map?group=network|country|kind[&app][&actor][&threats=1]
//
// SHIELD: live connection map — who is talking to what in the caller's
// current environment over the last 5 minutes: client groups, Edge
// instances, apps and routes, what RASP saw attacks reach (sinks and outbound
// destinations), and agents with their tools. The environment is the
// caller's own, checked to belong to their organization; nothing in the
// request names one. One cached aggregate per environment (8 s, stale for 30 s
// more), so every viewer shares one set of reads; the filters and what the
// role may see are applied afterwards. Client networks only, never full
// addresses, so it is not recorded as data access on each poll.

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseMapFilters(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: m.SLV_INVALID_FIELD(parsed.field), field: parsed.field }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await liveAccessOf(request);
		const [raw, ours] = await Promise.all([cachedLiveMap(caller.env.databaseConfigId), oursFor(caller.organisationId)]);
		// SHIELD: our networks — the organization's named networks, Shield360's own, and the caller's address (trusted proxy hops only).
		const data = composeLiveMap({ raw, filters: parsed.filters, access, cachedSeconds: Math.round(SLV_CACHE_MS.map / 1000), ours: { ...ours, viewer: caller.callerAddress } });
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Live connection map failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SLV_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
