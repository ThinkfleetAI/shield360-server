import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { userRefDigest } from "@/lib/platform/edge/device-keys";
import { DEVICE_LIMITS, listConsoleDevices, revokeUserDevices } from "@/lib/platform/edge/device-registry";
import { isPseudonymousUserRef } from "@/lib/platform/edge/devices";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: trusted device keys — the console's view of the current
// environment's devices (Security → WAF → Edge instances → Trusted devices).
// GET    ?q=&userRef=&all=1 → { devices, truncated, canManage } (collector.read)
// DELETE ?userRef=          → { revoked: n } every device of one user (collector.manage, audited)
// One device is revoked at /api/edge/trusted-devices/<kid>. Public keys never
// leave the server; the user is the app's pseudonymous id.

const NO_STORE = { "Cache-Control": "private, no-store" };

function one(params: URLSearchParams, name: string): string | undefined {
	const values = params.getAll(name);
	return values.length === 1 ? values[0] : undefined;
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const q = one(params, "q") ?? "";
	const userRef = one(params, "userRef");
	if (q.length > DEVICE_LIMITS.query || /[\u0000-\u001f]/.test(q)) return Response.json({ err: m.TRUSTED_DEVICES_QUERY_INVALID }, { status: 400, headers: NO_STORE });
	if (userRef !== undefined && !isPseudonymousUserRef(userRef)) return Response.json({ err: m.DEVICE_REGISTRATION_ERRORS.user_ref }, { status: 400, headers: NO_STORE });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const principal = await currentPrincipal(request);
	const canManage = Boolean(principal && allows(principal.permissions, "collector.manage"));
	const list = await listConsoleDevices(session.databaseConfigId, { q, userRef, all: one(params, "all") === "1" });
	return Response.json({ ...list, canManage }, { headers: NO_STORE });
}

async function DELETEHandler(request: Request) {
	const m = getMessage();
	const userRef = one(new URL(request.url).searchParams, "userRef");
	if (!isPseudonymousUserRef(userRef)) return Response.json({ err: m.DEVICE_REGISTRATION_ERRORS.user_ref }, { status: 400, headers: NO_STORE });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const revoked = await revokeUserDevices(session.databaseConfigId, userRef);
	await recordAuditEvent({
		action: "edge.device.revoke_user",
		targetType: "edge_device",
		metadata: { tenantId: session.databaseConfigId, userRefHash: userRefDigest(userRef), count: revoked },
	}).catch(() => undefined);
	return Response.json({ revoked }, { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const DELETE = withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler));
