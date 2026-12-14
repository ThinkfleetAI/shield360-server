import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE, readBody } from "@/lib/platform/host-agent/http";
import { isPublicAddress, parsePersonAction } from "@/lib/platform/host-agent/model";
import { isId, personScope, routeParams } from "@/lib/platform/host-agent/person";
import { getDetection, getHost, requestAction } from "@/lib/platform/host-agent/store";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/host-agent/hosts/<id>/actions — a person asks a host of
// the current environment to block an address, freeze, resume or kill a
// process, or quarantine a pod. Needs collector.manage; killing or
// quarantining also needs the containment permission (as AI Defense does).
// The host runs it within seconds through its own guards (never a system or
// management process, never a private or management address) and reports
// the outcome. Every request is audited.

const MAX_BODY = 4 * 1024;

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const scope = await personScope(request);
	if (scope instanceof Response) return scope;
	const { id } = await routeParams(context);
	if (!isId(id)) return Response.json({ err: m.HA_INVALID_ID }, { status: 400, headers: NO_STORE });
	const read = await readBody(request, MAX_BODY);
	if (!read.ok) return Response.json({ err: m.HA_MALFORMED }, { status: read.status, headers: NO_STORE });
	const parsed = parsePersonAction(read.body);
	if (!parsed.ok) return Response.json({ err: m.HA_INVALID_FIELD(parsed.field) }, { status: 400, headers: NO_STORE });
	const req = parsed.value;
	if (req.kind === "kill" || req.kind === "quarantine_pod") {
		const { currentPrincipal } = await import("@/lib/rbac/permissions");
		const { mayContain } = await import("@/lib/platform/detections/contain-access");
		const principal = await currentPrincipal(request);
		if (!principal || !mayContain(principal)) return Response.json({ err: m.HA_NEEDS_CONTAIN }, { status: 403, headers: NO_STORE });
	}
	if (req.kind === "block_ip" && req.address && !isPublicAddress(req.address)) return Response.json({ err: m.HA_NOT_PUBLIC }, { status: 400, headers: NO_STORE });
	const host = await getHost(id, [scope.databaseConfigId]);
	if (!host) return Response.json({ err: m.HA_HOST_NOT_FOUND }, { status: 404, headers: NO_STORE });
	if (req.detectionId) {
		const d = await getDetection(req.detectionId, [scope.databaseConfigId]);
		if (!d || d.hostAgentId !== host.id) return Response.json({ err: m.HA_DETECTION_NOT_FOUND }, { status: 404, headers: NO_STORE });
	}
	if (req.kind === "quarantine_pod" && !host.pods) return Response.json({ err: m.HA_NO_PODS }, { status: 409, headers: NO_STORE });
	const action = await requestAction(host, req, scope.userId);
	await recordAuditEvent({
		action: `host_agent.action.${req.kind}`,
		targetType: "host_agent",
		targetId: host.id,
		metadata: { databaseConfigId: scope.databaseConfigId, actionId: action.id, host: host.hostname, kind: req.kind, address: req.address ?? undefined, pid: req.pid ?? undefined, process: req.name ?? undefined, podUid: req.podUid ?? undefined, ttlMinutes: req.ttlMinutes, detectionId: req.detectionId ?? undefined },
	}).catch(() => undefined);
	return Response.json({ action: { id: action.id, kind: action.kind, status: action.status } }, { status: 201, headers: NO_STORE });
}

export const POST = withResolvedParams(withAudit(withRouteAccess("collector.manage", POSTHandler, { requireDbConfig: true })));
