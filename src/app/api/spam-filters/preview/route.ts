import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { readSavedViewJson, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { parseSpamFilterRule } from "@/lib/platform/spam-filters/model";
import { previewSpamFilter } from "@/lib/platform/spam-filters/preview";

export const dynamic = "force-dynamic";

// SHIELD: spam filters — what a rule (saved or not) would have matched in
// the last hour of the caller's environment, from a bounded sample. Reads
// only; nothing is saved. POST because the rule is the body.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [err, rule] = parseSpamFilterRule(body);
	if (err || !rule) return Response.json({ err: err || m.MALFORMED_INPUTS }, { status: 400 });
	return withSavedViewScope(request, (scope) => previewSpamFilter(scope.databaseConfigId, rule), 200, m.SPAM_FILTER_PREVIEW_FAILED);
}

export const POST = withRouteAccess("observability.read", POSTHandler);
