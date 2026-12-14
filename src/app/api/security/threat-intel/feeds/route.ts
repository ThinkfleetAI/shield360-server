import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { parseFeedInput } from "@/lib/security/threat-intel/parse";
import { THREAT_INTEL_LIMITS } from "@/lib/security/threat-intel/shared";
import { createFeed } from "@/lib/security/threat-intel/store";

export const dynamic = "force-dynamic";

// SHIELD: threat intel — POST adds a feed: a TAXII 2.1 collection, a CSV /
// TXT / JSON-lines list at an https URL, or a built-in free feed. The URL is
// checked again, with DNS, every time it is fetched (no private, loopback or
// metadata address, no redirect to one). The credential is stored encrypted
// and never returned or logged; the audit record says only whether one is set.

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parseFeedInput(parsed.body);
	if (!input.ok) return badField(input.field);
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const feed = await createFeed(caller.env, caller.userId, input.value);
	if (feed === "full") return Response.json({ err: getMessage().TI_TOO_MANY_FEEDS(THREAT_INTEL_LIMITS.feedsPerEnvironment) }, { status: 409, headers: NO_STORE });
	const { recordAuditEvent } = await import("@/lib/audit/route");
	await recordAuditEvent({
		action: "threat_intel.feed.create",
		targetType: "threat_intel_feed",
		targetId: feed.id,
		metadata: { tenantId: caller.env.databaseConfigId, kind: feed.kind, hasCredential: feed.hasCredential, enforceAtEdge: feed.enforceAtEdge },
	}).catch(() => undefined);
	return Response.json(feed, { status: 201, headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("policies.manage", POSTHandler));
