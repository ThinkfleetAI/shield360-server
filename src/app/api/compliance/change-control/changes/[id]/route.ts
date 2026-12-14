import { withRouteAccess } from "@/lib/access/route-access";
import { getChange } from "@/lib/platform/change-control/store";
import { answer, routeId, viewerOf } from "@/lib/platform/change-control/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: change control — one change of the caller's organisation, with its
// masked diff. Another organisation's is not found.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Context) {
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	const id = await routeId(context);
	return answer(async () => ({ pendingChange: await getChange(viewer, id) }));
}

export const GET = withResolvedParams(withRouteAccess("policies.read", GETHandler, { organisationWide: true }));
