import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { NO_STORE, isBadgeRowId, notFound, routeParam, withBadgeScope } from "@/lib/security/badges/routes";
import { rotatePublicId } from "@/lib/security/badges/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: "Secured by Shield360" badge — POST /api/app-badges/<id>/rotate:
// a new public id. Every copy of the old embed code, wherever it was pasted,
// answers "verification unavailable" from now on.

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

async function POSTHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	if (!isBadgeRowId(id)) return notFound();
	return withBadgeScope(request, async (scope) => {
		const badge = await rotatePublicId(scope, id);
		return badge ? Response.json({ data: badge }, { headers: NO_STORE }) : notFound();
	});
}

export const POST = withResolvedParams(withRouteAccess("policies.manage", withAudit(POSTHandler), { requireDbConfig: true }));
