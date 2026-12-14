import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { botCheckAllowance } from "@/lib/billing/bot-check";
import { botCheckAnalytics, parseAnalyticsQuery } from "@/lib/platform/bot-check/analytics";
import { NO_STORE, siteNotFound, withSiteScope } from "@/lib/platform/bot-check/routes";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 Bot Check — GET /api/bot-check/analytics?range=24h|7d|30d
// &site=<id>: how the current environment's checks went over the window, for
// every site or one, and the plan's allowance where there is one.

async function GETHandler(request: Request) {
	const query = parseAnalyticsQuery(new URL(request.url).searchParams);
	if (!query) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return withSiteScope(request, async (scope) => {
		const [data, allowance] = await Promise.all([botCheckAnalytics(scope, query), botCheckAllowance(scope.organisationId)]);
		return data ? Response.json({ data, allowance }, { headers: NO_STORE }) : siteNotFound();
	});
}

export const GET = withRouteAccess("api_key.read", GETHandler, { requireDbConfig: true });
