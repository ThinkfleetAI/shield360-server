import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { browserPage, parseFilter } from "@/lib/platform/browser-rum/read";
import { isBrowserRange } from "@/lib/platform/browser-rum/shared";

export const dynamic = "force-dynamic";

// SHIELD: browser monitoring (RUM) — one page: its Web Vitals, slowest loads,
// failed and slow requests, and errors, each with its trace.
// GET /api/telemetry/browser/page?path=/…&range=1h|6h|24h|7d&service=…

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const range = params.get("range") || "24h";
	const filter = parseFilter(params);
	if (!isBrowserRange(range) || !filter || !filter.path) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const path = filter.path;
	return withAlertScope(request, (scope) => browserPage(scope.databaseConfigId, range, { ...filter, path }));
}

export const GET = withRouteAccess("observability.read", GETHandler);
