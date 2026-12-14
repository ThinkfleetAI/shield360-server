import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { analystError, analystScope } from "@/lib/platform/analyst/scope";
import { draftAlertRule, parseDescription } from "@/lib/platform/analyst/builder/draft";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// POST /api/alerting/rules/draft — { description }
//
// SHIELD: AI analyst — a natural-language alert rule. The analyst model turns
// the description into a rule definition, checked by the rule parser the save
// path uses. Nothing is saved: the screen opens the draft in the rule form.
// Refusals (analyst off, no model, budget, hourly cap) and drafts that fail
// validation answer 200 with their status, so the screen can say why.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const description = parseDescription(parsed.data);
	if (!description) return Response.json({ err: m.BUILDER_DESCRIPTION_INVALID }, { status: 400 });
	try {
		const scope = await analystScope(request);
		return Response.json({ data: await draftAlertRule(scope, description) });
	} catch (err) {
		return analystError(err);
	}
}

export const POST = withRouteAccess("alerts.manage", withDemoReadOnly(POSTHandler, { ai: true }), { requireDbConfig: true });
