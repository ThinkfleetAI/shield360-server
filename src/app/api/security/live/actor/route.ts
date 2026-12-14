import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { liveAccessOf } from "@/lib/security/live/access";
import { composeActor, parseActorParams } from "@/lib/security/live/compose";
import { cachedActor } from "@/lib/security/live/read";
import { SLV_CACHE_MS } from "@/lib/security/live/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/live/actor?kind=network|ip|agent&value=…[&poll=1]
//
// SHIELD: actor investigation — one client network, client address or agent
// over the last hour, in the caller's current environment: its requests
// through Edge, what RASP found in the same traces, what response rules did
// and its gateway calls, as a timeline and a small connection graph with
// what to do next. A full address may be looked up only by someone who may
// see full addresses (and block them); an agent only by someone who may read
// agents. An agent of another environment is never found. Recorded as data
// access when it opens; its polls (poll=1) are the same read continuing.

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseActorParams(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: m.SLV_INVALID_FIELD(parsed.field), field: parsed.field }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await liveAccessOf(request);
		if (parsed.kind === "ip" && !access.clientIps) return Response.json({ err: m.SLV_ADDRESS_HIDDEN }, { status: 403, headers: NO_STORE });
		if (parsed.kind === "agent" && !access.agents) return Response.json({ err: m.SLV_AGENTS_DENIED }, { status: 403, headers: NO_STORE });
		const raw = await cachedActor(caller.env.databaseConfigId, parsed.kind, parsed.value);
		return Response.json({ data: composeActor(raw, access, Math.round(SLV_CACHE_MS.actor / 1000)) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Actor investigation failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SLV_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

const checked = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
const recorded = withAccessLog("security.actor.read", checked);

export async function GET(request: Request, context?: unknown) {
	const handler = new URL(request.url).searchParams.get("poll") === "1" ? checked : recorded;
	return (handler as (r: Request, c?: unknown) => Promise<Response>)(request, context);
}
