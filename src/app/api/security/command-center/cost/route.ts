import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { sccAccessOf } from "@/lib/platform/security-command/access";
import { readAttackCost } from "@/lib/platform/security-command/cost";
import { DEFAULT_SCC_WINDOW, isSccWindow } from "@/lib/platform/security-command/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/command-center/cost?window=1h|24h
//
// SHIELD: Security command center — the estimated compute cost of attack
// requests that reached the environment's apps (lib/platform/security-command/cost.ts).
// Dollar figures per attacked app only, no app's own spend. The caller's own
// environment. Kept 10 minutes; the page asks once per load or window change.

async function GETHandler(request: Request) {
	const m = getMessage();
	const raw = new URL(request.url).searchParams.get("window") ?? DEFAULT_SCC_WINDOW;
	if (!isSccWindow(raw)) return Response.json({ err: m.SCC_WINDOW_INVALID }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		return Response.json({ data: await readAttackCost(caller.env, raw, await sccAccessOf(request)) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Security command center cost failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.SCC_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
