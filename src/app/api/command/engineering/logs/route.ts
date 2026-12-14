import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { ENG_ACCESS, readEngineeringLogs } from "@/lib/command/engineering/read";
import { ENG_HEADERS, engRefusal, engineeringCaller } from "@/lib/command/engineering/request";
import { DEFAULT_ENG_WINDOW, ENG_SERVICE_NAME, isEngLogLevel, isEngWindow } from "@/lib/command/engineering/shared";
import { allows } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/command/engineering/logs?window=…&level=error|warning[&service=<name>]
//
// SHIELD: Engineering command center — the newest error (or warning and
// error) log records of the caller's current environment, optionally of one
// service. Needs the Logs page's permission as well. Each message is one
// line, with secrets and sensitive values masked, and cut short. Bad
// parameters are a 400.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const window = params.get("window") ?? DEFAULT_ENG_WINDOW;
	const level = params.get("level") ?? "error";
	const service = params.get("service");
	if (!isEngWindow(window)) return engRefusal(400, m.ENG_CC_ERROR_INVALID_WINDOW);
	if (!isEngLogLevel(level)) return engRefusal(400, m.ENG_CC_ERROR_INVALID_LEVEL);
	if (service !== null && !ENG_SERVICE_NAME.test(service)) return engRefusal(400, m.ENG_CC_ERROR_INVALID_SERVICE);
	const [refused, caller] = await engineeringCaller(request);
	if (refused) return refused;
	if (!allows(caller.permissions, ENG_ACCESS.logs)) return engRefusal(403, m.ENG_CC_LOGS_DENIED);
	try {
		return Response.json({ data: await readEngineeringLogs(caller.scope, window, level, service) }, { headers: ENG_HEADERS });
	} catch (err) {
		consoleLog(`Engineering command center logs failed (${err instanceof Error ? err.name : "error"})`);
		return engRefusal(500, m.ENG_CC_ERROR_LOAD_FAILED);
	}
}

export const GET = withRouteAccess("command.read", GETHandler);
