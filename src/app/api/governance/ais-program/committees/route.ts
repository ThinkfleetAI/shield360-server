import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { parseCommittee } from "@/lib/platform/governance/ais-program/input";
import { createCommittee } from "@/lib/platform/governance/ais-program/store";
import { AIS_MANAGE_ACCESS, NO_STORE, ROUTE_OPTIONS, actorOf, answer, badRequest, readObjectBody, refused, viewerOf } from "@/lib/platform/governance/ais-program/routes";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — POST /api/governance/ais-program/committees
//   { name, kind?, charter?, charterDocumentId?, members?, meetingCadence?, boardReporting?, lastBoardReportOn? }
// A governance body: the board, a board or management committee, a working
// group. Needs Maintain the Statement of Applicability, from the organisation role.

async function POSTHandler(request: Request) {
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parseCommittee(body, true);
	if (invalid || !input) return badRequest(invalid || getMessage().MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("committee create", async () => {
		const [refusal, committee] = await createCommittee(viewer.organisationId, input, actorOf(viewer));
		if (refusal || !committee) return refused(refusal!);
		return Response.json({ data: { committee } }, { status: 201, headers: NO_STORE });
	});
}

export const POST = withAudit(withRouteAccess(AIS_MANAGE_ACCESS, POSTHandler, ROUTE_OPTIONS));
