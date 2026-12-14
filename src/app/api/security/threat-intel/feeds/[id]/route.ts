import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, notFound, securityCaller } from "@/lib/security/automation/http";
import { parseFeedInput } from "@/lib/security/threat-intel/parse";
import { deleteFeed, updateFeed } from "@/lib/security/threat-intel/store";

export const dynamic = "force-dynamic";

const FEED_ID = /^[A-Za-z0-9_-]{1,64}$/;

// SHIELD: threat intel — PUT replaces a feed's settings (a credential is kept
// unless the body replaces it or sets it to null; a feed moved to another
// address loses it); DELETE removes the feed, its indicators and matches.

async function PUTHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !FEED_ID.test(id)) return badField("id");
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parseFeedInput(parsed.body);
	if (!input.ok) return badField(input.field);
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const feed = await updateFeed(caller.env.databaseConfigId, id, input.value);
	if (!feed) return notFound();
	await recordAuditEvent({
		action: "threat_intel.feed.update",
		targetType: "threat_intel_feed",
		targetId: feed.id,
		metadata: { tenantId: caller.env.databaseConfigId, kind: feed.kind, enabled: feed.enabled, enforceAtEdge: feed.enforceAtEdge, credentialChanged: input.value.credential !== undefined },
	}).catch(() => undefined);
	return Response.json(feed, { headers: NO_STORE });
}

async function DELETEHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !FEED_ID.test(id)) return badField("id");
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	if (!(await deleteFeed(caller.env.databaseConfigId, id))) return notFound();
	await recordAuditEvent({ action: "threat_intel.feed.delete", targetType: "threat_intel_feed", targetId: id, metadata: { tenantId: caller.env.databaseConfigId } }).catch(() => undefined);
	return Response.json({ deleted: true }, { headers: NO_STORE });
}

export const PUT = withAudit(withCurrentOrganisationPermission("policies.manage", PUTHandler));
export const DELETE = withAudit(withCurrentOrganisationPermission("policies.manage", DELETEHandler));
