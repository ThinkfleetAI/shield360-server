import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { readEngineeringCode, readEngineeringNow } from "@/lib/command/engineering/read";
import { ENG_HEADERS, engRefusal, engineeringCaller } from "@/lib/command/engineering/request";
import { DEFAULT_ENG_WINDOW, isEngPart, isEngWindow } from "@/lib/command/engineering/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/command/engineering?part=now|code&window=15m|1h|6h|24h
//
// SHIELD: Engineering command center — the summary behind /command for the
// caller's current project and environment. "now": how the services are
// running, how the system performs and what would cause issues. "code": what
// GitHub reports for the connected repositories, and what code and calls
// cost. Each section only where the caller's role allows its page; a part
// that does not answer is named in `partial`. Bad parameters are a 400.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const part = params.get("part") ?? "now";
	const window = params.get("window") ?? DEFAULT_ENG_WINDOW;
	if (!isEngPart(part)) return engRefusal(400, m.ENG_CC_ERROR_INVALID_PART);
	if (!isEngWindow(window)) return engRefusal(400, m.ENG_CC_ERROR_INVALID_WINDOW);
	const [refused, caller] = await engineeringCaller(request);
	if (refused) return refused;
	try {
		const data = part === "now" ? await readEngineeringNow(caller, window) : await readEngineeringCode(caller, window);
		return Response.json({ data }, { headers: ENG_HEADERS });
	} catch (err) {
		consoleLog(`Engineering command center failed (${err instanceof Error ? err.name : "error"})`);
		return engRefusal(500, m.ENG_CC_ERROR_LOAD_FAILED);
	}
}

export const GET = withRouteAccess("command.read", GETHandler);
