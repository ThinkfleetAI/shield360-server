import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { homePostureAccess, parsePostureQuery } from "@/lib/security/home-posture/http";
import { homeWindow, readSecurityScores, readTelemetryHealth, readWorkFunnel } from "@/lib/security/home-posture/read";
import { RANGE_MS } from "@/lib/security/home-posture/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/home/security?range=24h|7d|30d&parts=funnel,scores,health
//
// SHIELD: home posture — Home's security cards for the caller's current
// environment: the "work done for you" funnel over the range, the score tiles
// (coverage, risk exposure, open security alerts) and telemetry health. The
// environment is the caller's own, checked to belong to their organization;
// nothing in the request names one. The route needs the runtime-protection
// view, like Security → Overview; alert counts need alerts.read, fleet and
// connector counts their own read permissions, and a part outside the role is
// named in `restricted` and not read.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [queryErr, query] = parsePostureQuery(new URL(request.url).searchParams);
	if (queryErr || !query) return Response.json({ err: queryErr || m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await homePostureAccess(request);
		const env = caller.env;
		const now = new Date();
		const [funnel, scores, health] = await Promise.all([
			query.parts.includes("funnel") ? readWorkFunnel(env, homeWindow(RANGE_MS[query.range], now), access) : Promise.resolve(undefined),
			query.parts.includes("scores") ? readSecurityScores(env, access, now) : Promise.resolve(undefined),
			query.parts.includes("health") ? readTelemetryHealth(env, access, now) : Promise.resolve(undefined),
		]);
		return Response.json({ data: { range: query.range, funnel, scores, health } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Home posture failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.HOME_POSTURE_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
