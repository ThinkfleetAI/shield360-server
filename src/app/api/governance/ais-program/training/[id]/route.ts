import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { parseProgramme } from "@/lib/platform/governance/ais-program/input";
import { deleteProgramme, updateProgramme } from "@/lib/platform/governance/ais-program/store";
import { AIS_MANAGE_ACCESS, NO_STORE, ROUTE_OPTIONS, actorOf, answer, badRequest, readObjectBody, refused, routeId, viewerOf } from "@/lib/platform/governance/ais-program/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — one training programme.
// PATCH .../training/<id> any of the fields POST takes; DELETE .../training/<id> (with its completions).
// Needs Maintain the Statement of Applicability, from the organisation role.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await routeId(context);
	if (!id) return badRequest(m.AIS_TRAINING_NOT_FOUND);
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parseProgramme(body, false);
	if (invalid || !input) return badRequest(invalid || m.MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("training change", async () => {
		const [refusal, programme] = await updateProgramme(viewer.organisationId, id, input, actorOf(viewer));
		if (refusal || !programme) return refused(refusal!);
		return Response.json({ data: { programme } }, { headers: NO_STORE });
	});
}

async function DELETEHandler(request: Request, context: Context) {
	const id = await routeId(context);
	if (!id) return badRequest(getMessage().AIS_TRAINING_NOT_FOUND);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("training delete", async () => {
		const refusal = await deleteProgramme(viewer.organisationId, id);
		return refusal ? refused(refusal) : Response.json({ data: { deleted: id } }, { headers: NO_STORE });
	});
}

export const PATCH = withResolvedParams(withAudit(withRouteAccess(AIS_MANAGE_ACCESS, PATCHHandler, ROUTE_OPTIONS)));
export const DELETE = withResolvedParams(withAudit(withRouteAccess(AIS_MANAGE_ACCESS, DELETEHandler, ROUTE_OPTIONS)));
