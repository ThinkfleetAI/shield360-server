import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { invalid, malformed, NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { isResponseId, parseAllowBody } from "@/lib/platform/response-rules/shared";
import { addAllow, removeAllow } from "@/lib/platform/response-rules/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: response rules — the environment's allow list. POST { value, note }
// adds an address, a network, "as:<number>" or "key:<agent key id>"; any
// challenge, block or pending approval it covers ends at once. DELETE ?id=
// removes one entry.

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const entry = parseAllowBody(parsed.body);
	if (!entry) return invalid("value");
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const added = await addAllow(caller.env.databaseConfigId, caller.userId, entry.value, entry.note);
	if (added === "full") return Response.json({ err: getMessage().RESPONSE_ALLOW_FULL }, { status: 409, headers: NO_STORE });
	await recordAuditEvent({ action: "response_rule.allow_list.add", targetType: "response_allow_entry", targetId: added.id, metadata: { tenantId: caller.env.databaseConfigId, entry: added.value } }).catch(() => undefined);
	return Response.json(added, { status: 201, headers: NO_STORE });
}

async function DELETEHandler(request: Request) {
	const id = new URL(request.url).searchParams.get("id");
	if (!isResponseId(id)) return invalid("id");
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const removed = await removeAllow(caller.env.databaseConfigId, id);
	if (!removed) return Response.json({ err: getMessage().RESPONSE_NOT_FOUND }, { status: 404, headers: NO_STORE });
	await recordAuditEvent({ action: "response_rule.allow_list.remove", targetType: "response_allow_entry", targetId: id, metadata: { tenantId: caller.env.databaseConfigId, entry: removed } }).catch(() => undefined);
	return Response.json({ deleted: true }, { headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
export const DELETE = withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler));
