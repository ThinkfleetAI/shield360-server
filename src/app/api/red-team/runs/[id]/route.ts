import { withRouteAccess } from "@/lib/access/route-access";
import { errorResponse, NO_STORE, withRun, type IdParams } from "@/lib/red-team/http";
import { getRun } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: red team — GET /api/red-team/runs/:id: one run with its scope,
// verdicts per attack and the fixes proposed. Never its signing key.

async function GETHandler(request: Request, context: IdParams) {
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	try {
		return Response.json({ run: await getRun(r.c, r.id) }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("red_team.read", GETHandler));
