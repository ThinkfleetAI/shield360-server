import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isDeviceKid, revokeDevice } from "@/lib/platform/edge/device-registry";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: trusted device keys — DELETE /api/edge/trusted-devices/<kid>: an
// administrator revokes one device of the current environment from the
// console. Needs collector.manage; audited. Edge refuses it within one sync.

async function DELETEHandler(_request: Request, context: { params: { kid?: string } }) {
	const m = getMessage();
	const kid = context?.params?.kid;
	if (!isDeviceKid(kid)) return Response.json({ err: m.DEVICE_KID_INVALID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	if (!(await revokeDevice(session.databaseConfigId, kid))) return Response.json({ err: m.DEVICE_NOT_FOUND }, { status: 404 });
	await recordAuditEvent({ action: "edge.device.revoke", targetType: "edge_device", targetId: kid, metadata: { tenantId: session.databaseConfigId } }).catch(() => undefined);
	return Response.json({ revoked: true });
}

export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler)));
