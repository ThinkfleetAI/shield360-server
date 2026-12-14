import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import {
	collectorReadError,
	collectorRequestContext,
} from "@/lib/platform/collector/read-context";
import { getFindingContext } from "@/lib/platform/connectors/inspection/findings";

export const dynamic = "force-dynamic";

// POST /api/inspection/findings/context
//
// One finding in context: how far the same value reached, and which span it
// came from. Not the content — that stays in the trace view.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body || {}) as Record<string, unknown>;
	const matchHash = typeof body.matchHash === "string" ? body.matchHash : "";
	const subjectId = typeof body.subjectId === "string" ? body.subjectId : "";

	try {
		const data = await getFindingContext(context.tenantId!, { matchHash, subjectId });
		return Response.json({ data: [data] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog("sensitive-data.finding-context.read", withRouteAccess("inspection.view", POSTHandler, {
	requireDbConfig: true,
}), (body) => ({
	targetType: "finding",
	targetId: typeof body.subjectId === "string" ? body.subjectId : undefined,
	metadata: { subjectId: body.subjectId },
}));
