import { withRouteAccess } from "@/lib/access/route-access";
import { readAisProgram } from "@/lib/platform/governance/ais-program";
import { getFilingProfile, organisationReviews } from "@/lib/platform/governance/ais-program/store";
import { AIS_READ_ACCESS, AIS_REVIEWS_ACCESS, NO_STORE, ROUTE_OPTIONS, answer, canManage, viewerOf } from "@/lib/platform/governance/ais-program/routes";
import { allowsOrganisationWide } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — GET /api/governance/ais-program
//
// The caller's organisation's program: the filing profile, every program
// document version with its approval history, the governance bodies with the
// management reviews linked to them, the accountable roles and
// subject-matter experts, and the training programmes with their completion
// counts. For a role that may link reviews, the organisation's management
// reviews to choose from. Reading needs View the compliance overview from the
// organisation role.

async function GETHandler(request: Request) {
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("read", async () => {
		const now = new Date();
		const canLinkReviews = allowsOrganisationWide(viewer, AIS_REVIEWS_ACCESS);
		const [program, profile, reviews] = await Promise.all([
			readAisProgram(viewer.organisationId, now),
			getFilingProfile(viewer.organisationId),
			canLinkReviews ? organisationReviews(viewer.organisationId) : Promise.resolve([]),
		]);
		return Response.json({ data: { ...program, profile, reviews, canManage: canManage(viewer), canLinkReviews } }, { headers: NO_STORE });
	});
}

export const GET = withRouteAccess(AIS_READ_ACCESS, GETHandler, ROUTE_OPTIONS);
