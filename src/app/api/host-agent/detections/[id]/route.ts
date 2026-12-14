import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE, readBody } from "@/lib/platform/host-agent/http";
import { isId, personScope, routeParams } from "@/lib/platform/host-agent/person";
import { resolveDetection } from "@/lib/platform/host-agent/store";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/host-agent/detections/<id> — mark a host issue resolved
// (or open again). Only an issue of the current environment.

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const scope = await personScope(request);
	if (scope instanceof Response) return scope;
	const { id } = await routeParams(context);
	if (!isId(id)) return Response.json({ err: m.HA_INVALID_ID }, { status: 400, headers: NO_STORE });
	const read = await readBody(request, 1024);
	if (!read.ok) return Response.json({ err: m.HA_MALFORMED }, { status: read.status, headers: NO_STORE });
	const status = (read.body as { status?: unknown } | null)?.status;
	if (status !== "open" && status !== "resolved") return Response.json({ err: m.HA_INVALID_FIELD("status") }, { status: 400, headers: NO_STORE });
	if (!(await resolveDetection(id, [scope.databaseConfigId], scope.userId, status))) return Response.json({ err: m.HA_DETECTION_NOT_FOUND }, { status: 404, headers: NO_STORE });
	await recordAuditEvent({ action: `host_agent.detection.${status}`, targetType: "host_detection", targetId: id, metadata: { databaseConfigId: scope.databaseConfigId } }).catch(() => undefined);
	return Response.json({ ok: true }, { headers: NO_STORE });
}

export const POST = withResolvedParams(withAudit(withRouteAccess("collector.manage", POSTHandler, { requireDbConfig: true })));
