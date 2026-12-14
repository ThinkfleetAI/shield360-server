import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { COMMAND_HEADERS } from "@/lib/command/request";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// GET /api/command/access
//
// SHIELD: Command — whether the caller may open the command view, behind the
// very gate the summaries use (the command view permission from the
// organisation role, then the module of the path). The page asks this before
// it mounts anything that reads, so a refused role sees the refusal at once
// and sends no summary request. Presentation only: every summary route still
// checks for itself. Reads nothing; answers only about the caller.

async function GETHandler(request: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: COMMAND_HEADERS });
	if (!principal.organisationId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403, headers: COMMAND_HEADERS });
	if (principal.kind !== "user") return Response.json({ err: m.COMMAND_ERROR_SESSION_REQUIRED }, { status: 403, headers: COMMAND_HEADERS });
	return Response.json({ data: { allowed: true } }, { headers: COMMAND_HEADERS });
}

export const GET = withRouteAccess("command.read", GETHandler, { organisationWide: true });
