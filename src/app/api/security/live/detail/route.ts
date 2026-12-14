import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { liveAccessOf } from "@/lib/security/live/access";
import { agentsOnly, composeDetail } from "@/lib/security/live/detail";
import { cachedDetail, cachedDetailRange } from "@/lib/security/live/read";
import { parseDetailRange, REPLAY_CACHE_MS } from "@/lib/security/live/replay";
import { parseStoryParams, SLV_CACHE_MS } from "@/lib/security/live/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/live/detail?node=<id>[&to=<id>][&group=network|country|kind][&from=<ISO>&until=<ISO>]
//
// SHIELD: live connection map — the side panel's detail for one node (or one
// link: two nodes) over the last 15 minutes: what kind of traffic, why it was
// flagged, its newest requests and what happened next in the app. Same
// parsing and permissions as the story route; full client addresses only for
// viewers who may see them. Kept 15 s per node. SHIELD: live map replay —
// with `from` and `until` (ISO, at most an hour apart), the same detail over a
// paused frame's exact range instead of the last 15 minutes; kept a minute.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const parsed = parseStoryParams(params);
	if (!parsed.ok) return Response.json({ err: m.SLV_INVALID_FIELD(parsed.field), field: parsed.field }, { status: 400, headers: NO_STORE });
	// `to` already names a link's second node, so the range's end is `until`.
	const range = parseDetailRange(params.get("from"), params.get("until"), Date.now());
	if (range === "invalid") return Response.json({ err: m.SLV_INVALID_FIELD("from"), field: "from" }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await liveAccessOf(request);
		if (agentsOnly(parsed.filter) && !access.agents) return Response.json({ err: m.SLV_AGENTS_DENIED }, { status: 403, headers: NO_STORE });
		if (range) {
			const raw = await cachedDetailRange(caller.env.databaseConfigId, parsed.ids.join(">"), parsed.filter, access.agents, range);
			return Response.json({ data: composeDetail(raw, access, Math.round(REPLAY_CACHE_MS.detail / 1000), Math.round((range.to - range.from) / 1000)) }, { headers: NO_STORE });
		}
		const raw = await cachedDetail(caller.env.databaseConfigId, parsed.ids.join(">"), parsed.filter, access.agents);
		return Response.json({ data: composeDetail(raw, access, Math.round(SLV_CACHE_MS.story / 1000)) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Live detail failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SLV_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
