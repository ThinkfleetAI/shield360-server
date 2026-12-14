import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { parsePerson } from "@/lib/platform/governance/ais-program/input";
import { createPerson } from "@/lib/platform/governance/ais-program/store";
import { AIS_MANAGE_ACCESS, NO_STORE, ROUTE_OPTIONS, actorOf, answer, badRequest, readObjectBody, refused, viewerOf } from "@/lib/platform/governance/ais-program/routes";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — POST /api/governance/ais-program/people
//   { kind: "accountable_role" | "sme", name, title?, area?, contact?, committeeId? }
// An accountable role, or a subject-matter expert regulators may contact.
// Needs Maintain the Statement of Applicability, from the organisation role.

async function POSTHandler(request: Request) {
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parsePerson(body, true);
	if (invalid || !input) return badRequest(invalid || getMessage().MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("person create", async () => {
		const [refusal, person] = await createPerson(viewer.organisationId, input, actorOf(viewer));
		if (refusal || !person) return refused(refusal!);
		return Response.json({ data: { person } }, { status: 201, headers: NO_STORE });
	});
}

export const POST = withAudit(withRouteAccess(AIS_MANAGE_ACCESS, POSTHandler, ROUTE_OPTIONS));
