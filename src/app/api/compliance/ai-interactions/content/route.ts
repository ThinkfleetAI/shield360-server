import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getInteractionContent, isInteractionId } from "@/lib/platform/compliance/ai-interactions";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: interaction records — the audited reveal.
//
// POST /api/compliance/ai-interactions/content  { eventId }
//
// The stored prompt and response of one interaction, where the organisation
// keeps content. Requires "Read stored AI interaction text"
// (compliance.interactions.content: administrators and compliance officers).
// Every call is recorded in the audit log with the record's id —
// never the text — whatever its outcome.

const NO_STORE = { "Cache-Control": "no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody<{ eventId?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const eventId = parsed.data && typeof parsed.data === "object" ? parsed.data.eventId : undefined;
	if (!isInteractionId(eventId)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });

	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) {
		return Response.json({ err: err || m.DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403 });
	}
	try {
		const found = await getInteractionContent(tenantId, eventId);
		if (!found) return Response.json({ err: m.AI_INTERACTIONS_NOT_FOUND }, { status: 404 });
		if (!found.prompt && !found.response) return Response.json({ err: m.AI_INTERACTIONS_CONTENT_NOT_KEPT }, { status: 409 });
		return Response.json({ data: found }, { headers: NO_STORE });
	} catch (error) {
		return collectorReadError(error);
	}
}

export const POST = withAccessLog(
	"compliance.ai-interactions.content.reveal",
	withRouteAccess("compliance.interactions.content", POSTHandler, { requireDbConfig: true }),
	(body) => ({ targetType: "ai-interaction", targetId: typeof body.eventId === "string" ? body.eventId.slice(0, 64) : undefined })
);
