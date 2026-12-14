import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { readOptionalJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { summarizeProblem } from "@/lib/problems/rex";
import { problemDetail, saveProblemSummary } from "@/lib/problems/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: problems — POST /api/telemetry/problems/[id]/summary: Rex explains
// the problem in plain language (lib/problems/rex.ts). Advisory: the root
// cause is the fixed rule's. Refusals (analyst off, no model, budget, hourly
// cap) answer 200 with the reason, so the page can say why. Malformed JSON is
// a 400.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad] = await readOptionalJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, async (scope) => {
		const problem = await problemDetail(scope, id);
		const result = await summarizeProblem(scope, problem);
		if (result.status === "ok") await saveProblemSummary(scope, problem.id, result.text, result.model);
		return result;
	});
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withDemoReadOnly(POSTHandler, { ai: true })));
