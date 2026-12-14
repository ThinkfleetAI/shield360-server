import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { browserOverview, parseFilter } from "@/lib/platform/browser-rum/read";
import { isBrowserRange } from "@/lib/platform/browser-rum/shared";

export const dynamic = "force-dynamic";

// SHIELD: browser monitoring (RUM) — the Browser tab's tiles and pages for the
// caller's project and environment.
// GET /api/telemetry/browser?range=1h|6h|24h|7d&service=…&host=… (SHIELD: websites by domain)

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const range = params.get("range") || "24h";
	const filter = parseFilter(params);
	if (!isBrowserRange(range) || !filter) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return withAlertScope(request, (scope) => browserOverview(scope.databaseConfigId, range, { service: filter.service, host: filter.host }));
}

export const GET = withRouteAccess("observability.read", GETHandler);
