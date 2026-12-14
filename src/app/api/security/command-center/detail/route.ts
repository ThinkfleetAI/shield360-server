import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { invalid, NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { sccDetailAccessOf } from "@/lib/platform/security-command/access";
import { attackDetail, detectionList, findingDetail } from "@/lib/platform/security-command/detail";
import { parseSccDetail } from "@/lib/platform/security-command/detail-shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/command-center/detail
//   ?kind=tactic&tactic=TA0043&window=1h|24h&page=0
//   ?kind=attack&attack=sqli&window=1h|24h&page=0
//   ?kind=severity&severity=critical|warning|info&cursor=<finding id>
//   ?kind=finding&id=<finding id>
//
// SHIELD: Security command center — the drill-downs of "Is anything
// malicious?" (lib/platform/security-command/detail.ts). The same gate as the
// command center itself, and the environment is the caller's current one,
// checked to belong to their organization; nothing in the request names one.
// Detections need analyst.read; another environment's detection is not
// found. Full client addresses only for those who may block them. Recorded as
// data access: it can return full client addresses.

async function GETHandler(request: Request) {
	const m = getMessage();
	const query = parseSccDetail(new URL(request.url).searchParams);
	if ("field" in query) return invalid(query.field);
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await sccDetailAccessOf(request);
		if ((query.kind === "severity" || query.kind === "finding") && !access.analyst) return Response.json({ err: m.SCC_DENIED }, { status: 403, headers: NO_STORE });
		if (query.kind === "tactic" || query.kind === "attack") return Response.json({ data: await attackDetail(caller.env, query, access) }, { headers: NO_STORE });
		if (query.kind === "severity") return Response.json({ data: await detectionList(caller.env, query, access) }, { headers: NO_STORE });
		const detail = await findingDetail(caller.env, query.id, access);
		if (!detail) return Response.json({ err: m.SCC_DETAIL_NOT_FOUND }, { status: 404, headers: NO_STORE });
		return Response.json({ data: detail }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Security command center detail failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SCC_DETAIL_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("security.command_center.detail.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
