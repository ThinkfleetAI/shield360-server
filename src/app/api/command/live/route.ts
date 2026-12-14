import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { getCommandLive } from "@/lib/command/live";
import { COMMAND_HEADERS, commandRequest } from "@/lib/command/request";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/command/live[?project=<id>]
//
// SHIELD: Command — live connections across the projects the caller may read
// in their organisation: what every SDK-instrumented agent talked to in the
// last 15 minutes, as Live traffic draws it, busiest first, with totals. Each
// project only where the caller's role there allows Live traffic. The window
// is fixed; `window` is checked like the other summaries' but not used. Names
// and counts only.

async function GETHandler(request: Request) {
	try {
		const [refused, context] = await commandRequest(request);
		if (refused) return refused;
		const data = await getCommandLive({ projects: context.projects });
		return Response.json({ data }, { headers: COMMAND_HEADERS });
	} catch (err) {
		consoleLog(`Command live failed (${err instanceof Error ? err.name : "error"})`);
		return Response.json({ err: getMessage().COMMAND_ERROR_LOAD_FAILED }, { status: 500, headers: COMMAND_HEADERS });
	}
}

export const GET = withRouteAccess("command.read", GETHandler, { organisationWide: true });
