import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { getGuardEventDetail } from "@/lib/platform/compliance/guard-events";

export const dynamic = "force-dynamic";

// POST /api/compliance/guard-events/detail
//
// One Data protection event with what a reviewer needs around it: the masked
// values and how often each has turned up, the rest of its session, and the
// same person's other recent events. Opening one is recorded.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const eventId = (context.body as { eventId?: unknown })?.eventId;
	if (typeof eventId !== "string") return Response.json({ err: "eventId is required" }, { status: 400 });
	try {
		const data = await getGuardEventDetail(context.tenantId!, eventId);
		if (!data) return Response.json({ err: "No such event." }, { status: 404 });
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"compliance.data-protection.event.read",
	withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true }),
	(body) => ({ targetType: "guard-event", targetId: typeof body.eventId === "string" ? body.eventId : undefined })
);
