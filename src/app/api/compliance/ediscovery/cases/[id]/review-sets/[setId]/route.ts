import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { openReviewSet, parseItemFilter, reviewSetPage } from "@/lib/platform/compliance/ediscovery/review";
import { failed, paramsOf, refusal, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery — GET ?page=&pageSize=&tag=&unreviewed=1: a page of a
// review set's items with the records behind them, and the set's progress.
// Recorded as an access: a reviewer reading held records.

async function GETHandler(request: Request, context: CaseContext) {
	const [denied, , c] = await resolveCase(request, context);
	if (denied) return denied;
	const set = await openReviewSet(c, (await paramsOf(context)).setId);
	if (!set) return refusal("set_not_found");
	try {
		return Response.json({ data: await reviewSetPage(c, set, parseItemFilter(new URL(request.url).searchParams)) });
	} catch (err) {
		return failed("reading a review set", err);
	}
}

export const GET = withResolvedParams(withRouteAccess(
	"ediscovery.view",
	withAccessLog("compliance.ediscovery.review-set.view", GETHandler, (_body, context) => ({
		targetType: "ediscovery_review_set",
		targetId: context?.params?.setId,
		metadata: { caseId: context?.params?.id },
	})),
	{ requireDbConfig: true }
));
