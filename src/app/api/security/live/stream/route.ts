import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { liveAccessOf } from "@/lib/security/live/access";
import { composeStream } from "@/lib/security/live/compose";
import { cachedStream } from "@/lib/security/live/read";
import { parseSince, SLV_CACHE_MS } from "@/lib/security/live/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/live/stream[?since=ISO]
//
// SHIELD: live attack stream — the newest security events of the last 5
// minutes in the caller's current environment: flagged Edge requests, RASP
// findings, denied or waiting agent tool calls and response-rule records,
// newest first, at most 200. `since` returns only what is newer (the page
// asks every 5 s). One cached read per environment (5 s). Full client
// addresses only for those who may block them. Recorded as data access when
// it opens (no since); its polls are the same read continuing.

async function GETHandler(request: Request) {
	const m = getMessage();
	const since = parseSince(new URL(request.url).searchParams.get("since"), Date.now());
	if (since === "invalid") return Response.json({ err: m.SLV_INVALID_FIELD("since"), field: "since" }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await liveAccessOf(request);
		const raw = await cachedStream(caller.env.databaseConfigId);
		return Response.json({ data: composeStream(raw, access, since, Math.round(SLV_CACHE_MS.stream / 1000)) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Live attack stream failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SLV_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

const checked = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
const recorded = withAccessLog("security.live_stream.read", checked);

export async function GET(request: Request, context?: unknown) {
	const handler = new URL(request.url).searchParams.has("since") ? checked : recorded;
	return (handler as (r: Request, c?: unknown) => Promise<Response>)(request, context);
}
