import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { errorResponse, NO_STORE, withRun, type IdParams } from "@/lib/red-team/http";
import { removeTarget } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: red team — DELETE /api/red-team/targets/:id: removes a host and
// stops its active runs.

async function DELETEHandler(request: Request, context: IdParams) {
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	try {
		await removeTarget(r.c, r.id);
		return Response.json({ ok: true }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const DELETE = withResolvedParams(withAudit(withRouteAccess("red_team.manage", DELETEHandler)));
