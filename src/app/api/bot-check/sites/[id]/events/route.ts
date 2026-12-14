import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, isSiteId, routeParam, siteNotFound, withSiteScope } from "@/lib/platform/bot-check/routes";
import { parseEventFilter, siteEvents } from "@/lib/platform/bot-check/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 Bot Check — GET /api/bot-check/sites/<id>/events
// ?verdict=<verdict>&outcome=failed: one site's newest checks and the last 24
// hours in numbers.

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

async function GETHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	if (!isSiteId(id)) return siteNotFound();
	const filter = parseEventFilter(new URL(request.url).searchParams);
	if (!filter) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return withSiteScope(request, async (scope) => {
		const data = await siteEvents(scope, id, filter);
		return data ? Response.json({ data }, { headers: NO_STORE }) : siteNotFound();
	});
}

export const GET = withResolvedParams(withRouteAccess("api_key.read", GETHandler, { requireDbConfig: true }));
