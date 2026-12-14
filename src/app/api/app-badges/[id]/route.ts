import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { evaluateBadge } from "@/lib/security/badges/evaluate";
import { NO_STORE, isBadgeRowId, notFound, readBadgeJson, routeParam, settingsErrorResponse, withBadgeScope } from "@/lib/security/badges/routes";
import { badgeById, deleteBadge, updateBadge } from "@/lib/security/badges/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: "Secured by Shield360" badge — one badge in the caller's current
// environment.
//
//   PUT     { enabled?, checks?, allowedDomains?, showOrganisation?, displayName? }
//           Switching it off takes the badge down at once. A change to what it
//           states is evaluated straight away.
//   DELETE  removes it; its public id then answers "unavailable" for good.

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

async function PUTHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	if (!isBadgeRowId(id)) return notFound();
	const [bad, body] = await readBadgeJson(request);
	if (bad) return bad;
	return withBadgeScope(request, async (scope) => {
		const outcome = await updateBadge(scope, id, body);
		if (!outcome) return notFound();
		if ("error" in outcome) return settingsErrorResponse(outcome.error);
		let badge = outcome.badge;
		if (badge.enabled && badge.status === "pending") {
			await evaluateBadge(badge.id);
			badge = (await badgeById(scope, badge.id)) || badge;
		}
		return Response.json({ data: badge }, { headers: NO_STORE });
	});
}

async function DELETEHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	if (!isBadgeRowId(id)) return notFound();
	return withBadgeScope(request, async (scope) => ((await deleteBadge(scope, id)) ? Response.json({ data: { deleted: true } }, { headers: NO_STORE }) : notFound()));
}

export const PUT = withResolvedParams(withRouteAccess("policies.manage", withAudit(PUTHandler), { requireDbConfig: true }));
export const DELETE = withResolvedParams(withRouteAccess("policies.manage", withAudit(DELETEHandler), { requireDbConfig: true }));
