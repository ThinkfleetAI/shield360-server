import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { parseReviewLink } from "@/lib/platform/governance/ais-program/input";
import { linkReview } from "@/lib/platform/governance/ais-program/store";
import { AIS_REVIEWS_ACCESS, NO_STORE, ROUTE_OPTIONS, answer, badRequest, readObjectBody, refused, routeId, viewerOf } from "@/lib/platform/governance/ais-program/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — POST .../committees/<id>/reviews { reviewId, linked? }
// Records that a management review (in any of the organisation's
// environments) was held by this governance body; linked: false undoes it.
// Changes the review, so it needs Manage internal audits and management
// reviews, from the organisation role.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await routeId(context);
	if (!id) return badRequest(m.AIS_COMMITTEE_NOT_FOUND);
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parseReviewLink(body);
	if (invalid || !input) return badRequest(invalid || m.MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("review link", async () => {
		const [refusal, committee] = await linkReview(viewer.organisationId, id, input.reviewId, input.linked);
		if (refusal || !committee) return refused(refusal!);
		return Response.json({ data: { committee } }, { headers: NO_STORE });
	});
}

export const POST = withResolvedParams(withAudit(withRouteAccess(AIS_REVIEWS_ACCESS, POSTHandler, ROUTE_OPTIONS)));
