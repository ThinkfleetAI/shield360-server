import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { parsePerson } from "@/lib/platform/governance/ais-program/input";
import { deletePerson, updatePerson } from "@/lib/platform/governance/ais-program/store";
import { AIS_MANAGE_ACCESS, NO_STORE, ROUTE_OPTIONS, actorOf, answer, badRequest, readObjectBody, refused, routeId, viewerOf } from "@/lib/platform/governance/ais-program/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — one accountable role or subject-matter expert.
// PATCH .../people/<id> any of the fields POST takes; DELETE .../people/<id>.
// Needs Maintain the Statement of Applicability, from the organisation role.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await routeId(context);
	if (!id) return badRequest(m.AIS_PERSON_NOT_FOUND);
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parsePerson(body, false);
	if (invalid || !input) return badRequest(invalid || m.MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("person change", async () => {
		const [refusal, person] = await updatePerson(viewer.organisationId, id, input, actorOf(viewer));
		if (refusal || !person) return refused(refusal!);
		return Response.json({ data: { person } }, { headers: NO_STORE });
	});
}

async function DELETEHandler(request: Request, context: Context) {
	const id = await routeId(context);
	if (!id) return badRequest(getMessage().AIS_PERSON_NOT_FOUND);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("person delete", async () => {
		const refusal = await deletePerson(viewer.organisationId, id);
		return refusal ? refused(refusal) : Response.json({ data: { deleted: id } }, { headers: NO_STORE });
	});
}

export const PATCH = withResolvedParams(withAudit(withRouteAccess(AIS_MANAGE_ACCESS, PATCHHandler, ROUTE_OPTIONS)));
export const DELETE = withResolvedParams(withAudit(withRouteAccess(AIS_MANAGE_ACCESS, DELETEHandler, ROUTE_OPTIONS)));
