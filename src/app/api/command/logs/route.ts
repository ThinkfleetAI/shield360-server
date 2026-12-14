import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { getCommandLogs, isCommandLogSeverity } from "@/lib/command/logs";
import { COMMAND_HEADERS, commandRequest } from "@/lib/command/request";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/command/logs?window=1h|24h|7d[&severity=all|warning|critical][&project=<id>]
//
// SHIELD: Command — the latest log records across the projects the caller may
// read in their organisation, at or above the severity (warning by default),
// newest first and bounded (lib/command/logs.ts). Each project only where the
// caller's role there allows the Logs page. Every item names its project and
// environment (database config), so the page opens it there.

async function GETHandler(request: Request) {
	try {
		const severity = new URL(request.url).searchParams.get("severity") ?? "warning";
		if (!isCommandLogSeverity(severity)) {
			return Response.json({ err: getMessage().COMMAND_ERROR_INVALID_SEVERITY }, { status: 400, headers: COMMAND_HEADERS });
		}
		const [refused, context] = await commandRequest(request);
		if (refused) return refused;
		const data = await getCommandLogs({ projects: context.projects, window: context.window, severity });
		return Response.json({ data }, { headers: COMMAND_HEADERS });
	} catch (err) {
		consoleLog(`Command logs failed (${err instanceof Error ? err.name : "error"})`);
		return Response.json({ err: getMessage().COMMAND_ERROR_LOAD_FAILED }, { status: 500, headers: COMMAND_HEADERS });
	}
}

export const GET = withRouteAccess("command.read", GETHandler, { organisationWide: true });
