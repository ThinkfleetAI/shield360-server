import { withRouteAccess } from "@/lib/access/route-access";
import { listFindings, parseFindingFilters, toFindingViewFor } from "@/lib/platform/analyst/findings";
import { withAnalystScope } from "@/lib/platform/analyst/scope";

export const dynamic = "force-dynamic";

// GET /api/analyst/findings?kind=&severity=&status=open|all|new|acknowledged|dismissed|resolved&cursor=&limit=
// — the AI analyst's findings in the caller's current environment, newest
// first, with a count per status. A config id in the request is ignored.

async function GETHandler(request: Request) {
	const [err, filters] = parseFindingFilters(new URL(request.url).searchParams);
	if (err || !filters) return Response.json({ err }, { status: 400 });
	return withAnalystScope(request, async (scope) => {
		const page = await listFindings(scope.databaseConfigId, filters);
		return {
			items: page.rows.map((row) => toFindingViewFor(row, scope.canSeePeople)),
			nextCursor: page.nextCursor,
			counts: page.counts,
			canManage: scope.canManage,
		};
	});
}

export const GET = withRouteAccess("analyst.read", GETHandler, { requireDbConfig: true });
