import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { getCommandBehavior } from "@/lib/behavior/command";
import { COMMAND_HEADERS, commandRequest } from "@/lib/command/request";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/command/behavior[?project=<id>]
//
// SHIELD: Command — the behavior engine's active findings across the projects
// the caller may read in their organisation (lib/behavior/command.ts). Each
// project only where the caller's role there allows the Telemetry hub;
// security findings only where it allows runtime protection and the
// organisation holds Security. Every item names its project and environment.

async function GETHandler(request: Request) {
	try {
		const [refused, context] = await commandRequest(request);
		if (refused) return refused;
		const { holdsModule } = await import("@/lib/modules/entitlements");
		const organisationHoldsSecurity = await holdsModule(context.principal.organisationId, "security", "deny").catch(() => false);
		const data = await getCommandBehavior({ projects: context.projects, organisationHoldsSecurity });
		return Response.json({ data }, { headers: COMMAND_HEADERS });
	} catch (err) {
		consoleLog(`Command behavior failed (${err instanceof Error ? err.name : "error"})`);
		return Response.json({ err: getMessage().COMMAND_ERROR_LOAD_FAILED }, { status: 500, headers: COMMAND_HEADERS });
	}
}

export const GET = withRouteAccess("command.read", GETHandler, { organisationWide: true });
