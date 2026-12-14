import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { NO_STORE, isSiteId, routeParam, siteNotFound, withSiteScope } from "@/lib/platform/bot-check/routes";
import { rotateSecret } from "@/lib/platform/bot-check/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 Bot Check — POST /api/bot-check/sites/<id>/rotate: a new
// secret, shown in this answer only. The old one stops working at once.

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

async function POSTHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	if (!isSiteId(id)) return siteNotFound();
	return withSiteScope(request, async (scope) => {
		const rotated = await rotateSecret(scope, id);
		return rotated ? Response.json({ data: rotated }, { headers: NO_STORE }) : siteNotFound();
	});
}

export const POST = withResolvedParams(withRouteAccess("api_key.create", withAudit(POSTHandler), { requireDbConfig: true }));
