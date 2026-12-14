import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope, SavedViewError } from "@/lib/platform/saved-views/scope";
import { parseSpamFilterRule } from "@/lib/platform/spam-filters/model";
import { createSpamFilter, listSpamFilters, SpamFilterError } from "@/lib/platform/spam-filters/store";

export const dynamic = "force-dynamic";

// SHIELD: spam filters of the caller's environment (the session's database
// config, never an id from the request).
//
// GET  /api/spam-filters — the rules, each with its last 24 hours of counts.
// POST /api/spam-filters — add a rule. A rule without `mode` starts in monitor mode.

async function GETHandler(request: Request) {
	return withSavedViewScope(request, (scope) => listSpamFilters(scope.databaseConfigId), 200, getMessage().SPAM_FILTER_FAILED);
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [err, rule] = parseSpamFilterRule(body);
	if (err || !rule) return Response.json({ err: err || m.MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(
		request,
		async (scope) => {
			try {
				return await createSpamFilter(scope, rule, m.SPAM_FILTER_TOO_MANY);
			} catch (e) {
				if (e instanceof SpamFilterError) throw new SavedViewError(e.message, e.status);
				throw e;
			}
		},
		201,
		m.SPAM_FILTER_FAILED
	);
}

export const GET = withRouteAccess("observability.read", GETHandler);
export const POST = withRouteAccess("spam_filters.manage", withDemoReadOnly(withAudit(POSTHandler)));
