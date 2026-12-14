import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { COMMAND_HEADERS, commandRequest } from "@/lib/command/request";
import { getCommandSecurity } from "@/lib/command/security";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/command/security?window=1h|24h|7d[&project=<id>]
//
// SHIELD: Command — security across the projects the caller may read in
// their organisation: runtime protection attacks by decision and type, the
// apps and routes attacked most, AI app security findings, guard decisions,
// open AI analyst findings, and the latest 50 items of all of them. The path
// belongs to the Security module (lib/modules/routes.ts), so an organisation
// without it gets the module's 402 (Business on the hosted SaaS). Each part
// only where the caller's role in that project allows its page. Counts and
// labels only: never a snippet, an input, a prompt, a person or a computer.

async function GETHandler(request: Request) {
	try {
		const [refused, context] = await commandRequest(request);
		if (refused) return refused;
		const data = await getCommandSecurity({ projects: context.projects, window: context.window });
		return Response.json({ data }, { headers: COMMAND_HEADERS });
	} catch (err) {
		consoleLog(`Command security failed (${err instanceof Error ? err.name : "error"})`);
		return Response.json({ err: getMessage().COMMAND_ERROR_LOAD_FAILED }, { status: 500, headers: COMMAND_HEADERS });
	}
}

export const GET = withRouteAccess("command.read", GETHandler, { organisationWide: true });
