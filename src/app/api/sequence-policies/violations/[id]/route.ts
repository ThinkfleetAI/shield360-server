import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { policyErrorResponse, policyScope, routeParam } from "@/lib/platform/sequence-policies/scope";
import { getViolation } from "@/lib/platform/sequence-policies/violations";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/sequence-policies/violations/<id> — one violation of the
// caller's current config, with its matched events for the timeline.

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
		return Response.json({ data: violation }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("policies.read", GETHandler));
