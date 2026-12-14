import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { browserErrors, parseFilter } from "@/lib/platform/browser-rum/read";
import { isBrowserRange } from "@/lib/platform/browser-rum/shared";

export const dynamic = "force-dynamic";

// SHIELD: browser monitoring (RUM) — JavaScript errors grouped by message and stack.
// GET /api/telemetry/browser/errors?range=1h|6h|24h|7d&service=…&path=/…

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const range = params.get("range") || "24h";
	const filter = parseFilter(params);
	if (!isBrowserRange(range) || !filter) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return withAlertScope(request, (scope) => browserErrors(scope.databaseConfigId, range, filter));
}

export const GET = withRouteAccess("observability.read", GETHandler);
