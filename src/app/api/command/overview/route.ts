import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { getCommandOverview } from "@/lib/command/overview";
import { COMMAND_HEADERS, commandRequest, mayViewOrganisationAlerts } from "@/lib/command/request";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/command/overview?window=1h|24h|7d[&project=<id>]
//
// SHIELD: Command — the health of every app across the projects the caller
// may read in their organisation: open incidents, firing alerts, uptime,
// error issues and a small infrastructure flag, with organisation totals.
// Each part only where the caller's role in that project allows its page; a
// project that fails or is slow is reported unavailable, never fails the
// answer. Counts and labels only.

async function GETHandler(request: Request) {
	try {
		const [refused, context] = await commandRequest(request);
		if (refused) return refused;
		const data = await getCommandOverview({
			organisationId: context.principal.organisationId,
			projects: context.projects,
			window: context.window,
			includeOrganisationAlerts: context.projectId === null && mayViewOrganisationAlerts(context.principal),
		});
		return Response.json({ data }, { headers: COMMAND_HEADERS });
	} catch (err) {
		consoleLog(`Command overview failed (${err instanceof Error ? err.name : "error"})`);
		return Response.json({ err: getMessage().COMMAND_ERROR_LOAD_FAILED }, { status: 500, headers: COMMAND_HEADERS });
	}
}

export const GET = withRouteAccess("command.read", GETHandler, { organisationWide: true });
