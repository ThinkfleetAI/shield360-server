import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { invalid, malformed, NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { isResponseId } from "@/lib/platform/response-rules/shared";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { NETWORK_MANAGE_PERMISSION, ourNetworksCan } from "@/lib/security/networks/access";
import { myAddressCidr, parseNetworkBody } from "@/lib/security/networks/shared";
import { addNetwork, listNetworks, removeNetwork } from "@/lib/security/networks/store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET    /api/security/networks            the organization's named networks, and the caller's own address
// POST   /api/security/networks { name, cidr }   add (or rename) one
// DELETE /api/security/networks?id=<id>    remove one
//
// SHIELD: our networks — the organization's own networks (Office, Home, NAT
// egress), shown as "ours" on the live connection map. Organization-scoped:
// the organization is the caller's own, checked against the current
// environment; nothing in the request names one. Reading needs the
// runtime-protection view, like the live map; changing needs collector.manage,
// like the response rules' allow list. The caller's address comes from the
// trusted proxy hops only (ratelimit/client-ip.ts), never a header the client
// wrote.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const [networks, can] = await Promise.all([listNetworks(caller.organisationId), ourNetworksCan(request)]);
		return Response.json({ data: { networks, you: { address: caller.callerAddress, cidr: myAddressCidr(caller.callerAddress) }, can } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Our networks failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.OURNET_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const entry = parseNetworkBody(parsed.body);
	if (!entry.ok) return invalid(entry.field);
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const added = await addNetwork(caller.organisationId, caller.userId, entry.name, entry.cidr);
	if (added === "full") return Response.json({ err: getMessage().OURNET_FULL }, { status: 409, headers: NO_STORE });
	await recordAuditEvent({ action: "security.our_networks.add", targetType: "organisation_network", targetId: added.id, metadata: { name: added.name, cidr: added.cidr } }).catch(() => undefined);
	return Response.json({ data: added }, { status: 201, headers: NO_STORE });
}

async function DELETEHandler(request: Request) {
	const id = new URL(request.url).searchParams.get("id");
	if (!isResponseId(id)) return invalid("id");
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const removed = await removeNetwork(caller.organisationId, id);
	if (!removed) return Response.json({ err: getMessage().OURNET_NOT_FOUND }, { status: 404, headers: NO_STORE });
	await recordAuditEvent({ action: "security.our_networks.remove", targetType: "organisation_network", targetId: id, metadata: { name: removed.name, cidr: removed.cidr } }).catch(() => undefined);
	return Response.json({ data: { deleted: true } }, { headers: NO_STORE });
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const POST = withAudit(withCurrentOrganisationPermission(NETWORK_MANAGE_PERMISSION, POSTHandler));
export const DELETE = withAudit(withCurrentOrganisationPermission(NETWORK_MANAGE_PERMISSION, DELETEHandler));
