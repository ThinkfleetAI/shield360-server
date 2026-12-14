import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { sccAccessOf } from "@/lib/platform/security-command/access";
import { securityCommandSnapshot } from "@/lib/platform/security-command/read";
import { DEFAULT_SCC_WINDOW, isSccWindow } from "@/lib/platform/security-command/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/command-center?window=1h|24h
//
// SHIELD: Security command center — everything the Security home shows, in
// one read: who is reaching the environment's apps, what they try to reach,
// what was blocked, what is malicious, what waits for a decision, recent
// cases and AI use. The environment is the caller's current one, checked to
// belong to their organization; nothing in the request names one. Each part
// only where the caller's role reaches its own page; full client addresses
// only for those who may block them. Answers come from a short cache shared
// by the environment (lib/platform/security-command/read.ts). Recorded as data
// access: it can return full client addresses.

async function GETHandler(request: Request) {
	const m = getMessage();
	const raw = new URL(request.url).searchParams.get("window") ?? DEFAULT_SCC_WINDOW;
	if (!isSccWindow(raw)) return Response.json({ err: m.SCC_WINDOW_INVALID }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const access = await sccAccessOf(request);
		const data = await securityCommandSnapshot(caller.env, raw, access);
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Security command center failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SCC_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("security.command_center.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
