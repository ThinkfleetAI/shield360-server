import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { liveAccessOf } from "@/lib/security/live/access";
import { cachedReplay } from "@/lib/security/live/read";
import { composeReplay, parseReplayRequest, REPLAY_CACHE_MS } from "@/lib/security/live/replay";
import { oursFor } from "@/lib/security/networks/store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/live/replay?replay=<from>,<to>[&bucket=<seconds>][&group][&app][&actor][&threats=1]
//
// SHIELD: live map replay — the live connection map over a past window (at
// most 7 days, within what raw spans keep), frame by frame: the window's nodes
// and links laid out once, each frame's counts and threat, and the events of
// the window (blocks, honeypot hits, RASP findings, denied agent calls,
// containment actions and rule changes). The environment is the caller's
// own, checked to belong to their organization; nothing in the request names
// one. One cached series per environment, window and bucket (read.ts
// readReplay holds the read budget); the filters and what the role may see
// are applied afterwards, the same way as on the live map. Client networks
// only, never full addresses; a response rule's target is masked for viewers
// who may not see addresses.

async function GETHandler(request: Request) {
	const m = getMessage();
	const now = Date.now();
	const parsed = parseReplayRequest(new URL(request.url).searchParams, now);
	if (!parsed.ok) return Response.json({ err: m.SLV_INVALID_FIELD(parsed.field), field: parsed.field }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await liveAccessOf(request);
		const [raw, ours] = await Promise.all([cachedReplay(caller.env.databaseConfigId, parsed.window, parsed.bucketMs, undefined, now), oursFor(caller.organisationId)]);
		const settled = parsed.window.to < now - 2 * parsed.bucketMs;
		// SHIELD: our networks — the same marks as the live map.
		const view = composeReplay({ raw, filters: parsed.filters, access, cachedSeconds: Math.round((settled ? REPLAY_CACHE_MS.settled : REPLAY_CACHE_MS.recent) / 1000), ours: { ...ours, viewer: caller.callerAddress } });
		return Response.json({ data: { ...view, coarsened: parsed.coarsened } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Live map replay failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SLV_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
