import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE } from "@/lib/platform/host-agent/http";
import { personScope, routeParams } from "@/lib/platform/host-agent/person";
import { getHost, requestUndo } from "@/lib/platform/host-agent/store";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/host-agent/hosts/<id>/actions/<actionId>/undo — end an
// action in force on a host (a block lifted, a frozen process resumed, a pod's
// quarantine lifted), whether the host took it on its own or a person asked.
// The id is the one the host reports; the host refuses an id it does not hold.

const ACTION_ID = /^[A-Za-z0-9_.:-]{1,120}$/;

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const scope = await personScope(request);
	if (scope instanceof Response) return scope;
	const { id, actionId } = await routeParams(context);
	if (typeof id !== "string" || typeof actionId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || !ACTION_ID.test(actionId)) return Response.json({ err: m.HA_INVALID_ID }, { status: 400, headers: NO_STORE });
	const host = await getHost(id, [scope.databaseConfigId]);
	if (!host) return Response.json({ err: m.HA_HOST_NOT_FOUND }, { status: 404, headers: NO_STORE });
	const action = await requestUndo(host, actionId, scope.userId);
	await recordAuditEvent({ action: "host_agent.action.undo", targetType: "host_agent", targetId: host.id, metadata: { databaseConfigId: scope.databaseConfigId, actionId: action.id, undo: actionId, host: host.hostname } }).catch(() => undefined);
	return Response.json({ action: { id: action.id, kind: action.kind, status: action.status } }, { status: 201, headers: NO_STORE });
}

export const POST = withResolvedParams(withAudit(withRouteAccess("collector.manage", POSTHandler, { requireDbConfig: true })));
