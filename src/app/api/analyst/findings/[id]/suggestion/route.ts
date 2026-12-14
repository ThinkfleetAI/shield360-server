import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAnalystScope } from "@/lib/platform/analyst/scope";
import { suggestionView } from "@/lib/platform/analyst/suggestion-view";
import { OPTION_PARAM } from "@/lib/platform/analyst/suggestions";
import { isAnalystId } from "@/lib/platform/analyst/types";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/analyst/findings/<id>/suggestion?option=<option> — what "Apply"
// on a policy tuning finding opens: the screen, whether the caller may save
// the change there, and (only if they may) the change laid over what that
// screen holds now. It never changes anything; saving goes through the
// screen's own route, which checks its own permission and is audited. The
// finding must be in the caller's current environment.

type Context = { params?: { id?: string } | Promise<{ id?: string }> };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = (await context?.params)?.id;
	if (!isAnalystId(id)) return Response.json({ err: m.ANALYST_INVALID_ID }, { status: 400 });
	const option = new URL(request.url).searchParams.get(OPTION_PARAM) ?? "";
	if (!/^[a-z_]{1,32}$/.test(option)) return Response.json({ err: m.ANALYST_SUGGESTION_INVALID_OPTION }, { status: 400 });
	return withAnalystScope(request, (scope) => suggestionView(scope, id, option));
}

export const GET = withResolvedParams(withRouteAccess("analyst.read", GETHandler, { requireDbConfig: true }));
