import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope, SavedViewError } from "@/lib/platform/saved-views/scope";
import { isRuleId, parseSpamFilterRule } from "@/lib/platform/spam-filters/model";
import { deleteSpamFilter, updateSpamFilter } from "@/lib/platform/spam-filters/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one spam filter of the caller's environment.
//
// PUT    /api/spam-filters/{id} — replace the rule (the whole rule, checked as on create).
// DELETE /api/spam-filters/{id} — remove it and its counts.
// A rule of another environment answers 404, as one that does not exist.

type Context = { params: { id: string } };

async function PUTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context.params.id;
	if (!isRuleId(id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [err, rule] = parseSpamFilterRule(body);
	if (err || !rule) return Response.json({ err: err || m.MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(
		request,
		async (scope) => {
			if (!(await updateSpamFilter(scope, id, rule))) throw new SavedViewError(m.SPAM_FILTER_NOT_FOUND, 404);
			return { id };
		},
		200,
		m.SPAM_FILTER_FAILED
	);
}

async function DELETEHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context.params.id;
	if (!isRuleId(id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(
		request,
		async (scope) => {
			if (!(await deleteSpamFilter(scope, id))) throw new SavedViewError(m.SPAM_FILTER_NOT_FOUND, 404);
			return { id };
		},
		200,
		m.SPAM_FILTER_FAILED
	);
}

export const PUT = withResolvedParams(withRouteAccess("spam_filters.manage", withDemoReadOnly(withAudit(PUTHandler))));
export const DELETE = withResolvedParams(withRouteAccess("spam_filters.manage", withDemoReadOnly(withAudit(DELETEHandler))));
