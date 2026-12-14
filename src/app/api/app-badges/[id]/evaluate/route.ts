import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { evaluateBadge } from "@/lib/security/badges/evaluate";
import { NO_STORE, isBadgeRowId, notFound, routeParam, withBadgeScope } from "@/lib/security/badges/routes";
import { badgeById } from "@/lib/security/badges/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: "Secured by Shield360" badge — POST /api/app-badges/<id>/evaluate:
// check the badge now rather than at the next 15-minute run. At most a few
// times a minute per badge, since each run reads ClickHouse.

const PER_MINUTE = 6;

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

async function POSTHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	if (!isBadgeRowId(id)) return notFound();
	return withBadgeScope(request, async (scope) => {
		const current = await badgeById(scope, id);
		if (!current) return notFound();
		const limit = await getLimiter().consume(`app-badges:evaluate:${id}`, PER_MINUTE, 60_000);
		if (!limit.allowed) return Response.json({ err: getMessage().APP_BADGE_RATE_LIMITED }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
		await evaluateBadge(id);
		return Response.json({ data: await badgeById(scope, id) }, { headers: NO_STORE });
	});
}

export const POST = withResolvedParams(withRouteAccess("policies.manage", withAudit(POSTHandler), { requireDbConfig: true }));
