import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { APPROVE_ACCESS, rejectChange } from "@/lib/platform/change-control/store";
import { answer, readObjectBody, routeId, viewerOf } from "@/lib/platform/change-control/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: change control — reject a pending change.
//
// POST { comment } — the reason, required. Needs Approve policy changes
// across the organisation, from a person who is not its author (an author
// withdraws their own instead).

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return answer(async () => ({ pendingChange: await rejectChange(viewer, id, body.comment) }));
}

export const POST = withResolvedParams(withRouteAccess(APPROVE_ACCESS, withAudit(POSTHandler), { organisationWide: true }));
