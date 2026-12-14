import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { findingResponse } from "@/lib/platform/analyst/response";
import { withAnalystScope } from "@/lib/platform/analyst/scope";
import { isAnalystId } from "@/lib/platform/analyst/types";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/analyst/findings/<id>/response — SHIELD: what the caller may do
// about a finding: the clients Edge saw, to block, and the rule to turn on
// (lib/platform/analyst/response.ts). Holds only what the caller's role could
// act on. It changes nothing; it is recorded as data access because it can
// return full client addresses. The finding must be in the caller's current
// environment.

type Context = { params?: { id?: string } | Promise<{ id?: string }> };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = (await context?.params)?.id;
	if (!isAnalystId(id)) return Response.json({ err: m.ANALYST_INVALID_ID }, { status: 400 });
	return withAnalystScope(request, (scope) => findingResponse(scope, id));
}

export const GET = withResolvedParams(withAccessLog("analyst.finding.response.read", withRouteAccess("analyst.read", GETHandler, { requireDbConfig: true })));
