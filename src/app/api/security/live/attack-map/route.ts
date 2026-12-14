import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { cachedAttackMap } from "@/lib/security/attack-map/read";
import { AM_CACHE_MS, composeAttackMap } from "@/lib/security/attack-map/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/live/attack-map
//
// SHIELD: attack map — where the last hour's attacks on the caller's current
// environment came from: by country, client network, rule and path, plus the
// newest flagged requests. The environment is the caller's own, checked to
// belong to their organization; nothing in the request names one. One cached
// read per environment (30 s). Client networks only, never full addresses,
// like the live connection map, so a poll is not a read of personal data.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const raw = await cachedAttackMap(caller.env.databaseConfigId);
		const data = composeAttackMap(raw, { clientIps: false, cachedSeconds: Math.round(AM_CACHE_MS.read / 1000) });
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Attack map failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.AM_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
