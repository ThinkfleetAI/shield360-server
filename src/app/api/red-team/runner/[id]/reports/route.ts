import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { errorResponse, NO_STORE, readBody, withRun, type IdParams } from "@/lib/red-team/http";
import { recordReports } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/runner/:id/reports { steps: [...] }
// (the runner): what each planned step got back: status, timings, whether
// the canary came back, an error code. Never a body or a header. Steps that
// were not planned are refused (400). Answers proceed: false when the run
// must stop.

async function POSTHandler(request: Request, context: IdParams) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	try {
		return Response.json(await recordReports(r.c, r.id, parsed.body.steps), { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.run", POSTHandler)));
