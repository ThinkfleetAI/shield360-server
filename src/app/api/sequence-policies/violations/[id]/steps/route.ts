import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { policyErrorResponse, policyScope, routeParam } from "@/lib/platform/sequence-policies/scope";
import { getViolationSteps } from "@/lib/platform/sequence-policies/steps";
import { getViolation } from "@/lib/platform/sequence-policies/violations";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/sequence-policies/violations/<id>/steps — the full
// arguments and result of each of the violation's tool calls, from the
// session's traces (full content capture only). Request contents, so it needs
// traces.read as well as policies.read, and every read is access-logged.

async function GETHandler(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }) {
	const id = (await routeParam(context, "id")) || "";
	if (!/^[0-9a-f]{32}$/.test(id)) return Response.json({ err: getMessage().SEQUENCE_VIOLATION_NOT_FOUND }, { status: 404 });
	let tenantId: string;
	try {
		tenantId = (await policyScope(request)).databaseConfigId;
	} catch (err) {
		return policyErrorResponse(err);
	}
	try {
		const violation = await getViolation(tenantId, id);
		if (!violation) return Response.json({ err: getMessage().SEQUENCE_VIOLATION_NOT_FOUND }, { status: 404 });
		return Response.json({ data: await getViolationSteps(tenantId, violation) }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const GET = withResolvedParams(withAccessLog(
	"sequence.violation.steps.read",
	withRouteAccess("policies.read", withRouteAccess("traces.read", GETHandler)),
	(_body, context) => ({ targetType: "policy_violation", targetId: context?.params?.id })
));
