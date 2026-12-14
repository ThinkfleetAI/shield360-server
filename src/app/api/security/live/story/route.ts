import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { liveAccessOf } from "@/lib/security/live/access";
import { composeStory } from "@/lib/security/live/compose";
import { cachedStory } from "@/lib/security/live/read";
import { parseStoryParams, SLV_CACHE_MS } from "@/lib/security/live/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/live/story?node=<id>[&to=<id>][&group=network|country|kind]
//
// SHIELD: live connection map — the last 15 minutes of one node (or one
// edge: two nodes), per minute, for the side panel. The environment is the
// caller's own; each value narrows a bound parameter, never SQL text. An
// agent or a tool needs the agent read permission. Kept 15 s per node.

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseStoryParams(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: m.SLV_INVALID_FIELD(parsed.field), field: parsed.field }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await liveAccessOf(request);
		if (parsed.filter.agents && !parsed.filter.edge && !parsed.filter.rasp && !access.agents) return Response.json({ err: m.SLV_AGENTS_DENIED }, { status: 403, headers: NO_STORE });
		const raw = await cachedStory(caller.env.databaseConfigId, parsed.ids.join(">"), parsed.filter, access.agents);
		return Response.json({ data: composeStory(raw, Math.round(SLV_CACHE_MS.story / 1000)) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Live story failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SLV_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
