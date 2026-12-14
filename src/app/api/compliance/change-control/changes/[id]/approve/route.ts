import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { APPROVE_ACCESS, approveChange } from "@/lib/platform/change-control/store";
import { answer, readObjectBody, routeId, viewerOf } from "@/lib/platform/change-control/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: change control — approve a pending change, which applies it.
//
// POST { comment? } — needs Approve policy changes across the organisation,
// from a person (not an API key) who is not its author. Applies exactly the
// change as submitted, only while the live config is still the one it was
// made against: 409 (and the change marked stale) otherwise. 423 while a
// freeze stops the approver.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return answer(() => approveChange(viewer, id, body.comment));
}

export const POST = withResolvedParams(withRouteAccess(APPROVE_ACCESS, withAudit(POSTHandler), { organisationWide: true }));
