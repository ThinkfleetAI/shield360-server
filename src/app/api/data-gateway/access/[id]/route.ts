import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { getAccessRecord, isAccessRecordId } from "@/lib/platform/data-gateway/access-log";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent data gateway — one access record in full.
//
// GET /api/data-gateway/access/:id
//
// Only the current environment's records: another environment's id is a 404,
// the same as one that does not exist.

async function GETHandler(request: Request, context: { params?: { id?: string } }) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isAccessRecordId(id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const record = await getAccessRecord(ctx.tenantId, id);
	if (!record) return Response.json({ err: m.DATA_GATEWAY_NOT_FOUND }, { status: 404 });
	return Response.json({ data: record }, { headers: NO_STORE });
}

export const GET = withResolvedParams(withRouteAccess("data_gateway.read", GETHandler, { requireDbConfig: true }));
