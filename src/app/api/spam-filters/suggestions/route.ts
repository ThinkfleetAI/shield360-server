import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { spamFilterSuggestions } from "@/lib/platform/spam-filters/preview";

export const dynamic = "force-dynamic";

// SHIELD: spam filters — the noisiest sources of the caller's environment in
// the last hour (health-check routes, the largest span names, debug logs),
// each with a monitor-mode rule to start from.

async function GETHandler(request: Request) {
	const m = getMessage();
	return withSavedViewScope(
		request,
		(scope) =>
			spamFilterSuggestions(scope.databaseConfigId, {
				healthCheck: m.SPAM_FILTER_SUGGEST_NAME_HEALTH,
				noisy: m.SPAM_FILTER_SUGGEST_NAME_NOISY,
				debugLogs: m.SPAM_FILTER_SUGGEST_NAME_DEBUG,
			}),
		200,
		m.SPAM_FILTER_PREVIEW_FAILED
	);
}

export const GET = withRouteAccess("observability.read", GETHandler);
