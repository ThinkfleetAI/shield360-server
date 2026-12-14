import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { overviewAccessOf } from "@/lib/security/overview/access";
import { securityOverview } from "@/lib/security/overview/read";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/overview[?poll=1]
//
// SHIELD: security overview charts — the last hour of the caller's current
// environment, for Security → Overview → Charts: attacks over time by layer
// and category (blocked or not), the most attacked apps and routes, the
// busiest attackers, networks and countries, time to block, agent activity
// and denials, trap hits, and new versus repeat attackers. The environment is
// the caller's own, checked to belong to their organization. Each part only
// where the role reaches its own page; full client addresses only for those
// who may block them. One cached set of reads per environment. Recorded as
// data access when the page opens; its polls (poll=1) continue that read.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await overviewAccessOf(request);
		const data = await securityOverview(caller.env.databaseConfigId, access);
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Security overview failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SOV_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

const checked = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
const recorded = withAccessLog("security.overview.read", checked);

export async function GET(request: Request, context?: unknown) {
	const handler = new URL(request.url).searchParams.get("poll") === "1" ? checked : recorded;
	return (handler as (r: Request, c?: unknown) => Promise<Response>)(request, context);
}
